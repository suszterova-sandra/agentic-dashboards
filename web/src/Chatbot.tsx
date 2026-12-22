/**
 * GoodData AI Assistant docked on the right:
 * GoodData's own GenAIAssistant with a collapsible conversation history and a "new chat" button.
 * Every open, and every question sent from the agentic summary, starts a fresh conversation that
 * carries the dashboard being viewed as ambient context.
 *
 * Locally the SDK backend points at the local proxy (/gd), which adds the API token. On a static host
 * (GitHub Pages) it calls GoodData directly as the visitor: their API token or their GoodData login session.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import tigerFactory, { ContextDeferredAuthProvider, TigerTokenAuthProvider } from "@gooddata/sdk-backend-tiger";
import type { IAnalyticalBackend } from "@gooddata/sdk-backend-spi";
import { STATIC, getAuth, loadConfig } from "./api";
import type { IUserWorkspaceSettings } from "@gooddata/sdk-backend-spi";
import { idRef, type IGenAIUserContext } from "@gooddata/sdk-model";
import { BackendProvider, WorkspaceProvider } from "@gooddata/sdk-ui";
import {
  GenAIAssistant,
  GenAIConversations,
  GenAiStore,
  makeUserItem,
  newMessageAction,
  setAmbientUserContextAction,
  setUserContextAction,
  startNewConversationAction,
  type TextContentObject,
} from "@gooddata/sdk-ui-gen-ai";
import { buildDashboardContext } from "@gooddata/sdk-ui-gen-ai/context";

import "@gooddata/sdk-ui-kit/styles/css/main.css";
import "@gooddata/sdk-ui-charts/styles/css/main.css";
import "@gooddata/sdk-ui-pivot/styles/css/main.css";
import "@gooddata/sdk-ui-ext/styles/css/main.css";
import "@gooddata/sdk-ui-gen-ai/styles/css/main.css";

type Dispatch = (action: any) => void;
type Pending = { text: string; objects: TextContentObject[]; userContext?: IGenAIUserContext };

interface ChatbotApi {
  isOpen: boolean;
  open: () => void;
  close: () => void;
  /** Opens the assistant and asks `message` in a fresh conversation. */
  openWithMessage: (message: string, objects?: TextContentObject[], userContext?: IGenAIUserContext) => void;
  /** Ambient context attached to every message: the dashboard being viewed. */
  setDashboard: (dashboard: { id: string; title: string } | undefined) => void;
}

const ChatbotCtx = createContext<ChatbotApi>({ isOpen: false, open: () => {}, close: () => {}, openWithMessage: () => {}, setDashboard: () => {} });
export const useChatbot = () => useContext(ChatbotCtx);

let backendP: Promise<IAnalyticalBackend> | null = null;
function getBackend() {
  backendP ??= loadConfig().then((cfg) => {
    if (!STATIC) return tigerFactory().onHostname(`${window.location.origin}/gd`).withAuthentication(new TigerTokenAuthProvider("token-is-added-by-the-proxy"));
    const a = getAuth();
    return tigerFactory()
      .onHostname(cfg.host)
      .withAuthentication(a?.kind === "token" ? new TigerTokenAuthProvider(a.token) : new ContextDeferredAuthProvider());
  });
  return backendP;
}

// The chat store ignores ambient context until its settings are loaded, so load them first.
const settingsCache = new Map<string, Promise<IUserWorkspaceSettings | undefined>>();
function settingsFor(backend: IAnalyticalBackend, ws: string) {
  if (!settingsCache.has(ws)) {
    settingsCache.set(
      ws,
      backend
        .workspace(ws)
        .settings()
        .getSettingsForCurrentUser()
        .catch(() => undefined),
    );
  }
  return settingsCache.get(ws)!;
}

export function ChatbotProvider({ workspace, children }: { workspace: string; children: ReactNode }) {
  const [isOpen, setIsOpen] = useState(false);
  const dispatchRef = useRef<Dispatch | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  const dashboardCtxRef = useRef<IGenAIUserContext | undefined>(undefined);

  const send = useCallback((dispatch: Dispatch, { text, objects, userContext }: Pending) => {
    if (userContext) dispatch(setUserContextAction({ userContext }));
    dispatch(newMessageAction(makeUserItem({ type: "text", text, objects } as any)));
  }, []);

  const startFresh = useCallback((dispatch: Dispatch) => {
    dispatch(startNewConversationAction());
    dispatch(setUserContextAction({ userContext: undefined, replaceUserContext: true }));
    dispatch(setAmbientUserContextAction({ userContext: dashboardCtxRef.current }));
  }, []);

  const onDispatcher = useCallback(
    (dispatch: Dispatch) => {
      dispatchRef.current = dispatch;
      startFresh(dispatch);
      if (pendingRef.current) {
        const p = pendingRef.current;
        pendingRef.current = null;
        send(dispatch, p);
      }
    },
    [send, startFresh],
  );

  const openWithMessage = useCallback(
    (text: string, objects: TextContentObject[] = [], userContext?: IGenAIUserContext) => {
      const p = { text, objects, userContext };
      if (dispatchRef.current) {
        startFresh(dispatchRef.current);
        send(dispatchRef.current, p);
      } else pendingRef.current = p;
      setIsOpen(true);
    },
    [send, startFresh],
  );

  const setDashboard = useCallback((d: { id: string; title: string } | undefined) => {
    dashboardCtxRef.current = d ? buildDashboardContext({ ref: idRef(d.id, "analyticalDashboard"), title: d.title, isNew: false, widgets: [] } as any) : undefined;
    dispatchRef.current?.(setAmbientUserContextAction({ userContext: dashboardCtxRef.current }));
  }, []);

  const close = useCallback(() => {
    dispatchRef.current = null; // the panel unmounts its store on close
    setIsOpen(false);
  }, []);

  // the embedded dashboard re-measures on window resize: nudge it when the panel opens or closes
  useEffect(() => {
    const t = window.setTimeout(() => window.dispatchEvent(new Event("resize")), 220);
    return () => window.clearTimeout(t);
  }, [isOpen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && isOpen && close();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isOpen, close]);

  const api = useMemo(() => ({ isOpen, open: () => setIsOpen(true), close, openWithMessage, setDashboard }), [isOpen, close, openWithMessage, setDashboard]);

  return (
    <ChatbotCtx.Provider value={api}>
      {children}
      {isOpen && <ChatbotPanel workspace={workspace} onClose={close} onDispatcher={onDispatcher} />}
      {!isOpen && (
        <button className="ask-ai-launcher" onClick={() => setIsOpen(true)} aria-label="Ask AI">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="M8 12H8.01M12 12H12.01M16 12H16.01" strokeLinecap="round" />
            <path d="M21 12c0 4.4-4 8-9 8-1.6 0-3-.3-4.3-1L3 20l1.2-3.7C3.5 15.1 3 13.6 3 12c0-4.4 4-8 9-8s9 3.6 9 8z" strokeLinejoin="round" />
          </svg>
          Ask AI
        </button>
      )}
    </ChatbotCtx.Provider>
  );
}

function ChatbotPanel({ workspace, onClose, onDispatcher }: { workspace: string; onClose: () => void; onDispatcher: (d: Dispatch) => void }) {
  const [backend, setBackend] = useState<IAnalyticalBackend | null>(null);
  const [settings, setSettings] = useState<{ ready: boolean; value?: IUserWorkspaceSettings }>({ ready: false });
  const [historyCollapsed, setHistoryCollapsed] = useState(true);
  const dispatchRef = useRef<Dispatch | null>(null);

  useEffect(() => {
    let live = true;
    getBackend().then((b) => {
      if (!live) return;
      setBackend(b);
      settingsFor(b, workspace).then((value) => live && setSettings({ ready: true, value }));
    });
    return () => {
      live = false;
    };
  }, [workspace]);

  const handleDispatcher = useCallback(
    (d: Dispatch) => {
      dispatchRef.current = d;
      onDispatcher(d);
    },
    [onDispatcher],
  );

  return (
    <aside className="gd-chatbot-panel chatbot-dock" aria-label="AI Assistant">
      <div className="chatbot-header">
        <div>
          <h3 className="gd-chatbot-title">AI Assistant</h3>
          <div className="chatbot-sub">{workspace}</div>
        </div>
        <button onClick={onClose} title="Close AI Assistant" aria-label="Close AI Assistant" className="chatbot-close">
          ✕
        </button>
      </div>
      <div className="chatbot-body">
        {!backend || !settings.ready ? (
          <div className="chatbot-loading">
            <span className="spinner" /> Connecting the assistant…
          </div>
        ) : (
          <BackendProvider backend={backend}>
            <WorkspaceProvider workspace={workspace}>
              {/* one shared store, so the history list and the chat stay in sync */}
              <GenAiStore backend={backend} workspace={workspace} onDispatcher={handleDispatcher} settings={settings.value}>
                <div className="chatbot-columns">
                  <div className={`chatbot-history ${historyCollapsed ? "collapsed" : ""}`}>
                    <div className="chatbot-history-head">
                      {!historyCollapsed && <span className="chatbot-history-title">History</span>}
                      <div className="chatbot-history-buttons">
                        <button className="ch-btn accent" title="New chat" aria-label="New chat" onClick={() => dispatchRef.current?.(startNewConversationAction())}>
                          +
                        </button>
                        <button
                          className="ch-btn"
                          title={historyCollapsed ? "Show history" : "Hide history"}
                          aria-label={historyCollapsed ? "Show history" : "Hide history"}
                          onClick={() => setHistoryCollapsed((c) => !c)}
                        >
                          {historyCollapsed ? "⟲" : "‹"}
                        </button>
                      </div>
                    </div>
                    {!historyCollapsed && (
                      <div className="chatbot-history-list">
                        <GenAIConversations />
                      </div>
                    )}
                  </div>
                  <div className="chatbot-chat">
                    <GenAIAssistant disableFullControl={true} />
                  </div>
                </div>
              </GenAiStore>
            </WorkspaceProvider>
          </BackendProvider>
        )}
      </div>
    </aside>
  );
}
