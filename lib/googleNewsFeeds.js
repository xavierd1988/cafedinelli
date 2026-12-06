import { throwIfPersistentStorage } from "./storagePolicy.js";
import { getRedis } from "./redis.js";
import { GOOGLE_TRENDS_AREAS, GOOGLE_TRENDS_CATEGORIES } from "./googleTrends.js";

const KEY = "cafe:news-trial:v1:news-feeds";
const TTL_SECONDS = 4 * 24 * 3600;
const FEED_CONFIG = {
  news: { topic: "NATION", query: "politics OR science OR world news" },
  finance: { topic: "BUSINESS", query: "business OR finance OR economy" },
  tech: { topic: "TECHNOLOGY", query: "technology" },
  entertainment: { topic: "ENTERTAINMENT", query: "entertainment OR film OR music" },
  lifestyle: { query: "lifestyle OR food OR travel OR wellness OR fashion" },
  sports: { topic: "SPORTS", query: "sports" }
};
const CATEGORIES = GOOGLE_TRENDS_CATEGORIES.filter(({ id }) => id !== "all")
  .map(({ id, label }) => ({ id, label, ...FEED_CONFIG[id] }));
const AREAS = GOOGLE_TRENDS_AREAS.filter(({ trendingSupported }) => trendingSupported !== false).map(({ id }) => id);
const LABELS = {
  us: "Google News · US edition, English",
  "new-york": "Google News · New York topics, English · US edition",
  california: "Google News · California topics, English · US edition",
  international: "Google News · International topics, English · US edition"
};

function decodeXml(value = "") {
  return value.replace(/^\s*<!\[CDATA\[/, "").replace(/\]\]>\s*$/, "")
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (all, code) => {
      const point = code[0].toLowerCase() === "x" ? parseInt(code.slice(1), 16) : Number(code);
      return Number.isFinite(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : all;
    }).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'").replace(/&amp;/g, "&").trim();
}
function tag(xml, name) {
  return decodeXml(xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, "i"))?.[1] || "");
}
export function parseNewsRss(xml, limit = 50) {
  if (typeof xml !== "string" || xml.length > 4_000_000 || !/<rss[\s>]/i.test(xml)) throw new Error("Invalid Google News RSS");
  const seen = new Set();
  const items = [];
  for (const match of xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)) {
    const title = tag(match[1], "title").slice(0, 500);
    const link = tag(match[1], "link").slice(0, 2000);
    if (!title || !/^https:\/\//i.test(link) || seen.has(link)) continue;
    let url;
    try { url = new URL(link); } catch { continue; }
    if (url.username || url.password) continue;
    const date = Date.parse(tag(match[1], "pubDate"));
    items.push({ title, link, source: tag(match[1], "source").slice(0, 150),
      pubDate: Number.isFinite(date) ? new Date(date).toISOString() : null });
    seen.add(link);
    if (items.length >= limit) break;
  }
  return items.sort((a, b) => (Date.parse(b.pubDate) || 0) - (Date.parse(a.pubDate) || 0));
}
function feedUrl(area, category) {
  const base = "https://news.google.com/rss";
  const locale = "hl=en-US&gl=US&ceid=US:en";
  if (area === "us" && category.topic) return `${base}/headlines/section/topic/${category.topic}?${locale}`;
  const context = area === "new-york" ? ' ("New York" OR NYC)'
    : area === "california" ? ' (California OR "Los Angeles" OR "San Francisco" OR "San Diego")'
    : area === "international" ? " (world OR international)" : "";
  return `${base}/search?q=${encodeURIComponent(`(${category.query})${context} when:1d`)}&${locale}`;
}
// Public app/widget callers use the same finite, disclosed RSS sources as the
// trial. "All" is composed by callers from the six real category feeds.
export function googleNewsFeedUrl(area, categoryId) {
  const category = CATEGORIES.find(({ id }) => id === categoryId);
  if (!AREAS.includes(area) || !category) throw new RangeError("Invalid news feed");
  return feedUrl(area, category);
}
export async function getTrialNewsFeeds({ redis, area } = {}) {
  const db = redis || getRedis();
  const areas = AREAS.includes(area) ? [area] : AREAS;
  const values = await Promise.all(areas.map((id) => db.get(`${KEY}:${id}`)));
  return Object.fromEntries(areas.flatMap((id, index) => {
    const value = values[index];
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return parsed && typeof parsed === "object" ? [[id, parsed]] : [];
  }));
}

// Rate limits (429), server errors and dropped connections are usually brief.
// One delayed retry turns most of them into a complete collection; a retry is
// skipped when it could not finish before the collection deadline.
const FEED_TIMEOUT_MS = 6000;
const RETRY_DELAY_MS = 1500;
const MAX_RETRY_AFTER_MS = 5000;
const transientStatus = (status) => status === 0 || status === 408 || status === 429 || (status >= 500 && status <= 599);

function retryAfterMs(value) {
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(value || "");
  return Number.isFinite(date) ? date - Date.now() : null;
}

// Six shared category feeds per supported area, not per visitor or each row.
export async function collectGoogleNewsFeeds({ onFetch, deadlineAt, signal, redis, retryDelayMs = RETRY_DELAY_MS } = {}) {
  const db = redis || getRedis();
  const previous = await getTrialNewsFeeds({ redis: db }).catch((error) => { throwIfPersistentStorage(error); return {}; });
  const jobs = AREAS.flatMap((area) => CATEGORIES.map((category) => ({ area, category })));
  const results = [];
  const deadline = typeof deadlineAt === "string" ? Date.parse(deadlineAt) : Number(deadlineAt);
  const expired = () => signal?.aborted || (deadline && Date.now() >= deadline);
  let next = 0;
  // One HTTP request. Every attempt is reported to onFetch, so retries are
  // visible in the recorded request counts and status codes.
  async function attempt(area, category) {
    const began = Date.now();
    let ok = false;
    let status = 0;
    let responseBytes = 0;
    let retryAfter = null;
    try {
      const timeout = AbortSignal.timeout(FEED_TIMEOUT_MS);
      const response = await fetch(feedUrl(area, category), { cache: "no-store",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        headers: { Accept: "application/rss+xml, application/xml;q=0.9", "User-Agent": "DinellisCafe/1.0 NewsFeed" } });
      status = response.status;
      retryAfter = retryAfterMs(response.headers.get("retry-after"));
      const xml = await response.text();
      responseBytes = new TextEncoder().encode(xml).byteLength;
      if (!response.ok) throw new Error(`Google News HTTP ${status}`);
      const items = parseNewsRss(xml);
      if (!items.length) throw new Error("Empty Google News feed");
      ok = true;
      return { items };
    } catch {
      return { failed: true, transient: transientStatus(status), retryAfter };
    } finally {
      onFetch?.({ source: "google-news", area, category: category.id, ok, status,
        responseBytes, durationMs: Date.now() - began });
    }
  }
  async function worker() {
    while (next < jobs.length) {
      const { area, category } = jobs[next++];
      if (expired()) break;
      let outcome = await attempt(area, category);
      if (outcome.failed && outcome.transient && !expired()) {
        const wait = Math.min(MAX_RETRY_AFTER_MS, Math.max(retryDelayMs, outcome.retryAfter ?? 0))
          * (1 + Math.random() * 0.5);
        if (!deadline || Date.now() + wait + FEED_TIMEOUT_MS < deadline) {
          await new Promise((resolve) => setTimeout(resolve, wait));
          if (!expired()) outcome = await attempt(area, category);
        }
      }
      if (!outcome.failed) {
        results.push({ area, category: { id: category.id, label: category.label, items: outcome.items,
          collectedAt: new Date().toISOString(), unavailable: false } });
      } else {
        const old = previous[area]?.categories?.find(({ id }) => id === category.id);
        results.push({ area, category: { id: category.id, label: category.label, items: old?.items || [],
          collectedAt: old?.collectedAt || null, unavailable: true } });
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  const feeds = {};
  for (const area of AREAS) {
    const categories = CATEGORIES.map((config) => results.find((item) => item.area === area && item.category.id === config.id)?.category || {
      id: config.id, label: config.label, items: previous[area]?.categories?.find(({ id }) => id === config.id)?.items || [],
      collectedAt: previous[area]?.categories?.find(({ id }) => id === config.id)?.collectedAt || null, unavailable: true
    });
    const dates = categories.map(({ collectedAt }) => collectedAt).filter(Boolean).sort();
    const seen = new Set();
    const all = categories.flatMap(({ items }) => items).filter(({ link }) => {
      if (seen.has(link)) return false;
      seen.add(link); return true;
    }).sort((a, b) => (Date.parse(b.pubDate) || 0) - (Date.parse(a.pubDate) || 0)).slice(0, 50);
    feeds[area] = { label: LABELS[area], collectedAt: dates[0] || null,
      categories: [{ id: "all", label: "All", items: all, collectedAt: dates[0] || null,
        unavailable: categories.some(({ unavailable }) => unavailable) }, ...categories] };
  }
  await Promise.all(AREAS.map((area) => db.set(`${KEY}:${area}`, feeds[area], { ex: TTL_SECONDS })));
  return { feeds, summary: { feeds: results.filter(({ category }) => !category.unavailable).length,
    attemptedFeeds: results.length, totalItems: results.reduce((sum, { category }) => sum + category.items.length, 0) } };
}
