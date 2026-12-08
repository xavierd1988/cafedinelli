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
  + helperSource + "\nexport { collectGroups, rowsForMode, metricValue, exploreUrl };"
).toString("base64")}`);

// Render the actual controlled workspace with a saved-data hook. Mode changes
// come from the parent's source tabs and never trigger a collector request.
function createWorkspace(snapshot, props = {}) {
  const require = createRequire(import.meta.url);
  const ts = require("typescript");
  const compiled = ts.transpileModule(componentSource, { fileName: "SearchDemandWorkspace.jsx", reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true, target: ts.ScriptTarget.ES2022 } });
  assert.equal(compiled.diagnostics.length, 0, "workspace compiles");
  const requestedAreas = [];
  const nodes = [];
  const states = [];
  let activeStates = states;
  let childStates = [];
  let childKey;
  let stateIndex = 0;
  let currentSnapshot = snapshot;
  let currentProps = { area: "us", categoryId: "news", categoryLabel: "News", ...props };
  const module = { exports: {} };
  const moduleRequire = (name) => {
    if (name === "react") return { ...React, useId: () => "workspace-test",
      useState(initial) {
        const index = stateIndex++;
        const frame = activeStates;
        if (!(index in frame)) frame[index] = typeof initial === "function" ? initial() : initial;
        return [frame[index], (value) => { frame[index] = typeof value === "function" ? value(frame[index]) : value; }];
      } };
    if (name === "react/jsx-runtime") {
      const runtime = require(name);
      const element = (type, props, key, create) => {
        nodes.push({ type, props, key });
        if (typeof type === "function" && type.name === "KeywordTable") {
          // Model React's keyed child identity while retaining the real table
          // and its event handlers; a changed edition key remounts its hooks.
          if (childKey !== key) { childStates = []; childKey = key; }
          return create(function KeyedTable() {
            const before = { frame: activeStates, index: stateIndex };
            activeStates = childStates; stateIndex = 0;
            try { return type(props); } finally { activeStates = before.frame; stateIndex = before.index; }
          }, {}, key);
        }
        return create(type, props, key);
      };
      return { ...runtime, jsx: (type, props, key) => element(type, props, key, runtime.jsx),
        jsxs: (type, props, key) => element(type, props, key, runtime.jsxs) };
    }
    if (name.endsWith(".module.css")) return { __esModule: true, default: new Proxy({}, { get: (_, key) => String(key) }) };
    if (name === "../lib/trendSignals.js") return trendSignals;
    if (name === "./TrendsDemandPanel.jsx") return { useSearchDemand(area) { requestedAreas.push(area); return { snapshot: currentSnapshot, loading: false }; },
      newSinceLabel() { return null; } };
    return require(name);
  };
  new Function("require", "module", "exports", compiled.outputText)(moduleRequire, module, module.exports);
  return {
    render(nextProps = {}, nextSnapshot = currentSnapshot) {
      currentProps = { ...currentProps, ...nextProps };
      currentSnapshot = nextSnapshot;
      activeStates = states; stateIndex = 0; nodes.length = 0;
      const html = renderToStaticMarkup(module.exports.default(currentProps));
      return { html, requestedAreas: [...requestedAreas], nodes: [...nodes] };
    }
  };
}

function renderWorkspace(snapshot, props = {}) { return createWorkspace(snapshot, props).render(); }
function textContent(value) {
  if (value == null || typeof value === "boolean") return "";
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(textContent).join("");
  return textContent(value.props?.children);
}
function visibleRows(html) {
  const body = html.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1] || "";
  return (body.match(/<tr(?:>| )/g) || []).length;
}
function showMore(result) {
  const button = result.nodes.find(({ type, props }) => type === "button" && /show .*more/i.test(textContent(props.children)));
  assert.ok(button, "A show-more button is available for remaining rows");
  button.props.onClick({ stopPropagation() {} });
}

function displaySnapshot() {
  return { collectedAt: "2026-12-08T13:00:00Z", source: "Google Trends via DataForSEO", period: { timeRange: "past_7_days", label: "Past 7 days" },
    coverage: { countries: [{ code: "US", name: "United States" }, { code: "FR", name: "France" }] },
    datasets: [{ area: "us", country: "US", category: "news", status: "complete", groups: [{ code: 16, name: "News", status: "complete",
      top: [{ query: "Top only query", value: 100 }], rising: [{ query: "Rising only query", value: 200 }] }] }] };
}

function largeSnapshot() {
  const snapshot = displaySnapshot();
  snapshot.id = "pagination-fixture";
  snapshot.datasets = [
    ["us", "US", "news", 16, "News"], ["us", "US", "finance", 7, "Finance"],
    ["new-york", "US", "news", 16, "News"], ["california", "US", "news", 16, "News"],
    ["international", "FR", "news", 16, "News"]
  ].map(([area, country, category, code, name]) => ({ area, country, category, status: "complete",
    groups: [{ code, name, status: "complete",
      top: Array.from({ length: 45 }, (_, index) => ({ query: `${area} ${category} top ${index + 1}`, value: 100 - index })),
      rising: Array.from({ length: 45 }, (_, index) => ({ query: `${area} ${category} rising ${index + 1}`, value: 1000 - index })) }] }));
  return snapshot;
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
  assert.doesNotMatch(html, /<h3/);
  assert.match(html, /Top only query/); assert.match(html, /100\/100/);
  assert.match(html, /(?:[Ii]nterest|0.?100)[^<]*(?:topic|search volume)|(?:topic-specific|same topic)[^<]*(?:index|volume)/);
  assert.doesNotMatch(html, /Rising only query|Rising searches|>Growth<|DataForSEO query ranking/);
  assert.ok(!nodes.some(({ type, props }) => type === "button" && ["Rising", "Top searches"].includes(props.children)),
    "Only the source navigation chooses ranking mode");
  assert.deepEqual(requestedAreas, ["us"]);
});

await test("The default and explicit Rising modes show growth without leaking Top rows", () => {
  for (const props of [{}, { mode: "rising" }]) {
    const { html, requestedAreas } = renderWorkspace(displaySnapshot(), props);
    assert.doesNotMatch(html, /<h3/);
    assert.match(html, /Rising only query/); assert.match(html, /\+200%/); assert.match(html, />Growth</);
    assert.doesNotMatch(html, /Top only query|100\/100/);
    assert.deepEqual(requestedAreas, ["us"]);
  }
});

await test("An empty Top collection never falls back to Rising results", () => {
  const snapshot = displaySnapshot(); snapshot.datasets[0].groups[0].top = [];
  const { html } = renderWorkspace(snapshot, { mode: "top" });
  assert.match(html, /No keywords for this category and area/);
  assert.doesNotMatch(html, /Rising only query/);
});

await test("The simplified workspace has only keyword and metric columns without search, export or checkboxes", () => {
  for (const mode of ["rising", "top"]) {
    const { html, nodes } = renderWorkspace(displaySnapshot(), { mode });
    const headings = nodes.filter(({ type }) => type === "th").map(({ props }) => textContent(props.children));
    assert.equal(headings.length, 2);
    assert.deepEqual(headings, ["Keyword", mode === "top" ? "Interest" : "Growth"]);
    assert.ok(!nodes.some(({ type }) => type === "input"), "There is no keyword search or checkbox filter");
    assert.doesNotMatch(html, /Export CSV|Find a query|Search queries|Only new|Questions &amp; needs|>Signals<|Clear filters|Also trending/);
    assert.equal((html.match(/<time /g) || []).length, 1, "The saved timestamp is shown once");
    assert.match(html, /Past 7 days/); assert.match(html, /dateTime="2026-12-08T13:00:00Z"/);
    const link = nodes.find(({ type, props }) => type === "a" && props.href?.includes("trends.google.com"));
    assert.ok(link, "Every keyword retains its source link");
    assert.equal(new URL(link.props.href).searchParams.get("cat"), "16");
    assert.equal(new URL(link.props.href).searchParams.get("geo"), "US");
    assert.equal(new URL(link.props.href).searchParams.get("date"), "now 7-d");
  }
});

await test("Topic provenance is a small subline only when the chosen list spans topics or All", () => {
  const single = renderWorkspace(displaySnapshot());
  assert.doesNotMatch(single.html, /class="topic"/);
  const all = renderWorkspace(displaySnapshot(), { categoryId: "all", categoryLabel: "All" });
  assert.match(all.html, /class="topic">News<\/span>/);
  const snapshot = displaySnapshot();
  snapshot.datasets = [{ area: "us", country: "US", category: "tech", status: "complete", groups: [
    { code: 5, name: "Computers & Electronics", status: "complete", top: [], rising: [{ query: "Computer query", value: 200 }] },
    { code: 13, name: "Internet & Telecom", status: "complete", top: [], rising: [{ query: "Internet query", value: 100 }] }
  ] }];
  const multiple = renderWorkspace(snapshot, { categoryId: "tech", categoryLabel: "Tech" });
  assert.match(multiple.html, /class="topic">Computers &amp; Electronics<\/span>/);
  assert.match(multiple.html, /class="topic">Internet &amp; Telecom<\/span>/);
  assert.equal(multiple.nodes.filter(({ type }) => type === "th").length, 2);
});

await test("Long keyword lists initially show 20 rows and reveal the rest in steps without collecting new data", () => {
  for (const mode of ["rising", "top"]) {
    const workspace = createWorkspace(largeSnapshot(), { mode });
    let result = workspace.render();
    assert.equal(visibleRows(result.html), 20);
    showMore(result); result = workspace.render(); assert.equal(visibleRows(result.html), 40);
    showMore(result); result = workspace.render(); assert.equal(visibleRows(result.html), 45);
    assert.ok(!result.nodes.some(({ type, props }) => type === "button" && /show .*more/i.test(textContent(props.children))));
    assert.ok(result.requestedAreas.every((area) => area === "us"), "Pagination keeps reading the same saved area");
  }
});

await test("Changing area, category, mode or saved snapshot resets an expanded list to its first 20 rows", () => {
  for (const [label, props, updateSnapshot] of [
    ["area", { area: "new-york" }], ["category", { categoryId: "finance", categoryLabel: "Finance" }],
    ["mode", { mode: "top" }], ["snapshot", {}, (snapshot) => ({ ...snapshot, id: "next-pagination-fixture", collectedAt: "2026-12-08T14:00:00Z" })]
  ]) {
    const snapshot = largeSnapshot(); const workspace = createWorkspace(snapshot);
    let result = workspace.render(); showMore(result); result = workspace.render();
    assert.equal(visibleRows(result.html), 40, `${label}: baseline expanded`);
    const previousKey = result.nodes.find(({ type }) => type?.name === "KeywordTable").key;
    result = workspace.render(props, updateSnapshot ? updateSnapshot(snapshot) : snapshot);
    assert.notEqual(result.nodes.find(({ type }) => type?.name === "KeywordTable").key, previousKey, `${label}: React receives a new table identity`);
    assert.equal(visibleRows(result.html), 20, `${label}: the changed scope starts with 20 rows`);
    showMore(result); result = workspace.render(); assert.equal(visibleRows(result.html), 40, `${label}: the new scope can expand`);
  }
});

await test("International keeps one country selector and resets expanded rows when its country changes", () => {
  const workspace = createWorkspace(largeSnapshot(), { area: "international" });
  let result = workspace.render();
  assert.equal(result.nodes.filter(({ type }) => type === "select").length, 1);
  assert.equal(visibleRows(result.html), 20);
  showMore(result); result = workspace.render(); assert.equal(visibleRows(result.html), 40);
  const country = result.nodes.find(({ type }) => type === "select");
  country.props.onChange({ stopPropagation() {}, target: { value: "FR" } });
  result = workspace.render(); assert.equal(visibleRows(result.html), 20);
  const links = result.nodes.filter(({ type, props }) => type === "a" && props.href?.includes("trends.google.com"));
  assert.equal(links.length, 20); assert.ok(links.every(({ props }) => new URL(props.href).searchParams.get("geo") === "FR"));
  assert.match(result.html, /international news rising/);
  assert.doesNotMatch(result.html, /us news rising/);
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

for (const result of tests) console.log(`${result.ok ? "PASS" : "FAIL"} ${result.name}${result.error ? `\n${result.error}` : ""}`);
if (tests.some(({ ok }) => !ok)) process.exitCode = 1;
else console.log(`\n${tests.length} search demand workspace tests passed.`);
