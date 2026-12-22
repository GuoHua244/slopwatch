/**
 * Repair for the codex usage backfill: codex stores whatever the backend
 * reports, and backends differ — OpenAI-shaped ones report input_tokens
 * INCLUDING the cached subset (total_tokens = input + output), relay-shaped
 * ones report input EXCLUDING it (total_tokens = input + cached + output).
 * The blanket backfill subtracted the hit everywhere, so every
 * exclusive-shaped row lost its input_tokens (the worst zeroed out).
 *
 * This script re-derives each codex model_request's usage from the session's
 * rollout file (the untouched agent-side truth), classifies each record by
 * its own total_tokens arithmetic, recomputes input_tokens, and — with
 * --apply — rewrites the payloads and rebuilds the session totals and the
 * model rollups. Without --apply it only prints the planned diff.
 *
 * Usage: bun scripts/repair-codex-usage-from-rollouts.ts [--apply]
 * (DATABASE_URL from the repo-root .env; rollout files under
 * ~/.codex/sessions).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Pool } from "pg";
import { createPgStore } from "../apps/server/src/store";
import { withTransaction } from "../apps/server/src/store/db";
import { recomputeRollups } from "../apps/server/src/store/rollups";

const apply = process.argv.includes("--apply");
const dsn = process.env.DATABASE_URL;
if (dsn === undefined) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}
const sessionsRoot = join(
  process.env.USERPROFILE ?? process.env.HOME ?? "",
  ".codex",
  "sessions",
);

type FileUsage = {
  responseId: string;
  input: number;
  cached: number;
  output: number;
  total: number | undefined;
};

/** Rollout files live under YYYY/MM/DD/rollout-…-<sessionId>.jsonl. */
const findRollouts = (root: string): Map<string, string> => {
  const found = new Map<string, string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (entry.endsWith(".jsonl")) {
        const id = entry.match(/-([0-9a-f-]{36})\.jsonl$/)?.[1];
        if (id !== undefined && !found.has(id)) found.set(id, path);
      }
    }
  };
  walk(root);
  return found;
};

/** The first token_usage_record per response id — replays repeat them. */
const usageByResponse = (file: string): Map<string, FileUsage> => {
  const byId = new Map<string, FileUsage>();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.includes("token_usage_record")) continue;
    let record: {
      payload?: {
        response_id?: string;
        usage?: {
          input_tokens?: number;
          cached_input_tokens?: number;
          output_tokens?: number;
          total_tokens?: number;
        };
      };
    };
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    const { response_id: responseId, usage } = record.payload ?? {};
    if (
      responseId === undefined ||
      usage?.input_tokens === undefined ||
      byId.has(responseId)
    ) {
      continue;
    }
    byId.set(responseId, {
      responseId,
      input: usage.input_tokens,
      cached: usage.cached_input_tokens ?? 0,
      output: usage.output_tokens ?? 0,
      total: usage.total_tokens,
    });
  }
  return byId;
};

/**
 * The record's own total_tokens arithmetic is the shape discriminator:
 * total = input + output → input includes the hit; total = input + cached +
 * output → it does not. Without a total, fall back to the shape the source
 * documents (inclusive) unless the counts rule it out.
 */
const correctedInput = (u: FileUsage): number => {
  if (u.total === u.input + u.output) return Math.max(0, u.input - u.cached);
  if (u.total === u.input + u.cached + u.output) return u.input;
  return u.input >= u.cached ? Math.max(0, u.input - u.cached) : u.input;
};

const pool = new Pool({ connectionString: dsn });
const rows = await pool.query(
  `
  SELECT session_id, event_seq,
         payload->>'request_id' AS request_id,
         (payload->'usage'->>'input_tokens')::bigint AS input_now,
         (payload->'usage'->>'cache_read_tokens')::bigint AS cache_now
  FROM events
  WHERE kind = 'model_request' AND agent = 'codex'
    AND payload->>'request_id' IS NOT NULL
  ORDER BY session_id, event_seq
`,
);

const rollouts = findRollouts(sessionsRoot);
const fileBySession = new Map<string, Map<string, FileUsage>>();
const stats = {
  inclusive: 0,
  exclusive: 0,
  fallback: 0,
  noFile: 0,
  noRecord: 0,
  unchanged: 0,
};
const updates: { sessionId: string; seq: number; input: number }[] = [];
let inputNow = 0;
let inputPlanned = 0;

for (const row of rows.rows) {
  let usages = fileBySession.get(row.session_id);
  if (usages === undefined) {
    const file = rollouts.get(row.session_id);
    if (file === undefined) {
      stats.noFile += 1;
      continue;
    }
    usages = usageByResponse(file);
    fileBySession.set(row.session_id, usages);
  }
  const usage = usages.get(row.request_id);
  if (usage === undefined) {
    stats.noRecord += 1;
    continue;
  }
  const input = correctedInput(usage);
  if (usage.total === usage.input + usage.output) stats.inclusive += 1;
  else if (usage.total === usage.input + usage.cached + usage.output)
    stats.exclusive += 1;
  else stats.fallback += 1;
  inputNow += Number(row.input_now);
  inputPlanned += input;
  if (input !== Number(row.input_now))
    updates.push({ sessionId: row.session_id, seq: row.event_seq, input });
  else stats.unchanged += 1;
}

console.log(
  `codex rows: ${rows.rows.length} — shape: ${stats.inclusive} inclusive, ` +
    `${stats.exclusive} exclusive, ${stats.fallback} fallback; ` +
    `unmatched: ${stats.noFile} no rollout file, ${stats.noRecord} no record; ` +
    `input already correct: ${stats.unchanged}`,
);
console.log(`planned payload updates: ${updates.length}`);
console.log(
  `codex input_tokens across matched rows: ${inputNow} → ${inputPlanned}`,
);

if (!apply) {
  console.log("dry run — rerun with --apply to write");
  await pool.end();
  process.exit(0);
}

const store = createPgStore(dsn);
await store.migrate();
await withTransaction(pool, async (client) => {
  for (const update of updates) {
    await client.query(
      `
      UPDATE events
      SET payload = jsonb_set(
        payload, '{usage,input_tokens}', to_jsonb($3::bigint)
      )
      WHERE session_id = $1 AND event_seq = $2
    `,
      [update.sessionId, update.seq, update.input],
    );
  }
  await client.query(
    `INSERT INTO audit_log (actor_kind, action, target, detail)
     VALUES ('script', 'repair-codex-usage-from-rollouts', 'events', $1::jsonb)`,
    [JSON.stringify({ updates: updates.length, ...stats })],
  );
});
console.log(`payloads repaired: ${updates.length}`);
console.log(`session totals recomputed: ${await store.backfillTokenTotals()}`);
await withTransaction(pool, (client) => recomputeRollups(client));
console.log("model rollups recomputed");
await pool.end();
