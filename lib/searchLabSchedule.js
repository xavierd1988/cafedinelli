// Scheduled collection for the Search lab (docs/search-lab.md).
// /api/cron/search-lab calls runSearchLab every ten minutes; most calls do
// nothing. One collection:
//   1. posts 486 Google Autocomplete tasks (18 starts × 27) to the DataForSEO
//      Standard queue (the paid step, about $0.29);
//   2. collects them over the next calls (free task GETs);
//   3. publishes "Questions people type" and "Emerging searches", and updates
//      the index of words and phrases seen before;
//   4. posts up to 15 Google Trends 7-day curves for the best candidates
//      (paid, about $0.04), collects them, and adds them to Emerging.
import { getRedis } from "./redis.js";
import {
  searchLabAutocompleteTasks, analyseSearchLabSweep, emptySearchLabIndex, searchLabConfirmCandidates,
  summarizeTrendsCurve, normalizeSuggestions, validateSearchLabSnapshot, SEARCH_LAB_LOCATION, SEARCH_LAB_LANGUAGE,
  SEARCH_LAB_SCHEMA_VERSION
} from "./searchLab.js";
import {
  requestJson, dataForSeoAuthorization, TaskError, DATAFORSEO_EXPLORE_TASK_POST_URL,
  DATAFORSEO_EXPLORE_TASK_GET_URL, DATAFORSEO_EXPLORE_STANDARD_PRICE_USD, DATAFORSEO_TASKS_PER_POST
} from "./searchDemandCollector.js";

const AUTOCOMPLETE = "https://api.dataforseo.com/v3/serp/google/autocomplete";
export const DATAFORSEO_AUTOCOMPLETE_TASK_POST_URL = `${AUTOCOMPLETE}/task_post`;
export const DATAFORSEO_AUTOCOMPLETE_TASKS_READY_URL = `${AUTOCOMPLETE}/tasks_ready`;
export const DATAFORSEO_AUTOCOMPLETE_TASK_GET_URL = `${AUTOCOMPLETE}/task_get/advanced`;
// Published Standard-queue price per autocomplete request (December 2026).
// Estimates only: runs record the cost DataForSEO reports.
export const DATAFORSEO_AUTOCOMPLETE_STANDARD_PRICE_USD = 0.0006;

// "test": collections at the slot hours until SEARCH_LAB_TEST_ENDS (New York
// date, first day without collection), then none until the owner decides.
// "scheduled": no end date. "off": nothing new.
export const SEARCH_LAB_MODE = "scheduled"; // owner 2026-12-23: restarted, about $1 a day (stopped since 2026-12-09)
export const SEARCH_LAB_TEST_ENDS = "2026-12-10"; // owner: 1-day test, the 4 collections of 2026-12-09
export const SEARCH_LAB_TIME_ZONE = "America/New_York";
// New York time: 7 AM, 4 PM, 7 PM.
export const SEARCH_LAB_SLOT_HOURS = [7, 16, 19]; // owner 2026-12-09 1:03 AM: no 1 AM, 4 PM instead of 1 PM
// One extra collection, outside the slots, as soon as a deployment carrying
// this id runs (owner asked for one immediately on 2026-12-09 at 00:15).
// Exactly one per id; set to null for none. Not counted in the daily cap.
export const SEARCH_LAB_EXTRA_RUN = null;
export const SEARCH_LAB_MAX_PER_DAY = 3;
const SLOT_GRACE_MS = 2 * 60 * 60 * 1000;
// Safety: a collection reported above this stops everything until a redeploy
// with a reviewed setting. Above SEARCH_LAB_MAX_30_DAYS_USD over the past 30
// days, collections pause until older ones leave that window.
export const SEARCH_LAB_MAX_COLLECTION_USD = 1;
export const SEARCH_LAB_MAX_30_DAYS_USD = 32;
const SPEND_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const SWEEP_MAX_AGE_MS = 3 * 60 * 60 * 1000;
const DIRECT_POLL_AFTER_MS = 50 * 60 * 1000;
const CONFIRM_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const MIN_SUCCESS_SHARE = 0.5;
const OK = 20000;
const CREATED = 20100;
const PENDING = new Set([40601, 40602]);
const PREFIX = "cafe:search-lab:v1";
export const SEARCH_LAB_KEYS = {
  batch: `${PREFIX}:batch`, history: `${PREFIX}:history`, lock: `${PREFIX}:lock`,
  questions: `${PREFIX}:questions`, emerging: `${PREFIX}:emerging`,
  terms: `${PREFIX}:index:terms`, phrases: `${PREFIX}:index:phrases`, meta: `${PREFIX}:index:meta`,
  halted: `${PREFIX}:halted`, claim: (slot) => `${PREFIX}:claim:${slot}`
};
const HISTORY_LENGTH = 120;
const LOCK_SECONDS = 55;

const parse = (value) => {
  if (value == null) return null;
  if (typeof value === "string") { try { return JSON.parse(value); } catch { return null; } }
  return value;
};

const clockFormat = new Intl.DateTimeFormat("en-CA", { timeZone: SEARCH_LAB_TIME_ZONE,
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function newYorkClock(at) {
  const parts = Object.fromEntries(clockFormat.formatToParts(new Date(at)).map(({ type, value }) => [type, value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) % 24, minute: Number(parts.minute) };
}

// The slot a time belongs to ("2026-12-09T16") and how long ago it began.
export function searchLabSlotInfo(at) {
  const { date, hour, minute } = newYorkClock(at);
  const hours = SEARCH_LAB_SLOT_HOURS;
  const slotHour = [...hours].reverse().find((value) => hour >= value);
  if (slotHour === undefined) {
    // Before the first slot of the day: the previous day's last slot.
    const last = hours.at(-1);
    const day = newYorkClock(at - (hour + 2) * 3600e3).date;
    return { slot: `${day}T${String(last).padStart(2, "0")}`, day: date, elapsedMs: (((hour - last + 24) % 24) * 60 + minute) * 60e3 };
  }
  return { slot: `${date}T${String(slotHour).padStart(2, "0")}`, day: date, elapsedMs: ((hour - slotHour) * 60 + minute) * 60e3 };
}

const round = (value) => Math.round(value * 10000) / 10000;
const paid = (entry) => (entry?.posted ?? entry?.tasks?.length ?? 0) > 0;

function summary(batch) {
  const results = Object.values(batch.results || {});
  const confirm = batch.confirm;
  return { slot: batch.slot, mode: batch.mode, status: batch.status, phase: batch.phase, postedAt: batch.postedAt,
    completedAt: batch.completedAt || null, requested: batch.requested || 0, posted: batch.tasks?.length || 0,
    succeeded: results.filter(({ ok }) => ok).length, failed: results.filter(({ ok }) => !ok).length,
    pending: Math.max(0, (batch.tasks?.length || 0) - results.length),
    costUsd: round((batch.costUsd || 0) + (confirm?.costUsd || 0)), published: Boolean(batch.published),
    confirm: confirm ? { requested: confirm.requested || 0, posted: confirm.tasks?.length || 0,
      collected: Object.keys(confirm.results || {}).length, status: confirm.status } : null,
    errors: (batch.errors || []).slice(0, 10) };
}

async function pushHistory(redis, batch) {
  await redis.lpush(SEARCH_LAB_KEYS.history, summary(batch));
  await redis.ltrim(SEARCH_LAB_KEYS.history, 0, HISTORY_LENGTH - 1);
}

// Posts tasks in calls of at most 100. Never retried: a lost answer may
// already have created (and charged) tasks.
async function postTasks({ fetchImpl, authorization, url, tasks }) {
  const posted = [];
  const errors = [];
  let costUsd = 0;
  for (let index = 0; index < tasks.length; index += DATAFORSEO_TASKS_PER_POST) {
    const chunk = tasks.slice(index, index + DATAFORSEO_TASKS_PER_POST);
    try {
      const json = await requestJson(fetchImpl, url, { authorization, method: "POST", body: chunk.map(({ body }) => body) });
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
  return { posted, errors, costUsd: round(costUsd) };
}

function taskOf(json) {
  if (json?.status_code !== OK) throw new TaskError(`DataForSEO ${json?.status_code ?? "?"}: ${String(json?.status_message || "error").slice(0, 120)}`, Number(json?.status_code) >= 50000);
  const task = json.tasks?.[0];
  if (PENDING.has(Number(task?.status_code))) return null;
  if (task?.status_code !== OK) {
    const message = String(task?.status_message || "task error").slice(0, 120);
    throw new TaskError(`DataForSEO task ${task?.status_code ?? "?"}: ${message}`, Number(task?.status_code) >= 50000 || /rate.?limit|too many/i.test(message));
  }
  return task;
}

export function parseAutocompleteResponse(json) {
  const task = taskOf(json);
  if (!task) return { pending: true };
  return { suggestions: normalizeSuggestions(task.result?.[0]?.items) };
}

export function parseTrendsGraphResponse(json) {
  const task = taskOf(json);
  if (!task) return { pending: true };
  const item = (task.result?.[0]?.items || []).find((entry) => entry?.type === "google_trends_graph");
  return summarizeTrendsCurve(item);
}

async function readyAutocompleteIds({ fetchImpl, authorization }) {
  const json = await requestJson(fetchImpl, DATAFORSEO_AUTOCOMPLETE_TASKS_READY_URL, { authorization });
  if (json?.status_code !== OK) throw new TaskError(`DataForSEO ${json?.status_code ?? "?"}`, true);
  return (json.tasks || []).flatMap((task) => task?.status_code === OK ? task.result || [] : [])
    .map((item) => item?.id).filter((id) => typeof id === "string");
}

async function postSweep({ redis, fetchImpl, authorization, slot, mode, at, deploymentId }) {
  const tasks = searchLabAutocompleteTasks();
  const { posted, errors, costUsd } = await postTasks({ fetchImpl, authorization, url: DATAFORSEO_AUTOCOMPLETE_TASK_POST_URL, tasks });
  const batch = { slot, mode, deploymentId, phase: "sweep", postedAt: new Date(at).toISOString(), requested: tasks.length,
    tasks: posted, results: {}, errors: errors.map((error) => /HTTP 401\b/.test(error) ? `${error} (DataForSEO refused the API login or password)` : error),
    costUsd, status: posted.length ? "pending" : "failed" };
  if (!posted.length) { batch.completedAt = batch.postedAt; batch.phase = "done"; }
  await redis.set(SEARCH_LAB_KEYS.batch, batch);
  if (!posted.length) await pushHistory(redis, batch);
  if (costUsd > SEARCH_LAB_MAX_COLLECTION_USD) await redis.set(SEARCH_LAB_KEYS.halted, { at: batch.postedAt, reason: `collection cost $${costUsd}`, deploymentId });
  return { action: "posted", ...summary(batch) };
}

async function collectSweep({ redis, fetchImpl, authorization, batch, at, deadline, concurrency }) {
  const byId = new Map(batch.tasks.map((task) => [task.id, task]));
  const missing = () => batch.tasks.filter(({ tag }) => !batch.results[tag]);
  let candidates = [];
  try {
    candidates = (await readyAutocompleteIds({ fetchImpl, authorization })).filter((id) => byId.has(id) && !batch.results[byId.get(id).tag]);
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
        const value = parseAutocompleteResponse(await requestJson(fetchImpl, `${DATAFORSEO_AUTOCOMPLETE_TASK_GET_URL}/${encodeURIComponent(id)}`, { authorization }));
        if (!value.pending) batch.results[tag] = { ok: true, suggestions: value.suggestions };
      } catch (error) {
        if (!error.retriable) batch.results[tag] = { ok: false, error: error.message };
      }
    }
  }));
  if (missing().length && at - Date.parse(batch.postedAt) < SWEEP_MAX_AGE_MS) {
    await redis.set(SEARCH_LAB_KEYS.batch, batch);
    return { action: "collecting", ...summary(batch) };
  }
  for (const { tag } of missing()) batch.results[tag] = { ok: false, error: "not finished in time" };
  // Analysis and the Google Trends step run on the next call, with a full
  // time budget of their own.
  batch.status = "collected";
  await redis.set(SEARCH_LAB_KEYS.batch, batch);
  return { action: "collected", ...summary(batch) };
}

async function readIndex(redis) {
  const [meta, terms, phrases] = await Promise.all([SEARCH_LAB_KEYS.meta, SEARCH_LAB_KEYS.terms, SEARCH_LAB_KEYS.phrases].map((key) => redis.get(key)));
  const base = emptySearchLabIndex();
  const info = parse(meta);
  if (!info || info.schemaVersion !== SEARCH_LAB_SCHEMA_VERSION) return base;
  return { ...base, sweep: info.sweep || 0, sweeps: info.sweeps || [], terms: parse(terms) || {}, phrases: parse(phrases) || {} };
}

async function publishSweep({ redis, fetchImpl, authorization, batch, at }) {
  const entries = Object.entries(batch.results);
  const succeeded = entries.filter(([, value]) => value.ok);
  batch.completedAt = new Date(at).toISOString();
  if (succeeded.length < batch.requested * MIN_SUCCESS_SHARE) {
    batch.status = "failed"; batch.phase = "done";
    batch.errors = [...(batch.errors || []), `only ${succeeded.length} of ${batch.requested} requests succeeded; previous lab data kept`].slice(-20);
    await redis.set(SEARCH_LAB_KEYS.batch, batch);
    await pushHistory(redis, batch);
    return { action: "finished", ...summary(batch) };
  }
  const results = Object.fromEntries(succeeded.map(([tag, value]) => [tag, value.suggestions]));
  // Requested but not created, or created but failed.
  const failedTags = searchLabAutocompleteTasks().map(({ tag }) => tag).filter((tag) => !batch.results[tag]?.ok);
  // After a long stop the old words say nothing about what is new today: start
  // a new baseline instead of marking two weeks of searches as New.
  const stored = await readIndex(redis);
  const lastSweepAt = Date.parse(stored.sweeps?.at(-1)?.at);
  const index = at - lastSweepAt > SEARCH_LAB_MAX_AGE_MS ? emptySearchLabIndex() : stored;
  const { questions, emerging, index: next } = analyseSearchLabSweep(results, index, { now: new Date(at), slot: batch.slot, requested: batch.requested, failedTags });
  await Promise.all([
    redis.set(SEARCH_LAB_KEYS.terms, next.terms), redis.set(SEARCH_LAB_KEYS.phrases, next.phrases)
  ]);
  await redis.set(SEARCH_LAB_KEYS.meta, { schemaVersion: next.schemaVersion, sweep: next.sweep, sweeps: next.sweeps });
  await redis.set(SEARCH_LAB_KEYS.questions, questions);
  batch.published = true;
  batch.status = succeeded.length === batch.requested ? "complete" : "partial";
  batch.sweep = next.sweep;

  // Step 4: Google Trends curves for the best candidates.
  const terms = searchLabConfirmCandidates(emerging);
  const tasks = terms.map((term, position) => ({ tag: `c${position}`, term, body: {
    keywords: [term], location_code: SEARCH_LAB_LOCATION.code, language_code: SEARCH_LAB_LANGUAGE, type: "web",
    time_range: "past_7_days", item_types: ["google_trends_graph"], tag: `c${position}` } }));
  const { posted, errors, costUsd } = tasks.length
    ? await postTasks({ fetchImpl, authorization, url: DATAFORSEO_EXPLORE_TASK_POST_URL, tasks })
    : { posted: [], errors: [], costUsd: 0 };
  const tagTerms = Object.fromEntries(tasks.map(({ tag, term }) => [tag, term]));
  batch.confirm = { postedAt: new Date(at).toISOString(), requested: tasks.length,
    tasks: posted.map(({ id, tag }) => ({ id, tag, term: tagTerms[tag] })), results: {}, costUsd,
    status: posted.length ? "pending" : "none" };
  if (errors.length) batch.errors = [...(batch.errors || []), ...errors.map((error) => `trends: ${error}`)].slice(-20);
  emerging.confirmation = { status: posted.length ? "pending" : "none", requested: tasks.length, terms: [] };
  await redis.set(SEARCH_LAB_KEYS.emerging, emerging);
  batch.phase = posted.length ? "confirm" : "done";
  if (!posted.length) await pushHistory(redis, batch);
  await redis.set(SEARCH_LAB_KEYS.batch, batch);
  return { action: "published", ...summary(batch) };
}

async function collectConfirm({ redis, fetchImpl, authorization, batch, at, deadline }) {
  const confirm = batch.confirm;
  const pending = confirm.tasks.filter(({ tag }) => !confirm.results[tag]);
  await Promise.all(pending.map(async ({ id, tag }) => {
    if (Date.now() >= deadline) return;
    try {
      const value = parseTrendsGraphResponse(await requestJson(fetchImpl, `${DATAFORSEO_EXPLORE_TASK_GET_URL}/${encodeURIComponent(id)}`, { authorization }));
      if (!value.pending) confirm.results[tag] = value;
    } catch (error) {
      if (!error.retriable) confirm.results[tag] = { status: "unavailable", label: "Unavailable", curve: [] };
    }
  }));
  const remaining = confirm.tasks.filter(({ tag }) => !confirm.results[tag]);
  if (remaining.length && at - Date.parse(confirm.postedAt) < CONFIRM_MAX_AGE_MS) {
    await redis.set(SEARCH_LAB_KEYS.batch, batch);
    return { action: "confirming", ...summary(batch) };
  }
  for (const { tag } of remaining) confirm.results[tag] = { status: "unavailable", label: "Unavailable", curve: [] };
  const emerging = parse(await redis.get(SEARCH_LAB_KEYS.emerging));
  // Only the collection these curves were requested for gets them.
  if (emerging && emerging.slot === batch.slot) {
    const byTerm = new Map(confirm.tasks.map(({ tag, term }) => [term, confirm.results[tag]]));
    emerging.terms = emerging.terms.map((row) => byTerm.has(row.term) ? { ...row, trends: byTerm.get(row.term) } : row);
    emerging.confirmation = { status: "complete", requested: confirm.requested, terms: [...byTerm.keys()],
      collectedAt: new Date(at).toISOString() };
    await redis.set(SEARCH_LAB_KEYS.emerging, emerging);
  }
  confirm.status = "complete";
  batch.phase = "done";
  await redis.set(SEARCH_LAB_KEYS.batch, batch);
  await pushHistory(redis, batch);
  return { action: "confirmed", ...summary(batch) };
}

export async function getSearchLabStatus({ redis = getRedis() } = {}) {
  const [batch, history, halted, meta] = await Promise.all([redis.get(SEARCH_LAB_KEYS.batch),
    redis.lrange(SEARCH_LAB_KEYS.history, 0, HISTORY_LENGTH - 1), redis.get(SEARCH_LAB_KEYS.halted), redis.get(SEARCH_LAB_KEYS.meta)]);
  const entries = (history || []).map(parse).filter(Boolean);
  const current = parse(batch);
  const tasks = searchLabAutocompleteTasks().length;
  return { mode: SEARCH_LAB_MODE, testEnds: SEARCH_LAB_MODE === "test" ? SEARCH_LAB_TEST_ENDS : null,
    slotHoursNewYork: SEARCH_LAB_SLOT_HOURS, maxPerDay: SEARCH_LAB_MAX_PER_DAY,
    estimatedCostPerCollectionUsd: round(tasks * DATAFORSEO_AUTOCOMPLETE_STANDARD_PRICE_USD + 15 * DATAFORSEO_EXPLORE_STANDARD_PRICE_USD),
    halted: parse(halted), sweeps: parse(meta)?.sweep || 0,
    spentUsd: round(entries.reduce((sum, entry) => sum + (entry.costUsd || 0), 0)
      + (current && !entries.some((entry) => entry.slot === current.slot && entry.postedAt === current.postedAt) ? summary(current).costUsd : 0)),
    current: current ? summary(current) : null, history: entries };
}

// Readers see the Search lab only while its data is recent: when collections
// stop, the page leaves both boxes out instead of showing old searches.
export const SEARCH_LAB_MAX_AGE_MS = 48 * 60 * 60 * 1000;
export async function isSearchLabFresh({ redis = getRedis(), now = Date.now() } = {}) {
  const history = ((await redis.lrange(SEARCH_LAB_KEYS.history, 0, 9)) || []).map(parse).filter(Boolean);
  return history.some(({ published, completedAt }) => published && now - Date.parse(completedAt) <= SEARCH_LAB_MAX_AGE_MS);
}

export async function getSearchLabSnapshot(kind, { redis = getRedis() } = {}) {
  const key = kind === "questions" ? SEARCH_LAB_KEYS.questions : SEARCH_LAB_KEYS.emerging;
  const snapshot = parse(await redis.get(key));
  return snapshot && !validateSearchLabSnapshot(snapshot, kind).length ? snapshot : null;
}

export async function runSearchLab({ redis: store, fetch: fetchImpl = globalThis.fetch,
  login = process.env.DATAFORSEO_LOGIN, password = process.env.DATAFORSEO_PASSWORD,
  mode = SEARCH_LAB_MODE, testEnds = SEARCH_LAB_TEST_ENDS, extraRun = SEARCH_LAB_EXTRA_RUN, now = Date.now, timeBudgetMs = 40_000, concurrency = 8,
  deploymentId = process.env.VERCEL_DEPLOYMENT_ID || process.env.VERCEL_GIT_COMMIT_SHA || "local" } = {}) {
  if (!login || !password) return { action: "not-configured" };
  const redis = store || getRedis();
  const authorization = dataForSeoAuthorization(login, password);
  const token = `${now()}-${Math.random().toString(36).slice(2)}`;
  if (await redis.set(SEARCH_LAB_KEYS.lock, token, { nx: true, ex: LOCK_SECONDS }) === null) return { action: "busy" };
  try {
    const at = now();
    const deadline = Date.now() + timeBudgetMs;
    const batch = parse(await redis.get(SEARCH_LAB_KEYS.batch));
    if (batch?.phase === "sweep" && batch.status === "pending") return await collectSweep({ redis, fetchImpl, authorization, batch, at, deadline, concurrency });
    if (batch?.phase === "sweep" && batch.status === "collected") return await publishSweep({ redis, fetchImpl, authorization, batch, at });
    if (batch?.phase === "confirm") return await collectConfirm({ redis, fetchImpl, authorization, batch, at, deadline });
    if (mode === "off") return { action: "off" };
    const halted = parse(await redis.get(SEARCH_LAB_KEYS.halted));
    if (halted) return { action: "halted", halted };
    const history = ((await redis.lrange(SEARCH_LAB_KEYS.history, 0, HISTORY_LENGTH - 1)) || []).map(parse).filter(Boolean);
    const spent = history.filter((entry) => at - Date.parse(entry.postedAt) < SPEND_WINDOW_MS)
      .reduce((sum, entry) => sum + (entry.costUsd || 0), 0);
    if (spent >= SEARCH_LAB_MAX_30_DAYS_USD) return { action: "monthly-limit", spentUsd: round(spent) };
    // A refused attempt (wrong keys, no funds) created nothing: wait for the
    // next deployment instead of asking again every ten minutes.
    if (batch && !paid(batch) && batch.deploymentId === deploymentId) return { action: "waiting-fix", errors: (batch.errors || []).slice(0, 3) };
    const info = searchLabSlotInfo(at);
    if (mode === "test" && info.day >= testEnds) return { action: "test-ended", testEnds };
    if (mode !== "test" && mode !== "scheduled") return { action: "off" };
    if (extraRun) {
      const slot = `extra:${extraRun}`;
      const done = (entry) => entry?.slot === slot && paid(entry);
      if (!done(batch) && !history.some(done)
        && await redis.set(SEARCH_LAB_KEYS.claim(slot), token, { nx: true, ex: 7 * 24 * 60 * 60 }) !== null) {
        return await postSweep({ redis, fetchImpl, authorization, slot, mode, at, deploymentId });
      }
    }
    if (batch?.slot === info.slot && paid(batch)) return { action: "done-for-slot", slot: info.slot };
    if (info.elapsedMs > SLOT_GRACE_MS) return { action: "missed-slot", slot: info.slot };
    const day = info.slot.slice(0, 10);
    if (history.filter((entry) => paid(entry) && String(entry.slot || "").startsWith(day)).length >= SEARCH_LAB_MAX_PER_DAY) return { action: "daily-limit", slot: info.slot };
    if (await redis.set(SEARCH_LAB_KEYS.claim(`${info.slot}:${deploymentId}`), token, { nx: true, ex: 2 * 24 * 60 * 60 }) === null) return { action: "done-for-slot", slot: info.slot };
    return await postSweep({ redis, fetchImpl, authorization, slot: info.slot, mode, at, deploymentId });
  } finally {
    if (await redis.get(SEARCH_LAB_KEYS.lock) === token) await redis.del(SEARCH_LAB_KEYS.lock);
  }
}
