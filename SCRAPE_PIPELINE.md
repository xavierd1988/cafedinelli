# Dinelli's Café — Daily Scrape Pipeline

This doc describes how the storefront, Google trends popup, YouTube popup, and X tweets popup get their content every morning. Read this whenever something looks stale on the site, or before changing anything in `/api/cron/*` or in `~/pixoo-dashboard/scrape_*.py` on **eye**.

## One-day news and trends experiment

`/api/cron/news-trial` is scheduled every ten minutes on the existing Vercel Pro
project. It requires the existing `CRON_SECRET` bearer header and starts one
24-hour trial only inside the explicit arming window in `lib/newsTrialConfig.js`.
Public reads never start the trial. Redis preserves the start/end deadline across
deployments; every run checks the deadline before starting source requests.
There are at most 144 UTC ten-minute buckets, no catch-up burst, a 50-second
collection budget, and atomic locks/slot claims. Incomplete runs are reported.

Each run now collects 22 distinct Google Trends regions (US-NY, US-CA and the
existing 20-country international sample, sharing the national US source) and
24 Google News category feeds (six categories for each supported area). California
was added after the original trial began; its first saved collection is a new
baseline and does not reset the trial's deadline or earlier counters. Both
collectors limit upstream concurrency to four. Category news shows at most 50
real items; an All view deduplicates and combines them. English-language Google
News uses the US edition; New York, California and international news are explicit topic
queries, not a claim to Google search geography or a 20-country news census.

`GET /api/news-trial?area=us|new-york|international` exposes the trial status,
actual collection timestamps, saved Trends result, same-area/category rank
changes and the selected area's news feeds. `?report=1` exposes compact run
records and resource counters, without reading every full historical snapshot.
Records expire three days after the trial ends. Category news is shared per
area; visitors do not trigger a new scheduled collection. The completed trial's
final Trends snapshot remains dated and visible while its records are retained.

New York City metro and Los Angeles metro are present in the selector as clearly
unsupported Trending Now views with Google Trends Explore metro links and
explicit buttons for New York State or California. Metros are broader than city
boundaries. Google returned national US rows for `US-NY-501` and `US-CA-803`; the
strict geography parser rejects them. There is no invented metro ranking,
automatic state/national fallback, or scheduled metro collection.

Rank badges compare the previous successful top 50 in the same area/category.
They distinguish baseline, new, stable, up, down and departures. Changing the
set of available international countries invalidates that comparison. Volume
changes are separate, approximate rolling-24-hour buckets, not exact searches
within the ten-minute interval. Google News headlines are not ranked by search
popularity. Failed fetches retain the original date and are visibly marked.

The related-news popup also uses a ten-minute shared per-keyword/area cache and
refreshes only while visible. The old daily article cache is accepted only when
less than ten minutes old. The daily editorial newsletter is not regenerated.

For the final cost report, combine recorded source requests/bytes/durations with
Vercel's measured invocations, CPU and provisioned-memory duration filtered to
`/api/cron/news-trial`. Keep the calculated marginal cost distinct from the
project's billed amount after credits. No paid data vendor is called. After the
one-day report, remove only the `news-trial` entry from `vercel.json` and deploy;
keep the product cron and the independent expiration safeguards intact.

Validation: `node scripts/test-news-trial.mjs`, `node scripts/test-news-feeds.mjs`,
`node scripts/test-news-trial-ui.mjs`, existing API/Trends/refresh tests, and
`npm run build`. Local live RSS validation collected all eighteen original feeds;
native California Trending Now data was checked before extending the trial.

## Google Trends category tabs

The website replaces only the newsletter's Google card with a live past-24-hours
ranking from `/api/google-trends?area=us|new-york|california|international`. The US default
covers the entire country; New York means the whole state (`US-NY`), including NYC.
California is the whole state (`US-CA`), including Los Angeles. New York City and
Los Angeles metro have Explore links but no Trending Now discovery ranking in
the current source. The area preference is remembered in the browser. All is
the general view; category tabs are ordered News, Finance, Tech, Entertainment,
Lifestyle and Sports, with at most
50 genuine trends per tab. Short categories show their actual count. Groups use
Google's category IDs, with the broader News, Entertainment and Lifestyle tabs
combining related native categories (see `lib/googleTrends.js`).
The client applies this category order to older saved snapshots immediately,
without changing their contents, timestamps or rank comparisons.

This section refreshes independently from the daily edition, with its own visible
collection time and a ten-minute cache. Desktop and mobile share one browser
request and keep independent snapshots per area. The original US Google card is
only a fallback for the US selection; a regional failure never displays US data
under a different label. Later refresh failures keep the selected area's last
snapshot and timestamp. Clicking a trend
uses the existing Google News popup and its live RSS fallback. The daily HTML,
email generation and Eye's existing popup prefetch remain independent.

### International ranking rules

International is our disclosed sample, not an official worldwide Google ranking.
The 20 countries are US, Canada, Mexico, Brazil, Argentina, UK, France, Germany,
Spain, Italy, India, Japan, South Korea, Indonesia, Australia, South Africa,
Nigeria, Egypt, Saudi Arabia and Türkiye. Countries and their source links are
shown in the expandable rules panel, along with actual coverage and failures.

US and New York are ranked by approximate volume. International is ranked first
by the number of countries where an identical query is trending, then by the
sum of its approximate country volume buckets; country populations are not
weighted. Query matching normalizes Unicode, case and spaces only. Translations
and other wordings remain separate. Each country contributes once; New York is
not included separately from the US. Categories are the union of Google's
classifications. Growth percentages are never added together.

Publishing requires at least 12 of 20 countries across at least three of the
five geographic regions in `lib/googleTrends.js`. A usable partial collection
lists missing countries and has a one-minute server cache so future requests
can retry. Below the threshold, the endpoint returns HTTP 503 with coverage,
not a mislabeled ranking. Fetches are bounded to four concurrent countries,
with a seven-second timeout each. Per-country and per-area caches have a
maximum ten-minute lifetime; displayed collection time is the oldest included
source time. Limits of 50 are applied after aggregation and category filtering.

Validation: `node scripts/test-google-trends.mjs`, the existing newsletter parser
and visible-refresh tests, and `npm run build`.

---

## Big picture

The site has **three independent data sources** that all need to be aligned each morning:

1. **The newsletter HTML** — the source of truth. Published in Redis under `newsletter:latest`.
2. **The daily products store** — Redis `cafe:products:daily`. 30 products with `{name, search, image, price, asin, emoji}`. The vitrine matches its display rows against the **names** in this store.
3. **The trend caches** — Redis `cafe:google:news:daily`, `cafe:youtube:daily`, `cafe:x:tweets:daily`. Pre-fetched popup content (latency ≈ 0 at click time).

When everything is aligned, all four popups (Amazon highlight, Google News, YouTube, X) open instantly and the storefront shows the right images.

---

## Timing (America/New_York, including daylight-saving changes)

The newsletter task starts at **09:30 New York time** and typically publishes
via webhook around **09:49**, dated with the current New York calendar day.
The product pipeline is scheduled after that expected publication time.

```
~09:49 local Newsletter arrives via webhook → POST /api/newsletter
            Stored in Redis under newsletter:latest.

10:00 local /api/cron/generate-products fires on Vercel
            (14:00 and 15:00 UTC candidates; only the 10:00 local run works)
            ─ reads newsletter from Redis
            ─ skips if the newsletter is missing or its date is not today
            ─ EXTRACTS the 30 Amazon names directly from the newsletter HTML
              (sections AMAZON BEST SELLERS + AMAZON MOVERS & SHAKERS)
            ─ if the current newsletter has no AMAZON section, falls back
              to Groq hallucination — names may not match the visible newsletter
            ─ tries to scrape Amazon from Vercel IP → usually blocked,
              so withImage=0 most of the time
            ─ saves to Redis (skipped if <5 images AND no ?force=1)

10:15 local scrape_morning.py on eye (LaunchAgent)
            ─ retries newsletter fetch up to 3× with 60s between (Vercel
              may still be deploying)
            ─ scrapes Amazon from residential IP — much higher success
            ─ POSTS to /api/cron/update-products → REPLACES the store

10:17 local scrape_google.py on eye → fills cafe:google:news:daily
10:18 local scrape_youtube.py on eye → fills cafe:youtube:daily
10:20 local scrape_x.py on eye → fills cafe:x:tweets:daily (needs
            x_storage_state.json with logged-in cookies)

10:45, 11:00, 11:15, 11:30, 11:45 local
            scrape_retry on eye — re-scrapes products that have no image
            (Amazon sometimes 503s on first try)

12:00 local Claude scheduled task — reports on the morning's state
```

---

## Why this exact order matters

- **`generate-products` (Vercel) before `scrape_morning` (eye)** : Vercel writes the initial product list. Eye then **overwrites** with images. If eye ran first, there'd be nothing to enrich.
- **Vercel uses UTC, the café uses New York time** : the cron runs at 14:00 and 15:00 UTC and the handler accepts only the 10 AM local invocation. This keeps it after the 9:30 newsletter task in both EST and EDT. Automatic generation requires today's newsletter; it never relabels yesterday's input as today's products. Manual `?force=1` retains the explicit regeneration override.
- **`scrape_morning` is the source of truth for names** : Vercel can fall back to Groq suggestions when the current newsletter has no usable AMAZON section. Eye's script extracts names from the newsletter HTML, then POSTs them back with images.
- **15-min margin between Vercel cron (10:00) and eye scrape (10:15)** : the Vercel cron writes to Redis and the new deployment, plus Edge/CDN warmup, can take a few minutes. The 3× retry inside the Python scripts (60s between) covers transient delays.

---

## What broke on May 14, 2026 (post-mortem)

**Symptom:** storefront half-empty most of the morning, then images appeared but didn't match the newsletter products (e.g. newsletter said "Apple AirPods Pro 3" but the case showed "Smart TV").

**Cause chain:**
1. The newsletter for May 14 was never ingested into `newsletter:latest`. Redis still held the May 13 edition.
2. The Vercel cron at 09:00 EDT used the May 13 newsletter as input to Groq.
3. Groq **hallucinated** 30 products ("Smart TV", "NBA Basketball", "News Journal"…) instead of using the 30 real Amazon items listed in the newsletter's `AMAZON BEST SELLERS` / `MOVERS & SHAKERS` sections.
4. Eye's `scrape_morning` at 09:05 EDT failed because `/api/newsletter` was momentarily returning HTML (Vercel was finishing a deploy I had just pushed).
5. A later retry succeeded but only **enriched the Groq-hallucinated names** with images — those names still didn't match the newsletter HTML rendered in the browser. Cases stayed empty.

**Fixes applied:**
- `/api/cron/generate-products` now **extracts names directly from the newsletter** HTML (first), and only falls back to Groq if there's no AMAZON section. Same logic as `scrape_morning.py`.
- `scrape_morning.py`, `scrape_google.py`, `scrape_youtube.py` now **retry the newsletter fetch 3×** with 60s between attempts, instead of failing on the first error.
- **Vercel cron moved from 13:00 UTC (09:00 EDT) to 14:00 UTC (10:00 EDT)** so it fires *after* the daily newsletter webhook arrival (typically ~09:49 EDT).
- **Eye LaunchAgents shifted by +1h** — main scrapes now at 10:15–10:20, retries at 10:45–11:45. This guarantees today's newsletter is in Redis before any scrape reads it.

---

## Manual recovery — when the morning didn't run

If you wake up and the storefront is empty / mismatched, do this:

```bash
# 1. Force regenerate the product list from the latest newsletter
ssh eye 'source ~/pixoo-dashboard/.env && curl -s -X GET \
  "https://cafedinelli.vercel.app/api/cron/generate-products?force=1" \
  -H "Authorization: Bearer $CRON_SECRET" -m 120'

# 2. Wait ~60s, then run the eye scrapes manually (in parallel)
ssh eye 'cd ~/pixoo-dashboard && \
  .venv/bin/python3 scrape_morning.py > /tmp/sm.log 2>&1 &
  .venv/bin/python3 scrape_google.py > /tmp/sg.log 2>&1 &
  .venv/bin/python3 scrape_youtube.py > /tmp/sy.log 2>&1 &
  wait
  tail -5 /tmp/sm.log /tmp/sg.log /tmp/sy.log'

# 3. Hard-refresh the site (Cmd+Shift+R)
```

scrape_morning takes ~10 min, the others ~2-3 min.

---

## Files & cron table

### On Vercel (web app)
| File | Role |
|---|---|
| `vercel.json` | Defines UTC candidates at `0 14,15 * * *`; handler gates to 10 AM New York |
| `/api/cron/generate-products` | Daily product list generator (newsletter-extract first, Groq fallback) |
| `/api/cron/update-products` | Eye POSTs the enriched product list here (Bearer auth) |
| `/api/cron/update-google-news` | Eye POSTs the 25 Google trend articles |
| `/api/cron/update-youtube` | Eye POSTs the 15 YouTube videos |
| `/api/cron/update-x-tweets` | Eye POSTs the 15 X trend tweets |
| `/api/products` | Read endpoint for the storefront |
| `/api/google-news` | Read endpoint for the Google popup (cache → live RSS fallback) |
| `/api/youtube-search` | Read endpoint for the YouTube popup (cache → live scrape fallback) |
| `/api/x-tweets` | Read endpoint for the X popup (cache → "Open on X" button fallback) |
| `/api/newsletter` | Read+write for the newsletter HTML (POST requires NEWSLETTER_SECRET) |

### On eye (~/pixoo-dashboard)
| File | LaunchAgent | Schedule |
|---|---|---|
| `scrape_morning.py` | `com.dinellis.scrape-morning` | 10:15 EDT |
| `scrape_google.py` | `com.dinellis.scrape-google` | 10:17 EDT |
| `scrape_youtube.py` | `com.dinellis.scrape-youtube` | 10:18 EDT |
| `scrape_x.py` | `com.dinellis.scrape-x` | 10:20 EDT |
| `scrape_retry.py` | `com.dinellis.scrape-retry-*` | 10:45, 11:00, 11:15, 11:30, 11:45 EDT |
| `dashboard.py` | `com.dinellis.pixoo-dashboard` | KeepAlive 24/7 |

LaunchAgent plists live in `~/Library/LaunchAgents/com.dinellis.*.plist`. Reload after editing:
```bash
launchctl unload ~/Library/LaunchAgents/com.dinellis.<name>.plist
launchctl load   ~/Library/LaunchAgents/com.dinellis.<name>.plist
```

### Secrets

- `CRON_SECRET` — Bearer used by eye → Vercel POSTs. Stored in `~/pixoo-dashboard/.env` on eye and as an env var on Vercel.
- `NEWSLETTER_SECRET` — used by whatever forwards the daily email to `/api/newsletter` POST. **Check this if the newsletter date is stale.**
- `X_USER`, `X_PASS`, `X_HANDLE` — used by `scrape_x.py --login-auto` if you want to relog. Currently the script uses cookies in `x_storage_state.json` (Playwright session).
