// DataForSEO client for the "Search demand" snapshot. Node-only (operator
// script and tests); never imported by the website. Credentials are passed in
// by the caller, sent only as the Basic authorization header, and never logged
// or written. See docs/search-demand.md.
import {
  SEARCH_DEMAND_SCHEMA_VERSION, SEARCH_DEMAND_SOURCE, SEARCH_DEMAND_PERIOD, SEARCH_DEMAND_MAX_PHRASES,
  SEARCH_DEMAND_SELECTION, SEARCH_DEMAND_RUBRICS, SEARCH_DEMAND_COUNTRIES, SEARCH_DEMAND_STATES,
  searchDemandZones, googleTrendsExploreUrl, normalizeQueriesList, selectSearchDemandPhrases,
  searchDemandDatasetStatus
} from "./searchDemand.js";

export const DATAFORSEO_EXPLORE_LIVE_URL = "https://api.dataforseo.com/v3/keywords_data/google_trends/explore/live";
// Published Live price per Google Trends Explore task (dataforseo.com/pricing,
// checked December 2026). Used only for the estimate printed before a run;
// the run summary reports the cost DataForSEO actually returns.
export const DATAFORSEO_EXPLORE_LIVE_PRICE_USD = 0.011;
export const SEARCH_DEMAND_SNAPSHOT_ID = "cafedinelli-explore-7d-4rubrics-22zones-10phrases-v2";
const OK = 20000;

// One Live task per zone and source topic: 22 zones x 12 topics = 264.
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

export function searchDemandPlan() {
  const tasks = searchDemandTasks();
  return { zones: searchDemandZones().length, rubrics: SEARCH_DEMAND_RUBRICS.length, requests: tasks.length,
    estimatedCostUsd: Math.round(tasks.length * DATAFORSEO_EXPLORE_LIVE_PRICE_USD * 100) / 100 };
}

class TaskError extends Error {
  constructor(message, retriable) { super(message); this.retriable = retriable; }
}

// Reads the "Related queries" item of one Live response. A category with no
// related queries is a valid, empty result.
export function parseExploreResponse(json) {
  if (json?.status_code !== OK) throw new TaskError(`DataForSEO ${json?.status_code ?? "?"}: ${String(json?.status_message || "error").slice(0, 120)}`, Number(json?.status_code) >= 50000);
  const task = json.tasks?.[0];
  if (task?.status_code !== OK) {
    const code = Number(task?.status_code);
    const message = String(task?.status_message || "task error").slice(0, 120);
    throw new TaskError(`DataForSEO task ${task?.status_code ?? "?"}: ${message}`, code >= 50000 || /rate.?limit|too many/i.test(message));
  }
  const result = task.result?.[0] || {};
  const item = (result.items || []).find((entry) => entry?.type === "google_trends_queries_list");
  return { top: normalizeQueriesList(item?.data?.top), rising: normalizeQueriesList(item?.data?.rising),
    collectedAt: typeof result.datetime === "string" ? result.datetime : null,
    cost: Number.isFinite(task.cost) ? task.cost : Number.isFinite(json.cost) ? json.cost : 0 };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function collectSearchDemand({ login, password, fetch: fetchImpl = globalThis.fetch, concurrency = 4,
  retryDelayMs = 3000, timeoutMs = 90_000, now = () => new Date(), onProgress } = {}) {
  if (!login || !password) throw new Error("DataForSEO credentials are required");
  const authorization = `Basic ${Buffer.from(`${login}:${password}`).toString("base64")}`;
  const tasks = searchDemandTasks();
  const results = new Map();
  const errors = [];
  let costUsd = 0;
  let retried = 0;
  let done = 0;
  const began = Date.now();

  async function request(task) {
    let response;
    try {
      response = await fetchImpl(DATAFORSEO_EXPLORE_LIVE_URL, { method: "POST",
        headers: { Authorization: authorization, "Content-Type": "application/json" },
        body: JSON.stringify(task.body), signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      throw new TaskError(error?.name === "TimeoutError" ? "request timed out" : "network error", true);
    }
    if (!response.ok) throw new TaskError(`HTTP ${response.status}`, response.status === 429 || response.status >= 500);
    let json;
    try { json = await response.json(); } catch { throw new TaskError("invalid JSON response", true); }
    return parseExploreResponse(json);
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

  const datasets = searchDemandZones().flatMap((zone) => SEARCH_DEMAND_RUBRICS.map((rubric) => {
    const groups = selectSearchDemandPhrases(rubric.topics.map((topic) => {
      const value = results.get(`${zone.geo}|${rubric.id}|${topic.code}`);
      return { code: topic.code, name: topic.name, status: value?.ok ? "complete" : "failed",
        top: value?.ok ? value.top : [], rising: value?.ok ? value.rising : [],
        collectedAt: value?.ok ? value.collectedAt : null, googleTrendsUrl: googleTrendsExploreUrl(zone.geo, topic.code) };
    }), SEARCH_DEMAND_MAX_PHRASES);
    return { country: zone.country, area: zone.area, category: rubric.id, status: searchDemandDatasetStatus(groups), groups };
  }));

  const snapshot = {
    schemaVersion: SEARCH_DEMAND_SCHEMA_VERSION, id: SEARCH_DEMAND_SNAPSHOT_ID,
    collectedAt: now().toISOString(), source: SEARCH_DEMAND_SOURCE, period: { ...SEARCH_DEMAND_PERIOD },
    coverage: {
      countries: SEARCH_DEMAND_COUNTRIES.map((country) => ({ ...country })),
      categories: SEARCH_DEMAND_RUBRICS.map(({ id, name }) => ({ id, name })),
      states: SEARCH_DEMAND_STATES.map(({ area }) => area),
      maxExpressionsPerRubricZone: SEARCH_DEMAND_MAX_PHRASES, selection: SEARCH_DEMAND_SELECTION
    },
    datasets
  };
  const failed = [...results.values()].filter(({ ok }) => !ok).length;
  return { snapshot, stats: { requests: tasks.length, succeeded: tasks.length - failed, failed, retried,
    costUsd: Math.round(costUsd * 10000) / 10000, durationMs: Date.now() - began, errors: errors.slice(0, 20) } };
}
