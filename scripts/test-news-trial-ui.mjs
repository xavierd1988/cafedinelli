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
  const feed = await compile("GoogleNewsLiveFeed.jsx");
  const demandPanel = await compile("TrendsDemandPanel.jsx");
  // The desk reads DataForSEO through useSearchDemand; tests set its state.
  const demand = { value: { snapshot: null, loading: false } };
  const popup = await compile("GoogleTrendsPopup.jsx");
  const categories = await compile("GoogleTrendsCategories.jsx", `
    export const __test = { subscribe, selectArea, selectCategory, getSnapshot, rankMovement, TrackingStatus,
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
  return { categories, feed, popup, popups, demand, demandPanel, run: (signal) => refresh(signal),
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
function render(ui, data, trial) {
  ui.categories.__test.setSnapshot({ area: data.area,
    entries: { [data.area]: { data, trial, loading: false, unavailable: false, trialUnavailable: false } } });
  return renderToStaticMarkup(React.createElement(ui.categories.default));
}

await test("each trend shows the searches people type, and the popup lists them as Google searches", async () => {
  const ui = await loadUi(); const data = snapshot("us", ["Epic Games", "Quiet trend"]);
  const queries = ["fortnite", "is fortnite down", "fortnite server status", "when will fortnite be back up", "fortnite status"];
  for (const category of data.categories) category.trends[0].queries = queries;
  const html = render(ui, data, response(data));
  assert.match(html, /People type<\/span><span class="phrase">fortnite<\/span><span class="phrase phraseQuestion">is fortnite down<\/span>/);
  const row = html.slice(html.indexOf("People type"), html.indexOf('<span class="metrics">', html.indexOf("People type")));
  assert.equal((row.match(/<span class="phrase[^"]*">/g) || []).length, 5, "Every search is shown, none cut");
  assert.match(html, /Signals: Need\. People also search/);
  assert.match(html, /aria-label="Rank 1\. Epic Games\.[^"]*People also search: fortnite, is fortnite down, fortnite server status\. Open related news\."/);
  assert.doesNotMatch(html, /Rank 2\. Quiet trend\.[^"]*People also search/, "Older snapshots without searches render as before");
  assert.deepEqual(ui.categories.__test.popupQueries(data, "Epic Games"), queries);
  assert.deepEqual(ui.categories.__test.popupQueries(data, "Quiet trend"), []);
  assert.deepEqual(ui.categories.__test.popupQueries(null, "Epic Games"), []);
  const popup = renderToStaticMarkup(React.createElement(ui.popup.default, { trend: "Epic Games", queries, onClose() {} }));
  assert.match(popup, /What people search/);
  assert.match(popup, /href="https:\/\/www\.google\.com\/search\?q=is%20fortnite%20down" target="_blank" rel="noopener noreferrer">is fortnite down</);
  assert.equal((popup.match(/class="gtp-query"/g) || []).length, 5);
  assert.doesNotMatch(renderToStaticMarkup(React.createElement(ui.popup.default, { trend: "Epic Games", onClose() {} })), /What people search/);
});

await test("the desk stacks every rubric, Sports last, and crosses each spike with DataForSEO demand", async () => {
  const ui = await loadUi();
  const demandSnapshot = JSON.parse(await readFile(new URL("../public/data/search-demand-snapshot.json", import.meta.url), "utf8"));
  ui.demand.value = { snapshot: demandSnapshot, loading: false };
  const collectedAt = "2026-12-06T17:40:00.000Z";
  const trend = (title, categoryIds, extra = {}) => ({ title, volume: 1000, categoryIds, startedAt: "2026-12-06T12:00:00.000Z", ...extra });
  const groups = {
    news: [trend("chuck schumer", [14], { queries: ["chuck schumer retirement", "how old is chuck schumer", "t"], zones: ["new-york", "california", "us", "international"] }),
      trend("wind advisory", [20], { volume: 10000, endedAt: "2026-12-06T14:10:00.000Z", queries: [] })],
    finance: [trend("warren buffett family holiday gifts", [3], { volume: 5000, growth: 1000 }),
      trend("goldman sachs nvidia stock rating", [3], { volume: 100, growth: 800, startedAt: "2026-12-06T17:10:00.000Z", zones: ["new-york", "california", "us"] })],
    tech: [], lifestyle: [trend("alpha-gal syndrome", [7])],
    entertainment: [trend("fortnite infinite", [6], { queries: ["is fortnite down", "fortnite server status"] })],
    sports: [trend("athletic vs real madrid", [17], { volume: 20000 })]
  };
  const data = { area: "new-york", label: "New York State", collectedAt, hours: 24,
    categories: ["all", ...Object.keys(groups)].map((id) => {
      const trends = id === "all" ? Object.values(groups).flat() : groups[id];
      return { id, label: googleTrends.GOOGLE_TRENDS_CATEGORIES.find((category) => category.id === id).label, total: trends.length, trends };
    }) };
  const html = render(ui, data, response(data));
  assert.deepEqual([...html.matchAll(/data-desk-rubric="([a-z]+)"/g)].map((match) => match[1]),
    ["news", "finance", "tech", "lifestyle", "entertainment", "sports"]);
  assert.equal((html.match(/data-google-trend="/g) || []).length, 7, "Nothing is filtered out");
  const row = (title) => html.slice(html.indexOf(`data-google-trend="${title}"`), html.indexOf("</button>", html.indexOf(`data-google-trend="${title}"`)));
  const signals = (title) => [...row(title).matchAll(/class="signal signal_[a-z]+">([^<]+)</g)].map((match) => match[1]);
  assert.deepEqual(signals("warren buffett family holiday gifts"), ["Confirmed", "Everyday demand"]);
  assert.deepEqual(signals("goldman sachs nvidia stock rating"), ["Early", "In 3 zones", "Everyday demand"]);
  assert.deepEqual(signals("chuck schumer"), ["Need", "In 4 zones"]);
  assert.deepEqual(signals("wind advisory"), ["Flash in the pan"]);
  assert.doesNotMatch(row("chuck schumer"), /class="phrase">t</, "Function words are not shown");
  assert.match(row("chuck schumer"), /phraseQuestion">how old is chuck schumer/);
  assert.match(row("fortnite infinite"), /phraseQuestion">is fortnite down/);
  const section = (id) => html.slice(html.indexOf(`data-desk-rubric="${id}"`), html.indexOf("</section>", html.indexOf(`data-desk-rubric="${id}"`)));
  assert.match(section("news"), /warren buffett<\/span><span class="signal signal_confirmed"[^>]*>Confirmed<\/span><\/span><span class="risingValue">\+13,600%/);
  assert.match(section("news"), /everydayMatched"[^>]*>warren buffett<span class="spikingMark"> ↔ spiking/);
  assert.match(section("tech"), /No spike in this rubric/);
  assert.match(section("tech"), /everydayMatched"[^>]*>nvidia<span class="spikingMark"> ↔ spiking/);
  assert.match(section("entertainment"), /Not collected by DataForSEO yet/);
  assert.match(section("sports"), /Everyday · Sports/);
  assert.doesNotMatch(section("lifestyle"), /Everyday · Sports/, "Sports demand is shown under Sports only");
  ui.demand.value = { snapshot: null, loading: false };
  assert.match(render(ui, data, response(data)), /DataForSEO data is unavailable right now/, "Spikes still show without DataForSEO");
});

await test("phrases missing from the previous collection are marked New, with the count", async () => {
  const ui = await loadUi();
  const label = ui.demandPanel.newSinceLabel;
  assert.equal(label("2026-12-06T12:05:00.000Z", "2026-12-07T00:50:00.000Z"), "since this morning");
  assert.equal(label("2026-12-07T00:05:00.000Z", "2026-12-07T12:50:00.000Z"), "since last night");
  assert.equal(label("2026-12-04T12:05:00.000Z", "2026-12-07T00:50:00.000Z"), "since Dec 4, 7:05 AM");
  assert.equal(label(undefined, "2026-12-07T00:50:00.000Z"), null);
  const file = JSON.parse(await readFile(new URL("../public/data/search-demand-snapshot.json", import.meta.url), "utf8"));
  const snapshot = structuredClone(file);
  snapshot.collectedAt = "2026-12-07T00:50:00.000Z";
  snapshot.comparedWith = "2026-12-06T12:05:00.000Z";
  const news = snapshot.datasets.find(({ area, category }) => area === "new-york" && category === "news");
  const row = news.groups.flatMap(({ rising }) => rising).find(({ query }) => query === "warren buffett");
  row.isNew = true;
  const fresh = { query: "jobs report", value: 300, isNew: true };
  news.groups[0].rising.push(fresh);
  ui.demand.value = { snapshot, loading: false };
  const trend = { title: "warren buffett family holiday gifts", volume: 5000, growth: 1000, categoryIds: [3], startedAt: "2026-12-06T22:00:00.000Z" };
  const byRubric = { news: [], finance: [trend], tech: [], lifestyle: [], entertainment: [], sports: [] };
  const data = { area: "new-york", label: "New York State", collectedAt: "2026-12-07T00:40:00.000Z", hours: 24,
    categories: ["all", ...Object.keys(byRubric)].map((id) => {
      const trends = id === "all" ? Object.values(byRubric).flat() : byRubric[id];
      return { id, label: googleTrends.GOOGLE_TRENDS_CATEGORIES.find((category) => category.id === id).label, total: trends.length, trends };
    }) };
  const html = render(ui, data, response(data));
  const section = html.slice(html.indexOf('data-desk-rubric="news"'), html.indexOf("</section>", html.indexOf('data-desk-rubric="news"')));
  assert.match(section, /warren buffett<\/span><span class="signal signal_confirmed"[^>]*>Confirmed<\/span><span class="signal signal_new"[^>]*>New<\/span>/);
  assert.match(section, /class="newCount">2 new since this morning</);
  assert.match(section, /New: not in the previous collection/);
  assert.equal((section.match(/signal_new/g) || []).length, 1, "New beside Confirmed");
  assert.match(section, new RegExp(`${fresh.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</span><span class="signal signal_ahead"[^>]*>Ahead of everyone<`), "New and not spiking: ahead");
  assert.equal((section.match(/signal_ahead/g) || []).length, 1, "A rising phrase that is not new is not ahead of anyone");
});

await test("the demand column reads the scheduled collection for its area, else the 2026-12-05 file", async () => {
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

await test("International shows DataForSEO one country at a time with a country picker", async () => {
  const ui = await loadUi();
  ui.demand.value = { snapshot: JSON.parse(await readFile(new URL("../public/data/search-demand-snapshot.json", import.meta.url), "utf8")), loading: false };
  const data = snapshot("international", ["Shared"]);
  const html = render(ui, data, response(data));
  assert.match(html, /<label class="countryPicker"><span>Country<\/span><select><option value="US" selected="">United States<\/option>/);
  assert.equal((html.match(/<option value="/g) || []).length / (html.match(/<label class="countryPicker">/g) || []).length, 20);
});

await test("California uses its own state source, hint and saved ranking", async () => {
  const ui = await loadUi(); const data = snapshot("california", ["California trend"]);
  data.label = "California";
  const html = render(ui, data, response(data));
  assert.match(html, /<button[^>]*data-trends-area="california"[^>]*aria-pressed="true"/);
  assert.match(html, /The whole state\./);
  assert.match(html, /href="https:\/\/trends.google.com\/trending\?geo=US-CA&amp;/);
  assert.match(html, /California trend/); assert.match(html, /— Baseline/);
  assert.doesNotMatch(html, /trending\?geo=US&amp;/);
});

await test("all four areas are direct accessible buttons with one active choice and no menu", async () => {
  const ui = await loadUi(); const data = snapshot();
  const html = render(ui, data, response(data));
  const areaChoices = [...html.matchAll(/data-trends-area="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(areaChoices, ["us", "new-york", "california", "international"]);
  assert.equal([...html.matchAll(/aria-pressed="true"/g)].length, 1);
  assert.match(html, /role="group"[^>]*aria-labelledby="[^"]+-area-label"/);
  assert.doesNotMatch(html, /<select|<option/);
  assert.doesNotMatch(html, /Los Angeles|New York City|los-angeles|new-york-city|Open Google Trends Explore/);
});

await test("New York State retains its native statewide ranking", async () => {
  const ui = await loadUi(); const data = snapshot("new-york", ["New York State trend"]);
  data.label = "New York State";
  const html = render(ui, data, response(data));
  assert.match(html, /href="https:\/\/trends.google.com\/trending\?geo=US-NY&amp;/);
  assert.match(html, /New York State trend/); assert.match(html, /— Baseline/);
  assert.match(html, /The whole state\./);
  assert.doesNotMatch(html, /Los Angeles|New York City|trends\/explore/);
});

await test("tabs and desk rubrics use current order (Sports last) even when the saved snapshot uses the old order", async () => {
  const ui = await loadUi(); const data = snapshot();
  const oldOrder = ["all", "news", "sports", "tech", "finance", "entertainment", "lifestyle"];
  const expected = ["all", "news", "finance", "tech", "lifestyle", "entertainment", "sports"];
  data.categories = oldOrder.map((id) => ({ ...data.categories[0], id,
    label: googleTrends.GOOGLE_TRENDS_CATEGORIES.find((category) => category.id === id).label }));
  const trial = response(data); const html = render(ui, data, trial);
  const tabOrder = [...html.matchAll(/role="tab"[^>]*id="[^"]+-tab-([a-z]+)"/g)].map((match) => match[1]);
  assert.deepEqual(tabOrder, expected);
  assert.deepEqual([...html.matchAll(/data-desk-rubric="([a-z]+)"/g)].map((match) => match[1]), expected.slice(1),
    "All stacks every rubric in the current order");
  assert.deepEqual(data.categories.map(({ id }) => id), oldOrder, "leave source snapshots unchanged");
  assert.deepEqual(trial.categories.map(({ id }) => id), oldOrder, "leave trial comparisons unchanged");
});

await test("first saved collection displays a baseline, not a failed comparison", async () => {
  const ui = await loadUi(); const data = snapshot();
  const html = render(ui, data, response(data));
  assert.match(html, /— Baseline/); assert.match(html, /first saved collection establishes a baseline/i);
  assert.doesNotMatch(html, /No comparison|Rank comparison is unavailable/);
});

await test("real backend comparisons render gains, losses, new entries and unchanged ranks", async () => {
  const ui = await loadUi();
  const before = snapshot("us", ["Alpha", "Beta", "Gamma", "Steady"], beforeAt);
  const data = snapshot("us", ["Beta", "New", "Alpha", "Steady"]);
  const trial = response(data, before); const html = render(ui, data, trial);
  for (const label of ["↑ +1 rank", "↓ −2 ranks", "+ New", "= 0 ranks"]) assert.ok(html.includes(label), label);
  assert.match(html, /Gained 1 place, from rank 2 to 1/);
  assert.match(html, /New entry at rank 2 since the previous collection/);
  assert.equal(ui.categories.__test.rankMovement(trial, { ...data, area: "new-york" }, "all", data.categories[0].trends[0], 1), null);
  assert.equal(ui.categories.__test.rankMovement(trial, { ...data, collectedAt: beforeAt }, "all", data.categories[0].trends[0], 1), null);
  assert.equal(ui.categories.__test.rankMovement(trial, data, "sports", data.categories[0].trends[0], 1), null);
});

await test("changed international country coverage suppresses every movement badge", async () => {
  const ui = await loadUi();
  const before = snapshot("international", ["Alpha", "Beta"], beforeAt, ["US", "FR"]);
  const data = snapshot("international", ["Beta", "Alpha"], at, ["US", "CA"]);
  const trial = response(data, before, { comparisonComparable: false, comparisonReason: "coverage_changed" });
  const html = render(ui, data, trial);
  assert.match(html, /— Coverage changed/); assert.match(html, /two collections with the same country coverage/);
  assert.doesNotMatch(html, /↑ \+|↓ −|\+ New/);
});

await test("continuous tracking has no trial end and shows the saved area's collection and next schedule", async () => {
  const ui = await loadUi(); const data = snapshot(); const trial = response(data);
  trial.trial.lastCollectedAt = "2026-12-01T15:04:00.000Z";
  const active = render(ui, data, trial);
  assert.match(active, /Continuous tracking/); assert.match(active, /Last saved ranking/); assert.match(active, /Every 10 minutes/);
  assert.match(active, /dateTime="2026-12-01T15:00:00.000Z"/);
  assert.match(active, /dateTime="2026-12-01T15:10:00.000Z"/);
  assert.match(active, /retained for up to 7 days/);assert.doesNotMatch(active, /24-hour tracking trial|Trial ends|Tracking ends|>Complete<|>Completed<|dateTime="2026-12-01T15:04:00.000Z"/);
  const pending = render(ui, data, { ...trial, collectedAt: null, trial: { ...trial.trial, nextCollectionAt: null } });
  assert.match(pending, /Last saved ranking<\/dt><dd>Pending/);assert.match(pending, /Next scheduled collection<\/dt><dd>Pending/);assert.doesNotMatch(pending, /Invalid Date|dateTime="2026-12-01T15:04:00.000Z"/);
});

await test("a completed finite historical run remains truthful without closing continuous tracking", async () => {
  const ui = await loadUi(); const data = snapshot(); const trial = response(data);
  const completed = render(ui, data, { ...trial, trial: { ...trial.trial, mode: "trial", status: "completed", endsAt: "2026-12-02T14:50:00.000Z" } });
  assert.match(completed, />Completed</); assert.match(completed, />Complete</);
  assert.match(completed, /Tracking ends/);assert.match(completed, /dateTime="2026-12-02T14:50:00.000Z"/);
  assert.doesNotMatch(completed, /dateTime="2026-12-01T15:10:00.000Z"/);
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
    assert.match(html, /Fresh keyword 1/); assert.match(html, /Continuous tracking/); assert.match(html, /dateTime="2026-12-01T15:10:00.000Z"/);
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
    assert.match(html, /id="[^"]+-tab-finance"[^>]*aria-selected="true"/);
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
    assert.match(html, /id="[^"]+-tab-finance"[^>]*aria-selected="true"/);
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
