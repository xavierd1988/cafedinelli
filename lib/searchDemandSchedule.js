// Scheduled DataForSEO collection for the "Demand" column of the Trends desk.
// /api/cron/search-demand calls runSearchDemand every ten minutes; most calls
// do nothing. A collection is one batch of 308 Standard-queue tasks (22 zones
// × 14 topics, past 24 hours): posted once, then collected over the next
// calls as DataForSEO finishes them, then saved as the snapshot the website
// reads (/api/search-demand). See docs/search-demand.md.
import { getRedis } from "./redis.js";
import { validateSearchDemandSnapshot } from "./searchDemand.js";
import {
  searchDemandTasks, postSearchDemandTasks, readySearchDemandTaskIds, getSearchDemandTask,
  buildSearchDemandSnapshot, dataForSeoAuthorization, DATAFORSEO_EXPLORE_STANDARD_PRICE_USD
} from "./searchDemandCollector.js";

// "test": exactly one collection, then nothing until the owner has reviewed
// it and this is switched to "scheduled". "scheduled": one collection per
// 12-hour slot (00:00 and 12:00 UTC: 7 PM and 7 AM in New York in winter, 8 PM
// and 8 AM in summer). "off": no new collection.
export const SEARCH_DEMAND_MODE = "test";
export const SEARCH_DEMAND_MAX_PER_DAY = 2;
const SLOT_MS = 12 * 60 * 60 * 1000;
// Tasks not finished by then are recorded as failed and the collection is saved.
export const SEARCH_DEMAND_MAX_BATCH_AGE_MS = 3 * 60 * 60 * 1000;
// After this, unfinished tasks are also asked for directly, in case the free
// "ready" list missed some.
const DIRECT_POLL_AFTER_MS = 50 * 60 * 1000;
// Below this share of successful tasks the previous snapshot stays published.
const MIN_SUCCESS_SHARE = 0.5;
const PREFIX = "cafe:search-demand:v1";
export const SEARCH_DEMAND_KEYS = {
  batch: `${PREFIX}:batch`, latest: `${PREFIX}:latest`, history: `${PREFIX}:history`,
  lock: `${PREFIX}:lock`, claim: (slot) => `${PREFIX}:claim:${slot}`
};
const HISTORY_LENGTH = 60;
const LOCK_SECONDS = 55;

export function searchDemandSlot(at) {
  const start = Math.floor(at / SLOT_MS) * SLOT_MS;
  return new Date(start).toISOString().slice(0, 13); // "2026-12-07T12"
}

function summary(batch) {
  const tasks = batch.tasks?.length || 0;
  const values = Object.values(batch.results || {});
  return { slot: batch.slot, mode: batch.mode, status: batch.status, postedAt: batch.postedAt,
    completedAt: batch.completedAt || null, requested: batch.requested || 0, posted: tasks,
    succeeded: values.filter(({ ok }) => ok).length, failed: values.filter(({ ok }) => !ok).length + Math.max(0, (batch.requested || 0) - tasks),
    pending: Math.max(0, tasks - values.length), costUsd: batch.costUsd || 0, published: Boolean(batch.published),
    errors: (batch.errors || []).slice(0, 10) };
}

const parse = (value) => {
  if (value == null) return null;
  if (typeof value === "string") { try { return JSON.parse(value); } catch { return null; } }
  return value;
};

// Status for /api/search-demand?status=1: never includes the raw results.
export async function getSearchDemandStatus({ redis = getRedis() } = {}) {
  const [batch, history] = await Promise.all([redis.get(SEARCH_DEMAND_KEYS.batch), redis.lrange(SEARCH_DEMAND_KEYS.history, 0, HISTORY_LENGTH - 1)]);
  const current = parse(batch);
  return { mode: SEARCH_DEMAND_MODE, maxPerDay: SEARCH_DEMAND_MAX_PER_DAY,
    estimatedCostPerCollectionUsd: Math.round(searchDemandTasks().length * DATAFORSEO_EXPLORE_STANDARD_PRICE_USD * 100) / 100,
    current: current ? summary(current) : null, history: (history || []).map(parse).filter(Boolean) };
}

export async function getLatestSearchDemand({ redis = getRedis() } = {}) {
  const snapshot = parse(await redis.get(SEARCH_DEMAND_KEYS.latest));
  return snapshot && validateSearchDemandSnapshot(snapshot).length === 0 ? snapshot : null;
}

async function postBatch({ redis, fetchImpl, authorization, slot, mode, at }) {
  const tasks = searchDemandTasks();
  const { posted, errors, costUsd } = await postSearchDemandTasks({ authorization, fetch: fetchImpl, tasks });
  const batch = { slot, mode, postedAt: new Date(at).toISOString(), requested: tasks.length, tasks: posted,
    results: {}, errors, costUsd, status: posted.length ? "pending" : "failed" };
  if (!posted.length) batch.completedAt = batch.postedAt;
  await redis.set(SEARCH_DEMAND_KEYS.batch, batch);
  if (!posted.length) {
    await redis.lpush(SEARCH_DEMAND_KEYS.history, summary(batch));
    await redis.ltrim(SEARCH_DEMAND_KEYS.history, 0, HISTORY_LENGTH - 1);
  }
  return { action: "posted", ...summary(batch) };
}

async function collectBatch({ redis, fetchImpl, authorization, batch, at, deadline, concurrency }) {
  const byId = new Map(batch.tasks.map((task) => [task.id, task]));
  const missing = () => batch.tasks.filter(({ tag }) => !batch.results[tag]);
  let candidates = [];
  try {
    candidates = (await readySearchDemandTaskIds({ authorization, fetch: fetchImpl })).filter((id) => byId.has(id) && !batch.results[byId.get(id).tag]);
  } catch (error) {
    batch.errors = [...(batch.errors || []), `ready list: ${error.message}`].slice(-20);
  }
  if (at - Date.parse(batch.postedAt) >= DIRECT_POLL_AFTER_MS) {
    const seen = new Set(candidates);
    for (const { id } of missing()) if (!seen.has(id)) candidates.push(id);
  }
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, candidates.length) }, async () => {
    while (next < candidates.length && Date.now() < deadline) {
      const { id, tag } = byId.get(candidates[next++]);
      try {
        const value = await getSearchDemandTask({ authorization, fetch: fetchImpl, id });
        if (!value.pending) batch.results[tag] = { ok: true, top: value.top, rising: value.rising, collectedAt: value.collectedAt };
      } catch (error) {
        // Retriable errors are asked again on a later call; others are final.
        if (!error.retriable) batch.results[tag] = { ok: false, error: error.message };
      }
    }
  }));
  const remaining = missing().length;
  if (remaining && at - Date.parse(batch.postedAt) < SEARCH_DEMAND_MAX_BATCH_AGE_MS) {
    await redis.set(SEARCH_DEMAND_KEYS.batch, batch);
    return { action: "collecting", ...summary(batch) };
  }
  for (const { tag } of missing()) batch.results[tag] = { ok: false, error: "not finished in time" };
  const succeeded = Object.values(batch.results).filter(({ ok }) => ok).length;
  const snapshot = buildSearchDemandSnapshot(batch.results, { now: new Date(at) });
  const problems = validateSearchDemandSnapshot(snapshot);
  batch.completedAt = new Date(at).toISOString();
  if (!problems.length && succeeded >= batch.requested * MIN_SUCCESS_SHARE) {
    await redis.set(SEARCH_DEMAND_KEYS.latest, snapshot);
    batch.published = true;
    batch.status = succeeded === batch.requested ? "complete" : "partial";
  } else {
    batch.status = "failed";
    batch.errors = [...(batch.errors || []), problems.length ? `invalid snapshot: ${problems[0]}`
      : `only ${succeeded} of ${batch.requested} tasks succeeded; previous snapshot kept`].slice(-20);
  }
  await redis.set(SEARCH_DEMAND_KEYS.batch, batch);
  await redis.lpush(SEARCH_DEMAND_KEYS.history, summary(batch));
  await redis.ltrim(SEARCH_DEMAND_KEYS.history, 0, HISTORY_LENGTH - 1);
  return { action: "finished", ...summary(batch) };
}

export async function runSearchDemand({ redis: store, fetch: fetchImpl = globalThis.fetch,
  login = process.env.DATAFORSEO_LOGIN, password = process.env.DATAFORSEO_PASSWORD,
  mode = SEARCH_DEMAND_MODE, now = Date.now, timeBudgetMs = 40_000, concurrency = 6 } = {}) {
  // Nothing is read, written or sent until the DataForSEO keys are set on Vercel.
  if (!login || !password) return { action: "not-configured" };
  const redis = store || getRedis();
  const authorization = dataForSeoAuthorization(login, password);
  const token = `${now()}-${Math.random().toString(36).slice(2)}`;
  if (await redis.set(SEARCH_DEMAND_KEYS.lock, token, { nx: true, ex: LOCK_SECONDS }) === null) return { action: "busy" };
  try {
    const at = now();
    const batch = parse(await redis.get(SEARCH_DEMAND_KEYS.batch));
    if (batch?.status === "pending") {
      return await collectBatch({ redis, fetchImpl, authorization, batch, at, deadline: Date.now() + timeBudgetMs, concurrency });
    }
    if (mode === "off") return { action: "off" };
    let slot;
    if (mode === "test") {
      // One collection in total until the owner reviews it.
      if (batch || (await redis.lrange(SEARCH_DEMAND_KEYS.history, 0, 0))?.length) return { action: "waiting-review" };
      slot = `test-${searchDemandSlot(at)}`;
    } else if (mode === "scheduled") {
      slot = searchDemandSlot(at);
      if (batch?.slot === slot) return { action: "done-for-slot", slot };
      const day = slot.slice(0, 10);
      const history = ((await redis.lrange(SEARCH_DEMAND_KEYS.history, 0, HISTORY_LENGTH - 1)) || []).map(parse).filter(Boolean);
      if (history.filter((entry) => String(entry.postedAt || "").startsWith(day)).length >= SEARCH_DEMAND_MAX_PER_DAY) return { action: "daily-limit", slot };
    } else return { action: "off" };
    // A claim per slot guarantees at most one paid batch even if two calls overlap.
    if (await redis.set(SEARCH_DEMAND_KEYS.claim(slot), token, { nx: true, ex: 2 * 24 * 60 * 60 }) === null) return { action: "done-for-slot", slot };
    return await postBatch({ redis, fetchImpl, authorization, slot, mode, at });
  } finally {
    if (await redis.get(SEARCH_DEMAND_KEYS.lock) === token) await redis.del(SEARCH_DEMAND_KEYS.lock);
  }
}
