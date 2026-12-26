import { useEffect, useRef, useState } from "react";
import { STATIC, dashboardUrl, detectAuth, gd, installEmbedHandshake, loadConfig, isBuiltIn, listPersonas, loginUrl, saveToken, switchPersona, type AppConfig } from "./api";
import { AgenticSummary } from "./AgenticSummary";
import { ChatbotProvider, useChatbot } from "./Chatbot";
import { CATALOG_TAG, HOME_TAG, currentProfile, homeId } from "./home";
import { TagBriefing } from "./Briefing";
import { MyHomeEditor, useMyHome } from "./MyHome";
import { ViewAs } from "./ViewAs";

interface Dashboard {
  id: string;
  title: string;
  tags: string[];
  tabs: { id: string; title: string }[];
  createdBy?: string;
  canShare?: boolean;
  /** official = the publisher's; mine = created by the user (private until shared); shared = a colleague shared it */
  group?: "official" | "mine" | "shared";
  private?: boolean;
}

const HOME = "my-home";
const BRIEFING = "briefing";
// dashboards with this tag get one shared "today's briefing" (VITE_GD_BRIEFING_TAG, default the catalog tag)
const BRIEFING_TAG = import.meta.env.VITE_GD_BRIEFING_TAG || CATALOG_TAG;

// Tabs as dashboards: each tab of a dashboard is its own dashboard (so it can be shared on its own), tagged
// "group:<dashboard name>". The app shows a group as one page with a switch between the tabs the user can open.
// The original tabbed dashboard is tagged SPLIT_TAG and hidden.
const GROUP_PREFIX = "group:";
const SPLIT_TAG = "split-into-tabs";
const SUMMARY_PREFIX = "summary:"; // route of a group's all-tabs summary
const groupOf = (d?: { tags: string[] }) => d?.tags.find((t) => t.startsWith(GROUP_PREFIX))?.slice(GROUP_PREFIX.length);
const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id, undefined, { numeric: true });
// who publishes the official dashboards (user id); default: whoever created the default dashboard
const PUBLISHER = import.meta.env.VITE_GD_PUBLISHER || "";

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
  const [homeShared, setHomeShared] = useState<boolean | null>(null);
  // the user's workspace permissions: a view-only user gets no "My home" (needs ANALYZE) and no AI (USE_AI_ASSISTANT)
  const [perms, setPerms] = useState<string[] | null>(null);
  const [current, setCurrent] = useState<string>(fromHash());
  const [error, setError] = useState<string | null>(null);

  const loadDashboards = async () => {
    const [r, me, ws] = await Promise.all([
      gd(`/api/v1/entities/workspaces/${cfg.workspace}/analyticalDashboards?size=200&include=createdBy&metaInclude=permissions`),
      currentProfile(),
      gd(`/api/v1/entities/workspaces/${cfg.workspace}?metaInclude=permissions`).catch(() => null),
    ]);
    const p: string[] | null = ws?.data?.meta?.permissions || null;
    setPerms(p);
    const analyze = !p || p.includes("ANALYZE") || p.includes("MANAGE");
    const users = new Map<string, string>(
      (r.included || []).map((u: any) => [u.id, [u.attributes?.firstname, u.attributes?.lastname].filter(Boolean).join(" ") || u.id]),
    );
    const all: Dashboard[] = r.data.map((d: any) => {
      const createdBy = d.relationships?.createdBy?.data?.id;
      // a personal home is the dashboard myhome_<creator>; "Save as new" copies keep the tag but are ordinary dashboards
      const home = !!createdBy && d.id === homeId(createdBy);
      return {
        id: d.id,
        title: home && createdBy !== me.userId ? `${users.get(createdBy) || createdBy}'s home` : d.attributes.title || d.id,
        tags: (d.attributes.tags || []).filter((t: string) => home || t !== HOME_TAG),
        tabs: (d.attributes.content?.tabs || []).map((t: any) => ({ id: t.localIdentifier, title: t.title })),
        createdBy,
        canShare: (d.meta?.permissions || []).includes("SHARE"),
      };
    });
    // the publisher's dashboards are the official ones; anything else the user sees is theirs or shared with them
    // a user who can't open the default dashboard (e.g. a viewer given a few dashboards) has no official list:
    // everything they see was shared with them
    // the default dashboard, or its first tab once it was split into tab dashboards (<id>_t0)
    const defaultDash = all.find((d) => d.id === cfg.defaultDashboard) || all.find((d) => d.id === `${cfg.defaultDashboard}_t0`);
    const publisher = PUBLISHER || defaultDash?.createdBy;
    const sharing = async (d: Dashboard) => {
      const p = await gd(`/api/v1/actions/workspaces/${cfg.workspace}/analyticalDashboards/${d.id}/permissions`).catch(() => null);
      if (!p) return undefined;
      const others = (p.users || []).filter((u: any) => u.id !== me.userId).length + (p.userGroups || []).length + (p.rules || []).length;
      return { others, toMe: (p.users || []).some((u: any) => u.id === me.userId) || (p.userGroups || []).length + (p.rules || []).length > 0 };
    };
    const ownHome = all.find((d) => d.tags.includes(HOME_TAG) && d.createdBy === me.userId);
    setHomeShared(ownHome ? ((await sharing(ownHome))?.others ?? 0) > 0 : null);
    const list = await Promise.all(
      all
        .filter((d) => !(d.tags.includes(HOME_TAG) && d.createdBy === me.userId)) // own home: "My home"
        .map(async (d): Promise<Dashboard | null> => {
          if (d.createdBy === me.userId) {
            const priv = ((await sharing(d))?.others ?? 0) === 0;
            // the publisher's own shared dashboards are the official ones, not "mine"
            return { ...d, group: me.userId === publisher && !priv ? "official" : "mine", private: priv };
          }
          if (d.createdBy && d.createdBy !== publisher) {
            // a viewer sees only what was shared with them; an admin (can share) sees everything, so check the grants
            if (d.canShare) {
              const s = await sharing(d);
              if (s && !s.toMe) return null;
            }
            return { ...d, group: "shared" };
          }
          return d.tags.includes(HOME_TAG) ? null : { ...d, group: "official" };
        }),
    );
    const visible = (list.filter(Boolean) as Dashboard[])
      .filter((d) => !d.tags.includes(SPLIT_TAG))
      .sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
    const start = defaultDash?.tags.includes(SPLIT_TAG) ? visible.filter((d) => groupOf(d) === defaultDash.title).sort(byId)[0]?.id : defaultDash?.id;
    setDashboards(visible);
    setCurrent((cur) =>
      (cur === HOME && analyze) || cur === BRIEFING || cur.startsWith(SUMMARY_PREFIX) || visible.some((d) => d.id === cur)
        ? cur
        : visible.find((d) => d.id === start)?.id || visible[0]?.id || "",
    );
  };

  useEffect(() => {
    loadDashboards().catch((e) => setError(e.message));
    const onHash = () => setCurrent(fromHash());
    window.addEventListener("hashchange", onHash);
    // "Save as new", save or share inside the embedded dashboard: refresh the lists
    const onMessage = (e: MessageEvent) => {
      const name: string = e.data?.gdc?.event?.name || "";
      if (e.origin === cfg.host && /saved|created|copied|shared|permissions/i.test(name)) loadDashboards().catch(() => {});
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("message", onMessage);
    };
  }, []);

  // sharing or "Save as new" inside GoodData's own dialogs sends no event the app can rely on:
  // refresh the lists whenever the user moves to another page
  const firstNav = useRef(true);
  useEffect(() => {
    if (firstNav.current) {
      firstNav.current = false;
      return;
    }
    loadDashboards().catch(() => {});
  }, [current]);

  useEffect(() => {
    if (current && fromHash() !== current) history.replaceState(null, "", `#/${current}`);
  }, [current]);

  const home = useMyHome(cfg.workspace, cfg.defaultDashboard);
  const [editing, setEditing] = useState(false);
  const [homeVersion, setHomeVersion] = useState(0);
  const dash: Dashboard | undefined =
    current === HOME ? (home.home ? { id: home.home.id, title: "My home", tags: [HOME_TAG], tabs: [] } : undefined) : dashboards.find((d) => d.id === current);

  const canAnalyze = !perms || perms.includes("ANALYZE") || perms.includes("MANAGE");
  const canAI = !perms || perms.includes("USE_AI_ASSISTANT") || perms.includes("MANAGE");
  useEffect(() => {
    document.body.classList.toggle("no-ai", !canAI); // the chat launcher sits outside the shell
  }, [canAI]);
  const currentGroup = current.startsWith(SUMMARY_PREFIX) ? current.slice(SUMMARY_PREFIX.length) : groupOf(dashboards.find((d) => d.id === current));
  const members = currentGroup ? dashboards.filter((d) => groupOf(d) === currentGroup).sort(byId) : [];
  // one nav entry per group (its first tab stands for it), other dashboards as they are
  const navList = (group: Dashboard["group"]) =>
    dashboards.filter((d) => d.group === group).filter((d, _, list) => !groupOf(d) || list.filter((x) => groupOf(x) === groupOf(d)).sort(byId)[0] === d);
  const navItem = (d: Dashboard, badge?: React.ReactNode) => {
    const g = groupOf(d);
    return (
      <button key={d.id} className={`nav-item ${(g ? g === currentGroup : d.id === current) ? "active" : ""}`} onClick={() => setCurrent(d.id)}>
        {g || d.title}
        {g && dashboards.filter((x) => groupOf(x) === g).length > 1 && <span className="nav-count">{dashboards.filter((x) => groupOf(x) === g).length}</span>}
        {badge}
      </button>
    );
  };
  const toggleChat = () => (chatbot.isOpen ? chatbot.close() : chatbot.open());

  // the assistant answers with the open dashboard as context
  useEffect(() => {
    chatbot.setDashboard(dash);
  }, [dash?.id]);

  return (
    <div className={`shell ${chatbot.isOpen ? "chat-open" : ""} ${canAI ? "" : "no-ai"}`}>
      <aside className="nav">
        <div className="brand">
          <span className="logo">{INITIALS}</span>
          <div>
            <b>{APP_TITLE}</b>
            <div className="muted small">{cfg.workspace}</div>
          </div>
        </div>
        {STATIC ? <ViewAs profile={home.profile ?? null} /> : home.profile && <div className="nav-user">Signed in as <b>{home.profile.name}</b></div>}
        {(canAnalyze || (canAI && dashboards.some((d) => d.tags.includes(BRIEFING_TAG)))) && <div className="nav-label">Personal</div>}
        {canAnalyze && (
          <button className={`nav-item ${current === HOME ? "active" : ""}`} onClick={() => setCurrent(HOME)}>
            ★ My home
            {homeShared !== null && <span className={`nav-badge ${homeShared ? "shared" : ""}`}>{homeShared ? "Shared" : "Private"}</span>}
          </button>
        )}
        {canAI && dashboards.some((d) => d.tags.includes(BRIEFING_TAG)) && (
          <button className={`nav-item ${current === BRIEFING ? "active" : ""}`} onClick={() => setCurrent(BRIEFING)}>
            ✦ Today's briefing
          </button>
        )}
        {navList("official").length > 0 && <div className="nav-label">Dashboards</div>}
        {navList("official").map((d) => navItem(d))}
        {dashboards.some((d) => d.group === "mine") && (
          <div className="nav-label">
            My dashboards
            <button className="nav-refresh" title="Refresh after saving or sharing" onClick={() => loadDashboards().catch(() => {})}>
              ↻
            </button>
          </div>
        )}
        {navList("mine").map((d) => navItem(d, <span className={`nav-badge ${d.private ? "" : "shared"}`}>{d.private ? "Private" : "Shared"}</span>))}
        {dashboards.some((d) => d.group === "shared") && <div className="nav-label">Shared with me</div>}
        {navList("shared").map((d) => navItem(d))}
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
        {currentGroup && (
          <div className="page-head">
            <h1>{currentGroup}</h1>
            <div className="page-head-actions">
              {members.length > 1 && (
              <div className="tab-switch" role="tablist" aria-label={`${currentGroup}: tabs`}>
                {members.map((m) => (
                  <button key={m.id} role="tab" aria-selected={m.id === current} className={m.id === current ? "on" : ""} onClick={() => setCurrent(m.id)}>
                    {m.title.startsWith(`${currentGroup} · `) ? m.title.slice(currentGroup.length + 3) : m.title}
                  </button>
                ))}
                {canAI && members.length > 1 && (
                  <button
                    role="tab"
                    aria-selected={current === SUMMARY_PREFIX + currentGroup}
                    className={`ai ${current === SUMMARY_PREFIX + currentGroup ? "on" : ""}`}
                    title="One AI summary across the tabs you can open"
                    onClick={() => setCurrent(SUMMARY_PREFIX + currentGroup)}
                  >
                    ✦ All tabs
                  </button>
                )}
              </div>
              )}
              <button className={`ai-top-btn ${chatbot.isOpen ? "on" : ""}`} onClick={toggleChat}>
                ✦ AI Assistant
              </button>
            </div>
          </div>
        )}
        {current.startsWith(SUMMARY_PREFIX) && currentGroup && (
          <TagBriefing ws={cfg.workspace} tag={GROUP_PREFIX + currentGroup} onOpen={setCurrent} title={`Summary of all ${currentGroup} tabs`} hideHeading />
        )}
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
              loadDashboards().catch(() => {});
            }}
          />
        )}
        {dash && current !== BRIEFING && !(editing && current === HOME) && (
          <>
            {current !== HOME && !currentGroup && (
              <div className="page-head">
                <h1>{dash.title}</h1>
                <button className={`ai-top-btn ${chatbot.isOpen ? "on" : ""}`} onClick={() => (chatbot.isOpen ? chatbot.close() : chatbot.open())}>
                  ✦ AI Assistant
                </button>
              </div>
            )}
            {canAI && <AgenticSummary
              key={`${dash.id}-${homeVersion}`}
              ws={cfg.workspace}
              dashboardId={dash.id}
              dashboardTitle={dash.title}
              tabs={dash.tabs}
              openUrl={`${cfg.host}/dashboards/#/workspace/${cfg.workspace}/dashboard/${dash.id}`}
            />}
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
        {listPersonas().filter(isBuiltIn).length > 0 && (
          <>
            <div className="or">or try it as a demo user</div>
            {listPersonas()
              .filter(isBuiltIn)
              .map((p) => (
                <button
                  key={p.userId}
                  type="button"
                  className="btn"
                  onClick={() => {
                    switchPersona(p.userId);
                    location.reload();
                  }}
                >
                  View as {p.name}
                </button>
              ))}
          </>
        )}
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
