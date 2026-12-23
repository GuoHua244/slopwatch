import { useState } from "react";
import type { ModelRollupRow } from "../api";
import { useRollups } from "../hooks/useRollups";
import { type ModelStats, modelsInWindow, modelStats } from "../lib/compare";
import { fmtCost, fmtTokens } from "../lib/format";
import { sparklinePoints } from "../lib/sparkline";
import { Select } from "./Select";

const WINDOWS = [7, 30, 90] as const;

const NO_PRICE = "no price data";

/**
 * One comparison row: both models' value for one metric, plus their ratio —
 * the delta the reader would otherwise compute by hand. Ratio is "A ÷ B";
 * deliberately neutral (no verdict — more tokens is not worse per se).
 */
const metricRows = (
  a: ModelStats,
  b: ModelStats,
): {
  label: string;
  title?: string;
  a: string;
  b: string;
  ratio: number | null;
}[] => {
  const delta = (x: number | null, y: number | null): number | null => {
    if (x === null || y === null || x <= 0 || y <= 0) return null;
    return Math.round((x / y) * 100) / 100;
  };
  return [
    {
      label: "Requests",
      a: a.requests.toLocaleString(),
      b: b.requests.toLocaleString(),
      ratio: delta(a.requests, b.requests),
    },
    {
      label: "Tokens in",
      a: fmtTokens(a.inputTokens),
      b: fmtTokens(b.inputTokens),
      ratio: delta(a.inputTokens, b.inputTokens),
    },
    {
      label: "Tokens out",
      a: fmtTokens(a.outputTokens),
      b: fmtTokens(b.outputTokens),
      ratio: delta(a.outputTokens, b.outputTokens),
    },
    {
      label: "Cache read",
      a: fmtTokens(a.cacheReadTokens),
      b: fmtTokens(b.cacheReadTokens),
      ratio: delta(a.cacheReadTokens, b.cacheReadTokens),
    },
    {
      label: "Cache write",
      a: fmtTokens(a.cacheWriteTokens),
      b: fmtTokens(b.cacheWriteTokens),
      ratio: delta(a.cacheWriteTokens, b.cacheWriteTokens),
    },
    {
      label: "Tokens / request",
      title: "Total tokens (in+out+cache) divided by requests",
      a:
        a.tokensPerRequest === null
          ? "—"
          : fmtTokens(Math.round(a.tokensPerRequest)),
      b:
        b.tokensPerRequest === null
          ? "—"
          : fmtTokens(Math.round(b.tokensPerRequest)),
      ratio: delta(a.tokensPerRequest, b.tokensPerRequest),
    },
    {
      label: "Cost est.",
      title: "List-price estimate over the window — plan billing may differ",
      a: a.costUsd === null ? NO_PRICE : fmtCost(a.costUsd),
      b: b.costUsd === null ? NO_PRICE : fmtCost(b.costUsd),
      ratio: delta(a.costUsd, b.costUsd),
    },
  ];
};

const SideLabel = ({ stats, side }: { stats: ModelStats; side: "a" | "b" }) => (
  <span className="compare-side">
    <span className={`cmp-dot ${side}`} />
    <span className="compare-model">{stats.model}</span>
  </span>
);

const DailySpark = ({
  stats,
  side,
}: {
  stats: ModelStats;
  side: "a" | "b";
}) => {
  const peak = Math.max(...stats.daily, 0);
  return (
    <div className="compare-card">
      <SideLabel stats={stats} side={side} />
      <svg
        className={`compare-spark spark-${side}`}
        viewBox="0 0 160 32"
        width="160"
        height="32"
        role="img"
        aria-label={`${stats.model} total tokens per UTC day`}
      >
        <polyline points={sparklinePoints(stats.daily, 160, 32)} />
      </svg>
      <p className="dim compare-note">
        daily UTC burn · peak {fmtTokens(peak)} · {fmtTokens(stats.totalTokens)}{" "}
        over the window
      </p>
    </div>
  );
};

/**
 * v3 decision 35: two models side by side over the same window — the
 * observational answer to "which model burns less on our actual workloads".
 * The rows the reader sees are the rollups they are already allowed to see:
 * org-wide for an admin, their own for a member. Same window both sides, so
 * the comparison stays honest about workload mix; no "winner" is declared —
 * more tokens is not worse per se.
 */
export const CompareView = () => {
  const [days, setDays] = useState<number>(30);
  const { snapshot, lastError } = useRollups({ days });
  const rows: ModelRollupRow[] = snapshot.model_daily;
  const models = modelsInWindow(rows);
  const [aPick, setAPick] = useState<string | null>(null);
  const [bPick, setBPick] = useState<string | null>(null);
  const modelA = aPick ?? models[0] ?? null;
  const modelB = bPick ?? models[1] ?? null;
  const statsA = modelA === null ? null : modelStats(rows, modelA, days);
  const statsB = modelB === null ? null : modelStats(rows, modelB, days);

  const options = models.map((m) => ({ value: m, label: m }));
  const windowSelect = (
    <div className="filter-pill">
      <Select
        label="Comparison window"
        value={String(days)}
        onChange={(v) => setDays(Number(v))}
        options={WINDOWS.map((w) => ({ value: String(w), label: `${w}d` }))}
      />
    </div>
  );

  if (models.length < 2)
    return (
      <>
        {lastError && <p className="banner-error">{lastError}</p>}
        <div className="toolbar">{windowSelect}</div>
        <p className="empty">
          Not enough models in this window yet — the comparison needs two.
        </p>
      </>
    );

  return (
    <>
      {lastError && <p className="banner-error">{lastError}</p>}
      <div className="toolbar">
        {windowSelect}
        <div className="filter-pill">
          <Select
            label="Model A"
            value={modelA ?? ""}
            onChange={setAPick}
            options={options}
          />
        </div>
        <span className="dim">vs</span>
        <div className="filter-pill">
          <Select
            label="Model B"
            value={modelB ?? ""}
            onChange={setBPick}
            options={options}
          />
        </div>
      </div>
      {statsA && statsB && (
        <>
          <div className="compare-head">
            <SideLabel stats={statsA} side="a" />
            <span className="dim">vs</span>
            <SideLabel stats={statsB} side="b" />
          </div>
          <div className="table-scroll bare">
            <table className="compare-table">
              <thead>
                <tr>
                  <th scope="col">Metric</th>
                  <th scope="col" className="num">
                    {statsA.model}
                  </th>
                  <th scope="col" className="num">
                    {statsB.model}
                  </th>
                  <th scope="col" className="num" title="Model A ÷ model B">
                    A / B
                  </th>
                </tr>
              </thead>
              <tbody>
                {metricRows(statsA, statsB).map((row) => (
                  <tr key={row.label}>
                    <th title={row.title}>{row.label}</th>
                    <td
                      className={`num${row.a === NO_PRICE ? " unpriced" : ""}`}
                      title={
                        row.a === NO_PRICE
                          ? "No list price for this model in the app's pricing table"
                          : undefined
                      }
                    >
                      {row.a}
                    </td>
                    <td
                      className={`num${row.b === NO_PRICE ? " unpriced" : ""}`}
                      title={
                        row.b === NO_PRICE
                          ? "No list price for this model in the app's pricing table"
                          : undefined
                      }
                    >
                      {row.b}
                    </td>
                    <td className="num">
                      <span
                        className="cmp-delta"
                        title="Model A ÷ model B — how many times B's value A ran"
                      >
                        {row.ratio === null ? "—" : `×${row.ratio.toFixed(2)}`}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="compare-grid">
            <DailySpark stats={statsA} side="a" />
            <DailySpark stats={statsB} side="b" />
          </div>
          <p className="dim compare-lede">
            Observed workloads over the same window — the mix of tasks each
            model ran is whatever the team actually did, not a controlled
            benchmark. Cost estimates need the model in the app's pricing table;
            unpriced models show "no price data".
          </p>
        </>
      )}
      <section className="panel-card compare-all">
        <div className="card-head">
          <h3 className="card-title">All models in this window</h3>
          <span className="dim" style={{ fontSize: "12px" }}>
            every model the team ran in the last {days} days — pick a pair above
            to compare
          </span>
        </div>
        <div className="table-scroll bare">
          <table className="admin-table">
            <thead>
              <tr>
                <th scope="col">Model</th>
                <th scope="col" className="num">
                  Requests
                </th>
                <th scope="col" className="num">
                  Tokens in
                </th>
                <th scope="col" className="num">
                  Tokens out
                </th>
                <th scope="col" className="num" title="In + out + cache tokens">
                  Total
                </th>
                <th scope="col" className="num">
                  Cost est.
                </th>
                <th scope="col">Compare</th>
              </tr>
            </thead>
            <tbody>
              {models.map((model) => {
                const stats = modelStats(rows, model, days);
                if (stats === null) return null;
                return (
                  <tr key={model}>
                    <td className="mono">{model}</td>
                    <td className="num">{stats.requests.toLocaleString()}</td>
                    <td className="num">{fmtTokens(stats.inputTokens)}</td>
                    <td className="num">{fmtTokens(stats.outputTokens)}</td>
                    <td className="num">{fmtTokens(stats.totalTokens)}</td>
                    <td className="num">
                      {stats.costUsd === null ? (
                        <span
                          className="unpriced"
                          title="No list price for this model in the app's pricing table"
                        >
                          {NO_PRICE}
                        </span>
                      ) : (
                        fmtCost(stats.costUsd)
                      )}
                    </td>
                    <td className="actions">
                      <button
                        onClick={() => setAPick(model)}
                        title="Set as model A"
                      >
                        A
                      </button>
                      <button
                        onClick={() => setBPick(model)}
                        title="Set as model B"
                      >
                        B
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
};
