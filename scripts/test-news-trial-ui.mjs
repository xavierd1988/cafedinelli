import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { compareTrendsSnapshots } from "../lib/trendsTrial.js";
import * as googleTrends from "../lib/googleTrends.js";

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
async function loadUi() {
  let refresh;
  let interval;
  let starts = 0;
  let stops = 0;
  const feed = await compile("GoogleNewsLiveFeed.jsx");
  const categories = await compile("GoogleTrendsCategories.jsx", `
    export const __test = { subscribe, selectArea, getSnapshot, rankMovement, TrackingStatus,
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
      if (name === "../lib/visibleRefresh.js") return {
        startVisibleRefresh(run, options) {
          refresh = run; interval = options.intervalMs; starts++;
          return () => { stops++; };
        }
      };
      if (name === "./FullscreenPanel.jsx") return { __esModule: true,
        default: ({ children }) => children({ isFullscreen: false, toggleFullscreen() {} }),
        FullscreenButton: () => null };
      if (name === "./GoogleNewsLiveFeed.jsx") return feed;
      if (name === "./GoogleTrendsPopup.jsx") return { __esModule: true, default: () => null };
      return require(name);
    };
    new Function("require", "module", "exports", compiled.outputText)(moduleRequire, module, module.exports);
    return module.exports;
  }
  return { categories, feed, run: (signal) => refresh(signal),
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
    trial: { status: "active", intervalMinutes: 10, startedAt: beforeAt,
      lastCollectedAt: at, nextCollectionAt: "2026-12-01T15:10:00.000Z", endsAt: "2026-12-02T14:50:00.000Z" }, ...extra };
}
function render(ui, data, trial) {
  ui.categories.__test.setSnapshot({ area: data.area,
    entries: { [data.area]: { data, trial, loading: false, unavailable: false, trialUnavailable: false } } });
  return renderToStaticMarkup(React.createElement(ui.categories.default));
}

await test("California uses its own state source, hint and saved ranking", async () => {
  const ui = await loadUi(); const data = snapshot("california", ["California trend"]);
  data.label = "California";
  const html = render(ui, data, response(data));
  assert.match(html, /<option value="california" selected="">California<\/option>/);
  assert.match(html, /The whole state, including Los Angeles/);
  assert.match(html, /href="https:\/\/trends.google.com\/trending\?geo=US-CA&amp;/);
  assert.match(html, /California trend/); assert.match(html, /— Baseline/);
  assert.doesNotMatch(html, /trending\?geo=US&amp;/);
});

await test("Los Angeles explains the unsupported metro source without displaying another ranking", async () => {
  const ui = await loadUi();
  const data = snapshot("los-angeles", ["Must never appear"]);
  data.sourceUrl = "https://trends.google.com/trending?geo=US&hours=24";
  const html = render(ui, data, response(data));
  assert.match(html, /<option value="los-angeles" selected="">Los Angeles metro<\/option>/);
  assert.match(html, /Google does not publish a Trending Now ranking for this metro area/);
  assert.match(html, /Metropolitan area, not the whole state/);
  assert.match(html, /Open Google Trends Explore/);
  assert.match(html, /href="https:\/\/trends.google.com\/trends\/explore\?geo=US-CA-803&amp;date=now%201-d"/);
  assert.match(html, />View California<\/button>/);
  assert.doesNotMatch(html, /Must never appear|Try again|Up to 50 per category|trending\?geo=US&amp;/);
  assert.match(html, /24-hour tracking trial/); assert.match(html, />Active</);
});

await test("New York City metro exposes Explore and an explicit state choice without a metro ranking", async () => {
  const ui = await loadUi(); const data = snapshot("new-york-city", ["Must never appear"]);
  data.sourceUrl = "https://trends.google.com/trending?geo=US&hours=24";
  const html = render(ui, data, response(data));
  assert.match(html, /<option value="new-york-city" selected="">New York City metro<\/option>/);
  const areaChoices = [...html.matchAll(/<option value="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(areaChoices[areaChoices.indexOf("new-york") + 1], "new-york-city");
  assert.match(html, /broader than New York City limits/);
  assert.match(html, /Google does not publish a Trending Now ranking for this metro area/);
  assert.match(html, /href="https:\/\/trends.google.com\/trends\/explore\?geo=US-NY-501&amp;date=now%201-d"/);
  assert.match(html, />View New York State<\/button>/);
  assert.doesNotMatch(html, /Must never appear|Try again|Up to 50 per category|View California|California’s statewide ranking|trending\?geo=US&amp;/);
  assert.match(html, />Active</); assert.match(html, /dateTime="2026-12-02T14:50:00.000Z"/);
  const state = snapshot("new-york", ["New York State trend"]);
  state.label = "New York State";
  const stateHtml = render(ui, state, response(state));
  assert.match(stateHtml, /href="https:\/\/trends.google.com\/trending\?geo=US-NY&amp;/);
  assert.match(stateHtml, /New York State trend/); assert.match(stateHtml, /— Baseline/);
  assert.match(stateHtml, /The whole state, including New York City/);
});

await test("tabs and category legend use current order even when the saved snapshot uses the old order", async () => {
  const ui = await loadUi(); const data = snapshot();
  const oldOrder = ["all", "news", "sports", "tech", "finance", "entertainment", "lifestyle"];
  const expected = ["all", "news", "finance", "tech", "entertainment", "lifestyle", "sports"];
  data.categories = oldOrder.map((id) => ({ ...data.categories[0], id,
    label: googleTrends.GOOGLE_TRENDS_CATEGORIES.find((category) => category.id === id).label }));
  const trial = response(data); const html = render(ui, data, trial);
  const tabOrder = [...html.matchAll(/role="tab"[^>]*id="[^"]+-tab-([a-z]+)"/g)].map((match) => match[1]);
  assert.deepEqual(tabOrder, expected);
  const legend = html.match(/<ul class="legendItems"[\s\S]*?<\/ul>/)?.[0] || "";
  assert.deepEqual([...legend.matchAll(/category_([a-z]+)/g)].map((match) => match[1]), expected.slice(1));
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

await test("active and completed tracking show truthful collection times", async () => {
  const ui = await loadUi(); const data = snapshot(); const trial = response(data);
  const active = render(ui, data, trial);
  assert.match(active, /Last trial collection/); assert.match(active, /Every 10 minutes/);
  assert.match(active, /dateTime="2026-12-01T15:10:00.000Z"/);
  const completed = render(ui, data, { ...trial, trial: { ...trial.trial, status: "completed" } });
  assert.match(completed, />Completed</); assert.match(completed, />Complete</);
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

await test("new area preferences keep independent caches and Los Angeles skips Trending Now fetches", async () => {
  const ui = await loadUi(); const api = ui.categories.__test;
  const original = { window: globalThis.window, localStorage: globalThis.localStorage, fetch: globalThis.fetch };
  const writes = [];
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem() { return "california"; }, setItem(key, value) { writes.push([key, value]); } };
  const stop = api.subscribe(() => {});
  try {
    assert.equal(api.getSnapshot().area, "california", "restore the saved California preference");
    const california = snapshot("california", ["California trend"]);
    globalThis.fetch = async (url) => Response.json(url.startsWith("/api/google-trends") ? california : response(california));
    await ui.run(new AbortController().signal);
    api.selectArea("los-angeles");
    const calls = [];
    const losAngeles = snapshot("los-angeles", ["Invalid metro ranking"]);
    globalThis.fetch = async (url) => { calls.push(url); return Response.json(response(losAngeles)); };
    await ui.run(new AbortController().signal);
    assert.deepEqual(calls, ["/api/news-trial?area=los-angeles"], "unsupported metro requests only trial status");
    assert.equal(api.getSnapshot().entries["los-angeles"].data, null, "reject a ranking even if an API incorrectly supplied one");
    assert.equal(api.getSnapshot().entries["los-angeles"].trial.trial.endsAt, response(california).trial.endsAt, "keep the active trial deadline");
    assert.equal(api.getSnapshot().area, "los-angeles", "never switch automatically to California");
    api.selectArea("california");
    assert.equal(api.getSnapshot().entries.california.data.categories[0].trends[0].title, "California trend");
    assert.deepEqual(writes.map(([, value]) => value), ["los-angeles", "california"]);
  } finally {
    stop(); Object.assign(globalThis, original);
  }
});

await test("New York City preference requests only trial status and retains the native state cache", async () => {
  const ui = await loadUi(); const api = ui.categories.__test;
  const original = { window: globalThis.window, localStorage: globalThis.localStorage, fetch: globalThis.fetch };
  const writes = [];
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem() { return "new-york"; }, setItem(key, value) { writes.push(value); } };
  const stop = api.subscribe(() => {});
  try {
    const state = snapshot("new-york", ["State-only trend"]);
    globalThis.fetch = async (url) => Response.json(url.startsWith("/api/google-trends") ? state : response(state));
    await ui.run(new AbortController().signal);
    api.selectArea("new-york-city");
    const calls = [];
    const city = snapshot("new-york-city", ["Invalid national fallback"]);
    globalThis.fetch = async (url) => { calls.push(url); return Response.json(response(city)); };
    await ui.run(new AbortController().signal);
    assert.deepEqual(calls, ["/api/news-trial?area=new-york-city"]);
    assert.equal(api.getSnapshot().area, "new-york-city", "no automatic state fallback");
    assert.equal(api.getSnapshot().entries["new-york-city"].data, null);
    assert.equal(api.getSnapshot().entries["new-york-city"].trial.trial.endsAt, response(state).trial.endsAt);
    api.selectArea("new-york");
    assert.equal(api.getSnapshot().entries["new-york"].data.categories[0].trends[0].title, "State-only trend");
    assert.deepEqual(writes, ["new-york-city", "new-york"]);
  } finally {
    stop(); Object.assign(globalThis, original);
  }
});

for (const result of tests) {
  console.log(`${result.ok ? "PASS" : "FAIL"} ${result.name}`);
  if (!result.ok) console.error(result.error);
}
if (tests.some(({ ok }) => !ok)) process.exitCode = 1;
