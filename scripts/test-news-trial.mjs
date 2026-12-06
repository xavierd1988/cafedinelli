import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { compareTrendsSnapshots, startNewsTrial, startContinuousNews, runNewsTrial, getNewsTrialStatus, getTrialAreaSnapshot, getNewsTrialReport } from "../lib/trendsTrial.js";
import { createTrendsTrialStore, TRIAL_AREAS, TRIAL_DURATION_MS, TRIAL_INTERVAL_MS, TRIAL_HISTORY_MS, CONTINUOUS_HISTORY_DAYS, CONTINUOUS_HISTORY_SLOTS, REPORT_PAGE_SIZE, REPORT_MAX_HOURS } from "../lib/trendsTrialStore.js";
import { GOOGLE_TRENDS_AREAS, GOOGLE_TRENDS_CATEGORIES } from "../lib/googleTrends.js";

const clone = (value) => structuredClone(value);
const expectedNewsFeeds = TRIAL_AREAS.length * GOOGLE_TRENDS_CATEGORIES.filter(({ id }) => id !== "all").length;
const removedMetros = [
  { area: "los-angeles", label: "Los Angeles" },
  { area: "new-york-city", label: "New York City" }
];
function memoryStore() {
  const state = { trial: null, summary: null, latest: {}, slots: new Map(), lock: null };
  return {
    state,
    async read(area) { return clone({ trial: state.trial, summary: state.summary,
      latest: area ? { [area]: state.latest[area] || null } : state.latest }); },
    async start(trial, summary) {
      if (state.trial) return false;
      Object.assign(state, clone({ trial, summary }));
      return true;
    },
    async activateContinuous(trial, summary, token) {
      if (state.lock !== token || state.trial && state.trial.id !== trial.id) return false;
      state.trial = clone(trial); state.summary ||= clone(summary); return true;
    },
    async acquireLock() { if (state.lock) return null; state.lock = "token"; return state.lock; },
    async releaseLock(token) { if (state.lock === token) state.lock = null; },
    async getSlot(trial, slot) { return clone(state.slots.get(slot)); },
    async readReport() { return [...state.slots.values()].map(({ snapshots, ...record }) => clone(record)); },
    async claimSlot(trial, slot, record, summary, token) {
      if (state.lock !== token || state.slots.has(slot)) return false;
      state.slots.set(slot, clone(record)); state.summary = clone(summary); return true;
    },
    async finishSlot(trial, slot, record, summary, snapshots, token) {
      if (state.lock !== token || state.slots.get(slot)?.status !== "running") return false;
      state.slots.set(slot, clone(record)); state.summary = clone(summary);
      Object.assign(state.latest, clone(snapshots)); return true;
    }
  };
}
function result(area, titles = ["Alpha", "Beta"], at = 1_800_000_000_000, geos = ["US", "FR"]) {
  return { area, collectedAt: new Date(at).toISOString(),
    ...(area === "international" ? { coverage: { included: geos.map((geo) => ({ geo })) } } : {}),
    categories: ["all", "tech"].map((id) => ({ id, label: id,
      trends: titles.map((title, i) => ({ title, volume: 1000 - i * 100 })) })) };
}
function snapshots(at, titles) {
  return Object.fromEntries(TRIAL_AREAS.map((area) => [area, { result: result(area, titles, at) }]));
}
const tests = [];
async function test(name, task) {
  try { await task(); tests.push({ name, ok: true }); }
  catch (error) { tests.push({ name, ok: false, error: error.stack }); }
}

await test("rank movement is scoped to geography/category, with baseline, new and out", async () => {
  const before = result("us", ["Alpha", "Beta", "Gamma"]);
  const after = result("us", [" beta ", "New", "Alpha"]);
  const rows = compareTrendsSnapshots(after, before)[0];
  assert.deepEqual(rows.rankings.map(({ change, delta, previousRank }) => ({ change, delta, previousRank })), [
    { change: "up", delta: 1, previousRank: 2 }, { change: "new", delta: 0, previousRank: null },
    { change: "down", delta: -2, previousRank: 1 }
  ]);
  assert.equal(rows.rankings[0].estimatedVolumeDelta, 100);
  assert.equal(rows.rankings[2].estimatedVolumeDelta, -200);
  assert.deepEqual(rows.out, [{ title: "Gamma", previousRank: 3, change: "out" }]);
  assert.ok(compareTrendsSnapshots(after, result("new-york"))[0].rankings.every((row) => row.change === "baseline"));
  assert.ok(compareTrendsSnapshots(after, { ...before, categories: [] })[0].rankings.every((row) => row.change === "baseline"));
  assert.equal(compareTrendsSnapshots(result("us", ["Ａｌｐｈａ"]), before)[0].rankings[0].change, "stable");
});

await test("international rankings cannot move when country coverage changes", async () => {
  const before = result("international", ["Alpha", "Beta"]);
  const after = result("international", ["Beta", "Alpha"], undefined, ["US", "CA"]);
  const category = compareTrendsSnapshots(after, before)[0];
  assert.ok(category.rankings.every((row) => row.change === "not_comparable" && row.delta === null
    && row.previousRank === null && row.estimatedVolumeDelta === null && row.reason === "coverage_changed"));
  assert.deepEqual(category.out, []);
  assert.equal(compareTrendsSnapshots(result("international", ["Beta"], undefined, ["FR", "US"]), before)[0].rankings[0].change, "up");
});

await test("start is idempotent and an unstarted or ended trial never fetches", async () => {
  const store = memoryStore(); let at = 1_800_000_000_000; let calls = 0;
  const now = () => at;
  const collectSnapshots = async () => { calls++; return snapshots(at); };
  assert.equal((await runNewsTrial({ store, now, collectSnapshots })).reason, "not_started");
  assert.equal((await startNewsTrial({ store, now, idempotencyKey: "fixture" })).created, true);
  const trialId = store.state.trial.id;
  assert.equal((await startNewsTrial({ store, now })).created, false);
  assert.equal(store.state.trial.id, trialId);
  at += TRIAL_DURATION_MS;
  assert.equal((await runNewsTrial({ store, now, collectSnapshots })).reason, "completed");
  assert.equal((await startNewsTrial({ store, now })).created, false);
  assert.equal(calls, 0);
  assert.equal((await getNewsTrialStatus({ store, now })).trial.nextCollectionAt, null);
});

await test("a slot is collected once, parallel invocations share a lock, and metrics persist", async () => {
  const store = memoryStore(); let at = 1_800_000_000_000; const now = () => at;
  await startNewsTrial({ store, now });
  let release;
  const wait = new Promise((resolve) => { release = resolve; });
  const collectSnapshots = async ({ onFetch, deadlineAt, signal }) => {
    assert.equal(deadlineAt, at + 50_000); assert.equal(signal.aborted, false);
    onFetch({ ok: true, status: 200, responseBytes: 3000, durationMs: 10 });
    await wait;
    return snapshots(at);
  };
  const first = runNewsTrial({ store, now, collectSnapshots, collectNews: async ({ onFetch }) => {
    onFetch({ ok: true, status: 200, responseBytes: 1000, durationMs: 5 });
    return { summary: { feeds: expectedNewsFeeds, totalItems: 90 }, feeds: { secret: "not in trial history" } };
  } });
  // Wait for the first caller to enter its injected source, without timers.
  while (!release || !store.state.summary.collections.attempted) await Promise.resolve();
  assert.equal((await runNewsTrial({ store, now, collectSnapshots })).reason, "locked");
  release(); assert.equal((await first).outcome, "success");
  assert.equal((await runNewsTrial({ store, now, collectSnapshots })).reason, "already_collected");
  const feed = { collectedAt: new Date(at).toISOString(), categories: [{ id: "news", collectedAt: new Date(at).toISOString(), items: [{ title: "News" }] }] };
  const status = await getNewsTrialStatus({ store, now, getNewsFeeds: async () => ({ us: feed }) });
  assert.equal(status.collections.attempted, 1); assert.equal(status.collections.succeeded, 1);
  assert.equal(status.metrics.fetchCount, 2); assert.equal(status.metrics.responseBytes, 4000);
  assert.equal(status.metrics.fetchDurationMs, 15); assert.equal(status.sources.googleNews.fetchCount, 1);
  assert.deepEqual(status.metrics.fetchStatusCounts, { 200: 2 });
  assert.deepEqual(status.newsSummary, { feeds: expectedNewsFeeds, attemptedFeeds: 0, expectedFeeds: expectedNewsFeeds, totalItems: 90 });
  assert.deepEqual(status.newsFeeds, { us: feed });
  assert.ok(!JSON.stringify(store.state.slots.get(0)).includes("not in trial history"));
  assert.ok(status.categories[0].rankings.every((row) => row.change === "baseline"));
  assert.equal(status.comparisonComparable, false);
  assert.deepEqual((await getTrialAreaSnapshot("us", { store, now })).result, store.state.latest.us.result);
});

await test("missed ticks are skipped and movement uses previous successful same-area snapshot", async () => {
  const store = memoryStore(); let at = 1_800_000_000_000; const now = () => at;
  await startNewsTrial({ store, now });
  await runNewsTrial({ store, now, collectSnapshots: async () => snapshots(at) });
  at += 3 * TRIAL_INTERVAL_MS;
  const collected = snapshots(at, ["Beta", "Delta"]);
  collected.international.result.coverage.included = [{ geo: "US" }, { geo: "CA" }];
  const run = await runNewsTrial({ store, now, collectSnapshots: async () => collected });
  assert.equal(run.slot, 3); assert.equal(run.collections.attempted, 2);
  const status = await getNewsTrialStatus({ store, now });
  assert.equal(status.categories[0].rankings[0].change, "up");
  assert.equal(status.comparisonComparable, true); assert.equal(status.comparisonReason, null);
  assert.equal(status.comparedCollectedAt, new Date(at - 3 * TRIAL_INTERVAL_MS).toISOString());
  const international = await getNewsTrialStatus({ store, now, area: "international" });
  assert.equal(international.comparisonComparable, false);
  assert.equal(international.comparisonReason, "coverage_changed");
});

await test("California joins an existing trial with a local baseline and preserves its original end and history", async () => {
  assert.ok(TRIAL_AREAS.includes("california"));
  assert.equal(TRIAL_AREAS.length, 4); assert.equal(expectedNewsFeeds, 24);
  const store = memoryStore(); let at = 1_800_000_000_000; const now = () => at;
  await startNewsTrial({ store, now });
  const originalTrial = clone(store.state.trial);
  // Represent the already persisted three-area experiment before California
  // was introduced. Its successful record remains successful and immutable.
  const legacySnapshots = snapshots(at, ["Beta", "Alpha"]);
  delete legacySnapshots.california;
  store.state.latest = Object.fromEntries(Object.entries(legacySnapshots).map(([area, { result }]) => [area, {
    result, collectedAt: result.collectedAt, comparedCollectedAt: null,
    categories: compareTrendsSnapshots(result, null), comparisonComparable: false, comparisonReason: "baseline"
  }]));
  Object.assign(store.state.summary, { lastAttemptedSlot: 0, lastCollectedAt: new Date(at).toISOString() });
  Object.assign(store.state.summary.collections, { attempted: 1, completed: 1, succeeded: 1 });
  store.state.slots.set(0, { slot: 0, status: "finished", outcome: "success", snapshots: clone(store.state.latest) });
  const originalReport = clone((await getNewsTrialReport({ store, now })).report[0]);
  at += TRIAL_INTERVAL_MS;
  const firstCalifornia = snapshots(at, ["Alpha", "Beta"]);
  for (const { area } of removedMetros) {
    firstCalifornia[area] = { result: result(area, ["Fabricated metro"], at) };
  }
  const collected = await runNewsTrial({ store, now, collectSnapshots: async () => firstCalifornia,
    collectNews: async () => ({ summary: { feeds: 24, attemptedFeeds: 24, totalItems: 90 } }) });
  assert.equal(collected.outcome, "success");
  assert.deepEqual(store.state.trial, originalTrial);
  assert.equal(collected.collections.succeeded, 2);
  assert.deepEqual((await getNewsTrialReport({ store, now })).report[0], originalReport);
  let california = await getNewsTrialStatus({ store, now, area: "california" });
  assert.ok(california.categories[0].rankings.every(({ change }) => change === "baseline"));
  assert.equal(california.comparedCollectedAt, null);
  assert.equal(california.newsSummary.expectedFeeds, 24);
  for (const { area } of removedMetros) {
    assert.ok(!store.state.latest[area]);
    assert.ok(!collected.lastErrors.some((error) => error.area === area));
  }
  at += TRIAL_INTERVAL_MS;
  await runNewsTrial({ store, now, collectSnapshots: async () => snapshots(at, ["Beta", "Alpha"]) });
  california = await getNewsTrialStatus({ store, now, area: "california" });
  assert.deepEqual(california.categories[0].rankings.map(({ change }) => change), ["up", "down"]);
  assert.equal(california.comparedCollectedAt, new Date(at - TRIAL_INTERVAL_MS).toISOString());
  assert.deepEqual(store.state.trial, originalTrial);
});

for (const { area, label } of removedMetros) await test(`${label} has been removed and is rejected without reading RSS or changing the trial`, async () => {
  assert.ok(!TRIAL_AREAS.includes(area));
  assert.ok(!GOOGLE_TRENDS_AREAS.some((location) => location.id === area));
  const store = memoryStore(); const at = 1_800_000_000_000; const now = () => at;
  await startNewsTrial({ store, now });
  await runNewsTrial({ store, now, collectSnapshots: async () => snapshots(at) });
  const before = clone({ trial: store.state.trial, summary: store.state.summary, latest: store.state.latest, slots: store.state.slots });
  let newsReads = 0;
  await assert.rejects(getNewsTrialStatus({ store, now, area, getNewsFeeds: async () => { newsReads++; return {}; } }), RangeError);
  await assert.rejects(getTrialAreaSnapshot(area, { store, now }), RangeError);
  assert.equal(newsReads, 0);
  assert.deepEqual({ trial: store.state.trial, summary: store.state.summary, latest: store.state.latest, slots: store.state.slots }, before);
  await assert.rejects(getNewsTrialStatus({ store, now, area: "unknown" }), RangeError);
});

await test("partial source failures retain last good snapshots and sanitize errors", async () => {
  const store = memoryStore(); let at = 1_800_000_000_000; const now = () => at;
  await startNewsTrial({ store, now });
  await runNewsTrial({ store, now, collectSnapshots: async () => snapshots(at) });
  const baseline = clone(store.state.latest.us);
  at += TRIAL_INTERVAL_MS;
  const run = await runNewsTrial({ store, now, collectSnapshots: async ({ onFetch }) => {
    onFetch({ ok: false, status: 429, responseBytes: 22, durationMs: 90, source: "https://secret.invalid/token=private" });
    throw new Error("Bearer super-secret");
  }, collectNews: async ({ onFetch }) => {
    onFetch({ ok: false, status: 0, durationMs: 20 }); throw new Error("private token");
  } });
  assert.equal(run.outcome, "failed"); assert.equal(run.collections.failed, 1);
  assert.deepEqual(store.state.latest.us, baseline);
  const status = await getNewsTrialStatus({ store, now });
  assert.equal(status.metrics.fetchFailureCount, 2);
  assert.deepEqual(status.metrics.fetchStatusCounts, { 429: 1, network_error: 1 });
  assert.ok(!JSON.stringify(status).includes("secret"));
});

await test("an interrupted invocation is recorded once without refetching its slot", async () => {
  const store = memoryStore(); let at = 1_800_000_000_000; const now = () => at;
  await startNewsTrial({ store, now });
  store.state.summary.collections.attempted = 1; store.state.summary.lastAttemptedSlot = 0;
  store.state.slots.set(0, { slot: 0, status: "running", startedAt: new Date(at).toISOString() });
  let calls = 0;
  const collectSnapshots = async () => { calls++; return snapshots(at); };
  assert.equal((await runNewsTrial({ store, now, collectSnapshots })).reason, "already_collected");
  assert.equal(calls, 0); assert.equal(store.state.summary.collections.failed, 1);
  assert.equal(store.state.summary.metrics.unmeasuredCollections, 1);
  at += TRIAL_INTERVAL_MS;
  await runNewsTrial({ store, now, collectSnapshots });
  assert.equal(calls, 1); assert.equal(store.state.summary.collections.failed, 1);
});

await test("invalid snapshot times are rejected and RSS data from before the trial stays hidden", async () => {
  const store = memoryStore(); const at = 1_800_000_000_000; const now = () => at;
  await startNewsTrial({ store, now });
  const collected = snapshots(at);
  collected.us.result.collectedAt = new Date(at + 1).toISOString();
  collected["new-york"].result.collectedAt = new Date(at - 1).toISOString();
  const run = await runNewsTrial({ store, now, collectSnapshots: async () => collected,
    collectNews: async () => ({ summary: { feeds: expectedNewsFeeds - 1, attemptedFeeds: expectedNewsFeeds, totalItems: 50 } }) });
  assert.equal(run.outcome, "partial");
  assert.equal(run.lastErrors.filter(({ code }) => code === "invalid_timestamp").length, 2);
  assert.ok(run.lastErrors.some(({ code }) => code === "partial_news_feeds"));
  const getNewsFeeds = async () => ({ us: { categories: [
    { id: "news", collectedAt: new Date(at - 1).toISOString(), items: [{ title: "Old" }] },
    { id: "tech", collectedAt: new Date(at).toISOString(), items: [{ title: "Fresh" }] }
  ] }, international: { categories: [] } });
  const status = await getNewsTrialStatus({ store, now, getNewsFeeds });
  assert.deepEqual(Object.keys(status.newsFeeds), ["us"]);
  assert.deepEqual(status.newsFeeds.us.categories[0].items, []);
  assert.equal(status.newsFeeds.us.categories[1].items[0].title, "Fresh");
  assert.equal(await getTrialAreaSnapshot("us", { store, now }), null);
});

await test("an interrupted final slot is settled after the deadline without starting sources", async () => {
  const store = memoryStore(); let at = 1_800_000_000_000; const now = () => at;
  await startNewsTrial({ store, now });
  store.state.summary.collections.attempted = 1; store.state.summary.lastAttemptedSlot = 143;
  store.state.slots.set(143, { slot: 143, status: "running", startedAt: new Date(at).toISOString() });
  at += TRIAL_DURATION_MS; let calls = 0;
  const run = await runNewsTrial({ store, now, collectSnapshots: async () => { calls++; return snapshots(at); } });
  assert.equal(run.reason, "completed"); assert.equal(calls, 0);
  const status = await getNewsTrialStatus({ store, now });
  assert.equal(status.collections.unfinished, 0); assert.equal(status.collections.failed, 1);
  assert.equal(status.metrics.unmeasuredCollections, 1);
});

await test("no sources begin when the collection deadline passes during setup", async () => {
  const store = memoryStore(); let at = 1_800_000_000_000; const now = () => at;
  await startNewsTrial({ store, now });
  at += TRIAL_DURATION_MS - 10;
  const originalClaim = store.claimSlot;
  store.claimSlot = async (...args) => { const claimed = await originalClaim(...args); at += 11; return claimed; };
  let calls = 0;
  const run = await runNewsTrial({ store, now, collectSnapshots: async () => { calls++; return snapshots(at); },
    collectNews: async () => { calls++; return { summary: { feeds: 0 } }; } });
  assert.equal(calls, 0); assert.equal(run.outcome, "failed");
  assert.equal(run.trial.status, "completed");
});

await test("exactly 144 slots fit in 24h and deadline is capped at endsAt", async () => {
  const store = memoryStore(); let at = 1_800_000_000_000; const start = at; const now = () => at;
  await startNewsTrial({ store, now }); let calls = 0;
  const collectSnapshots = async ({ deadlineAt }) => {
    calls++; assert.ok(deadlineAt <= start + TRIAL_DURATION_MS); return snapshots(at);
  };
  for (let slot = 0; slot < 144; slot++) {
    at = start + slot * TRIAL_INTERVAL_MS;
    assert.equal((await runNewsTrial({ store, now, collectSnapshots })).slot, slot);
  }
  at = start + TRIAL_DURATION_MS;
  assert.equal((await runNewsTrial({ store, now, collectSnapshots })).reason, "completed");
  assert.equal(calls, 144); assert.equal(store.state.summary.collections.completed, 144);
});

await test("cron jitter does not skip the next UTC ten-minute bucket", async () => {
  const store = memoryStore(); const boundary = Math.floor(1_800_000_000_000 / TRIAL_INTERVAL_MS) * TRIAL_INTERVAL_MS;
  let at = boundary + 3000; const now = () => at;
  await startNewsTrial({ store, now });
  const collectSnapshots = async () => snapshots(at);
  assert.equal((await runNewsTrial({ store, now, collectSnapshots })).slot, 0);
  assert.equal((await getNewsTrialStatus({ store, now })).trial.nextCollectionAt, new Date(boundary + TRIAL_INTERVAL_MS).toISOString());
  at = boundary + TRIAL_INTERVAL_MS;
  assert.equal((await runNewsTrial({ store, now, collectSnapshots })).slot, 1);
  const report = await getNewsTrialReport({ store, now });
  assert.equal(report.recordedSlots, 2); assert.equal(report.expectedSlots, 144);
  assert.equal(report.report[1].scheduledAt, new Date(at).toISOString());
  assert.ok(!JSON.stringify(report).includes('"snapshots"'));
  at = boundary + TRIAL_DURATION_MS;
  assert.equal((await runNewsTrial({ store, now, collectSnapshots })).reason, "outside_window");
  assert.equal((await getNewsTrialStatus({ store, now })).trial.nextCollectionAt, null);
});

await test("Redis adapter uses fixed retention, atomic claims/completion, and token-safe unlock", async () => {
  let at = 1_800_000_000_000; const calls = []; const reportKeys = [];
  const trial = { id: "fixture", startedAt: at, endsAt: at + TRIAL_DURATION_MS };
  const redis = {
    async get(key) { return key.endsWith(":current") ? JSON.stringify(trial) : null; },
    async mget(...keys) {
      if (keys.every((key) => key.includes(":report:"))) {
        assert.ok(keys.length <= REPORT_PAGE_SIZE, "Report reads are paged");
        reportKeys.push(...keys);
        return keys.map((key) => key.endsWith(":report:0") ? JSON.stringify({ slot: 0 }) : null);
      }
      assert.equal(keys.length, 2); return [JSON.stringify({ collections: {} }), JSON.stringify({ result: "fixture" })];
    },
    async set(...args) { calls.push({ type: "set", args }); return "OK"; },
    async eval(script, keys, args) { calls.push({ type: "eval", script, keys, args }); return 1; }
  };
  const store = createTrendsTrialStore({ redis, now: () => at });
  assert.equal(await store.start(trial, {}), true);
  const initialTtl = calls[0].args[2];
  assert.equal(initialTtl, (TRIAL_DURATION_MS + TRIAL_HISTORY_MS) / 1000);
  assert.deepEqual((await store.read("us")).latest.us, { result: "fixture" });
  const token = await store.acquireLock();
  assert.deepEqual(calls.at(-1).args[2], { nx: true, px: 120_000 });
  at += 60_000;
  await store.claimSlot(trial, 0, { status: "running" }, {}, token);
  assert.equal(calls.at(-1).args[3], initialTtl - 60);
  assert.ok(calls.at(-1).script.includes("redis.call('EXISTS', KEYS[2])"));
  const record = { slot: 0, status: "finished", snapshots: { us: { collectedAt: "fixture", categories: [
    { id: "tech", rankings: [{ change: "up" }, { change: "new" }], out: [{ title: "Old" }] }
  ] } } };
  await store.finishSlot(trial, 0, record, {}, { us: { result: "fixture" } }, token);
  assert.equal(calls.at(-1).keys.length, 5); assert.equal(calls.at(-1).args[5], JSON.stringify({ result: "fixture" }));
  const compact = JSON.parse(calls.at(-1).args[4]);
  assert.equal(compact.areas.us.categories[0].changes.up, 1);
  assert.equal(compact.areas.us.categories[0].changes.new, 1);
  assert.equal(compact.areas.us.categories[0].changes.out, 1);
  assert.ok(!JSON.stringify(compact).includes('"snapshots"'));
  assert.ok(calls.at(-1).script.includes("cjson.decode(previous).status"));
  assert.deepEqual(await store.readReport(trial), [{ slot: 0 }]);
  assert.equal(reportKeys.length, 144); assert.equal(new Set(reportKeys).size, 144);
  assert.equal(reportKeys[0].split(":").at(-1), "0"); assert.equal(reportKeys.at(-1).split(":").at(-1), "143");
  await store.releaseLock(token);
  assert.deepEqual(calls.at(-1).args, [token]);
  assert.ok(calls.at(-1).script.includes("redis.call('GET', KEYS[1]) == ARGV[1]"));
});

async function loadRoute(relative, method, mocks) {
  let source = await fs.readFile(new URL(`../${relative}`, import.meta.url), "utf8");
  source = source.replace(/^import [^\n]+;\r?\n/gm, "").replace(/\bexport /g, "");
  return new Function(...Object.keys(mocks), `${source}\nreturn ${method};`)(...Object.values(mocks));
}

await test("public GET cannot activate trial and routes fail closed without a secret", async () => {
  let starts = 0; let runs = 0; const reportOptions = [];
  const mocks = { GOOGLE_TRENDS_AREAS, getNewsTrialStatus: async () => ({ trial: { status: "not_started" } }),
    getNewsTrialReport: async (options) => { reportOptions.push(options); return { report: [{ slot: 0 }] }; }, REPORT_MAX_HOURS,
    getTrialNewsFeeds: async () => ({}), NEWS_TRIAL_CONFIG: { id: "fixture", armedUntil: "2099-01-01" },
    startContinuousNews: async () => { starts++; return { created: true }; },
    runNewsTrial: async () => { runs++; return { collected: false }; },
    collectGoogleTrendsSnapshots() {}, collectGoogleNewsFeeds() {} };
  const get = await loadRoute("app/api/news-trial/route.js", "GET", mocks);
  assert.equal((await get(new Request("https://example.invalid/api/news-trial"))).status, 200);
  assert.equal((await get(new Request("https://example.invalid/api/news-trial?area=california"))).status, 200);
  assert.equal((await get(new Request("https://example.invalid/api/news-trial?area=los-angeles"))).status, 400);
  assert.equal((await get(new Request("https://example.invalid/api/news-trial?area=new-york-city"))).status, 400);
  assert.deepEqual(await (await get(new Request("https://example.invalid/api/news-trial?report=1"))).json(), { report: [{ slot: 0 }] });
  assert.equal((await get(new Request("https://example.invalid/api/news-trial?report=1&hours=24"))).status, 200);
  assert.deepEqual(reportOptions, [{ hours: undefined }, { hours: 24 }]);
  for (const hours of ["0", "169", "1.5", "abc", ""]) {
    assert.equal((await get(new Request(`https://example.invalid/api/news-trial?report=1&hours=${hours}`))).status, 400, hours);
  }
  assert.equal(reportOptions.length, 2, "Invalid windows never read storage");
  assert.equal((await get(new Request("https://example.invalid/api/news-trial?area=elsewhere"))).status, 400);
  assert.equal(starts, 0);
  const cron = await loadRoute("app/api/cron/news-trial/route.js", "GET", mocks);
  const originalSecret = process.env.CRON_SECRET;
  try {
    delete process.env.CRON_SECRET;
    assert.equal((await cron(new Request("https://example.invalid/api/cron/news-trial"))).status, 401);
    process.env.CRON_SECRET = "test-only";
    assert.equal((await cron(new Request("https://example.invalid/api/cron/news-trial"))).status, 401);
    const response = await cron(new Request("https://example.invalid/api/cron/news-trial", { headers: { authorization: "Bearer test-only" } }));
    assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(starts, 1); assert.equal(runs, 1);
    const closed = await loadRoute("app/api/cron/news-trial/route.js", "GET", {
      ...mocks, NEWS_TRIAL_CONFIG: { id: "fixture", armedUntil: "2000-01-01" }
    });
    assert.equal((await closed(new Request("https://example.invalid/api/cron/news-trial", { headers: { authorization: "Bearer test-only" } }))).status, 200);
    assert.equal(starts, 2); assert.equal(runs, 2);
    const post = await loadRoute("app/api/news-trial/route.js", "POST", {
      ...mocks, NEWS_TRIAL_CONFIG: { id: "fixture", armedUntil: "2000-01-01" }
    });
    assert.equal((await post(new Request("https://example.invalid/api/news-trial", { method: "POST", headers: { authorization: "Bearer test-only" } }))).status, 200);
    assert.equal(starts, 3);
  } finally {
    if (originalSecret === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = originalSecret;
  }
});

await test("authenticated continuous activation migrates an ended experiment without resetting snapshots or metrics", async () => {
  const store = memoryStore(); let at = 1_800_000_000_000; const now = () => at;
  await startNewsTrial({ store, now });
  await runNewsTrial({ store, now, collectSnapshots: async () => snapshots(at) });
  const original = clone(store.state); at += TRIAL_DURATION_MS + TRIAL_INTERVAL_MS;
  const activated = await startContinuousNews({ store, now, idempotencyKey: "continuous" });
  assert.equal(activated.created, false); assert.equal(activated.migrated, true);
  assert.equal(store.state.trial.id, original.trial.id); assert.equal(store.state.trial.startedAt, original.trial.startedAt);
  assert.equal(store.state.trial.originalEndsAt, original.trial.endsAt); assert.equal(store.state.trial.endsAt, null);
  assert.deepEqual(store.state.summary, original.summary); assert.deepEqual(store.state.latest, original.latest);
  assert.equal((await startContinuousNews({ store, now })).migrated, false);
  const run = await runNewsTrial({ store, now, collectSnapshots: async ({ deadlineAt }) => {
    assert.equal(deadlineAt, at + 50_000); return snapshots(at, ["Beta", "Alpha"]);
  } });
  assert.equal(run.collected, true); assert.equal(run.slot, 145); assert.equal(run.trial.mode, "continuous");
  assert.equal(run.trial.status, "active"); assert.equal(run.trial.endsAt, null); assert.equal(run.trial.maxCollections, null);
  assert.equal(run.collections.completed, original.summary.collections.completed + 1);
  assert.equal((await runNewsTrial({ store, now, collectSnapshots: async () => { throw Error("duplicate fetch"); } })).reason, "already_collected");
  const status = await getNewsTrialStatus({ store, now }); assert.equal(status.rules.windowHours, null);
  assert.equal(status.rules.historyRetentionDays, 7); assert.ok(status.categories[0].rankings.some(row => row.change === "up"));
  at += 73_000; assert.equal((await getNewsTrialStatus({ store, now })).trial.nextCollectionAt, new Date((Math.floor(at / TRIAL_INTERVAL_MS) + 1) * TRIAL_INTERVAL_MS).toISOString());
});

await test("continuous collection starts without a trial, survives long outages, and reports only a bounded history", async () => {
  const store = memoryStore(); let at = 1_800_000_000_000; const now = () => at;
  assert.equal((await startContinuousNews({ store, now })).created, true);
  const id = store.state.trial.id;
  store.state.summary.collections.attempted = 1; store.state.summary.lastAttemptedSlot = 0;
  store.state.summary.lastAttemptedAt = new Date(at).toISOString();
  at += 20 * TRIAL_DURATION_MS;
  const run = await runNewsTrial({ store, now, collectSnapshots: async () => snapshots(at) });
  assert.equal(run.collected, true); assert.equal(run.slot, 2880); assert.equal(run.collections.completed, 2);
  assert.equal(run.collections.failed, 1); assert.equal(store.state.summary.metrics.unmeasuredCollections, 1);
  assert.equal(store.state.trial.id, id); assert.equal(run.trial.status, "active");
  store.readReport = async () => Array.from({ length: 3000 }, (_, slot) => ({ slot }));
  const report = await getNewsTrialReport({ store, now }); assert.equal(report.recordedSlots, CONTINUOUS_HISTORY_SLOTS);
  assert.equal(report.report[0].slot, 3000 - CONTINUOUS_HISTORY_SLOTS); assert.equal(report.expectedSlots, null);
  assert.equal(report.historyRetentionDays, CONTINUOUS_HISTORY_DAYS);
});

await test("continuous Redis metadata and latest are durable while only seven days of bucket records are read and retained", async () => {
  let at = 1_800_000_000_000; const start = at, calls = [], trial = { id: "continuous-fixture", mode: "continuous", startedAt: at, endsAt: null };
  const redis = { async get(key) { return key.endsWith(":current") ? trial : null; },
    async mget(...keys) { calls.push({ type: "mget", keys }); return keys.map(() => null); },
    async eval(script, keys, args) { calls.push({ script, keys, args }); return 1; } };
  const store = createTrendsTrialStore({ redis, now: () => at });
  await store.activateContinuous(trial, {}, "token"); assert.ok(calls.at(-1).script.includes("redis.call('PERSIST', KEYS[3])"));
  await store.claimSlot(trial, 0, { status: "running" }, {}, "token");
  assert.equal(calls.at(-1).args[3], 7 * 24 * 60 * 60); assert.equal(calls.at(-1).args.at(-1), "continuous");
  assert.ok(calls.at(-1).script.includes("then redis.call('SET', KEYS[3], ARGV[3])"));
  await store.finishSlot(trial, 0, { slot: 0, snapshots: {} }, {}, { us: { result: "latest" } }, "token");
  assert.ok(calls.at(-1).script.includes("then redis.call('SET', KEYS[i], ARGV[i + 1])"));
  assert.ok(!Object.hasOwn(JSON.parse(calls.at(-1).args[1]), "snapshots"), "Finished bucket markers are compact, while latest snapshots stay complete.");
  at = start + 30 * TRIAL_DURATION_MS; const before = calls.length; await store.readReport(trial);
  const pages = calls.slice(before).filter(({ type }) => type === "mget"), keys = pages.flatMap((page) => page.keys);
  assert.equal(keys.length, CONTINUOUS_HISTORY_SLOTS); assert.ok(pages.every((page) => page.keys.length <= REPORT_PAGE_SIZE));
  assert.ok(keys.every(key => key.includes(":report:")));
  assert.equal(keys[0].split(":").at(-1), String(4320 - CONTINUOUS_HISTORY_SLOTS + 1));
  assert.equal(keys.at(-1).split(":").at(-1), "4320");
  const legacy = { ...trial, mode: undefined, endsAt: start + TRIAL_DURATION_MS };
  redis.get = async () => legacy; await store.activateContinuous(trial, {}, "token");
  const migration = calls.at(-1), deadlines = JSON.parse(migration.args[4]); assert.equal(deadlines.length, 144);
  assert.ok(migration.script.includes("EXPIREAT")); assert.equal(deadlines[0], Math.ceil((start + TRIAL_INTERVAL_MS + 7 * TRIAL_DURATION_MS) / 1000));
});

await test("weekly reports are read in short ordered pages and ?hours narrows only the records", async () => {
  const start = 1_800_000_000_000, trial = { id: "paged", mode: "continuous", startedAt: start, endsAt: null };
  let active = 0, maximum = 0; const pages = [];
  const redis = { async mget(...keys) {
    active++; maximum = Math.max(maximum, active); pages.push(keys);
    await new Promise((resolve) => setTimeout(resolve, 2)); active--;
    return keys.map((key) => JSON.stringify({ slot: Number(key.split(":").at(-1)) }));
  } };
  const at = start + 6 * TRIAL_DURATION_MS + 5 * 60 * 1000;
  const store = createTrendsTrialStore({ redis, now: () => at });
  const all = await store.readReport(trial);
  assert.equal(all.length, 6 * 144 + 1); assert.deepEqual(all.map(({ slot }) => slot), Array.from({ length: 865 }, (_, slot) => slot));
  assert.ok(pages.every((keys) => keys.length <= REPORT_PAGE_SIZE)); assert.ok(maximum <= 3);
  pages.length = 0;
  const day = await store.readReport(trial, { hours: 24 });
  assert.equal(day.length, 144); assert.equal(day[0].slot, 864 - 143); assert.equal(day.at(-1).slot, 864);
  assert.equal(pages.flat().length, 144);
  const summary = { collections: { attempted: 865, completed: 865, succeeded: 865, partial: 0, failed: 0 } };
  const reportStore = { read: async () => ({ trial, summary, latest: {} }), readReport: (value, options) => store.readReport(value, options) };
  const report = await getNewsTrialReport({ store: reportStore, now: () => at, hours: 2 });
  assert.equal(report.windowHours, 2); assert.equal(report.recordedSlots, 12); assert.equal(report.collections.attempted, 865);
  assert.equal((await getNewsTrialReport({ store: reportStore, now: () => at, hours: 999 })).windowHours, REPORT_MAX_HOURS);
  assert.equal((await getNewsTrialReport({ store: reportStore, now: () => at })).windowHours, null);
});

for (const test of tests) console.log(`${test.ok ? "PASS" : "FAIL"} ${test.name}${test.error ? `\n${test.error}` : ""}`);
if (tests.some((test) => !test.ok)) process.exitCode = 1;
else console.log(`\n${tests.length} news trial tests passed.`);
