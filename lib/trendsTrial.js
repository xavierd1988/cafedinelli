import { rethrowStorageUnavailable } from "./storagePolicy.js";
import { randomUUID } from "node:crypto";
import { GOOGLE_TRENDS_AREAS, GOOGLE_TRENDS_CATEGORIES, normalizeTrendTitle } from "./googleTrends.js";
import { TRIAL_AREAS, TRIAL_DURATION_MS, TRIAL_INTERVAL_MS, CONTINUOUS_HISTORY_DAYS, CONTINUOUS_HISTORY_SLOTS, REPORT_MAX_HOURS, trendsTrialStore } from "./trendsTrialStore.js";

const RUN_BUDGET_MS = 50_000;
const EXPECTED_NEWS_FEEDS = TRIAL_AREAS.length * GOOGLE_TRENDS_CATEGORIES.filter(({ id }) => id !== "all").length;
const iso = (value) => new Date(value).toISOString();
const number = (value) => Number.isFinite(value) && value >= 0 ? value : 0;

function emptyMetrics() {
  return { fetchCount: 0, fetchSuccessCount: 0, fetchFailureCount: 0, responseBytes: 0,
    fetchDurationMs: 0, collectionDurationMs: 0, snapshotBytes: 0, unmeasuredCollections: 0, fetchStatusCounts: {} };
}

function addMetrics(left, right) {
  const result = emptyMetrics();
  for (const key of Object.keys(result).filter((key) => key !== "fetchStatusCounts")) {
    result[key] = number(left?.[key]) + number(right?.[key]);
  }
  for (const source of [left?.fetchStatusCounts, right?.fetchStatusCounts]) {
    for (const [status, count] of Object.entries(source || {})) {
      result.fetchStatusCounts[status] = number(result.fetchStatusCounts[status]) + number(count);
    }
  }
  return result;
}

function initialSummary() {
  return { collections: { attempted: 0, completed: 0, succeeded: 0, partial: 0, failed: 0 },
    metrics: emptyMetrics(), sources: { googleTrends: emptyMetrics(), googleNews: emptyMetrics() },
    lastAttemptedSlot: null, lastAttemptedAt: null, lastCollectedAt: null, lastErrors: [], newsSummary: null };
}

function trialView(trial, summary, at) {
  if (!trial) return { status: "not_started", startedAt: null, endsAt: null, intervalMinutes: 10,
    lastCollectedAt: null, nextCollectionAt: null };
  const continuous = trial.mode === "continuous";
  const active = continuous || at < trial.endsAt;
  const nextSlot = Math.max((summary?.lastAttemptedSlot ?? -1) + 1,
    Math.floor(at / TRIAL_INTERVAL_MS) - Math.floor(trial.startedAt / TRIAL_INTERVAL_MS));
  const next = Math.floor(trial.startedAt / TRIAL_INTERVAL_MS) * TRIAL_INTERVAL_MS + nextSlot * TRIAL_INTERVAL_MS;
  return { id: trial.id, mode: continuous ? "continuous" : "trial", status: active ? "active" : "completed", startedAt: iso(trial.startedAt),
    endsAt: continuous ? null : iso(trial.endsAt), intervalMinutes: 10, lastCollectedAt: summary?.lastCollectedAt || null,
    nextCollectionAt: continuous ? iso((Math.floor(at / TRIAL_INTERVAL_MS) + 1) * TRIAL_INTERVAL_MS)
      : active && nextSlot < 144 && next < trial.endsAt ? iso(Math.max(at, next)) : null,
    maxCollections: continuous ? null : TRIAL_DURATION_MS / TRIAL_INTERVAL_MS };
}

// Ranks describe this site's displayed top 50, within the same geography and
// category. Google's rolling approximate search buckets are a separate metric.
function comparison(current, previous) {
  if (!previous || previous.area !== current?.area) return { comparable: false, reason: "baseline" };
  if (current.area === "international") {
    const countries = (result) => Array.isArray(result?.coverage?.included)
      ? [...new Set(result.coverage.included.map((country) => country.geo))].sort().join(",") : null;
    const before = countries(previous);
    const after = countries(current);
    if (!before || !after || before !== after) return { comparable: false, reason: "coverage_changed" };
  }
  return { comparable: true, reason: null };
}

export function compareTrendsSnapshots(current, previous) {
  const comparisonState = comparison(current, previous);
  const comparable = comparisonState.comparable ? previous : null;
  return (current?.categories || []).map((category) => {
    const previousCategory = comparable?.categories?.find((entry) => entry.id === category.id);
    const before = new Map((previousCategory?.trends || []).map((trend, index) =>
      [normalizeTrendTitle(trend.title), { ...trend, rank: index + 1 }]));
    const seen = new Set();
    const rankings = (category.trends || []).map((trend, index) => {
      const titleKey = normalizeTrendTitle(trend.title);
      seen.add(titleKey);
      const old = before.get(titleKey);
      const rank = index + 1;
      const delta = old ? old.rank - rank : 0;
      const volumeComparable = old && Number.isFinite(old.volume) && Number.isFinite(trend.volume);
      return { title: trend.title, rank, previousRank: old?.rank ?? null,
        change: comparisonState.reason === "coverage_changed" ? "not_comparable"
          : !previousCategory ? "baseline" : !old ? "new" : delta > 0 ? "up" : delta < 0 ? "down" : "stable",
        delta: comparisonState.reason === "coverage_changed" ? null : delta,
        ...(comparisonState.reason === "coverage_changed" ? { reason: "coverage_changed" } : {}),
        estimatedVolume: Number.isFinite(trend.volume) ? trend.volume : null,
        previousEstimatedVolume: Number.isFinite(old?.volume) ? old.volume : null,
        estimatedVolumeDelta: volumeComparable ? trend.volume - old.volume : null,
        estimatedVolumeChangePercent: volumeComparable && old.volume > 0
          ? ((trend.volume - old.volume) / old.volume) * 100 : null };
    });
    const out = [...before.entries()].filter(([key]) => !seen.has(key))
      .map(([, trend]) => ({ title: trend.title, previousRank: trend.rank, change: "out" }));
    return { id: category.id, label: category.label, rankings, out };
  });
}

export async function startNewsTrial({ idempotencyKey, store = trendsTrialStore, now = Date.now } = {}) {
  const at = now();
  const trial = { id: randomUUID(), startedAt: at, endsAt: at + TRIAL_DURATION_MS, version: 1,
    activationId: typeof idempotencyKey === "string" ? idempotencyKey.slice(0, 100) : null };
  const created = await store.start(trial, initialSummary());
  const state = await store.read("us");
  return { created, trial: trialView(state.trial, state.summary, now()) };
}

// Activation is authenticated by the routes; readers never create or restart it.
export async function startContinuousNews({ idempotencyKey, store = trendsTrialStore, now = Date.now } = {}) {
  const token = await store.acquireLock();
  if (!token) return { created: false, migrated: false, reason: "locked" };
  try {
    const state = await store.read();
    const at = now();
    const trial = { ...(state.trial || { id: randomUUID(), startedAt: at, version: 1,
      activationId: typeof idempotencyKey === "string" ? idempotencyKey.slice(0, 100) : null }),
      mode: "continuous", endsAt: null, historyRetentionDays: CONTINUOUS_HISTORY_DAYS,
      ...(state.trial?.endsAt != null ? { originalEndsAt: state.trial.endsAt } : {}) };
    if (!await store.activateContinuous(trial, state.summary || initialSummary(), token)) throw new Error("Continuous activation lock lost");
    return { created: !state.trial, migrated: !!state.trial && state.trial.mode !== "continuous",
      trial: trialView(trial, state.summary, now()) };
  } finally { await store.releaseLock(token); }
}

export async function getNewsTrialStatus({ area = "us", store = trendsTrialStore, now = Date.now, getNewsFeeds } = {}) {
  const location = GOOGLE_TRENDS_AREAS.find(({ id }) => id === area);
  if (!location) throw new RangeError("Invalid trial area");
  const unsupported = location.trendingSupported === false;
  const { trial, summary, latest } = await store.read(unsupported ? "us" : area);
  const snapshot = unsupported ? null : latest[area];
  const collections = summary?.collections || initialSummary().collections;
  const response = {
    trial: trialView(trial, summary, now()), area,
    categories: snapshot?.categories || [], collectedAt: snapshot?.collectedAt || null,
    comparedCollectedAt: snapshot?.comparedCollectedAt || null,
    comparisonComparable: snapshot?.comparisonComparable ?? false,
    comparisonReason: unsupported ? "unsupported_area" : snapshot ? snapshot.comparisonReason : "baseline",
    result: snapshot?.result || null,
    collections: { ...collections, unfinished: Math.max(0, collections.attempted - collections.completed) },
    metrics: summary?.metrics || emptyMetrics(), sources: summary?.sources || initialSummary().sources,
    lastErrors: summary?.lastErrors || [], newsSummary: summary?.newsSummary || null,
    rules: {
      windowHours: trial?.mode === "continuous" ? null : 24, intervalMinutes: 10,
      historyRetentionDays: trial?.mode === "continuous" ? CONTINUOUS_HISTORY_DAYS : null,
      historyRetentionDaysAfterEnd: trial?.mode === "continuous" ? null : 3,
      rankComparison: "Previous successful snapshot in the same geography and category; out means outside the displayed top 50.",
      volumeComparison: "Change in Google's approximate rolling 24-hour search buckets; not exact searches during the ten-minute interval.",
      sources: "Google Trends search interest and Google News article feeds are measured separately.",
      costs: "Recorded requests, response bytes and collection time; interrupted collections are flagged as unmeasured. Provider billing is not inferred."
    }
  };
  if (unsupported) Object.assign(response, { unsupported: true, unsupportedReason: "trending_now_unavailable",
    label: location.label, geo: location.geo, sourceUrl: location.sourceUrl || null,
    message: location.unavailableMessage || "Google Trending Now is unavailable for this area.", newsFeeds: {} });
  if (getNewsFeeds && trial && !unsupported) {
    try {
      const feeds = await getNewsFeeds({ area });
      const feed = feeds?.[area];
      const validDate = (value) => Number.isFinite(Date.parse(value))
        && Date.parse(value) >= trial.startedAt && Date.parse(value) <= now();
      response.newsFeeds = feed ? { [area]: { ...feed,
        categories: (feed.categories || []).map((category) => validDate(category.collectedAt) ? category
          : { ...category, items: [], collectedAt: null, unavailable: true }),
        collectedAt: validDate(feed.collectedAt) ? feed.collectedAt : null } } : {};
    } catch (error) { rethrowStorageUnavailable(error); response.newsFeeds = {}; }
  }
  return response;
}

export async function getTrialAreaSnapshot(area, options = {}) {
  const status = await getNewsTrialStatus({ ...options, area });
  return status.result ? { result: status.result, collectedAt: status.collectedAt,
    comparedCollectedAt: status.comparedCollectedAt, trial: status.trial } : null;
}

// `hours` narrows the per-collection records to the most recent window; the
// cumulative counters always cover the whole collection.
export async function getNewsTrialReport({ store = trendsTrialStore, now = Date.now, hours } = {}) {
  const window = Number.isInteger(hours) && hours > 0 ? Math.min(hours, REPORT_MAX_HOURS) : null;
  const { trial, summary } = await store.read("us");
  const continuous = trial?.mode === "continuous";
  const report = trial ? (await store.readReport(trial, window ? { hours: window } : {})).slice(continuous ? -CONTINUOUS_HISTORY_SLOTS : 0, continuous ? undefined : 144) : [];
  const collections = summary?.collections || initialSummary().collections;
  return { trial: trialView(trial, summary, now()),
    collections: { ...collections, unfinished: Math.max(0, collections.attempted - collections.completed) },
    metrics: summary?.metrics || emptyMetrics(), sources: summary?.sources || initialSummary().sources,
    expectedSlots: continuous ? null : 144, historyRetentionDays: continuous ? CONTINUOUS_HISTORY_DAYS : null,
    windowHours: window, recordedSlots: report.length, report };
}

function finishSummary(summary, record) {
  const next = structuredClone(summary);
  next.collections.completed++;
  next.collections[record.outcome === "success" ? "succeeded" : record.outcome === "partial" ? "partial" : "failed"]++;
  next.metrics = addMetrics(next.metrics, record.metrics);
  for (const source of ["googleTrends", "googleNews"]) next.sources[source] = addMetrics(next.sources[source], record.sources[source]);
  next.lastErrors = record.errors;
  if (Object.keys(record.snapshots || {}).length) next.lastCollectedAt = record.finishedAt;
  if (record.newsSummary) next.newsSummary = record.newsSummary;
  return next;
}

// Collectors are injected so the scheduler and offline tests use identical
// orchestration. They must honor signal/deadlineAt before every source request.
export async function runNewsTrial({ collectSnapshots, collectNews, store = trendsTrialStore, now = Date.now } = {}) {
  let state = await store.read();
  if (!state.trial) return { collected: false, reason: "not_started", trial: trialView(null, null, now()) };
  if (state.trial.mode !== "continuous" && now() >= state.trial.endsAt && state.summary.collections.attempted === state.summary.collections.completed) {
    return { collected: false, reason: "completed", trial: trialView(state.trial, state.summary, now()) };
  }
  if (typeof collectSnapshots !== "function") throw new TypeError("A Google Trends collector is required");
  const token = await store.acquireLock();
  if (!token) return { collected: false, reason: "locked" };
  try {
    state = await store.read();
    const { trial } = state;
    let { summary } = state;
    let at = now();
    if (!trial) return { collected: false, reason: "completed", trial: trialView(trial, summary, at) };
    // A terminated serverless invocation leaves a durable attempted slot. It is
    // reported as interrupted, never silently retried or counted as a success.
    if (summary.lastAttemptedSlot !== null && summary.collections.attempted > summary.collections.completed) {
      const previous = await store.getSlot(trial, summary.lastAttemptedSlot);
      if (previous?.status === "running") {
        const interrupted = { ...previous, status: "finished", outcome: "failed", finishedAt: iso(at),
          metrics: { ...emptyMetrics(), unmeasuredCollections: 1 }, sources: { googleTrends: emptyMetrics(), googleNews: emptyMetrics() },
          snapshots: {}, errors: [{ source: "collection", code: "interrupted" }] };
        summary = finishSummary(summary, interrupted);
        if (!await store.finishSlot(trial, previous.slot, interrupted, summary, {}, token)) throw new Error("Trial lock lost");
      } else if (!previous && trial.mode === "continuous") {
        // An outage longer than history retention can expire a running slot.
        // The next atomic claim persists this one interrupted attempt as failed.
        summary = finishSummary(summary, { outcome: "failed", finishedAt: iso(at),
          metrics: { ...emptyMetrics(), unmeasuredCollections: 1 },
          sources: { googleTrends: emptyMetrics(), googleNews: emptyMetrics() }, snapshots: {},
          errors: [{ source: "collection", code: "interrupted_history_expired" }] });
      }
    }
    at = now();
    if (trial.mode !== "continuous" && at >= trial.endsAt) return { collected: false, reason: "completed", trial: trialView(trial, summary, at) };
    const firstBucket = Math.floor(trial.startedAt / TRIAL_INTERVAL_MS);
    const slot = Math.floor(at / TRIAL_INTERVAL_MS) - firstBucket;
    if (slot < 0 || trial.mode !== "continuous" && slot >= 144) return { collected: false, reason: "outside_window" };
    const record = { slot, status: "running", startedAt: iso(at),
      scheduledAt: iso(Math.max(trial.startedAt, (firstBucket + slot) * TRIAL_INTERVAL_MS)) };
    const attempted = { ...summary, collections: { ...summary.collections, attempted: summary.collections.attempted + 1 },
      lastAttemptedSlot: slot, lastAttemptedAt: iso(at) };
    if (!await store.claimSlot(trial, slot, record, attempted, token)) return { collected: false, reason: "already_collected" };
    summary = attempted;

    const sources = { googleTrends: emptyMetrics(), googleNews: emptyMetrics() };
    const errors = [];
    const snapshots = {};
    const controller = new AbortController();
    const deadlineAt = trial.mode === "continuous" ? at + RUN_BUDGET_MS : Math.min(trial.endsAt, at + RUN_BUDGET_MS);
    const timer = setTimeout(() => controller.abort(), Math.max(0, deadlineAt - now()));
    timer.unref?.();
    const onFetch = (source) => (event = {}) => {
      const metrics = sources[source];
      metrics.fetchCount++;
      metrics[event.ok === true ? "fetchSuccessCount" : "fetchFailureCount"]++;
      metrics.responseBytes += number(event.responseBytes);
      metrics.fetchDurationMs += number(event.durationMs);
      const status = Number.isInteger(event.status) && event.status >= 100 && event.status <= 599 ? String(event.status) : "network_error";
      metrics.fetchStatusCounts[status] = (metrics.fetchStatusCounts[status] || 0) + 1;
    };
    let newsSummary = null;
    try {
      const jobs = [
        (async () => {
          try {
            if (now() >= deadlineAt) throw new Error("deadline");
            const collected = await collectSnapshots({ onFetch: onFetch("googleTrends"), deadlineAt, signal: controller.signal });
            for (const area of TRIAL_AREAS) {
              const result = collected?.[area]?.result;
              if (!result || result.area !== area || !Array.isArray(result.categories) || !result.categories.length) {
                errors.push({ source: "googleTrends", area, code: "unavailable" });
                continue;
              }
              const collectedAt = Date.parse(result.collectedAt);
              if (!Number.isFinite(collectedAt) || collectedAt < trial.startedAt || collectedAt > now()) {
                errors.push({ source: "googleTrends", area, code: "invalid_timestamp" });
                continue;
              }
              const previous = state.latest[area];
              const comparisonState = comparison(result, previous?.result);
              snapshots[area] = { result, collectedAt: result.collectedAt || iso(now()),
                comparedCollectedAt: previous?.collectedAt || null,
                comparisonComparable: comparisonState.comparable, comparisonReason: comparisonState.reason,
                categories: compareTrendsSnapshots(result, previous?.result) };
            }
          } catch (error) {
            rethrowStorageUnavailable(error);
            errors.push({ source: "googleTrends", code: controller.signal.aborted || now() >= deadlineAt ? "deadline" : "unavailable" });
          }
        })()
      ];
      if (collectNews) jobs.push((async () => {
        try {
          if (now() >= deadlineAt) throw new Error("deadline");
          const news = await collectNews({ onFetch: onFetch("googleNews"), deadlineAt, signal: controller.signal });
          newsSummary = news?.summary ? { feeds: number(news.summary.feeds),
            attemptedFeeds: number(news.summary.attemptedFeeds), expectedFeeds: EXPECTED_NEWS_FEEDS,
            totalItems: number(news.summary.totalItems) } : null;
          if (!newsSummary || newsSummary.feeds < EXPECTED_NEWS_FEEDS) errors.push({ source: "googleNews", code: "partial_news_feeds" });
        } catch (error) {
          rethrowStorageUnavailable(error);
          errors.push({ source: "googleNews", code: controller.signal.aborted || now() >= deadlineAt ? "deadline" : "unavailable" });
        }
      })());
      await Promise.all(jobs);
    } finally {
      clearTimeout(timer);
    }
    if (sources.googleTrends.fetchFailureCount || sources.googleNews.fetchFailureCount) {
      errors.push({ source: "collection", code: "source_requests_failed" });
    }
    const successAreas = Object.keys(snapshots).length;
    const outcome = successAreas === TRIAL_AREAS.length && !errors.length ? "success" : successAreas || newsSummary?.feeds > 0 ? "partial" : "failed";
    const metrics = addMetrics(sources.googleTrends, sources.googleNews);
    metrics.collectionDurationMs = Math.max(0, now() - at);
    metrics.snapshotBytes = Buffer.byteLength(JSON.stringify(snapshots), "utf8");
    const finished = { ...record, status: "finished", finishedAt: iso(now()), outcome,
      metrics, sources, errors, snapshots, newsSummary };
    const finalSummary = finishSummary(summary, finished);
    if (!await store.finishSlot(trial, slot, finished, finalSummary, snapshots, token)) throw new Error("Trial persistence unavailable");
    return { collected: true, slot, outcome, trial: trialView(trial, finalSummary, now()),
      collections: finalSummary.collections, metrics: finalSummary.metrics, lastErrors: errors };
  } finally {
    await store.releaseLock(token);
  }
}
