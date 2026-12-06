import assert from "node:assert/strict";
import { collectGoogleNewsFeeds, parseNewsRss } from "../lib/googleNewsFeeds.js";
import { collectGoogleTrendsSnapshots } from "../lib/googleTrendsSource.js";

const rss = (suffix = "") => `<rss version="2.0"><channel>
<item><title><![CDATA[Earlier &amp; real ${suffix}]]></title><link>https://example.com/earlier${suffix}</link><source url="https://example.com">The Source</source><pubDate>Mon, 30 Nov 2026 12:00:00 GMT</pubDate></item>
<item><title>Latest &#x1F4F0;</title><link>https://example.com/latest${suffix}</link><source>News &amp; Co</source><pubDate>Mon, 30 Nov 2026 13:00:00 GMT</pubDate></item>
<item><title>Duplicate</title><link>https://example.com/latest${suffix}</link></item>
<item><title>Unsafe</title><link>javascript:alert(1)</link></item>
<item><title>Credential URL</title><link>https://user:password@example.com/</link></item>
<item><title>Unknown publication</title><link>https://example.com/unknown${suffix}</link><pubDate>bad</pubDate></item>
</channel></rss>`;
const parsed = parseNewsRss(rss());
assert.equal(parsed.length, 3);
assert.equal(parsed[0].title, "Latest 📰");
assert.equal(parsed[0].source, "News & Co");
assert.equal(parsed[1].title, "Earlier & real");
assert.equal(parsed[2].pubDate, null, "Never invent a publication timestamp");
assert.throws(() => parseNewsRss("<html>Rate limited</html>"));
assert.equal(parseNewsRss(rss(), 1).length, 1);

const db = new Map();
const redis = { get: async (key) => db.get(key), set: async (key, value) => { db.set(key, structuredClone(value)); return "OK"; } };
const originalFetch = globalThis.fetch;
let active = 0;
let maximum = 0;
let count = 0;
const events = [];
try {
  globalThis.fetch = async (url) => {
    count++; active++; maximum = Math.max(maximum, active);
    await new Promise((resolve) => setTimeout(resolve, 1)); active--;
    return new Response(rss(encodeURIComponent(new URL(url).pathname + new URL(url).search)));
  };
  const first = await collectGoogleNewsFeeds({ redis, onFetch: (event) => events.push(event) });
  assert.equal(count, 24, "Six category feeds for each of four supported views");
  assert.equal(events.length, 24);
  assert.ok(events.every(({ ok, responseBytes }) => ok && responseBytes > 0));
  assert.ok(maximum <= 4);
  assert.equal(first.summary.feeds, 24);
  assert.equal(first.feeds["los-angeles"], undefined, "No fake metro collection");
  assert.equal(first.feeds["new-york-city"], undefined, "No fake NYC metro collection");
  for (const area of ["us", "new-york", "california", "international"]) {
    assert.equal(first.feeds[area].categories.length, 7);
    assert.match(first.feeds[area].label, /US edition|US edition, English/);
    assert.equal(first.feeds[area].categories[0].id, "all");
    assert.deepEqual(first.feeds[area].categories.map(({ id }) => id), ["all", "news", "finance", "tech", "lifestyle", "entertainment", "sports"]);
  }
  const previous = first.feeds.us.categories.find(({ id }) => id === "tech");
  count = 0;
  globalThis.fetch = async () => { count++; return new Response("Rate limited", { status: 429 }); };
  const failed = await collectGoogleNewsFeeds({ redis, retryDelayMs: 1 });
  assert.equal(count, 48, "A persistent rate limit gets exactly one retry per feed");
  const kept = failed.feeds.us.categories.find(({ id }) => id === "tech");
  assert.deepEqual(kept.items, previous.items);
  assert.equal(kept.collectedAt, previous.collectedAt, "Failed refresh does not relabel old stories as fresh");
  assert.equal(kept.unavailable, true);
  assert.equal(failed.summary.feeds, 0);
  // A brief rate limit or dropped connection is retried once and recovers;
  // every attempt stays visible in the recorded source metrics.
  count = 0; events.length = 0;
  const flaky = new Set();
  globalThis.fetch = async (url) => {
    count++;
    const key = String(url);
    if (/TECHNOLOGY|technology/.test(key) && !flaky.has(key)) {
      flaky.add(key);
      if (flaky.size % 2) return new Response("Slow down", { status: 429, headers: { "retry-after": "0" } });
      throw new TypeError("fetch failed");
    }
    return new Response(rss(encodeURIComponent(new URL(url).pathname + new URL(url).search)));
  };
  const recovered = await collectGoogleNewsFeeds({ redis, retryDelayMs: 1, onFetch: (event) => events.push(event) });
  assert.equal(recovered.summary.feeds, 24, "Transient failures recover on retry");
  assert.equal(count, 28); assert.equal(events.length, 28);
  assert.equal(events.filter(({ ok }) => !ok).length, 4);
  assert.deepEqual(events.filter(({ ok }) => !ok).map(({ status }) => status).sort(), [0, 0, 429, 429]);
  assert.equal(recovered.feeds.us.categories.find(({ id }) => id === "tech").unavailable, false);
  count = 0;
  globalThis.fetch = async () => { count++; return new Response("Not found", { status: 404 }); };
  await collectGoogleNewsFeeds({ redis, retryDelayMs: 1 });
  assert.equal(count, 24, "Permanent errors are not retried");
  count = 0;
  globalThis.fetch = async () => { count++; return new Response("Rate limited", { status: 429 }); };
  await collectGoogleNewsFeeds({ redis, retryDelayMs: 1, deadlineAt: Date.now() + 3000 });
  assert.equal(count, 24, "No retry that could overrun the collection deadline");
  count = 0;
  globalThis.fetch = async () => { count++; throw new Error("Expired trial must not fetch"); };
  await collectGoogleNewsFeeds({ redis, deadlineAt: Date.now() - 1 });
  assert.equal(count, 0);

  // A collection shares US with the international sample and records each
  // actual HTTP response once, even when three views use the same source.
  active = 0; maximum = 0; count = 0; events.length = 0;
  globalThis.fetch = async (url) => {
    count++; active++; maximum = Math.max(maximum, active);
    await new Promise((resolve) => setTimeout(resolve, 1)); active--;
    const geo = new URL(url).searchParams.get("geo");
    const row = ["Shared", null, geo, [1796001600], null, null, 100, null, 200, ["Shared"], [18]];
    return new Response(`<script>AF_initDataCallback({key:'ds:0',hash:'2',data:${JSON.stringify([null, [row]])},sideChannel:{}});</script>`);
  };
  const snapshots = await collectGoogleTrendsSnapshots({ onFetch: (event) => events.push(event) });
  assert.equal(count, 22);
  assert.equal(events.length, 22);
  assert.equal(snapshots["los-angeles"], undefined);
  assert.equal(snapshots["new-york-city"], undefined);
  assert.equal(snapshots.california.result.geo, "US-CA");
  assert.ok(maximum <= 4);
  assert.equal(snapshots.international.result.coverage.included.length, 20);
  // Every area is collected together, so each trend lists the areas where the
  // same search is trending ("In 4 zones" on the site).
  assert.deepEqual(snapshots["new-york"].result.categories[0].trends[0].zones, ["new-york", "california", "us", "international"]);
  assert.deepEqual(snapshots.international.result.categories[0].trends[0].zones, ["new-york", "california", "us", "international"]);
  count = 0;
  await collectGoogleTrendsSnapshots({ deadlineAt: Date.now() - 1 });
  assert.equal(count, 0);
} finally { globalThis.fetch = originalFetch; }
console.log("News RSS validation, shared collection, source metrics, bounded concurrency and expired deadlines passed.");
