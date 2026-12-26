import { gd, GdError } from "./api";

/**
 * Self-service "My home": every user builds a personal page from a catalog of visualizations.
 *
 * - The catalog is every insight / visualization-switcher widget on the dashboards tagged CATALOG_TAG that the
 *   user can open. GoodData sharing decides what each user sees, so one catalog per role is just "share these
 *   dashboards with that group".
 * - The template (TEMPLATE, default the app's first dashboard) gives a new home its starting widgets and its
 *   filters. The template itself is never changed.
 * - A home is saved as a real GoodData dashboard (id myhome_<user>, tag HOME_TAG) created with the user's own
 *   credentials. GoodData makes new dashboards private to their creator, so every user gets their own page and
 *   nobody else's changes leak into it. It opens in GoodData too, and the user can share it from there.
 */

export const HOME_TAG = "my-home";
export const CATALOG_TAG = import.meta.env.VITE_GD_HOME_CATALOG_TAG || "Ecommerce Loyalty Suite";
const TEMPLATE = import.meta.env.VITE_GD_HOME_TEMPLATE || "";
const JSONAPI = "application/vnd.gooddata.api+json";

export interface Profile {
  userId: string;
  name: string;
}

export interface CatalogItem {
  key: string; // <dashboard id>:<widget localIdentifier>
  title: string;
  source: string; // "<dashboard> · <tab>"
  dashboardId: string;
  kind: "insight" | "visualizationSwitcher";
  widget: any;
  size: { gridWidth: number; gridHeight: number };
}

export interface HomeItem {
  key: string;
  gridWidth: number;
}

export interface Catalog {
  items: CatalogItem[];
  templateId: string;
  templateTitle: string;
  templateKeys: HomeItem[];
  /** Widgets left out because their visualization is not shared with this user. */
  restricted: number;
  templateFilterContext?: string;
}

let profileP: Promise<Profile> | null = null;
export const currentProfile = () =>
  (profileP ??= gd("/api/v1/profile").then(async (p) => {
    // the profile has no display name; the user entity does (readable for the user themselves or an admin)
    const u = await gd(`/api/v1/entities/users/${p.userId}`).catch(() => null);
    const a = u?.data?.attributes || {};
    const name = [a.firstname, a.lastname].filter(Boolean).join(" ") || a.email || p.name || p.userId;
    return { userId: p.userId, name };
  }));

export const homeId = (userId: string) => `myhome_${userId.toLowerCase().replace(/[^a-z0-9_-]+/g, "_")}`;

const widgetTitle = (w: any, viz: Map<string, string>) => {
  if (w.title) return w.title as string;
  if (w.type === "insight") return viz.get(w.insight?.identifier?.id) || w.insight?.identifier?.id;
  const first = w.visualizations?.[0];
  return first?.title || viz.get(first?.insight?.identifier?.id) || "Visualization switcher";
};

/** Layout parts of a dashboard: its tabs, or the root layout when it has no tabs. */
const tabsOf = (content: any): { title: string; layout: any; filterContext?: string }[] =>
  content?.tabs?.length
    ? content.tabs.map((t: any) => ({ title: t.title, layout: t.layout, filterContext: t.filterContextRef?.identifier?.id }))
    : [{ title: "", layout: content?.layout, filterContext: content?.filterContextRef?.identifier?.id }];

export async function loadCatalog(ws: string, fallbackTemplate: string): Promise<Catalog> {
  const [dash, viz] = await Promise.all([
    gd(`/api/v1/entities/workspaces/${ws}/analyticalDashboards?size=200`),
    gd(`/api/v1/entities/workspaces/${ws}/visualizationObjects?size=1000`),
  ]);
  const vizTitles = new Map<string, string>(viz.data.map((v: any) => [v.id, v.attributes.title]));
  const all: any[] = dash.data.filter((d: any) => !(d.attributes.tags || []).includes(HOME_TAG));
  const sources = all
    .filter((d) => (d.attributes.tags || []).includes(CATALOG_TAG))
    .sort((a, b) => a.attributes.title.localeCompare(b.attributes.title, undefined, { numeric: true }));
  let template =
    all.find((d) => d.id === TEMPLATE) ||
    all.find((d) => d.id === fallbackTemplate) ||
    all.find((d) => d.id === `${fallbackTemplate}_t0`) || // the default dashboard split into tab dashboards
    sources[0];
  // a dashboard split into tab dashboards: start from its first tab
  if (template && (template.attributes.tags || []).includes("split-into-tabs")) {
    const group = `group:${template.attributes.title}`;
    template = sources.filter((d) => (d.attributes.tags || []).includes(group)).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }))[0] || sources[0];
  }
  if (template && !sources.includes(template)) sources.unshift(template);

  const items: CatalogItem[] = [];
  let restricted = 0;
  for (const d of sources) {
    const content = d.attributes.content || (await gd(`/api/v1/entities/workspaces/${ws}/analyticalDashboards/${d.id}`)).data.attributes.content;
    for (const tab of tabsOf(content)) {
      for (const section of tab.layout?.sections || []) {
        for (const item of section.items || []) {
          const w = item.widget;
          if (!w || (w.type !== "insight" && w.type !== "visualizationSwitcher")) continue;
          // only what this user may see: with restricted visibility a dashboard can't reference a hidden visualization
          let widget = w;
          if (w.type === "insight" && !vizTitles.has(w.insight?.identifier?.id)) {
            restricted++;
            continue;
          }
          if (w.type === "visualizationSwitcher") {
            const visible = (w.visualizations || []).filter((v: any) => vizTitles.has(v.insight?.identifier?.id));
            if (!visible.length) {
              restricted++;
              continue;
            }
            if (visible.length < w.visualizations.length) widget = { ...w, visualizations: visible };
          }
          items.push({
            key: `${d.id}:${w.localIdentifier}`,
            title: widgetTitle(w, vizTitles),
            source: tab.title ? `${d.attributes.title} · ${tab.title}` : d.attributes.title,
            dashboardId: d.id,
            kind: w.type,
            widget,
            size: { gridWidth: item.size?.xl?.gridWidth || 6, gridHeight: item.size?.xl?.gridHeight || 22 },
          });
        }
      }
    }
  }
  const templateContent = template?.attributes.content;
  const firstTab = templateContent ? tabsOf(templateContent)[0] : undefined;
  const templateKeys = items
    .filter((i) => i.dashboardId === template?.id && firstTab && i.source.endsWith(firstTab.title))
    .map((i) => ({ key: i.key, gridWidth: i.size.gridWidth }));
  return {
    items,
    templateId: template?.id || "",
    templateTitle: template?.attributes.title || "",
    templateKeys,
    restricted,
    templateFilterContext: templateContent?.filterContextRef?.identifier?.id || firstTab?.filterContext,
  };
}

/** The user's saved home, or null when they have not made one yet. */
export async function loadHome(ws: string, userId: string): Promise<{ id: string; items: HomeItem[] } | null> {
  const id = homeId(userId);
  try {
    const r = await gd(`/api/v1/entities/workspaces/${ws}/analyticalDashboards/${id}`);
    const sections = r.data.attributes.content?.layout?.sections || [];
    const items: HomeItem[] = sections.flatMap((s: any) =>
      (s.items || []).map((i: any) => ({ key: i.widget?.properties?.homeSource || "", gridWidth: i.size?.xl?.gridWidth || 6 })),
    );
    return { id, items: items.filter((i) => i.key) };
  } catch (e) {
    if (e instanceof GdError && e.status === 404) return null;
    throw e;
  }
}

async function upsert(ws: string, type: "analyticalDashboards" | "filterContexts", id: string, attributes: any) {
  const kind = type === "analyticalDashboards" ? "analyticalDashboard" : "filterContext";
  const body = JSON.stringify({ data: { id, type: kind, attributes } });
  const headers = { "Content-Type": JSONAPI, Accept: JSONAPI };
  try {
    return await gd(`/api/v1/entities/workspaces/${ws}/${type}/${id}`, { method: "PUT", body, headers });
  } catch (e) {
    if (!(e instanceof GdError) || e.status !== 404) throw e;
    return gd(`/api/v1/entities/workspaces/${ws}/${type}`, { method: "POST", body, headers });
  }
}

/** Ids of the attribute filters (by label) and date filters (by dataset) in a filter context. */
function filterIds(fc: any) {
  const labels = new Set<string>();
  const dates = new Set<string>();
  for (const f of fc?.filters || []) {
    if (f.attributeFilter) labels.add(f.attributeFilter.displayForm?.identifier?.id);
    if (f.dateFilter?.dataSet) dates.add(f.dateFilter.dataSet.identifier?.id);
  }
  return { labels, dates };
}

/** Saves the home as the user's own dashboard; returns its id. */
export async function saveHome(ws: string, profile: Profile, catalog: Catalog, items: HomeItem[]): Promise<string> {
  const id = homeId(profile.userId);
  const fcId = `${id}-fc`;
  // the home gets its own copy of the template's filters, so the template is never touched
  let fcContent: any = { filters: [], version: "2" };
  if (catalog.templateFilterContext) {
    const fc = await gd(`/api/v1/entities/workspaces/${ws}/filterContexts/${catalog.templateFilterContext}`).catch(() => null);
    if (fc) fcContent = fc.data.attributes.content;
  }
  await upsert(ws, "filterContexts", fcId, { title: "filterContext", description: "", content: fcContent });
  const { labels, dates } = filterIds(fcContent);

  const byKey = new Map(catalog.items.map((i) => [i.key, i]));
  const layoutItems = items
    .filter((h) => byKey.has(h.key))
    .map((h, n) => {
      const src = byKey.get(h.key)!;
      const w = JSON.parse(JSON.stringify(src.widget));
      w.localIdentifier = `home-${n}`;
      // keep "ignore this filter" only for filters the home has
      w.ignoreDashboardFilters = (w.ignoreDashboardFilters || []).filter((f: any) =>
        f.type === "attributeFilterReference" ? labels.has(f.displayForm?.identifier?.id) : dates.has(f.dataSet?.identifier?.id),
      );
      (w.visualizations || []).forEach((v: any, j: number) => (v.localIdentifier = `home-${n}-v${j}`));
      w.properties = { ...(w.properties || {}), homeSource: h.key };
      return { type: "IDashboardLayoutItem", size: { xl: { gridWidth: h.gridWidth, gridHeight: src.size.gridHeight } }, widget: w };
    });

  await upsert(ws, "analyticalDashboards", id, {
    title: "My home",
    description: `Personal home of ${profile.name}, started from ${catalog.templateTitle}.`,
    tags: [HOME_TAG],
    content: {
      version: "2",
      filterContextRef: { identifier: { id: fcId, type: "filterContext" } },
      layout: { type: "IDashboardLayout", sections: [{ type: "IDashboardLayoutSection", items: layoutItems }] },
    },
  });
  return id;
}

export async function deleteHome(ws: string, userId: string) {
  const id = homeId(userId);
  for (const path of [`analyticalDashboards/${id}`, `filterContexts/${id}-fc`]) {
    await gd(`/api/v1/entities/workspaces/${ws}/${path}`, { method: "DELETE" }).catch((e) => {
      if (!(e instanceof GdError) || e.status !== 404) throw e; // 404: already gone
    });
  }
}
