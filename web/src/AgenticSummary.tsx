import { useEffect, useState } from "react";
import { dashboardSummary, fmtValue, keyDrivers, latestQuarters, matchMetric, workspaceMetrics, type KdaResult, type Metric, type ParsedSummary } from "./agentic";
import { markdown } from "./markdown";
import { useChatbot } from "./Chatbot";

const inline = (t: string) => markdown(t).replace(/^<p>|<\/p>$/g, "");
const firstSentence = (text: string) => (text.replace(/\*\*/g, "").match(/^.*?[.!?](\s|$)/)?.[0] || text).trim();
const STEPS = ["Collecting dashboard visualizations…", "Querying data with the dashboard filters…", "Generating the AI summary…"];

type KdaState = { status: "idle" | "loading" | "done" | "error"; metric?: Metric; result?: KdaResult; error?: string };

/**
 * Agentic summary above the embedded dashboard: GoodData's AI dashboard summary in three sections
 * (Summary / Key points / Areas to watch). Clicking a key point runs key driver analysis for its metric.
 */
export function AgenticSummary({
  ws,
  dashboardId,
  dashboardTitle,
  openUrl,
  tabs = [],
}: {
  ws: string;
  dashboardId: string;
  dashboardTitle: string;
  openUrl: string;
  tabs?: { id: string; title: string }[];
}) {
  // one summary per tab: GoodData's summary API takes a tabId
  const [tab, setTab] = useState<string | undefined>(tabs[0]?.id);
  const [open, setOpen] = useState(() => localStorage.getItem("agenticSummaryOpen") !== "0");
  const toggle = () =>
    setOpen((o) => {
      localStorage.setItem("agenticSummaryOpen", o ? "0" : "1");
      return !o;
    });
  const [summary, setSummary] = useState<ParsedSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [metrics, setMetrics] = useState<Metric[]>([]);
  const [periodLabel, setPeriodLabel] = useState("");
  const [kda, setKda] = useState<KdaState>({ status: "idle" });
  const [regen, setRegen] = useState(0);
  const chatbot = useChatbot();

  useEffect(() => {
    let live = true;
    setSummary(null);
    setError(null);
    setKda({ status: "idle" });
    dashboardSummary(ws, dashboardId, regen > 0, tab)
      .then((s) => live && setSummary(s))
      .catch((e) => live && setError(e.status >= 500 ? "GoodData's AI service did not answer this time. Try Regenerate in a moment." : e.message));
    workspaceMetrics(ws).then((m) => live && setMetrics(m)).catch(() => {});
    latestQuarters(ws).then((p) => live && setPeriodLabel(`${p.analyzed.label} vs ${p.reference.label}`));
    return () => {
      live = false;
    };
  }, [ws, dashboardId, regen, tab]);

  // the AI summary takes 10-30 s: show where it is
  const loading = !summary && !error;
  useEffect(() => {
    if (!loading) return setProgress(100);
    setProgress(0);
    const t = window.setInterval(() => setProgress((p) => (p >= 92 ? 92 : p + 0.4)), 100);
    return () => window.clearInterval(t);
  }, [loading]);
  const step = STEPS[progress < 20 ? 0 : progress < 50 ? 1 : 2];

  const runKda = (metric: Metric) => {
    if (kda.status === "loading") return;
    setKda({ status: "loading", metric });
    keyDrivers(ws, metric)
      .then((result) => setKda({ status: "done", metric, result }))
      .catch((e) => setKda({ status: "error", metric, error: e.message }));
  };

  const keyPoints = (summary?.insights || []).slice(0, 5).map((text) => ({ text, metric: matchMetric(text, metrics) }));

  return (
    <section className={`agentic ${open ? "open" : "collapsed"}`}>
      <div className="ag-line">
        <button className="ag-badge" onClick={toggle} aria-expanded={open}>
          ✦ Agentic summary
        </button>
        <div className="ag-line-text" onClick={toggle}>
          {loading ? (
            <span className="ag-line-progress">
              <span className="ag-bar mini">
                <i style={{ width: `${progress}%` }} />
              </span>
              <span className="muted small">{step}</span>
            </span>
          ) : error ? (
            <span className="muted small">{error}</span>
          ) : (
            !open && <span dangerouslySetInnerHTML={{ __html: inline(firstSentence(summary!.summary)) }} />
          )}
        </div>
        <div className="ag-line-actions">
          {!loading && (
            <button className="btn ghost sm" onClick={() => setRegen((r) => r + 1)} title="Regenerate">
              ↻ Regenerate
            </button>
          )}
          <button className="btn ghost sm" onClick={toggle}>
            {open ? "Show less ▾" : "Summary ▸"}
          </button>
          <a className="btn ghost sm" href={openUrl} target="_blank" rel="noreferrer" title="Open in GoodData">
            ↗
          </a>
        </div>
      </div>

      {open && tabs.length > 1 && (
        <div className="ag-tabs" role="tablist" aria-label="Summarize tab">
          <span className="muted small">Summarize tab:</span>
          {tabs.map((t) => (
            <button key={t.id} role="tab" aria-selected={t.id === tab} className={`ag-tab ${t.id === tab ? "on" : ""}`} onClick={() => setTab(t.id)}>
              {t.title}
            </button>
          ))}
        </div>
      )}

      {open && (
        <div className="ag-meta muted small">
          {dashboardTitle}
          {tabs.length > 1 && ` · ${tabs.find((t) => t.id === tab)?.title}`}
          {periodLabel && ` · key drivers compare ${periodLabel}`}
        </div>
      )}

      {open && error && <div className="error-box">{error}</div>}

      {open && loading && (
        <div className="ag-loading">
          <div className="ag-label">Summarizing the dashboard</div>
          <div className="ag-bar">
            <i style={{ width: `${progress}%` }} />
          </div>
          <div className="muted small">{step}</div>
        </div>
      )}

      {open && summary && (
        <div className="ag-body">
          <div className="ag-main">
            <div className="ag-label">Summary</div>
            <p className="ag-summary" dangerouslySetInnerHTML={{ __html: inline(summary.summary) }} />

            <div className="ag-label">
              Key points <span className="muted">· click one to see why it changed</span>
            </div>
            <div className="ag-points">
              {keyPoints.map((k, i) => (
                <button
                  key={i}
                  className={`ag-point ${k.metric ? "clickable" : ""} ${kda.metric?.id === k.metric?.id && kda.status !== "idle" ? "active" : ""}`}
                  disabled={!k.metric || kda.status === "loading"}
                  title={k.metric ? `Run key driver analysis for ${k.metric.title}` : undefined}
                  onClick={() => k.metric && runKda(k.metric)}
                >
                  <span dangerouslySetInnerHTML={{ __html: inline(k.text) }} />
                  {k.metric && <span className="ag-kda-chip">Why?</span>}
                </button>
              ))}
            </div>

            <div className="ag-ask">
              <button
                className="btn ghost sm"
                onClick={() =>
                  chatbot.openWithMessage(`On the ${dashboardTitle} dashboard: ${summary.summary.replace(/\*\*/g, "")} What should I look at first, and why?`)
                }
              >
                💬 Discuss this summary
              </button>
            </div>

            {kda.status !== "idle" && <KdaPanel state={kda} onClose={() => setKda({ status: "idle" })} onAsk={(text) => chatbot.openWithMessage(text)} />}
          </div>

          <div className="ag-side">
            <div className="ag-label accent">Areas to watch</div>
            <ol className="ag-recs">
              {summary.recommendations.slice(0, 3).map((r, i) => (
                <li key={i}>
                  <span className="n">{i + 1}</span>
                  <span dangerouslySetInnerHTML={{ __html: inline(r) }} />
                </li>
              ))}
            </ol>
            <div className="muted small" style={{ marginTop: 10 }}>
              GoodData AI · {summary.visualizations} visualizations
              {summary.generatedAt ? ` · ${new Date(summary.generatedAt).toLocaleTimeString()}` : ""}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function KdaPanel({ state, onClose, onAsk }: { state: KdaState; onClose: () => void; onAsk: (text: string) => void }) {
  const r = state.result;
  const f = (v: number) => fmtValue(state.metric?.id, v);
  const total = r ? r.overall.analyzed - r.overall.reference : 0;
  const max = r ? Math.max(1, ...r.drivers.map((d) => Math.abs(d.delta))) : 1;
  return (
    <div className="kda">
      <div className="kda-head">
        <div>
          <div className="ag-label" style={{ margin: 0 }}>Key driver analysis</div>
          <b>{state.metric?.title}</b>
          {r && (
            <span className="muted small">
              {" "}
              · {r.period.reference} → {r.period.analyzed}: {f(r.overall.reference)} → {f(r.overall.analyzed)} (
              <span className={total >= 0 ? "pos" : "neg"}>
                {total >= 0 ? "+" : "−"}
                {f(Math.abs(total))}
              </span>
              )
            </span>
          )}
        </div>
        <button className="btn ghost sm" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>
      {state.status === "loading" && (
        <div className="thinking">
          <span className="spinner" /> Running key driver analysis…
        </div>
      )}
      {state.status === "error" && <div className="error-box">Key driver analysis could not be completed: {state.error}</div>}
      {r && !r.drivers.length && <div className="muted small" style={{ padding: "8px 0" }}>No attribute explains the change for this period.</div>}
      {r && r.drivers.length > 0 && (
        <div className="kda-rows">
          {r.drivers.map((d, i) => (
            <div key={i} className="kda-row">
              <div className="kda-name">
                <span className="kda-attr">{d.attribute}</span>
                <b>{d.value}</b>
                {d.significant && <span className="kda-sig">significant</span>}
              </div>
              <div className="kda-bar">
                <i className={d.delta >= 0 ? "up" : "down"} style={{ width: `${(Math.abs(d.delta) / max) * 100}%` }} />
              </div>
              <div className="kda-val">
                <span className={d.delta >= 0 ? "pos" : "neg"}>
                  {d.delta >= 0 ? "+" : "−"}
                  {f(Math.abs(d.delta))}
                </span>
                <span className="muted small">
                  {f(d.reference)} → {f(d.analyzed)}
                  {Math.abs(d.share) <= 5 && total ? ` · ${Math.round(d.share * 100)}% of change` : ""}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
      {r && r.drivers.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <button
            className="btn ghost sm"
            onClick={() =>
              onAsk(
                `Key driver analysis of ${state.metric?.title} from ${r.period.reference} to ${r.period.analyzed}: ${r.drivers
                  .slice(0, 4)
                  .map((d) => `${d.attribute} ${d.value} ${d.delta >= 0 ? "+" : "-"}${Math.abs(Math.round(d.delta))}`)
                  .join("; ")}. Explain what is behind these drivers and what we should do about them.`,
              )
            }
          >
            💡 Ask what to do
          </button>
        </div>
      )}
      {r && r.restricted > 0 && <div className="muted small">{r.restricted} attributes were left out because this user cannot access them.</div>}
    </div>
  );
}
