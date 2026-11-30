import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseGoogleTrendsHtml, groupGoogleTrends } from "../lib/googleTrends.js";

const row = (title, volume, categories, region = "US") =>
  [title, null, region, [1796001600], null, null, volume, null, 200, [title], categories];
const html = (rows) => `<script>AF_initDataCallback({key: 'ds:0', hash: '2', data:${JSON.stringify([null, rows])}, sideChannel: {}});</script>`;
const trends = parseGoogleTrendsHtml(html([
  row("Computer launch", 5000, [18]), row("Final game", 200000, [17]),
  row("computer launch", 5000, [18]), row("French-only result", 900000, [17], "FR"),
  row("Central bank decision", 10000, [3, 14]), row("New film", 1000, [4]),
  row("New game", 3000, [6]), row("Beauty & fashion", 500, [2]),
  row("Invalid volume", "1000", [17]), null
]));
assert.equal(trends.length, 6, "US-only, deduplicated, validated trends");
assert.equal(trends[0].title, "Final game");
assert.equal(trends[0].startedAt, "2026-11-30T01:20:00.000Z");
assert.equal(trends[0].endedAt, null);
const grouped = groupGoogleTrends(trends, "2026-11-30T15:00:00.000Z");
assert.deepEqual(grouped.categories.map((c) => c.id), ["all", "news", "sports", "tech", "finance", "entertainment", "lifestyle"]);
assert.equal(grouped.categories.find((c) => c.id === "finance").trends[0].title, "Central bank decision");
assert.equal(grouped.categories.find((c) => c.id === "news").trends[0].title, "Central bank decision");
assert.equal(grouped.categories.find((c) => c.id === "entertainment").total, 2);
assert.equal(grouped.categories.find((c) => c.id === "tech").total, 1, "Do not pad short categories");
assert.equal(grouped.categories.find((c) => c.id === "lifestyle").trends[0].title, "Beauty & fashion");
const large = parseGoogleTrendsHtml(html(Array.from({ length: 65 }, (_, n) => row(`Sport ${n}`, n + 1, [17]))));
const capped = groupGoogleTrends(large, grouped.collectedAt).categories.find((c) => c.id === "sports");
assert.equal(capped.total, 65);
assert.equal(capped.trends.length, 50);
assert.equal(capped.trends[0].volume, 65);
for (const source of ["<html>Consent or unavailable</html>", html([]), html([row("FR", 100, [17], "FR")]),
  "AF_initDataCallback({key: 'ds:0', hash: '2', data:window.alert(1), sideChannel: {}})"]) {
  assert.throws(() => parseGoogleTrendsHtml(source), "Reject missing, empty, invalid or executable data");
}

const originalFetch = globalThis.fetch;
try {
  let fetches = 0;
  globalThis.fetch = async () => {
    fetches++;
    return new Response(html([row("Cached source", 10000, [18])]), { status: 200 });
  };
  const route = await import("../app/api/google-trends/route.js?success");
  const responses = await Promise.all([route.GET(), route.GET()]);
  assert.equal(fetches, 1, "Concurrent readers share a single upstream request");
  assert.equal(responses[0].status, 200);
  assert.equal((await responses[1].json()).categories[3].total, 1);
  await route.GET();
  assert.equal(fetches, 1, "Warm requests use the ten-minute cache");

  globalThis.fetch = async () => new Response("Rate limited", { status: 429 });
  const unavailable = await import("../app/api/google-trends/route.js?unavailable");
  const failure = await unavailable.GET();
  assert.equal(failure.status, 503);
  assert.equal(failure.headers.get("cache-control"), "no-store");
} finally {
  globalThis.fetch = originalFetch;
}

if (process.argv[2]) {
  const live = parseGoogleTrendsHtml(await readFile(process.argv[2], "utf8"));
  const result = groupGoogleTrends(live, new Date().toISOString());
  console.log(JSON.stringify({ liveSourceRows: live.length, categories: result.categories.map(({ id, total, trends }) => ({ id, available: total, shown: trends.length })) }));
}
console.log("Google Trends parser, category limits, cache and source failure checks passed.");
