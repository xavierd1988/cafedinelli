# Trends desk

The desk has three tabs: **Google Trends**, **DataForSEO** and
**Top keywords**. Area and category controls are shared, so switching source
keeps the selected geography and rubric. Each source keeps its own collection
date, period and metrics.

## Layout

- Area buttons: New York State, California, United States (the default),
  then International (`areaButtonOrder` in
  `components/GoogleTrendsCategories.jsx`).
- Category buttons: All, News, Finance, Tech, Lifestyle, Entertainment, then
  Sports (`GOOGLE_TRENDS_CATEGORIES` in `lib/googleTrends.js`).
- **Google Trends** shows the selected category's ranking, collected every
  ten minutes (`docs/continuous-keywords.md`). All uses the source's actual
  global top 50, rather than stacking category rankings and repeating trends
  that belong to several rubrics. Rows keep rank movement, approximate search
  volume, growth and timing. Clicking a trend opens the related news popup
  and its associated searches.
- **DataForSEO** opens a separate keyword workspace
  (`components/SearchDemandWorkspace.jsx`) for rising searches, sorted by
  growth.
- **Top keywords** gives the top related queries their own third tab, with
  topic-relative interest indices. It reuses the same collected data, area
  and category controls.
- Both keyword tabs include text, new-phrase and question filters, topic
  context, Explore links and CSV export. Collection dates and unavailable or
  incomplete topics remain visible. There is no nested ranking switch.
- The Google Trends list has no signal legend, signal badges or comparison
  labels from DataForSEO. Search phrases and related news remain available in
  the popup, keeping the ranking compact.
- If one source is unavailable, its own tab explains that state without
  replacing the other source's data.

International uses a multi-country sample for Google Trends. DataForSEO shows
one selected country at a time, including the United States dataset stored
under the US area. These scopes are not compared or presented as confirmation
of one another.

## Reading DataForSEO

The provider supplies Google Trends Explore **Related queries**, not a
monthly keyword-volume or SEO-difficulty dataset:

- **Rising** is percentage growth versus the previous period. A source label
  such as Breakout stays a label, without an invented numeric value.
- **Top keywords** is a 0–100 interest index relative to the leading phrase
  of the same topic, area and period. Scores from different topics or
  countries must not be combined into a global volume or priority score.
  Being a top phrase over seven days does not establish evergreen demand.
- **New** means absent from the preceding comparable collection. It does not
  mean the phrase has just been invented, has no competition or is about to
  trend. The snapshot's comparison date supplies its time context.
- The question filter is a text heuristic (`isQuestion` in
  `lib/trendSignals.js`), rather than a measured search-intent classification.
  Its current English patterns also include terms such as price, cost,
  near me and down.
- Filtering, sorting, Explore links and CSV export use the saved collection;
  they do not start a paid collection or change the collection schedule.

## Where DataForSEO comes from for each rubric

| Rubric | DataForSEO topics |
| --- | --- |
| News | News (16) |
| Finance | Finance (7) |
| Tech | Computers & Electronics (5), Internet & Telecom (13) |
| Lifestyle | the Lifestyle topics except Sports |
| Entertainment | Arts & Entertainment (3), Games (8), from the scheduled collection (the 2026-12-05 file has none) |
| Sports | Sports (20), from the Lifestyle collection |

Defined in `DEMAND_RUBRIC_SOURCES` (`lib/trendSignals.js`). The workspace reads
the latest scheduled collection, twice a day, past seven days
(`/api/search-demand`, `docs/search-demand.md`); before the first one, the
2026-12-05 test file. It shows the date and period of the data actually read.

The source collection rules remain unchanged: every Top and Rising phrase
returned by Google is retained, subject to the existing size guard, topic
deduplication and function-word rules described in `docs/search-demand.md`.
Display filters affect only what is shown or exported.

## Retained signal helpers

The source separation removes cross-source signals from the interface;
`lib/trendSignals.js` retains its existing matching and signal helpers for
compatibility. A phrase matches a trend by title, associated search or whole
words; a single word needs four letters for a partial-title match. Function
words never match. The existing Early thresholds (growth at least 500%, at
most 1,000 approximate searches, age at most six hours), question heuristic
and zone annotations are unchanged. These helpers do not supply an SEO score
or drive labels in the new source tabs.

## Tests

`node scripts/test-news-trial-ui.mjs` checks source separation, the global All
ranking, area and category navigation, popups and independent data loading.
`node scripts/test-trend-signals.mjs` checks the retained matching and mapping
rules. `node scripts/test-search-demand.mjs` and
`node scripts/test-search-demand-schedule.mjs` check data integrity and the
unchanged scheduled collection. `node scripts/test-news-feeds.mjs` checks zone
annotations at collection.
