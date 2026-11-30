// The Trending Now page includes its complete result set in a JSON data chunk.
// Read that chunk without evaluating Google's scripts. These are Trending Now
// category IDs, which differ from the IDs used by Google Trends Explore.
export const GOOGLE_TRENDS_SOURCE = "https://trends.google.com/trending?geo=US&hours=24&hl=en-US";
export const GOOGLE_TRENDS_LIMIT = 50;

export const GOOGLE_TRENDS_CATEGORIES = [
  { id: "all", label: "All", googleIds: [] },
  { id: "news", label: "News", googleIds: [10, 11, 14, 15, 20] },
  { id: "sports", label: "Sports", googleIds: [17] },
  { id: "tech", label: "Tech", googleIds: [18] },
  { id: "finance", label: "Finance", googleIds: [3] },
  { id: "entertainment", label: "Entertainment", googleIds: [4, 6] },
  { id: "lifestyle", label: "Lifestyle", googleIds: [1, 2, 5, 7, 8, 9, 13, 16, 19] }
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

export function parseGoogleTrendsHtml(html) {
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
    if (!Array.isArray(row) || typeof row[0] !== "string" || row[2] !== "US"
      || !Number.isFinite(row[6]) || row[6] < 0 || !Array.isArray(row[10])) continue;
    const title = row[0].trim().slice(0, 200);
    const key = title.toLocaleLowerCase("en-US");
    if (!title || seen.has(key)) continue;
    seen.add(key);
    trends.push({
      title,
      volume: row[6],
      growth: Number.isFinite(row[8]) && row[8] >= 0 ? row[8] : null,
      categoryIds: [...new Set(row[10].filter((id) => Number.isInteger(id) && GOOGLE_CATEGORY_NAMES[id]))],
      startedAt: timestamp(row[3]),
      endedAt: timestamp(row[4])
    });
  }
  // A missing/changed source is an error, not a valid empty daily ranking.
  if (!trends.length) throw new Error("Google Trends returned no usable trends");
  return trends.sort((a, b) => b.volume - a.volume || a.title.localeCompare(b.title, "en"));
}

export function groupGoogleTrends(trends, collectedAt) {
  return {
    geo: "US", hours: 24, collectedAt, sourceUrl: GOOGLE_TRENDS_SOURCE,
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
