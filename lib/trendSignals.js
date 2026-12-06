// Signals for the Trends desk: how each Google Trending now spike relates to
// the DataForSEO demand of the same zone, and what each says on its own.
// Shared by components/GoogleTrendsCategories.jsx and its tests; keep it free
// of Node-only APIs (it runs in the browser). See docs/trends-desk.md.
import { normalizeTrendTitle } from "./googleTrends.js";
import { isNoisePhrase, searchDemandGroupRows } from "./searchDemand.js";

export const EARLY_MIN_GROWTH = 500;      // % rise reported by Google
export const EARLY_MAX_VOLUME = 1000;     // Google's approximate searches bucket
export const EARLY_MAX_AGE_MS = 6 * 60 * 60 * 1000;
export const ZONES_MIN = 3;               // "In 3 zones" / "In 4 zones"

// Which DataForSEO topics feed each site rubric. Sports is a topic of the
// Lifestyle collection. Entertainment (Arts & Entertainment, Games) is
// collected since 2026-12-06; older files have no Entertainment data.
export const DEMAND_RUBRIC_SOURCES = {
  news: { category: "news" },
  finance: { category: "finance" },
  tech: { category: "tech" },
  lifestyle: { category: "lifestyle", excludeCodes: [20] },
  entertainment: { category: "entertainment" },
  sports: { category: "lifestyle", onlyCodes: [20] }
};

export const SIGNALS = [
  { id: "confirmed", label: "Confirmed", description: "also rising in DataForSEO" },
  { id: "ahead", label: "Ahead of everyone", description: "new in DataForSEO since the last collection, no spike yet" },
  { id: "need", label: "Need", description: "people ask questions" },
  { id: "early", label: "Early", description: "fast rise, few searches, started less than 6 h ago" },
  { id: "zones", label: "In 3–4 zones", description: "trending in several areas at once" },
  { id: "everyday", label: "Everyday demand", description: "matches a phrase searched all the time" },
  { id: "flash", label: "Flash in the pan", description: "spike over, nothing behind it" }
];

const QUESTION = /^(how|what|when|where|why|who|which|is|are|can|could|does|do|did|will|should)\b|\bdown\b|\bprices?\b|\bnear me\b|\bcost\b/u;

export function isQuestion(text) {
  return typeof text === "string" && QUESTION.test(normalizeTrendTitle(text));
}

// The searches Google grouped into a trend, without function-word noise
// ("t", "and"...). Older snapshots have no `queries`.
export function trendPhrases(trend) {
  return (Array.isArray(trend?.queries) ? trend.queries : [])
    .filter((query) => typeof query === "string" && query.trim() && !isNoisePhrase(query));
}

// A DataForSEO phrase matches a spike when it is the spike's title or one of
// its searches, or appears inside them as whole words. A single word must have
// four letters or more and only matches the title, so "news" or "nfl" do not
// attach to every spike that mentions them in passing.
export function phraseMatchesTrend(phrase, trend) {
  const target = normalizeTrendTitle(String(phrase || ""));
  if (!target || isNoisePhrase(target)) return false;
  const title = normalizeTrendTitle(String(trend?.title || ""));
  const texts = [title, ...trendPhrases(trend).map(normalizeTrendTitle)];
  if (texts.includes(target)) return true;
  if (target.includes(" ")) return texts.some((text) => ` ${text} `.includes(` ${target} `));
  return target.length >= 4 && ` ${title} `.includes(` ${target} `);
}

// DataForSEO datasets of one zone. International shows one country at a time;
// the United States dataset is stored under the "us" area.
export function demandDatasets(snapshot, area, country = "US") {
  const datasets = Array.isArray(snapshot?.datasets) ? snapshot.datasets : [];
  if (area === "international") {
    return datasets.filter((dataset) => dataset.country === country
      && (dataset.area === "international" || (country === "US" && dataset.area === "us")));
  }
  return datasets.filter((dataset) => dataset.area === area);
}

// The DataForSEO topics shown beside one rubric, with display-clean rows.
// null: this collection has no data for the rubric (not collected).
export function demandForRubric(datasets, rubricId) {
  const source = DEMAND_RUBRIC_SOURCES[rubricId];
  if (!source) return null;
  const dataset = datasets.find((entry) => entry.category === source.category);
  if (!dataset) return null;
  return (dataset.groups || [])
    .filter(({ code }) => (!source.onlyCodes || source.onlyCodes.includes(code)) && !(source.excludeCodes || []).includes(code))
    .map((group) => ({ code: group.code, name: group.name, status: group.status, collectedAt: group.collectedAt || null,
      rising: searchDemandGroupRows(group, "rising"), everyday: searchDemandGroupRows(group, "top") }));
}

// Every rising and everyday phrase of the zone, all rubrics together: a
// Finance spike can be confirmed by a phrase rising in News.
export function zoneDemand(datasets) {
  const rising = [];
  const everyday = [];
  for (const dataset of datasets) for (const group of dataset.groups || []) {
    rising.push(...searchDemandGroupRows(group, "rising"));
    everyday.push(...searchDemandGroupRows(group, "top"));
  }
  return { rising, everyday };
}

export function trendSignals(trend, { demand = { rising: [], everyday: [] }, collectedAt } = {}) {
  const phrases = trendPhrases(trend);
  const confirmed = [...new Set(demand.rising.filter(({ query }) => phraseMatchesTrend(query, trend)).map(({ query }) => query))];
  const everyday = [...new Set(demand.everyday.filter(({ query }) => phraseMatchesTrend(query, trend)).map(({ query }) => query))];
  const started = Date.parse(trend?.startedAt);
  const collected = Date.parse(collectedAt);
  const early = !trend?.endedAt && Number(trend?.growth) >= EARLY_MIN_GROWTH && Number(trend?.volume) <= EARLY_MAX_VOLUME
    && Number.isFinite(started) && Number.isFinite(collected) && collected >= started && collected - started <= EARLY_MAX_AGE_MS;
  const zones = Array.isArray(trend?.zones) ? trend.zones.length : 0;
  return {
    phrases, confirmed, everyday, early, zones,
    need: isQuestion(trend?.title) || phrases.some(isQuestion),
    flash: Boolean(trend?.endedAt) && !phrases.length && !confirmed.length && !everyday.length
  };
}

// Badges of a spike, in a fixed order. Badges inform; they never hide a row.
export function trendBadges(signals) {
  const badges = [];
  if (signals.confirmed.length) badges.push({ id: "confirmed", label: "Confirmed", title: `Also rising in DataForSEO: ${signals.confirmed.join(", ")}` });
  if (signals.need) badges.push({ id: "need", label: "Need", title: "People ask questions about it" });
  if (signals.early) badges.push({ id: "early", label: "Early", title: "Fast rise, still few searches, started less than 6 hours ago" });
  if (signals.zones >= ZONES_MIN) badges.push({ id: "zones", label: `In ${signals.zones} zones`, title: "Trending in several areas at once" });
  if (signals.everyday.length) badges.push({ id: "everyday", label: "Everyday demand", title: `Matches searches made all the time: ${signals.everyday.join(", ")}` });
  if (signals.flash) badges.push({ id: "flash", label: "Flash in the pan", title: "The spike is over and nothing stands behind it" });
  return badges;
}

// A DataForSEO phrase is "spiking" when a Trending now spike of the zone
// matches it. A rising phrase without one is ahead of the visible trends.
export function spikingTrends(phrase, trends) {
  return (trends || []).filter((trend) => phraseMatchesTrend(phrase, trend)).map(({ title }) => title);
}
