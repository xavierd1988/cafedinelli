# Search demand (DataForSEO)

The Trends desk shows two sources side by side. **Trending now** is collected
every ten minutes by the Vercel cron (see `continuous-keywords.md`). **Demand**
is this system: a dated sample of the phrases people searched for, collected
on demand from Google Trends Explore "Related queries" through DataForSEO.

## What the website reads

`public/data/search-demand-snapshot.json`, a static file served with the site.
Since 2026-12-06 it is shown in the "Demand · DataForSEO" column beside each
rubric of the Trends desk (`components/TrendsDemandPanel.jsx`,
`docs/trends-desk.md`), loaded once per page. Nothing is fetched from
DataForSEO by the website, the API or the cron. A new file is published when
it is committed and pushed to `main`.

The first collection is dated 2026-12-05 18:45 UTC. The script that produced it
was not committed; `scripts/collect-search-demand.mjs` (added 2026-12-06)
rebuilds the same collection from the repository and is the one to use. It is
tested offline against fixtures shaped like DataForSEO's documented responses;
check its first live run before publishing (see Collecting).

## Coverage

- 22 zones: the 20 countries of the International sample (same list as
  `INTERNATIONAL_COUNTRIES` in `lib/googleTrends.js`), plus New York State and
  California. The United States dataset is shown both for "United States" and as
  the US entry of International.
- 4 rubrics, each made of Google Trends Explore categories (topics). These are
  Explore category codes, not the Trending Now IDs used by the live view:

  | Rubric | Google topics (code) |
  | --- | --- |
  | News | News (16) |
  | Finance | Finance (7) |
  | Tech | Computers & Electronics (5), Internet & Telecom (13) |
  | Lifestyle | Beauty & Fitness (44), Food & Drink (71), Health (45), Hobbies & Leisure (65), Home & Garden (11), Shopping (18), Sports (20), Travel (67) |

- One DataForSEO request per zone and topic: 22 × 12 = **264 requests** per
  collection, past 7 days, web search.

All of this is defined once in `lib/searchDemand.js`.

## Selection and display rules

- Up to **10 distinct phrases per rubric and zone**, taking turns across the
  rubric's topics in the order above (one new phrase per topic per round). In
  Lifestyle that gives one or two phrases per topic; in News and Finance, ten
  from the single topic. A phrase already taken from an earlier topic is skipped.
- Phrases made only of common function words ("and", "to", "com", "di", "na",
  "de la"…) are skipped. Google sometimes returns them as a category's top
  query. The full list is `FUNCTION_WORDS` in `lib/searchDemand.js`.
- Top values are Google's 0–100 interest index, relative to the leading phrase
  of the same topic, zone and period. They are not search counts and are not
  comparable across topics or countries.
- Rising values are percentage growth versus the preceding period. A rising
  entry is shown only under the topic its phrase was selected from.
- Function-word filtering and rising attribution are applied again when the
  panel displays a file, so the 2026-12-05 file shows 863 phrases (17 hidden)
  without being rewritten.

## Collecting

Spending is explicit. Without `--run` nothing is sent to DataForSEO.

```sh
node scripts/collect-search-demand.mjs           # plan: 264 requests, about $2.90; sends nothing
node scripts/collect-search-demand.mjs --check   # validates the published file
node --env-file=.env.local scripts/collect-search-demand.mjs --run
```

`--run` needs `DATAFORSEO_LOGIN` and `DATAFORSEO_PASSWORD` (the API login and
password from app.dataforseo.com → API Access) in the git-ignored
`.env.local`. They are only needed on the machine that runs the script, not on
Vercel. Options: `--out <file>`, `--concurrency 1..8` (default 4),
`--allow-partial`.

The script sends at most 4 requests at a time (DataForSEO warns above 250 Live
Google Trends tasks per minute), retries a failed request once when a retry can
help (timeouts, HTTP 429/5xx, DataForSEO 5xxxx and rate-limit errors), and then:

- refuses to write if the snapshot fails validation;
- leaves the published file unchanged if more than 10% of requests failed,
  unless `--allow-partial` is given;
- otherwise replaces `public/data/search-demand-snapshot.json` atomically and
  prints the actual cost returned by DataForSEO.

Topics that failed are saved with `status: "failed"` and their dataset as
`partial`; the panel shows "Partial collection" or "Collection unavailable"
instead of inventing data.

After a first live run, compare a few rows with the matching "View on Google
Trends" links before committing.

## Cost

DataForSEO Google Trends Explore, Live mode: $0.011 per request (published
price, December 2026), so about **$2.90 per collection**. The Standard queue
mode is cheaper ($0.0027 per request, results within 45 minutes) but is not
implemented. There is no schedule: each collection is a deliberate run.

## File format (`schemaVersion: 1`)

```text
{ schemaVersion: 1, id, collectedAt (ISO), source, period: { timeRange, label },
  coverage: { countries: [{ code, name, locationCode }], categories: [{ id, name }],
              states: ["new-york", "california"], maxExpressionsPerRubricZone: 10, selection },
  datasets: [{ country, area: "us" | "international" | "new-york" | "california",
               category: "news" | "finance" | "tech" | "lifestyle",
               status: "complete" | "partial" | "failed" | "pending",
               groups: [{ code, name, status: "complete" | "failed",
                          top: [{ query, value }], rising: [{ query, value } | { query, label }],
                          collectedAt (DataForSEO time), googleTrendsUrl }] }] }
```

The panel rejects any other `schemaVersion`. `validateSearchDemandSnapshot` in
`lib/searchDemand.js` checks the structure; the collector and
`node scripts/test-search-demand.mjs` use it.

## Files

| File | Role |
| --- | --- |
| `lib/searchDemand.js` | Zones, rubrics, selection and display rules, validation (browser-safe) |
| `lib/searchDemandCollector.js` | DataForSEO requests, retries, snapshot assembly (Node only) |
| `scripts/collect-search-demand.mjs` | Command: plan, check, run |
| `scripts/test-search-demand.mjs` | Offline tests, including the published file |
| `components/TrendsDemandPanel.jsx` | "Demand · DataForSEO" column of each rubric |
| `lib/trendSignals.js` | Rubric → topics mapping, matching with spikes, signals |
| `public/data/search-demand-snapshot.json` | Published snapshot |
