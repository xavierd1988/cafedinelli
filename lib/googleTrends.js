// The Trending Now page includes its complete result set in a JSON data chunk.
// Read that chunk without evaluating Google's scripts. These are Trending Now
// category IDs, which differ from the IDs used by Google Trends Explore.
export function googleTrendsSource(geo = "US") {
  return `https://trends.google.com/trending?geo=${encodeURIComponent(geo)}&hours=24&hl=en-US`;
}
export const GOOGLE_TRENDS_SOURCE = googleTrendsSource();
export const GOOGLE_TRENDS_LIMIT = 50;
// Each Trending Now entry lists the actual searches Google grouped into it
// (for "epic games": "is fortnite down", "fortnite server status"...). Keep
// the first ones, in Google's order, without repeating the trend title.
export const GOOGLE_TRENDS_QUERY_LIMIT = 12;

export const GOOGLE_TRENDS_AREAS = [
  { id: "new-york", label: "New York State", geo: "US-NY", hint: "The whole state." },
  { id: "california", label: "California", geo: "US-CA", hint: "The whole state." },
  { id: "us", label: "United States", geo: "US" },
  { id: "international", label: "International", geo: null }
];

// Fixed, disclosed country sample. US subregions are excluded to avoid counting
// the same US searches both nationally and at state level.
export const INTERNATIONAL_COUNTRIES = [
  { geo: "US", label: "United States", region: "americas" },
  { geo: "CA", label: "Canada", region: "americas" },
  { geo: "MX", label: "Mexico", region: "americas" },
  { geo: "BR", label: "Brazil", region: "americas" },
  { geo: "AR", label: "Argentina", region: "americas" },
  { geo: "GB", label: "United Kingdom", region: "europe" },
  { geo: "FR", label: "France", region: "europe" },
  { geo: "DE", label: "Germany", region: "europe" },
  { geo: "ES", label: "Spain", region: "europe" },
  { geo: "IT", label: "Italy", region: "europe" },
  { geo: "IN", label: "India", region: "asia-pacific" },
  { geo: "JP", label: "Japan", region: "asia-pacific" },
  { geo: "KR", label: "South Korea", region: "asia-pacific" },
  { geo: "ID", label: "Indonesia", region: "asia-pacific" },
  { geo: "AU", label: "Australia", region: "asia-pacific" },
  { geo: "ZA", label: "South Africa", region: "africa" },
  { geo: "NG", label: "Nigeria", region: "africa" },
  { geo: "EG", label: "Egypt", region: "africa" },
  { geo: "SA", label: "Saudi Arabia", region: "west-asia" },
  { geo: "TR", label: "Türkiye", region: "west-asia" }
];

export const INTERNATIONAL_RULES = [
  "A fixed sample of 20 countries, not an official worldwide Google ranking or a population-weighted estimate.",
  "Past 24 hours in each country; refreshed every ten minutes. Each country counts once; US states and metro areas are not counted separately.",
  "Ranked first by the number of countries where the search term is trending, then by combined approximate search volume.",
  "Identical search terms are grouped across countries, ignoring capitalization and extra spaces. Translations and different wording stay separate; original languages are preserved.",
  "Combined searches are sums of Google's approximate country volume buckets, not exact worldwide totals. Growth percentages are not combined.",
  "At most 50 real trends per category. Google categories are combined when a term belongs to different categories across countries.",
  "Published only with at least 12 of the 20 countries across at least three of the five geographic regions. Missing countries are listed and never replaced by invented data."
];

export const GOOGLE_TRENDS_CATEGORIES = [
  { id: "all", label: "All", googleIds: [] },
  { id: "news", label: "News", googleIds: [10, 11, 14, 15, 20] },
  { id: "finance", label: "Finance", googleIds: [3] },
  { id: "tech", label: "Tech", googleIds: [18] },
  { id: "lifestyle", label: "Lifestyle", googleIds: [1, 2, 5, 7, 8, 9, 13, 16, 19] },
  { id: "entertainment", label: "Entertainment", googleIds: [4, 6] },
  // Sports always comes last: it is often most of the list (110 of 171
  // New York trends on 2026-12-06) and would push every other rubric down.
  { id: "sports", label: "Sports", googleIds: [17] }
];

const GOOGLE_CATEGORY_NAMES = {
  1: "Autos and Vehicles", 2: "Beauty and Fashion", 3: "Business and Finance",
  4: "Entertainment", 5: "Food and Drink", 6: "Games", 7: "Health",
  8: "Hobbies and Leisure", 9: "Jobs and Education", 10: "Law and Government",
  11: "Other", 13: "Pets and Animals", 14: "Politics", 15: "Science",
  16: "Shopping", 17: "Sports", 18: "Technology",
  19: "Travel and Transportation", 20: "Climate"
};

function timestamp(value) {
  const seconds = Array.isArray(value) ? value[0] : null;
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const date = new Date(seconds * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export function normalizeTrendTitle(title) {
  return title.normalize("NFKC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("en-US");
}

// Clean list of the searches grouped into a trend: strings only, trimmed,
// without control characters or duplicates, excluding the title itself.
export function trendQueries(values, title = "", limit = GOOGLE_TRENDS_QUERY_LIMIT) {
  const seen = new Set([normalizeTrendTitle(String(title))]);
  const queries = [];
  for (const value of Array.isArray(values) ? values : []) {
    if (typeof value !== "string" || /[\u0000-\u001f\u007f]/u.test(value)) continue;
    const query = value.trim().replace(/\s+/gu, " ").slice(0, 200);
    const key = normalizeTrendTitle(query);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    queries.push(query);
    if (queries.length >= limit) break;
  }
  return queries;
}

export function parseGoogleTrendsHtml(html, geo = "US") {
  if (typeof html !== "string" || html.length > 8_000_000) {
    throw new Error("Invalid Google Trends response");
  }
  const chunk = html.match(/AF_initDataCallback\(\{key:\s*['"]ds:0['"],\s*hash:\s*['"][^'"]*['"],\s*data:([\s\S]*?),\s*sideChannel:/);
  if (!chunk) throw new Error("Google Trends data is unavailable");
  const data = JSON.parse(chunk[1]);
  if (!Array.isArray(data?.[1])) throw new Error("Unrecognized Google Trends data");

  const seen = new Set();
  const trends = [];
  for (const row of data[1]) {
    if (!Array.isArray(row) || typeof row[0] !== "string" || row[2] !== geo
      || !Number.isFinite(row[6]) || row[6] < 0 || !Array.isArray(row[10])) continue;
    const title = row[0].trim().slice(0, 200);
    const key = normalizeTrendTitle(title);
    if (!title || seen.has(key)) continue;
    seen.add(key);
    trends.push({
      title,
      volume: row[6],
      growth: Number.isFinite(row[8]) && row[8] >= 0 ? row[8] : null,
      categoryIds: [...new Set(row[10].filter((id) => Number.isInteger(id) && GOOGLE_CATEGORY_NAMES[id]))],
      queries: trendQueries(row[9], title),
      startedAt: timestamp(row[3]),
      endedAt: timestamp(row[4])
    });
  }
  // A missing/changed source is an error, not a valid empty daily ranking.
  if (!trends.length) throw new Error("Google Trends returned no usable trends");
  return trends.sort((a, b) => b.volume - a.volume || a.title.localeCompare(b.title, "en"));
}

export function aggregateInternationalTrends(sources) {
  const combined = new Map();
  const seenCountries = new Set();
  for (const { country, trends } of sources) {
    if (seenCountries.has(country.geo)) continue;
    seenCountries.add(country.geo);
    const seen = new Set();
    for (const trend of trends) {
      const key = normalizeTrendTitle(trend.title);
      if (seen.has(key)) continue;
      seen.add(key);
      let entry = combined.get(key);
      if (!entry) {
        entry = { title: trend.title, volume: 0, growth: null, categoryIds: [], queries: [],
          startedAt: trend.startedAt, endedAt: trend.endedAt, countries: [], countryCount: 0 };
        combined.set(key, entry);
      }
      entry.volume += trend.volume;
      entry.categoryIds = [...new Set([...entry.categoryIds, ...trend.categoryIds])];
      // Searches from every country where the term trends, first seen first.
      entry.queries = trendQueries([...entry.queries, ...(trend.queries || [])], entry.title);
      if (trend.startedAt && (!entry.startedAt || trend.startedAt < entry.startedAt)) entry.startedAt = trend.startedAt;
      entry.endedAt = entry.endedAt && trend.endedAt
        ? (entry.endedAt > trend.endedAt ? entry.endedAt : trend.endedAt) : null;
      entry.countries.push({ ...country, volume: trend.volume, sourceUrl: googleTrendsSource(country.geo) });
      entry.countryCount = entry.countries.length;
    }
  }
  return [...combined.values()].sort((a, b) => b.countryCount - a.countryCount
    || b.volume - a.volume || a.title.localeCompare(b.title, "en"));
}

export function internationalCoverage(includedGeos) {
  const included = new Set(includedGeos);
  const requested = INTERNATIONAL_COUNTRIES.map((country) => ({ ...country, sourceUrl: googleTrendsSource(country.geo) }));
  const available = requested.filter(({ geo }) => included.has(geo));
  return { requested, included: available, unavailable: requested.filter(({ geo }) => !included.has(geo)),
    complete: available.length === requested.length,
    regionCount: new Set(available.map(({ region }) => region)).size };
}

export function sufficientInternationalCoverage(coverage) {
  return coverage.included.length >= 12 && coverage.regionCount >= 3;
}

export function groupGoogleTrends(trends, collectedAt, { area = "us", coverage } = {}) {
  const location = GOOGLE_TRENDS_AREAS.find(({ id }) => id === area);
  if (!location) throw new Error("Unknown Google Trends area");
  if (location.trendingSupported === false) throw new Error(location.unavailableMessage);
  const international = area === "international";
  return {
    area, label: location.label, geo: location.geo, hours: 24, collectedAt,
    sourceUrl: international ? "https://trends.google.com/trending" : googleTrendsSource(location.geo),
    ranking: international ? "country-count-then-volume" : "volume",
    ...(international ? { coverage, rules: INTERNATIONAL_RULES } : {}),
    categories: GOOGLE_TRENDS_CATEGORIES.map(({ id, label, googleIds }) => {
      const matching = id === "all" ? trends : trends.filter((trend) =>
        trend.categoryIds.some((category) => googleIds.includes(category)));
      return {
        id, label,
        sourceCategories: googleIds.map((category) => GOOGLE_CATEGORY_NAMES[category]),
        total: matching.length,
        trends: matching.slice(0, GOOGLE_TRENDS_LIMIT)
      };
    })
  };
}

// Adds `zones` to every trend: the areas whose ranking (any category) holds the
// same search in this collection, in GOOGLE_TRENDS_AREAS order. Used for the
// "In 3/4 zones" signal. `results` maps area id → grouped result; missing or
// failed areas are skipped. Returns new result objects.
export function annotateTrendZones(results) {
  const titles = new Map();
  for (const { id } of GOOGLE_TRENDS_AREAS) {
    const categories = results?.[id]?.categories;
    if (!Array.isArray(categories)) continue;
    titles.set(id, new Set(categories.flatMap((category) => (category.trends || []).map((trend) => normalizeTrendTitle(String(trend.title))))));
  }
  const annotated = {};
  for (const [area, result] of Object.entries(results || {})) {
    if (!Array.isArray(result?.categories)) { annotated[area] = result; continue; }
    annotated[area] = { ...result, categories: result.categories.map((category) => ({ ...category,
      trends: (category.trends || []).map((trend) => {
        const key = normalizeTrendTitle(String(trend.title));
        return { ...trend, zones: GOOGLE_TRENDS_AREAS.filter(({ id }) => titles.get(id)?.has(key)).map(({ id }) => id) };
      }) })) };
  }
  return annotated;
}
