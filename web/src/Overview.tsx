/**
 * Portfolio overview: two loyalty programs (two GoodData workspaces) side by side.
 * KPI tiles, sparklines and the comparison are custom components fed by GoodData's semantic layer
 * (execution API through `gd()`, so it runs locally through server.py and on GitHub Pages as the visitor).
 *
 * The option appears in the menu only when the app's workspace is one of the programs below.
 */
import { useEffect, useState } from "react";
import { gd, gdFetch } from "./api";

type Kind = "money" | "pct" | "num";
interface KpiDef { metric: string; label: string; dateDs: string; kind: Kind }
export interface Program {
  id: string;
  name: string;
  program: string;
  workspace: string;
  accent: string;
  window: [number, number]; // last 12 complete months (retail data lags a month)
  kpis: KpiDef[];
  duel: string[]; // burn-to-earn, breakage, first purchase <= 30 days
  duelDateDs?: string;
  dashboard?: string; // dashboard opened by "Dashboards →" (only for the app's own workspace)
}

export const PROGRAMS: Program[] = [
  {
    id: "retail", name: "Retail & Ecommerce", program: "SHARE-style retail coalition", workspace: "gooddata_test", accent: "#00BFC2", window: [-13, -2],
    dashboard: "eco_executive_pulse",
    kpis: [
      { metric: "eco_member_sales", label: "Member sales", dateDs: "month_start", kind: "money" },
      { metric: "eco_avg_monthly_active", label: "Active members / month", dateDs: "month_start", kind: "num" },
      { metric: "eco_burn_to_earn", label: "Burn-to-earn", dateDs: "month_start", kind: "pct" },
      { metric: "eco_online_share", label: "Online share of sales", dateDs: "month_start", kind: "pct" },
    ],
    duel: ["eco_burn_to_earn", "eco_breakage", "eco_first_purchase_30d"], duelDateDs: "month_start",
  },
  {
    id: "aviation", name: "Aviation", program: "Northstar Rewards", workspace: "aviation_poc_northstar", accent: "#003C70", window: [-12, -1],
    kpis: [
      { metric: "points_issued_bits", label: "Points issued", dateDs: "converted_h_bit_date", kind: "num" },
      { metric: "flight_revenue", label: "Flight revenue", dateDs: "h_flight_date", kind: "money" },
      { metric: "mm_active_rate", label: "Monthly active rate", dateDs: "month_start", kind: "pct" },
      { metric: "be_ratio", label: "Burn-to-earn", dateDs: "converted_h_bit_date", kind: "pct" },
    ],
    duel: ["0c_be_ratio", "0c_breakage_rate", "0c_enrolled30dayspurchaserate"],
  },
];

export const hasOverview = (workspace: string) => PROGRAMS.some((p) => p.workspace === workspace);

/** Runs metrics through the execution API, optionally sliced by one label and filtered to a month window. */
async function execute(ws: string, metrics: string[], o: { attr?: string; dateDs?: string; from?: number; to?: number } = {}) {
  const filters = o.dateDs
    ? [{ relativeDateFilter: { dataset: { identifier: { id: o.dateDs, type: "dataset" } }, granularity: "MONTH", from: o.from ?? -12, to: o.to ?? -1 } }]
    : [];
  const attrs = o.attr ? [{ label: { identifier: { id: o.attr, type: "label" } }, localIdentifier: "a0" }] : [];
  const r = await gd(`/api/v1/actions/workspaces/${ws}/execution/afm/execute`, {
    method: "POST",
    body: JSON.stringify({
      execution: {
        attributes: attrs,
        measures: metrics.map((m, i) => ({ localIdentifier: `m${i}`, definition: { measure: { item: { identifier: { id: m, type: "metric" } } } } })),
        filters,
      },
      resultSpec: { dimensions: [{ localIdentifier: "d0", itemIdentifiers: attrs.map((a) => a.localIdentifier) }, { localIdentifier: "d1", itemIdentifiers: ["measureGroup"] }] },
    }),
  });
  const id = r.executionResponse.links.executionResult;
  for (let i = 0; i < 60; i++) {
    const res = await gdFetch(`/api/v1/actions/workspaces/${ws}/execution/afm/execute/result/${id}?offset=0,0&limit=500,${metrics.length}`);
    if (res.status === 200) {
      const j = await res.json();
      const data: (string | null)[][] = j.data.length && !Array.isArray(j.data[0]) ? [j.data] : j.data;
      return data.map((row) => row.map((v) => (v == null ? null : Number(v))));
    }
    if (!res.ok) throw new Error(`${res.status}`);
    await new Promise((s) => setTimeout(s, 1000));
  }
  throw new Error("execution timeout");
}

function fmt(v: number | null | undefined, kind: Kind): string {
  if (v == null || Number.isNaN(v)) return "–";
  if (kind === "pct") return `${(v * 100).toFixed(1)}%`;
  const a = Math.abs(v);
  const s = a >= 1e9 ? `${(v / 1e9).toFixed(1)}B` : a >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : a >= 1e3 ? `${(v / 1e3).toFixed(1)}K` : v.toFixed(0);
  return kind === "money" ? `$${s}` : s;
}

function Spark({ values, color }: { values: (number | null)[]; color: string }) {
  const v = values.map((x) => x ?? 0);
  if (v.length < 2) return <svg className="ov-spark" />;
  const w = 120, h = 36, min = Math.min(...v), max = Math.max(...v), span = max - min || 1;
  const pts = v.map((y, i) => [(i / (v.length - 1)) * w, h - 4 - ((y - min) / span) * (h - 8)]);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const id = `ovg${color.replace("#", "")}`;
  return (
    <svg className="ov-spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
      <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={color} stopOpacity="0.35" /><stop offset="100%" stopColor={color} stopOpacity="0" /></linearGradient></defs>
      <path d={`${line} L${w},${h} L0,${h} Z`} fill={`url(#${id})`} />
      <path d={line} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" />
      <circle cx={pts[pts.length - 1][0]} cy={pts[pts.length - 1][1]} r="3" fill={color} />
    </svg>
  );
}

/** Last 12 complete months vs the 12 before, plus a monthly sparkline. */
function KpiTile({ p, def }: { p: Program; def: KpiDef }) {
  const [f, t] = p.window;
  const [s, setS] = useState<{ cur: number | null; prev: number | null; spark: (number | null)[] } | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    let live = true;
    Promise.all([
      execute(p.workspace, [def.metric], { dateDs: def.dateDs, from: f, to: t }),
      execute(p.workspace, [def.metric], { dateDs: def.dateDs, from: f - 12, to: t - 12 }),
      execute(p.workspace, [def.metric], { dateDs: def.dateDs, from: f, to: t, attr: `${def.dateDs}.month` }),
    ])
      .then(([c, pr, sp]) => live && setS({ cur: c[0]?.[0] ?? null, prev: pr[0]?.[0] ?? null, spark: sp.map((r) => r[0]) }))
      .catch(() => live && setErr(true));
    return () => { live = false; };
  }, [p.workspace, def.metric]);
  const delta = s && s.cur != null && s.prev ? (s.cur - s.prev) / Math.abs(s.prev) : null;
  return (
    <div className="ov-kpi">
      <div className="ov-kpi-label">{def.label}</div>
      {err ? <div className="ov-kpi-value muted">n/a</div> : !s ? <div className="ov-kpi-value ov-skeleton" /> : (
        <>
          <div className="ov-kpi-value">{fmt(s.cur, def.kind)}</div>
          <div className="ov-kpi-foot">
            {delta != null && <span className={`ov-delta ${delta > 0 ? "up" : "down"}`}>{delta > 0 ? "▲" : "▼"} {Math.abs(delta * 100).toFixed(1)}%</span>}
            <span className="muted">vs prior 12 mo</span>
          </div>
          <Spark values={s.spark} color={p.accent} />
        </>
      )}
    </div>
  );
}

/** The same loyalty concepts measured in both workspaces. */
function Duel() {
  const [v, setV] = useState<Record<string, (number | null)[]> | null>(null);
  useEffect(() => {
    Promise.all(
      PROGRAMS.map((p) =>
        execute(p.workspace, p.duel, p.duelDateDs ? { dateDs: p.duelDateDs, from: p.window[0], to: p.window[1] } : {})
          .then((r) => [p.id, r[0] || []] as const)
          .catch(() => [p.id, []] as const),
      ),
    ).then((pairs) => setV(Object.fromEntries(pairs)));
  }, []);
  const rows = [["Burn-to-earn", 0], ["Breakage", 1], ["First purchase ≤ 30 days", 2]] as const;
  return (
    <section className="ov-duel">
      <h3>Programs side by side</h3>
      <p className="muted small">Same loyalty KPI definitions, two GoodData workspaces · last 12 complete months</p>
      <div className="ov-duel-body">
        {rows.map(([label, i]) => (
          <div key={label} className="ov-duel-row">
            <span className="ov-duel-label">{label}</span>
            {PROGRAMS.map((p) => {
              const val = v?.[p.id]?.[i] ?? null;
              return (
                <div key={p.id} className="ov-duel-bar">
                  <div className="ov-bar-track"><div className="ov-bar-fill" style={{ width: `${Math.min(100, (val ?? 0) * 100)}%`, background: p.accent }} /></div>
                  <span className="ov-bar-val">{v ? fmt(val, "pct") : "…"}</span>
                  <span className="ov-bar-name">{p.name}</span>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </section>
  );
}

export function Overview({ appWorkspace, openDashboard }: { appWorkspace: string; openDashboard: (id: string) => void }) {
  const hour = new Date().getHours();
  return (
    <div className="ov">
      <div className="ov-hero">
        <span className="ov-eyebrow">GRAVTY Insights · portfolio overview</span>
        <h1>{hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening"} — here's how your programs performed</h1>
        <p>Two loyalty programs, two GoodData workspaces, one experience. KPI tiles and comparisons are custom components on GoodData's semantic layer.</p>
      </div>
      <div className="ov-programs">
        {PROGRAMS.map((p) => (
          <section key={p.id} className="ov-program">
            <header>
              <div><span className="ov-dot" style={{ background: p.accent }} /> <b>{p.name}</b><span className="muted"> · {p.program}</span></div>
              {p.workspace === appWorkspace && p.dashboard && <button className="btn sm" onClick={() => openDashboard(p.dashboard!)}>Dashboards →</button>}
            </header>
            <div className="ov-kpis">{p.kpis.map((k) => <KpiTile key={k.metric} p={p} def={k} />)}</div>
          </section>
        ))}
      </div>
      <Duel />
    </div>
  );
}
