# Answer pages (`/why`)

Short pages for people who arrive from a search engine: why a topic is being
searched in the United States. The café itself does not link to them (owner's
choice, 2026-12-25: they must not complicate the usual site). They are ordinary
public pages, listed on `/why` and in the sitemap; nothing is shown to Google
that a visitor cannot see.

## Pace

`/api/cron/answers` runs every 30 minutes (`CRON_SECRET`) and publishes at most
one page: at most 10 per New York day, about 1 h apart or more, between 6 AM and
11 PM. Most calls do nothing. Fewer than ten is normal when no topic
qualifies: do not loosen the rules to reach ten. Search engines treat pages
mass-produced without value as spam, and that would hurt the whole site.

## What becomes a page (`lib/answerPages.js`)

1. A trend from the saved United States Google Trends reading, under 45 minutes
   old, still active, 5,000+ searches, at least 2 related searches. Health,
   jobs, law, politics, sports and weather categories are left out, and so are
   words about death, crime, children, illness or private life, and searches
   that expire within hours (scores, opening hours, "today").
2. At least 3 publications with a headline from the last 3 days that is really
   about it (Google News search feed). Two sensitive headlines refuse the topic.
3. Groq writes 2 to 4 sentences from those headlines only.
4. `checkAnswer` refuses the text when a number or a capitalized name is not in
   the headlines it cites, when it copies one, or when the format is wrong.
   This catches invented facts, not every misreading: the page says that an AI
   wrote it, shows its sources and gives an address for corrections.

A refused text gets one second try, told what was wrong. A topic refused for its
text or for too few sources is looked at again after 4 hours, any other after
24. The reason (and the word at fault) is kept in `cafe:answers:v1:refusals`. A page is never rewritten.

## Who comes (`lib/answerVisits.js`)

`components/ReadingMeter.jsx` counts every visit to `/why…`, and a visit to any
other page only when Google or another search engine sent it (`site`): visits,
seconds on screen, visits of a minute or more, and readers who then walk in.
Totals by New York day, page and source, with no address, cookie or identifier.
`/api/answers/reading` gives the last 28 days; XS shows them in Marketing ›
Référencement. Counting began on 2026-12-25. Robots and paid clicks are left
out of the search sources. Pages picked up by Google, impressions and queries
are only in Google Search Console. Its property is
`https://www.dinelliscafe.com/`; `public/google95b5e5988e905d28.html` proves the
site is ours to Google and must stay.

## Checking and stopping

`/api/answers` (public counters): `today`, `total`, `days`, `lastPublishedAt`,
`lastRunAt`, `lastOutcome`, `writer`, `recent`. XS reads it for Marketing ›
Référencement and for its row in Cadence. `writer: "key-refused"` means that
`GROQ_API_KEY` must be replaced on Vercel, then the site redeployed; Mike uses
the same key.

To stop, remove the `/api/cron/answers` cron from `vercel.json`. To remove one
page, delete `cafe:answers:v1:page:<slug>` and its entry in
`cafe:answers:v1:index`.

Tests: `node scripts/test-answer-pages.mjs` and `node scripts/test-answer-visits.mjs`.
