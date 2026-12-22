/**
 * One-shot backfill for data ingested before the inclusive-input
 * normalization ("Subtract cache hits from codex and codebuddy input"):
 * OpenAI- and CodeBuddy-shaped sources report input with the cache hit
 * inside, so their stored model_request payloads — and every retrospective
 * row's own LLM usage — carried the hit in input_tokens AND in
 * cache_read_tokens, and every summed total counted it twice.
 *
 * The script subtracts the hit from the events payloads and the
 * retrospectives rows, then rebuilds the derived sums from the events table
 * (session totals via backfillTokenTotals, the model rollups via
 * recomputeRollups). A settings marker refuses a second run — subtracting
 * twice would corrupt the totals. The events' raw column keeps the
 * untouched agent record throughout.
 *
 * Usage: bun scripts/backfill-cache-inclusive-input.ts (DATABASE_URL from
 * the repo-root .env; never touches DATABASE_URL_TEST).
 */
import { Pool } from "pg";
import { createPgStore } from "../apps/server/src/store";
import { withTransaction } from "../apps/server/src/store/db";
import { recomputeRollups } from "../apps/server/src/store/rollups";

const MARKER_KEY = "backfill-cache-inclusive-input";
const AGENTS = "('codex', 'codebuddy')";

const dsn = process.env.DATABASE_URL;
if (dsn === undefined) {
  console.error("DATABASE_URL is not set (copy .env.example to .env first)");
  process.exit(1);
}

const pool = new Pool({ connectionString: dsn });
const store = createPgStore(dsn);
await store.migrate();

// refuse a second run — the subtraction is not idempotent
const marker = await pool.query("SELECT value FROM settings WHERE key = $1", [
  MARKER_KEY,
]);
if (marker.rowCount !== 0) {
  console.log(`already applied (${marker.rows[0]!.value}) — nothing to do`);
  await pool.end();
  process.exit(0);
}

// preview: the rows and sums the events fix is about to change, per agent
const preview = await pool.query(
  `
  SELECT agent,
         COUNT(*)                                              AS requests,
         COALESCE(SUM((payload->'usage'->>'input_tokens')::bigint), 0)      AS input_before,
         COALESCE(SUM((payload->'usage'->>'cache_read_tokens')::bigint), 0) AS cache_read
  FROM events
  WHERE kind = 'model_request'
    AND agent IN ${AGENTS}
    AND payload->'usage'->>'input_tokens' IS NOT NULL
    AND payload->'usage'->>'cache_read_tokens' IS NOT NULL
  GROUP BY agent
`,
);
for (const row of preview.rows) {
  console.log(
    `${row.agent}: ${row.requests} requests, input ${row.input_before} → ` +
      `${BigInt(row.input_before) - BigInt(row.cache_read)} (cache read ${row.cache_read})`,
  );
}

await withTransaction(pool, async (client) => {
  const events = await client.query(
    `
    UPDATE events
    SET payload = jsonb_set(
      payload,
      '{usage,input_tokens}',
      to_jsonb(GREATEST(
        0,
        (payload->'usage'->>'input_tokens')::bigint
          - (payload->'usage'->>'cache_read_tokens')::bigint))
    )
    WHERE kind = 'model_request'
      AND agent IN ${AGENTS}
      AND payload->'usage'->>'input_tokens' IS NOT NULL
      AND payload->'usage'->>'cache_read_tokens' IS NOT NULL
  `,
  );
  // retro rows are all OpenAI-shaped (the summarizer only speaks the
  // chat-completions protocol), so the same subtraction applies to every
  // row that recorded a cache hit — the weekly report rows too
  const retros = await client.query(
    `
    UPDATE retrospectives
    SET input_tokens = GREATEST(0, input_tokens - COALESCE(cache_read_tokens, 0))
    WHERE input_tokens IS NOT NULL
      AND COALESCE(cache_read_tokens, 0) > 0
  `,
  );
  const weekly = await client.query(
    `
    UPDATE weekly_reports
    SET input_tokens = GREATEST(0, input_tokens - COALESCE(cache_read_tokens, 0))
    WHERE input_tokens IS NOT NULL
      AND COALESCE(cache_read_tokens, 0) > 0
  `,
  );
  await client.query("INSERT INTO settings (key, value) VALUES ($1, $2)", [
    MARKER_KEY,
    `events=${events.rowCount ?? 0}, retrospectives=${retros.rowCount ?? 0}, weekly_reports=${weekly.rowCount ?? 0}`,
  ]);
  await client.query(
    `INSERT INTO audit_log (actor_kind, action, target, detail)
     VALUES ('script', 'backfill-cache-inclusive-input', 'events+retrospectives+weekly_reports', $1::jsonb)`,
    [
      JSON.stringify({
        events: events.rowCount ?? 0,
        retrospectives: retros.rowCount ?? 0,
        weekly_reports: weekly.rowCount ?? 0,
      }),
    ],
  );
  console.log(`events payloads fixed: ${events.rowCount ?? 0}`);
  console.log(`retrospectives rows fixed: ${retros.rowCount ?? 0}`);
  console.log(`weekly_reports rows fixed: ${weekly.rowCount ?? 0}`);
});

// rebuild the derived sums from the now-disjoint events table
console.log(`session totals recomputed: ${await store.backfillTokenTotals()}`);
await withTransaction(pool, (client) => recomputeRollups(client));
console.log("model rollups recomputed");
await pool.end();
