import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createCafeNewsService, parseCafeNewsRequest, CafeNewsUnavailable, CAFE_NEWS_FRESH_MS } from "../lib/cafeNews.js";
import { GOOGLE_TRENDS_AREAS, GOOGLE_TRENDS_CATEGORIES } from "../lib/googleTrends.js";
import { googleNewsFeedUrl } from "../lib/googleNewsFeeds.js";

const initial = Date.parse("2026-11-30T15:00:00Z");
const cacheKey = (area = "us", category = "tech") => `cafe:app-news:v1:${area}:${category}`;
const iso = (at) => new Date(at).toISOString();
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function memoryRedis(now) {
  const entries = new Map();
  const writes = [];
  const redis = {
    entries, writes,
    async get(key) {
      const value = entries.get(key);
      if (!value || value.expiresAt <= now()) { entries.delete(key); return null; }
      return structuredClone(value.value);
    },
    async set(key, value, options = {}) {
      if (options.nx && await redis.get(key)) return null;
      writes.push({ key, value: structuredClone(value), options });
      entries.set(key, { value: structuredClone(value), expiresAt: now() + (options.ex || 86400) * 1000 });
      return "OK";
    },
    async eval(script, [key], [token]) {
      assert.match(script, /redis.call\('GET', KEYS\[1\]\) == ARGV\[1\]/);
      if (await redis.get(key) === token) { entries.delete(key); return 1; }
      return 0;
    }
  };
  return redis;
}
const rss = (suffix = "one", count = 3) => `<rss><channel>${Array.from({ length: count }, (_, i) =>
  `<item><title><![CDATA[Headline ${i} &amp; ${suffix}]]></title><link>https://example.com/${encodeURIComponent(suffix)}/${i}</link><source>Source</source>${i === 0 ? "" : `<pubDate>${new Date(initial - i * 60000).toUTCString()}</pubDate>`}</item>`).join("")}</channel></rss>`;
const stored = (at, extra = {}) => ({ area: "us", category: "tech", collectedAt: iso(at),
  items: [{ title: "Stored headline", link: "https://example.com/stored", source: "Stored source", pubDate: null }], ...extra });
const tests = [];
async function test(name, task) {
  try { await task(); tests.push({ name, ok: true }); }
  catch (error) { tests.push({ name, ok: false, error: error.stack }); }
}

await test("only 28 known area/category combinations exist; limits and removed areas are validated", async () => {
  let combinations = 0;
  for (const { id: area } of GOOGLE_TRENDS_AREAS) for (const { id: category } of GOOGLE_TRENDS_CATEGORIES) {
    assert.deepEqual(parseCafeNewsRequest(`https://example.invalid/api/cafe-news?area=${area}&category=${category}&limit=99`), { area, category, limit: 20 });
    combinations++;
  }
  assert.equal(combinations, 28);
  assert.deepEqual(parseCafeNewsRequest("https://example.invalid/api/cafe-news?cat=finance&limit=1"), { area: "us", category: "finance", limit: 1 });
  assert.deepEqual(parseCafeNewsRequest("https://example.invalid/api/cafe-news"), { area: "us", category: "all", limit: 10 });
  for (const query of ["area=los-angeles", "area=new-york-city", "area=anything", "category=unknown", "q=free-search", "limit=0", "limit=-1", "limit=1.5", "limit=abc", "area=us&area=us", "cat=tech&category=news"]) {
    assert.throws(() => parseCafeNewsRequest(`https://example.invalid/api/cafe-news?${query}`), RangeError, query);
  }
  assert.throws(() => googleNewsFeedUrl("los-angeles", "tech"), RangeError);
  assert.throws(() => googleNewsFeedUrl("new-york-city", "tech"), RangeError);
  assert.throws(() => googleNewsFeedUrl("us", "all"), RangeError);
});

await test("fresh trial RSS is reused without requests, preserves dates, and caches the full bounded result", async () => {
  const now = () => initial; const redis = memoryRedis(now); let requests = 0;
  const collectedAt = iso(initial - 300000);
  const items = Array.from({ length: 30 }, (_, i) => ({ title: `Cached ${i}`, link: `https://example.com/cached/${i}`, source: "Cached", pubDate: null }));
  const service = createCafeNewsService({ redis, now, fetchImpl: async () => { requests++; throw new Error("Should use trial cache"); },
    getTrialFeeds: async ({ area }) => ({ [area]: { categories: [{ id: "tech", collectedAt, items, unavailable: false }] } }) });
  const small = await service.getNews({ category: "tech", limit: 1 });
  const large = await service.getNews({ category: "tech", limit: 100 });
  assert.equal(requests, 0); assert.equal(small.collectedAt, collectedAt); assert.equal(small.stale, false);
  assert.equal(small.items.length, 1); assert.equal(large.items.length, 20);
  assert.equal(small.items[0].publishedAt, null); assert.match(small.items[0].id, /^[a-f0-9]{24}$/);
  assert.equal(small.items[0].id, large.items[0].id);
  assert.equal(redis.writes.find(({ key }) => key === cacheKey()).options.ex, 86400);
  assert.ok(redis.writes.every(({ key }) => key.startsWith("cafe:app-news:v1:")), "App reads never write trial state");
});

await test("parallel readers of one category share one refresh and its cache ignores limit", async () => {
  const now = () => initial; const redis = memoryRedis(now); let requests = 0;
  const service = createCafeNewsService({ redis, now, getTrialFeeds: async () => ({}), fetchImpl: async (url) => {
    requests++; assert.equal(url, googleNewsFeedUrl("california", "tech")); await wait(5); return new Response(rss("California", 30));
  } });
  const values = await Promise.all(Array.from({ length: 12 }, (_, i) => service.getNews({ area: "california", category: "tech", limit: i + 1 })));
  assert.equal(requests, 1); assert.deepEqual(values.map(({ items }) => items.length), Array.from({ length: 12 }, (_, i) => i + 1));
  const later = await service.getNews({ area: "california", category: "tech", limit: 20 });
  assert.equal(requests, 1); assert.equal(later.items.length, 20); assert.equal(later.collectedAt, iso(initial));
  assert.match(later.label, /California topics.*US edition/);
});

await test("separate server instances share a Redis refresh lock", async () => {
  const now = () => initial; const redis = memoryRedis(now); let requests = 0;
  let started; const began = new Promise((resolve) => { started = resolve; });
  const fetchImpl = async () => { requests++; started(); await wait(10); return new Response(rss()); };
  const firstService = createCafeNewsService({ redis, now, fetchImpl, getTrialFeeds: async () => ({}) });
  const first = firstService.getNews({ category: "tech" });
  await began;
  const secondService = createCafeNewsService({ redis, now, fetchImpl, getTrialFeeds: async () => ({}), sleep: async () => { await first; } });
  const second = secondService.getNews({ category: "tech" });
  assert.deepEqual(await second, await first); assert.equal(requests, 1);
  assert.ok(redis.writes.some(({ key, options }) => key.endsWith(":lock") && options.nx && options.ex === 20));
});

await test("All combines six actual category feeds, deduplicates and limits all concurrent sources to four", async () => {
  const now = () => initial; const redis = memoryRedis(now); let active = 0; let maximum = 0; const urls = [];
  const service = createCafeNewsService({ redis, now, getTrialFeeds: async () => ({}), fetchImpl: async (url) => {
    urls.push(url); active++; maximum = Math.max(maximum, active); await wait(1); active--;
    return new Response(rss("same-articles"));
  } });
  const requests = GOOGLE_TRENDS_AREAS.flatMap(({ id: area }) => GOOGLE_TRENDS_CATEGORIES.map(({ id: category }) => service.getNews({ area, category })));
  const values = await Promise.all(requests);
  assert.ok(maximum <= 4); assert.ok(maximum > 1);
  assert.equal(urls.length, 48, "Four All combinations fetch six sources; 24 individual combinations fetch one source");
  assert.ok(urls.every((url) => url.startsWith("https://news.google.com/rss/")));
  for (const value of values.filter(({ category }) => category === "all")) {
    assert.equal(value.items.length, 3); assert.equal(value.stale, false); assert.equal(value.collectedAt, iso(initial));
    assert.equal(value.items.at(-1).publishedAt, null);
  }
  assert.equal(redis.writes.filter(({ key }) => !key.endsWith(":lock")).length, 28);
});

await test("expired and unavailable trial data refresh only the requested source, even after the trial ends", async () => {
  let at = initial; const now = () => at; const redis = memoryRedis(now); let requests = 0;
  const oldCollectedAt = iso(initial - CAFE_NEWS_FRESH_MS);
  const service = createCafeNewsService({ redis, now, getTrialFeeds: async () => ({ us: { categories: [{ ...stored(initial - CAFE_NEWS_FRESH_MS), id: "tech" }] } }),
    fetchImpl: async () => { requests++; return new Response(rss()); } });
  assert.equal((await service.getNews({ category: "tech" })).collectedAt, iso(at));
  assert.equal(requests, 1);
  at += 2 * 86400000;
  assert.equal((await service.getNews({ category: "tech" })).collectedAt, iso(at));
  assert.equal(requests, 2); assert.notEqual(iso(at), oldCollectedAt);
  assert.ok(redis.writes.every(({ key }) => !key.includes("trends-trial")));
});

await test("source failures serve truthful stale data with a bounded retry and no fabricated collection time", async () => {
  let at = initial; const now = () => at; const redis = memoryRedis(now); let requests = 0;
  const old = stored(initial - 2 * CAFE_NEWS_FRESH_MS);
  await redis.set(cacheKey(), old, { ex: 86400 });
  const service = createCafeNewsService({ redis, now, getTrialFeeds: async () => ({}), fetchImpl: async () => { requests++; return new Response("Rate limited token=private", { status: 429 }); } });
  const result = await service.getNews({ category: "tech" });
  assert.equal(result.stale, true); assert.equal(result.collectedAt, old.collectedAt); assert.equal(requests, 1);
  assert.equal(result.items[0].publishedAt, null); assert.ok(!JSON.stringify(result).includes("private"));
  await service.getNews({ category: "tech" }); assert.equal(requests, 1);
  at += 60001;
  await service.getNews({ category: "tech" }); assert.equal(requests, 2);
});

await test("partial All output is marked stale; empty failures are retried without inventing headlines", async () => {
  const now = () => initial; const redis = memoryRedis(now); let calls = 0;
  const service = createCafeNewsService({ redis, now, getTrialFeeds: async () => ({}), fetchImpl: async (url) => {
    calls++; return url === googleNewsFeedUrl("us", "tech") ? new Response(rss()) : new Response("<html>Unavailable</html>");
  } });
  const partial = await service.getNews();
  assert.equal(partial.stale, true); assert.equal(partial.collectedAt, iso(initial)); assert.equal(partial.items.length, 3); assert.equal(calls, 6);
  await service.getNews(); assert.equal(calls, 6);
  const failed = createCafeNewsService({ redis, now, getTrialFeeds: async () => ({}), fetchImpl: async () => { calls++; throw new Error("secret"); } });
  await assert.rejects(failed.getNews({ category: "finance" }), CafeNewsUnavailable);
  const count = calls;
  await assert.rejects(failed.getNews({ category: "finance" }), CafeNewsUnavailable);
  assert.equal(calls, count, "A negative cache limits repeated failures");
});

await test("future, malformed and unsafe cached data cannot be labelled fresh", async () => {
  const now = () => initial; const redis = memoryRedis(now); let calls = 0;
  await redis.set(cacheKey(), "malformed json", { ex: 86400 });
  const service = createCafeNewsService({ redis, now, getTrialFeeds: async () => ({ us: { categories: [{ id: "tech", ...stored(initial + 60000),
    items: [{ title: "Unsafe", link: "javascript:alert(1)" }] }] } }), fetchImpl: async () => { calls++; return new Response(rss()); } });
  const value = await service.getNews({ category: "tech" });
  assert.equal(calls, 1); assert.equal(value.collectedAt, iso(initial));
  assert.ok(value.items.every(({ url }) => url.startsWith("https://")));
});

await test("the public route bounds queries and returns sanitized errors with no activation action", async () => {
  let source = await fs.readFile(new URL("../app/api/cafe-news/route.js", import.meta.url), "utf8");
  source = source.replace(/^import [^\n]+;\r?\n/gm, "").replace(/\bexport /g, "");
  let calls = 0;
  const service = { getNews: async ({ area, category, limit }) => {
    calls++; if (category === "sports") throw new Error("Bearer private credential");
    return { area, category, label: "News", collectedAt: iso(Date.now()), items: [], stale: false, limit };
  } };
  const get = new Function("cafeNewsService", "parseCafeNewsRequest", "CAFE_NEWS_FRESH_MS", `${source}\nreturn GET;`)(service, parseCafeNewsRequest, CAFE_NEWS_FRESH_MS);
  const good = await get(new Request("https://example.invalid/api/cafe-news?cat=tech&limit=99"));
  assert.equal(good.status, 200); assert.equal((await good.json()).limit, 20); assert.match(good.headers.get("cache-control"), /s-maxage=/);
  for (const area of ["los-angeles", "new-york-city"]) assert.equal((await get(new Request(`https://example.invalid/api/cafe-news?area=${area}`))).status, 400);
  const unavailable = await get(new Request("https://example.invalid/api/cafe-news?category=sports"));
  assert.equal(unavailable.status, 503); assert.equal(unavailable.headers.get("cache-control"), "no-store");
  assert.ok(!JSON.stringify(await unavailable.json()).includes("private"));
  assert.equal(calls, 2, "Invalid requests never reach the source service");
});

for (const result of tests) console.log(`${result.ok ? "PASS" : "FAIL"} ${result.name}${result.error ? `\n${result.error}` : ""}`);
if (tests.some(({ ok }) => !ok)) process.exitCode = 1;
else console.log(`\n${tests.length} cafe news tests passed.`);
