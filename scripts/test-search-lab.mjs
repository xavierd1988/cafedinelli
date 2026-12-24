// Offline checks for the Search lab (docs/search-lab.md): what is analysed,
// what is posted and paid, when, and what the website receives. A fake
// DataForSEO and a fake store; nothing is sent.
import assert from "node:assert/strict";
import {
  searchLabAutocompleteTasks, analyseSearchLabSweep, emptySearchLabIndex, phraseTerms, summarizeTrendsCurve,
  validateSearchLabSnapshot, searchLabConfirmCandidates, searchLabStage, SEARCH_LAB_SEEDS, SEARCH_LAB_LETTERS, SEARCH_LAB_BASELINE_SWEEPS
} from "../lib/searchLab.js";
import {
  runSearchLab, getSearchLabStatus, getSearchLabSnapshot, isSearchLabFresh, searchLabSlotInfo, SEARCH_LAB_KEYS, SEARCH_LAB_TEST_ENDS, SEARCH_LAB_MAX_30_DAYS_USD,
  DATAFORSEO_AUTOCOMPLETE_TASK_POST_URL, DATAFORSEO_AUTOCOMPLETE_TASKS_READY_URL, DATAFORSEO_AUTOCOMPLETE_TASK_GET_URL
} from "../lib/searchLabSchedule.js";
import { DATAFORSEO_EXPLORE_TASK_POST_URL, DATAFORSEO_EXPLORE_TASK_GET_URL } from "../lib/searchDemandCollector.js";
import { storageValue } from "../lib/storageCodec.js";

const tests = [];
async function test(name, task) {
  try { await task(); tests.push({ name, ok: true }); }
  catch (error) { tests.push({ name, ok: false, error: error.stack }); }
}

function fakeStore() {
  const data = new Map();
  const copy = (value) => value === undefined ? null : JSON.parse(JSON.stringify(value));
  return { data,
    async get(key) { return copy(data.get(key)); },
    async set(key, value, options = {}) { if (options.nx && data.has(key)) return null; data.set(key, copy(value)); return "OK"; },
    async del(...keys) { keys.forEach((key) => data.delete(key)); return keys.length; },
    async lpush(key, ...items) { const list = data.get(key) || []; data.set(key, [...items.map(copy).reverse(), ...list]); return data.get(key).length; },
    async lrange(key, start, end) { return copy((data.get(key) || []).slice(start, end + 1)); },
    async ltrim(key, start, end) { data.set(key, (data.get(key) || []).slice(start, end + 1)); return "OK"; } };
}

// Suggestions for a keyword: a stable background, plus `extra(seed, letter)`.
function suggestionsFor(keyword, extra = () => []) {
  const [seed, letter] = SEARCH_LAB_SEEDS.map((value) => [value, keyword === value ? "" : keyword.startsWith(`${value} `) ? keyword.slice(value.length + 1) : null])
    .find(([, rest]) => rest !== null && rest.length <= 1) || [keyword, ""];
  const base = letter ? [`${seed} ${letter}pple pie`, `${seed} ${letter}mazon prime`, `${seed} ${letter} weather`] : [`${seed} the sky blue`, `${seed} tax season`];
  return [...extra(seed, letter), ...base];
}

function fakeDataForSeo({ ready = () => true, extra = () => [], postStatus = 20000, costPerTask = 0.0006, graph = null } = {}) {
  const tasks = new Map();
  const calls = { autocompletePosted: 0, explorePosted: 0, gets: 0 };
  let serial = 0;
  const fetch = async (url, init = {}) => {
    if (url === DATAFORSEO_AUTOCOMPLETE_TASK_POST_URL || url === DATAFORSEO_EXPLORE_TASK_POST_URL) {
      const body = JSON.parse(init.body);
      assert.ok(body.length <= 100);
      const explore = url === DATAFORSEO_EXPLORE_TASK_POST_URL;
      if (explore) calls.explorePosted += body.length; else calls.autocompletePosted += body.length;
      if (postStatus !== 20000) return Response.json({ status_code: postStatus, status_message: "Insufficient funds.", tasks: [] });
      const price = explore ? 0.0027 : costPerTask;
      return Response.json({ status_code: 20000, cost: body.length * price, tasks: body.map((task) => {
        const id = `00000000-0000-4000-8000-${String(++serial).padStart(12, "0")}`;
        tasks.set(id, { ...task, explore });
        return { id, status_code: 20100, status_message: "Task Created.", data: { ...task } };
      }) });
    }
    if (url === DATAFORSEO_AUTOCOMPLETE_TASKS_READY_URL) {
      const ids = [...tasks].filter(([id, task]) => !task.explore && !task.collected && ready(task)).map(([id]) => id);
      return Response.json({ status_code: 20000, tasks: [{ status_code: 20000, result: ids.map((id) => ({ id })) }] });
    }
    const autocomplete = url.startsWith(`${DATAFORSEO_AUTOCOMPLETE_TASK_GET_URL}/`);
    if (autocomplete || url.startsWith(`${DATAFORSEO_EXPLORE_TASK_GET_URL}/`)) {
      calls.gets++;
      const id = decodeURIComponent(url.split("/").pop());
      const task = tasks.get(id);
      if (!task) return Response.json({ status_code: 20000, tasks: [{ id, status_code: 40401, status_message: "Task Not Found." }] });
      if (!ready(task)) return Response.json({ status_code: 20000, tasks: [{ id, status_code: 40602, status_message: "Task In Queue." }] });
      task.collected = true;
      if (autocomplete) return Response.json({ status_code: 20000, tasks: [{ id, status_code: 20000, result: [{ items:
        suggestionsFor(task.keyword, extra).map((suggestion, index) => ({ type: "autocomplete", rank_absolute: index + 1, suggestion })) }] }] });
      return Response.json({ status_code: 20000, tasks: [{ id, status_code: 20000, result: [{ items: [{ type: "google_trends_graph",
        data: graph || Array.from({ length: 168 }, (_, hour) => ({ timestamp: 1765000000 + hour * 3600, missing_data: false, values: [hour > 150 ? 80 : 2] })) }] }] }] });
    }
    throw new Error(`unexpected ${url}`);
  };
  return { fetch, calls, tasks };
}

const keys = { login: "user", password: "secret", extraRun: null, mode: "test" }; // tests exercise the test mode whatever the deployed setting
const at = (iso) => () => Date.parse(iso);

await test("486 autocomplete requests: 18 starts × blank + a–z, United States, English", () => {
  const tasks = searchLabAutocompleteTasks();
  assert.equal(tasks.length, 486);
  assert.equal(SEARCH_LAB_LETTERS.length, 27);
  assert.equal(new Set(tasks.map(({ tag }) => tag)).size, 486);
  assert.deepEqual(tasks[0].body, { keyword: "why is", location_code: 2840, language_code: "en", tag: "why is|" });
  assert.equal(tasks[1].body.keyword, "why is a");
});

await test("terms: function words dropped, adjacent names kept, possessives removed", () => {
  assert.deepEqual(phraseTerms("why is taylor swift's tour cancelled").sort(), ["cancelled", "swift", "taylor", "taylor swift", "tour", "swift tour", "tour cancelled"].sort());
  assert.deepEqual(phraseTerms("how to get a ps5 in 2026"), ["ps5"]);
});

await test("baseline: nothing is new during the first collections, then new words with 2+ phrases are Emerging", () => {
  let index = emptySearchLabIndex();
  const sweep = (extra) => Object.fromEntries(searchLabAutocompleteTasks().map(({ seed, letter, tag }) =>
    [tag, suggestionsFor(letter ? `${seed} ${letter}` : seed, extra)]));
  for (let n = 1; n <= SEARCH_LAB_BASELINE_SWEEPS; n++) {
    const out = analyseSearchLabSweep(sweep(), index, { now: new Date(Date.UTC(2026, 11, 9, n * 6)) });
    assert.equal(out.emerging.baselineReady, false);
    assert.ok(out.emerging.terms.every(({ stage }) => stage === "baseline"));
    assert.equal(out.questions.newPhrases, 0);
    index = out.index;
  }
  const extra = (seed, letter) => seed === "why is" && "abc".includes(letter) ? [`why is labubu ${letter || "x"} sold out`] : seed === "where to buy" && letter === "l" ? ["where to buy labubu"] : [];
  const out = analyseSearchLabSweep(sweep(extra), index, { now: new Date(Date.UTC(2026, 11, 10, 6)) });
  assert.ok(out.emerging.baselineReady);
  const labubu = out.emerging.terms.find(({ term }) => term === "labubu");
  assert.equal(labubu.stage, "emerging");
  assert.equal(labubu.count, 5); // "why is labubu {x,a,b,c} sold out" + "where to buy labubu"
  assert.equal(labubu.seeds, 2);
  assert.ok(labubu.phrases.every(({ isNew }) => isNew));
  assert.equal(out.emerging.terms[0].stage, "emerging");
  assert.ok(out.questions.newPhrases >= 4);
  const whyIs = out.questions.groups.find(({ seed }) => seed === "why is");
  assert.equal(whyIs.phrases[0].isNew, true);
  assert.deepEqual(validateSearchLabSnapshot(out.emerging, "emerging"), []);
  assert.deepEqual(validateSearchLabSnapshot(out.questions, "questions"), []);
  assert.equal(searchLabConfirmCandidates(out.emerging)[0], out.emerging.terms[0].term);
  // Steady background words stay steady.
  assert.equal(out.emerging.terms.find(({ term }) => term === "amazon prime")?.stage ?? out.emerging.terms.find(({ term }) => term === "amazon")?.stage, "steady");
});

await test("index and snapshots stay within the store's limits after 10 days of heavy churn", () => {
  let index = emptySearchLabIndex();
  let out;
  let word = 0;
  const fresh = () => `w${(word++).toString(36)}x`;
  for (let n = 1; n <= 40; n++) {
    const results = {};
    for (const { seed, letter, tag } of searchLabAutocompleteTasks()) {
      // 10 suggestions per request, about half of them new words every time.
      results[tag] = Array.from({ length: 10 }, (_, i) => i % 2 ? `${seed} ${letter}stable${i} thing${i}` : `${seed} ${fresh()} ${fresh()}`);
    }
    out = analyseSearchLabSweep(results, index, { now: new Date(Date.UTC(2026, 11, 9) + n * 6 * 3600e3) });
    index = out.index;
  }
  for (const value of [index.terms, index.phrases, out.questions, out.emerging]) {
    assert.doesNotThrow(() => storageValue(value));
    assert.ok(Buffer.byteLength(JSON.stringify(value)) < 8 * 1024 * 1024);
  }
});

await test("stages from the number of different phrases per collection", () => {
  const stage = (counts, extra = {}) => searchLabStage({ counts, max: Math.max(...counts), firstSweep: 1, sweep: 10, baselineReady: true, ...extra });
  assert.equal(stage([2, 2, 2, 2, 6]), "accelerating");
  assert.equal(stage([2, 2, 2, 9, 8]), "peak");
  assert.equal(stage([2, 9, 7, 5, 4]), "fading");
  assert.equal(stage([5, 5, 6, 5, 5]), "steady");
  assert.equal(stage([0, 0, 0, 0, 3], { firstSweep: 9 }), "emerging");
  assert.equal(stage([3, 3, 3, 3, 3], { firstSweep: 3 }), "steady"); // first seen during the baseline: never "new"
  assert.equal(stage([3], { baselineReady: false }), "baseline");
});

await test("Google Trends curve: rising, too small, compact curve of 42 points", () => {
  const rising = summarizeTrendsCurve({ data: Array.from({ length: 168 }, (_, hour) => ({ timestamp: 1765000000 + hour * 3600, values: [hour > 150 ? 80 : 2] })) });
  assert.equal(rising.status, "new");
  assert.equal(rising.curve.length, 42);
  const growing = summarizeTrendsCurve({ data: Array.from({ length: 168 }, (_, hour) => ({ timestamp: 1765000000 + hour * 3600, values: [hour > 144 ? 40 + hour - 144 : 10] })) });
  assert.equal(growing.status, "rising");
  assert.equal(summarizeTrendsCurve({ data: [{ timestamp: 1, values: [0] }] }).status, "too-small");
  assert.equal(summarizeTrendsCurve(undefined).status, "too-small");
});

await test("slots: 7 AM, 4 PM, 7 PM New York", () => {
  assert.deepEqual(searchLabSlotInfo(Date.parse("2026-12-09T12:07:00Z")).slot, "2026-12-09T07");
  assert.equal(searchLabSlotInfo(Date.parse("2026-12-09T12:07:00Z")).elapsedMs, 7 * 60e3);
  assert.equal(searchLabSlotInfo(Date.parse("2026-12-09T05:30:00Z")).slot, "2026-12-08T19"); // 0:30 AM
  assert.equal(searchLabSlotInfo(Date.parse("2026-12-09T06:07:00Z")).slot, "2026-12-08T19"); // 1:07 AM: no 1 AM slot
  assert.ok(searchLabSlotInfo(Date.parse("2026-12-09T06:07:00Z")).elapsedMs > 2 * 3600e3);
  assert.equal(searchLabSlotInfo(Date.parse("2026-12-09T18:10:00Z")).slot, "2026-12-09T07"); // 1:10 PM
  assert.equal(searchLabSlotInfo(Date.parse("2026-12-09T21:07:00Z")).slot, "2026-12-09T16");
});

await test("a full collection: post 486, collect, publish, 15 Google Trends curves, then nothing until the next slot", async () => {
  const redis = fakeStore();
  const api = fakeDataForSeo();
  const run = (iso, options = {}) => runSearchLab({ redis, fetch: api.fetch, ...keys, extraRun: null, now: at(iso), deploymentId: "d1", ...options });
  assert.equal((await runSearchLab({ redis, fetch: api.fetch, now: at("2026-12-09T12:07:00Z") })).action, "not-configured");
  const posted = await run("2026-12-09T12:07:00Z");
  assert.equal(posted.action, "posted");
  assert.equal(api.calls.autocompletePosted, 486);
  assert.ok(Math.abs(posted.costUsd - 0.2916) < 1e-6);
  assert.equal((await run("2026-12-09T12:17:00Z")).action, "collected");
  const published = await run("2026-12-09T12:27:00Z");
  assert.equal(published.action, "published");
  assert.equal(api.calls.explorePosted, 15);
  const questions = await getSearchLabSnapshot("questions", { redis });
  assert.equal(questions.groups.length, 14);
  assert.ok(questions.phrases > 400);
  let emerging = await getSearchLabSnapshot("emerging", { redis });
  assert.equal(emerging.confirmation.status, "pending");
  assert.equal((await run("2026-12-09T12:37:00Z")).action, "confirmed");
  emerging = await getSearchLabSnapshot("emerging", { redis });
  assert.equal(emerging.confirmation.status, "complete");
  assert.equal(emerging.terms.filter((row) => row.trends).length, 15);
  assert.equal((await run("2026-12-09T12:47:00Z")).action, "done-for-slot");
  assert.equal((await run("2026-12-09T16:00:00Z")).action, "done-for-slot");
  assert.equal((await runSearchLab({ redis: fakeStore(), fetch: api.fetch, ...keys, now: at("2026-12-09T16:00:00Z") })).action, "missed-slot"); // 11 AM: the 7 AM slot is too old to pay for
  assert.equal(api.calls.autocompletePosted, 486);
  const status = await getSearchLabStatus({ redis });
  assert.equal(status.history.length, 1);
  assert.ok(Math.abs(status.spentUsd - (0.2916 + 15 * 0.0027)) < 1e-6);
  assert.equal(status.sweeps, 1);
  // Next slot (4 PM) posts again.
  assert.equal((await run("2026-12-09T21:07:00Z")).action, "posted");
});

await test("tasks still queued: collected over several calls; after 3 hours the rest counts as failed", async () => {
  const redis = fakeStore();
  let open = false;
  const api = fakeDataForSeo({ ready: (task) => open || !task.keyword?.startsWith("free") });
  const run = (iso) => runSearchLab({ redis, fetch: api.fetch, ...keys, now: at(iso), deploymentId: "d1" });
  await run("2026-12-09T12:07:00Z");
  assert.equal((await run("2026-12-09T12:17:00Z")).action, "collecting");
  const late = await run("2026-12-09T15:10:00Z");
  assert.equal(late.action, "collected");
  assert.equal(late.failed, 27);
  assert.equal((await run("2026-12-09T15:20:00Z")).action, "published");
  const questions = await getSearchLabSnapshot("questions", { redis });
  assert.equal(questions.coverage.failed, 27);
});

await test("refused payment: nothing created, no retry until the next deployment", async () => {
  const redis = fakeStore();
  const api = fakeDataForSeo({ postStatus: 40200 });
  const run = (iso, deploymentId = "d1") => runSearchLab({ redis, fetch: api.fetch, ...keys, now: at(iso), deploymentId });
  const first = await run("2026-12-09T12:07:00Z");
  assert.equal(first.posted, 0);
  assert.equal((await run("2026-12-09T12:17:00Z")).action, "waiting-fix");
  assert.equal((await getSearchLabSnapshot("questions", { redis })), null);
});

await test("test period ends, mode off, cost guards", async () => {
  const redis = fakeStore();
  const api = fakeDataForSeo();
  assert.equal((await runSearchLab({ redis, fetch: api.fetch, ...keys, now: at(`${SEARCH_LAB_TEST_ENDS}T12:07:00Z`) })).action, "test-ended");
  assert.equal((await runSearchLab({ redis, fetch: api.fetch, ...keys, mode: "off", now: at("2026-12-09T12:07:00Z") })).action, "off");
  // A collection reported above $1 halts everything after it.
  const expensive = fakeDataForSeo({ costPerTask: 0.01 });
  const store = fakeStore();
  await runSearchLab({ redis: store, fetch: expensive.fetch, ...keys, now: at("2026-12-09T12:07:00Z"), deploymentId: "d1" });
  assert.ok(await store.get(SEARCH_LAB_KEYS.halted));
  for (const iso of ["2026-12-09T12:17:00Z", "2026-12-09T12:27:00Z", "2026-12-09T12:37:00Z"]) await runSearchLab({ redis: store, fetch: expensive.fetch, ...keys, now: at(iso), deploymentId: "d1" });
  assert.equal((await runSearchLab({ redis: store, fetch: expensive.fetch, ...keys, now: at("2026-12-09T18:07:00Z"), deploymentId: "d1" })).action, "halted");
  assert.equal(expensive.calls.autocompletePosted, 486);
});

await test("after a long stop the baseline starts again; a short gap keeps it", async () => {
  const redis = fakeStore();
  const api = fakeDataForSeo();
  const sweepAt = async (iso) => {
    for (let step = 0; step < 4; step++) {
      await runSearchLab({ redis, fetch: api.fetch, ...keys, mode: "scheduled", extraRun: null, now: () => Date.parse(iso) + step * 600e3, deploymentId: "d1" });
    }
    return getSearchLabSnapshot("questions", { redis });
  };
  await sweepAt("2026-12-08T12:07:00Z");
  assert.equal((await sweepAt("2026-12-09T12:07:00Z")).sweep, 2);
  const restarted = await sweepAt("2026-12-24T12:07:00Z");
  assert.equal(restarted.sweep, 1);
  assert.equal(restarted.baselineReady, false);
  assert.equal(restarted.newPhrases, 0);
  assert.equal((await sweepAt("2026-12-24T21:07:00Z")).sweep, 2);
});

await test("30-day spending limit pauses, then resumes by itself", async () => {
  const redis = fakeStore();
  const api = fakeDataForSeo();
  const run = (iso) => runSearchLab({ redis, fetch: api.fetch, ...keys, mode: "scheduled", extraRun: null, now: () => Date.parse(iso), deploymentId: "d1" });
  await redis.lpush(SEARCH_LAB_KEYS.history, { slot: "old", posted: 486, costUsd: SEARCH_LAB_MAX_30_DAYS_USD, postedAt: "2026-12-24T12:07:00Z" });
  assert.equal((await run("2027-01-10T12:07:00Z")).action, "monthly-limit");
  assert.equal(api.calls.autocompletePosted, 0);
  assert.equal(await redis.get(SEARCH_LAB_KEYS.halted), null);
  assert.equal((await run("2027-01-24T12:07:00Z")).action, "posted");
});

await test("old collections are not offered to readers", async () => {
  const redis = fakeStore();
  const now = Date.parse("2026-12-24T05:00:00Z");
  assert.equal(await isSearchLabFresh({ redis, now }), false);
  await redis.lpush(SEARCH_LAB_KEYS.history, { slot: "a", published: true, completedAt: "2026-12-09T12:27:37Z" });
  assert.equal(await isSearchLabFresh({ redis, now }), false);
  await redis.lpush(SEARCH_LAB_KEYS.history, { slot: "b", published: false, completedAt: "2026-12-24T01:00:00Z" });
  assert.equal(await isSearchLabFresh({ redis, now }), false);
  await redis.lpush(SEARCH_LAB_KEYS.history, { slot: "c", published: true, completedAt: "2026-12-23T12:30:00Z" });
  assert.equal(await isSearchLabFresh({ redis, now }), true);
});

await test("one extra collection outside the slots, once per id, then the normal slots", async () => {
  const redis = fakeStore();
  const api = fakeDataForSeo();
  const run = (iso) => runSearchLab({ redis, fetch: api.fetch, ...keys, extraRun: "x1", now: at(iso), deploymentId: "d1" });
  const first = await run("2026-12-09T05:27:00Z"); // 0:27 AM, no slot due
  assert.equal(first.action, "posted");
  assert.equal(first.slot, "extra:x1");
  for (const iso of ["2026-12-09T05:37:00Z", "2026-12-09T05:47:00Z", "2026-12-09T05:57:00Z"]) await run(iso);
  assert.equal((await getSearchLabStatus({ redis })).history[0].slot, "extra:x1");
  assert.equal((await run("2026-12-09T06:07:00Z")).action, "missed-slot"); // 1:07 AM: no second extra, no 1 AM slot
  assert.equal((await run("2026-12-09T12:07:00Z")).slot, "2026-12-09T07");
  assert.equal(api.calls.autocompletePosted, 972);
});

await test("overlapping calls: the lock lets one through", async () => {
  const redis = fakeStore();
  const api = fakeDataForSeo();
  await redis.set(SEARCH_LAB_KEYS.lock, "other", { nx: true, ex: 55 });
  assert.equal((await runSearchLab({ redis, fetch: api.fetch, ...keys, now: at("2026-12-09T12:07:00Z") })).action, "busy");
  assert.equal(api.calls.autocompletePosted, 0);
});

const failed = tests.filter(({ ok }) => !ok);
for (const { name, ok, error } of tests) console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n${error}`}`);
console.log(`${tests.length - failed.length}/${tests.length} passed`);
process.exit(failed.length ? 1 : 0);
