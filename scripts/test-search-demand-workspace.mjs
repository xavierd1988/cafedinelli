import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as trendSignals from "../lib/trendSignals.js";
const { demandDatasets } = trendSignals;

// Exercise the component's actual browser-safe helpers without changing its
// public exports or loading JSX/CSS in Node. No collector or paid API is called.
const componentURL = new URL("../components/SearchDemandWorkspace.jsx", import.meta.url);
const componentSource = await readFile(componentURL, "utf8");
const componentStart = componentSource.indexOf("export default function SearchDemandWorkspace");
assert.ok(componentStart > 0, "workspace component entry exists");
const helperSource = componentSource.slice(0, componentStart)
  .replace(/^import .*;$/gm, "")
  .replace('"use client";', "");
const helpers = await import(`data:text/javascript;base64,${Buffer.from(
  `import { demandForRubric, spikingTrends } from ${JSON.stringify(new URL("../lib/trendSignals.js", import.meta.url).href)};\n`
  + helperSource + "\nexport { collectGroups, rowsForMode, metricValue, csvCell, exploreUrl, exportRows };"
).toString("base64")}`);

// Render the actual controlled workspace with a saved-data hook. Mode changes
// come from the parent's source tabs and never trigger a collector request.
function renderWorkspace(snapshot, props = {}) {
  const require = createRequire(import.meta.url);
  const ts = require("typescript");
  const compiled = ts.transpileModule(componentSource, { fileName: "SearchDemandWorkspace.jsx", reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true, target: ts.ScriptTarget.ES2022 } });
  assert.equal(compiled.diagnostics.length, 0, "workspace compiles");
  const requestedAreas = [];
  const nodes = [];
  const module = { exports: {} };
  const moduleRequire = (name) => {
    if (name === "react") return React;
    if (name === "react/jsx-runtime") {
      const runtime = require(name);
      return { ...runtime, jsx(type, props, key) { nodes.push({ type, props }); return runtime.jsx(type, props, key); },
        jsxs(type, props, key) { nodes.push({ type, props }); return runtime.jsxs(type, props, key); } };
    }
    if (name.endsWith(".module.css")) return { __esModule: true, default: new Proxy({}, { get: (_, key) => String(key) }) };
    if (name === "../lib/trendSignals.js") return trendSignals;
    if (name === "./TrendsDemandPanel.jsx") return { useSearchDemand(area) { requestedAreas.push(area); return { snapshot, loading: false }; },
      newSinceLabel() { return null; } };
    return require(name);
  };
  new Function("require", "module", "exports", compiled.outputText)(moduleRequire, module, module.exports);
  const html = renderToStaticMarkup(React.createElement(module.exports.default, {
    area: "us", categoryId: "news", categoryLabel: "News", ...props
  }));
  return { html, requestedAreas, nodes };
}

function displaySnapshot() {
  return { collectedAt: "2026-12-08T13:00:00Z", source: "Google Trends via DataForSEO", period: { timeRange: "past_7_days", label: "Past 7 days" },
    coverage: { countries: [{ code: "US", name: "United States" }, { code: "FR", name: "France" }] },
    datasets: [{ area: "us", country: "US", category: "news", status: "complete", groups: [{ code: 16, name: "News", status: "complete",
      top: [{ query: "Top only query", value: 100 }], rising: [{ query: "Rising only query", value: 200 }] }] }] };
}

const tests = [];
async function test(name, run) {
  try { await run(); tests.push({ name, ok: true }); }
  catch (error) { tests.push({ name, ok: false, error: error.stack || error.message }); }
}

function groups() {
  return [
    { name: "First topic", code: 5, rubric: "Tech", status: "complete", collectedAt: "2026-12-08T12:45:00Z",
      everyday: [{ query: "Low first", value: 10 }, { query: "Lower second", value: 5 }],
      rising: [{ query: "Growing", value: 100 }, { query: "Breakout search", label: "Breakout" },
        { query: "Duplicate", value: 10 }, { query: " DUPLICATE ", value: 20 }, { query: "Source label", label: "Insufficient data" }] },
    { name: "Second topic", code: 13, rubric: "Tech", status: "complete", collectedAt: "2026-12-08T12:46:00Z",
      everyday: [{ query: "High in another topic", value: 100 }],
      rising: [{ query: "Duplicate", value: 15 }, { query: "Faster", value: 200 }] }
  ];
}

await test("The parent-controlled Top mode displays top keywords without an internal ranking switch", () => {
  const { html, requestedAreas, nodes } = renderWorkspace(displaySnapshot(), { mode: "top" });
  assert.match(html, /<h3>Top keywords/);
  assert.match(html, /Top only query/); assert.match(html, /100\/100/);
  assert.match(html, /Interest is a topic-specific index, not search volume/);
  assert.doesNotMatch(html, /Rising only query|Rising searches|>Growth<|DataForSEO query ranking/);
  assert.ok(!nodes.some(({ type, props }) => type === "button" && ["Rising", "Top searches"].includes(props.children)),
    "Only the source navigation chooses ranking mode");
  assert.deepEqual(requestedAreas, ["us"]);
});

await test("The default and explicit Rising modes show growth without leaking Top rows", () => {
  for (const props of [{}, { mode: "rising" }]) {
    const { html, requestedAreas } = renderWorkspace(displaySnapshot(), props);
    assert.match(html, /<h3>Rising searches/);
    assert.match(html, /Rising only query/); assert.match(html, /\+200%/); assert.match(html, />Growth</);
    assert.doesNotMatch(html, /Top only query|100\/100/);
    assert.deepEqual(requestedAreas, ["us"]);
  }
});

await test("An empty Top collection never falls back to Rising results", () => {
  const snapshot = displaySnapshot(); snapshot.datasets[0].groups[0].top = [];
  const { html } = renderWorkspace(snapshot, { mode: "top" });
  assert.match(html, /No top queries returned/);
  assert.doesNotMatch(html, /Rising only query/);
});

await test("Top preserves source order within each topic instead of comparing topic-specific indices", () => {
  const input = groups();
  const before = structuredClone(input);
  const rows = helpers.rowsForMode(input, "top", "US", [], true);
  assert.deepEqual(rows.map(({ query, topicCode, value }) => [query, topicCode, value]), [
    ["Low first", 5, 10], ["Lower second", 5, 5], ["High in another topic", 13, 100]
  ]);
  assert.deepEqual(input, before, "display sorting never mutates the source snapshot");
});

await test("Rising ranks Breakout then numeric growth and retains nonnumeric source labels", () => {
  const rows = helpers.rowsForMode(groups(), "rising", "US", [], true);
  assert.deepEqual(rows.map(({ query }) => query), ["Breakout search", "Faster", "Growing", "Duplicate", "Duplicate", "Source label"]);
  assert.equal(rows[0].label, "Breakout");
  assert.equal(rows[0].value, undefined, "Breakout never gets an invented percentage");
  assert.equal(rows.at(-1).label, "Insufficient data");
  assert.equal(helpers.metricValue(rows.at(-1), "rising"), "Insufficient data");
  assert.equal(helpers.metricValue({ value: 200 }, "rising"), "+200%");
  assert.equal(helpers.metricValue({ value: 0 }, "rising"), "0%");
  assert.equal(helpers.metricValue({ value: 25 }, "top"), "25/100");
});

await test("Deduplication is scoped to query, topic and geography", () => {
  const rows = helpers.rowsForMode(groups(), "rising", "US-NY", [], true);
  const duplicates = rows.filter(({ query }) => query.trim().toLowerCase() === "duplicate");
  assert.equal(duplicates.length, 2, "same phrase under another topic stays separate");
  assert.deepEqual(duplicates.map(({ topicCode, value }) => [topicCode, value]), [[13, 15], [5, 10]]);
  assert.ok(rows.every(({ key }) => key.startsWith("US-NY|")));
  const otherGeo = helpers.rowsForMode(groups(), "rising", "FR", [], false);
  assert.notEqual(otherGeo[0].key, rows[0].key);
});

await test("National matching uses real spikes while International never confirms a country from an aggregate", () => {
  const trends = [{ title: "Faster" }, { title: "Faster" }, { title: "Growing" }];
  const national = helpers.rowsForMode(groups(), "rising", "US", trends, true);
  assert.deepEqual(national.find(({ query }) => query === "Faster").spikes, ["Faster"]);
  const international = helpers.rowsForMode(groups(), "rising", "FR", trends, false);
  assert.ok(international.every(({ spikes }) => spikes.length === 0));
});

await test("Rubric grouping preserves topic coverage, Sports isolation and failed topics", async () => {
  const snapshot = JSON.parse(await readFile(new URL("../public/data/search-demand-snapshot.json", import.meta.url), "utf8"));
  const datasets = demandDatasets(snapshot, "us");
  assert.ok(helpers.collectGroups(datasets, "all").length > 4);
  assert.ok(helpers.collectGroups(datasets, "sports").every(({ code }) => code === 20));
  assert.ok(helpers.collectGroups(datasets, "lifestyle").every(({ code }) => code !== 20));
  assert.deepEqual(helpers.collectGroups(datasets, "unknown-category"), []);
  const failed = helpers.collectGroups([{ category: "news", groups: [{ code: 16, name: "News", status: "failed", top: [], rising: [] }] }], "news");
  assert.equal(failed[0].status, "failed");
});

await test("Explore links keep exact query, topic, selected geography and supported period", () => {
  const row = { topicCode: 5, query: 'how to use "café" & A+B = C?' };
  for (const [geo, period, expectedDate] of [["US-NY", "past_7_days", "now 7-d"], ["US-CA", "past_24_hours", "now 1-d"], ["FR", "unknown", null]]) {
    const url = new URL(helpers.exploreUrl(row, geo, period));
    assert.equal(url.protocol, "https:");
    assert.equal(url.hostname, "trends.google.com");
    assert.equal(url.searchParams.get("q"), row.query);
    assert.equal(url.searchParams.get("geo"), geo);
    assert.equal(url.searchParams.get("cat"), "5");
    assert.equal(url.searchParams.get("date"), expectedDate);
  }
});

await test("CSV quotes commas, quotes and newlines and neutralizes spreadsheet formulas", () => {
  assert.equal(helpers.csvCell('hello, "world"\nnext line'), '"hello, ""world""\nnext line"');
  assert.equal(helpers.csvCell(null), '""');
  for (const value of ['=HYPERLINK("https://example.com")', "+SUM(A1)", "-2+3", "@SUM(A1)", "  =1+1", "\t=1+1", "\r=1+1"]) {
    assert.ok(helpers.csvCell(value).startsWith('"\''), `formula neutralized: ${JSON.stringify(value)}`);
  }
  assert.equal(helpers.csvCell("café search"), '"café search"');
});

await test("CSV download contains only supplied filtered rows with complete metric and source context", async () => {
  const original = { document: globalThis.document, create: URL.createObjectURL, revoke: URL.revokeObjectURL, timeout: globalThis.setTimeout };
  let blob;
  let appended = false;
  let clicked = false;
  let removed = false;
  let revoked = null;
  const anchor = { click() { clicked = true; }, remove() { removed = true; } };
  try {
    globalThis.document = { createElement(tag) { assert.equal(tag, "a"); return anchor; }, body: { append(value) { assert.equal(value, anchor); appended = true; } } };
    URL.createObjectURL = (value) => { blob = value; return "blob:workspace-export"; };
    URL.revokeObjectURL = (value) => { revoked = value; };
    globalThis.setTimeout = (callback) => { callback(); return 1; };
    const snapshot = { collectedAt: "2026-12-08T13:00:00Z", comparedWith: "2026-12-07T23:00:00Z", period: { label: "Past 7 days" }, source: "Google Trends via DataForSEO" };
    const row = { query: 'how to use "café", today', topic: "Computers & Electronics", topicCode: 5, rubric: "Tech", value: 200, isNew: true, spikes: ["Café launch"], collectedAt: "2026-12-08T12:45:00Z" };
    helpers.exportRows([row], { mode: "rising", geo: "US-NY", snapshot, since: "since last night" });
    assert.ok(blob instanceof Blob);
    assert.equal(blob.type, "text/csv;charset=utf-8");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf], "UTF-8 BOM supports spreadsheet imports");
    const csv = await blob.text();
    assert.equal(csv.split("\r\n").length, 2, "one header and exactly the filtered row");
    assert.ok(csv.includes('"Query","Topic","Topic code","Rubric","Geo","Metric","Value","Label","New since previous collection","Previous collection","Also trending","Period","Collected at","Source"'));
    assert.ok(csv.includes('"how to use ""café"", today","Computers & Electronics","5","Tech","US-NY","Growth percent","200","","Yes","2026-12-07T23:00:00Z","Café launch","Past 7 days","2026-12-08T12:45:00Z","Google Trends via DataForSEO"'));
    assert.equal(anchor.download, "dataforseo-us-ny-rising-2026-12-08.csv");
    assert.equal(anchor.href, "blob:workspace-export");
    assert.ok(appended && clicked && removed);
    assert.equal(revoked, "blob:workspace-export");

    helpers.exportRows([{ ...row, value: 25, isNew: false, collectedAt: null }], { mode: "top", geo: "FR", snapshot, since: null });
    const topCSV = await blob.text();
    assert.ok(topCSV.includes('"FR","Relative interest 0-100 within this topic","25"'));
    assert.ok(topCSV.includes('"Past 7 days","2026-12-08T13:00:00Z"'), "snapshot timestamp fills absent per-topic timestamp");
    assert.ok(!topCSV.includes('"Yes"'));
  } finally {
    if (original.document === undefined) delete globalThis.document;
    else globalThis.document = original.document;
    URL.createObjectURL = original.create;
    URL.revokeObjectURL = original.revoke;
    globalThis.setTimeout = original.timeout;
  }
});

for (const result of tests) console.log(`${result.ok ? "PASS" : "FAIL"} ${result.name}${result.error ? `\n${result.error}` : ""}`);
if (tests.some(({ ok }) => !ok)) process.exitCode = 1;
else console.log(`\n${tests.length} search demand workspace tests passed.`);
