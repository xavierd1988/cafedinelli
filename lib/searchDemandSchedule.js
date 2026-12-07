// Scheduled DataForSEO collection for the "Demand" column of the Trends desk.
// /api/cron/search-demand calls runSearchDemand every ten minutes; most calls
// do nothing. A collection is one batch of 308 Standard-queue tasks (22 zones
// × 14 topics, past 7 days): posted once, then collected over the next
// calls as DataForSEO finishes them, then saved as the snapshot the website
// reads (/api/search-demand). See docs/search-demand.md.
import { getRedis } from "./redis.js";
import { validateSearchDemandSnapshot, markNewSearchDemandPhrases } from "./searchDemand.js";
import {
  searchDemandTasks, postSearchDemandTasks, readySearchDemandTaskIds, getSearchDemandTask,
  buildSearchDemandSnapshot, dataForSeoAuthorization, describeSearchDemandTask, DATAFORSEO_EXPLORE_STANDARD_PRICE_USD
} from "./searchDemandCollector.js";

// "test": exactly one collection, then nothing until the owner has reviewed
// it and this is switched to "scheduled". "scheduled": one collection at 7 AM
// and one at 7 PM, New York time all year (summer time included): before the
// stock market opens, and after the day's news and the market close. Ready
// about 45 minutes later. "off": no new collection.
export const SEARCH_DEMAND_MODE = "scheduled"; // owner approved 2026-12-07
// Test mode makes one paid collection per test id. A new id (after a change
// that needs checking) allows exactly one more.
export const SEARCH_DEMAND_TEST_ID = "7d";
export const SEARCH_DEMAND_MAX_PER_DAY = 2;
export const SEARCH_DEMAND_TIME_ZONE = "America/New_York";
export const SEARCH_DEMAND_SLOT_HOURS = [7, 19];
// A slot missed by more than this (site down, keys missing) is skipped: a
// 7 AM briefing posted in the afternoon is not worth paying for.
export const SEARCH_DEMAND_SLOT_GRACE_MS = 3 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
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

const clockFormat = new Intl.DateTimeFormat("en-CA", { timeZone: SEARCH_DEMAND_TIME_ZONE,
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function newYorkClock(at) {
  const parts = Object.fromEntries(clockFormat.formatToParts(new Date(at)).map(({ type, value }) => [type, value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) % 24, minute: Number(parts.minute) };
}

// The New York slot a time belongs to and how long ago it started:
// "2026-12-07T07" from 7:00 to 18:59, "2026-12-07T19" from 7 PM to 6:59 the
// next morning.
export function searchDemandSlotInfo(at) {
  const { date, hour, minute } = newYorkClock(at);
  const [morning, evening] = SEARCH_DEMAND_SLOT_HOURS;
  const slotHour = hour >= evening ? evening : hour >= morning ? morning : evening;
  // Before 7 AM the slot is the previous evening's; going back hour + 2
  // hours always lands on the previous New York day, summer time included.
  const day = hour >= morning ? date : newYorkClock(at - (hour + 2) * HOUR_MS).date;
  const elapsedMs = (((hour - slotHour + 24) % 24) * 60 + minute) * 60 * 1000;
  return { slot: `${day}T${String(slotHour).padStart(2, "0")}`, elapsedMs };
}

export function searchDemandSlot(at) {
  return searchDemandSlotInfo(at).slot;
}

// A refused attempt (wrong keys, no funds) creates no task and costs nothing.
// It may be tried again once per deployment: fixing the keys on Vercel always
// needs a redeploy, so the fix is picked up without retrying every ten minutes.
const paid = (entry) => (entry?.posted ?? entry?.tasks?.length ?? 0) > 0;

function summary(batch) {
  const tasks = batch.tasks?.length || 0;
  const values = Object.values(batch.results || {});
  return { slot: batch.slot, mode: batch.mode, deploymentId: batch.deploymentId || null, status: batch.status, postedAt: batch.postedAt,
    completedAt: batch.completedAt || null, requested: batch.requested || 0, posted: tasks,
    succeeded: values.filter(({ ok }) => ok).length, failed: values.filter(({ ok }) => !ok).length + Math.max(0, (batch.requested || 0) - tasks),
    pending: Math.max(0, tasks - values.length), costUsd: batch.costUsd || 0, published: Boolean(batch.published),
    phrases: values.reduce((sum, value) => sum + (value.top?.length || 0) + (value.rising?.length || 0), 0),
    errors: (batch.errors || []).slice(0, 10), ...(batch.diagnostic ? { diagnostic: batch.diagnostic } : {}) };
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
  if (!snapshot || validateSearchDemandSnapshot(snapshot).length) return null;
  // New marks count only against a collection of the same period.
  if (snapshot.comparedWith && snapshot.comparedWithPeriod !== snapshot.period?.timeRange) {
    const { comparedWith, comparedWithPeriod, ...rest } = snapshot;
    return rest;
  }
  return snapshot;
}

async function postBatch({ redis, fetchImpl, authorization, slot, mode, at, deploymentId }) {
  const tasks = searchDemandTasks();
  const { posted, errors, costUsd } = await postSearchDemandTasks({ authorization, fetch: fetchImpl, tasks });
  const batch = { slot, mode, deploymentId, postedAt: new Date(at).toISOString(), requested: tasks.length, tasks: posted,
    results: {}, errors: errors.map((error) => /HTTP 401\b/.test(error) ? `${error} (DataForSEO refused the API login or password)` : error),
    costUsd, status: posted.length ? "pending" : "failed" };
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
    // Phrases absent from the previous collection are marked "new since".
    const previous = parse(await redis.get(SEARCH_DEMAND_KEYS.latest));
    if (previous && validateSearchDemandSnapshot(previous).length === 0) markNewSearchDemandPhrases(snapshot, previous);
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
  mode = SEARCH_DEMAND_MODE, now = Date.now, timeBudgetMs = 40_000, concurrency = 6,
  deploymentId = process.env.VERCEL_DEPLOYMENT_ID || process.env.VERCEL_GIT_COMMIT_SHA || "local" } = {}) {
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
    // A finished collection without a single phrase: reread three of its
    // tasks (free for 30 days) once, to see what DataForSEO really returned.
    if (batch && paid(batch) && batch.completedAt && !batch.diagnostic
      && Object.values(batch.results || {}).every((value) => !value.ok || (!value.top?.length && !value.rising?.length))) {
      const sample = ["US|news|16", "US|finance|7", "GB|news|16"].map((tag) => batch.tasks.find((task) => task.tag === tag)).filter(Boolean);
      batch.diagnostic = await Promise.all(sample.map(async ({ id, tag }) => {
        try { return { tag, ...(await describeSearchDemandTask({ authorization, fetch: fetchImpl, id })) }; }
        catch (error) { return { tag, error: error.message }; }
      }));
      await redis.set(SEARCH_DEMAND_KEYS.batch, batch);
      return { action: "diagnosed", diagnostic: batch.diagnostic };
    }
    if (mode === "off") return { action: "off" };
    const history = ((await redis.lrange(SEARCH_DEMAND_KEYS.history, 0, HISTORY_LENGTH - 1)) || []).map(parse).filter(Boolean);
    // The last attempt was refused (nothing created) in this same deployment:
    // wait for the fix and its redeploy instead of asking again every call.
    if (batch && !paid(batch) && batch.deploymentId === deploymentId) return { action: "waiting-fix", errors: (batch.errors || []).slice(0, 3) };
    let slot;
    if (mode === "test") {
      // One paid collection per test id until the owner reviews it.
      const prefix = `test:${SEARCH_DEMAND_TEST_ID}:`;
      const thisTest = (entry) => paid(entry) && String(entry.slot || "").startsWith(prefix);
      if (thisTest(batch) || history.some(thisTest)) return { action: "waiting-review" };
      slot = `${prefix}${deploymentId}`;
    } else if (mode === "scheduled") {
      const info = searchDemandSlotInfo(at);
      slot = info.slot;
      if (batch?.slot === slot && paid(batch)) return { action: "done-for-slot", slot };
      if (info.elapsedMs > SEARCH_DEMAND_SLOT_GRACE_MS) return { action: "missed-slot", slot };
      // Slots carry their New York date, so the cap counts New York days.
      const day = slot.slice(0, 10);
      if (history.filter((entry) => paid(entry) && String(entry.slot || "").startsWith(day)).length >= SEARCH_DEMAND_MAX_PER_DAY) return { action: "daily-limit", slot };
    } else return { action: "off" };
    // A claim per slot (and deployment, for a retry after a refusal)
    // guarantees at most one paid batch even if two calls overlap.
    const claim = mode === "test" ? slot : `${slot}:${deploymentId}`;
    if (await redis.set(SEARCH_DEMAND_KEYS.claim(claim), token, { nx: true, ex: 2 * 24 * 60 * 60 }) === null) return { action: "done-for-slot", slot };
    return await postBatch({ redis, fetchImpl, authorization, slot, mode, at, deploymentId });
  } finally {
    if (await redis.get(SEARCH_DEMAND_KEYS.lock) === token) await redis.del(SEARCH_DEMAND_KEYS.lock);
  }
}
