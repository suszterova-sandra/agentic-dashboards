/**
 * Two ways to reach GoodData:
 *  - local (npm run dev + server.py): every call goes to /gd on the local server, which adds the API token;
 *  - static (VITE_STATIC=1, e.g. GitHub Pages): no server and no token in the build. The browser calls GoodData
 *    directly, as the visitor: their GoodData login (session cookie) or an API token they paste in (kept in
 *    this browser only). The site's origin must be in the GoodData organization's allowed origins.
 */
export const STATIC = import.meta.env.VITE_STATIC === "1";

const STATIC_CONFIG = {
  // set at build time (GitHub: repository variables, see .github/workflows/pages.yml)
  host: `https://${(import.meta.env.VITE_GD_HOST || "").replace(/^https?:\/\//, "")}`,
  workspace: import.meta.env.VITE_GD_WORKSPACE || "",
  defaultDashboard: import.meta.env.VITE_GD_DASHBOARD || "",
};

export class GdError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

// ------------------------------------------------------------------ static mode: who the visitor is

export type Auth = { kind: "token"; token: string } | { kind: "session" };
const TOKEN_KEY = "gdApiToken";
let auth: Auth | null = null;

export const getAuth = () => auth;

/** Static mode: a saved token if it still works, else a GoodData login session in this browser, else null. */
export async function detectAuth(): Promise<Auth | null> {
  const saved = localStorage.getItem(TOKEN_KEY);
  if (saved && (await profile({ kind: "token", token: saved }))) return (auth = { kind: "token", token: saved });
  if (saved) localStorage.removeItem(TOKEN_KEY);
  if (await profile({ kind: "session" })) return (auth = { kind: "session" });
  return (auth = null);
}

export async function saveToken(token: string): Promise<boolean> {
  const a: Auth = { kind: "token", token: token.trim() };
  if (!(await profile(a))) return false;
  localStorage.setItem(TOKEN_KEY, a.token);
  auth = a;
  return true;
}

export function signOut() {
  localStorage.removeItem(TOKEN_KEY);
  auth = null;
}

/** GoodData's own login page, coming back to this page afterwards. */
export const loginUrl = () => `${STATIC_CONFIG.host}/appLogin?redirectTo=${encodeURIComponent(window.location.href)}`;

function profile(a: Auth) {
  return fetch(`${STATIC_CONFIG.host}/api/v1/profile`, { ...authInit(a), redirect: "manual", headers: { Accept: "application/json", ...authHeaders(a) } })
    .then((r) => (r.ok ? r.json() : null))
    .then((p) => (p?.userId ? p : null))
    .catch(() => null);
}

const authHeaders = (a: Auth | null): Record<string, string> => (a?.kind === "token" ? { Authorization: `Bearer ${a.token}` } : {});
const authInit = (a: Auth | null): RequestInit => (a?.kind === "session" ? { credentials: "include" } : {});

// ------------------------------------------------------------------ API calls

/** Raw call to GoodData (as the visitor on a static host, through the local proxy otherwise). */
export function gdFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const url = STATIC ? STATIC_CONFIG.host + path : "/gd" + path;
  return fetch(url, {
    ...init,
    ...(STATIC ? authInit(auth) : {}),
    headers: {
      Accept: "application/json",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(STATIC ? authHeaders(auth) : {}),
      ...(init.headers || {}),
    },
  });
}

export async function gd<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await gdFetch(path, init);
  if (!res.ok) throw new GdError(res.status, `${res.status} ${(await res.text().catch(() => "")).slice(0, 300)}`);
  return res.json();
}

export interface AppConfig {
  host: string;
  workspace: string;
  defaultDashboard: string;
}

export const loadConfig = (): Promise<AppConfig> => (STATIC ? Promise.resolve(STATIC_CONFIG) : fetch("/app/config").then((r) => r.json()));

let localToken: Promise<string> | null = null;
const getToken = async () => {
  if (STATIC) return auth?.kind === "token" ? auth.token : "";
  return (localToken ??= fetch("/app/token").then((r) => r.json()).then((r) => r.token));
};

/** With a GoodData login session the iframe signs in by itself; with a token it waits for the handshake. */
const usesToken = () => !STATIC || auth?.kind === "token";

export const dashboardUrl = (host: string, ws: string, id: string) =>
  usesToken()
    ? `${host}/embedded/workspace/${ws}/dashboards/?apiTokenAuthentication=true#/dashboard/${id}?apiTokenAuthentication=true&showNavigation=false`
    : `${host}/embedded/workspace/${ws}/dashboards/#/dashboard/${id}?showNavigation=false`;

/**
 * GoodData embedding handshake: the iframe posts `listeningForApiToken`, the app answers with `setApiToken`.
 * The dashboard iframe is then signed in without a GoodData login screen.
 */
export function installEmbedHandshake(host: string) {
  window.addEventListener("message", async (e: MessageEvent) => {
    if (e.origin !== host) return;
    const name = e.data?.gdc?.event?.name;
    const frame = [...document.querySelectorAll<HTMLIFrameElement>("iframe[data-gd]")].find((f) => f.contentWindow === e.source);
    if (!frame) return;
    if (name === "listeningForApiToken") {
      const token = await getToken();
      const product = e.data.gdc.product || "dashboard";
      if (token) (e.source as Window).postMessage({ gdc: { product, event: { name: "setApiToken", data: { token, type: "gooddata" } } } }, host);
    }
    if (["loaded", "resized", "dashboardLoaded"].includes(name)) frame.dispatchEvent(new CustomEvent("gd-ready"));
  });
}
