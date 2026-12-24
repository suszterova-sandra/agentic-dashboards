import { useEffect, useState } from "react";
import { STATIC, dashboardUrl, detectAuth, gd, getAuth, installEmbedHandshake, loadConfig, loginUrl, saveToken, signOut, type AppConfig } from "./api";
import { AgenticSummary } from "./AgenticSummary";
import { ChatbotProvider, useChatbot } from "./Chatbot";
import { Overview, hasOverview } from "./Overview";

interface Dashboard {
  id: string;
  title: string;
}

const APP_TITLE = import.meta.env.VITE_APP_TITLE || "Agentic Dashboards";
const INITIALS = APP_TITLE.split(/\s+/).map((w: string) => w[0]).join("").slice(0, 2).toUpperCase();

const OVERVIEW = "overview";
const fromHash = () => decodeURIComponent(location.hash.replace(/^#\/?/, ""));

export function App() {
  const [cfg, setCfg] = useState<AppConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  // static hosting only: the visitor signs in to GoodData themselves (no token in the site)
  const [signedIn, setSignedIn] = useState<boolean | null>(STATIC ? null : true);

  useEffect(() => {
    loadConfig()
      .then((c) => {
        installEmbedHandshake(c.host);
        setCfg(c);
      })
      .catch((e) => setError(`Backend not reachable: start python3 server.py (${e.message})`));
    if (STATIC) detectAuth().then((a) => setSignedIn(!!a));
  }, []);

  if (error) return <div className="boot"><div className="error-box">{error}</div></div>;
  if (!cfg || signedIn === null) return <div className="boot"><span className="spinner" /></div>;
  if (!signedIn) return <SignIn host={cfg.host} onDone={() => setSignedIn(true)} />;
  return (
    <ChatbotProvider workspace={cfg.workspace}>
      <Portal cfg={cfg} />
    </ChatbotProvider>
  );
}

function Portal({ cfg }: { cfg: AppConfig }) {
  const chatbot = useChatbot();
  const [dashboards, setDashboards] = useState<Dashboard[]>([]);
  const [current, setCurrent] = useState<string>(fromHash());
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    gd(`/api/v1/entities/workspaces/${cfg.workspace}/analyticalDashboards?size=200`)
      .then((r) => {
        const list: Dashboard[] = r.data
          .map((d: any) => ({ id: d.id, title: d.attributes.title || d.id }))
          .sort((a: Dashboard, b: Dashboard) => a.title.localeCompare(b.title, undefined, { numeric: true }));
        setDashboards(list);
        setCurrent((cur) => (list.some((d) => d.id === cur) || (cur === OVERVIEW && hasOverview(cfg.workspace)) ? cur : list.find((d) => d.id === cfg.defaultDashboard)?.id || list[0]?.id || ""));
      })
      .catch((e) => setError(e.message));
    const onHash = () => setCurrent(fromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    if (current && fromHash() !== current) history.replaceState(null, "", `#/${current}`);
  }, [current]);

  const dash = dashboards.find((d) => d.id === current);
  const showOverview = current === OVERVIEW && hasOverview(cfg.workspace);

  // the assistant answers with the open dashboard as context
  useEffect(() => {
    chatbot.setDashboard(dash);
  }, [dash?.id]);

  return (
    <div className={`shell ${chatbot.isOpen ? "chat-open" : ""}`}>
      <aside className="nav">
        <div className="brand">
          <span className="logo">{INITIALS}</span>
          <div>
            <b>{APP_TITLE}</b>
            <div className="muted small">{cfg.workspace}</div>
          </div>
        </div>
        {STATIC && getAuth()?.kind === "token" && (
          <button
            className="nav-signout"
            onClick={() => {
              signOut();
              location.reload();
            }}
          >
            Sign out
          </button>
        )}
        {hasOverview(cfg.workspace) && (
          <>
            <div className="nav-label">Portfolio</div>
            <button className={`nav-item ${showOverview ? "active" : ""}`} onClick={() => setCurrent(OVERVIEW)}>
              Programs overview
            </button>
          </>
        )}
        <div className="nav-label">Dashboards</div>
        {dashboards.map((d) => (
          <button key={d.id} className={`nav-item ${d.id === current ? "active" : ""}`} onClick={() => setCurrent(d.id)}>
            {d.title}
          </button>
        ))}
      </aside>
      <main className="content">
        {error && <div className="error-box">{error}</div>}
        {showOverview && <Overview appWorkspace={cfg.workspace} openDashboard={setCurrent} />}
        {dash && (
          <>
            <div className="page-head">
              <h1>{dash.title}</h1>
              <button className={`ai-top-btn ${chatbot.isOpen ? "on" : ""}`} onClick={() => (chatbot.isOpen ? chatbot.close() : chatbot.open())}>
                ✦ AI Assistant
              </button>
            </div>
            <AgenticSummary
              key={dash.id}
              ws={cfg.workspace}
              dashboardId={dash.id}
              dashboardTitle={dash.title}
              openUrl={`${cfg.host}/dashboards/#/workspace/${cfg.workspace}/dashboard/${dash.id}`}
            />
            <DashboardFrame key={`f-${dash.id}`} url={dashboardUrl(cfg.host, cfg.workspace, dash.id)} title={dash.title} />
          </>
        )}
      </main>
    </div>
  );
}

function SignIn({ host, onDone }: { host: string; onDone: () => void }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    if (await saveToken(token)) onDone();
    else setError("GoodData did not accept this token, or this site is not in the organization's allowed origins.");
    setBusy(false);
  };
  return (
    <div className="boot">
      <form className="signin" onSubmit={submit}>
        <span className="logo">{INITIALS}</span>
        <h2>{APP_TITLE}</h2>
        <p>Dashboards with an agentic summary and the AI Assistant, on {host.replace("https://", "")}. Sign in with your GoodData account; everything runs with your own access.</p>
        <a className="btn primary" href={loginUrl()}>
          Sign in with GoodData
        </a>
        <div className="or">or use an API token</div>
        <input type="password" placeholder="GoodData API token" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" />
        <button className="btn" disabled={!token.trim() || busy}>
          {busy ? "Checking…" : "Continue with token"}
        </button>
        {error && <div className="error-box">{error}</div>}
        <p className="muted small">The token stays in this browser only (local storage) until you sign out.</p>
      </form>
    </div>
  );
}

function DashboardFrame({ url, title }: { url: string; title: string }) {
  const [ready, setReady] = useState(false);
  return (
    <div className="frame-wrap">
      {!ready && (
        <div className="frame-loading">
          <span className="spinner" /> Loading {title}…
        </div>
      )}
      <iframe
        data-gd
        ref={(el) => {
          if (el && !el.dataset.bound) {
            el.dataset.bound = "1";
            el.addEventListener("gd-ready", () => setReady(true));
            el.addEventListener("load", () => window.setTimeout(() => setReady(true), 4000));
          }
        }}
        src={url}
        title={title}
        allow="clipboard-write; fullscreen"
      />
    </div>
  );
}
