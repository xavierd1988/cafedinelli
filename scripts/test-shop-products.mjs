import assert from "node:assert/strict";
import { SHOP_KEYS, SHOP_MAX_SEARCHES, SHOP_TASK_POST_URL, getShopProducts, pickShopProduct, runShopProducts, shopDay, shopSearches } from "../lib/shopProducts.js";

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

// Choosing the product.
const good = item("Acme Glass Teapot, 32 oz Borosilicate with Infuser");
assert.deepEqual(pickShopProduct([
  item("Glass Teapot sponsored", { type: "amazon_paid" }), item("Garden Hose 50 ft"), item("Glass teapot borosilicate", { image_url: "http://evil.example/x.jpg" }),
  item("Glass teapot borosilicate", { currency: "EUR" }), item("Glass teapot borosilicate", { price_from: null }),
  item("Glass teapot, unrated", { rating: null }), good], "glass teapot borosilicate"),
{ asin: good.data_asin, title: "Acme Glass Teapot", image: good.image_url, price: "$12.50" });
assert.equal(pickShopProduct([good], "glass teapot", new Set([good.data_asin])), null);
assert.equal(pickShopProduct(null, "glass teapot"), null);
assert.equal(pickShopProduct([item("Brass Trays", { price_to: 20 })], "brass tray").price, "From $12.50");

// The shop day starts at 10 AM in New York.
assert.equal(shopDay(Date.parse("2026-12-24T14:59:00Z")), "2026-12-23");
assert.equal(shopDay(Date.parse("2026-12-24T15:00:00Z")), "2026-12-24");
const pool = shopSearches(null, "2026-12-24");
assert.equal(pool.length, SHOP_MAX_SEARCHES);
assert.ok(pool.every(({ search }) => search && !search.includes("+")));
const paper = { date: "2026-12-24", html: "<h2>AMAZON BEST SELLERS</h2><table><tr><td>1.</td><td>Stanley Quencher Tumbler 40 oz</td><td>x</td></tr></table>" };
assert.equal(shopSearches(paper, "2026-12-24")[0].name, "Stanley Quencher Tumbler 40 oz");
assert.equal(shopSearches(paper, "2026-12-25").length, SHOP_MAX_SEARCHES);

// One day: one paid call, then free reads, then the list.
const env = { DATAFORSEO_LOGIN: "a", DATAFORSEO_PASSWORD: "b" };
function api({ cost = 0.045, pendingReads = 0, answer = (keyword) => [item(`${keyword} real`)] } = {}) {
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
  let at = Date.parse("2026-12-24T12:12:00Z");
  const run = async () => { redis.tick(600_000); at += 600_000; return runShopProducts({ redis, fetchImpl, env, at, newsletter: async () => null }); };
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
  assert.ok(shelf.products.every(({ asin, title, price, image }) => asin && title && price && image));
  assert.equal(await getShopProducts(redis, at + 49 * 3600e3), null);
  // The next shop day pays once more.
  at = Date.parse("2026-12-24T15:02:00Z");
  assert.equal((await run()).action, "posted");
  assert.equal(calls.posts, 2);
}
// Mostly empty answers: the shelf in place is kept.
{
  const redis = fakeStore(), { fetchImpl } = api({ answer: () => null });
  const at = Date.parse("2026-12-24T16:00:00Z"), base = { redis, fetchImpl, env, newsletter: async () => null };
  await runShopProducts({ ...base, at });
  redis.tick(600_000);
  assert.equal((await runShopProducts({ ...base, at: at + 600_000 })).status, "failed");
  assert.equal(await redis.get(SHOP_KEYS.latest), null);
}
// A lost answer is not paid again that day; too high a cost stops the next days.
{
  const redis = fakeStore();
  let posts = 0;
  const base = { redis, env, newsletter: async () => null, fetchImpl: async () => { posts++; throw new Error("offline"); } };
  const at = Date.parse("2026-12-24T16:00:00Z");
  assert.equal((await runShopProducts({ ...base, at })).status, "failed");
  redis.tick(600_000);
  assert.equal((await runShopProducts({ ...base, at: at + 600_000 })).action, "idle");
  assert.equal(posts, 1);
}
{
  const redis = fakeStore(), { calls, fetchImpl } = api({ cost: 5 });
  let at = Date.parse("2026-12-24T16:00:00Z");
  for (let i = 0; i < 4; i++) { await runShopProducts({ redis, fetchImpl, env, at, newsletter: async () => null }); redis.tick(24 * 3600e3); at += 24 * 3600e3; }
  assert.equal(calls.posts, 1);
}
assert.equal((await runShopProducts({ redis: fakeStore(), env: {}, fetchImpl: () => assert.fail() })).action, "off");
console.log("shop products: ok");
