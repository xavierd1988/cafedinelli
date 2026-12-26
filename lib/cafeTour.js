// The opening tour: seven screens, once per device, before anything else.
const KEY = "cafe-tour"; // "done" once the tour was finished or skipped

// Taken down on 25 December 2026: nobody gets the tour, readers start at the
// café. true brings it back; ?coffee=preview-guide still shows it to the owner.
export const TOUR_ON = false;

export function shouldTour(on = TOUR_ON) {
  if (!on) return false;
  // Without storage there is no tour, rather than one at each visit.
  try { return window.localStorage.getItem(KEY) !== "done"; } catch { return false; }
}

export function tourIsDone() {
  try { window.localStorage.setItem(KEY, "done"); } catch { /* see above */ }
}

// Ads made to compare the café with and without the tour carry ?tour=off: that
// visit has no tour, also after coming back from paying in the same tab. Another
// ad's link (it has its own utm_source) in that tab counts for itself.
const OFF_KEY = "cafe-tour-off";
export function tourIsOff() {
  const params = new URLSearchParams(window.location.search);
  const off = params.get("tour") === "off";
  try {
    if (off) window.sessionStorage.setItem(OFF_KEY, "1");
    else if (params.get("utm_source")) window.sessionStorage.removeItem(OFF_KEY);
    else return window.sessionStorage.getItem(OFF_KEY) === "1";
  } catch { /* without storage only the address counts */ }
  return off;
}

export const TOUR_TOPICS = ["all", "news", "finance", "tech", "lifestyle", "entertainment", "sports"];

const short = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat("en-US");

// What each screen shows comes from the café itself. Nothing is made up: a
// list that has not arrived stays empty, and its screen shows blank lines.
export function trendsForTour(data) {
  const categories = Array.isArray(data?.categories) ? data.categories : [];
  const rows = (id) => (categories.find((category) => category?.id === id)?.trends || [])
    .filter((trend) => trend?.title).slice(0, 5)
    .map((trend) => ({ title: String(trend.title), count: `${short.format(Number(trend.volume) || 0)}+`, size: Number(trend.volume) || 0 }));
  return {
    updatedAt: Date.parse(data?.collectedAt) || 0,
    searches: searchesForTour(categories.find((category) => category?.id === "all")?.trends),
    topics: TOUR_TOPICS.map((id) => ({ id, label: categories.find((category) => category?.id === id)?.label, rows: rows(id) }))
      .filter((topic) => topic.label && topic.rows.length)
  };
}

// What people type, in their own words: one line for each of the day's largest
// searches, a question when there is one. Only words clearly about that search.
// The numbers are those of the search it belongs to, so its name goes with them.
const ASKS = /^(is|are|was|did|do|does|can|will|who|what|when|where|why|how)\b/i;
export function searchesForTour(trends) {
  const words = (text) => new Set(String(text).toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []);
  const typed = (Array.isArray(trends) ? trends : []).map((trend) => {
    const about = words(trend?.title || "");
    const score = (query) => 2 * ASKS.test(query) + (query.split(" ").length > 3);
    const own = (trend?.queries || []).map(String).filter((query) => query.length <= 36 && [...words(query)].some((word) => about.has(word)));
    if (own.length < 2) return null;
    const growth = Number(trend.growth) || 0;
    return { words: own.sort((a, b) => score(b) - score(a))[0], about: String(trend.title),
      count: `${short.format(Number(trend.volume) || 0)}+`, rise: growth > 0 ? `${whole.format(growth)}%` : "" };
  }).filter(Boolean);
  return typed.filter((row, at) => typed.findIndex(({ words }) => words === row.words) === at).slice(0, 10);
}

export function keywordsForTour(data) {
  const best = new Map();
  for (const dataset of (data?.snapshot || data)?.datasets || []) {
    if (dataset?.area !== "us") continue;
    for (const group of dataset.groups || []) {
      for (const item of group?.rising || []) {
        const value = Number(item?.value);
        if (item?.query && Number.isFinite(value) && value > (best.get(item.query) || 0)) best.set(item.query, value);
      }
    }
  }
  return [...best].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([title, value]) => ({ title, count: `+${whole.format(value)}%`, size: value }));
}

export function productsForTour(data) {
  return (Array.isArray(data?.products) ? data.products : [])
    .filter((product) => product?.name && /^https:\/\//.test(product.image || "")).slice(0, 6)
    .map(({ name, image, price }) => ({ name: String(name), image, price: price ? String(price) : "" }));
}
