# Continuous keyword collection

The production Vercel cron calls `/api/cron/news-trial` every ten minutes, at minutes 00, 10, 20, 30, 40 and 50 of every hour. The existing path is retained for compatibility. There is no end date, 24-hour trial limit or 144-collection limit in continuous mode. The unrelated product cron stays unchanged.

The collector runs while the website is closed. It requires the existing production `CRON_SECRET` authorization and Redis connection; visiting the public APIs never starts a collection. No local Mac process or Codex chat must stay open.

The first authenticated cron invocation upgrades the old bounded state, preserving its last rankings and comparisons. A bucket claim and shared lock prevent duplicate writes and overlapping collectors. Recent collection records use a seven-day rolling window; current state and latest rankings remain durable. Provider failures stay visible as partial/failed runs and do not manufacture a new source timestamp. Missing intervals are not reconstructed as historical measurements.

Verification: check the production Vercel project cron definitions and deployment revision, then read `/api/news-trial?area=us` (and the other supported areas). Confirm `trial.mode` is `continuous`, `status` is `active`, `endsAt` is null, `intervalMinutes` is 10, and the persisted `collectedAt` advances after a scheduled invocation. UI times use America/New_York. A saved cron alone is not proof of a successful collection.

To pause later, remove only the news-trial cron from `vercel.json` and redeploy. Preserve the independent product job. The public page refreshes its saved data every ten minutes and on focus/online; a continuously open page can lag a saved collection by up to that polling interval.
