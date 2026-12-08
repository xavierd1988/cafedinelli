# Search demand (DataForSEO)

The Trends desk has **Google Trends**, **DataForSEO** and **Top keywords**
tabs, with shared area and category controls (see `trends-desk.md`). Google
Trending now is collected every ten minutes by the Vercel cron (see
`continuous-keywords.md`). DataForSEO is this system: the phrases people
searched for in each topic over the past seven days, from Google Trends
Explore "Related queries", collected automatically twice a day. Its standalone
workspace shows Rising searches in DataForSEO and Top searches in the separate
Top keywords tab. Both show a compact keyword/metric table, topic context and
Explore links. Show more reveals 20 additional rows. There is no text search,
CSV export or secondary keyword filter.

Rising is percentage growth; Top searches is a relative 0–100 interest index
within one topic, zone and period. These data do not include monthly search
volumes, keyword difficulty or CPC. A phrase absent from the preceding
comparable collection can be identified as New; that is a collection change,
not proof of a new market. International shows one DataForSEO country at a
time and is not compared with the Google Trends multi-country sample.

Why 7 days: for a topic without a search term, Google lists no related queries
over 24 hours. The 2026-12-06 test collection (past 24 hours) came back with
308 successful tasks and no phrase at all (`items_count: 0`, checked through
the free task GET). The 2026-12-05 file (past 7 days) had 927 phrases.

## What the website reads

`/api/search-demand?area=<area>`: the latest scheduled collection
(`cafe:search-demand:v1:latest` in Supabase), keeping only that area's datasets.
Before the first scheduled collection it returns `{ snapshot: null }` and the
page shows the static `public/data/search-demand-snapshot.json` (the
2026-12-05 test, past 7 days, 10 phrases per rubric). The workspace
(`components/SearchDemandWorkspace.jsx`, `docs/trends-desk.md`) shows the date
and period of what it displays. Its display controls use saved data and do
not trigger a paid request. `components/TrendsDemandPanel.jsx` retains the
shared loading hook and the older panel implementation.

## Scheduled collection (since 2026-12-06)

`/api/cron/search-demand` runs every ten minutes (Vercel Cron, `CRON_SECRET`)
and calls `runSearchDemand` (`lib/searchDemandSchedule.js`). Most calls do
nothing. A collection:

1. **Posts** 308 tasks to the DataForSEO Standard queue in 4 calls of at most
   100 (22 zones × 14 topics, past 7 days). This is the only paid step.
2. **Collects** them on the next calls: the free "tasks ready" list, then one
   free Task GET per finished task, within a 40-second budget per call.
   After 50 minutes, unfinished tasks are also asked for directly.
3. **Publishes** when every task is in, or after 3 hours (unfinished tasks
   count as failed topics). The snapshot replaces the published one only if
   it is valid and at least half of the tasks succeeded; otherwise the
   previous one stays.

`SEARCH_DEMAND_MODE` (top of `lib/searchDemandSchedule.js`) decides when a
collection starts:

| Mode | Collections |
| --- | --- |
| `test` (2026-12-06) | exactly one per `SEARCH_DEMAND_TEST_ID`, as soon as the DataForSEO keys exist, then none until the owner reviews it and the mode is changed (a new test id allows one more) |
| `scheduled` (active since 2026-12-07, about $50 a month) | 7 AM and 7 PM New York time all year (`SEARCH_DEMAND_SLOT_HOURS`): before the stock market opens and after the day's news and the close; posted by the first cron call after the hour (:05), ready about 45 minutes later; at most 2 per New York day |
| `off` | none |

Safeguards: a lock stops overlapping calls; a per-slot claim (`SET NX`)
guarantees one paid batch per slot; a slot missed by more than 3 hours (site
down, keys missing) is skipped (`missed-slot`) rather than collected late; the
daily cap counts only collections that created at least one task that New York
day; credentials are read from the environment only and never stored.

"New since": when a collection is published, every Rising or Top phrase
that the previous collection did not have for the same zone and rubric gets
`isNew: true`, and the snapshot records `comparedWith` (the previous
collection's date) and `comparedWithPeriod`. Only like is compared with like:
the same period, and a topic that had phrases both times. A snapshot whose
marks were not compared that way is served without them (the 2026-12-06 7-day
test had been compared with the empty 24-hour one).
The simplified workspace does not display these New marks; they remain in
the snapshot with its comparison date (`markNewSearchDemandPhrases`, `lib/searchDemand.js`).

An attempt that created no task at all (wrong keys → HTTP 401, refused
payment → 40200/40210) costs nothing. It is recorded with its errors and the
cron answers `waiting-fix` until the next deployment, which makes exactly one
new attempt (in `test` mode too, since keys only change with a redeploy). A
test collection that created tasks is never repeated (`waiting-review`).

`/api/search-demand?status=1` shows the mode, the current collection
(posted, succeeded, failed, pending, cost, errors) and the last 60
collections, without their data.

Keys on Vercel (Production): `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD` (API
login and password from app.dataforseo.com → API Access). The API login is a
generated code, not the sign-up email, and the API password is not the account
password: it is hidden after 24 hours and resent by the "Send by e-mail"
button. Wrong keys show as `HTTP 401 [40100 …]` in the status. Without them the
cron does nothing (`not-configured`). Vercel applies a new or changed key only
to the next deployment: redeploy after adding them.

## Coverage and rules

- 22 zones: the 20 countries of the International sample (same list as
  `INTERNATIONAL_COUNTRIES` in `lib/googleTrends.js`), plus New York State and
  California.
- 5 rubrics, 14 Google Trends Explore topics (Explore category codes, not the
  Trending Now IDs of the live view):

  | Rubric | Google topics (code) |
  | --- | --- |
  | News | News (16) |
  | Finance | Finance (7) |
  | Tech | Computers & Electronics (5), Internet & Telecom (13) |
  | Lifestyle | Beauty & Fitness (44), Food & Drink (71), Health (45), Hobbies & Leisure (65), Home & Garden (11), Shopping (18), Sports (20), Travel (67) |
  | Entertainment | Arts & Entertainment (3), Games (8) — added 2026-12-06 |

- Every Top and Rising phrase Google lists for each topic is kept (no limit of
  10 any more). A phrase already listed under an earlier topic of the same
  rubric is not repeated. Phrases made only of function words ("and", "to",
  "com", "di", "na"…, `FUNCTION_WORDS` in `lib/searchDemand.js`) are skipped,
  also when displaying older files.
- Top values are Google's 0–100 interest index, relative to the leading phrase
  of the same topic, zone and period: not search counts, not comparable across
  topics or countries. Rising values are growth versus the previous period.
- Some topics of small countries may return few or no phrases. A collection
  with no phrase at all is reread once through the free task GET and the
  result is shown under `diagnostic` in the status.

## Cost

DataForSEO Google Trends Explore (published prices, December 2026): Standard
queue $0.0027 per task, Live $0.011. One scheduled collection = 308 tasks ≈
**$0.83**; twice a day ≈ $1.66 a day, about **$50 a month**. The status page
records the cost DataForSEO reports for each collection.

## Collecting by hand

`scripts/collect-search-demand.mjs` runs the same 308 requests in Live mode
(about $3.39) and writes a file. Without `--run` it only prints the plan;
`--check [file]` validates a file. `--run` needs the two keys in the
git-ignored `.env.local`:
`node --env-file=.env.local scripts/collect-search-demand.mjs --run`.

## File format (`schemaVersion: 1`)

```text
{ schemaVersion: 1, id, collectedAt (ISO), source, period: { timeRange, label },
  coverage: { countries: [{ code, name, locationCode }], categories: [{ id, name }],
              states: ["new-york", "california"], maxExpressionsPerRubricZone: 500 (10 in the 2026-12-05 file), selection },
  datasets: [{ country, area: "us" | "international" | "new-york" | "california",
               category: "news" | "finance" | "tech" | "lifestyle" | "entertainment",
               status: "complete" | "partial" | "failed" | "pending",
               groups: [{ code, name, status: "complete" | "failed",
                          top: [{ query, value }], rising: [{ query, value } | { query, label }],
                          collectedAt (DataForSEO time), googleTrendsUrl }] }] }
```

The loading hook rejects any other `schemaVersion`. `validateSearchDemandSnapshot` in
`lib/searchDemand.js` checks the structure; the collector and
`node scripts/test-search-demand.mjs` use it.

## Files

| File | Role |
| --- | --- |
| `lib/searchDemand.js` | Zones, rubrics, selection and display rules, validation (browser-safe) |
| `lib/searchDemandCollector.js` | DataForSEO requests (Standard queue and Live), snapshot assembly (server only) |
| `lib/searchDemandSchedule.js` | Scheduled collection: mode, slots, cap, collect, publish, status |
| `app/api/cron/search-demand/route.js` | Cron entry, every ten minutes |
| `app/api/search-demand/route.js` | Latest collection for the website (`?area=`), status (`?status=1`) |
| `scripts/collect-search-demand.mjs` | Command: plan, check, run by hand |
| `scripts/test-search-demand.mjs`, `scripts/test-search-demand-schedule.mjs` | Offline tests (fake DataForSEO), including the published file |
| `components/SearchDemandWorkspace.jsx` | Compact DataForSEO and Top keywords tables, topic context and Show more |
| `components/TrendsDemandPanel.jsx` | Shared data-loading hook and retained older panel implementation |
| `lib/trendSignals.js` | Rubric → topics mapping, question heuristic and retained signal helpers |
| `public/data/search-demand-snapshot.json` | 2026-12-05 test file, shown until the first scheduled collection |
