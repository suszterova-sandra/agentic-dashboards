import { useEffect, useRef, useState } from "react";
import { getAuth, isBuiltIn, listPersonas, removePersona, saveToken, signOut, switchPersona, type Persona } from "./api";
import type { Profile } from "./home";

/**
 * "View as": switch between users whose API tokens were added in this browser (demo personas).
 * The choice applies to this browser tab, so two tabs can show two users side by side.
 * Tokens stay in this browser's local storage; nothing is stored in the site.
 */
export function ViewAs({ profile }: { profile: Profile | null }) {
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [personas, setPersonas] = useState<Persona[]>(listPersonas());
  const ref = useRef<HTMLDivElement>(null);
  const usingToken = getAuth()?.kind === "token";

  useEffect(() => {
    if (!open) return;
    setPersonas(listPersonas());
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const go = (userId: string | null) => {
    switchPersona(userId);
    location.reload();
  };
  const newTab = (userId: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set("as", userId);
    window.open(url.toString(), "_blank");
  };
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    if (await saveToken(token)) location.reload();
    else {
      setBusy(false);
      setError("GoodData did not accept this token.");
    }
  };

  return (
    <div className="viewas" ref={ref}>
      <button className="viewas-btn" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open}>
        <span className="viewas-label">Viewing as</span>
        <b>{profile?.name || "…"}</b>
        <span className="viewas-caret">▾</span>
      </button>
      {open && (
        <div className="viewas-menu" role="menu">
          <div className="viewas-head">View the app as</div>
          {personas.map((p) => {
            const current = usingToken && p.userId === profile?.userId;
            return (
              <div key={p.userId} className={`viewas-row ${current ? "on" : ""}`}>
                <button className="viewas-pick" role="menuitem" onClick={() => !current && go(p.userId)}>
                  <span className="viewas-check">{current ? "✓" : ""}</span>
                  <span className="viewas-name">{p.name}</span>
                  <span className="viewas-id">{p.userId}</span>
                </button>
                <button className="viewas-icon" title="Open in a new tab as this user" onClick={() => newTab(p.userId)}>
                  ↗
                </button>
                {isBuiltIn(p) ? (
                  <span className="viewas-tag" title="Demo user built into this site">demo</span>
                ) : (
                  <button className="viewas-icon" title="Remove this user from this browser" onClick={() => (removePersona(p.userId), current ? location.reload() : setPersonas(listPersonas()))}>
                    ×
                  </button>
                )}
              </div>
            );
          })}
          <div className={`viewas-row ${!usingToken ? "on" : ""}`}>
            <button className="viewas-pick" role="menuitem" onClick={() => usingToken && go(null)}>
              <span className="viewas-check">{!usingToken ? "✓" : ""}</span>
              <span className="viewas-name">My GoodData login</span>
              <span className="viewas-id">this browser's session</span>
            </button>
          </div>
          {adding ? (
            <form className="viewas-add" onSubmit={add}>
              <input type="password" autoFocus placeholder="Paste a user's API token" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" />
              <button className="btn primary sm" disabled={!token.trim() || busy}>
                {busy ? "Checking…" : "Add"}
              </button>
              {error && <div className="viewas-error">{error}</div>}
            </form>
          ) : (
            <button className="viewas-action" onClick={() => setAdding(true)}>
              + Add a user (API token)
            </button>
          )}
          {usingToken && (
            <button
              className="viewas-action muted"
              onClick={() => {
                signOut();
                location.reload();
              }}
            >
              {personas.some((p) => isBuiltIn(p) && p.userId === profile?.userId) ? "Sign out" : "Sign out and forget this user"}
            </button>
          )}
          <div className="viewas-foot">Tokens stay in this browser only. Each tab can view as a different user.</div>
        </div>
      )}
    </div>
  );
}
