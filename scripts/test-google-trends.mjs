import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import {
  parseGoogleTrendsHtml, normalizeTrendTitle, aggregateInternationalTrends,
  internationalCoverage, sufficientInternationalCoverage, groupGoogleTrends,
  INTERNATIONAL_COUNTRIES, GOOGLE_TRENDS_AREAS, GOOGLE_TRENDS_QUERY_LIMIT
} from "../lib/googleTrends.js";

const row = (title, volume, categories, region = "US") =>
  [title, null, region, [1796001600], null, null, volume, null, 200, [title], categories];
const html = (rows) => `<script>AF_initDataCallback({key: 'ds:0', hash: '2', data:${JSON.stringify([null, rows])}, sideChannel: {}});</script>`;
const parsed = (title, volume, categories, geo = "US") => parseGoogleTrendsHtml(html([row(title, volume, categories, geo)]), geo)[0];
const request = (area) => new Request(`https://www.dinelliscafe.com/api/google-trends?area=${encodeURIComponent(area)}`);
// Exercise live-source collection after an explicit healthy-store cache miss.
// Canonical storage outages have their own actual-PG tests and never fall back.
const freshRoute = async (name) => {
  const routeURL = new URL('../app/api/google-trends/route.js', import.meta.url);
  const source = (await readFile(routeURL, 'utf8'))
    .replace(/import \{ getTrialAreaSnapshot \} from [^;]+;/, 'const getTrialAreaSnapshot = async () => null;')
    .replace(/from "(\.[^"]+)"/g, (_, relative) => 'from ' + JSON.stringify(new URL(relative, routeURL).href));
  return import('data:text/javascript;base64,' + Buffer.from(source + '\n// fixture ' + name).toString('base64'));
};
const maxAge = (response) => Number(response.headers.get("cache-control")?.match(/s-maxage=(\d+)/)?.[1]);

// The source may silently fall back to a default country. Never present that
// country's data under the requested New York or international-country label.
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
const ny = parseGoogleTrendsHtml(html([row("Local NY", 500, [17], "US-NY"), row("US fallback", 999999, [17])]), "US-NY");
assert.deepEqual(ny.map(({ title }) => title), ["Local NY"]);
assert.throws(() => parseGoogleTrendsHtml(html([row("US fallback", 1000, [17])]), "US-NY"));
assert.throws(() => parseGoogleTrendsHtml(html([row("NY only", 1000, [17], "US-NY")])));
for (const [geo, title] of [["JP", "高橋洋子"], ["EG", "الطقس غدًا"]]) {
  assert.equal(parseGoogleTrendsHtml(html([row(title, 1000, [4], geo)]), geo)[0].title, title, "Preserve original scripts");
}
assert.equal(normalizeTrendTitle("  ＣＡＦＥ́　 Launch \n"), normalizeTrendTitle("café launch"));

// Each trend keeps the searches Google grouped into it, in Google's order:
// trimmed, deduplicated, without the title, invalid values or control characters.
const searches = parseGoogleTrendsHtml(html([["Epic Games", null, "US", [1796001600], null, null, 500000, null, 200,
  ["epic games", " Fortnite ", "is  fortnite down", "FORTNITE", 42, null, "bad\u0007value", "",
    ...Array.from({ length: 20 }, (_, index) => `fortnite ${index}`)], [6]]]))[0];
assert.deepEqual(searches.queries.slice(0, 3), ["Fortnite", "is fortnite down", "fortnite 0"]);
assert.equal(searches.queries.length, GOOGLE_TRENDS_QUERY_LIMIT);
assert.deepEqual(parsed("Only its title", 100, [17]).queries, [], "A trend made of its own title adds no searches");
assert.deepEqual(parseGoogleTrendsHtml(html([["No list", null, "US", [1796001600], null, null, 100, null, 200, null, [17]]]))[0].queries, []);
const combined = aggregateInternationalTrends([
  { country: INTERNATIONAL_COUNTRIES[0], trends: [{ title: "Shared", volume: 10, categoryIds: [17], queries: ["a game", "b game"] }] },
  { country: INTERNATIONAL_COUNTRIES[5], trends: [{ title: "shared", volume: 5, categoryIds: [17], queries: ["B game", "c jeu", "SHARED"] }] },
  { country: INTERNATIONAL_COUNTRIES[6], trends: [{ title: "Shared", volume: 5, categoryIds: [17] }] }
]);
assert.deepEqual(combined[0].queries, ["a game", "b game", "c jeu"], "International merges each country's searches once");

const grouped = groupGoogleTrends(trends, "2026-11-30T15:00:00.000Z");
assert.deepEqual(grouped.categories.map((c) => c.id), ["all", "news", "finance", "tech", "entertainment", "lifestyle", "sports"]);
assert.equal(grouped.categories.find((c) => c.id === "finance").trends[0].title, "Central bank decision");
assert.equal(grouped.categories.find((c) => c.id === "news").trends[0].title, "Central bank decision");
assert.equal(grouped.categories.find((c) => c.id === "entertainment").total, 2);
assert.equal(grouped.categories.find((c) => c.id === "tech").total, 1, "Do not pad short categories");
assert.equal(grouped.categories.find((c) => c.id === "lifestyle").trends[0].title, "Beauty & fashion");
assert.equal(grouped.geo, "US");
const nyGrouped = groupGoogleTrends(ny, grouped.collectedAt, { area: "new-york" });
assert.equal(nyGrouped.geo, "US-NY");
assert.equal(nyGrouped.label, "New York State");
assert.match(nyGrouped.sourceUrl, /geo=US-NY/);
const caTrends = parseGoogleTrendsHtml(html([row("California only", 1000, [18], "US-CA"), row("US fallback", 90000, [17])]), "US-CA");
assert.deepEqual(caTrends.map(({ title }) => title), ["California only"]);
const caGrouped = groupGoogleTrends(caTrends, grouped.collectedAt, { area: "california" });
assert.equal(caGrouped.geo, "US-CA");
assert.equal(caGrouped.label, "California");
assert.match(caGrouped.sourceUrl, /geo=US-CA/);
assert.throws(() => parseGoogleTrendsHtml(html([row("US fallback", 1000, [17])]), "US-CA-803"), "Reject silent national fallback for LA");
assert.throws(() => groupGoogleTrends(trends, grouped.collectedAt, { area: "los-angeles" }), "Unsupported metro cannot produce a ranking");
assert.throws(() => parseGoogleTrendsHtml(html([row("US fallback", 1000, [17])]), "US-NY-501"), "Reject silent national fallback for NYC");
assert.throws(() => groupGoogleTrends(trends, grouped.collectedAt, { area: "new-york-city" }), "Unsupported NYC metro cannot produce a ranking");
assert.throws(() => groupGoogleTrends(trends, grouped.collectedAt, { area: "worldwide" }));
const large = parseGoogleTrendsHtml(html(Array.from({ length: 65 }, (_, n) => row(`Sport ${n}`, n + 1, [17]))));
const capped = groupGoogleTrends(large, grouped.collectedAt).categories.find((c) => c.id === "sports");
assert.equal(capped.total, 65);
assert.equal(capped.trends.length, 50);
assert.equal(capped.trends[0].volume, 65);
for (const source of ["<html>Consent or unavailable</html>", html([]), html([row("FR", 100, [17], "FR")]),
  "AF_initDataCallback({key: 'ds:0', hash: '2', data:window.alert(1), sideChannel: {}})"]) {
  assert.throws(() => parseGoogleTrendsHtml(source), "Reject missing, empty, invalid or executable data");
}

// International rankings measure geographic spread first. No language model
// silently merges translations or adds different countries' growth rates.
const [us, ca, mx] = INTERNATIONAL_COUNTRIES;
const international = aggregateInternationalTrends([
  { country: us, trends: [parsed(" ＡＰＰＬＥ　 Event ", 100, [18]), parsed("APPLE EVENT", 100, [18]),
    parsed("Huge local story", 1000000, [10]), parsed("Earthquake", 100, [20]), parsed("Tie winner", 1000, [4])] },
  { country: ca, trends: [parsed("apple event", 200, [3]), parsed("Tie winner", 2000, [4])] },
  { country: mx, trends: [parsed("APPLE   EVENT", 300, [4]), parsed("Terremoto", 200, [20])] },
  { country: us, trends: [parsed("APPLE EVENT", 100, [18])] }
]);
assert.equal(normalizeTrendTitle(international[0].title), "apple event", "Three-country term outranks a huge single-country term");
assert.equal(international[0].countryCount, 3, "Each country is counted once, including duplicated source input");
assert.equal(international[0].volume, 600, "Duplicate spellings and repeated sources must not inflate volume");
assert.deepEqual(new Set(international[0].categoryIds), new Set([18, 3, 4]));
assert.equal(international[0].growth, null);
assert.equal(international[1].title, "Tie winner", "Country count takes precedence over approximate combined volume");
assert.equal(international[1].volume, 3000);
assert.ok(international.some(({ title }) => title === "Earthquake"));
assert.ok(international.some(({ title }) => title === "Terremoto"), "Translations remain separate searches");
assert.deepEqual(international[0].countries.map(({ geo }) => geo), ["US", "CA", "MX"]);
assert.ok(international[0].countries.every(({ sourceUrl, geo }) => new URL(sourceUrl).searchParams.get("geo") === geo));
assert.equal(INTERNATIONAL_COUNTRIES.length, 20);
assert.equal(new Set(INTERNATIONAL_COUNTRIES.map(({ geo }) => geo)).size, 20);
assert.ok(!INTERNATIONAL_COUNTRIES.some(({ geo }) => geo === "US-NY"), "Do not double-count the state and national US source");
assert.deepEqual(GOOGLE_TRENDS_AREAS.map(({ id }) => id), ["new-york", "california", "us", "international"]);
const coverage = internationalCoverage([...INTERNATIONAL_COUNTRIES.slice(0, 12).map(({ geo }) => geo), "US", "NOT-A-COUNTRY"]);
assert.equal(coverage.included.length, 12);
assert.equal(coverage.unavailable.length, 8);
assert.equal(coverage.regionCount, 3);
assert.equal(coverage.complete, false);
assert.equal(sufficientInternationalCoverage(coverage), true);
assert.equal(sufficientInternationalCoverage(internationalCoverage(INTERNATIONAL_COUNTRIES.slice(0, 11).map(({ geo }) => geo))), false);
assert.equal(sufficientInternationalCoverage({ ...coverage, regionCount: 2 }), false, "Three regions are independently required");
const internationalGrouped = groupGoogleTrends(international, grouped.collectedAt, { area: "international", coverage });
assert.equal(internationalGrouped.geo, null);
assert.equal(internationalGrouped.ranking, "country-count-then-volume");
assert.deepEqual(internationalGrouped.coverage, coverage);
assert.match(internationalGrouped.rules.join(" "), /not an official worldwide/);
assert.equal(internationalGrouped.categories[0].trends[0].countryCount, 3);

const originalFetch = globalThis.fetch;
const calls = new Map();
function mockCountries({ available = new Set(INTERNATIONAL_COUNTRIES.map(({ geo }) => geo)), delay = 0 } = {}) {
  calls.clear();
  let active = 0;
  let maximum = 0;
  globalThis.fetch = async (url) => {
    const geo = new URL(url).searchParams.get("geo");
    calls.set(geo, (calls.get(geo) || 0) + 1);
    active++;
    maximum = Math.max(maximum, active);
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    active--;
    if (!["US-NY", "US-CA"].includes(geo) && !available.has(geo)) return new Response("Rate limited", { status: 429 });
    return new Response(html([row("Shared global story", 100, [18], geo), row(`${geo} only`, 50, [17], geo)]));
  };
  return { maximum: () => maximum };
}
try {
  const state = mockCountries({ delay: 2 });
  const route = await freshRoute("area-cache");
  const responses = await Promise.all([route.GET(), route.GET(request("us")), route.GET(request("new-york")), route.GET(request("new-york")), route.GET(request("california"))]);
  assert.ok(responses.every(({ status }) => status === 200));
  assert.equal(calls.get("US"), 1, "Concurrent US readers share one upstream request");
  assert.equal(calls.get("US-NY"), 1, "Concurrent state readers share a separate state request");
  assert.equal(calls.get("US-CA"), 1, "California has its own native state source");
  const usBody = await responses[0].json();
  const nyBody = await responses[2].json();
  assert.equal(usBody.geo, "US");
  assert.equal(nyBody.geo, "US-NY");
  assert.ok(usBody.categories[0].trends.some(({ title }) => title === "US only"));
  assert.ok(!usBody.categories[0].trends.some(({ title }) => title === "US-NY only"));
  assert.ok(nyBody.categories[0].trends.some(({ title }) => title === "US-NY only"));
  await route.GET(request("us"));
  await route.GET(request("new-york"));
  assert.equal(calls.size, 3, "Warm area requests do not refetch");
  const internationalResponses = await Promise.all([route.GET(request("international")), route.GET(request("international")), route.GET(request("us"))]);
  assert.ok(internationalResponses.every(({ status }) => status === 200));
  const body = await internationalResponses[0].json();
  assert.equal(body.coverage.included.length, 20);
  assert.equal(body.coverage.complete, true);
  assert.equal(body.categories[0].trends[0].countryCount, 20);
  assert.equal(body.categories[0].trends[0].volume, 2000);
  assert.equal(calls.size, 22, "International uses 20 countries plus independently requested NY and California");
  assert.ok([...calls.values()].every((count) => count === 1), "Area requests share per-country cache and in-flight requests");
  assert.ok(state.maximum() <= 4, "International upstream concurrency stays bounded");

  mockCountries({ delay: 2 });
  const sharedRoute = await freshRoute("shared-country-in-flight");
  const sharedResponses = await Promise.all([sharedRoute.GET(request("us")), sharedRoute.GET(request("international"))]);
  assert.ok(sharedResponses.every(({ status }) => status === 200));
  assert.equal(calls.get("US"), 1, "US and International share the same in-flight national fetch");
  assert.equal(calls.size, 20);

  let invalidFetches = 0;
  globalThis.fetch = async () => { invalidFetches++; throw new Error("Must not fetch invalid areas"); };
  const invalidRoute = await freshRoute("invalid-area");
  for (const area of ["worldwide", "US-NY", "https://example.com"]) {
    assert.equal((await invalidRoute.GET(request(area))).status, 400);
  }
  for (const area of ["los-angeles", "new-york-city"]) {
    const removed = await invalidRoute.GET(request(area));
    assert.equal(removed.status, 400, "Removed areas are rejected before any collection");
    assert.equal((await removed.json()).categories, undefined);
  }
  assert.equal(invalidFetches, 0);

  globalThis.fetch = async () => new Response(html([row("US fallback", 1000, [17])]));
  const fallbackRoute = await freshRoute("reject-fallback");
  const fallbackResponse = await fallbackRoute.GET(request("new-york"));
  assert.equal(fallbackResponse.status, 503);
  assert.equal((await fallbackResponse.json()).area, "new-york");
  assert.equal(fallbackResponse.headers.get("cache-control"), "no-store");

  const twelve = new Set(INTERNATIONAL_COUNTRIES.slice(0, 12).map(({ geo }) => geo));
  mockCountries({ available: twelve });
  const partialRoute = await freshRoute("partial-coverage");
  const partialResponse = await partialRoute.GET(request("international"));
  assert.equal(partialResponse.status, 200, "Threshold coverage publishes an explicitly partial sample");
  assert.ok(maxAge(partialResponse) <= 60, "Incomplete coverage retries within a minute rather than ten minutes");
  const partialBody = await partialResponse.json();
  assert.equal(partialBody.coverage.complete, false);
  assert.deepEqual(partialBody.coverage.included.map(({ geo }) => geo), [...twelve]);
  assert.equal(partialBody.coverage.unavailable.length, 8);
  assert.equal(partialBody.categories[0].trends[0].countryCount, 12);
  await partialRoute.GET(request("international"));
  assert.ok([...calls.values()].every((count) => count === 1), "Partial results are briefly cached");

  const eleven = new Set(INTERNATIONAL_COUNTRIES.slice(0, 11).map(({ geo }) => geo));
  mockCountries({ available: eleven });
  const insufficientRoute = await freshRoute("insufficient-coverage");
  const insufficientResponse = await insufficientRoute.GET(request("international"));
  assert.equal(insufficientResponse.status, 503);
  assert.equal(insufficientResponse.headers.get("cache-control"), "no-store");
  const insufficientBody = await insufficientResponse.json();
  assert.equal(insufficientBody.coverage.included.length, 11);
  assert.equal(insufficientBody.coverage.unavailable.length, 9);
  assert.equal(insufficientBody.categories, undefined, "Do not expose an invalid ranking as successful data");
  await insufficientRoute.GET(request("international"));
  for (const { geo } of INTERNATIONAL_COUNTRIES) {
    assert.equal(calls.get(geo), eleven.has(geo) ? 1 : 2, "No cached failure: retry missing sources while keeping successful country cache");
  }

  globalThis.fetch = async () => new Response("Rate limited", { status: 429 });
  const unavailable = await freshRoute("unavailable");
  const failure = await unavailable.GET();
  assert.equal(failure.status, 503);
  assert.equal(failure.headers.get("cache-control"), "no-store");
} finally {
  globalThis.fetch = originalFetch;
}

for (const file of process.argv.slice(2)) {
  const name = basename(file, ".html");
  const geo = /^[A-Z]{2}(?:-[A-Z0-9]+)?$/.test(name) ? name : "US";
  const live = parseGoogleTrendsHtml(await readFile(file, "utf8"), geo);
  console.log(JSON.stringify({ fixture: basename(file), geo, verifiedSourceRows: live.length }));
}
console.log("Google Trends geography, aggregation, coverage, isolated caches, concurrency and source failure checks passed.");
