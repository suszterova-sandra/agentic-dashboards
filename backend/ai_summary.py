"""AI summaries from a backend: per dashboard tab, and one briefing across every dashboard with a tag.

    python3 backend/ai_summary.py --dashboard eco_executive_pulse            # one summary per tab
    python3 backend/ai_summary.py --tag "Ecommerce Loyalty Suite"            # briefing across the tagged dashboards
    python3 backend/ai_summary.py --tag "Ecommerce Loyalty Suite" --out briefing.json

Reads GOODDATA_HOST / GOODDATA_WORKSPACE / GOODDATA_API_TOKEN from the environment or ../.env (like server.py).
GoodData does not store, schedule or email AI summaries: run this from cron / your job scheduler and send or cache
the JSON yourself. Run it with the token of the user (or a service user with the same data permissions) that
the summary is for: the summary only sees what that token can see.

GoodData APIs (both experimental, so pin and test on upgrade):
  POST /api/v1/ai/workspaces/{ws}/summary                 {dashboardId, tabId?, formatHint?, excludeVisualizations?, filterContext?, agentId?}
  POST /api/v1/ai/workspaces/{ws}/summary/visualizations  {visualizations: [id | {visualizationId, filters}], filterContext, formatHint?}
Managing what the AI reads: tag dashboards to group them; tag a visualization "no-ai-summary" to leave it out.
"""
import argparse, json, os, sys, urllib.error, urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
NO_AI_TAG = "no-ai-summary"
FORMAT_HINT = ("Structure the answer with exactly these markdown sections: ## Summary (2-3 sentences), "
               "## Key Insights (3-5 bullets, metric name in bold first), ## Areas to Watch (2-3 actionable bullets).")
BRIEFING_HINT = ("You are briefing a loyalty program manager at the start of the day. Sections: ## Focus today "
                 "(exactly 3 bullets, most important first, bold title, key figures, what to do), ## Summary "
                 "(2-3 sentences), ## Key Insights (4-6 bullets, metric name in bold first).")
GRANULARITY = {"GDC.time.year": "YEAR", "GDC.time.quarter": "QUARTER", "GDC.time.month": "MONTH",
               "GDC.time.week_us": "WEEK", "GDC.time.date": "DAY"}


def settings():
    env = {}
    for f in (HERE / ".env", HERE.parent / ".env"):
        if f.is_file():
            for line in f.read_text().splitlines():
                if "=" in line and not line.lstrip().startswith("#"):
                    k, v = line.split("=", 1)
                    env.setdefault(k.strip(), v.strip().strip('"').strip("'"))
    get = lambda k: os.environ.get(k) or env.get(k)
    return "https://" + get("GOODDATA_HOST").replace("https://", "").rstrip("/"), get("GOODDATA_WORKSPACE"), get("GOODDATA_API_TOKEN")


HOST, WS, TOKEN = settings()


def gd(method, path, body=None):
    req = urllib.request.Request(HOST + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Authorization": "Bearer " + TOKEN, "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=300) as r:
        return json.loads(r.read() or b"null")


def excluded():
    viz = gd("GET", f"/api/v1/entities/workspaces/{WS}/visualizationObjects?size=1000")["data"]
    return [v["id"] for v in viz if NO_AI_TAG in (v["attributes"].get("tags") or [])]


def tab_summaries(dashboard_id):
    d = gd("GET", f"/api/v1/entities/workspaces/{WS}/analyticalDashboards/{dashboard_id}")["data"]["attributes"]
    tabs = d["content"].get("tabs") or [{"localIdentifier": None, "title": d["title"]}]
    skip = excluded()
    out = []
    for t in tabs:
        body = {"dashboardId": dashboard_id, "formatHint": FORMAT_HINT}
        if t["localIdentifier"]:
            body["tabId"] = t["localIdentifier"]
        if skip:
            body["excludeVisualizations"] = skip
        r = gd("POST", f"/api/v1/ai/workspaces/{WS}/summary", body)
        out.append({"tab": t["title"], "summary": r.get("summary"), "generatedAt": r.get("generatedAt"),
                    "visualizations": len(r.get("visualizationsIncluded") or [])})
    return {"dashboard": d["title"], "tabs": out}


def date_filter(fc, date_dataset):
    f = next((x["dateFilter"] for x in (fc or {}).get("filters", []) if "dateFilter" in x and not x["dateFilter"].get("dataSet")), None)
    if not f or not date_dataset or f.get("from") is None:
        return []
    if f.get("type") == "absolute":
        return [{"absoluteDateFilter": {"dataset": date_dataset, "from": f["from"], "to": f["to"]}}]
    g = GRANULARITY.get(f.get("granularity"))
    return [{"relativeDateFilter": {"dataset": date_dataset, "granularity": g, "from": int(f["from"]), "to": int(f["to"])}}] if g else []


def tag_briefing(tag):
    dashboards = [d for d in gd("GET", f"/api/v1/entities/workspaces/{WS}/analyticalDashboards?size=200")["data"]
                  if tag in (d["attributes"].get("tags") or [])]
    skip, seen, items = set(excluded()), set(), []
    for d in dashboards:
        c = d["attributes"]["content"]
        for t in c.get("tabs") or [{"layout": c["layout"], "filterContextRef": c.get("filterContextRef")}]:
            fc_id = (t.get("filterContextRef") or c.get("filterContextRef") or {}).get("identifier", {}).get("id")
            fc = gd("GET", f"/api/v1/entities/workspaces/{WS}/filterContexts/{fc_id}")["data"]["attributes"]["content"] if fc_id else None
            for s in t["layout"]["sections"]:
                for it in s["items"]:
                    w = it["widget"]
                    v = w if w["type"] == "insight" else (w.get("visualizations") or [None])[0] if w["type"] == "visualizationSwitcher" else None
                    vid = (v or {}).get("insight", {}).get("identifier", {}).get("id")
                    if not vid or vid in seen or vid in skip:
                        continue
                    seen.add(vid)
                    filters = date_filter(fc, v.get("dateDataSet"))
                    items.append({"visualizationId": vid, "filters": filters} if filters else vid)
    r = gd("POST", f"/api/v1/ai/workspaces/{WS}/summary/visualizations",
           {"visualizations": items, "filterContext": [], "formatHint": BRIEFING_HINT})
    return {"tag": tag, "dashboards": [d["attributes"]["title"] for d in dashboards], "summary": r.get("summary"),
            "generatedAt": r.get("generatedAt"), "visualizations": len(r.get("visualizationsIncluded") or items),
            "excluded": r.get("visualizationsExcluded") or []}


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--dashboard")
    ap.add_argument("--tag")
    ap.add_argument("--out")
    a = ap.parse_args()
    if not (a.dashboard or a.tag):
        sys.exit("give --dashboard <id> or --tag <tag>")
    try:
        result = tab_summaries(a.dashboard) if a.dashboard else tag_briefing(a.tag)
    except urllib.error.HTTPError as e:
        sys.exit(f"HTTP {e.code}: {e.read()[:400]}")
    text = json.dumps(result, indent=1, ensure_ascii=False)
    Path(a.out).write_text(text) if a.out else print(text)
