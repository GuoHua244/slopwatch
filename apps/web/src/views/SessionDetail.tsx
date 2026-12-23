import { useEffect, useMemo, useState } from "react";
import type { TokenUsage } from "@slopwatch/events";
import type { CommentRow } from "../api";
import type { SessionSummary } from "../api";
import { useCommits } from "../hooks/useCommits";
import { useEventStream } from "../hooks/useEventStream";
import { useRetrospectives } from "../hooks/useRetrospectives";
import { useReview } from "../hooks/useReview";
import { useSubagentTotals } from "../hooks/useSubagentTotals";
import { sessionTotals } from "../lib/aggregate";
import { clock, fmtTokens } from "../lib/format";
import { buildTimeline, isEnded } from "../lib/timeline";
import { waterfallBars, waterfallTotal } from "../lib/waterfall";
import { ConfirmButton, useAsyncAction } from "./admin-shared";
import { FeedbackModal } from "./FeedbackModal";
import { RawEventsView } from "./RawEventsView";
import { RetrospectivesView } from "./RetrospectivesView";
import { TokenWaterfall } from "./TokenWaterfall";
import { TurnsView } from "./TurnsView";
import { UsageView } from "./UsageView";

/**
 * "· summary cost: 237 in · 380 out · 1.1k reasoning" — the tokens the
 * displayed summary's LLM fold spent. Labeled so the numbers are never
 * mistaken for session usage (this spend happens outside the agent's key).
 * Absent on summaries folded before the field existed.
 */
const summaryUsageNote = (usage: TokenUsage): string => {
  const parts: string[] = [];
  if (usage.input_tokens !== undefined)
    parts.push(`${fmtTokens(usage.input_tokens)} in`);
  if (usage.output_tokens !== undefined)
    parts.push(`${fmtTokens(usage.output_tokens)} out`);
  if (usage.cache_read_tokens)
    parts.push(`${fmtTokens(usage.cache_read_tokens)} cache-read`);
  if (usage.reasoning_tokens)
    parts.push(`${fmtTokens(usage.reasoning_tokens)} reasoning`);
  return parts.length > 0 ? ` · summary cost: ${parts.join(" · ")}` : "";
};

type Tab = "turns" | "raw" | "retros";

/** One review note line: who, where it points, what they said. */
const CommentLine = ({
  comment,
  mine,
  onDelete,
}: {
  comment: CommentRow;
  mine: boolean;
  onDelete: () => void;
}) => (
  <div className="comment">
    <span className="kind">{comment.turn_id ? "turn" : "session"}</span>
    <span className="detail">
      {comment.turn_id ? `on ${comment.turn_id} · ` : ""}
      {comment.body}
    </span>
    <span className="meta">
      {comment.author_id} · {clock(comment.created_at)}
      {mine && (
        <>
          {" · "}
          <ConfirmButton
            className="link"
            message="delete this note?"
            onClick={onDelete}
          >
            delete
          </ConfirmButton>
        </>
      )}
    </span>
  </div>
);

/** The selected session: identity facts, live state, and its activity. */
export const SessionDetail = ({ summary }: { summary: SessionSummary }) => {
  const stream = useEventStream(summary.session_id);
  const review = useReview(summary.session_id);
  const retro = useRetrospectives(summary.session_id);
  const commits = useCommits(summary.session_id);
  const { totals: subagentTotals } = useSubagentTotals(summary.session_id);
  const [tab, setTab] = useState<Tab>("turns");
  // A waterfall column click lands here: switch to the turns tab, then let
  // the effect below scroll the matching turn card into view once rendered.
  const [pendingTurn, setPendingTurn] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedbackSent, setFeedbackSent] = useState(false);
  const timeline = useMemo(() => buildTimeline(stream.events), [stream.events]);
  const start = timeline.starts.at(-1);
  const lastEnd = timeline.ends.at(-1);
  const ended = isEnded(timeline);
  const latestSummary = timeline.summaries.at(-1);
  // The task statement, promoted: the first turn's user message in full
  // (the listener caps it at 2000 chars), falling back to the 160-char
  // task_preview for sessions whose first turn produced no text. Render
  // markers ([image #1] / [file #2]) are noise in prose and stripped; the
  // attachments still show in the turn view below.
  const taskQuote = (
    timeline.turns.find((turn) => turn.userMessage !== undefined)
      ?.userMessage ??
    summary.task_preview ??
    ""
  )
    .replace(/\[(?:image|file) #\d+\]/g, "")
    // listener transport markers leak into stored text on older captures —
    // they are wrappers, not content, so drop the tags themselves
    .replace(/<\/?system-reminder[^>]*>/g, " ")
    .replace(/<\/?(?:untrusted_objective|goal)>/g, " ")
    .replace(/(?:^|\s)#{1,6}\s+/g, " ")
    .replace(/^\/goal\s+/, "")
    .replace(/\s+/g, " ")
    .trim();
  // Event sums are the ground truth once loaded; the Server's token columns
  // undercount sessions that predate that migration.
  const totals = stream.events.length > 0 ? sessionTotals(stream.events) : null;
  // The all-in figure: the session's own usage (same source as the Tokens
  // row) plus every derived subagent session's spend, served by the
  // /subagent-totals rollup. Hidden when the session has no children.
  const subTotals =
    subagentTotals !== null && subagentTotals.sessions > 0
      ? {
          input:
            (totals?.inputTokens ?? summary.total_input_tokens) +
            subagentTotals.input_tokens,
          output:
            (totals?.outputTokens ?? summary.total_output_tokens) +
            subagentTotals.output_tokens,
          cacheRead:
            (totals?.cacheReadTokens ?? summary.total_cache_read_tokens) +
            subagentTotals.cache_read_tokens,
        }
      : null;
  // v3 decision 32: per-turn token burn — the founding question ("where did
  // it go?") rendered as one stacked column per turn.
  const waterfall = useMemo(
    () => waterfallBars(timeline.turns, timeline.orphans.requests),
    [timeline],
  );
  const waterfallSum = waterfallTotal(waterfall);

  // A waterfall column click switches to the turns tab; the target card only
  // exists after that render, so the scroll runs as an effect and clears the
  // request once honored.
  useEffect(() => {
    if (pendingTurn === null || tab !== "turns") return;
    const el = document.querySelector(
      `[data-turn-id="${CSS.escape(pendingTurn)}"]`,
    );
    el?.scrollIntoView({ block: "start" });
    setPendingTurn(null);
  }, [pendingTurn, tab]);

  const sessionComments = review.comments.filter((c) => c.turn_id === null);
  const run = useAsyncAction(setActionError);
  const addSessionNote = () => {
    if (!note.trim()) return;
    run(async () => {
      await review.api.addComment(summary.session_id, null, note.trim());
      setNote("");
      review.refresh();
    });
  };
  const deleteNote = (commentId: number) => {
    run(async () => {
      await review.api.deleteComment(summary.session_id, commentId);
      review.refresh();
    });
  };

  return (
    <div>
      <div className="sess-head">
        <h2 className="sess-title">{summary.title ?? "(untitled session)"}</h2>
        <span className={`chip ${ended ? "chip-down" : "chip-live"}`}>
          {ended ? `ended · ${lastEnd?.reason ?? "unknown"}` : "running"}
        </span>
        {stream.status === "down" && (
          <span className="chip chip-down">stream connection lost</span>
        )}
      </div>
      {taskQuote !== "" && (
        <blockquote className="task-quote">
          <span className="task-quote-label">Task</span>
          {taskQuote}
        </blockquote>
      )}
      <div className="review-bar">
        <span className={`chip ${review.review ? "chip-live" : ""}`}>
          {review.review
            ? `Reviewed by ${review.review.reviewer_id} · ${clock(review.review.reviewed_at)}`
            : "Unreviewed"}
        </span>
        {review.me === null ? (
          <span className="dim">
            You can review and leave notes once your token verifies — reload the
            page to retry.
          </span>
        ) : review.me.is_dri ? (
          review.review ? (
            <button
              onClick={() =>
                run(async () => {
                  await review.api.unmarkReviewed(summary.session_id);
                  review.refresh();
                })
              }
            >
              Unmark reviewed
            </button>
          ) : (
            <button
              className="primary"
              onClick={() =>
                run(async () => {
                  await review.api.markReviewed(summary.session_id);
                  review.refresh();
                })
              }
            >
              Mark reviewed
            </button>
          )
        ) : null}
        {/* ADR 0009: anyone signed in can flag what they are looking at. */}
        <button onClick={() => setFeedbackOpen(true)}>Send feedback</button>
        {feedbackSent && (
          <span className="chip chip-live">✓ feedback sent</span>
        )}
        {actionError && <span className="dim">{actionError}</span>}
      </div>
      {feedbackOpen && (
        <FeedbackModal
          sessionId={summary.session_id}
          onClose={() => setFeedbackOpen(false)}
          onSent={() => {
            setFeedbackOpen(false);
            setFeedbackSent(true);
            setTimeout(() => setFeedbackSent(false), 4000);
          }}
        />
      )}
      <dl className="facts">
        <div>
          <dt>Session</dt>
          <dd className="mono">{summary.session_id}</dd>
        </div>
        <div>
          <dt>Agent</dt>
          <dd>{summary.agent}</dd>
        </div>
        <div>
          <dt>User</dt>
          <dd>{summary.user_id ?? "?"}</dd>
        </div>
        <div>
          <dt>First seen</dt>
          <dd className="mono">{clock(summary.first_seen_at)}</dd>
        </div>
        <div>
          <dt>Tokens</dt>
          <dd className="mono">
            {totals
              ? `${fmtTokens(totals.inputTokens)} in · ${fmtTokens(totals.outputTokens)} out · ${fmtTokens(totals.cacheReadTokens)} cache-read`
              : `${fmtTokens(summary.total_input_tokens)} in · ${fmtTokens(summary.total_output_tokens)} out · ${fmtTokens(summary.total_cache_read_tokens)} cache-read`}
          </dd>
        </div>
        {subTotals !== null && subagentTotals !== null && (
          <div>
            <dt>Tokens incl. subagents</dt>
            <dd className="mono">
              {`${fmtTokens(subTotals.input)} in · ${fmtTokens(subTotals.output)} out · ${fmtTokens(subTotals.cacheRead)} cache-read`}
              <span className="dim">
                {` · ${subagentTotals.sessions} subagent${subagentTotals.sessions === 1 ? "" : "s"}: +${fmtTokens(subagentTotals.input_tokens)} in / +${fmtTokens(subagentTotals.output_tokens)} out`}
              </span>
            </dd>
          </div>
        )}
        {start && (
          <div className="wide">
            <dt>Environment</dt>
            <dd>
              {start.hostname} · {start.cwd}
              {start.git_remote ? ` · ${start.git_remote}` : ""}
            </dd>
          </div>
        )}
      </dl>
      {latestSummary && (
        <section className="machine-summary">
          <h3>
            Machine summary
            <span className="mono dim">· {latestSummary.model}</span>
            {latestSummary.usage && (
              <span className="mono dim">
                {summaryUsageNote(latestSummary.usage)}
              </span>
            )}
          </h3>
          <p>{latestSummary.body}</p>
          <p className="dim" style={{ fontSize: "11.5px" }}>
            Produced on the developer's machine with their own LLM key — a
            reading aid, never evidence; review the event stream.
          </p>
        </section>
      )}
      {waterfallSum > 0 && (
        <div className="panel-card">
          <div className="card-head">
            <h3 className="card-title">Token waterfall</h3>
            <span className="dim" style={{ fontSize: "12px" }}>
              {fmtTokens(waterfallSum)} total · one column per turn, tallest =
              biggest burn · hover for the breakdown
            </span>
          </div>
          <TokenWaterfall
            bars={waterfall}
            onSelectTurn={(turnId) => {
              setPendingTurn(turnId);
              setTab("turns");
            }}
          />
        </div>
      )}
      {commits.commits.length > 0 && (
        <div className="panel-card">
          <div className="card-head">
            <h3 className="card-title">Commits</h3>
            <span className="dim" style={{ fontSize: "12px" }}>
              each git commit this session's tool calls made
            </span>
          </div>
          <div className="commit-list">
            {commits.commits.map((c) => (
              <div className="commit-line" key={c.tool_call_id}>
                {c.sha !== null ? (
                  <code className="commit-sha" title={c.sha}>
                    {c.sha.slice(0, 8)}
                  </code>
                ) : (
                  <span className="chip">git commit</span>
                )}
                <span
                  className={`commit-subject${c.subject === null ? " missing" : ""}`}
                  title={
                    c.subject === null
                      ? "The commit message was not captured when the tool call ran"
                      : undefined
                  }
                >
                  {c.subject ?? "subject not captured"}
                </span>
                {c.branch !== null && <span className="dim">{c.branch}</span>}
                <span className="commit-time">{clock(c.occurred_at)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      {totals && totals.requests > 0 && (
        <div className="panel-card">
          <div className="card-head">
            <h3 className="card-title">Usage</h3>
            <span className="dim" style={{ fontSize: "12px" }}>
              per-model request totals
            </span>
          </div>
          <UsageView events={stream.events} />
        </div>
      )}
      <nav className="segment">
        <button
          type="button"
          className={tab === "turns" ? "active" : ""}
          onClick={() => setTab("turns")}
        >
          Turns
          <span className="seg-count">{timeline.turns.length}</span>
        </button>
        <button
          type="button"
          className={tab === "raw" ? "active" : ""}
          onClick={() => setTab("raw")}
        >
          Raw events
          <span className="seg-count">{stream.events.length}</span>
        </button>
        <button
          type="button"
          className={tab === "retros" ? "active" : ""}
          onClick={() => setTab("retros")}
        >
          Retrospectives
          <span className="seg-count">{retro.retros.length}</span>
        </button>
      </nav>
      {tab === "turns" ? (
        <TurnsView
          sessionId={summary.session_id}
          timeline={timeline}
          comments={review.comments}
          canComment={review.me !== null}
          currentUser={review.me?.user ?? null}
          sessionEnded={ended}
          onComment={(turnId, body) =>
            run(async () => {
              await review.api.addComment(summary.session_id, turnId, body);
              review.refresh();
            })
          }
          onDeleteComment={deleteNote}
        />
      ) : tab === "raw" ? (
        <RawEventsView events={stream.events} />
      ) : (
        <RetrospectivesView
          sessionId={summary.session_id}
          retro={retro}
          me={review.me}
          events={stream.events}
        />
      )}
      <section className="review-notes">
        <h3>Review notes</h3>
        {review.status === "down" && (
          <p className="dim">Notes unavailable · {review.lastError}</p>
        )}
        {sessionComments.length === 0 ? (
          <p className="dim">No session-level notes yet.</p>
        ) : (
          sessionComments.map((c) => (
            <CommentLine
              key={c.comment_id}
              comment={c}
              mine={review.me?.user === c.author_id}
              onDelete={() => deleteNote(c.comment_id)}
            />
          ))
        )}
        {review.me !== null ? (
          <form
            className="comment-form"
            onSubmit={(e) => {
              e.preventDefault();
              addSessionNote();
            }}
          >
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Add a session-level review note"
            />
            <button className="primary" type="submit">
              Add note
            </button>
          </form>
        ) : (
          <p className="dim">
            You can leave notes once your token verifies — reload the page to
            retry.
          </p>
        )}
      </section>
    </div>
  );
};
