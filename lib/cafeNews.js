import { throwIfPersistentStorage } from "./storagePolicy.js";
import { createHash, randomUUID } from "node:crypto";
import { getRedis } from "./redis.js";
import { GOOGLE_TRENDS_AREAS, GOOGLE_TRENDS_CATEGORIES } from "./googleTrends.js";
import { getTrialNewsFeeds, googleNewsFeedUrl, parseNewsRss } from "./googleNewsFeeds.js";

export const CAFE_NEWS_FRESH_MS = 10 * 60 * 1000;
const CACHE_SECONDS = 24 * 3600;
const RETRY_MS = 60_000;
const REFRESH_BUDGET_MS = 14_000;
const PREFIX = "cafe:app-news:v1";
const AREAS = GOOGLE_TRENDS_AREAS.filter(({ trendingSupported }) => trendingSupported !== false);
const CATEGORIES = GOOGLE_TRENDS_CATEGORIES;

export class CafeNewsUnavailable extends Error {
  constructor() { super("News temporarily unavailable"); this.name = "CafeNewsUnavailable"; }
}

function validate({ area = "us", category = "all", limit = 10 } = {}) {
  if (!AREAS.some(({ id }) => id === area) || !CATEGORIES.some(({ id }) => id === category)) throw new RangeError("Invalid area or category");
  if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError("Invalid limit");
  return { area, category, limit: Math.min(limit, 20) };
}

export function parseCafeNewsRequest(url) {
  const params = new URL(url).searchParams;
  for (const key of params.keys()) {
    if (!["area", "category", "cat", "limit"].includes(key) || params.getAll(key).length > 1) throw new RangeError("Invalid query parameter");
  }
  if (params.has("category") && params.has("cat") && params.get("category") !== params.get("cat")) throw new RangeError("Conflicting categories");
  const rawLimit = params.get("limit");
  if (rawLimit !== null && !/^\d+$/.test(rawLimit)) throw new RangeError("Invalid limit");
  return validate({ area: params.get("area") ?? "us", category: params.get("category") ?? params.get("cat") ?? "all",
    limit: rawLimit === null ? 10 : Number(rawLimit) });
}

function decode(value) {
  try { return typeof value === "string" ? JSON.parse(value) : value; }
  catch { return null; }
}
function timestamp(value, at) {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= at ? parsed : null;
}
function cleanItems(input) {
  const seen = new Set();
  const items = [];
  for (const item of Array.isArray(input) ? input : []) {
    const title = typeof item?.title === "string" ? item.title.trim().slice(0, 500) : "";
    let url;
    const rawUrl = item?.url || item?.link;
    if (typeof rawUrl !== "string" || rawUrl.length > 2000) continue;
    try { url = new URL(rawUrl); } catch { continue; }
    if (!title || url.protocol !== "https:" || url.username || url.password || seen.has(url.href)) continue;
    seen.add(url.href);
    const published = Date.parse(item.publishedAt || item.pubDate);
    items.push({ id: createHash("sha256").update(url.href).digest("hex").slice(0, 24), title, url: url.href,
      source: typeof item.source === "string" ? item.source.slice(0, 150) : "",
      publishedAt: Number.isFinite(published) ? new Date(published).toISOString() : null });
  }
  return items.sort((a, b) => (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0)).slice(0, 20);
}
function entryFrom(value, area, category, at) {
  const collected = value && timestamp(value.collectedAt, at);
  if (!value || collected === null) return null;
  if (value.area && value.area !== area || value.category && value.category !== category) return null;
  const items = cleanItems(value.items);
  return items.length ? { area, category, collectedAt: new Date(collected).toISOString(), items,
    stale: value.stale === true || value.unavailable === true, refreshAfterAt: Number(value.refreshAfterAt) || 0 } : null;
}
function fresh(entry, at) { return entry && !entry.stale && at - Date.parse(entry.collectedAt) < CAFE_NEWS_FRESH_MS; }
function publicResult(entry, limit) {
  const location = AREAS.find(({ id }) => id === entry.area);
  const category = CATEGORIES.find(({ id }) => id === entry.category);
  const topics = entry.area === "us" ? "US edition" : `${entry.area === "international" ? "International" : location.label} topics · US edition`;
  return { area: entry.area, category: entry.category, label: `Google News · ${topics}, English · ${category.label}`,
    collectedAt: entry.collectedAt, items: entry.items.slice(0, limit), stale: entry.stale === true };
}

// One service owns the local deduplication and a global four-source limit.
// Redis provides shared cache/locks across serverless processes. Reading this
// API never starts, extends, or otherwise writes the bounded trial.
export function createCafeNewsService({ redis, fetchImpl = (...args) => fetch(...args),
  getTrialFeeds = getTrialNewsFeeds, now = Date.now, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  const inFlight = new Map();
  let active = 0;
  const queue = [];
  async function limited(work) {
    if (active >= 4) await new Promise((resolve) => queue.push(resolve));
    else active++;
    try { return await work(); }
    finally { if (queue.length) queue.shift()(); else active--; }
  }
  async function write(db, key, entry) {
    // Canonical storage must confirm the shared write before returning data.
    await db.set(key, entry, { ex: CACHE_SECONDS }).catch((error) => { throwIfPersistentStorage(error); });
    return entry;
  }
  async function refresh(area, category) {
    const db = redis || getRedis();
    const key = `${PREFIX}:${area}:${category}`;
    const lockKey = `${key}:lock`;
    const at = now();
    const [cachedResult, trialResult] = await Promise.allSettled([
      db.get(key), getTrialFeeds({ redis: db, area })
    ]);
    for (const result of [cachedResult, trialResult]) if (result.status === "rejected") throwIfPersistentStorage(result.reason);
    const rawCached = cachedResult.status === "fulfilled" ? decode(cachedResult.value) : null;
    const cached = entryFrom(rawCached, area, category, at);
    const trialCategory = trialResult.status === "fulfilled"
      ? trialResult.value?.[area]?.categories?.find(({ id }) => id === category) : null;
    const trial = entryFrom(trialCategory, area, category, at);
    const candidates = [cached, trial].filter(Boolean).sort((a, b) => Date.parse(b.collectedAt) - Date.parse(a.collectedAt));
    const recent = candidates.find((entry) => fresh(entry, at));
    if (recent) {
      if (recent === trial) await write(db, key, recent);
      return recent;
    }
    const fallback = candidates[0] || null;
    if (rawCached?.refreshAfterAt > at) {
      if (fallback) return { ...fallback, stale: true };
      throw new CafeNewsUnavailable();
    }
    const token = randomUUID();
    let locked;
    try { locked = await db.set(lockKey, token, { nx: true, ex: 20 }); }
    catch (error) { throwIfPersistentStorage(error); if (fallback) return { ...fallback, stale: true }; throw error; }
    if (!locked) {
      if (fallback) return { ...fallback, stale: true };
      for (let attempt = 0; attempt < 3; attempt++) {
        await sleep(500);
        const other = entryFrom(decode(await db.get(key)), area, category, now());
        if (other) return { ...other, stale: !fresh(other, now()) };
      }
      throw new CafeNewsUnavailable();
    }
    try {
      // Another process may have completed between our read and lock claim.
      const shared = entryFrom(decode(await db.get(key)), area, category, now());
      if (fresh(shared, now())) return shared;
      const deadlineAt = now() + REFRESH_BUDGET_MS;
      const categories = category === "all" ? CATEGORIES.filter(({ id }) => id !== "all")
        : CATEGORIES.filter(({ id }) => id === category);
      const sources = await Promise.allSettled(categories.map(({ id }) => limited(async () => {
        const remaining = deadlineAt - now();
        if (remaining <= 0) throw new CafeNewsUnavailable();
        const response = await fetchImpl(googleNewsFeedUrl(area, id), {
          cache: "no-store", signal: AbortSignal.timeout(Math.max(1, Math.min(6000, remaining))),
          headers: { Accept: "application/rss+xml, application/xml;q=0.9", "User-Agent": "DinellisCafe/1.0 AppNews" }
        });
        if (!response.ok) throw new CafeNewsUnavailable();
        const items = parseNewsRss(await response.text());
        if (!items.length) throw new CafeNewsUnavailable();
        return { items, collectedAt: new Date(now()).toISOString() };
      })));
      const successes = sources.filter(({ status }) => status === "fulfilled").map(({ value }) => value);
      const partial = successes.length !== categories.length;
      if (partial && fallback) return await write(db, key, { ...fallback, stale: true, refreshAfterAt: now() + RETRY_MS });
      if (!successes.length) {
        await db.set(key, { area, category, collectedAt: null, items: [], stale: true, refreshAfterAt: now() + RETRY_MS }, { ex: RETRY_MS / 1000 });
        throw new CafeNewsUnavailable();
      }
      const collectedAt = successes.map(({ collectedAt }) => collectedAt).sort()[0];
      return await write(db, key, { area, category, collectedAt, items: cleanItems(successes.flatMap(({ items }) => items)),
        stale: partial, refreshAfterAt: partial ? now() + RETRY_MS : Date.parse(collectedAt) + CAFE_NEWS_FRESH_MS });
    } finally {
      await db.eval("if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0", [lockKey], [token]).catch((error) => { throwIfPersistentStorage(error); });
    }
  }
  return {
    async getNews(options = {}) {
      const { area, category, limit } = validate(options);
      const key = `${area}:${category}`;
      if (!inFlight.has(key)) {
        inFlight.set(key, refresh(area, category).finally(() => inFlight.delete(key)));
      }
      return publicResult(await inFlight.get(key), limit);
    }
  };
}

export const cafeNewsService = createCafeNewsService();
