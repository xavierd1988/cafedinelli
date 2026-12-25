// The paper's two Amazon lists, which also fill the Shop: once a day, thirty
// Amazon searches (US, English) through DataForSEO's Standard queue, about $0.045.
// /api/cron/shop-products calls runShopProducts every ten minutes; most calls
// do nothing. One collection posts the searches (the only paid step), reads
// the answers on the next calls (free), then publishes the list.
import { getRedis } from "./redis.js";
import { pickTrendName } from "./newsletterParse.js";
import { requestJson, dataForSeoAuthorization, TaskError } from "./searchDemandCollector.js";

const AMAZON = "https://api.dataforseo.com/v3/merchant/amazon/products";
export const SHOP_TASK_POST_URL = `${AMAZON}/task_post`;
export const SHOP_TASK_GET_URL = `${AMAZON}/task_get/advanced`;
export const SHOP_MAX_SEARCHES = 30; // owner 2026-12-24: about $1.40 a month
// A collection reported above this stops the next ones until someone looks.
export const SHOP_MAX_COLLECTION_USD = 0.2;
// The shop day changes at 8 AM New York: the answers can take 45 minutes and
// the morning paper, which prints the lists, comes at about 9:35.
const DAY_START_HOUR = 8;
const MAX_AGE_MS = 48 * 3600e3;
const COLLECT_WINDOW_MS = 3 * 3600e3;
const MIN_PRODUCTS = 10;
const OK = 20000, CREATED = 20100, NO_RESULTS = 40102;
const PENDING = new Set([40601, 40602]);
const PREFIX = "cafe:shop:v1";
export const SHOP_KEYS = { latest: `${PREFIX}:latest`, batch: `${PREFIX}:lists:batch`, lock: `${PREFIX}:lock`,
  halted: `${PREFIX}:halted`, claim: (day) => `${PREFIX}:lists:claim:${day}` };

const parse = (value) => (typeof value === "string" ? JSON.parse(value) : value) ?? null;
const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
export const shopDay = (at) => dayFormat.format(new Date(at - DAY_START_HOUR * 3600e3));

// Thirty everyday aisles, 100 products each. Amazon refuses its own chart pages
// to robots, so the paper's two lists come from what these searches show: the
// Best Seller badge and "bought in past month".
export const SHOP_AISLES = ["paper towels", "trash bags", "laundry detergent", "batteries", "vitamins", "protein powder", "electrolyte powder",
  "toothpaste", "face moisturizer", "mascara", "shampoo", "water bottle", "phone charger", "wireless earbuds", "streaming device",
  "air fryer", "food storage containers", "bed sheets", "bed pillows", "mens socks", "womens leggings", "dog treats", "cat litter",
  "baby wipes", "board games", "toys for kids", "coffee pods", "snacks", "vacuum cleaner", "books"].slice(0, SHOP_MAX_SEARCHES);
const LIST_SIZE = 15;

function shortTitle(value) {
  const title = String(value).replace(/—/g, "-").replace(/\s+/g, " ").trim();
  const first = title.split(/\s[-–|]\s|, | \(/)[0];
  const text = first.length >= 12 ? first : title;
  return text.length <= 70 ? text : `${text.slice(0, 70).replace(/\s+\S*$/, "")}…`;
}

// What one search says about sales: the products that carry Amazon's Best
// Seller badge and the most bought ones, both most bought first. Ads are left out.
export function readAisle(items) {
  const products = (Array.isArray(items) ? items : []).flatMap((item) => {
    const asin = item?.data_asin, price = Number(item?.price_from);
    if (item?.type !== "amazon_serp" || !/^[A-Z0-9]{10}$/.test(asin || "")) return [];
    if (!/^https:\/\/(m\.media-amazon\.com|images-[a-z0-9-]+\.ssl-images-amazon\.com)\/[^\s"'<>]+$/i.test(item.image_url || "")) return [];
    if (item.currency !== "USD" || !(price > 0) || !item.title) return [];
    const title = shortTitle(item.title), upTo = Number(item.price_to), bought = Number(item.bought_past_month) || 0;
    // The paper's reader must find this very name in the row.
    const name = pickTrendName([title]);
    if (!name || pickTrendName(["1.", "", title, "Best Seller"]) !== name) return [];
    return [{ asin, name, title, image: item.image_url, price: `${upTo > price ? "From " : ""}$${price.toFixed(2)}`, bought, badge: item.is_best_seller === true }];
  }).sort((one, two) => two.bought - one.bought);
  return { best: products.filter(({ badge }) => badge).slice(0, 3), bought: products.filter(({ bought }) => bought > 0).slice(0, 6) };
}

// Two lists, one product per aisle in each, and no product twice.
export function buildAmazonLists(aisles) {
  const seen = new Set();
  const pick = (kind) => {
    const list = [];
    const fresh = ({ asin, name }) => !seen.has(asin) && !seen.has(name.toLowerCase());
    const waiting = aisles.map((aisle) => aisle?.[kind] || []);
    while (list.length < LIST_SIZE) {
      let from = -1, top = null;
      waiting.forEach((products, index) => {
        const product = products.find(fresh);
        if (product && (!top || product.bought > top.bought)) { top = product; from = index; }
      });
      if (!top) break;
      waiting[from] = [];
      seen.add(top.asin).add(top.name.toLowerCase());
      list.push(top);
    }
    return list;
  };
  return { best: pick("best"), bought: pick("bought") };
}

function readTask(json) {
  if (json?.status_code !== OK) throw new TaskError(`DataForSEO ${json?.status_code ?? "?"}`, Number(json?.status_code) >= 50000);
  const task = json.tasks?.[0], code = Number(task?.status_code);
  if (PENDING.has(code)) return null;
  if (code === NO_RESULTS) return [];
  if (code !== OK) throw new TaskError(`DataForSEO task ${code || "?"}: ${String(task?.status_message || "error").slice(0, 120)}`, code >= 50000 || code === 40202 || code === 40209);
  return task.result?.[0]?.items || [];
}

async function post({ redis, fetchImpl, authorization, day, at }) {
  // Claimed before paying, so that a day is never paid twice.
  if (!(await redis.set(SHOP_KEYS.claim(day), 1, { nx: true, ex: 3 * 24 * 3600 }))) return { action: "idle", day };
  const items = SHOP_AISLES.map((search) => ({ search }));
  const batch = { day, postedAt: new Date(at).toISOString(), items, tasks: [], found: {}, errors: [], costUsd: 0, status: "pending" };
  try {
    // Never retried: a lost answer may already have created paid tasks.
    const json = await requestJson(fetchImpl, SHOP_TASK_POST_URL, { authorization, method: "POST",
      body: items.map(({ search }, index) => ({ keyword: search, location_code: 2840, language_code: "en_US", tag: String(index) })) });
    if (json?.status_code !== OK) throw new TaskError(`DataForSEO ${json?.status_code ?? "?"}: ${String(json?.status_message || "error").slice(0, 120)}`, false);
    batch.costUsd = Number(json.cost) || 0;
    (json.tasks || []).forEach((task, position) => {
      const index = Number(task?.data?.tag ?? position);
      if (task?.status_code === CREATED && typeof task.id === "string" && items[index]) batch.tasks.push({ id: task.id, index });
      else batch.errors.push(`task ${task?.status_code ?? "?"}: ${String(task?.status_message || "not created").slice(0, 120)}`);
    });
  } catch (error) {
    batch.errors.push(error.message);
  }
  if (!batch.tasks.length) batch.status = "failed";
  await redis.set(SHOP_KEYS.batch, batch);
  if (batch.costUsd > SHOP_MAX_COLLECTION_USD) await redis.set(SHOP_KEYS.halted, { at: batch.postedAt, reason: `collection cost $${batch.costUsd}` });
  return { action: "posted", ...shopSummary(batch) };
}

async function collect({ redis, fetchImpl, authorization, batch, at, deadline }) {
  const waiting = batch.tasks.filter(({ index }) => batch.found[index] === undefined);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(6, waiting.length) }, async () => {
    while (next < waiting.length && Date.now() < deadline) {
      const { id, index } = waiting[next++];
      try {
        const items = readTask(await requestJson(fetchImpl, `${SHOP_TASK_GET_URL}/${encodeURIComponent(id)}`, { authorization }));
        if (!items) continue;
        batch.found[index] = readAisle(items);
      } catch (error) {
        if (!error.retriable) batch.found[index] = null;
        batch.errors = [...batch.errors, `${batch.items[index].search}: ${error.message}`].slice(-10);
      }
    }
  }));
  const left = batch.tasks.filter(({ index }) => batch.found[index] === undefined).length;
  if (left && at - Date.parse(batch.postedAt) < COLLECT_WINDOW_MS) {
    await redis.set(SHOP_KEYS.batch, batch);
    return { action: "collecting", ...shopSummary(batch) };
  }
  const lists = buildAmazonLists(batch.items.map((_, index) => batch.found[index]));
  const products = [...lists.best, ...lists.bought];
  batch.products = products.length;
  // Too few: yesterday's lists stay until they are two days old.
  batch.status = products.length >= MIN_PRODUCTS ? "complete" : "failed";
  if (batch.status === "complete") {
    await redis.set(SHOP_KEYS.latest, { day: batch.day, collectedAt: new Date(at).toISOString(), lists,
      products: products.map(({ name, title, asin, image, price }) => ({ name, title, asin, image, price, emoji: "🛍", search: name })) });
  }
  await redis.set(SHOP_KEYS.batch, batch);
  return { action: "finished", ...shopSummary(batch) };
}

export function shopSummary(batch) {
  if (!batch) return null;
  return { day: batch.day, status: batch.status, postedAt: batch.postedAt, requested: batch.items.length, posted: batch.tasks.length,
    answered: Object.keys(batch.found).length, products: batch.products ?? 0,
    costUsd: batch.costUsd, errors: batch.errors.slice(0, 5) };
}

export async function runShopProducts({ redis = getRedis(), fetchImpl = globalThis.fetch, env = process.env, at = Date.now(), budgetMs = 40_000 } = {}) {
  if (!env.DATAFORSEO_LOGIN || !env.DATAFORSEO_PASSWORD) return { action: "off" };
  if (!(await redis.set(SHOP_KEYS.lock, 1, { nx: true, ex: 58 }))) return { action: "busy" };
  const authorization = dataForSeoAuthorization(env.DATAFORSEO_LOGIN, env.DATAFORSEO_PASSWORD);
  const batch = parse(await redis.get(SHOP_KEYS.batch));
  if (batch?.status === "pending") return collect({ redis, fetchImpl, authorization, batch, at, deadline: Date.now() + budgetMs });
  const day = shopDay(at);
  if (batch?.day === day) return { action: "idle", ...shopSummary(batch) };
  if (await redis.get(SHOP_KEYS.halted)) return { action: "halted" };
  return post({ redis, fetchImpl, authorization, day, at });
}

// The list the website shows, or null when there is none less than two days old.
export async function getShopProducts(redis = getRedis(), at = Date.now()) {
  const latest = parse(await redis.get(SHOP_KEYS.latest));
  if (!Array.isArray(latest?.products) || !(at - Date.parse(latest.collectedAt) < MAX_AGE_MS)) return null;
  return latest;
}
