import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { compareTrendsSnapshots } from "../lib/trendsTrial.js";
import * as googleTrends from "../lib/googleTrends.js";
import * as searchDemand from "../lib/searchDemand.js";
import * as trendSignals from "../lib/trendSignals.js";
import { startVisibleRefresh } from "../lib/visibleRefresh.js";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const css = { __esModule: true, default: new Proxy({}, { get: (_, name) => String(name) }) };
const tests = [];
async function test(name, task) {
  try { await task(); tests.push({ name, ok: true }); }
  catch (error) { tests.push({ name, ok: false, error: error.stack }); }
}

// Evaluate the real client components with a server-renderable fullscreen host
// and an injected scheduler. Fixtures never enter the production app or API.
async function loadUi({ refreshFactory } = {}) {
  let refresh;
  let interval;
  let starts = 0;
  let stops = 0;
  const popups = [];
  const nodes = [];
  const workspaces = [];
  const feed = await compile("GoogleNewsLiveFeed.jsx");
  const demandPanel = await compile("TrendsDemandPanel.jsx");
  // The retained demand loader is exercised independently of the source workspace.
  const demand = { value: { snapshot: null, loading: false } };
  const popup = await compile("GoogleTrendsPopup.jsx");
  const categories = await compile("GoogleTrendsCategories.jsx", `
    export const __test = { subscribe, selectArea, selectCategory, selectView, getSnapshot, rankMovement,
      claimUrlTrend, dismissUrlTrend, popupQueries,
      setSnapshot(value) { snapshot = value; } };
  `);
  async function compile(file, extra = "") {
    const source = await readFile(new URL(`../components/${file}`, import.meta.url), "utf8");
    const compiled = ts.transpileModule(source + extra, {
      fileName: file, reportDiagnostics: true,
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true, target: ts.ScriptTarget.ES2022 }
    });
    assert.equal(compiled.diagnostics.length, 0, `${file} compiles`);
    const module = { exports: {} };
    const moduleRequire = (name) => {
      if (name === "react") return { ...React, useSyncExternalStore: (_, getSnapshot) => getSnapshot() };
      if (name === "react/jsx-runtime") {
        const runtime = require(name);
        return { ...runtime, jsx(type, props, key) { nodes.push({ type, props }); return runtime.jsx(type, props, key); },
          jsxs(type, props, key) { nodes.push({ type, props }); return runtime.jsxs(type, props, key); } };
      }
      if (name.endsWith(".module.css")) return css;
      if (name === "../lib/googleTrends.js") return googleTrends;
      if (name === "../lib/searchDemand.js") return searchDemand;
      if (name === "../lib/trendSignals.js") return trendSignals;
      if (name === "../lib/visibleRefresh.js") return {
        startVisibleRefresh(run, options) {
          refresh = run; interval = options.intervalMs; starts++;
          const stop = refreshFactory?.(run, options);
          return () => { stops++; stop?.(); };
        }
      };
      if (name === "./FullscreenPanel.jsx") return { __esModule: true,
        default: ({ children }) => children({ isFullscreen: false, toggleFullscreen() {} }),
        FullscreenButton: () => null };
      if (name === "./GoogleNewsLiveFeed.jsx") return feed;
      if (name === "./SearchDemandWorkspace.jsx") return { __esModule: true, default: (props) => {
        workspaces.push(props);
        return React.createElement("div", { "data-search-demand-workspace": "", "data-area": props.area,
          "data-category": props.categoryId, "data-mode": props.mode }, "DataForSEO workspace");
      } };
      if (name === "./SearchLab.jsx") return { __esModule: true, default: () => null };
      if (name === "./TrendsDemandPanel.jsx") return { __esModule: true, ...demandPanel, useSearchDemand: () => demand.value };
      if (name === "./GoogleTrendsPopup.jsx") return { __esModule: true, default: (props) => {
        popups.push(props);
        return React.createElement("div", { "data-popup-trend": props.trend, "data-popup-area": props.area });
      } };
      return require(name);
    };
    new Function("require", "module", "exports", compiled.outputText)(moduleRequire, module, module.exports);
    return module.exports;
  }
  return { categories, feed, popup, popups, nodes, workspaces, demand, demandPanel, run: (signal) => refresh(signal),
    schedule: () => ({ interval, starts, stops }) };
}

const at = "2026-12-01T15:00:00.000Z";
const beforeAt = "2026-12-01T14:50:00.000Z";
function snapshot(area = "us", titles = ["Alpha", "Beta"], collectedAt = at, geos = ["US", "FR"]) {
  return { area, label: area === "us" ? "United States" : area, collectedAt, hours: 24,
    ...(area === "international" ? { coverage: { included: geos.map((geo) => ({ geo })) } } : {}),
    categories: ["all", "tech"].map((id) => ({ id, label: id === "all" ? "All" : "Tech", total: titles.length,
      trends: titles.map((title, i) => ({ title, volume: 1000 - 100 * i, categoryIds: [18] })) })) };
}
function response(result, previous = null, extra = {}) {
  return { area: result.area, result, collectedAt: result.collectedAt,
    comparedCollectedAt: previous?.collectedAt || null,
    comparisonComparable: Boolean(previous), comparisonReason: previous ? null : "baseline",
    categories: compareTrendsSnapshots(result, previous),
    trial: { status: "active", mode: "continuous", intervalMinutes: 10, startedAt: beforeAt,
      lastCollectedAt: at, nextCollectionAt: "2026-12-01T15:10:00.000Z", endsAt: null, maxCollections: null },
    rules: { windowHours: null, historyRetentionDays: 7 }, ...extra };
}
function render(ui, data, trial, { view = "trends", category = "all" } = {}) {
  ui.categories.__test.setSnapshot({ area: data.area, view, category,
    entries: { [data.area]: { data, trial, loading: false, unavailable: false, trialUnavailable: false } } });
  return renderToStaticMarkup(React.createElement(ui.categories.default));
}

await test("Google Trends stays compact and every related search remains available in its popup", async () => {
  const ui = await loadUi(); const data = snapshot("us", ["Epic Games", "Quiet trend"]);
  const queries = ["fortnite", "is fortnite down", "fortnite server status", "when will fortnite be back up", "fortnite status"];
  for (const category of data.categories) category.trends[0].queries = queries;
  const html = render(ui, data, response(data));
  assert.doesNotMatch(html, /Signal legend|Signals ·|People type|phraseQuestion|signal_need|DataForSEO workspace/);
  assert.equal((html.match(/data-google-trend="/g) || []).length, 2);
  assert.deepEqual(ui.categories.__test.popupQueries(data, "Epic Games"), queries);
  assert.deepEqual(ui.categories.__test.popupQueries(data, "Quiet trend"), []);
  assert.deepEqual(ui.categories.__test.popupQueries(null, "Epic Games"), []);
  const popup = renderToStaticMarkup(React.createElement(ui.popup.default, { trend: "Epic Games", queries, onClose() {} }));
  assert.match(popup, /What people search/);
  assert.match(popup, /href="https:\/\/www\.google\.com\/search\?q=is%20fortnite%20down" target="_blank" rel="noopener noreferrer">is fortnite down</);
  assert.equal((popup.match(/class="gtp-query"/g) || []).length, queries.length);
  const twelve = Array.from({ length: 12 }, (_, index) => `search ${index}`);
  assert.equal((renderToStaticMarkup(React.createElement(ui.popup.default, { trend: "Epic Games", queries: twelve, onClose() {} }))
    .match(/class="gtp-query"/g) || []).length, 12);
  assert.doesNotMatch(renderToStaticMarkup(React.createElement(ui.popup.default, { trend: "Epic Games", onClose() {} })), /What people search/);
});

await test("All uses the global top 50 once and a category uses only its own ranking", async () => {
  const ui = await loadUi(); const data = snapshot("us", Array.from({ length: 55 }, (_, index) => `Trend ${index}`));
  data.categories.push({ id: "finance", label: "Finance", trends: [data.categories[0].trends[0]], total: 1 });
  let html = render(ui, data, response(data));
  assert.equal((html.match(/data-google-trend="/g) || []).length, 50, "Global ranking is capped, never repeated per rubric");
  assert.equal((html.match(/data-google-trend="Trend 0"/g) || []).length, 1);
  assert.doesNotMatch(html, /data-desk-rubric=|Signal legend|Ahead of everyone/);
  html = render(ui, data, response(data), { category: "finance" });
  assert.equal((html.match(/data-google-trend="/g) || []).length, 1);
  assert.match(html, /data-google-trend="Trend 0"/);
});

await test("DataForSEO is a separate workspace that retains the selected area and category", async () => {
  const ui = await loadUi(); const data = snapshot("new-york", ["State trend"]);
  const html = render(ui, data, response(data), { view: "dataforseo", category: "finance" });
  assert.match(html, /data-search-demand-workspace=""[^>]*data-area="new-york"[^>]*data-category="finance"/);
  assert.doesNotMatch(html, /data-google-trend=|Latest headlines/);
  assert.equal(ui.workspaces.length, 1);
  assert.equal(ui.workspaces[0].area, "new-york"); assert.equal(ui.workspaces[0].categoryId, "finance");
  assert.equal(ui.workspaces[0].mode, "rising");
  assert.ok(ui.workspaces[0].zoneTrends.some(({ title }) => title === "State trend"));
  ui.categories.__test.setSnapshot({ area: "us", view: "dataforseo", category: "tech", entries: {} });
  const withoutTrends = renderToStaticMarkup(React.createElement(ui.categories.default));
  assert.match(withoutTrends, /data-search-demand-workspace=""[^>]*data-area="us"[^>]*data-category="tech"/);
  assert.doesNotMatch(withoutTrends, /Loading Google Trends|Live Google Trends.*unavailable/);
});

await test("Top keywords is the third source and uses the same independent workspace in Top mode", async () => {
  const ui = await loadUi(); const data = snapshot("california", ["State trend"]);
  const html = render(ui, data, response(data), { view: "keywords", category: "tech" });
  const sourceTabs = ui.nodes.filter(({ type, props }) => type === "button" && props.role === "tab");
  assert.deepEqual(sourceTabs.map(({ props }) => props.children), ["Google Trends", "DataForSEO", "Top keywords"]);
  assert.equal(sourceTabs.filter(({ props }) => props["aria-selected"]).length, 1);
  assert.equal(sourceTabs.at(-1).props["aria-selected"], true);
  assert.equal(sourceTabs.at(-1).props.tabIndex, 0);
  assert.ok(sourceTabs.slice(0, -1).every(({ props }) => props.tabIndex === -1));
  assert.match(html, /<h2[^>]*>Top keywords<\/h2>/);
  assert.match(html, /data-search-demand-workspace=""[^>]*data-area="california"[^>]*data-category="tech"[^>]*data-mode="top"/);
  assert.doesNotMatch(html, /data-google-trend=|Latest headlines/);
  assert.equal(ui.workspaces.length, 1);
  assert.equal(ui.workspaces[0].mode, "top");
  ui.categories.__test.setSnapshot({ area: "us", view: "keywords", category: "finance", entries: {} });
  const withoutTrends = renderToStaticMarkup(React.createElement(ui.categories.default));
  assert.match(withoutTrends, /data-search-demand-workspace=""[^>]*data-area="us"[^>]*data-category="finance"[^>]*data-mode="top"/);
  assert.doesNotMatch(withoutTrends, /Loading Google Trends|Live Google Trends.*unavailable/);
});

await test("New comparison labels retain New York time without implying early or permanent demand", async () => {
  const ui = await loadUi(); const label = ui.demandPanel.newSinceLabel;
  assert.equal(label("2026-12-06T12:05:00.000Z", "2026-12-07T00:50:00.000Z"), "since this morning");
  assert.equal(label("2026-12-07T00:05:00.000Z", "2026-12-07T12:50:00.000Z"), "since last night");
  assert.equal(label("2026-12-04T12:05:00.000Z", "2026-12-07T00:50:00.000Z"), "since Dec 4, 7:05 AM");
  assert.equal(label(undefined, "2026-12-07T00:50:00.000Z"), null);
});

await test("the demand loader reads the scheduled collection for its area, else the 2026-12-05 file", async () => {
  const ui = await loadUi();
  const file = JSON.parse(await readFile(new URL("../public/data/search-demand-snapshot.json", import.meta.url), "utf8"));
  const scheduled = { ...file, id: "scheduled", datasets: file.datasets.filter(({ area }) => area === "new-york") };
  const urls = [];
  const fetchFrom = (answers) => async (url) => { urls.push(url); const answer = answers[url.split("?")[0]];
    return answer === undefined ? new Response("missing", { status: 404 }) : Response.json(answer); };
  assert.equal((await ui.demandPanel.loadSearchDemand("new-york", fetchFrom({ "/api/search-demand": { snapshot: scheduled } }))).id, "scheduled");
  assert.deepEqual(urls, ["/api/search-demand?area=new-york"]);
  urls.length = 0;
  assert.equal((await ui.demandPanel.loadSearchDemand("california", fetchFrom({ "/api/search-demand": { snapshot: null },
    "/data/search-demand-snapshot.json": file }))).id, file.id, "Before the first collection: the static file");
  assert.deepEqual(urls, ["/api/search-demand?area=california", "/data/search-demand-snapshot.json"]);
  assert.equal(await ui.demandPanel.loadSearchDemand("us", fetchFrom({})), null);
  urls.length = 0;
  assert.equal((await ui.demandPanel.loadSearchDemand("us", fetchFrom({ "/api/search-demand": { snapshot: scheduled } }))).id, "scheduled",
    "A failed load is retried later");
});

await test("International passes one area to its independent DataForSEO workspace", async () => {
  const ui = await loadUi(); const data = snapshot("international", ["Shared"]);
  const html = render(ui, data, response(data), { view: "dataforseo", category: "sports" });
  assert.equal((html.match(/data-search-demand-workspace="/g) || []).length, 1);
  assert.equal(ui.workspaces[0].area, "international"); assert.equal(ui.workspaces[0].categoryId, "sports");
});

await test("California uses its own state source and saved ranking", async () => {
  const ui = await loadUi(); const data = snapshot("california", ["California trend"]);
  data.label = "California";
  const html = render(ui, data, response(data));
  assert.match(html, /<button[^>]*data-trends-area="california"[^>]*aria-pressed="true"/);
  assert.doesNotMatch(html, /The whole state\./);
  assert.match(html, /href="https:\/\/trends.google.com\/trending\?geo=US-CA&amp;/);
  assert.match(html, /California trend/); assert.doesNotMatch(html, /— Baseline/);
  assert.doesNotMatch(html, /trending\?geo=US&amp;/);
});

await test("all four areas are direct accessible buttons with one active choice and no menu", async () => {
  const ui = await loadUi(); const data = snapshot();
  const html = render(ui, data, response(data));
  const areaChoices = [...html.matchAll(/data-trends-area="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(areaChoices, ["new-york", "california", "us", "international"]);
  assert.equal(ui.nodes.filter(({ props }) => props["data-trends-area"] && props["aria-pressed"]).length, 1);
  assert.match(html, /role="group"[^>]*aria-label="Search area"/);
  assert.doesNotMatch(html, /<select|<option/);
  assert.doesNotMatch(html, /Los Angeles|New York City|los-angeles|new-york-city|Open Google Trends Explore/);
});

await test("New York State retains its native statewide ranking", async () => {
  const ui = await loadUi(); const data = snapshot("new-york", ["New York State trend"]);
  data.label = "New York State";
  const html = render(ui, data, response(data));
  assert.match(html, /href="https:\/\/trends.google.com\/trending\?geo=US-NY&amp;/);
  assert.match(html, /New York State trend/); assert.doesNotMatch(html, /— Baseline/);
  assert.doesNotMatch(html, /The whole state\./);
  assert.doesNotMatch(html, /Los Angeles|New York City|trends\/explore/);
});

await test("category tabs use current order (Sports last) without changing saved snapshots", async () => {
  const ui = await loadUi(); const data = snapshot();
  const oldOrder = ["all", "news", "sports", "tech", "finance", "entertainment", "lifestyle"];
  const expected = ["all", "news", "finance", "tech", "lifestyle", "entertainment", "sports"];
  data.categories = oldOrder.map((id) => ({ ...data.categories[0], id,
    label: googleTrends.GOOGLE_TRENDS_CATEGORIES.find((category) => category.id === id).label }));
  const trial = response(data); const html = render(ui, data, trial);
  const categoryButtons = ui.nodes.filter(({ type, props }) => type === "button" && String(props.className).split(" ").includes("tab"));
  assert.deepEqual(categoryButtons.map(({ props }) => props.children), expected.map((id) => googleTrends.GOOGLE_TRENDS_CATEGORIES.find((category) => category.id === id).label));
  assert.equal((html.match(/data-google-trend="/g) || []).length, data.categories[0].trends.length,
    "All shows the global list only once");
  assert.deepEqual(data.categories.map(({ id }) => id), oldOrder, "leave source snapshots unchanged");
  assert.deepEqual(trial.categories.map(({ id }) => id), oldOrder, "leave trial comparisons unchanged");
});

await test("first saved collection keeps its baseline in data without cluttering trend rows", async () => {
  const ui = await loadUi(); const data = snapshot(); const trial = response(data);
  const html = render(ui, data, trial);
  assert.equal(ui.categories.__test.rankMovement(trial, data, "all", data.categories[0].trends[0], 1).kind, "baseline");
  assert.doesNotMatch(html, /— Baseline|No comparison|Rank comparison is unavailable|rankExplanation/);
});

await test("real backend comparisons render gains, losses and new entries while unchanged ranks remain quiet", async () => {
  const ui = await loadUi();
  const before = snapshot("us", ["Alpha", "Beta", "Gamma", "Steady"], beforeAt);
  const data = snapshot("us", ["Beta", "New", "Alpha", "Steady"]);
  const trial = response(data, before); const html = render(ui, data, trial);
  for (const label of ["↑ +1 rank", "↓ −2 ranks", "+ New"]) assert.ok(html.includes(label), label);
  assert.doesNotMatch(html, /= 0 ranks/);
  assert.match(html, /Gained 1 place, from rank 2 to 1/);
  assert.match(html, /New entry at rank 2 since the previous collection/);
  assert.equal(ui.categories.__test.rankMovement(trial, data, "all", data.categories[0].trends[3], 4).kind, "stable");
  assert.equal(ui.categories.__test.rankMovement(trial, { ...data, area: "new-york" }, "all", data.categories[0].trends[0], 1), null);
  assert.equal(ui.categories.__test.rankMovement(trial, { ...data, collectedAt: beforeAt }, "all", data.categories[0].trends[0], 1), null);
  assert.equal(ui.categories.__test.rankMovement(trial, data, "sports", data.categories[0].trends[0], 1), null);
});

await test("changed international country coverage suppresses movement badges", async () => {
  const ui = await loadUi();
  const before = snapshot("international", ["Alpha", "Beta"], beforeAt, ["US", "FR"]);
  const data = snapshot("international", ["Beta", "Alpha"], at, ["US", "CA"]);
  const trial = response(data, before, { comparisonComparable: false, comparisonReason: "coverage_changed" });
  const html = render(ui, data, trial);
  const movement = ui.categories.__test.rankMovement(trial, data, "all", data.categories[0].trends[0], 1);
  assert.equal(movement.kind, "unavailable"); assert.match(movement.description, /same country coverage/);
  assert.doesNotMatch(html, /↑ \+|↓ −|\+ New/);
});

await test("collection metadata remains compact and the saved timestamp stays truthful", async () => {
  const ui = await loadUi(); const data = snapshot(); const trial = response(data);
  trial.trial.lastCollectedAt = "2026-12-01T15:04:00.000Z";
  const active = render(ui, data, trial);
  assert.doesNotMatch(active, /Continuous tracking|Last saved ranking|retained for up to|Tracking ends|dateTime="2026-12-01T15:04:00.000Z"/);
  assert.match(active, /Dec 1/);
  const pending = render(ui, data, { ...trial, collectedAt: null, trial: { ...trial.trial, nextCollectionAt: null } });
  assert.doesNotMatch(pending, /Invalid Date/);
});

function newsFeeds() {
  const items = Array.from({ length: 6 }, (_, i) => ({ title: `US headline ${i + 1}`,
    link: `https://news.google.com/articles/${i}`, source: `Publisher ${i + 1}`, pubDate: beforeAt }));
  return { us: { label: "Google News · US edition, English", collectedAt: at,
    categories: [{ id: "all", label: "All", items, collectedAt: at, unavailable: false }] },
  international: { label: "Google News · International topics, English · US edition", collectedAt: at,
    categories: [{ id: "all", label: "All", items: [{ ...items[0], title: "International headline" }], collectedAt: at }] } };
}

await test("integrated news feed labels its edition, publication times and separate measurement", async () => {
  const ui = await loadUi(); const data = snapshot();
  const html = render(ui, data, response(data, null, { newsFeeds: newsFeeds() }));
  assert.match(html, /Latest headlines · All/); assert.match(html, /US edition, English/);
  assert.match(html, /News collected/); assert.match(html, /Publication times are shown below/);
  assert.match(html, /News coverage is separate from the Google search ranking/);
  assert.match(html, /Publisher 1/); assert.match(html, /<time dateTime="2026-12-01T14:50:00.000Z"/);
  assert.match(html, /US headline 5/); assert.doesNotMatch(html, /US headline 6|International headline/);
  assert.match(html, /Show 6 headlines/);
  const international = renderToStaticMarkup(React.createElement(ui.feed.default, { area: "international", trial: { newsFeeds: newsFeeds() } }));
  assert.match(international, /International topics, English · US edition/);
  assert.match(international, /International headline/); assert.doesNotMatch(international, /US headline/);
});

await test("an unavailable news category remains visible even without cached headlines", async () => {
  const ui = await loadUi(); const feeds = newsFeeds();
  feeds.us.categories[0] = { ...feeds.us.categories[0], items: [], unavailable: true, collectedAt: null };
  const html = renderToStaticMarkup(React.createElement(ui.feed.default, { trial: { newsFeeds: feeds } }));
  assert.match(html, /unavailable|could not|failed/i); assert.ok(html.length > 0);
});

await test("one shared ten-minute refresh preserves independent sources and rejects stale rank labels", async () => {
  const ui = await loadUi(); const api = ui.categories.__test;
  const original = { window: globalThis.window, localStorage: globalThis.localStorage, fetch: globalThis.fetch };
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem() { return null; } };
  const stopFirst = api.subscribe(() => {}); const stopSecond = api.subscribe(() => {});
  try {
    assert.deepEqual(ui.schedule(), { interval: 600000, starts: 1, stops: 0 });
    const data = snapshot(); const trial = response(data); const calls = [];
    globalThis.fetch = async (url) => {
      calls.push(url);
      return url.startsWith("/api/google-trends") ? Response.json({}, { status: 503 }) : Response.json(trial);
    };
    await ui.run(new AbortController().signal);
    assert.equal(calls.length, 2); assert.equal(api.getSnapshot().entries.us.unavailable, false);
    assert.equal(api.getSnapshot().entries.us.data.collectedAt, data.collectedAt);
    const newer = { ...data, collectedAt: "2026-12-01T15:11:00.000Z" };
    globalThis.fetch = async (url) => url.startsWith("/api/google-trends") ? Response.json(newer) : Response.json({}, { status: 503 });
    await ui.run(new AbortController().signal);
    const cached = api.getSnapshot().entries.us;
    assert.equal(cached.trialUnavailable, true); assert.equal(cached.trial.collectedAt, at);
    assert.equal(cached.data.collectedAt, newer.collectedAt);
    assert.equal(api.rankMovement(cached.trial, cached.data, "all", data.categories[0].trends[0], 1), null);
    globalThis.fetch = async () => Response.json({}, { status: 503 });
    await ui.run(new AbortController().signal);
    assert.equal(api.getSnapshot().entries.us.data.collectedAt, newer.collectedAt);
    assert.equal(api.getSnapshot().entries.us.unavailable, true);
  } finally {
    stopFirst(); stopSecond(); Object.assign(globalThis, original);
  }
  assert.equal(ui.schedule().stops, 1);
});

await test("an open tab receives new saved keywords every ten minutes and catches up on return without writes", async () => {
  const page = new EventTarget(); page.visibilityState = "visible";
  const view = new EventTarget(); const timers = new Map(); let timerId = 0;
  view.setInterval = (run, delay) => { assert.equal(delay, 600000); timers.set(++timerId, run); return timerId; };
  view.clearInterval = (id) => timers.delete(id);
  const ui = await loadUi({ refreshFactory: (run, options) => startVisibleRefresh(run, { ...options, window: view, document: page }) });
  const api = ui.categories.__test;
  const original = { window: globalThis.window, localStorage: globalThis.localStorage, fetch: globalThis.fetch };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const dates = [at, "2026-12-01T15:10:00.000Z", "2026-12-01T15:20:00.000Z"];
  let version = 0; const calls = [];
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem() { return "us"; } };
  globalThis.fetch = async (url, options) => {
    calls.push({ url, method: options.method || "GET", cache: options.cache });
    const data = snapshot("us", [version ? `Fresh keyword ${version}` : "Original keyword"], dates[version]);
    const saved = response(data, null, { trial: { mode: "continuous", status: "active", intervalMinutes: 10,
      startedAt: "2026-11-01T00:00:00.000Z", endsAt: null, maxCollections: null,
      lastCollectedAt: "2026-12-01T15:21:00.000Z", nextCollectionAt: "2026-12-01T15:30:00.000Z" } });
    return Response.json(url.startsWith("/api/google-trends") ? data : saved);
  };
  const stopFirst = api.subscribe(() => {}); const stopSecond = api.subscribe(() => {});
  try {
    await settle(); assert.equal(calls.length, 2); assert.equal(api.getSnapshot().entries.us.data.collectedAt, at);
    version = 1; for (const run of timers.values()) run(); await settle();
    assert.equal(calls.length, 4); assert.equal(api.getSnapshot().entries.us.data.collectedAt, dates[1]);
    let html = renderToStaticMarkup(React.createElement(ui.categories.default));
    assert.match(html, /Fresh keyword 1/); assert.doesNotMatch(html, /Continuous tracking/); assert.match(html, /Dec 1/);
    assert.doesNotMatch(html, /Original keyword|24-hour tracking trial|Tracking ends|>Completed<|dateTime="2026-12-01T15:21:00.000Z"/);
    page.visibilityState = "hidden"; version = 2; for (const run of timers.values()) run(); await settle();
    assert.equal(calls.length, 4); assert.equal(api.getSnapshot().entries.us.data.collectedAt, dates[1]);
    page.visibilityState = "visible"; page.dispatchEvent(new Event("visibilitychange")); await settle();
    assert.equal(calls.length, 6); assert.equal(api.getSnapshot().entries.us.data.collectedAt, dates[2]);
    html = renderToStaticMarkup(React.createElement(ui.categories.default)); assert.match(html, /Fresh keyword 2/);
    assert.ok(calls.every(({ method, cache }) => method === "GET" && cache === "no-store"));
    assert.deepEqual(ui.schedule(), { interval: 600000, starts: 1, stops: 0 });
  } finally { stopFirst(); stopSecond(); Object.assign(globalThis, original); }
  assert.equal(timers.size, 0); assert.equal(ui.schedule().stops, 1);
});

await test("retired city preferences migrate to their parent states before any request", async () => {
  const original = { window: globalThis.window, localStorage: globalThis.localStorage, fetch: globalThis.fetch };
  try {
    for (const [removed, parent] of [["los-angeles", "california"], ["new-york-city", "new-york"]]) {
      const ui = await loadUi(); const api = ui.categories.__test;
      const writes = []; const calls = [];
      globalThis.window = { addEventListener() {}, removeEventListener() {} };
      globalThis.localStorage = { getItem() { return removed; }, setItem(key, value) { writes.push(value); } };
      const data = snapshot(parent, [`${parent} trend`]);
      globalThis.fetch = async (url) => {
        calls.push(url); return Response.json(url.startsWith("/api/google-trends") ? data : response(data));
      };
      const stop = api.subscribe(() => {});
      try {
        assert.equal(api.getSnapshot().area, parent);
        assert.deepEqual(writes, [parent], "persist the migrated preference once");
        await ui.run(new AbortController().signal);
        assert.deepEqual(calls, [`/api/google-trends?area=${parent}`, `/api/news-trial?area=${parent}`]);
        assert.equal(api.getSnapshot().entries[removed], undefined);
        assert.equal(api.getSnapshot().entries[parent].trial.trial.endsAt, response(data).trial.endsAt);
      } finally { stop(); }
    }
  } finally {
    Object.assign(globalThis, original);
  }
});

await test("cross-tab city preference migration avoids removed requests and synchronization loops", async () => {
  const ui = await loadUi(); const api = ui.categories.__test;
  const original = { window: globalThis.window, localStorage: globalThis.localStorage, fetch: globalThis.fetch };
  const writes = []; const calls = []; const listeners = new Map();
  globalThis.window = {
    addEventListener(name, callback) { listeners.set(name, callback); },
    removeEventListener(name) { listeners.delete(name); }
  };
  globalThis.localStorage = { getItem() { return "us"; }, setItem(key, value) { writes.push(value); } };
  globalThis.fetch = async (url) => {
    calls.push(url);
    const area = new URL(url, "https://example.test").searchParams.get("area");
    const data = snapshot(area);
    return Response.json(url.startsWith("/api/google-trends") ? data : response(data));
  };
  const stop = api.subscribe(() => {});
  try {
    await ui.run(new AbortController().signal);
    const storageChanged = listeners.get("storage");
    for (const [removed, parent] of [["los-angeles", "california"], ["new-york-city", "new-york"]]) {
      calls.length = 0;
      storageChanged({ key: "cafe:google-trends:area", newValue: removed });
      assert.equal(api.getSnapshot().area, parent);
      await ui.run(new AbortController().signal);
      assert.deepEqual(calls, [`/api/google-trends?area=${parent}`, `/api/news-trial?area=${parent}`]);
      const before = { ...ui.schedule(), writes: writes.length };
      storageChanged({ key: "cafe:google-trends:area", newValue: parent });
      assert.deepEqual({ ...ui.schedule(), writes: writes.length }, before, "the migrated storage event causes no new write or refresh");
    }
    assert.deepEqual(writes, ["california", "new-york"]);
    assert.ok(api.getSnapshot().entries.us.data);
    assert.ok(api.getSnapshot().entries.california.data);
    assert.ok(api.getSnapshot().entries["new-york"].data);
    storageChanged({ key: null, newValue: null });
    assert.equal(api.getSnapshot().area, "us", "clearing preferences restores the default");
  } finally {
    stop(); Object.assign(globalThis, original);
  }
});

function browserLocation(url) {
  const listeners = new Map();
  const location = { href: url };
  const history = { state: { retained: true }, replacements: [],
    replaceState(state, title, next) { this.state = state; location.href = String(next); this.replacements.push(location.href); } };
  return { listeners, window: { location, history,
    addEventListener(name, listener) { listeners.set(name, listener); },
    removeEventListener(name) { listeners.delete(name); } } };
}

await test("all three source tabs cycle with the keyboard and preserve area and category filters", async () => {
  const ui = await loadUi(); const api = ui.categories.__test;
  const original = { window: globalThis.window };
  const browser = browserLocation("https://www.dinelliscafe.com/?keep=public#google-trends");
  globalThis.window = browser.window;
  try {
    render(ui, snapshot("new-york"), response(snapshot("new-york")));
    const source = () => ui.nodes.findLast(({ type, props }) => type === "button" && props.role === "tab" && props["aria-selected"]);
    const focused = []; let prevented = 0; let stopped = 0;
    const keyEvent = (key) => ({ key, preventDefault() { prevented++; }, stopPropagation() { stopped++; },
      currentTarget: { parentElement: { querySelector(selector) { return { focus() { focused.push(selector); } }; } } } });
    const pressSource = (key, expected) => {
      source().props.onKeyDown(keyEvent(key));
      assert.equal(api.getSnapshot().view, expected);
      assert.equal(new URL(browser.window.location.href).searchParams.get("cafeView"), expected === "trends" ? null : expected);
      assert.match(focused.at(-1), new RegExp(`source-${expected}`));
      renderToStaticMarkup(React.createElement(ui.categories.default));
    };
    pressSource("ArrowRight", "dataforseo");
    pressSource("ArrowRight", "keywords");
    pressSource("ArrowRight", "trends");
    pressSource("ArrowLeft", "keywords");
    pressSource("Home", "trends");
    pressSource("End", "keywords");
    assert.equal(new URL(browser.window.location.href).searchParams.get("cafeArea"), "new-york");
    assert.equal(new URL(browser.window.location.href).searchParams.get("keep"), "public");
    const category = ui.nodes.findLast(({ type, props }) => type === "button" && props.children === "All");
    category.props.onKeyDown(keyEvent("ArrowLeft"));
    assert.equal(api.getSnapshot().category, "sports");
    assert.equal(new URL(browser.window.location.href).searchParams.get("cafeView"), "keywords");
    assert.equal(new URL(browser.window.location.href).searchParams.get("cafeCategory"), "sports");
    pressSource("ArrowLeft", "dataforseo");
    assert.equal(api.getSnapshot().category, "sports");
    assert.equal(ui.schedule().starts, 0, "Source and category switches never collect new data");
    assert.equal(prevented, 8); assert.equal(stopped, 8);
    const state = api.getSnapshot(); api.selectView("invalid"); assert.equal(api.getSnapshot(), state);
  } finally { Object.assign(globalThis, original); }
});

await test("DataForSEO and Top keywords URLs open their source before rendering, including the old preview alias", async () => {
  const original = { window: globalThis.window, localStorage: globalThis.localStorage };
  try {
    for (const view of ["dataforseo", "preview", "keywords"]) {
      const ui = await loadUi(); const api = ui.categories.__test;
      const expected = view === "preview" ? "dataforseo" : view;
      const browser = browserLocation(`https://www.dinelliscafe.com/?cafeArea=california&cafeCategory=finance&cafeView=${view}#google-trends`);
      globalThis.window = browser.window;
      globalThis.localStorage = { getItem() { return "us"; }, setItem() {} };
      const stop = api.subscribe(() => {});
      try {
        assert.equal(api.getSnapshot().view, expected); assert.equal(api.getSnapshot().area, "california");
        assert.equal(api.getSnapshot().category, "finance");
        const html = renderToStaticMarkup(React.createElement(ui.categories.default));
        assert.match(html, new RegExp(`source-${expected}"[^>]*aria-controls="[^\"]*source-panel-${expected}"[^>]*aria-selected="true"`));
        assert.match(html, /data-search-demand-workspace=""/);
        assert.equal(ui.workspaces.at(-1).mode, expected === "keywords" ? "top" : "rising");
        browser.window.location.href = "https://www.dinelliscafe.com/?cafeArea=california#google-trends";
        browser.listeners.get("popstate")(); assert.equal(api.getSnapshot().view, "trends");
        assert.equal(ui.schedule().starts, 1, "Switching source on the same area reuses the existing refresh");
      } finally { stop(); }
    }
  } finally { Object.assign(globalThis, original); }
});

await test("app URL area and category win before the first shared fetch without an initial US request", async () => {
  const ui = await loadUi(); const api = ui.categories.__test;
  const original = { window: globalThis.window, localStorage: globalThis.localStorage, fetch: globalThis.fetch };
  const browser = browserLocation("https://www.dinelliscafe.com/?cafeArea=new-york&cafeCategory=finance#google-trends");
  const calls = []; const writes = [];
  globalThis.window = browser.window;
  globalThis.localStorage = { getItem() { return "california"; }, setItem(key, value) { writes.push([key, value]); } };
  globalThis.fetch = async (url) => {
    calls.push(url);
    const area = new URL(url, "https://example.test").searchParams.get("area");
    const data = snapshot(area);
    data.categories.push({ ...data.categories[0], id: "finance", label: "Finance" });
    return Response.json(url.startsWith("/api/google-trends") ? data : response(data));
  };
  const stopFirst = api.subscribe(() => {}); const stopSecond = api.subscribe(() => {});
  try {
    assert.equal(api.getSnapshot().area, "new-york"); assert.equal(api.getSnapshot().category, "finance");
    assert.deepEqual(ui.schedule(), { interval: 600000, starts: 1, stops: 0 });
    await ui.run(new AbortController().signal);
    assert.deepEqual(calls, ["/api/google-trends?area=new-york", "/api/news-trial?area=new-york"]);
    assert.deepEqual(writes, [["cafe:google-trends:area", "new-york"]]);
    const html = renderToStaticMarkup(React.createElement(ui.categories.default));
    assert.match(html, /data-trends-area="new-york"[^>]*aria-pressed="true"/);
    assert.match(html, /class="tab category_finance activeTab"[^>]*aria-pressed="true"/);
    assert.match(html, /data-cafe-google-trends=""/);
    const before = ui.schedule();
    api.selectCategory("tech");
    assert.deepEqual(ui.schedule(), before, "switching an already loaded category needs no source fetch");
    assert.equal(new URL(browser.window.location.href).searchParams.get("cafeCategory"), "tech");
    assert.equal(new URL(browser.window.location.href).hash, "#google-trends");
    api.selectArea("california");
    assert.equal(api.getSnapshot().area, "california");
    assert.equal(new URL(browser.window.location.href).searchParams.get("cafeArea"), "california");
    assert.deepEqual(ui.schedule(), { interval: 600000, starts: 2, stops: 1 });
    api.selectArea("california");
    assert.deepEqual(ui.schedule(), { interval: 600000, starts: 2, stops: 1 }, "tapping the selected button does not restart its request");
    assert.ok(api.getSnapshot().entries["new-york"].data, "the previous area keeps its own cached snapshot");
    assert.deepEqual(browser.window.history.state, { retained: true });
  } finally { stopFirst(); stopSecond(); Object.assign(globalThis, original); }
  assert.equal(browser.listeners.size, 0);
});

await test("URL navigation updates both views once and invalid URL choices preserve saved preferences", async () => {
  const original = { window: globalThis.window, localStorage: globalThis.localStorage, fetch: globalThis.fetch };
  try {
    const ui = await loadUi(); const api = ui.categories.__test;
    const browser = browserLocation("https://www.dinelliscafe.com/?cafeArea=invalid&cafeCategory=invalid#newsletter");
    globalThis.window = browser.window;
    globalThis.localStorage = { getItem() { return "california"; }, setItem() {} };
    globalThis.fetch = async (url) => {
      const area = new URL(url, "https://example.test").searchParams.get("area"); const data = snapshot(area);
      return Response.json(url.startsWith("/api/google-trends") ? data : response(data));
    };
    const stop = api.subscribe(() => {});
    try {
      assert.equal(api.getSnapshot().area, "california"); assert.equal(api.getSnapshot().category, "all");
      browser.window.location.href = "https://www.dinelliscafe.com/?area=new-york&category=tech#google-trends";
      browser.listeners.get("popstate")();
      assert.equal(api.getSnapshot().area, "new-york"); assert.equal(api.getSnapshot().category, "tech");
      assert.deepEqual(ui.schedule(), { interval: 600000, starts: 2, stops: 1 });
      browser.listeners.get("hashchange")();
      assert.deepEqual(ui.schedule(), { interval: 600000, starts: 2, stops: 1 }, "duplicate URL notifications do not restart refreshes");
      await ui.run(new AbortController().signal);
      assert.equal(api.getSnapshot().entries["new-york"].data.area, "new-york");
    } finally { stop(); }
    const blocked = await loadUi();
    globalThis.window = browserLocation("https://www.dinelliscafe.com/?cafeArea=international&cafeCategory=sports#google-trends").window;
    globalThis.localStorage = { getItem() { throw new Error("Storage blocked"); }, setItem() { throw new Error("Storage blocked"); } };
    const unsubscribe = blocked.categories.__test.subscribe(() => {});
    assert.equal(blocked.categories.__test.getSnapshot().area, "international");
    assert.equal(blocked.categories.__test.getSnapshot().category, "sports");
    unsubscribe();
  } finally { Object.assign(globalThis, original); }
});

await test("a widget trend opens once in the visible New York finance view with the exact decoded keyword", async () => {
  const ui = await loadUi(); const api = ui.categories.__test;
  const original = { window: globalThis.window, localStorage: globalThis.localStorage, fetch: globalThis.fetch };
  const keyword = "Café & taux + marché / 纽约";
  const url = new URL("https://www.dinelliscafe.com/?cafeArea=new-york&cafeCategory=finance#google-trends");
  url.searchParams.set("cafeTrend", keyword);
  url.searchParams.set("cafeView", "keywords");
  const browser = browserLocation(url.href); const calls = [];
  globalThis.window = browser.window;
  globalThis.localStorage = { getItem() { return "california"; }, setItem() {} };
  globalThis.fetch = async (request) => {
    calls.push(request); const data = snapshot("new-york");
    data.categories.push({ ...data.categories[0], id: "finance", label: "Finance" });
    return Response.json(request.startsWith("/api/google-trends") ? data : response(data));
  };
  const stopFirst = api.subscribe(() => {}); const stopSecond = api.subscribe(() => {});
  try {
    const intent = api.getSnapshot().urlTrend;
    assert.equal(api.getSnapshot().view, "trends", "An exact trend link opens Google Trends even from Top keywords");
    assert.equal(intent.trend, keyword); assert.equal(intent.area, "new-york"); assert.equal(intent.category, "finance");
    assert.equal(api.getSnapshot().area, "new-york"); assert.equal(api.getSnapshot().category, "finance");
    await ui.run(new AbortController().signal);
    assert.deepEqual(calls, ["/api/google-trends?area=new-york", "/api/news-trial?area=new-york"]);
    let html = renderToStaticMarkup(React.createElement(ui.categories.default));
    const owner = html.match(/<section[^>]*aria-labelledby="([^"]+)-heading"/)[1];
    assert.equal(api.claimUrlTrend(intent.id, "hidden-desktop", { getClientRects: () => [], getBoundingClientRect: () => ({ width: 0 }) }), false);
    assert.equal(api.claimUrlTrend(intent.id, owner, { getClientRects: () => [{}], getBoundingClientRect: () => ({ width: 320 }) }), true);
    assert.equal(api.claimUrlTrend(intent.id, "other-instance", { getClientRects: () => [{}], getBoundingClientRect: () => ({ width: 320 }) }), false);
    html = renderToStaticMarkup(React.createElement(ui.categories.default));
    assert.match(html, /class="tab category_finance activeTab"[^>]*aria-pressed="true"/);
    assert.equal(ui.popups.at(-1).trend, keyword); assert.equal(ui.popups.at(-1).area, "new-york");
    const consumed = api.getSnapshot().urlTrend;
    browser.listeners.get("hashchange")(); browser.listeners.get("popstate")();
    await ui.run(new AbortController().signal);
    assert.equal(api.getSnapshot().urlTrend, consumed, "polling and duplicate URL events retain one claimed intention");
    assert.ok(calls.every((request) => request.endsWith("area=new-york")));
    assert.deepEqual(ui.schedule(), { interval: 600000, starts: 1, stops: 0 });
  } finally { stopFirst(); stopSecond(); Object.assign(globalThis, original); }
});

await test("closing a linked popup removes only cafeTrend and a subsequent identical widget link can open again", async () => {
  const ui = await loadUi(); const api = ui.categories.__test;
  const original = { window: globalThis.window, localStorage: globalThis.localStorage, fetch: globalThis.fetch };
  const url = new URL("https://www.dinelliscafe.com/?cafeArea=new-york&cafeCategory=finance&keep=public#google-trends");
  url.searchParams.set("cafeTrend", "social security benefits"); const originalLink = url.href;
  const browser = browserLocation(originalLink);
  globalThis.window = browser.window; globalThis.localStorage = { getItem() { return "us"; }, setItem() {} };
  globalThis.fetch = async (request) => {
    const data = snapshot("new-york"); return Response.json(request.startsWith("/api/google-trends") ? data : response(data));
  };
  const stop = api.subscribe(() => {});
  try {
    const firstId = api.getSnapshot().urlTrend.id;
    let html = renderToStaticMarkup(React.createElement(ui.categories.default));
    const owner = html.match(/<section[^>]*aria-labelledby="([^"]+)-heading"/)[1];
    api.claimUrlTrend(firstId, owner, { getClientRects: () => [{}], getBoundingClientRect: () => ({ width: 320 }) });
    renderToStaticMarkup(React.createElement(ui.categories.default));
    ui.popups.at(-1).onClose();
    assert.equal(api.getSnapshot().urlTrend, null);
    const closed = new URL(browser.window.location.href);
    assert.equal(closed.searchParams.has("cafeTrend"), false); assert.equal(closed.searchParams.get("keep"), "public");
    assert.equal(closed.searchParams.get("cafeArea"), "new-york"); assert.equal(closed.searchParams.get("cafeCategory"), "finance");
    assert.equal(closed.hash, "#google-trends");
    browser.listeners.get("hashchange")(); await ui.run(new AbortController().signal);
    assert.equal(api.getSnapshot().urlTrend, null);
    const count = ui.popups.length; renderToStaticMarkup(React.createElement(ui.categories.default)); assert.equal(ui.popups.length, count);
    browser.window.location.href = originalLink; browser.listeners.get("popstate")();
    assert.ok(api.getSnapshot().urlTrend.id > firstId); assert.equal(api.getSnapshot().urlTrend.trend, "social security benefits");
    browser.window.location.href = originalLink.replace("#google-trends", "#newsletter"); browser.listeners.get("hashchange")();
    assert.equal(api.getSnapshot().urlTrend, null); assert.equal(new URL(browser.window.location.href).searchParams.has("cafeTrend"), false);
  } finally { stop(); Object.assign(globalThis, original); }
});

await test("missing, oversized, duplicate or control-character cafeTrend values never create a popup", async () => {
  const original = { window: globalThis.window, localStorage: globalThis.localStorage };
  try {
    const cases = [null, "", "   ", "x".repeat(201), "line\nbreak", "tab\tbreak", "bad\u0000value", "bad\u007fvalue", "bad\u0085value"];
    for (const keyword of cases) {
      const ui = await loadUi(); const api = ui.categories.__test;
      const url = new URL("https://www.dinelliscafe.com/?cafeArea=new-york&cafeCategory=finance#google-trends");
      if (keyword !== null) url.searchParams.set("cafeTrend", keyword);
      globalThis.window = browserLocation(url.href).window;
      globalThis.localStorage = { getItem() { return "california"; }, setItem() {} };
      const stop = api.subscribe(() => {});
      assert.equal(api.getSnapshot().urlTrend, null, JSON.stringify(keyword)); assert.equal(api.getSnapshot().area, "new-york");
      stop();
    }
    for (const query of ["cafeArea=unknown&cafeCategory=finance&cafeTrend=valid", "cafeArea=los-angeles&cafeTrend=valid", "cafeArea=new-york-city&cafeTrend=valid", "cafeArea=new-york&cafeCategory=unknown&cafeTrend=valid", "cafeArea=new-york&cafeTrend=first&cafeTrend=second"]) {
      const ui = await loadUi(); const api = ui.categories.__test;
      globalThis.window = browserLocation(`https://www.dinelliscafe.com/?${query}#google-trends`).window;
      const stop = api.subscribe(() => {}); assert.equal(api.getSnapshot().urlTrend, null, query); stop();
    }
    const boundary = await loadUi(); const url = new URL("https://www.dinelliscafe.com/?cafeArea=california#google-trends");
    url.searchParams.set("cafeTrend", "x".repeat(200)); globalThis.window = browserLocation(url.href).window;
    const stop = boundary.categories.__test.subscribe(() => {});
    assert.equal(boundary.categories.__test.getSnapshot().urlTrend.trend.length, 200);
    assert.equal(boundary.categories.__test.getSnapshot().urlTrend.category, "all"); stop();
  } finally { Object.assign(globalThis, original); }
});

for (const result of tests) {
  console.log(`${result.ok ? "PASS" : "FAIL"} ${result.name}`);
  if (!result.ok) console.error(result.error);
}
if (tests.some(({ ok }) => !ok)) process.exitCode = 1;
