import assert from "node:assert/strict";
import { SHOP_KEYS, SHOP_CATEGORIES, SHOP_RISING, SHOP_SEARCHES, SHOP_MAX_LOOKUPS, SHOP_TASK_POST_URL, buildBest, buildRising, chooseRising, getShopProducts,
  matchRising, readProducts, readRising, readTop, runShopProducts, shopDay } from "../lib/shopProducts.js";
import { DATAFORSEO_EXPLORE_TASK_POST_URL } from "../lib/searchDemandCollector.js";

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

// Reading one search: ads, other currencies, foreign photos and names the paper
// could not find again are left out.
const badge = item("Acme Trash Bags, 13 Gallon, 100 Count", { is_best_seller: true, bought_past_month: 5000 });
const top = item("Bravo Trash Bags — Drawstring", { bought_past_month: 100000 });
const read = readTop([item("Ad", { type: "amazon_paid", is_best_seller: true, bought_past_month: 9e6 }), badge, top, item("Never bought"),
  item("Euro bags", { currency: "EUR", bought_past_month: 9e6 }), item("No price", { price_from: null, bought_past_month: 9e6 }),
  item("Bad photo", { image_url: "http://evil.example/x.jpg", bought_past_month: 9e6 }),
  item("Quoted photo", { image_url: 'https://m.media-amazon.com/a.jpg" onload="x', bought_past_month: 9e6 }),
  item("5 Player Card Game", { bought_past_month: 9e6 })]);
assert.deepEqual(read.map(({ asin }) => asin), [top.data_asin, badge.data_asin]);
assert.deepEqual(read[1], { asin: badge.data_asin, name: "Acme Trash Bags", title: "Acme Trash Bags", image: badge.image_url, price: "$12.50", bought: 5000, badge: true });
assert.ok(!read[0].name.includes("—"));
assert.equal(readTop([item("Brass Trays", { price_to: 20, bought_past_month: 50 })])[0].price, "From $12.50");
assert.deepEqual(readTop(null), []);
const novel = item("Theo of Golden: A Novel", { is_best_seller: true, labels: [{ title: "Paperback" }] });
assert.deepEqual(readTop([item("Mascara", { bought_past_month: 9e4 }), novel], /paperback/i).map(({ name }) => name), ["Theo of Golden: A Novel"]);

// Best sellers: one per category, a second round only when categories are missing.
{
  const pool = (tag, ...counts) => readTop(counts.map((bought, i) => item(`${tag} item ${"abcdef"[i]}`, { bought_past_month: bought })));
  const all = buildBest(SHOP_CATEGORIES.map(({ name }, i) => pool(name.replace(/\W/g, ""), 1000 + i, 500)));
  assert.equal(all.length, 15);
  assert.equal(new Set(all.map(({ category }) => category)).size, 15);
  assert.ok(all.every(({ bought }, i) => !i || bought <= all[i - 1].bought));
  const few = buildBest([pool("Toy", 900, 800, 700), null, pool("Pan", 600, 500)]);
  assert.deepEqual(few.map(({ name }) => name), ["Toy item a", "Toy item b", "Toy item c", "Pan item a", "Pan item b"]);
  const tied = pool("Cap", 100000, 100000, 900), [first] = buildBest([tied]);
  assert.equal(buildBest([tied], { [first.asin]: "2026-12-24" })[0].asin, tied[1].asin, "equals take turns");
  assert.equal(buildBest([pool("Solo", 5000, 40)], {})[0].bought, 5000);
}

// Rising searches, on what Google Trends really answered on 25 December 2026.
const trends = (...rows) => [{ type: "google_trends_queries_list", data: { top: [], rising: rows.map(([query, value]) => ({ query, value })) } }];
const toys = readRising(trends(["expie plush", 3350], ["lego incredibles", 1100], ["lego smart brick", 100], ["baby & toddler toys", 80], ["nerf guns walmart", 80], ["jellycat near me", 60], ["toys r us", 50], ["juguetes", 50]));
assert.deepEqual(toys.map(({ query }) => query), ["expie plush", "lego incredibles", "lego smart brick", "toys r us"]);
assert.deepEqual(readRising(trends(["nitrous oxide canister", 3750], ["mastic gum", 300], ["cvs pharmacy near me", 70], ["9mm luger ammo", 150], ["patriots vs chiefs", 2850],
  ["how to unclog a drain", 130], ["foot locker", 90], ["dunham's sports", 110], ["bath and body works", 200], ["steam gift card", 70], ["キュレル クリーム", 1900], ["is walmart open on christmas day", 1000], ["slow riser", 10])), [{ query: "mastic gum", rise: 300 }]);
assert.deepEqual(readRising([]), []);
{
  const chosen = chooseRising([toys, [{ query: "playstation portal", rise: 120 }, { query: "playstation portable", rise: 140 }, { query: "meta quest 3", rise: 60 }]]);
  assert.deepEqual(chosen.map(({ query, category }) => `${query} (${category})`), ["expie plush (Toys)", "playstation portable (Electronics)", "lego incredibles (Toys)", "meta quest 3 (Electronics)", "toys r us (Toys)"]);
  assert.equal(chooseRising(SHOP_RISING.map((_, i) => Array.from({ length: 5 }, (_, j) => ({ query: `alpha${i}x${j} beta${i}x${j}`, rise: 50 })))).length, SHOP_MAX_LOOKUPS);
}
const egg = item("Big Green Egg Large Charcoal Kamado Grill"), cover = item("Grill Cover for Big Green Egg, Waterproof");
assert.equal(matchRising("big green egg", [cover, egg]).asin, egg.data_asin);
assert.equal(matchRising("taco bell plushie", [item("Taco Bell Seasoning"), item("Taco Bell Baja Blast Plush")]).title, "Taco Bell Baja Blast Plush");
// Wrong matches of the first run, 25 December 2026.
for (const [query, title] of [["trucozie vacuum", "Cordless Vacuum Cleaner Charger, Charger Attachment Trucozie T350 Stick Cordless Vacuum Power Adapter"],
  ["big green egg grill", "18-3/16 Inch Porcelain Coated Grill Grate for Large Big Green Egg"], ["ps5 portable", '15.6" IPS 4K 60Hz Portable Gaming Monitor for PS5, 2 HDMI Speakers'],
  ["playstation portal", "Nacon PS Portal Case Officially Licensed by PlayStation"], ["playstation portal", "PlayStation Portal Protective Case"]]) assert.equal(matchRising(query, [item(title)]), null, title);
for (const [query, title] of [["meat thermometer", "Alpha Grillers Meat Thermometer Digital, Stocking Stuffers Gifts for Men"], ["mastic gum", "Cerez Pazari Natural Mastic Gum 0.71 oz (20g), Greek Chios Pure Resin"],
  ["topps marvel chrome 2026", "2026 Topps Chrome Marvel Comics – Factory Sealed – Mega Box"], ["coach wallet men", "Coach Wallet for Men, Leather"], ["candle warmer lamp", "Electric Candle Warmer Lamp with Timer"],
  ["squishy toys", "30 Pack Squishy Toys, Kawaii Squishies"]]) assert.ok(matchRising(query, [item(title)]), title);
assert.equal(matchRising("cyclops headphones", [item("Sony Headphones")]), null);
{
  const chosen = [{ query: "expie plush", rise: 3350, category: "Toys" }, { query: "big green egg", rise: 1200, category: "Kitchen" }, { query: "lego incredibles", rise: 5000, category: "Toys" }, { query: "lost thing", rise: 9, category: "Pets" }];
  const [one, two, three] = ["Expie Plush Toy", "Big Green Egg Grill", "LEGO The Incredibles"].map((title) => readProducts([item(title)])[0]);
  const list = buildRising(chosen, [one, two, three, null]);
  assert.deepEqual(list.map(({ name, rise, category }) => [name, rise, category]), [["Lego Incredibles", 5000, "Toys"], ["Expie Plush", 3350, "Toys"], ["Big Green Egg", 1200, "Kitchen"]]);
  assert.equal(buildRising(chosen, [one, two, three, null], [two]).length, 2, "never twice in the paper");
  assert.equal(buildRising([{ query: "galaxy buds 4 pro", rise: 700, category: "Health" }], [one])[0].category, "Electronics");
}

// The shop day starts at 8 AM in New York, in time for the morning paper.
assert.equal(shopDay(Date.parse("2026-12-24T12:59:00Z")), "2026-12-23");
assert.equal(shopDay(Date.parse("2026-12-24T13:00:00Z")), "2026-12-24");
assert.equal(SHOP_CATEGORIES.length, 15);
// About $0.13 a day.
assert.ok(SHOP_SEARCHES * 0.0015 + SHOP_RISING.length * 0.0027 + SHOP_MAX_LOOKUPS * 0.0015 < 0.13);

// One day: the searches, then the photos, each paid once; the rest is free.
const env = { DATAFORSEO_LOGIN: "a", DATAFORSEO_PASSWORD: "b" };
function api({ cost = 0.03, pendingReads = 0, empty = false } = {}) {
  const calls = { posts: 0, tasks: 0, gets: 0 }, tasks = new Map();
  let pending = pendingReads;
  const word = (n) => "abcdefghijklmnopqrstuvwxyz"[n % 26].repeat(4) + "abcdefghijklmnopqrstuvwxyz"[Math.floor(n / 26) % 26].repeat(4);
  const answer = (body) => {
    if (empty) return null;
    if (body.type === "froogle") return trends([`${word(body.category_code)} gadget${body.category_code}`, body.category_code + 50], ["target near me", 900]);
    return [item(`${body.keyword} real thing`, { is_best_seller: true, bought_past_month: 500, labels: [{ title: "Paperback" }] }), item(`${body.keyword} other thing`, { bought_past_month: 400 })];
  };
  const fetchImpl = async (url, options) => {
    if (options.method === "POST") {
      assert.ok([SHOP_TASK_POST_URL, DATAFORSEO_EXPLORE_TASK_POST_URL].includes(url));
      calls.posts++;
      return Response.json({ status_code: 20000, cost, tasks: JSON.parse(options.body).map((data) => { const id = `id-${++calls.tasks}`; tasks.set(id, data); return { id, status_code: 20100, data }; }) });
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
  let at = Date.parse("2026-12-24T11:52:00Z"); // 6:52 AM in New York: still the 23rd's day
  const run = async () => { redis.tick(600_000); at += 600_000; return runShopProducts({ redis, fetchImpl, env, at }); };
  assert.equal((await run()).action, "posted");
  assert.equal(await getShopProducts(redis, at), null);
  assert.equal((await run()).action, "collecting");
  assert.equal((await run()).action, "photos");
  const done = await run();
  assert.deepEqual([done.action, done.status, done.best, done.rising, done.costUsd], ["finished", "complete", 15, SHOP_RISING.length, 0.09]);
  assert.equal((await run()).action, "idle");
  assert.equal(calls.posts, 3);
  assert.equal(calls.tasks, SHOP_SEARCHES + 2 * SHOP_RISING.length);
  const shelf = await getShopProducts(redis, at);
  assert.equal(shelf.products.length, 15 + SHOP_RISING.length);
  assert.equal(Object.keys(shelf.recent).length, 15);
  assert.ok(shelf.lists.rising.every(({ name, rise, category }) => name && rise > 0 && category));
  assert.ok(shelf.products.every(({ asin, title, price, image }) => asin && title && price && image));
  assert.equal(await getShopProducts(redis, at + 49 * 3600e3), null);
  // The next shop day pays once more.
  at = Date.parse("2026-12-24T13:02:00Z");
  assert.equal((await run()).action, "posted");
  assert.equal(calls.posts, 5);
}
// Mostly empty answers: the shelf in place is kept.
{
  const redis = fakeStore(), { fetchImpl } = api({ empty: true });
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
  assert.equal(posts, 2);
}
{
  const redis = fakeStore(), { calls, fetchImpl } = api({ cost: 5 });
  let at = Date.parse("2026-12-24T16:00:00Z");
  for (let i = 0; i < 4; i++) { await runShopProducts({ redis, fetchImpl, env, at }); redis.tick(24 * 3600e3); at += 24 * 3600e3; }
  assert.equal(calls.posts, 3, "one collection only");
}
assert.equal((await runShopProducts({ redis: fakeStore(), env: {}, fetchImpl: () => assert.fail() })).action, "off");
console.log("shop products: ok");
