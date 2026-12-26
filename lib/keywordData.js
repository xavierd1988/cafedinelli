// Google search figures for a short list of phrases: monthly searches, trend, difficulty and price per
// click, from DataForSEO Labs "Keyword Overview" (United States, English). Server-only and private: used
// by the owner's own tools, never by a page. See docs/keyword-data.md.
import { getRedis } from "./redis.js";
import { requestJson, dataForSeoAuthorization, TaskError } from "./searchDemandCollector.js";

export const KEYWORD_OVERVIEW_URL = "https://api.dataforseo.com/v3/dataforseo_labs/google/keyword_overview/live";
export const ACCOUNT_URL = "https://api.dataforseo.com/v3/appendix/user_data"; // free
// Published price, checked December 26, 2026: one request, plus each phrase that has data.
export const KEYWORD_PRICE_USD = { request: 0.012, phrase: 0.00012 };
export const KEYWORD_MAX_PHRASES = 100;
export const KEYWORD_MAX_USD_PER_DAY = 0.25;
// DataForSEO refreshes these figures once a month: asking again sooner would only cost money.
const KEEP_MS = 14 * 24 * 3600e3;
// One stored object for every phrase read: one database call to read them, one to write.
export const KEYWORD_KEYS = { rows: "cafe:keyword-data:v1:rows", spent: (day) => `cafe:keyword-data:v1:spent:${day}`, lock: "cafe:keyword-data:v1:lock" };
const parse = (value) => { try { return typeof value === "string" ? JSON.parse(value) : value ?? null; } catch { return null; } };
const money = (value) => Math.round(value * 1e5) / 1e5;
const day = (at) => new Date(at).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const whole = (value) => Number.isFinite(value) ? value : null;

// DataForSEO takes at most 80 characters and 10 words per phrase, in lower case.
export function cleanPhrases(value) {
  if (!Array.isArray(value)) return null;
  const phrases = [...new Set(value.map((item) => typeof item === "string" ? item.toLowerCase().replace(/\s+/g, " ").trim() : ""))].filter(Boolean);
  const fine = phrases.length > 0 && phrases.length <= KEYWORD_MAX_PHRASES
    && phrases.every((phrase) => phrase.length <= 80 && phrase.split(" ").length <= 10 && /^[\p{L}\p{N} '’&.+#-]+$/u.test(phrase));
  return fine ? phrases : null;
}

// A phrase Google has no figure for is left out by DataForSEO: `volume` is null, never zero.
export function readOverview(json) {
  const task = json?.tasks?.[0];
  if (json?.status_code !== 20000 || task?.status_code !== 20000) {
    const code = task?.status_code ?? json?.status_code ?? "?";
    throw new TaskError(`DataForSEO ${code}: ${String(task?.status_message || json?.status_message || "error").slice(0, 120)}`, false);
  }
  const rows = new Map();
  for (const item of task.result?.[0]?.items || []) {
    if (typeof item?.keyword !== "string") continue;
    const info = item.keyword_info || {};
    rows.set(item.keyword.toLowerCase(), {
      volume: whole(info.search_volume), cpc: whole(info.cpc), competition: typeof info.competition_level === "string" ? info.competition_level.toLowerCase() : null,
      yearly: whole(info.search_volume_trend?.yearly), quarterly: whole(info.search_volume_trend?.quarterly), difficulty: whole(item.keyword_properties?.keyword_difficulty),
      intent: typeof item.search_intent_info?.main_intent === "string" ? item.search_intent_info.main_intent : null,
      months: (Array.isArray(info.monthly_searches) ? info.monthly_searches : []).filter((month) => month?.year && month?.month && Number.isFinite(month.search_volume))
        .map((month) => [`${month.year}-${String(month.month).padStart(2, "0")}`, month.search_volume]).sort().slice(-12)
    });
  }
  return { rows, cost: whole(json.cost) ?? whole(task.cost) ?? 0 };
}

async function balance(fetchImpl, authorization) {
  try {
    const json = await requestJson(fetchImpl, ACCOUNT_URL, { authorization, timeoutMs: 15_000 });
    return whole(json?.tasks?.[0]?.result?.[0]?.money?.balance);
  } catch { return null; }
}

export async function getKeywordData(phrases, { redis = getRedis(), fetchImpl = globalThis.fetch, env = process.env, at = Date.now() } = {}) {
  const authorization = dataForSeoAuthorization(env.DATAFORSEO_LOGIN, env.DATAFORSEO_PASSWORD);
  const stored = async () => Object.entries(parse(await redis.get(KEYWORD_KEYS.rows)) || {}).filter(([, row]) => at - Date.parse(row?.readAt) < KEEP_MS);
  const known = new Map(await stored());
  const missing = phrases.filter((phrase) => !known.has(phrase));
  let cost = 0, refused = null;
  if (missing.length) {
    // One paid request at a time, so that two callers cannot both pass under the daily limit.
    if (!(await redis.set(KEYWORD_KEYS.lock, 1, { nx: true, ex: 45 }))) refused = "busy";
    else {
      const spent = Number(parse(await redis.get(KEYWORD_KEYS.spent(day(at))))) || 0;
      const most = KEYWORD_PRICE_USD.request + missing.length * KEYWORD_PRICE_USD.phrase;
      if (spent + most > KEYWORD_MAX_USD_PER_DAY) refused = "daily limit";
      else {
        // Counted before asking: a lost answer may still have been charged.
        await redis.set(KEYWORD_KEYS.spent(day(at)), money(spent + most), { ex: 3 * 24 * 3600 });
        const read = readOverview(await requestJson(fetchImpl, KEYWORD_OVERVIEW_URL, { authorization, method: "POST", body: [{ keywords: missing, location_code: 2840, language_code: "en" }] }));
        cost = read.cost;
        await redis.set(KEYWORD_KEYS.spent(day(at)), money(spent + cost), { ex: 3 * 24 * 3600 });
        for (const phrase of missing) {
          const row = { ...(read.rows.get(phrase) || { volume: null }), readAt: new Date(at).toISOString() };
          known.set(phrase, row);
        }
        await redis.set(KEYWORD_KEYS.rows, Object.fromEntries([...await stored(), ...missing.map((phrase) => [phrase, known.get(phrase)])]), { ex: KEEP_MS / 1000 });
      }
      await redis.set(KEYWORD_KEYS.lock, 0, { ex: 1 });
    }
  }
  return { keywords: phrases.map((phrase) => ({ phrase, ...(known.get(phrase) || { volume: null, readAt: null }) })), costUsd: money(cost), refused, balanceUsd: await balance(fetchImpl, authorization) };
}
