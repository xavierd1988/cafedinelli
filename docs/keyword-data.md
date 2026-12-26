# Keyword data

`POST /api/keyword-data` with `{ "keywords": ["…"] }` (1 to 100 phrases) returns
Google figures for each phrase in the United States: searches per month, the
last 12 months, the change over a year, difficulty (0 to 100), price per click
and intent. Owner only: it needs the same `x-newsletter-secret` header as the
newsletter. No page of the site uses it.

- Source: DataForSEO Labs, Keyword Overview (live). Google refreshes these
  figures once a month.
- Price, checked December 26, 2026: $0.012 per request plus $0.00012 per
  phrase with data. A phrase is kept 14 days and not paid for again meanwhile.
- Limit: $0.25 a day (`KEYWORD_MAX_USD_PER_DAY`), counted before each request.
- A phrase Google has no figure for comes back with `volume: null`: unknown,
  not zero.
- `balanceUsd` is what is left on the DataForSEO account (free to read).

Code: `lib/keywordData.js`; tests: `node scripts/test-keyword-data.mjs`.
