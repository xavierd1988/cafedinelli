// Offline checks for the scheduled DataForSEO collection: what is posted
// (and paid), when, how results are collected and when the website's
// snapshot is replaced. A fake DataForSEO and a fake store; nothing is sent.
import assert from "node:assert/strict";
import { runSearchDemand, getSearchDemandStatus, getLatestSearchDemand, searchDemandSlot, SEARCH_DEMAND_KEYS, SEARCH_DEMAND_MODE } from "../lib/searchDemandSchedule.js";
import { validateSearchDemandSnapshot } from "../lib/searchDemand.js";
import { DATAFORSEO_EXPLORE_TASK_POST_URL, DATAFORSEO_EXPLORE_TASKS_READY_URL, DATAFORSEO_EXPLORE_TASK_GET_URL } from "../lib/searchDemandCollector.js";

const tests = [];
async function test(name, task) {
  try { await task(); tests.push({ name, ok: true }); }
  catch (error) { tests.push({ name, ok: false, error: error.stack }); }
}

// Same semantics as the Supabase adapter for the commands used.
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

// A fake DataForSEO Standard queue. `ready` decides which created tasks are
// finished; `fail` makes chosen tags fail.
function fakeDataForSeo({ ready = () => true, fail = new Set(), postStatus = 20000, extraRising = null, empty = false } = {}) {
  const tasks = new Map();
  const calls = { post: [], ready: 0, get: 0, auth: new Set() };
  let serial = 0;
  const fetch = async (url, init = {}) => {
    calls.auth.add(init.headers?.Authorization);
    if (url === DATAFORSEO_EXPLORE_TASK_POST_URL) {
      const body = JSON.parse(init.body);
      calls.post.push(body);
      if (postStatus !== 20000) return Response.json({ status_code: postStatus, status_message: "Insufficient funds.", tasks: [] });
      return Response.json({ status_code: 20000, status_message: "Ok.", cost: body.length * 0.0027, tasks: body.map((task) => {
        const id = `00000000-0000-4000-8000-${String(++serial).padStart(12, "0")}`;
        tasks.set(id, task.tag);
        return { id, status_code: 20100, status_message: "Task Created.", cost: 0.0027, data: { ...task } };
      }) });
    }
    if (url === DATAFORSEO_EXPLORE_TASKS_READY_URL) {
      calls.ready++;
      const ids = [...tasks].filter(([id, tag]) => ready(tag, id)).map(([id]) => id);
      return Response.json({ status_code: 20000, tasks: [{ status_code: 20000, result: ids.map((id) => ({ id, se: "google_trends", function: "explore" })) }] });
    }
    if (url.startsWith(`${DATAFORSEO_EXPLORE_TASK_GET_URL}/`)) {
      calls.get++;
      const id = decodeURIComponent(url.split("/").pop());
      const tag = tasks.get(id);
      if (!tag) return Response.json({ status_code: 20000, tasks: [{ id, status_code: 40401, status_message: "Task Not Found." }] });
      if (fail.has(tag)) return Response.json({ status_code: 20000, tasks: [{ id, status_code: 40501, status_message: "Invalid Field." }] });
      if (!ready(tag, id)) return Response.json({ status_code: 20000, tasks: [{ id, status_code: 40602, status_message: "Task In Queue." }] });
      const [geo, rubric, code] = tag.split("|");
      return Response.json({ status_code: 20000, tasks: [{ id, status_code: 20000, cost: 0, data: { tag }, result: [{ datetime: "2026-12-07 00:20:00 +00:00",
        items_count: empty ? 0 : 1, items: empty ? [] : [{ type: "google_trends_queries_list", data: {
          top: [{ query: `${geo} ${rubric} ${code} top`, value: 100 }, { query: "and", value: 90 }, { query: `${geo} ${rubric} ${code} second`, value: 40 }],
          rising: [{ query: `${geo} ${rubric} ${code} rising`, value: 450 }, ...(extraRising ? [{ query: extraRising, value: 300 }] : [])] } }] }] }] });
    }
    throw new Error(`Unexpected URL ${url}`);
  };
  return { fetch, calls, tasks };
}

const keys = { login: "fixture-login", password: "fixture-password" };
const T0 = Date.parse("2026-12-07T00:05:00.000Z");
const minutes = (count) => count * 60 * 1000;

await test("after the owner's review (2026-12-07) the site collects on schedule", async () => {
  assert.equal(SEARCH_DEMAND_MODE, "scheduled");
});

await test("without DataForSEO keys nothing is read, written or sent", async () => {
  const store = fakeStore(); const api = fakeDataForSeo();
  assert.deepEqual(await runSearchDemand({ redis: store, fetch: api.fetch, login: "", password: "", now: () => T0 }), { action: "not-configured" });
  assert.equal(store.data.size, 0); assert.equal(api.calls.post.length, 0);
});

await test("test mode posts 308 tasks once, collects them over several calls, publishes, then waits", async () => {
  const store = fakeStore();
  const api = fakeDataForSeo({ ready: () => true });
  const posted = await runSearchDemand({ redis: store, fetch: api.fetch, ...keys, mode: "test", now: () => T0 });
  assert.equal(posted.action, "posted"); assert.equal(posted.posted, 308); assert.equal(posted.requested, 308);
  assert.deepEqual(api.calls.post.map((body) => body.length), [100, 100, 100, 8], "100 tasks per call");
  const sent = api.calls.post.flat();
  assert.ok(sent.every((task) => task.time_range === "past_7_days" && task.item_types[0] === "google_trends_queries_list" && Number.isInteger(task.location_code)));
  assert.equal(new Set(sent.map(({ tag }) => tag)).size, 308);
  assert.equal(posted.costUsd, 0.8316);
  assert.deepEqual([...api.calls.auth], [`Basic ${Buffer.from("fixture-login:fixture-password").toString("base64")}`]);
  assert.equal(await getLatestSearchDemand({ redis: store }), null, "Nothing published before results arrive");

  // Each call collects what its time budget allows, so a collection spreads
  // over several ten-minute calls.
  const slow = async (url, init) => {
    if (url.startsWith(`${DATAFORSEO_EXPLORE_TASK_GET_URL}/`)) await new Promise((resolve) => setTimeout(resolve, 3));
    return api.fetch(url, init);
  };
  const actions = [];
  let result;
  for (let call = 1; call <= 20; call++) {
    result = await runSearchDemand({ redis: store, fetch: slow, ...keys, mode: "test", now: () => T0 + minutes(10 * call), timeBudgetMs: 60, concurrency: 4 });
    actions.push(result.action);
    if (result.action === "finished") break;
  }
  assert.equal(actions[0], "collecting", "One call does not collect everything");
  assert.ok(actions.length >= 2 && actions.length < 20, actions.join(","));
  assert.equal(result.action, "finished", JSON.stringify(result));
  assert.equal(result.succeeded, 308); assert.equal(result.status, "complete"); assert.equal(result.published, true);
  assert.equal(api.calls.post.length, 4, "Collecting never posts again");
  const latest = await getLatestSearchDemand({ redis: store });
  assert.deepEqual(validateSearchDemandSnapshot(latest), []);
  assert.equal(latest.datasets.length, 110); assert.equal(latest.period.label, "Past 7 days");
  const ny = latest.datasets.find(({ area, category }) => area === "new-york" && category === "news").groups[0];
  assert.deepEqual(ny.top.map(({ query }) => query), ["US-NY news 16 top", "US-NY news 16 second"], "Function words are dropped");
  assert.deepEqual(ny.rising, [{ query: "US-NY news 16 rising", value: 450 }]);
  assert.ok(latest.datasets.some(({ category }) => category === "entertainment"));

  const waiting = await runSearchDemand({ redis: store, fetch: api.fetch, ...keys, mode: "test", now: () => T0 + minutes(24 * 60) });
  assert.equal(waiting.action, "waiting-review"); assert.equal(api.calls.post.length, 4, "No second paid collection in test mode");
  const status = await getSearchDemandStatus({ redis: store });
  assert.equal(status.mode, SEARCH_DEMAND_MODE); assert.equal(status.estimatedCostPerCollectionUsd, 0.83);
  assert.equal(status.history.length, 1); assert.equal(status.current.succeeded, 308);
  assert.ok(!JSON.stringify(status).includes("US-NY news 16 top"), "Status never carries the collected data");
});

await test("scheduled mode: 7 AM and 7 PM New York time, one paid collection per slot, at most two a day", async () => {
  // Winter (UTC-5): 7 AM is 12:00 UTC, 7 PM is 00:00 UTC.
  assert.equal(searchDemandSlot(Date.parse("2026-12-07T11:59:00Z")), "2026-12-06T19", "6:59 AM belongs to the previous evening");
  assert.equal(searchDemandSlot(Date.parse("2026-12-07T12:00:00Z")), "2026-12-07T07");
  assert.equal(searchDemandSlot(Date.parse("2026-12-07T23:59:00Z")), "2026-12-07T07");
  assert.equal(searchDemandSlot(Date.parse("2026-12-08T00:00:00Z")), "2026-12-07T19");
  // Summer (UTC-4): still 7 AM and 7 PM in New York.
  assert.equal(searchDemandSlot(Date.parse("2026-07-01T11:00:00Z")), "2026-07-01T07");
  assert.equal(searchDemandSlot(Date.parse("2026-07-01T10:59:00Z")), "2026-06-30T19");
  assert.equal(searchDemandSlot(Date.parse("2026-07-01T23:00:00Z")), "2026-07-01T19");
  // The night summer time ends (1:30 AM happens twice) and starts (2 AM is skipped).
  assert.equal(searchDemandSlot(Date.parse("2026-11-01T06:30:00Z")), "2026-10-31T19");
  assert.equal(searchDemandSlot(Date.parse("2026-03-08T07:30:00Z")), "2026-03-07T19");
  const store = fakeStore(); const api = fakeDataForSeo();
  const run = (at) => runSearchDemand({ redis: store, fetch: api.fetch, ...keys, mode: "scheduled", now: () => at, timeBudgetMs: 5000, concurrency: 8 });
  assert.equal((await run(T0)).action, "posted");
  assert.equal((await run(T0 + minutes(10))).action, "finished");
  assert.equal((await run(T0 + minutes(20))).action, "done-for-slot", "Same slot: nothing more");
  assert.equal(api.calls.post.length, 4);
  const noon = Date.parse("2026-12-07T12:05:00Z");
  assert.equal((await run(noon)).action, "posted", "Next slot: second collection of the day");
  assert.equal((await run(noon + minutes(10))).action, "finished");
  assert.equal(api.calls.post.length, 8);
  // The cap counts New York days: two paid collections already dated
  // 2026-12-07 (here by other deployments) stop a third one.
  const capped = fakeStore();
  for (const slot of ["2026-12-07T07", "2026-12-07T07"]) await capped.lpush(SEARCH_DEMAND_KEYS.history, { slot, posted: 308, status: "complete" });
  const evening = Date.parse("2026-12-08T00:05:00Z");
  assert.equal((await runSearchDemand({ redis: capped, fetch: api.fetch, ...keys, mode: "scheduled", now: () => evening })).action, "daily-limit");
  assert.equal(api.calls.post.length, 8);
});

await test("a slot missed by more than 3 hours is skipped, not collected late", async () => {
  const store = fakeStore(); const api = fakeDataForSeo();
  const run = (at) => runSearchDemand({ redis: store, fetch: api.fetch, ...keys, mode: "scheduled", now: () => at });
  assert.deepEqual(await run(Date.parse("2026-12-07T15:05:00Z")), { action: "missed-slot", slot: "2026-12-07T07" }, "10:05 AM: too late for the 7 AM briefing");
  assert.equal((await run(Date.parse("2026-12-07T14:55:00Z"))).action, "posted", "9:55 AM: still within 3 hours");
  assert.equal(api.calls.post.length, 4);
});

await test("the next collection marks phrases that were not in the previous one", async () => {
  const store = fakeStore();
  const first = fakeDataForSeo();
  const run = (api, at) => runSearchDemand({ redis: store, fetch: api.fetch, ...keys, mode: "scheduled", now: () => at, timeBudgetMs: 5000, concurrency: 8 });
  const morning = Date.parse("2026-12-07T12:05:00Z");
  await run(first, morning); await run(first, morning + minutes(10));
  const before = await getLatestSearchDemand({ redis: store });
  assert.equal(before.comparedWith, undefined, "The first collection has nothing to compare with");
  const second = fakeDataForSeo({ extraRising: "brand new phrase" });
  const evening = Date.parse("2026-12-08T00:05:00Z");
  await run(second, evening); await run(second, evening + minutes(10));
  const after = await getLatestSearchDemand({ redis: store });
  assert.equal(after.comparedWith, before.collectedAt);
  const rows = after.datasets.flatMap(({ groups }) => groups.flatMap((group) => [...group.top, ...group.rising]));
  assert.ok(rows.some((row) => row.query === "brand new phrase" && row.isNew));
  assert.ok(rows.filter((row) => row.query !== "brand new phrase").every((row) => !row.isNew), "Phrases seen this morning are not new");
});

await test("an empty collection is reread once for free to show what DataForSEO returned", async () => {
  const store = fakeStore(); const api = fakeDataForSeo({ empty: true });
  const run = (at) => runSearchDemand({ redis: store, fetch: api.fetch, ...keys, mode: "test", now: () => at, timeBudgetMs: 5000, concurrency: 8 });
  await run(T0); assert.equal((await run(T0 + minutes(10))).action, "finished");
  const gets = api.calls.get;
  const diagnosed = await run(T0 + minutes(20));
  assert.equal(diagnosed.action, "diagnosed");
  assert.deepEqual(diagnosed.diagnostic.map(({ tag }) => tag), ["US|news|16", "US|finance|7", "GB|news|16"]);
  assert.equal(diagnosed.diagnostic[0].itemsCount, 0);
  assert.equal(api.calls.get, gets + 3);
  assert.equal((await run(T0 + minutes(30))).action, "waiting-review", "Only once");
  assert.equal((await getSearchDemandStatus({ redis: store })).current.phrases, 0);
  assert.equal(api.calls.post.length, 4, "Nothing new is paid");
});

await test("a new test id allows exactly one more paid test", async () => {
  const store = fakeStore(); const api = fakeDataForSeo();
  // The empty 24-hour test of 2026-12-06 is in the history with its old slot.
  await store.lpush(SEARCH_DEMAND_KEYS.history, { slot: "test-dpl_9CiWcfkETSgXkmdn6XkVq12EmtpK", posted: 308, status: "complete" });
  await store.set(SEARCH_DEMAND_KEYS.batch, { slot: "test-dpl_9CiWcfkETSgXkmdn6XkVq12EmtpK", tasks: [{ id: "x", tag: "US|news|16" }], results: {}, status: "complete",
    completedAt: "2026-12-06T21:35:39.531Z", postedAt: "2026-12-06T21:25:39.528Z", requested: 308, diagnostic: [] });
  const run = (at, deploymentId) => runSearchDemand({ redis: store, fetch: api.fetch, ...keys, mode: "test", now: () => at, deploymentId, timeBudgetMs: 5000, concurrency: 8 });
  const posted = await run(T0, "dpl_new");
  assert.equal(posted.action, "posted"); assert.equal(posted.slot, "test:7d:dpl_new");
  assert.equal((await run(T0 + minutes(10), "dpl_new")).action, "finished");
  assert.equal((await run(T0 + minutes(20), "dpl_other")).action, "waiting-review", "Only one paid test per test id, whatever the deployment");
  assert.equal(api.calls.post.length, 4);
});

await test("New marks compared with another period are not served", async () => {
  const store = fakeStore(); const api = fakeDataForSeo();
  const run = (at) => runSearchDemand({ redis: store, fetch: api.fetch, ...keys, mode: "scheduled", now: () => at, timeBudgetMs: 5000, concurrency: 8 });
  await run(Date.parse("2026-12-07T12:05:00Z")); await run(Date.parse("2026-12-07T12:15:00Z"));
  const snapshot = await getLatestSearchDemand({ redis: store });
  await store.set(SEARCH_DEMAND_KEYS.latest, { ...snapshot, comparedWith: "2026-12-06T21:35:39.531Z" });
  assert.equal((await getLatestSearchDemand({ redis: store })).comparedWith, undefined, "Compared with an unknown period: marks ignored");
  await store.set(SEARCH_DEMAND_KEYS.latest, { ...snapshot, comparedWith: "2026-12-06T21:35:39.531Z", comparedWithPeriod: "past_7_days" });
  assert.equal((await getLatestSearchDemand({ redis: store })).comparedWith, "2026-12-06T21:35:39.531Z");
});

await test("overlapping calls never pay twice: a running call or a claimed slot stops the other", async () => {
  const store = fakeStore(); const api = fakeDataForSeo();
  await store.set(SEARCH_DEMAND_KEYS.lock, "other", { nx: true, ex: 55 });
  assert.equal((await runSearchDemand({ redis: store, fetch: api.fetch, ...keys, mode: "scheduled", now: () => T0 })).action, "busy");
  await store.del(SEARCH_DEMAND_KEYS.lock);
  await store.set(SEARCH_DEMAND_KEYS.claim(`${searchDemandSlot(T0)}:local`), "other", { nx: true, ex: 60 });
  assert.equal((await runSearchDemand({ redis: store, fetch: api.fetch, ...keys, mode: "scheduled", now: () => T0 })).action, "done-for-slot");
  assert.equal(api.calls.post.length, 0);
  assert.equal(await store.get(SEARCH_DEMAND_KEYS.lock), null, "The lock is released");
});

await test("unfinished tasks are asked for directly after 50 minutes and failed after 3 hours", async () => {
  const store = fakeStore();
  const late = new Set(["FR|tech|13", "JP|news|16"]);
  const api = fakeDataForSeo({ ready: (tag) => !late.has(tag), fail: new Set(["DE|finance|7"]) });
  await runSearchDemand({ redis: store, fetch: api.fetch, ...keys, mode: "test", now: () => T0 });
  const collecting = await runSearchDemand({ redis: store, fetch: api.fetch, ...keys, mode: "test", now: () => T0 + minutes(10), timeBudgetMs: 5000, concurrency: 8 });
  assert.equal(collecting.action, "collecting"); assert.equal(collecting.pending, 2); assert.equal(collecting.failed, 1);
  const before = api.calls.get;
  await runSearchDemand({ redis: store, fetch: api.fetch, ...keys, mode: "test", now: () => T0 + minutes(55), timeBudgetMs: 5000 });
  assert.equal(api.calls.get - before, 2, "After 50 minutes the two missing tasks are asked for directly");
  const finished = await runSearchDemand({ redis: store, fetch: api.fetch, ...keys, mode: "test", now: () => T0 + minutes(181), timeBudgetMs: 5000 });
  assert.equal(finished.action, "finished"); assert.equal(finished.status, "partial"); assert.equal(finished.succeeded, 305); assert.equal(finished.failed, 3);
  const latest = await getLatestSearchDemand({ redis: store });
  const french = latest.datasets.find(({ country, category }) => country === "FR" && category === "tech");
  assert.equal(french.status, "partial"); assert.equal(french.groups.find(({ code }) => code === 13).status, "failed");
});

await test("a mostly failed collection keeps the previous snapshot; a refused attempt waits for a redeploy, then retries once", async () => {
  const store = fakeStore();
  await store.set(SEARCH_DEMAND_KEYS.latest, { previous: true });
  const api = fakeDataForSeo({ ready: (tag) => tag.startsWith("US") });
  await runSearchDemand({ redis: store, fetch: api.fetch, ...keys, mode: "test", now: () => T0 });
  const finished = await runSearchDemand({ redis: store, fetch: api.fetch, ...keys, mode: "test", now: () => T0 + minutes(181), timeBudgetMs: 5000, concurrency: 8 });
  assert.equal(finished.status, "failed"); assert.equal(finished.published, false);
  assert.deepEqual(await store.get(SEARCH_DEMAND_KEYS.latest), { previous: true });
  assert.match(finished.errors.at(-1), /previous snapshot kept/);

  const broke = fakeStore(); const refused = fakeDataForSeo({ postStatus: 40210 });
  const result = await runSearchDemand({ redis: broke, fetch: refused.fetch, ...keys, mode: "test", now: () => T0 });
  assert.equal(result.action, "posted"); assert.equal(result.status, "failed"); assert.equal(result.posted, 0);
  assert.match(result.errors[0], /40210/);
  assert.equal((await getSearchDemandStatus({ redis: broke })).history[0].status, "failed");
  assert.equal((await runSearchDemand({ redis: broke, fetch: refused.fetch, ...keys, mode: "test", now: () => T0 + minutes(10) })).action, "waiting-fix",
    "No retry every ten minutes after a refusal");
  assert.equal(refused.calls.post.length, 4);

  // Wrong keys (HTTP 401): reported plainly. After the keys are fixed and the
  // site redeployed, exactly one new attempt is made, and it can be paid.
  const wrong = fakeStore();
  const unauthorized = async () => new Response("Unauthorized", { status: 401 });
  const first = await runSearchDemand({ redis: wrong, fetch: unauthorized, ...keys, mode: "test", now: () => T0, deploymentId: "dpl_A" });
  assert.equal(first.posted, 0); assert.match(first.errors[0], /HTTP 401 \(DataForSEO refused the API login or password\)/);
  assert.equal((await runSearchDemand({ redis: wrong, fetch: unauthorized, ...keys, mode: "test", now: () => T0 + minutes(10), deploymentId: "dpl_A" })).action, "waiting-fix");
  const fixed = fakeDataForSeo();
  const retried = await runSearchDemand({ redis: wrong, fetch: fixed.fetch, ...keys, mode: "test", now: () => T0 + minutes(20), deploymentId: "dpl_B" });
  assert.equal(retried.action, "posted"); assert.equal(retried.posted, 308);
  assert.equal((await runSearchDemand({ redis: wrong, fetch: fixed.fetch, ...keys, mode: "test", now: () => T0 + minutes(30), deploymentId: "dpl_C", timeBudgetMs: 5000, concurrency: 8 })).action, "finished");
  assert.equal((await runSearchDemand({ redis: wrong, fetch: fixed.fetch, ...keys, mode: "test", now: () => T0 + minutes(40), deploymentId: "dpl_D" })).action, "waiting-review",
    "A paid test collection is never repeated, whatever the deployment");
  assert.equal(fixed.calls.post.length, 4);
  // Scheduled mode: a refused attempt does not count toward the daily cap.
  const sched = fakeStore();
  await runSearchDemand({ redis: sched, fetch: unauthorized, ...keys, mode: "scheduled", now: () => T0, deploymentId: "dpl_A" });
  const ok = fakeDataForSeo();
  assert.equal((await runSearchDemand({ redis: sched, fetch: ok.fetch, ...keys, mode: "scheduled", now: () => T0 + minutes(10), deploymentId: "dpl_B" })).action, "posted");
});

await test("the cron route needs the cron secret; the read route answers without collecting", async () => {
  const cron = await import("../app/api/cron/search-demand/route.js");
  delete process.env.CRON_SECRET;
  assert.equal((await cron.GET(new Request("https://example.invalid/api/cron/search-demand"))).status, 401);
  process.env.CRON_SECRET = "fixture-secret";
  assert.equal((await cron.GET(new Request("https://example.invalid/api/cron/search-demand", { headers: { authorization: "Bearer wrong" } }))).status, 401);
  delete process.env.DATAFORSEO_LOGIN; delete process.env.DATAFORSEO_PASSWORD;
  const response = await cron.GET(new Request("https://example.invalid/api/cron/search-demand", { headers: { authorization: "Bearer fixture-secret" } }));
  assert.equal(response.status, 200); assert.deepEqual(await response.json(), { action: "not-configured" });
  delete process.env.CRON_SECRET;
  const read = await import("../app/api/search-demand/route.js");
  assert.equal((await read.GET(new Request("https://example.invalid/api/search-demand?area=mars"))).status, 400);
});

for (const entry of tests) console.log(`${entry.ok ? "PASS" : "FAIL"} ${entry.name}${entry.error ? `\n${entry.error}` : ""}`);
if (tests.some(({ ok }) => !ok)) process.exitCode = 1;
else console.log(`\n${tests.length} scheduled search demand tests passed.`);
