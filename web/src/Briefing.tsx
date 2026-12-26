import { useEffect, useState } from "react";
import { aiErrorMessage, tagBriefing, type Briefing } from "./agentic";
import { markdown } from "./markdown";
import { useChatbot } from "./Chatbot";

const inline = (t: string) => markdown(t).replace(/^<p>|<\/p>$/g, "");

/**
 * Briefing over a group of dashboards (every dashboard with the same tag): GoodData writes the three things
 * to focus on today from all their visualizations in one AI summary call.
 */
export function TagBriefing({
  ws,
  tag,
  onOpen,
  title = "Today's briefing",
  hideHeading = false,
}: {
  ws: string;
  tag: string;
  onOpen: (dashboardId: string) => void;
  title?: string;
  /** the page already has a heading (sheets view): show only the actions row */
  hideHeading?: boolean;
}) {
  const [data, setData] = useState<Briefing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [regen, setRegen] = useState(0);
  const [progress, setProgress] = useState(0);
  const chatbot = useChatbot();

  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    tagBriefing(ws, tag, regen > 0)
      .then((b) => live && setData(b))
      .catch((e) => live && setError(aiErrorMessage(e)));
    return () => {
      live = false;
    };
  }, [ws, tag, regen]);

  const loading = !data && !error;
  useEffect(() => {
    if (!loading) return;
    setProgress(0);
    const t = window.setInterval(() => setProgress((p) => (p >= 94 ? 94 : p + 0.3)), 100);
    return () => window.clearInterval(t);
  }, [loading]);

  return (
    <>
      <div className={`page-head ${hideHeading ? "compact" : ""}`}>
        <div>
          {!hideHeading && <h1>{title}</h1>}
          <div className="muted small">
            {hideHeading ? `${title}: ` : ""}all dashboards tagged "{tag}" that you can open · one AI summary across them
          </div>
        </div>
        <div className="page-head-actions">
          {!loading && (
            <button className="btn sm" onClick={() => setRegen((r) => r + 1)}>
              ↻ Regenerate
            </button>
          )}
          {!hideHeading && (
            <button className={`ai-top-btn ${chatbot.isOpen ? "on" : ""}`} onClick={() => (chatbot.isOpen ? chatbot.close() : chatbot.open())}>
              ✦ AI Assistant
            </button>
          )}
        </div>
      </div>

      {error && <div className="error-box">{error}</div>}
      {loading && (
        <div className="agentic">
          <div className="ag-label">Reading every visualization of the group</div>
          <div className="ag-bar">
            <i style={{ width: `${progress}%` }} />
          </div>
          <div className="muted small">{progress < 30 ? "Collecting visualizations and their dashboard filters…" : progress < 70 ? "Querying data…" : "Writing the briefing…"}</div>
        </div>
      )}

      {data && (
        <>
          <section className="brief-focus">
            {data.focus.map((f, i) => (
              <div key={i} className="brief-card">
                <span className="brief-n">{i + 1}</span>
                <div dangerouslySetInnerHTML={{ __html: inline(f) }} />
              </div>
            ))}
          </section>
          <section className="agentic">
            <div className="ag-body">
              <div className="ag-main">
                <div className="ag-label">Summary</div>
                <p className="ag-summary" dangerouslySetInnerHTML={{ __html: inline(data.summary) }} />
                <div className="ag-label">Key points</div>
                <ul className="brief-points">
                  {data.insights.map((t, i) => (
                    <li key={i} dangerouslySetInnerHTML={{ __html: inline(t) }} />
                  ))}
                </ul>
                <div className="ag-ask">
                  <button
                    className="btn ghost sm"
                    onClick={() => chatbot.openWithMessage(`Today's briefing: ${data.focus.map((f) => f.replace(/\*\*/g, "")).join(" ")} Which of these should I act on first, and how?`)}
                  >
                    💬 Discuss the briefing
                  </button>
                </div>
              </div>
              <div className="ag-side">
                <div className="ag-label accent">Covered dashboards</div>
                <div className="brief-dash">
                  {data.dashboards.map((d) => (
                    <button key={d.id} className="nav-item light" onClick={() => onOpen(d.id)}>
                      {d.title}
                      <span className="muted small">{d.visualizations} viz</span>
                    </button>
                  ))}
                </div>
                <div className="muted small" style={{ marginTop: 10 }}>
                  GoodData AI · {data.visualizations} visualizations{data.excluded ? ` · ${data.excluded} skipped` : ""}
                  {data.generatedAt ? ` · ${new Date(data.generatedAt).toLocaleTimeString()}` : ""}
                </div>
              </div>
            </div>
          </section>
        </>
      )}
    </>
  );
}
