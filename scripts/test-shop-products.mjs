import assert from "node:assert/strict";
import { SHOP_KEYS, SHOP_MAX_SEARCHES, SHOP_AISLES, SHOP_TASK_POST_URL, buildAmazonLists, getShopProducts, readAisle, runShopProducts, shopDay } from "../lib/shopProducts.js";

function fakeStore() {
  const data = new Map();
  let clock = 0;
  const live = (key) => { const e = data.get(key); return e && e.until > clock ? e : null; };
  return {
    tick(ms) { clock += ms; },
    async get(key) { return live(key) ? JSON.parse(live(key).value) : null; },
    async set(key, value, { ex, nx } = {}) {
      if (nx && live(key)) return null;
      data.set(key, { value: JSON.stringify(value), until: ex ? clock + ex * 1000 : Infinity });
      return "OK";
    }
  };
}
let serial = 0;
const item = (title, extra = {}) => ({ type: "amazon_serp", title, data_asin: `B0${String(++serial).padStart(8, "0")}`,
  image_url: "https://m.media-amazon.com/images/I/a.jpg", price_from: 12.5, price_to: null, currency: "USD",
  rating: { value: "4.6", votes_count: 300, rating_max: "5" }, ...extra });

// Reading one aisle: ads, other currencies, foreign photos and names the paper
// could not find again are left out.
const badge = item("Acme Trash Bags, 13 Gallon, 100 Count", { is_best_seller: true, bought_past_month: 5000 });
const top = item("Bravo Trash Bags — Drawstring", { bought_past_month: 100000 });
const aisle = readAisle([item("Ad", { type: "amazon_paid", is_best_seller: true, bought_past_month: 9e6 }), badge, top, item("Never bought"),
  item("Euro bags", { currency: "EUR", bought_past_month: 9e6 }), item("No price", { price_from: null, bought_past_month: 9e6 }),
  item("Bad photo", { image_url: "http://evil.example/x.jpg", bought_past_month: 9e6 }),
  item("Quoted photo", { image_url: 'https://m.media-amazon.com/a.jpg" onload="x', bought_past_month: 9e6 }),
  item("5 Player Card Game", { bought_past_month: 9e6 })]);
assert.deepEqual(aisle.best.map(({ asin }) => asin), [badge.data_asin]);
assert.deepEqual(aisle.bought.map(({ asin }) => asin), [top.data_asin, badge.data_asin]);
assert.deepEqual(aisle.best[0], { asin: badge.data_asin, name: "Acme Trash Bags", title: "Acme Trash Bags", image: badge.image_url, price: "$12.50", bought: 5000, badge: true });
assert.ok(!aisle.bought[0].name.includes("—"));
assert.equal(readAisle([item("Brass Trays", { price_to: 20, bought_past_month: 50 })]).bought[0].price, "From $12.50");
assert.deepEqual(readAisle(null), { best: [], bought: [] });

// The lists: most bought first, one per aisle, never the same product twice.
{
  const one = readAisle([item("Alpha one", { is_best_seller: true, bought_past_month: 10 }), item("Alpha two", { is_best_seller: true, bought_past_month: 900 })]);
  const { best, bought } = buildAmazonLists([one, aisle, null, one]);
  assert.deepEqual(best.map(({ name }) => name), ["Acme Trash Bags", "Alpha two", "Alpha one"]);
  assert.deepEqual(bought.map(({ name }) => name), ["Bravo Trash Bags"]);
  const many = buildAmazonLists(Array.from({ length: 30 }, (_, i) => readAisle([item(`Badge ${"x".repeat(i + 1)}`, { is_best_seller: true, bought_past_month: i + 1 }), item(`Plain ${"x".repeat(i + 1)}`, { bought_past_month: 1000 + i })])));
  assert.deepEqual([many.best.length, many.bought.length], [15, 15]);
}

// The shop day starts at 8 AM in New York, in time for the morning paper.
assert.equal(shopDay(Date.parse("2026-12-24T12:59:00Z")), "2026-12-23");
assert.equal(shopDay(Date.parse("2026-12-24T13:00:00Z")), "2026-12-24");
assert.equal(new Set(SHOP_AISLES).size, SHOP_MAX_SEARCHES);

// One day: one paid call, then free reads, then the list.
const env = { DATAFORSEO_LOGIN: "a", DATAFORSEO_PASSWORD: "b" };
function api({ cost = 0.045, pendingReads = 0, answer = (keyword) => [item(`${keyword} real`, { is_best_seller: true, bought_past_month: 500 }), item(`${keyword} other`, { bought_past_month: 400 })] } = {}) {
  const calls = { posts: 0, gets: 0 }, tasks = new Map();
  let pending = pendingReads;
  const fetchImpl = async (url, options) => {
    if (url === SHOP_TASK_POST_URL) {
      calls.posts++;
      const body = JSON.parse(options.body);
      assert.ok(body.length <= SHOP_MAX_SEARCHES);
      return Response.json({ status_code: 20000, cost, tasks: body.map((data, i) => { tasks.set(`id-${i}`, data.keyword); return { id: `id-${i}`, status_code: 20100, data }; }) });
    }
    calls.gets++;
    if (pending-- > 0) return Response.json({ status_code: 20000, tasks: [{ status_code: 40602 }] });
    const items = answer(tasks.get(url.split("/").at(-1)));
    return Response.json({ status_code: 20000, tasks: [items ? { status_code: 20000, result: [{ items }] } : { status_code: 40102 }] });
  };
  return { calls, fetchImpl };
}
{
  const redis = fakeStore(), { calls, fetchImpl } = api({ pendingReads: 5 });
  let at = Date.parse("2026-12-24T12:12:00Z"); // 7:12 AM in New York: still the 23rd's day
  const run = async () => { redis.tick(600_000); at += 600_000; return runShopProducts({ redis, fetchImpl, env, at }); };
  assert.equal((await run()).action, "posted");
  assert.equal(await getShopProducts(redis, at), null);
  assert.equal((await run()).action, "collecting");
  const done = await run();
  assert.deepEqual([done.action, done.status, done.products], ["finished", "complete", 30]);
  assert.equal((await run()).action, "idle");
  assert.equal(calls.posts, 1);
  assert.equal(calls.gets, 35);
  const shelf = await getShopProducts(redis, at);
  assert.equal(shelf.products.length, 30);
  assert.deepEqual([shelf.lists.best.length, shelf.lists.bought.length], [15, 15]);
  assert.ok(shelf.products.every(({ asin, title, price, image }) => asin && title && price && image));
  assert.equal(await getShopProducts(redis, at + 49 * 3600e3), null);
  // The next shop day pays once more.
  at = Date.parse("2026-12-24T13:02:00Z");
  assert.equal((await run()).action, "posted");
  assert.equal(calls.posts, 2);
}
// Mostly empty answers: the shelf in place is kept.
{
  const redis = fakeStore(), { fetchImpl } = api({ answer: () => null });
  const at = Date.parse("2026-12-24T16:00:00Z"), base = { redis, fetchImpl, env };
  await runShopProducts({ ...base, at });
  redis.tick(600_000);
  assert.equal((await runShopProducts({ ...base, at: at + 600_000 })).status, "failed");
  assert.equal(await redis.get(SHOP_KEYS.latest), null);
}
// A lost answer is not paid again that day; too high a cost stops the next days.
{
  const redis = fakeStore();
  let posts = 0;
  const base = { redis, env, fetchImpl: async () => { posts++; throw new Error("offline"); } };
  const at = Date.parse("2026-12-24T16:00:00Z");
  assert.equal((await runShopProducts({ ...base, at })).status, "failed");
  redis.tick(600_000);
  assert.equal((await runShopProducts({ ...base, at: at + 600_000 })).action, "idle");
  assert.equal(posts, 1);
}
{
  const redis = fakeStore(), { calls, fetchImpl } = api({ cost: 5 });
  let at = Date.parse("2026-12-24T16:00:00Z");
  for (let i = 0; i < 4; i++) { await runShopProducts({ redis, fetchImpl, env, at }); redis.tick(24 * 3600e3); at += 24 * 3600e3; }
  assert.equal(calls.posts, 1);
}
assert.equal((await runShopProducts({ redis: fakeStore(), env: {}, fetchImpl: () => assert.fail() })).action, "off");
console.log("shop products: ok");
