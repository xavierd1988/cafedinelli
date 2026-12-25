// The paper's two product lists, which also fill the Shop, once a day through
// DataForSEO's Standard queue (about $0.12 a day):
//   best   - the top product of each category: what Amazon's searches show as
//            the most bought (US, English);
//   rising - the products whose Google Shopping searches grow the most (Google
//            Trends, US, 30 days), with the photo and price of a match on Amazon.
// /api/cron/shop-products calls runShopProducts every ten minutes; most calls
// do nothing. A collection pays twice, for its searches and then for the photos
// of the rising products; reading the answers is free.
import { getRedis } from "./redis.js";
import { pickTrendName } from "./newsletterParse.js";
import { normalizeQueriesList } from "./searchDemand.js";
import { requestJson, dataForSeoAuthorization, TaskError, DATAFORSEO_EXPLORE_TASK_POST_URL, DATAFORSEO_EXPLORE_TASK_GET_URL } from "./searchDemandCollector.js";

const AMAZON = "https://api.dataforseo.com/v3/merchant/amazon/products";
export const SHOP_TASK_POST_URL = `${AMAZON}/task_post`;
export const SHOP_TASK_GET_URL = `${AMAZON}/task_get/advanced`;
// A collection reported above this stops the next ones until someone looks.
export const SHOP_MAX_COLLECTION_USD = 0.2;
// The shop day changes at 8 AM New York: the answers can take 45 minutes and
// the morning paper, which prints the lists, comes at about 9:35.
const DAY_START_HOUR = 8;
const MAX_AGE_MS = 48 * 3600e3;
const COLLECT_WINDOW_MS = 90 * 60e3;
const LIST_SIZE = 15;
const MIN_PRODUCTS = 10;
const RECENT_DAYS = 6;
export const SHOP_MAX_LOOKUPS = 30;
const OK = 20000, CREATED = 20100, NO_RESULTS = 40102;
const PENDING = new Set([40601, 40602]);
const PREFIX = "cafe:shop:v1";
export const SHOP_KEYS = { latest: `${PREFIX}:latest`, batch: `${PREFIX}:month:batch`, lock: `${PREFIX}:lock`,
  halted: `${PREFIX}:halted`, claim: (day) => `${PREFIX}:month:claim:${day}` };

const parse = (value) => (typeof value === "string" ? JSON.parse(value) : value) ?? null;
const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
export const shopDay = (at) => dayFormat.format(new Date(at - DAY_START_HOUR * 3600e3));

// Amazon refuses its own chart pages to robots, so the top of a category comes
// from everyday searches. The order mixes the categories in the paper.
export const SHOP_CATEGORIES = [
  { name: "Toys & Games", searches: ["toys for kids", "board games"] },
  { name: "Beauty", searches: ["skin care", "makeup"] },
  { name: "Kitchen", searches: ["kitchen gadgets", "air fryer"] },
  { name: "Pets", searches: ["dog treats", "cat litter"] },
  { name: "Electronics", searches: ["wireless earbuds", "streaming device"] },
  { name: "Grocery", searches: ["snacks"] },
  { name: "Fashion", searches: ["womens leggings", "mens socks"] },
  { name: "Health", searches: ["vitamins"] },
  { name: "Tools & Home", searches: ["led light bulbs"] },
  { name: "Baby", searches: ["baby wipes"] },
  { name: "Office", searches: ["printer paper", "gel pens"] },
  { name: "Sports & Outdoors", searches: ["stainless steel water bottle"] },
  { name: "Automotive", searches: ["car accessories"] },
  { name: "Household", searches: ["paper towels", "laundry detergent"] },
  // Amazon sometimes ignores the department: only real books are kept.
  { name: "Books", searches: ["best sellers"], department: "Books", label: /hardcover|paperback/i }
];

// Google Trends categories (codes read from DataForSEO's list, December 2026).
// Pets and Automotive are left out: Google files films and shoes there.
export const SHOP_RISING = [[432, "Toys"], [78, "Electronics"], [11, "Home"], [44, "Beauty"], [68, "Fashion"], [951, "Kitchen"], [697, "Shoes"],
  [920, "Board Games"], [263, "Sports"], [45, "Health"], [948, "Bed & Bath"], [271, "Appliances"], [284, "Crafts"], [71, "Food & Drink"]];

function shortTitle(value) {
  const title = String(value).replace(/—/g, "-").replace(/\s+/g, " ").trim();
  const first = title.split(/\s[-–|]\s|, | \(/)[0];
  const text = first.length >= 12 ? first : title;
  return text.length <= 70 ? text : `${text.slice(0, 70).replace(/\s+\S*$/, "")}…`;
}

// The products of one Amazon search, in Amazon's order. Ads are left out.
export function readProducts(items, label) {
  return (Array.isArray(items) ? items : []).flatMap((item) => {
    const asin = item?.data_asin, price = Number(item?.price_from);
    if (item?.type !== "amazon_serp" || !/^[A-Z0-9]{10}$/.test(asin || "")) return [];
    if (!/^https:\/\/(m\.media-amazon\.com|images-[a-z0-9-]+\.ssl-images-amazon\.com)\/[^\s"'<>]+$/i.test(item.image_url || "")) return [];
    if (item.currency !== "USD" || !(price > 0) || !item.title) return [];
    if (label && !(item.labels || []).some((entry) => label.test(entry?.title || ""))) return [];
    const title = shortTitle(item.title), name = rowName(title), upTo = Number(item.price_to);
    if (!name) return [];
    return [{ asin, name, title, full: String(item.title), image: item.image_url, price: `${upTo > price ? "From " : ""}$${price.toFixed(2)}`,
      bought: Number(item.bought_past_month) || 0, badge: item.is_best_seller === true }];
  });
}

// The paper's reader must find this very name in the row.
function rowName(title) {
  const name = pickTrendName([title]);
  return name && pickTrendName(["1.", "", `${title} — Category`, "100K+ bought"]) === name ? name : "";
}

// What is worth keeping of one search for the list: the most bought products
// and the Best Seller badges.
export const readTop = (items, label) => readProducts(items, label).filter(({ bought, badge }) => bought || badge)
  .sort((one, two) => two.bought - one.bought || two.badge - one.badge).slice(0, 12).map(({ full, ...product }) => product);

// The top product of each category, then the second ones if categories are
// missing. Amazon's counts stop at 100K+, so many products share the first
// place: among equals, one the paper has not shown this week comes first.
export function buildBest(tops, recent = {}) {
  const seen = new Set(), list = [];
  const pools = SHOP_CATEGORIES.map(({ name }, index) => (tops[index] || []).map((product) => ({ ...product, category: name }))
    .sort((one, two) => two.bought - one.bought || (one.asin in recent) - (two.asin in recent) || two.badge - one.badge));
  for (let round = 0; round < LIST_SIZE && list.length < LIST_SIZE; round++) {
    for (const pool of pools) {
      const product = pool.find(({ asin, name }) => !seen.has(asin) && !seen.has(name.toLowerCase()));
      if (!product || list.length >= LIST_SIZE) continue;
      seen.add(product.asin).add(product.name.toLowerCase());
      list.push(product);
    }
  }
  return list.sort((one, two) => two.bought - one.bought);
}

// Rising searches that are not one product: shops, places, questions, whole
// departments, greetings; and products the paper does not recommend.
const NOT_A_PRODUCT = /&|\b(near|nearby|stores?|shops?|shopping|outlet|mart|market|supercenter|hours|open|closed|sales?|deals?|coupons?|promo|clearance|e?gift ?cards?|how|what|when|where|why|is|vs|today|images?|gifs?|wishes|merry|movies?|trailer|tickets?|recipes?|menu|restaurants?|pharmacy|salon|grooming|repair|login|accessories|apparel|ropa|para|walmart|target|amazon|costco|best buy|gamestop|walgreens|cvs|kroger|safeway|sam'?s club|home depot|lowe'?s|kohl'?s|macy'?s|ulta|sephora|petsmart|petco|etsy|ebay|temu|shein|canada|foot locker|micro ?center|big (5|five)|dunham'?s|scheels|academy sports|dick'?s|bath and body( works)?|crate and barrel|williams[- ]sonoma|northern tool|hamilton beach|black n decker|discount|furniture and mattress|sporting goods|industries|hardware)\b/i;
const NOT_RECOMMENDED = /\b(nitrous|galaxy gas|whipped cream charger|ammo|luger|(?<!massage |glue |water |nerf |heat )guns?|rifles?|pistols?|knuckles|tasers?|vapes?|vaping|e-?cig\w*|cigar\w*|tobacco|nicotine|zyn|hookah|bongs?|cannabis|thc|cbd|weed|kratom|kava|delta[ -]?\d|mushrooms?|liquor|vodka|whiske?y|bourbon|tequilas?|rum|gin|wine|beer|champagne|prosecco|sex\w*|dildo\w*|vibrators?|lingerie|ozempic|semaglutide|tirzepatide|peptides?|steroids?|testosterone|viagra|pills?|death|died)\b/i;
const words = (text) => String(text).toLowerCase().replace(/['’]/g, "").split(/[^a-z0-9]+/).filter(Boolean).map((word) => (word.length > 3 ? word.replace(/(?:(?<=s)es|ies|ie|(?<!s)s|y)$/, "") : word));

function displayName(query) {
  return query.replace(/\s+/g, " ").trim().split(" ").map((word) => (/^(?=.*\d)[a-z\d]{2,4}$/i.test(word) && /^[a-z]{2}/i.test(word) ? word.toUpperCase() : word[0].toUpperCase() + word.slice(1))).join(" ");
}

export function readRising(items) {
  const list = (Array.isArray(items) ? items : []).find((item) => String(item?.type).startsWith("google_trends_queries_list"));
  return normalizeQueriesList(list?.data?.rising).filter(({ query, value }) => value >= 50 && query.length <= 60 && /^[\x20-\x7e]+$/.test(query)
    && query.trim().split(/\s+/).length >= 2 && !NOT_A_PRODUCT.test(query) && !NOT_RECOMMENDED.test(query) && rowName(displayName(query)))
    .map(({ query, value }) => ({ query, rise: Math.round(value) })).slice(0, 12);
}

// Which rising searches get a photo: the categories take turns, and two
// searches about the same thing ("playstation portal", "playstation portable") count once.
export function chooseRising(rising) {
  const used = new Set(), chosen = [];
  const waiting = SHOP_RISING.map(([, category], index) => (rising[index] || []).map((row) => ({ ...row, category })).sort((one, two) => two.rise - one.rise));
  while (chosen.length < SHOP_MAX_LOOKUPS && waiting.some((rows) => rows.length)) {
    for (const rows of waiting) {
      while (rows.length) {
        const row = rows.shift(), mine = words(row.query).filter((word) => word.length > 3);
        if (mine.some((word) => used.has(word))) continue;
        mine.forEach((word) => used.add(word));
        if (chosen.length < SHOP_MAX_LOOKUPS) chosen.push(row);
        break;
      }
    }
  }
  return chosen;
}

// The first Amazon product that really is what people search: its words stand
// together near the start of the title, and it is not a part or an accessory.
const LINKS = new Set(words("for fits fit compatible replacement replaces with inspired like"));
const PEOPLE = new Set(words("men mens women womens kids boys girls adults baby toddlers him her"));
const PARTS = words("case cover charger adapter grate replacement part strap stand mount holder filter sticker decal skin protector cable cord battery remote manual poster keychain refill");
export function matchRising(query, items) {
  const wanted = [...new Set(words(query))];
  return readProducts(items).find(({ full, title: short }) => {
    const title = words(full);
    const start = title.findIndex((word, index) => wanted.includes(word) && wanted.every((other) => title.slice(index, index + wanted.length + 3).includes(other)));
    if (start < 0 || start > 8) return false;
    const end = Math.max(...wanted.map((word) => title.indexOf(word, start)));
    if (title.slice(0, end).some((word, index) => LINKS.has(word) && !wanted.includes(word) && !PEOPLE.has(title[index + 1]))) return false;
    const named = [...words(short), ...title.slice(0, end + 3)];
    return !PARTS.some((part) => named.includes(part) && !wanted.includes(part));
  }) || null;
}

// Google sometimes files electronics under Health or Home.
const ELECTRONICS = /\b(buds|earbuds|headphones?|speakers?|tablets?|laptops?|kindle|ipad|iphone|galaxy|meta quest|vr headsets?|consoles?|ps5|playstation|xbox|nintendo|smart ?watch(es)?|ai glasses)\b/i;
const shelfOf = ({ query, category }) => (category !== "Toys" && ELECTRONICS.test(query) ? "Electronics" : category);

// One rising product per category, then the second ones; the fastest first.
export function buildRising(chosen, matches, best = []) {
  const seen = new Set(best.flatMap(({ asin, name }) => [asin, name.toLowerCase()])), counts = {}, list = [];
  const rows = chosen.flatMap((row, index) => {
    const product = matches[index], name = displayName(row.query);
    if (!product || seen.has(product.asin) || seen.has(name.toLowerCase())) return [];
    seen.add(product.asin).add(name.toLowerCase());
    const category = shelfOf(row), turn = counts[category] = (counts[category] ?? -1) + 1;
    return [{ turn, entry: { asin: product.asin, name, title: product.title, image: product.image, price: product.price, category, rise: row.rise } }];
  });
  rows.sort((one, two) => one.turn - two.turn || two.entry.rise - one.entry.rise);
  for (const { entry } of rows.slice(0, LIST_SIZE)) list.push(entry);
  return list.sort((one, two) => two.rise - one.rise);
}

function readTask(json) {
  if (json?.status_code !== OK) throw new TaskError(`DataForSEO ${json?.status_code ?? "?"}`, Number(json?.status_code) >= 50000);
  const task = json.tasks?.[0], code = Number(task?.status_code);
  if (PENDING.has(code)) return null;
  if (code === NO_RESULTS) return [];
  if (code !== OK) throw new TaskError(`DataForSEO task ${code || "?"}: ${String(task?.status_message || "error").slice(0, 120)}`, code >= 50000 || code === 40202 || code === 40209);
  return task.result?.[0]?.items || [];
}

const topSearches = SHOP_CATEGORIES.flatMap(({ searches, department }, category) => searches.map((keyword) => ({ kind: "top", keyword, department, category })));
export const SHOP_SEARCHES = topSearches.length;
const amazonBody = ({ keyword, department }) => ({ keyword, location_code: 2840, language_code: "en_US", ...(department ? { department } : {}) });
const risingBody = (code) => ({ location_code: 2840, language_code: "en", type: "froogle", time_range: "past_30_days", category_code: code, item_types: ["google_trends_queries_list"] });

// Paid. Never retried: a lost answer may already have created paid tasks.
async function pay({ fetchImpl, authorization, batch, url, jobs }) {
  if (!jobs.length) return;
  try {
    const json = await requestJson(fetchImpl, url, { authorization, method: "POST", body: jobs.map(({ body }, index) => ({ ...body, tag: String(index) })) });
    if (json?.status_code !== OK) throw new TaskError(`DataForSEO ${json?.status_code ?? "?"}: ${String(json?.status_message || "error").slice(0, 120)}`, false);
    batch.costUsd = Math.round((batch.costUsd + (Number(json.cost) || 0)) * 1e4) / 1e4;
    (json.tasks || []).forEach((task, position) => {
      const job = jobs[Number(task?.data?.tag ?? position)];
      if (task?.status_code === CREATED && typeof task.id === "string" && job) batch.tasks.push({ id: task.id, kind: job.kind, index: job.index });
      else batch.errors.push(`${job?.kind} task ${task?.status_code ?? "?"}: ${String(task?.status_message || "not created").slice(0, 120)}`);
    });
  } catch (error) {
    batch.errors.push(`${jobs[0].kind}: ${error.message}`);
  }
}

async function saveBatch(redis, batch) {
  await redis.set(SHOP_KEYS.batch, batch);
  if (batch.costUsd > SHOP_MAX_COLLECTION_USD) await redis.set(SHOP_KEYS.halted, { at: batch.postedAt, reason: `collection cost $${batch.costUsd}` });
}

async function post({ redis, fetchImpl, authorization, day, at }) {
  // Claimed before paying, so that a day is never paid twice.
  if (!(await redis.set(SHOP_KEYS.claim(day), 1, { nx: true, ex: 3 * 24 * 3600 }))) return { action: "idle", day };
  const postedAt = new Date(at).toISOString();
  const batch = { day, postedAt, stageAt: postedAt, stage: "searches", tasks: [], found: {}, chosen: [], errors: [], costUsd: 0, status: "pending" };
  await Promise.all([
    pay({ fetchImpl, authorization, batch, url: SHOP_TASK_POST_URL, jobs: topSearches.map((search, index) => ({ kind: "top", index, body: amazonBody(search) })) }),
    pay({ fetchImpl, authorization, batch, url: DATAFORSEO_EXPLORE_TASK_POST_URL, jobs: SHOP_RISING.map(([code], index) => ({ kind: "rising", index, body: risingBody(code) })) })
  ]);
  if (!batch.tasks.length) batch.status = "failed";
  await saveBatch(redis, batch);
  return { action: "posted", ...shopSummary(batch) };
}

const resultKey = ({ kind, index }) => `${kind}:${index}`;
const READ = {
  top: (items, index) => readTop(items, SHOP_CATEGORIES[topSearches[index].category].label),
  rising: (items) => readRising(items),
  photo: (items, index, batch) => matchRising(batch.chosen[index].query, items)
};
const waitingTasks = (batch) => batch.tasks.filter((task) => batch.found[resultKey(task)] === undefined);

async function collect({ redis, fetchImpl, authorization, batch, at, deadline }) {
  const waiting = waitingTasks(batch);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(6, waiting.length) }, async () => {
    while (next < waiting.length && Date.now() < deadline) {
      const task = waiting[next++], base = task.kind === "rising" ? DATAFORSEO_EXPLORE_TASK_GET_URL : SHOP_TASK_GET_URL;
      try {
        const items = readTask(await requestJson(fetchImpl, `${base}/${encodeURIComponent(task.id)}`, { authorization }));
        if (items) batch.found[resultKey(task)] = READ[task.kind](items, task.index, batch);
      } catch (error) {
        if (!error.retriable) batch.found[resultKey(task)] = null;
        batch.errors = [...batch.errors, `${resultKey(task)}: ${error.message}`].slice(-10);
      }
    }
  }));
  if (waitingTasks(batch).length && at - Date.parse(batch.stageAt) < COLLECT_WINDOW_MS) {
    await saveBatch(redis, batch);
    return { action: "collecting", ...shopSummary(batch) };
  }
  if (batch.stage === "searches") {
    batch.chosen = chooseRising(SHOP_RISING.map((_, index) => batch.found[`rising:${index}`]));
    batch.tasks = batch.tasks.filter((task) => batch.found[resultKey(task)] !== undefined);
    batch.stage = "photos";
    batch.stageAt = new Date(at).toISOString();
    // Saved before paying: the photos are never paid twice either.
    await saveBatch(redis, batch);
    await pay({ fetchImpl, authorization, batch, url: SHOP_TASK_POST_URL,
      jobs: batch.chosen.map(({ query }, index) => ({ kind: "photo", index, body: amazonBody({ keyword: query }) })) });
    await saveBatch(redis, batch);
    if (waitingTasks(batch).length) return { action: "photos", ...shopSummary(batch) };
  }
  return finish({ redis, batch, at });
}

async function finish({ redis, batch, at }) {
  const previous = parse(await redis.get(SHOP_KEYS.latest));
  const since = shopDay(Date.parse(`${batch.day}T17:00:00Z`) - RECENT_DAYS * 24 * 3600e3);
  const recent = Object.fromEntries(Object.entries(previous?.recent || {}).filter(([, day]) => day >= since && day < batch.day));
  const tops = SHOP_CATEGORIES.map((_, category) => topSearches.flatMap((search, index) => (search.category === category ? batch.found[`top:${index}`] || [] : [])));
  const best = buildBest(tops, recent);
  const rising = buildRising(batch.chosen, batch.chosen.map((_, index) => batch.found[`photo:${index}`]), best);
  const products = [...best, ...rising];
  batch.products = products.length;
  // Too few: yesterday's lists stay until they are two days old.
  batch.status = best.length >= MIN_PRODUCTS ? "complete" : "failed";
  if (batch.status === "complete") {
    await redis.set(SHOP_KEYS.latest, { day: batch.day, collectedAt: new Date(at).toISOString(), lists: { best, rising },
      recent: { ...recent, ...Object.fromEntries(best.map(({ asin }) => [asin, batch.day])) },
      products: products.map(({ name, title, asin, image, price }) => ({ name, title, asin, image, price, emoji: "🛍", search: name })) });
  }
  await saveBatch(redis, batch);
  return { action: "finished", best: best.length, rising: rising.length, ...shopSummary(batch) };
}

export function shopSummary(batch) {
  if (!batch) return null;
  return { day: batch.day, status: batch.status, stage: batch.stage, postedAt: batch.postedAt, posted: batch.tasks.length,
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
