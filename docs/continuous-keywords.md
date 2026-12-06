# Continuous keyword collection

The production Vercel cron calls `/api/cron/news-trial` every ten minutes, at minutes 00, 10, 20, 30, 40 and 50 of every hour. The existing path is retained for compatibility. There is no end date, 24-hour trial limit or 144-collection limit in continuous mode. The unrelated product cron stays unchanged.

The collector runs while the website is closed. It requires the existing production `CRON_SECRET` authorization and the Supabase storage connection (`CAFE_DATABASE_URL`, see the README); visiting the public APIs never starts a collection. No local Mac process or Codex chat must stay open.

The first authenticated cron invocation upgrades the old bounded state, preserving its last rankings and comparisons. A bucket claim and shared lock prevent duplicate writes and overlapping collectors. Recent collection records use a seven-day rolling window; current state and latest rankings remain durable. Provider failures stay visible as partial/failed runs and do not manufacture a new source timestamp. Missing intervals are not reconstructed as historical measurements.

## What one collection does

- **Google Trends "Trending Now"** (past 24 hours) for New York State, California, the United States and the 20-country International sample: 22 page requests, at most four at a time, seven seconds each. See `lib/googleTrends.js` and `lib/googleTrendsSource.js`.
- **What people search, per trend.** Each Trending Now entry carries the actual searches Google grouped into it (for "epic games": "is fortnite down", "fortnite server status"…). Since 2026-12-06 every trend keeps up to 12 of them in `queries`, in Google's order, without the title itself; International merges each country's searches once. They are shown under each trend ("People search") and in the trend's popup, where each opens a Google search. They come from the same free page request: no extra source or cost. On 2026-12-06 the US page held 536 trends and 1,790 such searches. Snapshots saved before that date have no `queries`.
- **Google News RSS**: six category feeds for each of the four areas (24 requests, four at a time, six seconds each). A feed that fails with a rate limit (429), a server error (5xx), a timeout or a dropped connection is retried once after about 1.5–2.25 seconds (or the server's `Retry-After`, up to 5 seconds), only if the retry can finish before the 50-second collection budget. Each attempt is counted in the source metrics. A feed that still fails keeps its previous stories and date, marked unavailable.
- Both run in parallel inside a 50-second budget. The run is `success` when every area and feed is fresh, `partial` when some are, `failed` otherwise.

## Checking it

Read `/api/news-trial?area=us` (and `new-york`, `california`, `international`). Confirm `trial.mode` is `continuous`, `status` is `active`, `endsAt` is null, `intervalMinutes` is 10, and the persisted `collectedAt` advances after a scheduled invocation. `collections` counts attempted, succeeded, partial and failed runs since the start. UI times use America/New_York. A saved cron alone is not proof of a successful collection.

`/api/news-trial?report=1` returns the cumulative counters plus one compact record per collection for the last seven days (about 1,000 records). Add `&hours=24` (any whole number from 1 to 168) to return only the most recent records; the counters still cover everything. Each record lists its outcome, errors, request counts and HTTP status codes per source.

Records are read in pages of 48 keys. Supabase's `mget` copies its growing result for every key, so one call for a week of records took longer than the ten-second statement limit (measured locally on the real SQL: 9.5 s for 870 records in one call, 0.05 s per page of 48). Keep any new multi-key read small or paged.

## Changing the storage scripts

`lib/trendsTrialStore.js` (and `lib/sharedThreadStore.js`, `lib/cafeNews.js`) pass small Lua scripts to `eval`. Supabase never runs Lua: `lib/supabaseStore.js` recognizes each script by a SHA-256 of its text without whitespace and runs a fixed SQL operation (`cafe.redis_script` in `migration/cafe-store-schema.sql`). Changing one character of a script makes that feature fail in production with "Unsupported Café storage script". `node scripts/test-storage-scripts.mjs` catches this before deployment. To change a script, update its fingerprint in `lib/supabaseStore.js` and the matching SQL operation, and apply the SQL to the Supabase project.

## Tests

`node scripts/test-news-trial.mjs`, `node scripts/test-news-feeds.mjs`, `node scripts/test-google-trends.mjs`, `node scripts/test-news-trial-ui.mjs`, `node scripts/test-storage-scripts.mjs`, then `npm run build`. `node scripts/test-cafe-postgres.mjs` runs the real SQL in a temporary local PostgreSQL (needs `initdb` and `pg_ctl` on the PATH and a non-root user).

## Pausing

To pause later, remove only the news-trial cron from `vercel.json` and redeploy. Preserve the independent product job. The public page refreshes its saved data every ten minutes and on focus/online; a continuously open page can lag a saved collection by up to that polling interval.
