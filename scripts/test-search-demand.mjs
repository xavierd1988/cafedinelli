// Offline checks for the Search demand snapshot, its shared display rules and
// the DataForSEO collector. No request ever reaches DataForSEO.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  markNewSearchDemandPhrases,
  SEARCH_DEMAND_RUBRICS, SEARCH_DEMAND_COUNTRIES, searchDemandZones, isNoisePhrase, normalizeQueriesList,
  selectSearchDemandPhrases, searchDemandGroupRows, searchDemandDatasetStatus, validateSearchDemandSnapshot
} from "../lib/searchDemand.js";
import { INTERNATIONAL_COUNTRIES } from "../lib/googleTrends.js";
import { searchDemandTasks, searchDemandPlan, parseExploreResponse, collectSearchDemand, dataForSeoAuthorization, postSearchDemandTasks, DATAFORSEO_EXPLORE_LIVE_URL } from "../lib/searchDemandCollector.js";

const run = promisify(execFile);
const root = new URL("../", import.meta.url);
const tests = [];
async function test(name, task) {
  try { await task(); tests.push({ name, ok: true }); }
  catch (error) { tests.push({ name, ok: false, error: error.stack }); }
}
const committed = JSON.parse(await fs.readFile(new URL("public/data/search-demand-snapshot.json", root), "utf8"));
const rows = (items) => items.map(([query, value]) => ({ query, value }));

await test("zones, topics and requests match the published coverage", async () => {
  const zones = searchDemandZones();
  assert.equal(zones.length, 22);
  assert.deepEqual(SEARCH_DEMAND_COUNTRIES.map(({ code }) => code), INTERNATIONAL_COUNTRIES.map(({ geo }) => geo));
  assert.deepEqual(SEARCH_DEMAND_COUNTRIES.map(({ code, locationCode }) => [code, locationCode]),
    committed.coverage.countries.map(({ code, locationCode }) => [code, locationCode]), "Same DataForSEO locations as the 2026-12-05 collection");
  assert.deepEqual(zones.filter(({ area }) => area === "us").map(({ geo }) => geo), ["US"]);
  assert.deepEqual(zones.filter(({ country }) => country === "US").map(({ geo, locationCode }) => [geo, locationCode]),
    [["US", 2840], ["US-NY", 21167], ["US-CA", 21137]]);
  const groups = new Map(committed.datasets.flatMap((dataset) => dataset.groups.map((group) => [`${dataset.category}|${group.code}`, group.name])));
  for (const rubric of SEARCH_DEMAND_RUBRICS.filter(({ id }) => id !== "entertainment")) for (const topic of rubric.topics) {
    assert.equal(groups.get(`${rubric.id}|${topic.code}`), topic.name, `${rubric.id} uses Google topic ${topic.code}`);
  }
  assert.deepEqual(SEARCH_DEMAND_RUBRICS.find(({ id }) => id === "entertainment").topics.map(({ code }) => code), [3, 8],
    "Entertainment: Arts & Entertainment and Games, added after the 2026-12-05 test");
  const tasks = searchDemandTasks();
  assert.equal(tasks.length, 308); assert.equal(new Set(tasks.map(({ tag }) => tag)).size, 308);
  for (const { body } of tasks) {
    assert.equal(body.length, 1);
    assert.ok(Number.isInteger(body[0].location_code) && body[0].category_code > 0);
    assert.equal(body[0].time_range, "past_7_days", "Google lists no related queries for a topic over 24 hours");
    assert.deepEqual(body[0].item_types, ["google_trends_queries_list"]);
    assert.equal(body[0].keywords, undefined, "Category-wide related queries need no keyword");
  }
  assert.deepEqual(searchDemandPlan(), { zones: 22, topics: 14, rubrics: 5, requests: 308, estimatedCostUsd: 3.39, estimatedStandardCostUsd: 0.83 });
});

await test("function-word phrases are noise, real short words are not", async () => {
  for (const query of ["and", "To", " de la ", "com", "na", "di", "a", "", "   "]) assert.equal(isNoisePhrase(query), true, query);
  for (const query of ["how to", "cid", "nfl", "金", "天気", "ذهب", "news to go", "and one"]) assert.equal(isNoisePhrase(query), false, query);
});

await test("DataForSEO values become numbers, labels stay readable and duplicates are removed", async () => {
  assert.deepEqual(normalizeQueriesList([{ query: " Weather ", value: "100" }, { query: "weather", value: 50 },
    { query: "stocks", value: "1,250" }, { query: "new phone", value: "Breakout" }, { query: "", value: 1 }, { query: "x", value: null }]),
  [{ query: "Weather", value: 100 }, { query: "stocks", value: 1250 }, { query: "new phone", label: "Breakout" }]);
});

await test("selection takes turns across topics, skips noise and keeps every rising phrase of each topic", async () => {
  const groups = selectSearchDemandPhrases([
    { code: 44, name: "Beauty", status: "complete", top: rows([["perfume", 100], ["nails", 93], ["hair", 80]]), rising: [] },
    { code: 45, name: "Health", status: "complete", top: rows([["and", 100], ["doctor", 70], ["perfume", 60]]),
      rising: rows([["doctor", 300], ["perfume", 900], ["palmeiras", 40]]) },
    { code: 20, name: "Sports", status: "complete", top: rows([["nfl", 100], ["palmeiras", 90]]), rising: rows([["palmeiras", 500]]) }
  ], 5);
  assert.deepEqual(groups.map(({ top }) => top.map(({ query }) => query)), [["perfume", "nails"], ["doctor"], ["nfl", "palmeiras"]]);
  assert.deepEqual(groups[1].rising.map(({ query }) => query), ["doctor", "perfume", "palmeiras"], "Rising is shown as Google lists it for the topic");
  assert.deepEqual(groups[2].rising, [{ query: "palmeiras", value: 500 }]);
  const all = selectSearchDemandPhrases([{ code: 1, name: "a", status: "complete", top: rows(Array.from({ length: 25 }, (_, index) => [`a ${index}`, 100 - index])), rising: [] }]);
  assert.equal(all[0].top.length, 25, "With the default limit every phrase Google lists is kept");
  const lifestyle = selectSearchDemandPhrases(Array.from({ length: 8 }, (_, code) => ({ code, name: String(code), status: "complete",
    top: rows([[`first ${code}`, 100], [`second ${code}`, 50], [`third ${code}`, 25]]), rising: [] })), 10);
  assert.deepEqual(lifestyle.map(({ top }) => top.length), [2, 2, 1, 1, 1, 1, 1, 1], "Ten phrases, one per topic per round");
  assert.equal(searchDemandDatasetStatus([{ status: "complete" }, { status: "failed" }]), "partial");
  assert.equal(searchDemandDatasetStatus([{ status: "failed" }]), "failed");
});

await test("the published 2026-12-05 snapshot is valid and displays without function-word phrases", async () => {
  assert.deepEqual(validateSearchDemandSnapshot(committed), []);
  const dataset = (country, area, category) => committed.datasets.find((entry) => entry.country === country && entry.area === area && entry.category === category);
  const health = dataset("US", "us", "lifestyle").groups.find(({ name }) => name === "Health");
  assert.deepEqual(health.top.map(({ query }) => query), ["and"], "Raw data is kept unchanged");
  assert.deepEqual(searchDemandGroupRows(health, "top"), []);
  const brazilHealth = dataset("BR", "international", "lifestyle").groups.find(({ name }) => name === "Health");
  assert.equal(brazilHealth.rising[0].query, "palmeiras");
  assert.deepEqual(searchDemandGroupRows(brazilHealth, "rising").map(({ query }) => query), ["palmeiras"], "Rising is not filtered");
  const hidden = committed.datasets.flatMap(({ groups }) => groups.flatMap(({ top }) => top)).filter(({ query }) => isNoisePhrase(query));
  assert.equal(hidden.length, 17);
  const news = dataset("US", "us", "news").groups[0];
  assert.deepEqual(searchDemandGroupRows(news, "rising"), [{ query: "warren buffett", value: 10900 }]);
});

await test("validation reports broken snapshots", async () => {
  const broken = structuredClone(committed);
  broken.schemaVersion = 2;
  broken.datasets[0].area = "mars";
  broken.datasets[1] = structuredClone(broken.datasets[2]);
  broken.datasets[3].groups[0].top.push({ query: "no value" });
  broken.datasets[4].groups[0].googleTrendsUrl = "https://example.com/";
  const problems = validateSearchDemandSnapshot(broken).join("\n");
  for (const text of ["schemaVersion", "unknown area", "duplicate dataset", "invalid top row", "trends.google.com"]) assert.match(problems, new RegExp(text));
});

function exploreResponse(tag, { top = [], rising = [], status = 20000 } = {}) {
  return { version: "0.1", status_code: 20000, status_message: "Ok.", cost: 0.011, tasks_count: 1, tasks_error: status === 20000 ? 0 : 1,
    tasks: [{ id: "fixture", status_code: status, status_message: status === 20000 ? "Ok." : "Fixture error.", cost: status === 20000 ? 0.011 : 0,
      data: { tag }, result: status === 20000 ? [{ datetime: "2026-12-06 06:00:00 +00:00", items_count: 1, items: [
        { position: 1, type: "google_trends_graph", data: [] },
        { position: 2, type: "google_trends_queries_list", title: "Related queries", keywords: [], data: { top, rising } }
      ] }] : null }] };
}

await test("a DataForSEO response is parsed, and errors say whether a retry can help", async () => {
  const parsed = parseExploreResponse(exploreResponse("US|news|16", { top: [{ query: "weather", value: "100" }], rising: [{ query: "weather", value: "250" }] }));
  assert.deepEqual(parsed, { top: [{ query: "weather", value: 100 }], rising: [{ query: "weather", value: 250 }],
    collectedAt: "2026-12-06 06:00:00 +00:00", cost: 0.011 });
  const empty = exploreResponse("US|news|16"); empty.tasks[0].result[0].items = [];
  assert.deepEqual(parseExploreResponse(empty).top, [], "No related queries is an empty result, not a failure");
  assert.throws(() => parseExploreResponse(exploreResponse("x", { status: 40501 })), (error) => error.retriable === false);
  assert.throws(() => parseExploreResponse(exploreResponse("x", { status: 50000 })), (error) => error.retriable === true);
});

await test("the collector sends authenticated bounded requests, retries once and records failures", async () => {
  const calls = new Map();
  let active = 0, maximum = 0;
  const fetch = async (url, init) => {
    assert.equal(url, DATAFORSEO_EXPLORE_LIVE_URL); assert.equal(init.method, "POST");
    assert.equal(init.headers.Authorization, `Basic ${Buffer.from("fixture-login:fixture-password").toString("base64")}`);
    const [task] = JSON.parse(init.body);
    calls.set(task.tag, (calls.get(task.tag) || 0) + 1);
    active++; maximum = Math.max(maximum, active);
    await new Promise((resolve) => setTimeout(resolve, 1)); active--;
    if (task.tag === "US|news|16" && calls.get(task.tag) === 1) return new Response("busy", { status: 503 });
    if (task.tag === "FR|tech|13") return Response.json(exploreResponse(task.tag, { status: 40501 }));
    const [geo, rubric, code] = task.tag.split("|");
    return Response.json(exploreResponse(task.tag, { top: [{ query: "and", value: 100 }, { query: `${geo} ${rubric} ${code} a`, value: 90 },
      { query: `${geo} ${rubric} ${code} b`, value: 40 }, { query: "shared phrase", value: 30 }], rising: [{ query: `${geo} ${rubric} ${code} b`, value: 400 }] }));
  };
  const { snapshot, stats } = await collectSearchDemand({ login: "fixture-login", password: "fixture-password", fetch, concurrency: 3,
    retryDelayMs: 1, now: () => new Date("2026-12-06T06:00:00.000Z") });
  assert.ok(maximum <= 3);
  assert.equal(calls.size, 308); assert.equal(calls.get("US|news|16"), 2); assert.equal(calls.get("FR|tech|13"), 1, "Permanent errors are not retried");
  assert.deepEqual({ ...stats, durationMs: 0 }, { requests: 308, succeeded: 307, failed: 1, retried: 1,
    costUsd: 3.377, durationMs: 0, errors: ["FR|tech|13: DataForSEO task 40501: Fixture error."] });
  assert.deepEqual(validateSearchDemandSnapshot(snapshot), []);
  assert.equal(snapshot.datasets.length, 110); assert.equal(snapshot.collectedAt, "2026-12-06T06:00:00.000Z");
  const french = snapshot.datasets.find(({ country, category }) => country === "FR" && category === "tech");
  assert.equal(french.status, "partial"); assert.equal(french.groups[1].status, "failed");
  const ny = snapshot.datasets.find(({ area, category }) => area === "new-york" && category === "news");
  assert.equal(ny.groups[0].googleTrendsUrl, "https://trends.google.com/trends/explore?hl=en&cat=16&geo=US-NY&date=now%207-d&q=");
  assert.deepEqual(ny.groups[0].top.map(({ query }) => query), ["US-NY news 16 a", "US-NY news 16 b", "shared phrase"]);
  const lifestyle = snapshot.datasets.find(({ area, category }) => area === "us" && category === "lifestyle");
  assert.equal(new Set(lifestyle.groups.flatMap(({ top }) => top.map(({ query }) => query))).size, 17, "Every phrase, shared ones once");
  assert.ok(!JSON.stringify(snapshot).includes("fixture-password") && !JSON.stringify(stats).includes("fixture-password"));
  await assert.rejects(collectSearchDemand({ fetch }), /credentials are required/);
});

await test("pasted keys with spaces, line breaks or quotes still authenticate", async () => {
  const expected = `Basic ${Buffer.from("me@example.com:abc123").toString("base64")}`;
  assert.equal(dataForSeoAuthorization("me@example.com", "abc123"), expected);
  assert.equal(dataForSeoAuthorization(" me@example.com\n", " \"abc123\" "), expected);
  assert.equal(dataForSeoAuthorization("'me@example.com'", "abc123\r\n"), expected);
  assert.throws(() => dataForSeoAuthorization("me@example.com", "  "), /credentials are required/);
});

await test("a refusal keeps DataForSEO's own explanation", async () => {
  const refuse = async () => new Response(JSON.stringify({ status_code: 40104, status_message: "Please visit https://app.dataforseo.com/api-access to whitelist your IP.", tasks: null }), { status: 401 });
  const { posted, errors } = await postSearchDemandTasks({ authorization: "Basic x", fetch: refuse, tasks: searchDemandTasks().slice(0, 3) });
  assert.equal(posted.length, 0);
  assert.match(errors[0], /HTTP 401 \[40104 Please visit https:\/\/app\.dataforseo\.com\/api-access to whitelist your IP\.\]/);
  assert.doesNotMatch(errors[0], /Basic/);
});

await test("a phrase is New only against a topic collected both times", async () => {
  const snap = (rows, status = "complete", timeRange = "past_7_days") => ({ collectedAt: "2026-12-07T12:50:00.000Z", period: { timeRange }, datasets: [{ country: "US", area: "us", category: "news", groups: [
    { code: 16, status, top: rows.map((query) => ({ query, value: 50 })), rising: [] },
    { code: 7, status: "complete", top: [{ query: "same everyday", value: 10 }], rising: [] }] }] });
  const before = snap(["fed rate cut", "Same Everyday"]);
  const now = snap(["fed rate cut", "jobs report", "same everyday"]);
  assert.equal(markNewSearchDemandPhrases(now, before), 1);
  assert.equal(now.comparedWith, before.collectedAt);
  assert.deepEqual(now.datasets[0].groups[0].top.filter((row) => row.isNew).map(({ query }) => query), ["jobs report"]);
  assert.ok(!now.datasets[0].groups[1].top[0].isNew, "Case and spacing do not make a phrase new");
  const failedBefore = snap([], "failed");
  const again = snap(["fed rate cut", "jobs report"]);
  assert.equal(markNewSearchDemandPhrases(again, failedBefore), 0, "A topic that failed last time is not compared");
  assert.equal(markNewSearchDemandPhrases(snap(["fed rate cut", "jobs report"]), snap([])), 0, "A topic that was empty last time is not compared");
  const other = snap(["fed rate cut", "jobs report"]);
  assert.equal(markNewSearchDemandPhrases(other, snap(["fed rate cut"], "complete", "past_day")), 0, "Another period is not compared");
  assert.equal(other.comparedWith, undefined);
});

await test("the command plans without spending, validates files and refuses to run without credentials", async () => {
  const script = new URL("scripts/collect-search-demand.mjs", root).pathname;
  const env = { ...process.env, DATAFORSEO_LOGIN: "", DATAFORSEO_PASSWORD: "" };
  const plan = await run(process.execPath, [script], { env });
  assert.match(plan.stdout, /308 DataForSEO Live requests, about \$3\.39/); assert.match(plan.stdout, /Nothing was sent/);
  const check = await run(process.execPath, [script, "--check"], { env });
  assert.match(check.stdout, /is valid: 88 datasets \(88 complete, 0 partial, 0 failed\), \d+ phrases shown, 17 function-word phrases hidden/);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "search-demand-"));
  try {
    const out = path.join(directory, "snapshot.json");
    await assert.rejects(run(process.execPath, [script, "--run", "--out", out], { env }), (error) => error.code === 2 && /DATAFORSEO_LOGIN/.test(error.stderr));
    await assert.rejects(fs.access(out));
    await fs.writeFile(out, JSON.stringify({ schemaVersion: 1, datasets: [] }));
    await assert.rejects(run(process.execPath, [script, "--check", out], { env }), (error) => error.code === 1 && /not valid/.test(error.stderr));
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

for (const entry of tests) console.log(`${entry.ok ? "PASS" : "FAIL"} ${entry.name}${entry.error ? `\n${entry.error}` : ""}`);
if (tests.some(({ ok }) => !ok)) process.exitCode = 1;
else console.log(`\n${tests.length} search demand tests passed.`);
