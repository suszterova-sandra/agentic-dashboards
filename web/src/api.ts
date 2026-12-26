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
const PERSONAS_KEY = "gdPersonas";
const SESSION = "__session__"; // "use my GoodData login" as the active choice
let auth: Auth | null = null;

export const getAuth = () => auth;

/** A user the visitor can view the app as: their API token, kept in this browser only. */
export interface Persona {
  userId: string;
  name: string;
  token: string;
}

export const listPersonas = (): Persona[] => {
  try {
    return JSON.parse(localStorage.getItem(PERSONAS_KEY) || "[]");
  } catch {
    return [];
  }
};
const savePersonas = (list: Persona[]) => localStorage.setItem(PERSONAS_KEY, JSON.stringify(list));

// The active choice lives per browser tab (sessionStorage), so each tab can view the app as someone else;
// localStorage keeps the last choice for new tabs.
const activeChoice = () => sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY);
const setActive = (value: string) => {
  sessionStorage.setItem(TOKEN_KEY, value);
  localStorage.setItem(TOKEN_KEY, value);
};

/** Static mode: the tab's chosen persona if its token still works, else a GoodData login session, else null. */
export async function detectAuth(): Promise<Auth | null> {
  await seedBuiltIn();
  // ?as=<userId> opens a tab as that persona
  const url = new URL(window.location.href);
  const as = url.searchParams.get("as");
  if (as) {
    const p = listPersonas().find((x) => x.userId === as);
    sessionStorage.setItem(TOKEN_KEY, p ? p.token : SESSION);
    url.searchParams.delete("as");
    history.replaceState(null, "", url.toString());
  }
  const saved = activeChoice();
  if (saved && saved !== SESSION) {
    if (await profile({ kind: "token", token: saved })) {
      // a token signed in before personas existed: list it too
      if (!listPersonas().some((x) => x.token === saved)) await saveToken(saved);
      return (auth = { kind: "token", token: saved });
    }
    sessionStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(TOKEN_KEY);
  }
  if (await profile({ kind: "session" })) return (auth = { kind: "session" });
  return (auth = null);
}

// Demo users built into the site (VITE_GD_VIEW_TOKENS, from the GD_VIEW_TOKENS repository secret): listed in
// "View as" for every visitor. Anyone who opens the site can read these tokens, so give those users view access
// to a few dashboards only.
const BUILT_IN: string[] = (import.meta.env.VITE_GD_VIEW_TOKENS || "").split(/[\s,]+/).filter(Boolean);
export const isBuiltIn = (p: Persona) => BUILT_IN.includes(p.token);

async function personaFor(token: string): Promise<Persona | null> {
  const a: Auth = { kind: "token", token };
  const p = await profile(a);
  if (!p) return null;
  const u = await fetch(`${STATIC_CONFIG.host}/api/v1/entities/users/${encodeURIComponent(p.userId)}`, { cache: "no-store", headers: authHeaders(a) })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  const at = u?.data?.attributes || {};
  return { userId: p.userId, name: [at.firstname, at.lastname].filter(Boolean).join(" ") || at.email || p.name || p.userId, token };
}

const remember = (p: Persona) => savePersonas([...listPersonas().filter((x) => x.userId !== p.userId), p]);

async function seedBuiltIn() {
  const known = listPersonas();
  for (const t of BUILT_IN.filter((t) => !known.some((x) => x.token === t))) {
    const p = await personaFor(t);
    if (p) remember(p);
  }
}

/** Checks the token, remembers it as a persona (named from GoodData) and makes it this tab's user. */
export async function saveToken(token: string): Promise<boolean> {
  const p = await personaFor(token.trim());
  if (!p) return false;
  remember(p);
  setActive(p.token);
  auth = { kind: "token", token: p.token };
  return true;
}

/** Make a saved persona (or null = the GoodData login) this tab's user; the caller reloads. */
export function switchPersona(userId: string | null) {
  const p = userId ? listPersonas().find((x) => x.userId === userId) : null;
  setActive(p ? p.token : SESSION);
}

export function removePersona(userId: string) {
  const p = listPersonas().find((x) => x.userId === userId);
  savePersonas(listPersonas().filter((x) => x.userId !== userId));
  if (p && activeChoice() === p.token) {
    sessionStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(TOKEN_KEY);
  }
}

/** Forget this tab's token (and its persona); with a GoodData login, the next load uses that login. */
export function signOut() {
  const t = activeChoice();
  if (t && !BUILT_IN.includes(t)) savePersonas(listPersonas().filter((x) => x.token !== t));
  sessionStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(TOKEN_KEY);
  auth = null;
}

/** GoodData's own login page, coming back to this page afterwards. */
export const loginUrl = () => `${STATIC_CONFIG.host}/appLogin?redirectTo=${encodeURIComponent(window.location.href)}`;

function profile(a: Auth) {
  // no-store: the profile URL is the same for every user, and a cached answer would name the previous one
  return fetch(`${STATIC_CONFIG.host}/api/v1/profile`, { ...authInit(a), cache: "no-store", redirect: "manual", headers: { Accept: "application/json", ...authHeaders(a) } })
    .then((r) => (r.ok ? r.json() : null))
    .then((p) => (p?.userId ? p : null))
    .catch(() => null);
}

const authHeaders = (a: Auth | null): Record<string, string> => (a?.kind === "token" ? { Authorization: `Bearer ${a.token}` } : {});
const authInit = (a: Auth | null): RequestInit => (a?.kind === "session" ? { credentials: "include" } : {});

// ------------------------------------------------------------------ API calls

export async function gd<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const url = STATIC ? STATIC_CONFIG.host + path : "/gd" + path;
  const res = await fetch(url, {
    // answers differ per user while URLs don't: never reuse one cached for another user (View as)
    cache: "no-store",
    ...init,
    ...(STATIC ? authInit(auth) : {}),
    headers: {
      Accept: "application/json",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(STATIC ? authHeaders(auth) : {}),
      ...(init.headers || {}),
    },
  });
  if (!res.ok) throw new GdError(res.status, `${res.status} ${(await res.text().catch(() => "")).slice(0, 300)}`);
  if (res.status === 204) return null as T;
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
