// TEMPORARY, 25 December 2026: one paid trial (about $0.10) of what DataForSEO
// can say about rising products and category leaders. Runs once, keeps short
// answers for three days, then this file goes away.
import { getRedis } from "./redis.js";
import { requestJson, dataForSeoAuthorization } from "./searchDemandCollector.js";
import { SHOP_KEYS } from "./shopProducts.js";

const API = "https://api.dataforseo.com/v3";
const KEY = "cafe:shop:v1:trial:2026-12-25a";
const KEEP = { ex: 3 * 24 * 3600 };
const KINDS = {
  trends: { post: `${API}/keywords_data/google_trends/explore/task_post`, get: `${API}/keywords_data/google_trends/explore/task_get` },
  amazon: { post: `${API}/merchant/amazon/products/task_post`, get: `${API}/merchant/amazon/products/task_get/advanced` },
  asin: { post: `${API}/merchant/amazon/asin/task_post`, get: `${API}/merchant/amazon/asin/task_get/advanced` }
};
const shopping = (category_code, time_range = "past_7_days") => ({ kind: "trends", tag: `${category_code}|${time_range}`,
  body: { location_code: 2840, language_code: "en", type: "froogle", time_range, category_code, item_types: ["google_trends_queries_list"] } });
const search = (keyword, department) => ({ kind: "amazon", tag: `${keyword}|${department || ""}`,
  body: { keyword, location_code: 2840, language_code: "en_US", ...(department ? { department } : {}) } });

function tasks(asins) {
  return [
    ...[18, 432, 44, 45, 11, 951, 271, 66, 71, 5, 78, 8, 20, 68, 65].map((code) => shopping(code)),
    ...[18, 432, 44, 11, 78].map((code) => shopping(code, "past_30_days")),
    ...[18, 44].map((code) => shopping(code, "past_90_days")),
    search("best sellers", "Toys & Games"), search("best sellers", "Beauty & Personal Care"), search("best sellers", "Electronics"),
    search("best sellers", "Books"), search("best seller", "Home & Kitchen"), search("squishy toys"), search("marshmallow comforter"),
    ...asins.map((asin) => ({ kind: "asin", tag: asin, body: { asin, location_code: 2840, language_code: "en_US" } }))
  ];
}

function short(kind, items) {
  if (kind === "trends") {
    const data = items.find((item) => String(item?.type).startsWith("google_trends_queries_list"))?.data;
    return { rising: (data?.rising || []).slice(0, 25), top: (data?.top || []).slice(0, 10) };
  }
  if (kind === "asin") return items.slice(0, 1).map((item) => ({ title: item.title, categories: item.categories, information: item.product_information, image: item.image_url, price: item.price_from }));
  return items.map((item) => [item.type, item.rank_group, item.data_asin, String(item.title || "").slice(0, 90), item.bought_past_month, item.is_best_seller, item.is_amazon_choice, item.price_from, item.rating?.value, item.rating?.votes_count, (item.labels || []).map((label) => label?.title).join("|")]);
}

export async function runShopTrial({ redis = getRedis(), fetchImpl = globalThis.fetch, env = process.env } = {}) {
  if (!env.DATAFORSEO_LOGIN || !env.DATAFORSEO_PASSWORD) return;
  const authorization = dataForSeoAuthorization(env.DATAFORSEO_LOGIN, env.DATAFORSEO_PASSWORD);
  const read = async (key) => { const value = await redis.get(key); return (typeof value === "string" ? JSON.parse(value) : value) ?? null; };
  let trial = await read(KEY);
  if (!trial) {
    if (!(await redis.set(`${KEY}:claim`, 1, { nx: true, ...KEEP }))) return;
    const latest = await read(SHOP_KEYS.latest);
    const asins = [...(latest?.lists?.best || []).slice(4, 8), ...(latest?.lists?.bought || []).slice(8, 11)].map(({ asin }) => asin);
    trial = { costUsd: 0, waiting: [], found: {}, errors: [] };
    const all = tasks(asins);
    for (const kind of Object.keys(KINDS)) {
      const list = all.filter((task) => task.kind === kind);
      try {
        const json = await requestJson(fetchImpl, KINDS[kind].post, { authorization, method: "POST", body: list.map(({ body, tag }) => ({ ...body, tag })) });
        trial.costUsd += Number(json.cost) || 0;
        (json.tasks || []).forEach((task, index) => (task?.status_code === 20100 ? trial.waiting.push({ id: task.id, kind, tag: list[index].tag })
          : trial.errors.push(`${kind} ${list[index]?.tag}: ${task?.status_code} ${task?.status_message}`)));
      } catch (error) { trial.errors.push(`${kind}: ${error.message}`); }
    }
    try {
      const json = await requestJson(fetchImpl, `${API}/keywords_data/google_trends/categories`, { authorization });
      trial.categories = (json.tasks?.[0]?.result || []).map((item) => [item.category_code, item.category_name, item.category_code_parent]);
    } catch (error) { trial.errors.push(`categories: ${error.message}`); }
  } else if (trial.waiting.length) {
    const still = [];
    await Promise.all(trial.waiting.map(async (task) => {
      try {
        const json = await requestJson(fetchImpl, `${KINDS[task.kind].get}/${encodeURIComponent(task.id)}`, { authorization });
        const answer = json.tasks?.[0];
        if ([40601, 40602].includes(answer?.status_code)) still.push(task);
        else trial.found[`${task.kind}|${task.tag}`] = answer?.status_code === 20000 ? short(task.kind, answer.result?.[0]?.items || []) : `${answer?.status_code} ${answer?.status_message}`;
      } catch (error) { still.push(task); trial.errors = [...trial.errors, error.message].slice(-10); }
    }));
    trial.waiting = still;
  } else return;
  await redis.set(KEY, trial, KEEP);
  console.log("shop-trial", JSON.stringify({ costUsd: trial.costUsd, waiting: trial.waiting.length, found: Object.keys(trial.found).length, errors: trial.errors.slice(0, 5) }));
}
