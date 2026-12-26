# Agentic dashboards on GoodData (example app)

A React (Vite + TypeScript) page over one GoodData workspace.
Each dashboard is an **iframe**, with an **agentic summary** on top of it and GoodData's **AI Assistant** docked on the right.
On top of that:

- **Tabs as dashboards:** every tab is its own GoodData dashboard, titled `<dashboard> · <tab>` and tagged `group:<dashboard>`, so it can be shared on its own. The app shows a group as one page with a switch at the right of the title. The switch lists only the tabs the user can open, plus *✦ All tabs*, one AI summary across them. GoodData's own header (Edit, Share, Save as new) stays in the embed.
- **View as:** a menu in the nav switches between users added by API token (personas kept in this browser), or opens a user in a new tab. Each tab can show a different user. Demo users from the repository secret `GD_VIEW_TOKENS` are listed for every visitor and offered on the sign-in page. Their tokens end up in the public site, so give those users view access to a few dashboards only. Users with only VIEW permission get no *My home* and no AI panels.
- **Private and shared dashboards:** the nav has *My dashboards* and *Shared with me* sections. *My dashboards* lists what the user saved, such as *Save as new* copies or their home, each labelled Private or Shared. *Shared with me* lists what colleagues shared with the user. Sharing uses GoodData's own Share dialog inside the embedded dashboard.
- **My home (self-service):** each user builds a personal page from a catalog of visualizations: pick, drag to reorder, choose a width, save.
- **Today's briefing:** one AI summary across a group of dashboards, which puts three things to focus on at the top.
- **A summary per tab:** each dashboard tab can be summarized on its own.

## Run

```bash
cp .env.example .env                   # GoodData host, workspace and API token
cp web/.env.example web/.env.local     # date datasets for key driver analysis (optional)
python3 server.py                      # backend on 127.0.0.1:8769 (API token from .env + GoodData proxy)
cd web && npm install && npm run dev   # UI on http://localhost:5179
```
Needs Python 3.9+ and Node 20+.

## Publish on GitHub Pages

`.github/workflows/pages.yml` builds a static version on every push to `main` (repository Settings → Pages →
Source: **GitHub Actions**). The static version has no server and no token in it: visitors **sign in with their
GoodData account**, or paste their own API token, which stays in their browser. Everything then runs with
their own access. Add the Pages origin (`https://<user>.github.io`) to the GoodData organization's allowed
origins, otherwise the browser is refused.

The workflow reads the GoodData settings from **repository variables** (Settings → Secrets and variables →
Actions → Variables), so they are not in the code: `GD_HOST`, `GD_WORKSPACE`, and optionally `GD_DASHBOARD`,
`GD_DATE_DATASETS`, `GD_METRIC_PREFIX`, `APP_TITLE`.

## How it works

| Part | What |
|---|---|
| Dashboard | GoodData's embedded dashboard in an iframe (`/embedded/workspace/…/dashboards/`). It signs in with the API token through GoodData's `listeningForApiToken` → `setApiToken` postMessage handshake (`src/api.ts`). The org allows embedding from any origin. |
| Summary | `POST /api/v1/ai/workspaces/{ws}/summary` with a format hint, split into **Summary**, **Key points** and **Areas to watch** (`src/agentic.ts`). Takes about 20–30 s. |
| Key points → "Why?" | A key point is matched to a workspace metric by its title. Clicking it runs key driver analysis (`computeChangeAnalysis`) for the last complete quarter with data against the quarter before it. It tries the date datasets in `VITE_GD_DATE_DATASETS` in order (default `date`). Date and key attributes are left out of the drivers. |
| Summary per tab | The same call with `tabId` (one tab per call). Chips above the summary switch tabs. |
| Today's briefing | `POST /api/v1/ai/workspaces/{ws}/summary/visualizations` with every visualization of the dashboards tagged `VITE_GD_BRIEFING_TAG` (default: the catalog tag). Each visualization gets its own dashboard's saved date filter (`src/agentic.ts`, `tagBriefing`). It is one call: GoodData reads all the data and writes the "focus today" list, so the app does not merge summaries itself. Takes about 30 s for 55 visualizations. |
| Managing what the AI reads | Group dashboards by tagging them (briefing). Leave a visualization out of every summary by giving it the tag `no-ai-summary`; it is sent as `excludeVisualizations`. |
| Tabs as dashboards | `src/App.tsx` (`groupOf`, `navList`, `.tab-switch`). Dashboards tagged `group:<name>` form one nav entry, with members ordered by ID. Dashboard sharing decides who gets which tab. *All tabs* is the briefing call over the group tag. The tab dashboards are made by `lji/ecommerce_dashboard/split_tabs.py`: it creates them, and `--finalize` backs up the tabbed originals, repoints drills and deletes the originals. When the configured default dashboard is gone, the app uses `<default>_t0`. |
| Private / shared | `src/App.tsx`, `loadDashboards`. Dashboards are grouped by `createdBy`. The publisher's dashboards are the official list (`VITE_GD_PUBLISHER`, default: the creator of the default dashboard). The user's own dashboards are labelled Private or Shared from `/actions/.../analyticalDashboards/{id}/permissions`. Everything else the user can open is *Shared with me*: for a plain viewer that is exactly what was shared, and for an admin the grants are checked. A home is `myhome_<creator>` by ID, because *Save as new* copies keep the `my-home` tag. Lists refresh on every page change. |
| My home | `src/home.ts`, `src/MyHome.tsx`. The catalog is every visualization on the dashboards tagged `VITE_GD_HOME_CATALOG_TAG` (default `Ecommerce Loyalty Suite`) that the user can open. Widgets whose visualization isn't shared with the user (restricted visibility) are left out, because GoodData refuses to save a dashboard that references them. GoodData sharing decides that, so you get a catalog per role by sharing dashboards with that role's group. A new home starts from the template (`VITE_GD_HOME_TEMPLATE`, default the first dashboard), whose filters it copies. Saving creates the user's own dashboard `myhome_<user>` (tag `my-home`) plus its filter context, using **the user's own credentials**. GoodData makes new dashboards private to their creator, so every user has their own page and the template never changes. Users can also open their home in GoodData's editor, or share it from there. Needs the workspace permission ANALYZE or higher. |
| AI Assistant | GoodData's own `GenAIAssistant` (`@gooddata/sdk-ui-gen-ai` 11.66.0) docked on the right, with conversation history and a new-chat button (`src/Chatbot.tsx`). Opened from the top-right button, the "Ask AI" launcher, **Discuss this summary** and, after a key driver analysis, **Ask what to do**. Every open starts a fresh conversation with the open dashboard as context. The SDK talks to `/gd` on the local server, which adds the token and streams the answers, so no CORS change is needed in the GoodData organization. |

The server binds to 127.0.0.1 only. It hands the API token to the browser for the iframe, so keep it local.

## Reusing it in your own frontend

| Piece | Where | Framework |
|---|---|---|
| Agentic summary + key driver analysis | `web/src/agentic.ts` (API calls, parsing, metric matching), `web/src/AgenticSummary.tsx` (UI) | `agentic.ts` is plain TypeScript with no React in it, so it ports to Angular or any other framework as a service; only the UI component is React. |
| Dashboard iframe + token handshake | `web/src/api.ts` (`dashboardUrl`, `installEmbedHandshake`) | Plain TypeScript, framework-free. |
| Self-service home | `web/src/home.ts` (catalog, save as the user's own dashboard), `web/src/MyHome.tsx` (editor) | `home.ts` is plain TypeScript; only the editor is React. |
| Briefing across dashboards | `tagBriefing` in `web/src/agentic.ts`, `web/src/Briefing.tsx` | Same split. |
| AI Assistant | `web/src/Chatbot.tsx` | GoodData's React components (`@gooddata/sdk-ui-gen-ai`). In an Angular app, mount it in a small wrapper with `createRoot(element).render(...)`. |
| Backend proxy | `server.py` | Any backend: forward `/gd/*` to GoodData and add `Authorization: Bearer <token>`. |

GoodData APIs used: `POST /api/v1/ai/workspaces/{ws}/summary` (summary),
`POST /api/v1/actions/workspaces/{ws}/execution/computeChangeAnalysis` (key drivers),
`/api/v1/ai/workspaces/{ws}/chat/conversations` (assistant, through the SDK), and the embedded dashboard at
`/embedded/workspace/{ws}/dashboards/`.

### Before production

This is a demo: one API token for everyone, and the server passes it to the browser for the iframe.
In production your backend issues a per-user token (GoodData JWT authentication or a user API token), so
each user sees only what GoodData allows them to see, and the summary, key drivers and assistant run with
that user's permissions. If the app is served from a public address, add that origin to the GoodData
organization's allowed origins.
