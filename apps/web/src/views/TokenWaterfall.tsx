import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { fmtTokens } from "../lib/format";
import type { WaterfallBar } from "../lib/waterfall";

/** Bottom-up stack order inside a bar: input is the foundation, output on top. */
const SEGMENTS = [
  { key: "inputTokens", className: "wf-in", label: "in" },
  { key: "cacheReadTokens", className: "wf-cache-read", label: "cache read" },
  {
    key: "cacheWriteTokens",
    className: "wf-cache-write",
    label: "cache write",
  },
  { key: "outputTokens", className: "wf-out", label: "out" },
] as const satisfies readonly {
  key: keyof Omit<WaterfallBar, "turnId" | "label" | "total">;
  className: string;
  label: string;
}[];

/**
 * The hover card for one column: the turn's label, its total, and one dot-keyed
 * line per NON-ZERO token kind — the founding question ("where did it go?")
 * answered in one glance. Zero rows are dropped: "cache-write 0" is noise.
 */
const WfTip = ({ bar, openable }: { bar: WaterfallBar; openable: boolean }) => (
  <span className="wf-tip">
    <span className="wf-tip-label">{bar.label}</span>
    <span className="wf-tip-total">{fmtTokens(bar.total)}</span>
    {SEGMENTS.map((seg) => {
      const value = bar[seg.key];
      if (value === 0) return null;
      return (
        <span className="wf-tip-row" key={seg.key}>
          <span className={`wf-dot ${seg.className}`} />
          {seg.label} {fmtTokens(value)}
        </span>
      );
    })}
    {openable && <span className="wf-tip-hint">click to open the turn</span>}
  </span>
);

/**
 * The session token waterfall (v3 decision 32): one column per turn in
 * first-appearance order, height proportional to that turn's burn, stacked
 * by token kind. A zero-usage turn still shows as a gap in the sequence —
 * its shape carries information. "(unattributed)" closes the strip when the
 * timeline left orphaned requests, so the total never lies.
 *
 * Columns are width-capped and rounded — few-turn sessions must not read as
 * slabs. The tooltip is the app-owned dark card (the native title bubble is
 * light-on-dark hostile), portalled to <body> so the strip's own
 * overflow-x scroll can never clip it. The legend under the strip carries
 * each kind's session total; the tallest column wears its value as a peak
 * label, anchoring "tallest = biggest burn" to a concrete number. Clicking
 * a column opens that turn in the turns tab; "(unattributed)" has no turn.
 */
export const TokenWaterfall = ({
  bars,
  onSelectTurn,
}: {
  bars: WaterfallBar[];
  onSelectTurn?: (turnId: string) => void;
}) => {
  // 38% headroom: the tallest column tops out at ~73% of the plot, which is
  // exactly the room the peak label needs above it (the strip clips overflow
  // — its scroll box is how wide turn counts stay navigable).
  const max = Math.max(...bars.map((bar) => bar.total), 1) * 1.38;
  const sums = LEGEND_SUMS(bars);
  const peak = bars.reduce(
    (best, bar, index) => (bar.total > bars[best]!.total ? index : best),
    0,
  );
  // Column width scales with how many there are: two turns read as two
  // deliberate columns, two hundred read as a profile.
  const colCap = bars.length <= 4 ? 140 : bars.length <= 10 ? 76 : 64;
  // The hovered column's geometry drives the portalled tooltip; one state
  // for the whole strip keeps 200 columns from meaning 200 listeners' state.
  const [hover, setHover] = useState<{ index: number; rect: DOMRect } | null>(
    null,
  );
  const stripRef = useRef<HTMLDivElement | null>(null);
  const hoverBar = hover === null ? null : bars[hover.index]!;
  // The card anchors to the BAR's top edge (not the full-height hover
  // column): a 6px sliver with a tip floating 100px over it would read as
  // attached to nothing. Placement walks a preference ladder inside the
  // enclosing panel card: above the bar (clamped into the card), then
  // beside the column when the bar is too tall for that, then under the
  // strip — so a tall column's card never blankets the panel above it.
  const tipPlace = (() => {
    if (hover === null) return null;
    const strip = stripRef.current?.getBoundingClientRect();
    if (strip === undefined) return null;
    const card = stripRef.current
      ?.closest(".panel-card")
      ?.getBoundingClientRect();
    const cardTop = (card?.top ?? 0) + 8;
    const barTop = barTopY(hover.rect, bars[hover.index]!.total, max);
    // above, clamped so the card never crosses the panel's top edge
    const aboveTop = Math.max(barTop - 8, cardTop);
    const coversBar = aboveTop + TIP_H > barTop;
    const rightRoom =
      (card?.right ?? window.innerWidth) - 8 - (hover.rect.right + 12) >= TIP_W;
    const leftRoom = hover.rect.left - 12 - 8 - (card?.left ?? 0) >= TIP_W;
    if (coversBar && (rightRoom || leftRoom)) {
      const left = rightRoom
        ? hover.rect.right + 12
        : hover.rect.left - 12 - TIP_W;
      const top = Math.min(
        Math.max(barTop - 30, cardTop),
        (card?.bottom ?? window.innerHeight) - TIP_H - 8,
      );
      return { left, top, xf: "tip-side" };
    }
    if (aboveTop + TIP_H < window.innerHeight - 8)
      return {
        left: tipLeft(hover.rect, strip),
        top: aboveTop,
        xf: "tip-above",
      };
    return {
      left: tipLeft(hover.rect, strip),
      top: hover.rect.bottom + 6,
      xf: "tip-below",
    };
  })();
  return (
    <div>
      <div
        className="waterfall"
        ref={stripRef}
        role="img"
        aria-label={`Token burn per turn: ${bars
          .map((bar, index) => `turn ${index + 1} ${fmtTokens(bar.total)}`)
          .join(", ")}`}
      >
        {bars.map((bar, index) => {
          const openable = onSelectTurn !== undefined && bar.total > 0;
          const isPeak = index === peak && bar.total > 0;
          return (
            <div
              className={`wf-col${openable ? " openable" : ""}`}
              key={`${bar.turnId}-${index}`}
              style={{ maxWidth: colCap }}
              onMouseEnter={(e) =>
                setHover({
                  index,
                  rect: e.currentTarget.getBoundingClientRect(),
                })
              }
              onMouseLeave={() => setHover(null)}
              onClick={openable ? () => onSelectTurn?.(bar.turnId) : undefined}
            >
              {isPeak && (
                <span
                  className="wf-peak"
                  style={{
                    bottom: `calc(${Math.max((bar.total / max) * 100, 5)}% + 19px)`,
                  }}
                >
                  {fmtTokens(bar.total)}
                </span>
              )}
              <div
                className="wf-stack"
                style={{ height: `${Math.max((bar.total / max) * 100, 5)}%` }}
              >
                {bar.total === 0 ? (
                  <div className="wf-zero" />
                ) : (
                  // column flex renders the first child at the TOP, so the
                  // stack walks bottom-up from input: reverse the list —
                  // output (the accent, the expensive kind) crowns the bar
                  [...SEGMENTS].reverse().map((seg) => {
                    const value = bar[seg.key];
                    if (value === 0) return null;
                    return (
                      <div
                        key={seg.key}
                        className={`wf-seg ${seg.className}`}
                        style={{ flexGrow: value }}
                      />
                    );
                  })
                )}
              </div>
              <span className="wf-tick">
                {/* few columns wear their value — the chart fills the card
                    even when the strip is short */}
                {bars.length <= 4
                  ? `${index + 1} · ${fmtTokens(bar.total)}`
                  : index + 1}
              </span>
            </div>
          );
        })}
      </div>
      <div className="wf-legend">
        {SEGMENTS.map((seg, i) =>
          (sums[i] ?? 0) === 0 ? null : (
            <span className="wf-key" key={seg.key}>
              <span className={`wf-dot ${seg.className}`} />
              {seg.label} {fmtTokens(sums[i] ?? 0)}
            </span>
          ),
        )}
        {onSelectTurn !== undefined && (
          <span className="wf-key dim">click a column to open its turn</span>
        )}
      </div>
      {hover !== null &&
        hoverBar !== null &&
        tipPlace !== null &&
        createPortal(
          <span
            className="tip-anchor"
            style={{
              left: tipPlace.left,
              top: tipPlace.top,
              transform:
                tipPlace.xf === "tip-above"
                  ? "translate(-50%, -100%)"
                  : undefined,
            }}
          >
            <WfTip bar={hoverBar} openable={onSelectTurn !== undefined} />
          </span>,
          document.body,
        )}
    </div>
  );
};

/** Placement budget for the hover card — a generous over-estimate, so the
 * ladder never places a card that then turns out taller than assumed. */
const TIP_W = 285;
const TIP_H = 195;

/** The viewport Y of a column's bar top edge: tick row (12px) + gap (3px)
 * sit under the stack, and the stack's percentage resolves against the
 * column's full height. */
const barTopY = (rect: DOMRect, total: number, max: number): number =>
  rect.bottom - 15 - rect.height * (Math.max((total / max) * 100, 5) / 100);

/** Horizontally clamp the card over the strip it belongs to (never drifts
 * onto a neighbouring pane), falling back to the viewport on narrow strips. */
const tipLeft = (rect: DOMRect, strip: DOMRect | null | undefined): number => {
  const cx = rect.left + rect.width / 2;
  const lo = (strip?.left ?? 0) + 12 + 150;
  const hi =
    Math.min(strip?.right ?? window.innerWidth, window.innerWidth) - 12 - 150;
  return Math.min(Math.max(cx, lo), Math.max(hi, lo));
};

/** The legend's per-kind session totals. */
const LEGEND_SUMS = (bars: WaterfallBar[]): number[] =>
  SEGMENTS.map((seg) => bars.reduce((sum, bar) => sum + bar[seg.key], 0));
