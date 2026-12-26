import { useEffect, useMemo, useState } from "react";
import { CATALOG_TAG, currentProfile, deleteHome, loadCatalog, loadHome, saveHome, type Catalog, type CatalogItem, type HomeItem, type Profile } from "./home";

const SIZES = [
  { w: 3, label: "S" },
  { w: 6, label: "M" },
  { w: 12, label: "L" },
];

/**
 * Self-service home page. "Customize" opens an editor: pick visualizations from the catalog, drag them into
 * order, choose a width, save. The saved page is the user's own private GoodData dashboard, shown below like
 * any other dashboard (with the agentic summary on top of it).
 */
export function MyHomeEditor({
  ws,
  catalog,
  profile,
  initial,
  onSaved,
  onClose,
}: {
  ws: string;
  catalog: Catalog;
  profile: Profile;
  initial: HomeItem[];
  onSaved: (removed?: boolean) => void;
  onClose: () => void;
}) {
  const [items, setItems] = useState<HomeItem[]>(initial.length ? initial : catalog.templateKeys);
  const [query, setQuery] = useState("");
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const byKey = useMemo(() => new Map(catalog.items.map((i) => [i.key, i])), [catalog]);
  const chosen = new Set(items.map((i) => i.key));

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const map = new Map<string, CatalogItem[]>();
    for (const it of catalog.items) {
      if (q && !`${it.title} ${it.source}`.toLowerCase().includes(q)) continue;
      map.set(it.source, [...(map.get(it.source) || []), it]);
    }
    return [...map.entries()];
  }, [catalog, query]);

  const toggle = (it: CatalogItem) =>
    setItems((cur) => (cur.some((c) => c.key === it.key) ? cur.filter((c) => c.key !== it.key) : [...cur, { key: it.key, gridWidth: it.size.gridWidth }]));
  const move = (from: number, to: number) =>
    setItems((cur) => {
      const next = [...cur];
      const [x] = next.splice(from, 1);
      next.splice(to > from ? to - 1 : to, 0, x);
      return next;
    });

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await saveHome(ws, profile, catalog, items);
      onSaved();
    } catch (e: any) {
      setError(`Saving failed: ${e.message}`);
    }
    setBusy(false);
  };
  const remove = async () => {
    if (!confirm("Remove your home page? The template and other users' pages are not affected.")) return;
    setBusy(true);
    try {
      await deleteHome(ws, profile.userId);
      onSaved(true);
    } catch (e: any) {
      setError(`Removing failed: ${e.message}`);
    }
    setBusy(false);
  };

  return (
    <div className="home-editor" role="dialog" aria-label="Customize my home">
      <div className="he-head">
        <div>
          <h2>Customize my home</h2>
          <div className="muted small">
            Pick visualizations, drag to reorder, choose S / M / L width. Saved only for you ({profile.name}); the template "{catalog.templateTitle}" stays as it is.
          </div>
        </div>
        <div className="he-actions">
          {initial.length > 0 && (
            <button className="btn ghost sm" onClick={remove} disabled={busy}>
              Remove my home
            </button>
          )}
          <button className="btn ghost sm" onClick={() => setItems(catalog.templateKeys)} disabled={busy} title="Start again from the template">
            ↺ Reset to template
          </button>
          <button className="btn sm" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn primary sm" onClick={save} disabled={busy || !items.length}>
            {busy ? "Saving…" : "Save my home"}
          </button>
        </div>
      </div>
      {error && <div className="error-box">{error}</div>}
      <div className="he-body">
        <div className="he-catalog">
          <input className="he-search" placeholder={`Search ${catalog.items.length} visualizations…`} value={query} onChange={(e) => setQuery(e.target.value)} />
          <div className="muted small he-hint">From the dashboards tagged "{CATALOG_TAG}" that you can open.
            {catalog.restricted > 0 && ` ${catalog.restricted} more are not shared with you, so they are not listed.`}
          </div>
          {groups.map(([source, list]) => (
            <div key={source} className="he-group">
              <div className="nav-label dark">{source}</div>
              {list.map((it) => (
                <label key={it.key} className={`he-item ${chosen.has(it.key) ? "on" : ""}`}>
                  <input type="checkbox" checked={chosen.has(it.key)} onChange={() => toggle(it)} />
                  <span className="he-item-title">{it.title}</span>
                  <span className="he-kind">{it.kind === "visualizationSwitcher" ? "switcher" : it.size.gridHeight <= 12 ? "KPI" : "chart"}</span>
                </label>
              ))}
            </div>
          ))}
        </div>
        <div className="he-canvas">
          <div className="ag-label">
            Your page <span className="muted">· {items.length} visualizations · drag to reorder</span>
          </div>
          <div className="he-grid" onDragOver={(e) => e.preventDefault()} onDrop={() => drag !== null && (move(drag, items.length), setDrag(null), setOver(null))}>
            {items.map((h, i) => {
              const it = byKey.get(h.key);
              if (!it) return null;
              return (
                <div
                  key={h.key}
                  className={`he-tile ${drag === i ? "dragging" : ""} ${over === i ? "over" : ""}`}
                  style={{ gridColumn: `span ${h.gridWidth}`, gridRow: `span ${Math.min(8, Math.max(4, Math.round(it.size.gridHeight / 4)))}` }}
                  draggable
                  onDragStart={() => setDrag(i)}
                  onDragEnd={() => (setDrag(null), setOver(null))}
                  onDragOver={(e) => (e.preventDefault(), e.stopPropagation(), setOver(i))}
                  onDrop={(e) => {
                    e.stopPropagation();
                    if (drag !== null && drag !== i) move(drag, i);
                    setDrag(null);
                    setOver(null);
                  }}
                >
                  <div className="he-tile-top">
                    <span className="he-grip" aria-hidden>⋮⋮</span>
                    <b>{it.title}</b>
                    <button className="he-x" title="Remove" onClick={() => setItems((cur) => cur.filter((c) => c.key !== h.key))}>
                      ✕
                    </button>
                  </div>
                  <div className="muted small he-src">{it.source}</div>
                  <div className="he-sizes">
                    {SIZES.map((s) => (
                      <button
                        key={s.w}
                        className={h.gridWidth === s.w ? "on" : ""}
                        onClick={() => setItems((cur) => cur.map((c) => (c.key === h.key ? { ...c, gridWidth: s.w } : c)))}
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
            {!items.length && <div className="muted small he-empty">Tick visualizations on the left to add them.</div>}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Loads who is signed in, the catalog and their saved home. */
export function useMyHome(ws: string, templateId: string) {
  const [state, setState] = useState<{ profile?: Profile; catalog?: Catalog; home?: { id: string; items: HomeItem[] } | null; error?: string; version: number }>({
    version: 0,
  });
  const reload = () => setState((s) => ({ ...s, version: s.version + 1 }));
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const profile = await currentProfile();
        const [catalog, home] = await Promise.all([loadCatalog(ws, templateId), loadHome(ws, profile.userId)]);
        if (live) setState((s) => ({ ...s, profile, catalog, home, error: undefined }));
      } catch (e: any) {
        if (live) setState((s) => ({ ...s, error: e.message }));
      }
    })();
    return () => {
      live = false;
    };
  }, [ws, templateId, state.version]);
  return { ...state, reload };
}
