// The opening tour: six screens, once per device, before anything else.
const KEY = "cafe-tour"; // "done" once the last screen was reached

export function shouldTour() {
  // Without storage there is no tour, rather than one at each visit.
  try { return window.localStorage.getItem(KEY) !== "done"; } catch { return false; }
}

export function tourIsDone() {
  try { window.localStorage.setItem(KEY, "done"); } catch { /* see above */ }
}

export const TOUR_TOPICS = ["news", "finance", "tech", "lifestyle", "entertainment", "sports"];

const short = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat("en-US");

// What each screen shows comes from the café itself. Nothing is made up: a
// list that has not arrived stays empty, and its screen shows blank lines.
export function trendsForTour(data) {
  const categories = Array.isArray(data?.categories) ? data.categories : [];
  const rows = (id) => (categories.find((category) => category?.id === id)?.trends || [])
    .filter((trend) => trend?.title).slice(0, 5)
    .map((trend) => ({ title: String(trend.title), count: `${short.format(Number(trend.volume) || 0)}+` }));
  return {
    all: rows("all"),
    topics: TOUR_TOPICS.map((id) => ({ id, label: categories.find((category) => category?.id === id)?.label, rows: rows(id) }))
      .filter((topic) => topic.label && topic.rows.length)
  };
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
  return [...best].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([title, value]) => ({ title, count: `+${whole.format(value)}%` }));
}

export function productsForTour(data) {
  return (Array.isArray(data?.products) ? data.products : [])
    .filter((product) => product?.name && /^https:\/\//.test(product.image || "")).slice(0, 6)
    .map(({ name, image, price }) => ({ name: String(name), image, price: price ? String(price) : "" }));
}
