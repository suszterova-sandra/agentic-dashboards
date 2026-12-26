import { useEffect, useState } from "react";
import { STATIC, dashboardUrl, detectAuth, gd, getAuth, installEmbedHandshake, loadConfig, loginUrl, saveToken, signOut, type AppConfig } from "./api";
import { AgenticSummary } from "./AgenticSummary";
import { ChatbotProvider, useChatbot } from "./Chatbot";
import { CATALOG_TAG, HOME_TAG } from "./home";
import { TagBriefing } from "./Briefing";
import { MyHomeEditor, useMyHome } from "./MyHome";

interface Dashboard {
  id: string;
  title: string;
  tags: string[];
  tabs: { id: string; title: string }[];
}

const HOME = "my-home";
const BRIEFING = "briefing";
// dashboards with this tag get one shared "today's briefing" (VITE_GD_BRIEFING_TAG, default the catalog tag)
const BRIEFING_TAG = import.meta.env.VITE_GD_BRIEFING_TAG || CATALOG_TAG;

// "tabs as dashboards": dashboards with this tag are shown as the tabs of one page; each user gets the
// sheets shared with them (VITE_GD_SHEETS_TAG)
const SHEETS_TAG = import.meta.env.VITE_GD_SHEETS_TAG || "Loyalty Program";
const SHEETS_SUMMARY = "sheets-summary";

const APP_TITLE = import.meta.env.VITE_APP_TITLE || "Agentic Dashboards";
const INITIALS = APP_TITLE.split(/\s+/).map((w: string) => w[0]).join("").slice(0, 2).toUpperCase();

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
          .map((d: any) => ({
            id: d.id,
            title: d.attributes.title || d.id,
            tags: d.attributes.tags || [],
            tabs: (d.attributes.content?.tabs || []).map((t: any) => ({ id: t.localIdentifier, title: t.title })),
          }))
          // personal home pages are opened from "My home" (an admin would otherwise see everyone's)
          .filter((d: Dashboard) => !d.tags.includes(HOME_TAG))
          .sort((a: Dashboard, b: Dashboard) => a.title.localeCompare(b.title, undefined, { numeric: true }));
        setDashboards(list);
        setCurrent((cur) => ([HOME, BRIEFING, SHEETS_SUMMARY].includes(cur) || list.some((d) => d.id === cur) ? cur : list.find((d) => d.id === cfg.defaultDashboard)?.id || list[0]?.id || ""));
      })
      .catch((e) => setError(e.message));
    const onHash = () => setCurrent(fromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    if (current && fromHash() !== current) history.replaceState(null, "", `#/${current}`);
  }, [current]);

  const home = useMyHome(cfg.workspace, cfg.defaultDashboard);
  const [editing, setEditing] = useState(false);
  const [homeVersion, setHomeVersion] = useState(0);
  const dash: Dashboard | undefined =
    current === HOME ? (home.home ? { id: home.home.id, title: "My home", tags: [HOME_TAG], tabs: [] } : undefined) : dashboards.find((d) => d.id === current);

  const sheets = dashboards.filter((d) => d.tags.includes(SHEETS_TAG)).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  const inSheets = current === SHEETS_SUMMARY || sheets.some((s) => s.id === current);
  const toggleChat = () => (chatbot.isOpen ? chatbot.close() : chatbot.open());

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
        {home.profile && <div className="nav-user">Signed in as <b>{home.profile.name}</b></div>}
        <div className="nav-label">Personal</div>
        <button className={`nav-item ${current === HOME ? "active" : ""}`} onClick={() => setCurrent(HOME)}>
          ★ My home
        </button>
        {dashboards.some((d) => d.tags.includes(BRIEFING_TAG)) && (
          <button className={`nav-item ${current === BRIEFING ? "active" : ""}`} onClick={() => setCurrent(BRIEFING)}>
            ✦ Today's briefing
          </button>
        )}
        <div className="nav-label">Dashboards</div>
        {sheets.length > 0 && (
          <button className={`nav-item ${inSheets ? "active" : ""}`} onClick={() => setCurrent(sheets[0].id)}>
            ▦ {SHEETS_TAG} <span className="nav-count">{sheets.length}</span>
          </button>
        )}
        {dashboards
          .filter((d) => !d.tags.includes(SHEETS_TAG))
          .map((d) => (
            <button key={d.id} className={`nav-item ${d.id === current ? "active" : ""}`} onClick={() => setCurrent(d.id)}>
              {d.title}
            </button>
          ))}
      </aside>
      <main className="content">
        {error && <div className="error-box">{error}</div>}
        {current === HOME && (
          <HomeHeader
            state={home}
            editing={editing}
            onCustomize={() => setEditing(true)}
            chatOpen={chatbot.isOpen}
            onToggleChat={() => (chatbot.isOpen ? chatbot.close() : chatbot.open())}
          />
        )}
        {current === BRIEFING && <TagBriefing ws={cfg.workspace} tag={BRIEFING_TAG} onOpen={setCurrent} />}
        {inSheets && (
          <>
            <div className="page-head">
              <h1>{SHEETS_TAG}</h1>
              <button className={`ai-top-btn ${chatbot.isOpen ? "on" : ""}`} onClick={toggleChat}>
                ✦ AI Assistant
              </button>
            </div>
            <div className="sheet-tabs" role="tablist">
              {sheets.map((s) => (
                <button key={s.id} role="tab" aria-selected={s.id === current} className={`sheet-tab ${s.id === current ? "on" : ""}`} onClick={() => setCurrent(s.id)}>
                  {s.title}
                </button>
              ))}
              <button role="tab" aria-selected={current === SHEETS_SUMMARY} className={`sheet-tab ai ${current === SHEETS_SUMMARY ? "on" : ""}`} onClick={() => setCurrent(SHEETS_SUMMARY)}>
                ✦ Summary of all sheets
              </button>
            </div>
          </>
        )}
        {current === SHEETS_SUMMARY && <TagBriefing ws={cfg.workspace} tag={SHEETS_TAG} onOpen={setCurrent} title="Summary of all sheets" hideHeading />}
        {editing && current === HOME && home.catalog && home.profile && (
          <MyHomeEditor
            ws={cfg.workspace}
            catalog={home.catalog}
            profile={home.profile}
            initial={home.home?.items || []}
            onClose={() => setEditing(false)}
            onSaved={() => {
              setEditing(false);
              setHomeVersion((v) => v + 1);
              home.reload();
            }}
          />
        )}
        {dash && current !== BRIEFING && !(editing && current === HOME) && (
          <>
            {current !== HOME && !inSheets && (
              <div className="page-head">
                <h1>{dash.title}</h1>
                <button className={`ai-top-btn ${chatbot.isOpen ? "on" : ""}`} onClick={() => (chatbot.isOpen ? chatbot.close() : chatbot.open())}>
                  ✦ AI Assistant
                </button>
              </div>
            )}
            <AgenticSummary
              key={`${dash.id}-${homeVersion}`}
              ws={cfg.workspace}
              dashboardId={dash.id}
              dashboardTitle={dash.title}
              tabs={dash.tabs}
              openUrl={`${cfg.host}/dashboards/#/workspace/${cfg.workspace}/dashboard/${dash.id}`}
            />
            <DashboardFrame key={`f-${dash.id}-${homeVersion}`} url={dashboardUrl(cfg.host, cfg.workspace, dash.id)} title={dash.title} />
          </>
        )}
      </main>
    </div>
  );
}

function HomeHeader({
  state,
  editing,
  onCustomize,
  chatOpen,
  onToggleChat,
}: {
  state: ReturnType<typeof useMyHome>;
  editing: boolean;
  onCustomize: () => void;
  chatOpen: boolean;
  onToggleChat: () => void;
}) {
  const ready = !!state.catalog && !!state.profile;
  return (
    <>
      <div className="page-head">
        <h1>My home</h1>
        <div className="page-head-actions">
          {state.home && (
            <button className="btn sm" onClick={onCustomize} disabled={!ready}>
              ✎ Customize
            </button>
          )}
          <button className={`ai-top-btn ${chatOpen ? "on" : ""}`} onClick={onToggleChat}>
            ✦ AI Assistant
          </button>
        </div>
      </div>
      {state.error && <div className="error-box">{state.error}</div>}
      {!state.error && !ready && (
        <div className="thinking">
          <span className="spinner" /> Loading your home…
        </div>
      )}
      {ready && state.home === null && !editing && (
        <div className="home-empty">
          <div className="home-empty-icon">★</div>
          <div>
            <h3>Make this page yours</h3>
            <p className="muted">
              Start from <b>{state.catalog!.templateTitle}</b>, keep the visualizations you need, add others from {state.catalog!.items.length} in the catalog and
              arrange them. The page is saved for you only; nobody else's home or the template changes.
            </p>
            <button className="btn primary" onClick={onCustomize}>
              Create my home
            </button>
          </div>
        </div>
      )}
    </>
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
