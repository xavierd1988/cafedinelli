// DataForSEO client for the "Search demand" snapshot. Server-only (the
// scheduled collector, the operator script and tests); never imported by the
// browser. Credentials are passed in by the caller, sent only as the Basic
// authorization header, and never logged or written. See docs/search-demand.md.
import {
  SEARCH_DEMAND_SCHEMA_VERSION, SEARCH_DEMAND_SOURCE, SEARCH_DEMAND_PERIOD, SEARCH_DEMAND_MAX_PHRASES,
  SEARCH_DEMAND_SELECTION, SEARCH_DEMAND_RUBRICS, SEARCH_DEMAND_COUNTRIES, SEARCH_DEMAND_STATES,
  searchDemandZones, googleTrendsExploreUrl, normalizeQueriesList, selectSearchDemandPhrases,
  searchDemandDatasetStatus
} from "./searchDemand.js";

const EXPLORE = "https://api.dataforseo.com/v3/keywords_data/google_trends/explore";
export const DATAFORSEO_EXPLORE_LIVE_URL = `${EXPLORE}/live`;
export const DATAFORSEO_EXPLORE_TASK_POST_URL = `${EXPLORE}/task_post`;
export const DATAFORSEO_EXPLORE_TASKS_READY_URL = `${EXPLORE}/tasks_ready`;
export const DATAFORSEO_EXPLORE_TASK_GET_URL = `${EXPLORE}/task_get`;
// Published prices per Google Trends Explore task (dataforseo.com/pricing,
// checked December 2026): Live answers at once; the Standard queue answers
// within 45 minutes. Used for estimates only; runs record the cost DataForSEO
// returns.
export const DATAFORSEO_EXPLORE_LIVE_PRICE_USD = 0.011;
export const DATAFORSEO_EXPLORE_STANDARD_PRICE_USD = 0.0027;
export const DATAFORSEO_TASKS_PER_POST = 100;
export const SEARCH_DEMAND_SNAPSHOT_ID = "cafedinelli-explore-7d-5rubrics-22zones-v4";
const OK = 20000;
const CREATED = 20100;
const PENDING = new Set([40601, 40602]); // task handed / task in queue

// One task per zone and source topic: 22 zones × 14 topics = 308.
export function searchDemandTasks() {
  return searchDemandZones().flatMap((zone) => SEARCH_DEMAND_RUBRICS.flatMap((rubric) => rubric.topics.map((topic) => {
    const tag = `${zone.geo}|${rubric.id}|${topic.code}`;
    return { zone, rubric, topic, tag, body: [{
      location_code: zone.locationCode, language_code: "en", type: "web",
      time_range: SEARCH_DEMAND_PERIOD.timeRange, category_code: topic.code,
      item_types: ["google_trends_queries_list"], tag
    }] };
  })));
}

const money = (value) => Math.round(value * 100) / 100;
export function searchDemandPlan() {
  const tasks = searchDemandTasks();
  return { zones: searchDemandZones().length, topics: SEARCH_DEMAND_RUBRICS.reduce((sum, { topics }) => sum + topics.length, 0),
    rubrics: SEARCH_DEMAND_RUBRICS.length, requests: tasks.length,
    estimatedCostUsd: money(tasks.length * DATAFORSEO_EXPLORE_LIVE_PRICE_USD),
    estimatedStandardCostUsd: money(tasks.length * DATAFORSEO_EXPLORE_STANDARD_PRICE_USD) };
}

export class TaskError extends Error {
  constructor(message, retriable) { super(message); this.retriable = retriable; }
}

// Reads the "Related queries" item of one Live or Task GET response. A
// category with no related queries is a valid, empty result. A task that is
// still queued returns { pending: true }.
export function parseExploreResponse(json) {
  if (json?.status_code !== OK) throw new TaskError(`DataForSEO ${json?.status_code ?? "?"}: ${String(json?.status_message || "error").slice(0, 120)}`, Number(json?.status_code) >= 50000);
  const task = json.tasks?.[0];
  if (PENDING.has(Number(task?.status_code))) return { pending: true };
  if (task?.status_code !== OK) {
    const code = Number(task?.status_code);
    const message = String(task?.status_message || "task error").slice(0, 120);
    throw new TaskError(`DataForSEO task ${task?.status_code ?? "?"}: ${message}`, code >= 50000 || /rate.?limit|too many/i.test(message));
  }
  const result = task.result?.[0] || {};
  const item = (result.items || []).find((entry) => typeof entry?.type === "string" && entry.type.startsWith("google_trends_queries_list"));
  return { top: normalizeQueriesList(item?.data?.top), rising: normalizeQueriesList(item?.data?.rising),
    collectedAt: typeof result.datetime === "string" ? result.datetime : null,
    cost: Number.isFinite(task.cost) ? task.cost : Number.isFinite(json.cost) ? json.cost : 0 };
}

// The snapshot the website shows, from per-task results keyed by tag
// ("US-NY|news|16" → { ok, top, rising, collectedAt }). Missing or failed
// tasks become failed topics; the website says so instead of inventing data.
export function buildSearchDemandSnapshot(results, { now = new Date(), id = SEARCH_DEMAND_SNAPSHOT_ID } = {}) {
  const get = (tag) => results instanceof Map ? results.get(tag) : results?.[tag];
  const datasets = searchDemandZones().flatMap((zone) => SEARCH_DEMAND_RUBRICS.map((rubric) => {
    const groups = selectSearchDemandPhrases(rubric.topics.map((topic) => {
      const value = get(`${zone.geo}|${rubric.id}|${topic.code}`);
      return { code: topic.code, name: topic.name, status: value?.ok ? "complete" : "failed",
        top: value?.ok ? value.top : [], rising: value?.ok ? value.rising : [],
        collectedAt: value?.ok ? value.collectedAt || null : null, googleTrendsUrl: googleTrendsExploreUrl(zone.geo, topic.code) };
    }), SEARCH_DEMAND_MAX_PHRASES);
    return { country: zone.country, area: zone.area, category: rubric.id, status: searchDemandDatasetStatus(groups), groups };
  }));
  return {
    schemaVersion: SEARCH_DEMAND_SCHEMA_VERSION, id,
    collectedAt: now.toISOString(), source: SEARCH_DEMAND_SOURCE, period: { ...SEARCH_DEMAND_PERIOD },
    coverage: {
      countries: SEARCH_DEMAND_COUNTRIES.map((country) => ({ ...country })),
      categories: SEARCH_DEMAND_RUBRICS.map(({ id: rubricId, name }) => ({ id: rubricId, name })),
      states: SEARCH_DEMAND_STATES.map(({ area }) => area),
      maxExpressionsPerRubricZone: SEARCH_DEMAND_MAX_PHRASES, selection: SEARCH_DEMAND_SELECTION
    },
    datasets
  };
}

// Pasted keys often carry a space, a line break or quotes; none can be part of
// a DataForSEO API login or password.
export function cleanCredential(value) {
  const text = String(value ?? "").trim();
  const quoted = /^(["'])(.*)\1$/s.exec(text);
  return (quoted ? quoted[2] : text).trim();
}

export function dataForSeoAuthorization(login, password) {
  const user = cleanCredential(login), secret = cleanCredential(password);
  if (!user || !secret) throw new Error("DataForSEO credentials are required");
  return `Basic ${Buffer.from(`${user}:${secret}`).toString("base64")}`;
}

export async function requestJson(fetchImpl, url, { authorization, method = "GET", body, timeoutMs = 30_000 }) {
  let response;
  try {
    response = await fetchImpl(url, { method, cache: "no-store",
      headers: { Authorization: authorization, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new TaskError(error?.name === "TimeoutError" ? "request timed out" : "network error", true);
  }
  if (!response.ok) {
    // DataForSEO explains a refusal in the body (wrong keys, IP not allowed,
    // account not activated); keep its code and message, never the request.
    let detail = "";
    try {
      const data = await response.json();
      const code = data?.status_code, message = String(data?.status_message ?? "").replace(/\s+/g, " ").trim().slice(0, 140);
      if (code || message) detail = ` [${[code, message].filter(Boolean).join(" ")}]`;
    } catch {}
    throw new TaskError(`HTTP ${response.status}${detail}`, response.status === 429 || response.status >= 500);
  }
  try { return await response.json(); } catch { throw new TaskError("invalid JSON response", true); }
}

// Standard queue, step 1: creates every task (100 per call). Returns the
// created task ids with their tags, the tasks DataForSEO refused, and the
// cost it reports. Nothing is retried here: a lost response could already
// have created (and charged) tasks.
export async function postSearchDemandTasks({ authorization, fetch: fetchImpl = globalThis.fetch, tasks = searchDemandTasks() }) {
  const posted = [];
  const errors = [];
  let costUsd = 0;
  for (let index = 0; index < tasks.length; index += DATAFORSEO_TASKS_PER_POST) {
    const chunk = tasks.slice(index, index + DATAFORSEO_TASKS_PER_POST);
    try {
      const json = await requestJson(fetchImpl, DATAFORSEO_EXPLORE_TASK_POST_URL, { authorization, method: "POST",
        body: chunk.map(({ body }) => body[0]) });
      if (json?.status_code !== OK) throw new TaskError(`DataForSEO ${json?.status_code ?? "?"}: ${String(json?.status_message || "error").slice(0, 120)}`, false);
      if (Number.isFinite(json.cost)) costUsd += json.cost;
      (json.tasks || []).forEach((task, position) => {
        const tag = typeof task?.data?.tag === "string" ? task.data.tag : chunk[position]?.tag;
        if (task?.status_code === CREATED && typeof task.id === "string" && tag) posted.push({ id: task.id, tag });
        else errors.push(`${tag || "?"}: DataForSEO task ${task?.status_code ?? "?"}: ${String(task?.status_message || "not created").slice(0, 120)}`);
      });
    } catch (error) {
      errors.push(`${chunk.length} tasks from ${chunk[0].tag}: ${error.message}`);
    }
  }
  return { posted, errors, costUsd: Math.round(costUsd * 10000) / 10000 };
}

// Standard queue, step 2: ids of finished tasks not collected yet (free).
export async function readySearchDemandTaskIds({ authorization, fetch: fetchImpl = globalThis.fetch }) {
  const json = await requestJson(fetchImpl, DATAFORSEO_EXPLORE_TASKS_READY_URL, { authorization });
  if (json?.status_code !== OK) throw new TaskError(`DataForSEO ${json?.status_code ?? "?"}: ${String(json?.status_message || "error").slice(0, 120)}`, true);
  return (json.tasks || []).flatMap((task) => task?.status_code === OK ? task.result || [] : [])
    .map((item) => item?.id).filter((id) => typeof id === "string");
}

// Standard queue, step 3: one task's result (free for 30 days).
export async function getSearchDemandTask({ authorization, fetch: fetchImpl = globalThis.fetch, id }) {
  return parseExploreResponse(await requestJson(fetchImpl, `${DATAFORSEO_EXPLORE_TASK_GET_URL}/${encodeURIComponent(id)}`, { authorization }));
}

// What DataForSEO really returned for one finished task, without the rows:
// used when a whole collection comes back empty. Free (task GET).
export async function describeSearchDemandTask({ authorization, fetch: fetchImpl = globalThis.fetch, id }) {
  const json = await requestJson(fetchImpl, `${DATAFORSEO_EXPLORE_TASK_GET_URL}/${encodeURIComponent(id)}`, { authorization });
  const task = json?.tasks?.[0] || {};
  const result = task.result?.[0] || null;
  const items = Array.isArray(result?.items) ? result.items : [];
  const short = (value) => String(value ?? "").slice(0, 120);
  return { statusCode: task.status_code ?? null, statusMessage: short(task.status_message),
    data: { time_range: task.data?.time_range ?? null, category_code: task.data?.category_code ?? null, item_types: task.data?.item_types ?? null },
    resultKeys: result ? Object.keys(result).slice(0, 20) : [], itemsCount: result?.items_count ?? null,
    items: items.slice(0, 5).map((item) => ({ type: short(item?.type), dataType: Array.isArray(item?.data) ? "array" : typeof item?.data,
      dataKeys: item?.data && typeof item.data === "object" ? Object.keys(item.data).slice(0, 10) : [],
      top: Array.isArray(item?.data?.top) ? item.data.top.length : null, rising: Array.isArray(item?.data?.rising) ? item.data.rising.length : null,
      sample: (item?.data?.top || item?.data?.rising || []).slice(0, 2).map((row) => ({ query: short(row?.query), value: short(row?.value) })) })) };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Live mode: one immediate request per task (operator script only; the
// website collects through the cheaper Standard queue).
export async function collectSearchDemand({ login, password, fetch: fetchImpl = globalThis.fetch, concurrency = 4,
  retryDelayMs = 3000, timeoutMs = 90_000, now = () => new Date(), onProgress } = {}) {
  const authorization = dataForSeoAuthorization(login, password);
  const tasks = searchDemandTasks();
  const results = new Map();
  const errors = [];
  let costUsd = 0;
  let retried = 0;
  let done = 0;
  const began = Date.now();

  async function request(task) {
    const value = parseExploreResponse(await requestJson(fetchImpl, DATAFORSEO_EXPLORE_LIVE_URL,
      { authorization, method: "POST", body: task.body, timeoutMs }));
    if (value.pending) throw new TaskError("task still queued", true);
    return value;
  }

  async function run(task) {
    try {
      return await request(task);
    } catch (error) {
      if (!error.retriable) throw error;
      retried++;
      await sleep(retryDelayMs);
      return request(task);
    }
  }

  let next = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(8, concurrency)) }, async () => {
    while (next < tasks.length) {
      const task = tasks[next++];
      try {
        const value = await run(task);
        costUsd += value.cost;
        results.set(task.tag, { ok: true, ...value });
      } catch (error) {
        results.set(task.tag, { ok: false });
        errors.push(`${task.tag}: ${error.message}`);
      }
      onProgress?.({ done: ++done, total: tasks.length, failed: errors.length });
    }
  }));

  const snapshot = buildSearchDemandSnapshot(results, { now: now() });
  const failed = [...results.values()].filter(({ ok }) => !ok).length;
  return { snapshot, stats: { requests: tasks.length, succeeded: tasks.length - failed, failed, retried,
    costUsd: Math.round(costUsd * 10000) / 10000, durationMs: Date.now() - began, errors: errors.slice(0, 20) } };
}
