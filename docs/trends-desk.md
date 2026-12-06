# Trends desk (Google Trends section)

The Google Trends section shows, for the selected area, every rubric with two
sources side by side. Nothing is summarized, filtered out or picked for the
reader: signals are badges on the rows, they never hide one.

## Layout

- Area: New York State, California, United States, International.
- Rubrics, in this order: News, Finance, Tech, Lifestyle, Entertainment, then
  Sports last (`GOOGLE_TRENDS_CATEGORIES` in `lib/googleTrends.js`). "All"
  stacks every rubric in that order; a rubric tab shows only that rubric.
- Each rubric has two columns:
  - **Spikes · Google Trending now** (left): up to 50 trends, collected every
    ten minutes (`docs/continuous-keywords.md`). Each row shows the rank and its
    change, volume, growth, "since"/"ended" time, signal badges and **every**
    search Google grouped into the trend (up to 12, "People type"). Questions
    are orange; a search that is also a DataForSEO phrase is blue. A click opens
    the related news popup, where each search opens a Google search.
  - **Demand · DataForSEO** (right, `components/TrendsDemandPanel.jsx`): the
    Rising phrases of the rubric and zone with their growth, then the Everyday
    phrases of each topic with their 0–100 score. A phrase that matches a spike
    of the same area is marked: Rising → "Confirmed", otherwise "Ahead of
    everyone"; Everyday → "↔ spiking". International shows one country at a
    time with a country picker.
- If DataForSEO is unavailable, the spikes still show and the column says so.

## Where DataForSEO comes from for each rubric

| Rubric | DataForSEO topics |
| --- | --- |
| News | News (16) |
| Finance | Finance (7) |
| Tech | Computers & Electronics (5), Internet & Telecom (13) |
| Lifestyle | the Lifestyle topics except Sports |
| Entertainment | Arts & Entertainment (3), Games (8), from the scheduled collection (the 2026-12-05 file has none) |
| Sports | Sports (20), from the Lifestyle collection |

Defined in `DEMAND_RUBRIC_SOURCES` (`lib/trendSignals.js`). The data is the
latest scheduled collection, twice a day, past 7 days (`/api/search-demand`,
`docs/search-demand.md`); before the first one, the 2026-12-05 test file. The
column shows the collection date and period.

Area buttons: United States first (the default), then New York State,
California, International (`areaButtonOrder` in
`components/GoogleTrendsCategories.jsx`). Collections keep their own order.

## Matching the two sources

A DataForSEO phrase matches a spike when it equals the spike's title or one of
its searches, or appears inside them as whole words ("warren buffett" →
"warren buffett family holiday gifts"). A single word needs four letters or
more and only matches inside the title, so "news" or "nfl" do not attach to
every spike that mentions them. Function words ("and", "to", "t"…) never match
and are not shown. All rubrics of the area are compared: a phrase rising in
News can confirm a Finance spike.

## Signals

| Badge | Rule |
| --- | --- |
| Confirmed | the spike matches a DataForSEO Rising phrase of the area |
| Ahead of everyone | (DataForSEO column) a Rising phrase new since the previous collection that matches no spike of the area (over 7 days "rising" alone includes stories from earlier in the week) |
| New | (DataForSEO column) a phrase absent from the previous collection; the column header counts them ("3 new since this morning") |
| Need | the title or one of its searches is a question (how, what, when, is…, … down, price, near me, cost) |
| Early | still active, growth ≥ 500 %, at most 1,000 searches, started ≤ 6 hours before the collection |
| In 3 / 4 zones | the same search is trending in that many of the four areas in the same collection |
| Everyday demand | the spike matches a DataForSEO Everyday phrase of the area |
| Flash in the pan | the spike ended, has no searches behind it and matches no DataForSEO phrase |

Thresholds are constants at the top of `lib/trendSignals.js`. `zones` is added
to each trend at collection time (`annotateTrendZones`, called by
`collectGoogleTrendsSnapshots`); snapshots saved before 2026-12-06 have none.

"Confirmed", "Ahead of everyone" and "Everyday demand" compare the current
spikes with the latest DataForSEO collection (at most about 12 hours old once
the schedule runs), whose date is shown in the column.

## Tests

`node scripts/test-trend-signals.mjs` (rules), `node scripts/test-news-trial-ui.mjs`
(layout, order, badges, both columns, International picker),
`node scripts/test-news-feeds.mjs` (zones at collection).
