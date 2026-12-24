// The Shop's real products: once a day, one Amazon search (US, English) per
// shelf item through DataForSEO's Standard queue, about $0.045 for 30 items.
// /api/cron/shop-products calls runShopProducts every ten minutes; most calls
// do nothing. One collection posts the searches (the only paid step), reads
// the answers on the next calls (free), then publishes the list.
import { getRedis } from "./redis.js";
import { getAmazonNewsletterNames } from "./newsletterParse.js";
import { getLatestNewsletter } from "./newsletterStore.js";
import { pickDailyPool } from "./productsStore.js";
import { requestJson, dataForSeoAuthorization, TaskError } from "./searchDemandCollector.js";

const AMAZON = "https://api.dataforseo.com/v3/merchant/amazon/products";
export const SHOP_TASK_POST_URL = `${AMAZON}/task_post`;
export const SHOP_TASK_GET_URL = `${AMAZON}/task_get/advanced`;
export const SHOP_MAX_SEARCHES = 30; // owner 2026-12-24: about $1.40 a month
// A collection reported above this stops the next ones until someone looks.
export const SHOP_MAX_COLLECTION_USD = 0.2;
// The shop day changes at 10 AM New York, after the morning paper.
const DAY_START_HOUR = 10;
const MAX_AGE_MS = 48 * 3600e3;
const COLLECT_WINDOW_MS = 3 * 3600e3;
const MIN_PRODUCTS = 10;
const OK = 20000, CREATED = 20100, NO_RESULTS = 40102;
const PENDING = new Set([40601, 40602]);
const PREFIX = "cafe:shop:v1";
export const SHOP_KEYS = { latest: `${PREFIX}:latest`, batch: `${PREFIX}:batch`, lock: `${PREFIX}:lock`,
  halted: `${PREFIX}:halted`, claim: (day) => `${PREFIX}:claim:${day}` };

const parse = (value) => (typeof value === "string" ? JSON.parse(value) : value) ?? null;
const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
export const shopDay = (at) => dayFormat.format(new Date(at - DAY_START_HOUR * 3600e3));

const words = (value) => String(value || "").toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 2)
  .map((word) => word.replace(/(?<=[^s])s$/, ""));

// What to look for today: the paper's own Amazon products when it has some,
// otherwise the café's list of the day.
export function shopSearches(newsletter, day) {
  const names = newsletter?.date === day ? getAmazonNewsletterNames(newsletter.html || "", SHOP_MAX_SEARCHES) : [];
  const items = names.length
    ? names.map((name) => ({ name, emoji: "🛍", search: name.replace(/[^\p{L}\p{N}' ]+/gu, " ").trim().split(/\s+/).slice(0, 9).join(" ") }))
    : pickDailyPool(day, SHOP_MAX_SEARCHES).map(({ name, emoji, search }) => ({ name, emoji, search: search.replace(/\+/g, " ") }));
  return items.filter(({ search }) => search).slice(0, SHOP_MAX_SEARCHES);
}

function shortTitle(value) {
  const title = String(value).replace(/\s+/g, " ").trim();
  const first = title.split(/\s[-–|]\s|, | \(/)[0];
  const text = first.length >= 12 ? first : title;
  return text.length <= 70 ? text : `${text.slice(0, 70).replace(/\s+\S*$/, "")}…`;
}

// The first organic result that really is the thing searched, with a photo and
// a dollar price; well-rated ones first. null when nothing fits.
export function pickShopProduct(items, search, taken = new Set()) {
  const wanted = [...new Set(words(search))];
  const fits = (Array.isArray(items) ? items : []).flatMap((item) => {
    const asin = item?.data_asin, price = Number(item?.price_from), title = String(item?.title || "");
    if (item?.type !== "amazon_serp" || !/^[A-Z0-9]{10}$/.test(asin || "") || taken.has(asin)) return [];
    if (!/^https:\/\/(m\.media-amazon\.com|images-[a-z0-9-]+\.ssl-images-amazon\.com)\//i.test(item.image_url || "")) return [];
    if (item.currency !== "USD" || !(price > 0) || !title) return [];
    const has = new Set(words(title));
    if (wanted.filter((word) => has.has(word)).length < Math.max(1, Math.ceil(wanted.length / 2))) return [];
    const good = Number(item.rating?.value) >= 4 && Number(item.rating?.votes_count) >= 20;
    const upTo = Number(item.price_to);
    return [{ good, product: { asin, title: shortTitle(title), image: item.image_url, price: `${upTo > price ? "From " : ""}$${price.toFixed(2)}` } }];
  });
  return (fits.find(({ good }) => good) || fits[0])?.product || null;
}

function readTask(json) {
  if (json?.status_code !== OK) throw new TaskError(`DataForSEO ${json?.status_code ?? "?"}`, Number(json?.status_code) >= 50000);
  const task = json.tasks?.[0], code = Number(task?.status_code);
  if (PENDING.has(code)) return null;
  if (code === NO_RESULTS) return [];
  if (code !== OK) throw new TaskError(`DataForSEO task ${code || "?"}: ${String(task?.status_message || "error").slice(0, 120)}`, code >= 50000 || code === 40202 || code === 40209);
  return task.result?.[0]?.items || [];
}

async function post({ redis, fetchImpl, authorization, newsletter, day, at }) {
  // Claimed before paying, so that a day is never paid twice.
  if (!(await redis.set(SHOP_KEYS.claim(day), 1, { nx: true, ex: 3 * 24 * 3600 }))) return { action: "idle", day };
  const items = shopSearches(newsletter, day);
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
        const taken = new Set(Object.values(batch.found).map((product) => product?.asin).filter(Boolean));
        batch.found[index] = pickShopProduct(items, batch.items[index].search, taken);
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
  const products = batch.items.map((item, index) => ({ ...item, ...(batch.found[index] || {}) }));
  const real = products.filter(({ asin }) => asin).length;
  // Too few: yesterday's shelf stays until it is two days old.
  batch.status = real >= Math.min(MIN_PRODUCTS, Math.ceil(batch.items.length / 2)) ? "complete" : "failed";
  if (batch.status === "complete") {
    await redis.set(SHOP_KEYS.latest, { day: batch.day, collectedAt: new Date(at).toISOString(),
      // Real products first, so that they fill the shelves people see first.
      products: [...products.filter(({ asin }) => asin), ...products.filter(({ asin }) => !asin)] });
  }
  await redis.set(SHOP_KEYS.batch, batch);
  return { action: "finished", ...shopSummary(batch) };
}

export function shopSummary(batch) {
  if (!batch) return null;
  return { day: batch.day, status: batch.status, postedAt: batch.postedAt, requested: batch.items.length, posted: batch.tasks.length,
    answered: Object.keys(batch.found).length, products: Object.values(batch.found).filter(Boolean).length,
    costUsd: batch.costUsd, errors: batch.errors.slice(0, 5) };
}

export async function runShopProducts({ redis = getRedis(), fetchImpl = globalThis.fetch, env = process.env, at = Date.now(),
  newsletter = getLatestNewsletter, budgetMs = 40_000 } = {}) {
  if (!env.DATAFORSEO_LOGIN || !env.DATAFORSEO_PASSWORD) return { action: "off" };
  if (!(await redis.set(SHOP_KEYS.lock, 1, { nx: true, ex: 58 }))) return { action: "busy" };
  const authorization = dataForSeoAuthorization(env.DATAFORSEO_LOGIN, env.DATAFORSEO_PASSWORD);
  const batch = parse(await redis.get(SHOP_KEYS.batch));
  if (batch?.status === "pending") return collect({ redis, fetchImpl, authorization, batch, at, deadline: Date.now() + budgetMs });
  const day = shopDay(at);
  if (batch?.day === day) return { action: "idle", ...shopSummary(batch) };
  if (await redis.get(SHOP_KEYS.halted)) return { action: "halted" };
  return post({ redis, fetchImpl, authorization, newsletter: await newsletter(), day, at });
}

// The list the website shows, or null when there is none less than two days old.
export async function getShopProducts(redis = getRedis(), at = Date.now()) {
  const latest = parse(await redis.get(SHOP_KEYS.latest));
  if (!Array.isArray(latest?.products) || !(at - Date.parse(latest.collectedAt) < MAX_AGE_MS)) return null;
  return latest;
}
