import assert from "node:assert/strict";
import { KEYWORD_KEYS, KEYWORD_MAX_USD_PER_DAY, KEYWORD_OVERVIEW_URL, cleanPhrases, getKeywordData, readOverview } from "../lib/keywordData.js";
import { validCafeKey } from "../lib/supabaseStore.js";

const tests = [];
const test = async (name, task) => { try { await task(); tests.push(true); } catch (error) { tests.push(false); console.error(`FAIL ${name}\n${error.stack}`); } };
const env = { DATAFORSEO_LOGIN: "login", DATAFORSEO_PASSWORD: "password" }, at = Date.parse("2026-12-26T14:00:00Z");
function store() {
  const data = new Map();
  return { data, async get(key) { return data.get(key) ?? null; }, async set(key, value, { nx } = {}) { if (nx && data.get(key)) return null; data.set(key, structuredClone(value)); return "OK"; } };
}
const item = (keyword, volume) => ({ keyword, keyword_info: { search_volume: volume, cpc: 1.25, competition_level: "LOW", search_volume_trend: { monthly: 0, quarterly: -19, yearly: 22 },
  monthly_searches: [{ year: 2026, month: 11, search_volume: 30 }, { year: 2026, month: 9, search_volume: 10 }, { year: 2026, month: 10, search_volume: 20 }] },
  keyword_properties: { keyword_difficulty: 12 }, search_intent_info: { main_intent: "commercial" } });
const answer = (items, cost = 0.0123) => ({ status_code: 20000, cost, tasks: [{ status_code: 20000, cost, result: [{ items }] }] });
function network(reply) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, body: options.body && JSON.parse(options.body) });
    const json = url === KEYWORD_OVERVIEW_URL ? reply(JSON.parse(options.body)[0].keywords) : { tasks: [{ result: [{ money: { balance: 41.5 } }] }] };
    return { ok: true, json: async () => json };
  };
  return { calls, fetchImpl, paid: () => calls.filter(({ url }) => url === KEYWORD_OVERVIEW_URL) };
}

await test("phrases are cleaned, and odd or oversized lists are refused", () => {
  assert.deepEqual(cleanPhrases(["  Solar  Panel ", "solar panel", "l'eau & co"]), ["solar panel", "l'eau & co"]);
  for (const bad of [null, "x", [], [""], ["a".repeat(81)], ["a b c d e f g h i j k"], ["<script>"], Array.from({ length: 101 }, (_, i) => `k${i}`)]) assert.equal(cleanPhrases(bad), null);
});
await test("each figure is read from its own field, months in order", () => {
  const row = readOverview(answer([item("Solar Panel", 1900)])).rows.get("solar panel");
  assert.deepEqual(row, { volume: 1900, cpc: 1.25, competition: "low", yearly: 22, quarterly: -19, difficulty: 12, intent: "commercial", months: [["2026-09", 10], ["2026-10", 20], ["2026-11", 30]] });
  assert.throws(() => readOverview({ status_code: 20000, tasks: [{ status_code: 40200, status_message: "Payment Required" }] }), /DataForSEO 40200: Payment Required/);
});
await test("a phrase without figures stays unknown, never zero, and is not paid for twice", async () => {
  const redis = store(), net = network(() => answer([item("known", 50)]));
  const first = await getKeywordData(["known", "unknown"], { redis, fetchImpl: net.fetchImpl, env, at });
  assert.deepEqual(first.keywords.map(({ volume }) => volume), [50, null]); assert.equal(first.costUsd, 0.0123); assert.equal(first.balanceUsd, 41.5);
  const again = await getKeywordData(["known", "unknown"], { redis, fetchImpl: net.fetchImpl, env, at: at + 3600e3 });
  assert.equal(net.paid().length, 1); assert.equal(again.costUsd, 0); assert.equal(again.keywords[0].volume, 50);
  await getKeywordData(["known", "third"], { redis, fetchImpl: net.fetchImpl, env, at });
  assert.deepEqual(net.paid()[1].body[0].keywords, ["third"]);
  await getKeywordData(["known"], { redis, fetchImpl: net.fetchImpl, env, at: at + 15 * 24 * 3600e3 }); assert.equal(net.paid().length, 3);
});
await test("the daily limit and the lock stop a paid request", async () => {
  const redis = store(), net = network(() => answer([]));
  await redis.set(KEYWORD_KEYS.spent("2026-12-26"), KEYWORD_MAX_USD_PER_DAY - 0.01);
  assert.equal((await getKeywordData(["a"], { redis, fetchImpl: net.fetchImpl, env, at })).refused, "daily limit");
  const busy = store(); await busy.set(KEYWORD_KEYS.lock, 1);
  assert.equal((await getKeywordData(["a"], { redis: busy, fetchImpl: net.fetchImpl, env, at })).refused, "busy");
  assert.equal(net.paid().length, 0);
});
await test("a lost answer still counts as spent", async () => {
  const redis = store();
  await assert.rejects(getKeywordData(["a"], { redis, env, at, fetchImpl: async () => { throw new Error("down"); } }));
  assert.ok(await redis.get(KEYWORD_KEYS.spent("2026-12-26")) > 0.012);
});
await test("the storage accepts every key", () => { for (const key of [KEYWORD_KEYS.rows, KEYWORD_KEYS.lock, KEYWORD_KEYS.spent("2026-12-26")]) assert.ok(validCafeKey(key)); });
await test("the route answers nobody without the owner's secret", async () => {
  process.env.NEWSLETTER_SECRET = "a-long-enough-test-secret";
  const { POST } = await import("../app/api/keyword-data/route.js"), ask = (headers, body = "{}") => POST(new Request("https://cafe.test/api/keyword-data", { method: "POST", headers, body }));
  assert.equal((await ask({})).status, 401); assert.equal((await ask({ "x-newsletter-secret": "a-long-enough-test-secreT" })).status, 401);
  assert.equal((await ask({ "x-newsletter-secret": "a-long-enough-test-secret" }, '{"keywords":[]}')).status, 400);
  process.env.NEWSLETTER_SECRET = ""; assert.equal((await ask({ "x-newsletter-secret": "" })).status, 401);
});
console.log(`${tests.filter(Boolean).length}/${tests.length} keyword data tests passed.`);
if (tests.includes(false)) process.exit(1);
