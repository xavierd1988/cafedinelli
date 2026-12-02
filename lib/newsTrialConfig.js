// Only authenticated cron/activation requests can enable the durable collector.
export const NEWS_TRIAL_CONFIG = {
  id: "dinellis-news-continuous-v1",
  mode: "continuous",
  intervalMinutes: 10,
  historyRetentionDays: 7
};
