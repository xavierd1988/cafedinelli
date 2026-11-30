// One bounded experiment. Only an authenticated Vercel cron can activate it.
// This arming window also prevents a new trial after Redis retention expires.
export const NEWS_TRIAL_CONFIG = {
  id: "dinellis-news-2026-11-30-24h-v1",
  armedUntil: "2026-12-01T03:00:00.000Z"
};
