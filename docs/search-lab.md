# Search lab (test)

Shown only while the latest published collection is less than 48 hours old
(`isSearchLabFresh`); when collections stop, both boxes leave the page.

Two discreet containers under the Trends desk, closed by default
(`components/SearchLab.jsx`). Each loads its data only when opened. They are
separate from the desk's Google Trends, DataForSEO and Top keywords tabs and
use their own collection.

- **Questions people type**: the exact questions Google Autocomplete
  completes in the United States from 14 question starts ("why is", "how
  to", "who is", "where to buy"…). Each start is sent alone, then followed by
  every letter a–z. Questions first seen in the last 24 hours are marked New
  and come first in their group. Each one opens Google's results.
- **Emerging searches**: every word, or two-word name, found in all those
  completions plus 4 discovery starts ("best", "new", "buy", "free"),
  compared with the previous collections. For each: how many different
  phrases contain it now (variants), the change since the previous
  collection, how many different starts lead to it, when it was first seen,
  and for the top 15 a Google Trends curve of the past 7 days.

## Why variants

A real trend spreads: "labubu" becomes "labubu fake", "where to buy
labubu", "is labubu safe". A one-off news item usually stays in one or two
phrases and disappears. The number of different phrases containing a word,
and how fast it changes, is the signal. Google Autocomplete reacts to new
searches within hours, earlier than Trending now.

## Stages (`searchLabStage`, `lib/searchLab.js`)

Counts are distinct phrases per collection; "before" is the median of the
previous collections kept (up to 7).

| Stage | Rule |
| --- | --- |
| Emerging | first seen after the baseline, within the last 4 collections (24 h), in at least 2 phrases |
| Accelerating | at least 3 phrases, +2 or more since the previous collection, and at least 1.5 × before |
| Peak | highest count ≥ 4, now ≥ 80 % of it, not rising, and the highest was ≥ 1.5 × before |
| Fading | highest count ≥ 4, now ≤ 60 % of it and not rising |
| Steady | anything else |
| Baseline | the first 2 collections (12 hours): nothing can be called new yet |

Within a stage, rows are sorted by a visible, simple score: +3 if new, plus
the increase in phrases, plus 0.5 per start, plus log2(1 + phrases). Nothing
is hidden: steady terms follow (the 200 largest), with Show more.

The Google Trends curve (`summarizeTrendsCurve`) compares the last 24 hours
with the 6 days before: New this week, Rising, Past its peak, Falling,
Steady, or Too small for Google Trends (no measurable interest yet, which
for a new word can itself mean very early).

## Collection (`lib/searchLabSchedule.js`)

`/api/cron/search-lab` runs every ten minutes (:07, :17…). Slots: 7 AM,
4 PM and 7 PM New York time (owner, 2026-12-09: no 1 AM, 4 PM instead of
1 PM). A collection:

1. posts 486 Google Autocomplete tasks (18 starts × 27) to the DataForSEO
   Standard queue, 100 per call (paid);
2. collects them on the next calls (free "tasks ready" list and task GETs;
   after 50 minutes, missing tasks are asked for directly; after 3 hours the
   rest count as failed);
3. on the next call, analyses them, publishes both containers and updates
   the index (words: 30 days, or 2 days for a word never seen in more than
   one phrase; phrases: 7 days; at most 120,000 of each, stored one string
   per entry because the store refuses values above 200,000 JSON nodes or
   8 MB); published only if at least half of the requests succeeded;
4. posts up to 15 Google Trends Explore tasks (past 7 days, interest over
   time, United States) for the best candidates (paid), and adds the curves
   when they arrive (at most 2 hours).

| Setting | Value |
| --- | --- |
| `SEARCH_LAB_MODE` | `off` since 2026-12-09 2:24 PM (owner stopped the test after the 0:27 AM and 7 AM collections; the 4 PM and 7 PM ones did not run). The last data stays on the page. |
| `SEARCH_LAB_TEST_ENDS` | `2026-12-10`: first New York day without collection (owner asked for a 1-day test: the 4 collections of 2026-12-09) |
| Slots | 7, 16, 19 h New York; a slot missed by more than 2 hours is skipped |
| Cap | 4 collections per New York day (3 slots) |
| `SEARCH_LAB_EXTRA_RUN` | `2026-12-09-now`: one extra collection outside the slots, on the first cron call after the deployment that carries it (owner's request, 2026-12-09 00:15); once per id, not counted in the cap |

Safeguards: a lock against overlapping calls; one claim per slot; a refused
attempt (wrong keys, no funds) creates nothing and waits for the next
deployment; a collection reported above $1, or a total above $15, stops
everything (`cafe:search-lab:v1:halted`) until the key is removed.

`/api/search-lab?status=1`: mode, current collection, total spent, history.
`/api/search-lab?view=questions` and `?view=emerging`: what the website shows.

## Cost

Published Standard-queue prices (December 2026): autocomplete $0.0006 per
request, Google Trends Explore $0.0027 per task. One collection ≈ 486 ×
$0.0006 + 15 × $0.0027 ≈ **$0.33**. The 1-day test: the extra collection
at 0:27 AM plus 7 AM, 4 PM and 7 PM ≈ $1.32. The status page records what DataForSEO actually charges.

To stop: set `SEARCH_LAB_MODE = "off"`. To continue after the test: set
`"scheduled"` (about $40 a month at 4 a day) or move `SEARCH_LAB_TEST_ENDS`.

## Tests

`node scripts/test-search-lab.mjs` (fake DataForSEO and store): requests,
word extraction, baseline, stages, curves, slots, a full collection, late
tasks, refused payment, test end, cost guards and the lock.
