// "Search demand": a dated sample of the phrases people searched for, per
// rubric and zone, from Google Trends Explore "Related queries" via DataForSEO.
// One module holds the rules shared by the collector
// (scripts/collect-search-demand.mjs), its tests and the website's demand
// column (components/TrendsDemandPanel.jsx). It must stay free of Node-only APIs:
// the panel imports it in the browser. See docs/search-demand.md.
import { INTERNATIONAL_COUNTRIES, normalizeTrendTitle } from "./googleTrends.js";

export const SEARCH_DEMAND_SCHEMA_VERSION = 1;
export const SEARCH_DEMAND_SNAPSHOT_FILE = "public/data/search-demand-snapshot.json";
export const SEARCH_DEMAND_SOURCE = "Google Trends via DataForSEO";
// Every phrase Google lists is kept (the 2026-12-05 test kept 10 per rubric).
// The limit only guards the file size: 14 topics × 25 phrases is about 350.
export const SEARCH_DEMAND_MAX_PHRASES = 500;
// Past 7 days: for a topic without a search term, Google lists no related
// queries over 24 hours (the 2026-12-06 collection came back empty, 308 of
// 308). Freshness comes from collecting twice a day and marking the phrases
// that are new since the previous collection.
export const SEARCH_DEMAND_PERIOD = { timeRange: "past_7_days", label: "Past 7 days" };
export const SEARCH_DEMAND_SELECTION = "Every Top and Rising phrase Google lists for each topic, past 7 days. "
  + "A phrase already listed under an earlier topic of the same rubric is not repeated. "
  + "Phrases made only of common function words (such as \"and\" or \"to\") are skipped.";

// Google Trends Explore category codes. They differ from the Trending Now
// category IDs used by the live "Trending now" tab (lib/googleTrends.js).
export const SEARCH_DEMAND_RUBRICS = [
  { id: "news", name: "News", topics: [{ code: 16, name: "News" }] },
  { id: "finance", name: "Finance", topics: [{ code: 7, name: "Finance" }] },
  { id: "tech", name: "Tech", topics: [
    { code: 5, name: "Computers & Electronics" }, { code: 13, name: "Internet & Telecom" }
  ] },
  { id: "lifestyle", name: "Lifestyle", topics: [
    { code: 44, name: "Beauty & Fitness" }, { code: 71, name: "Food & Drink" },
    { code: 45, name: "Health" }, { code: 65, name: "Hobbies & Leisure" },
    { code: 11, name: "Home & Garden" }, { code: 18, name: "Shopping" },
    { code: 20, name: "Sports" }, { code: 67, name: "Travel" }
  ] },
  // Added 2026-12-06 so the Entertainment rubric has its own demand column.
  { id: "entertainment", name: "Entertainment", topics: [
    { code: 3, name: "Arts & Entertainment" }, { code: 8, name: "Games" }
  ] }
];

// DataForSEO location codes are Google Ads geotargets.
const COUNTRY_LOCATION_CODES = {
  US: 2840, CA: 2124, MX: 2484, BR: 2076, AR: 2032, GB: 2826, FR: 2250, DE: 2276, ES: 2724, IT: 2380,
  IN: 2356, JP: 2392, KR: 2410, ID: 2360, AU: 2036, ZA: 2710, NG: 2566, EG: 2818, SA: 2682, TR: 2792
};
// The same disclosed 20-country sample as the live International ranking.
export const SEARCH_DEMAND_COUNTRIES = INTERNATIONAL_COUNTRIES.map(({ geo, label }) => ({
  code: geo, name: label, locationCode: COUNTRY_LOCATION_CODES[geo]
}));
export const SEARCH_DEMAND_STATES = [
  { area: "new-york", country: "US", geo: "US-NY", name: "New York State", locationCode: 21167 },
  { area: "california", country: "US", geo: "US-CA", name: "California", locationCode: 21137 }
];
export const SEARCH_DEMAND_AREAS = ["new-york", "california", "us", "international"];

// 22 zones: the United States (shown for "United States" and as the US entry
// of International), 19 other countries and two states.
export function searchDemandZones() {
  return [
    ...SEARCH_DEMAND_COUNTRIES.map((country) => ({ area: country.code === "US" ? "us" : "international",
      country: country.code, geo: country.code, name: country.name, locationCode: country.locationCode })),
    ...SEARCH_DEMAND_STATES.map((state) => ({ ...state }))
  ];
}

export function googleTrendsExploreUrl(geo, categoryCode) {
  return `https://trends.google.com/trends/explore?hl=en&cat=${encodeURIComponent(categoryCode)}&geo=${encodeURIComponent(geo)}&date=now%207-d&q=`;
}

// Whole-query function words. Google sometimes returns these as the "top
// query" of a category (for example "and" in Health, "to" in Travel); they
// carry no meaning on their own. A phrase is dropped only when every word is
// listed here, so "how to" or "news to go" stay.
const FUNCTION_WORDS = new Set(`
a an and or the to of in on for with at by from as is it
de la el los las y en del que para con por un una
da do das dos e o os em no na com um uma
le les des du et une pour avec au aux
di il lo per della
der die und zu mit von für den dem ein eine
`.split(/\s+/u).filter(Boolean));

export function isNoisePhrase(query) {
  if (typeof query !== "string") return true;
  const normalized = normalizeTrendTitle(query);
  if (!normalized) return true;
  // Single ASCII characters are noise; single CJK or Arabic characters can be words.
  if (normalized.length < 2 && /^[\x00-\x7f]$/u.test(normalized)) return true;
  return normalized.split(" ").every((word) => FUNCTION_WORDS.has(word));
}

const validItem = (item) => item && typeof item.query === "string" && item.query.trim()
  && (Number.isFinite(item.value) || (typeof item.label === "string" && item.label.trim()));

// Display rows for one topic, as Google listed them, without function-word
// phrases. Rising rows are every rising phrase of the topic.
export function searchDemandGroupRows(group, mode = "top") {
  return (group?.[mode === "rising" ? "rising" : "top"] || []).filter((item) => validItem(item) && !isNoisePhrase(item.query));
}

// Converts one DataForSEO "Related queries" list into {query, value|label}.
// Top values are 0–100 interest; Rising values are percentage growth. A
// non-numeric value (for example "Breakout") is kept as a label.
export function normalizeQueriesList(list) {
  const seen = new Set();
  const rows = [];
  for (const entry of Array.isArray(list) ? list : []) {
    const query = typeof entry?.query === "string" ? entry.query.trim().slice(0, 200) : "";
    const key = query && normalizeTrendTitle(query);
    if (!key || seen.has(key)) continue;
    const raw = entry.value;
    const numeric = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== ""
      ? Number(raw.replace(/[,%+\s]/g, "")) : NaN;
    if (Number.isFinite(numeric)) rows.push({ query, value: numeric });
    else if (typeof raw === "string" && raw.trim()) rows.push({ query, label: raw.trim().slice(0, 40) });
    else continue;
    seen.add(key);
  }
  return rows;
}

// Takes turns across the rubric's topics (in rubric order), one new phrase per
// topic per round, until `max` distinct phrases are chosen (with the default
// limit: all of them). A phrase already chosen from an earlier topic is
// skipped. Every rising phrase of a topic is kept, function words aside.
export function selectSearchDemandPhrases(groups, max = SEARCH_DEMAND_MAX_PHRASES) {
  const chosen = new Set();
  const state = groups.map((group) => ({ group, index: 0,
    candidates: (group.top || []).filter((item) => validItem(item) && !isNoisePhrase(item.query)), picked: [] }));
  let added = true;
  while (chosen.size < max && added) {
    added = false;
    for (const entry of state) {
      if (chosen.size >= max) break;
      while (entry.index < entry.candidates.length) {
        const item = entry.candidates[entry.index++];
        const key = normalizeTrendTitle(item.query);
        if (chosen.has(key)) continue;
        chosen.add(key);
        entry.picked.push(item);
        added = true;
        break;
      }
    }
  }
  return state.map(({ group, picked }) => ({ ...group, top: picked,
    rising: (group.rising || []).filter((item) => validItem(item) && !isNoisePhrase(item.query)) }));
}

export function searchDemandDatasetStatus(groups) {
  const failed = groups.filter(({ status }) => status === "failed").length;
  return !groups.length || failed === groups.length ? "failed" : failed ? "partial" : "complete";
}

const DATASET_STATUSES = new Set(["complete", "partial", "failed", "pending"]);
const GROUP_STATUSES = new Set(["complete", "failed"]);

// Structural checks for a snapshot before it is written or published.
// Returns a list of problems; an empty list means the file is usable.
// Marks with isNew the rising and everyday phrases that the previous
// collection did not have for the same zone and rubric, and records which
// collection they are compared with. Compared only like with like: the same
// period, and a topic that was collected with phrases both times, so a
// failed or empty earlier collection never makes everything look new.
export function markNewSearchDemandPhrases(snapshot, previous) {
  const period = snapshot?.period?.timeRange;
  if (!period || previous?.period?.timeRange !== period) return 0;
  const before = new Map();
  for (const dataset of previous?.datasets || []) {
    const phrases = new Set();
    const complete = new Set();
    for (const group of dataset.groups || []) {
      if (group.status !== "complete" || !(group.top?.length || group.rising?.length)) continue;
      complete.add(group.code);
      for (const mode of ["top", "rising"]) for (const item of group[mode] || []) {
        if (typeof item?.query === "string") phrases.add(normalizeTrendTitle(item.query));
      }
    }
    before.set(`${dataset.country}|${dataset.area}|${dataset.category}`, { phrases, complete });
  }
  let count = 0;
  for (const dataset of snapshot?.datasets || []) {
    const old = before.get(`${dataset.country}|${dataset.area}|${dataset.category}`);
    for (const group of dataset.groups || []) {
      if (!old || group.status !== "complete" || !old.complete.has(group.code)) continue;
      for (const mode of ["top", "rising"]) for (const item of group[mode] || []) {
        if (typeof item?.query === "string" && !old.phrases.has(normalizeTrendTitle(item.query))) { item.isNew = true; count += 1; }
      }
    }
  }
  if (snapshot && Number.isFinite(Date.parse(previous?.collectedAt))) {
    snapshot.comparedWith = previous.collectedAt;
    snapshot.comparedWithPeriod = period;
  }
  return count;
}

export function validateSearchDemandSnapshot(snapshot) {
  const problems = [];
  const fail = (message) => { if (problems.length < 50) problems.push(message); };
  if (!snapshot || typeof snapshot !== "object") return ["Snapshot is not an object"];
  if (snapshot.schemaVersion !== SEARCH_DEMAND_SCHEMA_VERSION) fail(`schemaVersion must be ${SEARCH_DEMAND_SCHEMA_VERSION}`);
  if (!Number.isFinite(Date.parse(snapshot.collectedAt))) fail("collectedAt is not a date");
  if (typeof snapshot.source !== "string" || !snapshot.source) fail("source is missing");
  if (!snapshot.period?.label) fail("period.label is missing");
  if (!Array.isArray(snapshot.coverage?.countries) || !snapshot.coverage.countries.length) fail("coverage.countries is missing");
  if (!Array.isArray(snapshot.coverage?.categories) || !snapshot.coverage.categories.length) fail("coverage.categories is missing");
  if (!Array.isArray(snapshot.datasets)) return [...problems, "datasets must be an array"];
  const rubrics = new Set(SEARCH_DEMAND_RUBRICS.map(({ id }) => id));
  const countries = new Set((snapshot.coverage?.countries || []).map((item) => typeof item === "string" ? item : item?.code));
  const max = Number.isInteger(snapshot.coverage?.maxExpressionsPerRubricZone) ? snapshot.coverage.maxExpressionsPerRubricZone : SEARCH_DEMAND_MAX_PHRASES;
  const seen = new Set();
  snapshot.datasets.forEach((dataset, index) => {
    const where = `datasets[${index}] (${dataset?.country}/${dataset?.area}/${dataset?.category})`;
    if (!SEARCH_DEMAND_AREAS.includes(dataset?.area)) fail(`${where}: unknown area`);
    if (!rubrics.has(dataset?.category)) fail(`${where}: unknown category`);
    if (!countries.has(dataset?.country)) fail(`${where}: country not in coverage`);
    if (!DATASET_STATUSES.has(dataset?.status)) fail(`${where}: invalid status`);
    const id = `${dataset?.country}|${dataset?.area}|${dataset?.category}`;
    if (seen.has(id)) fail(`${where}: duplicate dataset`);
    seen.add(id);
    if (!Array.isArray(dataset?.groups)) { fail(`${where}: groups must be an array`); return; }
    const phrases = new Set();
    for (const group of dataset.groups) {
      if (!Number.isInteger(group?.code) || typeof group?.name !== "string") fail(`${where}: group needs a code and a name`);
      if (!GROUP_STATUSES.has(group?.status)) fail(`${where}: group ${group?.code} has an invalid status`);
      for (const mode of ["top", "rising"]) {
        if (!Array.isArray(group?.[mode])) { fail(`${where}: group ${group?.code} ${mode} must be an array`); continue; }
        for (const item of group[mode]) if (!validItem(item)) fail(`${where}: group ${group?.code} has an invalid ${mode} row`);
      }
      for (const item of group?.top || []) if (typeof item?.query === "string") phrases.add(normalizeTrendTitle(item.query));
      if (group?.googleTrendsUrl) {
        try {
          const url = new URL(group.googleTrendsUrl);
          if (url.protocol !== "https:" || url.hostname !== "trends.google.com") fail(`${where}: googleTrendsUrl must be on trends.google.com`);
        } catch { fail(`${where}: googleTrendsUrl is not a URL`); }
      }
    }
    if (phrases.size > max) fail(`${where}: ${phrases.size} phrases exceed the limit of ${max}`);
  });
  return problems;
}
