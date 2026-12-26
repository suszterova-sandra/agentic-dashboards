import { gd } from "./api";

/**
 * Agentic dashboard summary.
 * GoodData's AI dashboard summary in a fixed structure, plus key points that run key driver analysis
 * (computeChangeAnalysis) for the metric they mention. The dashboard itself is an iframe.
 */

const FORMAT_HINT = [
  "Structure the answer with exactly these three markdown sections and nothing else:",
  "## Summary - 2 to 3 sentences with the headline numbers for the filtered period.",
  "## Key Insights - 3 to 5 bullets; start each bullet with the metric name in bold, exactly as it is named on the dashboard, followed by its value and change.",
  "## Areas to Watch - 2 or 3 short, actionable recommendations, one per bullet.",
  "Use **bold** for key figures.",
].join("\n");

export interface ParsedSummary {
  summary: string;
  insights: string[];
  recommendations: string[];
  generatedAt?: string;
  visualizations: number;
}

const stripBullet = (line: string) => line.replace(/^\s*(?:[-*•]|\d+\.)\s+/, "").trim();

export function parseSummary(md: string): Omit<ParsedSummary, "visualizations"> {
  const sections = new Map<string, string[]>();
  let current = "summary";
  for (const line of md.split("\n")) {
    const heading = line.match(/^#{1,4}\s+(.+)$/);
    if (heading) {
      current = heading[1].trim().toLowerCase();
      continue;
    }
    if (line.trim()) sections.set(current, [...(sections.get(current) ?? []), line]);
  }
  const find = (...keys: string[]) => [...sections.entries()].find(([h]) => keys.some((k) => h.includes(k)))?.[1] ?? [];
  return {
    summary: find("summary").map(stripBullet).join(" "),
    insights: find("insight", "highlight").map(stripBullet).filter(Boolean),
    recommendations: find("watch", "recommend").map(stripBullet).filter(Boolean),
  };
}

const summaries = new Map<string, Promise<ParsedSummary>>();

/** Visualizations tagged NO_AI_TAG are left out of every summary (a way to manage what the AI looks at). */
export const NO_AI_TAG = "no-ai-summary";
let excludedP: Promise<string[]> | null = null;
export const excludedVisualizations = (ws: string) =>
  (excludedP ??= gd(`/api/v1/entities/workspaces/${ws}/visualizationObjects?size=1000`)
    .then((r) => r.data.filter((v: any) => (v.attributes.tags || []).includes(NO_AI_TAG)).map((v: any) => v.id as string))
    .catch(() => []));

// the AI summary occasionally fails with a 5xx under load: retry twice before giving up
function withRetry<T>(call: () => Promise<T>, attempt = 0): Promise<T> {
  return call().catch(async (e) => {
    if (e.status >= 500 && attempt < 2) {
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      return withRetry(call, attempt + 1);
    }
    throw e;
  });
}

/** GoodData's AI summary of one dashboard tab (tabId) or, without tabId, of its first tab. */
export function dashboardSummary(ws: string, dashboardId: string, force = false, tabId?: string) {
  const key = `${ws}|${dashboardId}|${tabId || ""}`;
  if (force || !summaries.has(key)) {
    const p = excludedVisualizations(ws)
      .then((excludeVisualizations) =>
        withRetry(() =>
          gd(`/api/v1/ai/workspaces/${ws}/summary`, {
            method: "POST",
            body: JSON.stringify({ dashboardId, formatHint: FORMAT_HINT, ...(tabId ? { tabId } : {}), ...(excludeVisualizations.length ? { excludeVisualizations } : {}) }),
          }),
        ),
      )
      .then((r: any) => ({ ...parseSummary(r.summary), generatedAt: r.generatedAt, visualizations: r.visualizationsIncluded?.length || 0 }));
    p.catch(() => summaries.delete(key));
    summaries.set(key, p);
  }
  return summaries.get(key)!;
}

// ------------------------------------------------------------------ briefing across several dashboards

const BRIEFING_HINT = [
  "You are briefing a loyalty program manager at the start of the day. Structure the answer with exactly these markdown sections and nothing else:",
  "## Focus today - exactly 3 bullets, most important first. Start each with a short bold title, then what happened with the key figures, then what to do.",
  "## Summary - 2 to 3 sentences with the headline numbers for the period.",
  "## Key Insights - 4 to 6 bullets; start each bullet with the metric name in bold, exactly as it is named on the dashboard, followed by its value and change.",
  "Use **bold** for key figures.",
].join("\n");

export interface Briefing {
  focus: string[];
  summary: string;
  insights: string[];
  dashboards: { id: string; title: string; visualizations: number }[];
  visualizations: number;
  excluded: number;
  generatedAt?: string;
}

const GRANULARITY: Record<string, string> = {
  "GDC.time.year": "YEAR",
  "GDC.time.quarter": "QUARTER",
  "GDC.time.month": "MONTH",
  "GDC.time.week_us": "WEEK",
  "GDC.time.date": "DAY",
};

/** A dashboard's saved date filter, as the filter the visualization would get on that dashboard. */
function dateFilterFor(fc: any, dateDataSet: any) {
  const f = (fc?.filters || []).find((x: any) => x.dateFilter && !x.dateFilter.dataSet)?.dateFilter;
  if (!f || !dateDataSet || f.from === undefined) return [];
  if (f.type === "absolute") return [{ absoluteDateFilter: { dataset: dateDataSet, from: f.from, to: f.to } }];
  const granularity = GRANULARITY[f.granularity];
  return granularity ? [{ relativeDateFilter: { dataset: dateDataSet, granularity, from: Number(f.from), to: Number(f.to) } }] : [];
}

const briefings = new Map<string, Promise<Briefing>>();

/**
 * One AI summary over every visualization of the dashboards with a tag (all their tabs), each with its own
 * dashboard's date filter: POST /api/v1/ai/workspaces/{ws}/summary/visualizations. GoodData reads the data and
 * writes the "focus today" list in one call, so nothing is collated by hand.
 */
export function tagBriefing(ws: string, tag: string, force = false) {
  const key = `${ws}|${tag}`;
  if (force || !briefings.has(key)) {
    const p = (async () => {
      const [list, excluded] = await Promise.all([gd(`/api/v1/entities/workspaces/${ws}/analyticalDashboards?size=200`), excludedVisualizations(ws)]);
      const dashboards = list.data
        .filter((d: any) => (d.attributes.tags || []).includes(tag))
        .sort((a: any, b: any) => a.attributes.title.localeCompare(b.attributes.title, undefined, { numeric: true }));
      const seen = new Set<string>();
      const items: any[] = [];
      const perDashboard: Briefing["dashboards"] = [];
      for (const d of dashboards) {
        const c = d.attributes.content || {};
        const tabs = c.tabs?.length ? c.tabs : [{ layout: c.layout, filterContextRef: c.filterContextRef }];
        let count = 0;
        for (const t of tabs) {
          const fcId = (t.filterContextRef || c.filterContextRef)?.identifier?.id;
          const fc = fcId ? (await gd(`/api/v1/entities/workspaces/${ws}/filterContexts/${fcId}`).catch(() => null))?.data.attributes.content : null;
          for (const section of t.layout?.sections || []) {
            for (const it of section.items || []) {
              const w = it.widget;
              // a switcher shows one visualization at a time: summarize the one it opens with
              const v = w?.type === "insight" ? w : w?.type === "visualizationSwitcher" ? w.visualizations?.[0] : null;
              const id = v?.insight?.identifier?.id;
              if (!id || seen.has(id) || excluded.includes(id)) continue;
              seen.add(id);
              count++;
              const filters = dateFilterFor(fc, v.dateDataSet);
              items.push(filters.length ? { visualizationId: id, filters } : id);
            }
          }
        }
        perDashboard.push({ id: d.id, title: d.attributes.title, visualizations: count });
      }
      if (!items.length) throw new Error(`No dashboards tagged "${tag}" with visualizations you can open.`);
      const r: any = await withRetry(() =>
        gd(`/api/v1/ai/workspaces/${ws}/summary/visualizations`, {
          method: "POST",
          body: JSON.stringify({ visualizations: items, filterContext: [], formatHint: BRIEFING_HINT }),
        }),
      );
      const parsed = parseSummary(r.summary || "");
      const focus = sectionOf(r.summary || "", "focus");
      return {
        focus: (focus.length ? focus : parsed.recommendations).slice(0, 3),
        summary: parsed.summary,
        insights: parsed.insights,
        dashboards: perDashboard,
        visualizations: r.visualizationsIncluded?.length ?? items.length,
        excluded: r.visualizationsExcluded?.length || 0,
        generatedAt: r.generatedAt,
      };
    })();
    p.catch(() => briefings.delete(key));
    briefings.set(key, p);
  }
  return briefings.get(key)!;
}

function sectionOf(md: string, key: string) {
  const out: string[] = [];
  let inside = false;
  for (const line of md.split("\n")) {
    const h = line.match(/^#{1,4}\s+(.+)$/);
    if (h) {
      inside = h[1].toLowerCase().includes(key);
      continue;
    }
    if (inside && line.trim()) out.push(stripBullet(line));
  }
  return out.filter(Boolean);
}

// ------------------------------------------------------------------ metrics: tie a key point to a metric

export interface Metric {
  id: string;
  title: string;
}

const METRIC_PREFIX = import.meta.env.VITE_GD_METRIC_PREFIX || "";
const normalize = (t: string) => t.toLowerCase().replace(/[^a-z0-9%]+/g, " ").trim();
const metricLists = new Map<string, Promise<Metric[]>>();

export function workspaceMetrics(ws: string) {
  if (!metricLists.has(ws)) {
    const p = gd(`/api/v1/entities/workspaces/${ws}/metrics?size=1000&origin=ALL`).then((r) =>
      r.data.map((m: any) => ({ id: m.id, title: m.attributes.title || m.id })),
    );
    p.catch(() => metricLists.delete(ws));
    metricLists.set(ws, p);
  }
  return metricLists.get(ws)!;
}

/**
 * The metric a key point talks about: an exact match on its bold lead first, otherwise the metric named
 * earliest in the text (the longer title on a tie, so "Net Sales" beats "Sales").
 */
export function matchMetric(text: string, metrics: Metric[]): Metric | undefined {
  const lead = normalize(text.match(/\*\*(.+?)\*\*/)?.[1] ?? "");
  const padded = ` ${normalize(text)} `;
  let best: { m: Metric; score: number } | undefined;
  for (const m of metrics) {
    const name = normalize(m.title);
    if (name.length < 4) continue;
    const at = padded.indexOf(` ${name} `);
    const base = lead === name ? 100000 : at >= 0 ? 10000 - at * 100 + name.length : 0;
    if (!base) continue;
    // optional: prefer the metrics the dashboards use over same-named older ones (VITE_GD_METRIC_PREFIX)
    const score = base + (METRIC_PREFIX && m.id.startsWith(METRIC_PREFIX) ? 0.5 : 0);
    if (score > (best?.score ?? 0)) best = { m, score };
  }
  return best?.m;
}

// ------------------------------------------------------------------ key driver analysis

export interface DriverChange {
  attribute: string;
  value: string;
  analyzed: number;
  reference: number;
  delta: number;
  significant: boolean;
  share: number; // of the overall change
}

export interface KdaResult {
  metric: Metric;
  period: { reference: string; analyzed: string };
  overall: { reference: number; analyzed: number };
  drivers: DriverChange[];
  restricted: number;
}

// date datasets to run key driver analysis on, in order (VITE_GD_DATE_DATASETS, comma-separated); the first one
// also decides which quarters have data
const DATE_DATASETS = (import.meta.env.VITE_GD_DATE_DATASETS || "date").split(",").map((s: string) => s.trim()).filter(Boolean);

interface Periods {
  analyzed: { api: string; label: string };
  reference: { api: string; label: string };
}

let periodsP: Promise<Periods> | null = null;

/** The last complete quarter with data and the one before it (the data lags, so "today" is not a good anchor). */
export function latestQuarters(ws: string): Promise<Periods> {
  periodsP ??= gd(`/api/v1/actions/workspaces/${ws}/execution/collectLabelElements?limit=1`, {
    method: "POST",
    body: JSON.stringify({ label: `${DATE_DATASETS[0]}.month`, sortOrder: "DESC" }),
  })
    .then((r) => r.elements?.[0]?.title as string)
    .catch(() => undefined)
    .then((latest) => {
      const now = new Date();
      let [y, m] = latest ? latest.split("-").map(Number) : [now.getFullYear(), now.getMonth() + 1];
      // quarter of the latest month, stepped back one if that quarter is not complete yet
      let q = Math.ceil(m / 3);
      if (m % 3 !== 0) q -= 1;
      if (q < 1) {
        q += 4;
        y -= 1;
      }
      const prev = q === 1 ? { y: y - 1, q: 4 } : { y, q: q - 1 };
      return {
        analyzed: { api: `${y}-${q}`, label: `Q${q} ${y}` },
        reference: { api: `${prev.y}-${prev.q}`, label: `Q${prev.q} ${prev.y}` },
      };
    });
  return periodsP;
}

const pretty = (id: string) => id.replace(/^.*\./, "").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
// technical and date-like attributes are not business drivers
const NOISE = /(^|[._])(id|key|month_key|image|img|url|email|latitude|longitude|code|ts|timestamp|date|month|year|quarter)([._]|$)/i;
const kdaCache = new Map<string, Promise<KdaResult>>();

async function runChangeAnalysis(ws: string, metric: Metric, dateDataset: string, p: Periods) {
  const start = await gd(`/api/v1/actions/workspaces/${ws}/execution/computeChangeAnalysis`, {
    method: "POST",
    body: JSON.stringify({
      measure: { localIdentifier: "m", definition: { measure: { item: { identifier: { id: metric.id, type: "metric" } } } } },
      dateAttribute: { localIdentifier: "d", label: { identifier: { id: `${dateDataset}.quarter`, type: "label" } } },
      referencePeriod: p.reference.api,
      analyzedPeriod: p.analyzed.api,
    }),
  });
  const rid = start.links.executionResult;
  for (let i = 0; i < 60; i++) {
    const res = await gd(`/api/v1/actions/workspaces/${ws}/execution/computeChangeAnalysis/result/${rid}`).catch((e) => {
      if (e.status === 404 || e.status === 202) return null;
      throw e;
    });
    if (res?.data) return res;
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error("timed out");
}

export function keyDrivers(ws: string, metric: Metric) {
  const key = `${ws}|${metric.id}`;
  if (!kdaCache.has(key)) {
    const p = (async () => {
      const periods = await latestQuarters(ws);
      let res: any;
      let lastError: unknown;
      for (const ds of DATE_DATASETS) {
        try {
          res = await runChangeAnalysis(ws, metric, ds, periods);
          if (res?.data?.length) break;
        } catch (e) {
          lastError = e; // the metric is not computable by this date dimension: try the next one
        }
      }
      if (!res) throw lastError ?? new Error("no date dimension fits this metric");
      const rows: any[] = res.data || [];
      const overall = rows[0]
        ? { reference: rows[0].overallMetricValueInReferencePeriod, analyzed: rows[0].overallMetricValueInAnalyzedPeriod }
        : { reference: 0, analyzed: 0 };
      const total = overall.analyzed - overall.reference;
      const informative = rows.filter(
        (r) => (r.attributeValuesChangeStd > 0 || r.isSignificantChange) && !NOISE.test(r.attributeRef?.identifier?.id || r.attributeName || ""),
      );
      const ranked = [...informative].sort((a, b) => Number(b.isSignificantChange) - Number(a.isSignificantChange) || b.metricValueDeltaAbs - a.metricValueDeltaAbs);
      const seen = new Set<string>();
      const perAttribute = new Map<string, number>();
      const drivers: DriverChange[] = [];
      for (const r of ranked) {
        const k = `${r.attributeName}|${r.attributeValue}`;
        if (seen.has(k) || (perAttribute.get(r.attributeName) ?? 0) >= 2) continue;
        seen.add(k);
        perAttribute.set(r.attributeName, (perAttribute.get(r.attributeName) ?? 0) + 1);
        drivers.push({
          attribute: pretty(r.attributeRef?.identifier?.id || r.attributeName),
          value: r.attributeValue,
          analyzed: r.metricValueInAnalyzedPeriod,
          reference: r.metricValueInReferencePeriod,
          delta: r.metricValueDelta,
          significant: r.isSignificantChange,
          share: total ? r.metricValueDelta / Math.abs(total) : 0,
        });
        if (drivers.length >= 6) break;
      }
      return {
        metric,
        period: { reference: periods.reference.label, analyzed: periods.analyzed.label },
        overall,
        drivers,
        restricted: res.restrictedCount || 0,
      };
    })();
    p.catch(() => kdaCache.delete(key));
    kdaCache.set(key, p);
  }
  return kdaCache.get(key)!;
}

// ------------------------------------------------------------------ number formatting

const RATE = /rate|margin|pct|percent|share|ratio/;
const COUNT = /customers|members|users|orders|count|units|transactions|days/;

export function fmtValue(metricId = "", v: number | undefined) {
  if (v === undefined || Number.isNaN(v)) return "—";
  if (RATE.test(metricId)) return `${(Math.abs(v) <= 1.5 ? v * 100 : v).toFixed(1)}%`;
  const a = Math.abs(v);
  const s = a >= 1e9 ? `${(a / 1e9).toFixed(1)}B` : a >= 1e6 ? `${(a / 1e6).toFixed(1)}M` : a >= 1e3 ? `${(a / 1e3).toFixed(a >= 1e5 ? 0 : 1)}K` : COUNT.test(metricId) ? Math.round(a).toLocaleString() : a.toFixed(a < 10 ? 2 : 0);
  return `${v < 0 ? "−" : ""}${s}`;
}

/** A readable message for a failed AI call: GoodData answers 404 when the user lacks the AI permission. */
export function aiErrorMessage(e: any): string {
  if (e?.status === 404 || e?.status === 403)
    return "AI summaries are not enabled for your account. A workspace admin can give you the \"Use AI Assistant\" permission (USE_AI_ASSISTANT).";
  if (e?.status >= 500) return "GoodData's AI service did not answer this time. Try Regenerate in a moment.";
  return e?.message || String(e);
}
