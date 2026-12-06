"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { startVisibleRefresh } from "../lib/visibleRefresh.js";
import { GOOGLE_TRENDS_AREAS, GOOGLE_TRENDS_CATEGORIES, googleTrendsSource } from "../lib/googleTrends.js";
import FullscreenPanel, { FullscreenButton } from "./FullscreenPanel.jsx";
import GoogleTrendsPopup from "./GoogleTrendsPopup.jsx";
import GoogleNewsLiveFeed from "./GoogleNewsLiveFeed.jsx";
import TrendsDemandPanel, { useSearchDemand } from "./TrendsDemandPanel.jsx";
import { SIGNALS, demandDatasets, zoneDemand, trendSignals, trendBadges, isQuestion, phraseMatchesTrend } from "../lib/trendSignals.js";
import styles from "./GoogleTrendsCategories.module.css";

const areas = GOOGLE_TRENDS_AREAS;
// Buttons: the United States first (where the news and the markets are),
// then its two big states, then the world as early signals.
const areaButtonOrder = ["us", "new-york", "california", "international"];
const areaButtons = [...areas].sort((a, b) => areaButtonOrder.indexOf(a.id) - areaButtonOrder.indexOf(b.id));
const areaButtonLabels = { "new-york": "New York", california: "California", us: "United States", international: "International" };
const preferenceKey = "cafe:google-trends:area";
const retiredAreas = new Map([["los-angeles", "california"], ["new-york-city", "new-york"]]);
const emptyEntry = {
  data: null, unavailable: false, loading: false, failedCoverage: null,
  trial: null, trialUnavailable: false
};
// One shared selection and refresh for desktop/mobile, with independent caches
// for each area. A failed regional request must never display another area.
const initialSnapshot = { area: "us", category: "all", entries: {}, urlTrend: null };
let snapshot = initialSnapshot;
const subscribers = new Set();
let stopRefresh = null;
let preferenceLoaded = false;
let trendIntentSequence = 0;
let lastTrendSignature = null;

function notifySubscribers() { subscribers.forEach((notify) => notify()); }

function updateEntry(area, next) {
  snapshot = { ...snapshot, entries: { ...snapshot.entries, [area]: next } };
  notifySubscribers();
}

function resolveAreaPreference(value) {
  const area = retiredAreas.get(value) || value;
  return areas.some(({ id }) => id === area) ? area : "us";
}

function saveAreaPreference(area) {
  try { localStorage.setItem(preferenceKey, area); } catch { /* Private browsing can disable storage. */ }
}

function urlSelection() {
  try {
    const url = new URL(window.location.href);
    const params = url.searchParams;
    const requestedArea = params.get("cafeArea") ?? params.get("area");
    const migratedArea = retiredAreas.get(requestedArea) || requestedArea;
    const requestedCategory = params.get("cafeCategory") ?? params.get("category");
    const area = areas.some(({ id }) => id === migratedArea) ? migratedArea : null;
    const category = GOOGLE_TRENDS_CATEGORIES.some(({ id }) => id === requestedCategory) ? requestedCategory : null;
    const value = params.get("cafeTrend");
    const trend = url.hash === "#google-trends" && area && requestedArea === area && (!requestedCategory || category)
      && params.getAll("cafeTrend").length === 1 && value?.trim() && value.length <= 200
      && !/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(value) ? value : null;
    return { area, category, trend };
  } catch { return { area: null, category: null, trend: null }; }
}

function applyUrlTrend(selection) {
  if (!selection.trend) {
    lastTrendSignature = null;
    if (snapshot.urlTrend) dismissUrlTrend();
    return;
  }
  const category = selection.category || "all";
  const signature = JSON.stringify([selection.area, category, selection.trend]);
  if (signature === lastTrendSignature) return;
  lastTrendSignature = signature;
  snapshot = { ...snapshot, urlTrend: { id: ++trendIntentSequence, area: selection.area,
    category, trend: selection.trend, owner: null } };
  notifySubscribers();
}

function claimUrlTrend(id, owner, node) {
  if (!snapshot.urlTrend || snapshot.urlTrend.id !== id || snapshot.urlTrend.owner
    || !node?.getClientRects?.().length || !(node.getBoundingClientRect?.().width > 0)) return false;
  snapshot = { ...snapshot, urlTrend: { ...snapshot.urlTrend, owner } };
  notifySubscribers();
  return true;
}

function dismissUrlTrend() {
  if (snapshot.urlTrend) { snapshot = { ...snapshot, urlTrend: null }; notifySubscribers(); }
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete("cafeTrend");
    window.history.replaceState(window.history.state, "", url);
    lastTrendSignature = null;
  } catch { /* Keep the consumed signature when URL updates are unavailable. */ }
}

function syncUrlSelection() {
  try {
    const url = new URL(window.location.href);
    url.searchParams.set("cafeArea", snapshot.area);
    if (snapshot.category && snapshot.category !== "all") url.searchParams.set("cafeCategory", snapshot.category);
    else url.searchParams.delete("cafeCategory");
    // The separate "Search demand preview" view was merged into the desk.
    url.searchParams.delete("cafeView");
    window.history.replaceState(window.history.state, "", url);
  } catch { /* The controls also work when history is unavailable. */ }
}

function selectCategory(value, syncUrl = true) {
  if (!GOOGLE_TRENDS_CATEGORIES.some(({ id }) => id === value)) return;
  const category = value;
  if (syncUrl) dismissUrlTrend();
  if (snapshot.category !== category) {
    snapshot = { ...snapshot, category };
    notifySubscribers();
  }
  if (syncUrl) syncUrlSelection();
}

function validTrendsSnapshot(data, area) {
  const location = areas.find(({ id }) => id === area);
  return location && data?.area === area &&
    Array.isArray(data.categories) && data.categories.length > 0 &&
    data.categories.every((category) => typeof category.id === "string" &&
      typeof category.label === "string" && Array.isArray(category.trends)) &&
    Number.isFinite(Date.parse(data.collectedAt));
}

function beginRefresh() {
  if (stopRefresh || !subscribers.size) return;
  stopRefresh = startVisibleRefresh(async (signal) => {
    const area = snapshot.area;
    updateEntry(area, { ...(snapshot.entries[area] || emptyEntry), loading: true });
    const results = await Promise.allSettled([(async () => {
      const response = await fetch(`/api/google-trends?area=${area}`, { cache: "no-store", signal });
      const data = await response.json();
      if (!response.ok) {
        const error = new Error("Google Trends source unavailable");
        error.coverage = data?.coverage;
        throw error;
      }
      if (!validTrendsSnapshot(data, area)) {
        throw new Error("Invalid Google Trends snapshot");
      }
      return data;
    })(), (async () => {
      const response = await fetch(`/api/news-trial?area=${area}`, { cache: "no-store", signal });
      const data = await response.json();
      if (!response.ok || data?.area !== area || !data?.trial ||
          typeof data.trial.status !== "string") throw new Error("Tracking unavailable");
      return data;
    })()]);
    if (signal.aborted) return;
    const [trends, trial] = results;
    // Tracking returns the saved snapshot used for its rank comparisons.
    // Prefer it over a live response collected concurrently at the boundary.
    const savedTrends = trial.status === "fulfilled" && validTrendsSnapshot(trial.value.result, area)
      ? trial.value.result : null;
    updateEntry(area, {
      ...(snapshot.entries[area] || emptyEntry), loading: false,
      ...(savedTrends || trends.status === "fulfilled"
        ? { data: savedTrends || trends.value, unavailable: false, failedCoverage: null }
        : { unavailable: true, failedCoverage: trends.reason?.coverage || null }),
      ...(trial.status === "fulfilled"
        ? { trial: trial.value, trialUnavailable: false }
        : { trialUnavailable: true })
    });
  }, { intervalMs: 10 * 60 * 1000 });
}

function restartRefresh() {
  stopRefresh?.();
  stopRefresh = null;
  beginRefresh();
}

function selectArea(value, persist = true) {
  if (persist) dismissUrlTrend();
  const area = resolveAreaPreference(value);
  if (snapshot.area === area) {
    if (persist) { saveAreaPreference(area); syncUrlSelection(); }
    return;
  }
  stopRefresh?.();
  stopRefresh = null;
  snapshot = { ...snapshot, area };
  if (persist) { saveAreaPreference(area); syncUrlSelection(); }
  notifySubscribers();
  beginRefresh();
}

function storageChanged(event) {
  if (event.key !== preferenceKey && event.key !== null) return;
  dismissUrlTrend();
  const area = resolveAreaPreference(event.newValue);
  if (event.newValue && event.newValue !== area) saveAreaPreference(area);
  selectArea(area, false);
  syncUrlSelection();
}

function urlChanged() {
  const selection = urlSelection();
  if (selection.category || selection.trend) selectCategory(selection.category || "all", false);
  if (selection.area) {
    saveAreaPreference(selection.area);
    selectArea(selection.area, false);
  }
  applyUrlTrend(selection);
}

function subscribe(listener) {
  subscribers.add(listener);
  if (!preferenceLoaded) {
    preferenceLoaded = true;
    const selection = urlSelection();
    let saved = null;
    try {
      saved = localStorage.getItem(preferenceKey);
    } catch { /* Keep the US default when storage is unavailable. */ }
    const area = selection.area || resolveAreaPreference(saved);
    const category = selection.category || "all";
    snapshot = { ...snapshot, area, category };
    if (selection.area || saved && saved !== area) saveAreaPreference(area);
    applyUrlTrend(selection);
  }
  if (subscribers.size === 1) {
    window.addEventListener("storage", storageChanged);
    window.addEventListener("popstate", urlChanged);
    window.addEventListener("hashchange", urlChanged);
  }
  beginRefresh();
  return () => {
    subscribers.delete(listener);
    if (!subscribers.size) {
      stopRefresh?.();
      stopRefresh = null;
      window.removeEventListener("storage", storageChanged);
      window.removeEventListener("popstate", urlChanged);
      window.removeEventListener("hashchange", urlChanged);
    }
  };
}

const getSnapshot = () => snapshot;
const getServerSnapshot = () => initialSnapshot;
const compactNumber = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const collectionDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", month: "short", day: "numeric",
  hour: "numeric", minute: "2-digit", timeZoneName: "short"
});
const colorCategories = GOOGLE_TRENDS_CATEGORIES.filter(({ id }) => id !== "all");
const categoryOrder = new Map(GOOGLE_TRENDS_CATEGORIES.map(({ id }, index) => [id, index]));

function validDate(value) { return typeof value === "string" && Number.isFinite(Date.parse(value)); }

function CollectionTime({ value, fallback = "Pending" }) {
  return validDate(value) ? <time dateTime={value}>{collectionDate.format(new Date(value))}</time> : fallback;
}

function TrackingStatus({ data, unavailable, loading }) {
  const trial = data?.trial;
  const continuous = trial?.mode === "continuous";
  const labels = { active: "Active", baseline: "Baseline collected", completed: "Completed", not_started: "Not started" };
  const label = labels[trial?.status] || (!unavailable || loading ? "Checking status…" : "Status unavailable");
  const completed = !continuous && trial?.status === "completed";
  const retentionDays = data?.rules?.historyRetentionDays;
  const title = continuous ? "Continuous tracking" : "Tracking";
  return (
    <aside className={styles.tracking} aria-label={title}>
      <div className={styles.trackingHeader}>
        <h3>{title}</h3>
        <span className={`${styles.trackingState}${trial?.status === "active" || trial?.status === "baseline" ? ` ${styles.trackingActive}` : ""}`}>
          {label}
        </span>
      </div>
      {trial && <>
        <p className={styles.trackingCadence}>Google Trends and related news · Every {trial.intervalMinutes || 10} minutes</p>
        <dl className={styles.trackingTimes}>
          <div><dt>Last saved ranking</dt><dd><CollectionTime value={data.collectedAt} /></dd></div>
          <div><dt>Next scheduled collection</dt><dd><CollectionTime value={completed ? null : trial.nextCollectionAt} fallback={completed ? "Complete" : "Pending"} /></dd></div>
          {!continuous && validDate(trial.endsAt) && <div><dt>Tracking ends</dt><dd><CollectionTime value={trial.endsAt} /></dd></div>}
        </dl>
        {continuous && Number.isInteger(retentionDays) && retentionDays > 0 && <p className={styles.trackingCadence}>
          Saved history is retained for up to {retentionDays} days.
        </p>}
      </>}
      {unavailable && <p className={styles.trackingWarning} role="status">
        {trial ? "Tracking status could not refresh. Showing the last saved status." : "Tracking status is temporarily unavailable. Rank changes will appear after a saved collection."}
      </p>}
      {unavailable && !loading && <button type="button" className={styles.retry}
        onClick={(event) => { event.stopPropagation(); restartRefresh(); }}>Try again</button>}
    </aside>
  );
}

function trialMatchesSnapshot(trial, data) {
  return trial && data && trial.area === data.area && validDate(trial.collectedAt) &&
    Date.parse(trial.collectedAt) === Date.parse(data.collectedAt);
}

function comparisonIssue(trial, categoryId) {
  const category = trial?.categories?.find(({ id }) => id === categoryId);
  const unavailable = category?.rankings?.find((entry) => entry.change === "not_comparable" || entry.comparable === false);
  if (trial?.comparisonComparable !== false && category?.comparable !== false && !unavailable) return null;
  const reason = unavailable?.reason || category?.reason || trial?.comparisonReason || "";
  if (reason === "baseline") return null;
  return /coverage/i.test(reason) ? "coverage_changed" : "not_comparable";
}

const trendTime = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "numeric", minute: "2-digit" });
// "since Sun 5:40 AM" while the spike lasts, "ended Sun 9:10 AM" after.
function trendTiming(trend) {
  if (validDate(trend.endedAt)) return `ended ${trendTime.format(new Date(trend.endedAt))}`;
  if (validDate(trend.startedAt)) return `since ${trendTime.format(new Date(trend.startedAt))}`;
  return null;
}

// The searches of the opened trend, from the snapshot currently displayed.
function popupQueries(data, title) {
  for (const category of data?.categories || []) {
    const trend = (category.trends || []).find((item) => item.title === title);
    if (Array.isArray(trend?.queries)) return trend.queries.filter((query) => typeof query === "string" && query);
  }
  return [];
}

function rankMovement(trial, data, categoryId, trend, rank) {
  // A movement belongs to one saved list. Never attach an old comparison to
  // a newer live snapshot, another search area, or another category's rank.
  if (!trialMatchesSnapshot(trial, data)) return null;
  const category = trial.categories?.find(({ id }) => id === categoryId);
  const entry = category?.rankings?.find((item) => item.title === trend.title && item.rank === rank);
  if (!entry) return null;
  const issue = comparisonIssue(trial, categoryId);
  if (issue) return issue === "coverage_changed"
    ? { kind: "unavailable", label: "— Coverage changed", description: "Country coverage changed. Rank comparison resumes after two collections with the same country coverage." }
    : { kind: "unavailable", label: "— No comparison", description: "Rank comparison is unavailable for this collection." };
  if (entry.change === "baseline") {
    return { kind: "baseline", label: "— Baseline", description: `First saved ranking: ${rank}. Change will be available after the next collection.` };
  }
  if (entry.change === "new" && validDate(trial.comparedCollectedAt)) {
    return { kind: "new", label: "+ New", description: `New entry at rank ${rank} since the previous collection.` };
  }
  if (Number.isInteger(entry.previousRank) && entry.previousRank > 0) {
    const delta = entry.previousRank - rank;
    if (delta > 0) return { kind: "up", label: `↑ +${delta} ${delta === 1 ? "rank" : "ranks"}`,
      description: `Gained ${delta} ${delta === 1 ? "place" : "places"}, from rank ${entry.previousRank} to ${rank}.` };
    if (delta < 0) return { kind: "down", label: `↓ −${Math.abs(delta)} ${delta === -1 ? "rank" : "ranks"}`,
      description: `Lost ${Math.abs(delta)} ${delta === -1 ? "place" : "places"}, from rank ${entry.previousRank} to ${rank}.` };
    return { kind: "stable", label: "= 0 ranks", description: `Unchanged at rank ${rank} since the previous collection.` };
  }
  return { kind: "baseline", label: "— Baseline", description: `First saved ranking: ${rank}. Change will be available after the next collection.` };
}

function categoriesForTrend(trend) {
  // Use Google's classification, not membership in each tab's top 50: a
  // multi-category trend may rank outside one of those shorter lists.
  return colorCategories.filter(({ googleIds }) =>
    (trend.categoryIds || []).some((id) => googleIds.includes(id)));
}

export default function GoogleTrendsCategories({ onAvailabilityChange }) {
  const { area, category: selectedId, entries, urlTrend } = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const demand = useSearchDemand(area);
  const [demandCountry, setDemandCountry] = useState("US");
  const { data, unavailable, loading, failedCoverage, trial, trialUnavailable } = entries[area] || emptyEntry;
  const location = areas.find(({ id }) => id === area);
  const [popupTrend, setPopupTrend] = useState(null);
  const sectionRef = useRef(null);
  const tabRefs = useRef(new Map());
  const instanceId = useId().replace(/:/g, "");
  // Saved trial snapshots can predate a display-order change. Sort a copy so
  // the current tab order never depends on when Redis collected the ranking.
  const categories = [...(data?.categories || [])].sort((left, right) =>
    (categoryOrder.get(left.id) ?? categoryOrder.size) - (categoryOrder.get(right.id) ?? categoryOrder.size));
  const selected = categories.find((category) => category.id === selectedId) || categories[0];
  const areaLabel = location?.label || "United States";
  const areaHint = location?.hint;
  const international = area === "international";

  useEffect(() => {
    // The original edition contains US data, so it is only a valid fallback
    // for the US selection. Regional failures never reveal it under NY/World.
    onAvailabilityChange?.(area !== "us" || Boolean(data));
  }, [area, data, onAvailabilityChange]);
  useEffect(() => { setPopupTrend(null); }, [area, selectedId]);
  useEffect(() => {
    setPopupTrend(null);
    if (urlTrend?.area === area && urlTrend.category === (selectedId || "all")) {
      claimUrlTrend(urlTrend.id, instanceId, sectionRef.current);
    }
  }, [area, selectedId, urlTrend?.id, instanceId]);
  const linkedPopup = urlTrend?.owner === instanceId && urlTrend.area === area
    && urlTrend.category === (selectedId || "all") ? urlTrend : null;
  const activePopupTrend = popupTrend || linkedPopup?.trend;
  function closePopup() { setPopupTrend(null); dismissUrlTrend(); }

  function selectTab(category, focus = false) {
    selectCategory(category.id);
    if (focus) {
      const tab = tabRefs.current.get(category.id);
      tab?.focus({ preventScroll: true });
      tab?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }

  const collectedAt = data ? collectionDate.format(new Date(data.collectedAt)) : null;
  const configuredSource = location?.sourceUrl || (location?.geo ? googleTrendsSource(location.geo) : null);
  const sourceUrl = /^https:\/\/trends\.google\.com\//.test(data?.sourceUrl || "")
    ? data.sourceUrl : configuredSource;
  const coverage = data?.coverage;
  const requestedCountries = coverage?.requested || [];
  const includedCountries = coverage?.included || [];
  const unavailableCountries = coverage?.unavailable || [];
  // The desk: every rubric (Sports last), Trending now spikes beside the
  // DataForSEO demand of the same area. "All" stacks every rubric; nothing is
  // filtered out, the signals only inform.
  const rubrics = categories.filter(({ id }) => id !== "all");
  const datasets = demand.snapshot ? demandDatasets(demand.snapshot, area, demandCountry) : [];
  const demandPhrases = zoneDemand(datasets);
  const zoneTrends = rubrics.flatMap((category) => category.trends || []);
  const demandQueries = [...demandPhrases.rising, ...demandPhrases.everyday].map(({ query }) => query);

  return (
    <FullscreenPanel title="Google Trends">
      {({ isFullscreen, toggleFullscreen }) => (
      <>
    <section ref={sectionRef} className={`${styles.section}${isFullscreen ? ` ${styles.fullscreen}` : ""}`} data-cafe-google-trends="" aria-labelledby={`${instanceId}-heading`} aria-busy={loading}>
      <header className={styles.header}>
        <h2 id={`${instanceId}-heading`} className={styles.title}>Google Trends</h2>
        <div className={styles.actions}>
        {!international && sourceUrl && <a className={styles.source} href={sourceUrl} target="_blank" rel="noopener noreferrer"
          onClick={(event) => event.stopPropagation()}>View source</a>}
        <FullscreenButton isFullscreen={isFullscreen} onClick={toggleFullscreen} label="Google Trends" />
        </div>
      </header>
      <div className={styles.controls} data-trends-controls="">
      <div className={styles.areaPicker} role="group" aria-labelledby={`${instanceId}-area-label`}
        aria-describedby={`${instanceId}-area-description`}>
        <span id={`${instanceId}-area-label`} className={styles.areaLabel}>Search area</span>
        {areaButtons.map((option) => <button key={option.id} type="button" data-trends-area={option.id}
          className={`${styles.areaButton}${area === option.id ? ` ${styles.activeArea}` : ""}`}
          aria-label={option.label} aria-pressed={area === option.id}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => { event.stopPropagation(); selectArea(option.id); }}>
          <span className={styles.areaCheck} aria-hidden="true">{area === option.id ? "✓" : ""}</span>
          <span>{areaButtonLabels[option.id] || option.label}</span>
        </button>)}
      </div>
      {data && <div className={styles.tabs} role="tablist" aria-label="Google Trends categories">
        {categories.map((category, index) => {
          const active = category.id === selected?.id;
          return (
            <button key={category.id} type="button" role="tab"
              className={`${styles.tab} ${styles[`category_${category.id}`] || ""}${active ? ` ${styles.activeTab}` : ""}`}
              id={`${instanceId}-tab-${category.id}`}
              aria-controls={`${instanceId}-panel-${category.id}`} aria-selected={active}
              tabIndex={active ? 0 : -1}
              ref={(node) => { if (node) tabRefs.current.set(category.id, node); else tabRefs.current.delete(category.id); }}
              onClick={(event) => { event.stopPropagation(); selectTab(category); }}
              onKeyDown={(event) => {
                let next;
                if (event.key === "ArrowRight") next = (index + 1) % categories.length;
                else if (event.key === "ArrowLeft") next = (index - 1 + categories.length) % categories.length;
                else if (event.key === "Home") next = 0;
                else if (event.key === "End") next = categories.length - 1;
                else return;
                event.preventDefault();
                event.stopPropagation();
                selectTab(categories[next], true);
              }}>
              {category.id !== "all" && <span className={styles.colorDot} aria-hidden="true" />}
              {category.label}<span className={styles.tabCount}>{Math.min(category.trends.length, 50)}</span>
            </button>
          );
        })}
      </div>}
      </div>
      <p id={`${instanceId}-area-description`} className={styles.subtitle}>
        {data?.label || areaLabel} · Trending now: past {data?.hours || 24} hours, up to 50 per rubric · DataForSEO: demand of the same area
        {areaHint && <span className={styles.areaHint}>{areaHint}</span>}
      </p>
      <div className={styles.viewPanel}>
      <TrackingStatus data={trial} unavailable={trialUnavailable} loading={loading} />
      {!data && (
        <div className={styles.fallback} role="status">
          <p>{unavailable && !loading
            ? `Live Google Trends for ${areaLabel} are temporarily unavailable.`
            : `Loading Google Trends for ${areaLabel}…`}</p>
          {area === "us" && <p>The newsletter’s original US section remains available below.</p>}
          {international && failedCoverage && !loading && (
            <p>{failedCoverage.included?.length || 0} of {failedCoverage.requested?.length || 20} countries available.
              {" "}At least 12 countries across 3 regions are needed before a ranking is shown.</p>
          )}
          {unavailable && !loading && <button type="button" className={styles.retry}
            onClick={(event) => { event.stopPropagation(); restartRefresh(); }}>Try again</button>}
        </div>
      )}
      {international && data && (
        <div className={styles.internationalInfo}>
          <p className={styles.coverageSummary}>
            {requestedCountries.length || 20}-country sample, not an official worldwide ranking.
            {" "}{includedCountries.length} of {requestedCountries.length || 20} countries available.
          </p>
          {unavailableCountries.length > 0 && <p className={styles.coverageWarning} role="status">
            Missing from this collection: {unavailableCountries.map(({ label }) => label).join(", ")}.
          </p>}
          <details className={styles.rules}>
            <summary>How International is ranked and which countries are covered</summary>
            <ul>
              {(Array.isArray(data.rules) ? data.rules : []).map((rule, index) => <li key={index}>{rule}</li>)}
            </ul>
            <p>Country sources for this collection:</p>
            <ul className={styles.countrySources}>
              {requestedCountries.map((country) => {
                const present = includedCountries.some(({ geo }) => geo === country.geo);
                const url = /^https:\/\/trends\.google\.com\//.test(country.sourceUrl || "")
                  ? country.sourceUrl : `https://trends.google.com/trending?geo=${encodeURIComponent(country.geo)}&hours=24`;
                return <li key={country.geo}>
                  <a href={url} target="_blank" rel="noopener noreferrer"
                    onClick={(event) => event.stopPropagation()}>{country.label}</a>
                  {!present && <span> — unavailable</span>}
                </li>;
              })}
            </ul>
          </details>
        </div>
      )}
      {data && (
        <div className={styles.legend}>
          <p className={styles.legendTitle}>Signals · they inform, nothing is hidden</p>
          <ul className={styles.legendItems} aria-label="Signal legend">
            {SIGNALS.map((signal) => (
              <li key={signal.id} className={styles.legendItem}>
                <span className={`${styles.signal} ${styles[`signal_${signal.id}`]}`}>{signal.label}</span>{signal.description}
              </li>
            ))}
          </ul>
          <p className={styles.legendNote}>Phrases: <span className={`${styles.phrase} ${styles.phraseQuestion}`}>question</span>{" "}
            <span className={`${styles.phrase} ${styles.phraseMatched}`}>also in DataForSEO</span></p>
        </div>
      )}
      {categories.map((category) => (
        <div key={category.id} id={`${instanceId}-panel-${category.id}`} role="tabpanel"
          aria-labelledby={`${instanceId}-tab-${category.id}`} tabIndex={0}
          hidden={category.id !== selected?.id} className={styles.panel}>
          {category.id === selected?.id && (
            <>
              {trialMatchesSnapshot(trial, data) && <p className={styles.rankExplanation}>
                {comparisonIssue(trial, category.id) === "coverage_changed"
                  ? "Country coverage changed. Rank comparison resumes after two collections with the same country coverage."
                  : comparisonIssue(trial, category.id)
                  ? "Rank comparison is unavailable for this collection."
                  : validDate(trial.comparedCollectedAt)
                  ? <>Rank changes compare this area and rubric with the collection from <CollectionTime value={trial.comparedCollectedAt} />.</>
                  : "The first saved collection establishes a baseline. Rank changes appear after the next collection."}
              </p>}
              {(category.id === "all" ? rubrics : [category]).map((rubric) => {
                const rubricTrends = (rubric.trends || []).slice(0, 50);
                const departures = trialMatchesSnapshot(trial, data) && trial.comparisonComparable
                  ? trial.categories?.find(({ id }) => id === rubric.id)?.out || [] : [];
                return (
                <section key={rubric.id} className={`${styles.deskSection} ${styles[`category_${rubric.id}`] || ""}`}
                  aria-labelledby={`${instanceId}-desk-${rubric.id}`} data-desk-rubric={rubric.id}>
                  <h3 id={`${instanceId}-desk-${rubric.id}`} className={styles.deskHeading}>
                    <span className={styles.colorDot} aria-hidden="true" />{rubric.label}
                    <span className={styles.deskCount}>{rubricTrends.length} {rubricTrends.length === 1 ? "spike" : "spikes"}</span>
                  </h3>
                  <div className={styles.deskColumns}>
                  <div className={styles.spikes}>
                  <p className={styles.columnLabel}>Spikes · Google Trending now</p>
                  <p className={styles.resultCount} role="status">
                    {rubricTrends.length} of {rubric.total ?? rubric.trends.length} trends · {international
                      ? "Ranked by country count, then combined approximate volume"
                      : "Ranked by approximate search volume"}
                  </p>
                  {rubricTrends.length ? (
                    <ol className={styles.list}>
                      {rubricTrends.map((trend, index) => {
                        const memberships = categoriesForTrend(trend);
                        const categoryLabels = memberships.map(({ label }) => label).join(", ") || "Uncategorized";
                        const countryLabels = (trend.countries || []).map(({ label, geo }) => label || geo);
                        const countryCount = trend.countryCount ?? countryLabels.length;
                        const movement = rankMovement(trial, data, rubric.id, trend, index + 1);
                        const countriesDescription = international
                          ? ` Appearing in ${countryCount} ${countryCount === 1 ? "country" : "countries"}: ${countryLabels.join(", ")}.` : "";
                        const signals = trendSignals(trend, { demand: demandPhrases, collectedAt: data?.collectedAt });
                        const badges = trendBadges(signals);
                        // Searches Google grouped into this trend (absent in older snapshots).
                        const queries = signals.phrases;
                        const queriesDescription = queries.length ? ` People also search: ${queries.slice(0, 3).join(", ")}.` : "";
                        const signalsDescription = badges.length ? ` Signals: ${badges.map(({ label }) => label).join(", ")}.` : "";
                        const timing = trendTiming(trend);
                        return (
                        <li key={`${trend.title}-${index}`}>
                          <button className={styles.trend} type="button" data-google-trend={trend.title}
                            aria-label={`Rank ${index + 1}. ${trend.title}. ${movement ? `${movement.description} ` : ""}Categories: ${categoryLabels}.${countriesDescription} ${compactNumber.format(trend.volume || 0)} or more ${international ? "combined approximate " : ""}searches.${signalsDescription}${queriesDescription} Open related news.`}
                            onClick={(event) => { event.stopPropagation(); dismissUrlTrend(); setPopupTrend(trend.title); }}>
                            <span className={styles.rank} aria-hidden="true">{index + 1}</span>
                            <span className={styles.trendContent}>
                              <span className={styles.titleLine}>
                                <span className={styles.trendTitle}>{trend.title}</span>
                                {movement && <span className={`${styles.rankChange} ${styles[`rank_${movement.kind}`]}`} title={movement.description}>
                                  {movement.label}
                                </span>}
                              </span>
                              {badges.length > 0 && <span className={styles.signals} aria-hidden="true">
                                {badges.map((badge) => <span key={badge.id} title={badge.title}
                                  className={`${styles.signal} ${styles[`signal_${badge.id}`]}`}>{badge.label}</span>)}
                              </span>}
                              {international && <span className={styles.countryList} title={countryLabels.join(", ")}>
                                {countryLabels.slice(0, 3).join(", ")}{countryLabels.length > 3 ? ` +${countryLabels.length - 3} more` : ""}
                              </span>}
                              {queries.length > 0 && <span className={styles.phrases} aria-hidden="true">
                                <span className={styles.queriesLabel}>People type</span>
                                {queries.map((query) => {
                                  const matched = demandQueries.some((phrase) => phraseMatchesTrend(phrase, { title: query }));
                                  return <span key={query} className={`${styles.phrase}${matched ? ` ${styles.phraseMatched}`
                                    : isQuestion(query) ? ` ${styles.phraseQuestion}` : ""}`}>{query}</span>;
                                })}
                              </span>}
                            </span>
                            <span className={styles.metrics}>
                              {international && <>
                                <span className={styles.countryCount}>{countryCount}</span>
                                <span className={styles.searches}>{countryCount === 1 ? "country" : "countries"}</span>
                              </>}
                              <span className={styles.volume}>{compactNumber.format(trend.volume || 0)}+</span>
                              <span className={styles.searches}>{international ? "combined searches" : "searches"}</span>
                              {Number.isFinite(trend.growth) && trend.growth > 0 && (
                                <span className={styles.growth}>+{compactNumber.format(trend.growth)}%</span>
                              )}
                              {timing && <span className={styles.timing}>{timing}</span>}
                            </span>
                          </button>
                        </li>
                        );
                      })}
                    </ol>
                  ) : <p className={styles.empty}>No spike in this rubric for the past {data?.hours || 24} hours. The demand column still shows what people search.</p>}
                  {departures.length > 0 && (
                    <details className={styles.departures}>
                      <summary>Left this top 50 ({departures.length})</summary>
                      <p>These searches were in the previous collection’s top 50. Their current position is unknown.</p>
                      <ul>{departures.map((trend) => <li key={trend.title}>
                        {trend.title} <span>· previously #{trend.previousRank}</span>
                      </li>)}</ul>
                    </details>
                  )}
                  </div>
                  <TrendsDemandPanel rubricId={rubric.id} rubricLabel={rubric.label} demand={demand} datasets={datasets}
                    zoneTrends={zoneTrends} international={international} country={demandCountry} onCountryChange={setDemandCountry} />
                  </div>
                </section>
                );
              })}
            </>
          )}
        </div>
      ))}
      {data && <p className={styles.collected}>Collected {collectedAt}. Updated separately from this newsletter edition.</p>}
      {loading && data && <p className={styles.refreshStatus} role="status">Refreshing {areaLabel}…</p>}
      {unavailable && !loading && data && <div className={styles.refreshError} role="status">
        Refresh unavailable. Showing the last collected {areaLabel} snapshot from {collectedAt}.
        <button type="button" className={styles.retry}
          onClick={(event) => { event.stopPropagation(); restartRefresh(); }}>Try again</button>
      </div>}
      <GoogleNewsLiveFeed categoryId={selected?.id || "all"} area={area} trial={trial} loading={loading} unavailable={trialUnavailable} />
      </div>
    </section>
    {activePopupTrend && <GoogleTrendsPopup trend={activePopupTrend} area={linkedPopup && !popupTrend ? linkedPopup.area : area}
      queries={popupQueries(data, activePopupTrend)} onClose={closePopup} />}
      </>
      )}
    </FullscreenPanel>
  );
}
