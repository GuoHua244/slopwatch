import { useRef, useState } from "react";
import { createApi, type SubagentTotals } from "../api";
import { usePolledResource } from "./usePolled";

/**
 * Token sums over one session's derived subagent sessions, for the detail
 * view's all-in figure. Polls on the same 5s contract as the event stream —
 * children keep burning while the parent runs. Errors keep the last totals
 * (a transient failure must not blink the row away); a session switch clears.
 */
export const useSubagentTotals = (
  sessionId: string | null,
  intervalMs = 5000,
): { totals: SubagentTotals | null } => {
  const api = useRef(createApi()).current;
  const [totals, setTotals] = useState<SubagentTotals | null>(null);
  usePolledResource({
    createFetch: () => async () =>
      sessionId === null ? null : await api.subagentTotals(sessionId),
    onSuccess: (next) => {
      if (next !== null) setTotals(next);
    },
    reset: () => setTotals(null),
    deps: [sessionId],
    intervalMs,
    enabled: sessionId !== null,
  });
  return { totals };
};
