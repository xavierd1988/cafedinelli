"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { startVisibleRefresh } from "../lib/visibleRefresh.js";
import { GOOGLE_TRENDS_AREAS, GOOGLE_TRENDS_CATEGORIES, googleTrendsSource } from "../lib/googleTrends.js";
import FullscreenPanel, { FullscreenButton } from "./FullscreenPanel.jsx";
import GoogleTrendsPopup from "./GoogleTrendsPopup.jsx";
import GoogleNewsLiveFeed from "./GoogleNewsLiveFeed.jsx";
import SearchDemandWorkspace from "./SearchDemandWorkspace.jsx";
import SearchLab from "./SearchLab.jsx";
import styles from "./GoogleTrendsCategories.module.css";

const areas = GOOGLE_TRENDS_AREAS;
// State editions first, then the United States immediately before International.
const areaButtonOrder = ["new-york", "california", "us", "international"];
const areaButtons = [...areas].sort((a, b) => areaButtonOrder.indexOf(a.id) - areaButtonOrder.indexOf(b.id));
const areaButtonLabels = { "new-york": "New York", california: "California", us: "United States", international: "International" };
const views = [
  { id: "trends", label: "Google Trends" },
  { id: "dataforseo", label: "DataForSEO" },
  { id: "keywords", label: "Top keywords" }
];
const preferenceKey = "cafe:google-trends:area";
const retiredAreas = new Map([["los-angeles", "california"], ["new-york-city", "new-york"]]);
const emptyEntry = {
  data: null, unavailable: false, loading: false, failedCoverage: null,
  trial: null, trialUnavailable: false
};
// One shared selection and refresh for desktop/mobile, with independent caches
// for each area. A failed regional request must never display another area.
const initialSnapshot = { area: "us", category: "all", view: "trends", entries: {}, urlTrend: null };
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
    const requestedView = params.get("cafeView");
    const view = requestedView === "keywords" ? "keywords"
      : ["dataforseo", "preview"].includes(requestedView) ? "dataforseo" : "trends";
    return { area, category, trend, view: trend ? "trends" : view };
  } catch { return { area: null, category: null, trend: null, view: "trends" }; }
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
    if (snapshot.view && snapshot.view !== "trends") url.searchParams.set("cafeView", snapshot.view);
    else url.searchParams.delete("cafeView");
    window.history.replaceState(window.history.state, "", url);
  } catch { /* The controls also work when history is unavailable. */ }
}

function selectView(view, syncUrl = true) {
  if (!views.some(({ id }) => id === view)) return;
  if (syncUrl) dismissUrlTrend();
  if (snapshot.view !== view) {
    snapshot = { ...snapshot, view };
    notifySubscribers();
  }
  if (syncUrl) syncUrlSelection();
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
  selectView(selection.view, false);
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
    snapshot = { ...snapshot, area, category, view: selection.view };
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

function validDate(value) { return typeof value === "string" && Number.isFinite(Date.parse(value)); }

function CollectionTime({ value, fallback = "Pending" }) {
  return validDate(value) ? <time dateTime={value}>{collectionDate.format(new Date(value))}</time> : fallback;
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
  const { area, category: selectedId = "all", view = "trends", entries, urlTrend } = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const { data, unavailable, loading, failedCoverage, trial, trialUnavailable } = entries[area] || emptyEntry;
  const location = areas.find(({ id }) => id === area);
  const [popupTrend, setPopupTrend] = useState(null);
  const sectionRef = useRef(null);
  const tabRefs = useRef(new Map());
  const instanceId = useId().replace(/:/g, "");
  // Source filters remain usable even when one source is unavailable.
  const categories = GOOGLE_TRENDS_CATEGORIES.map((category) => ({
    ...category, trends: [], ...data?.categories?.find(({ id }) => id === category.id)
  }));
  const selected = categories.find((category) => category.id === selectedId) || categories[0];
  const areaLabel = location?.label || "United States";
  const international = area === "international";

  useEffect(() => {
    // The original edition contains US data, so it is only a valid fallback
    // for the US selection. Regional failures never reveal it under NY/World.
    onAvailabilityChange?.(view !== "trends" || area !== "us" || Boolean(data));
  }, [area, data, view, onAvailabilityChange]);
  useEffect(() => { setPopupTrend(null); }, [area, selectedId, view]);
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
  const zoneTrends = data?.categories?.find(({ id }) => id === "all")?.trends || [];
  const title = views.find(({ id }) => id === view)?.label || "Google Trends";
  const visibleTrends = (selected?.trends || []).slice(0, 50);
  const comparison = trialMatchesSnapshot(trial, data) ? comparisonIssue(trial, selected.id) : null;
  const departures = trialMatchesSnapshot(trial, data) && trial.comparisonComparable
    ? trial.categories?.find(({ id }) => id === selected.id)?.out || [] : [];

  return (<>
    <FullscreenPanel title={title}>
      {({ isFullscreen, toggleFullscreen }) => (<>
        <section ref={sectionRef} className={`${styles.section}${isFullscreen ? ` ${styles.fullscreen}` : ""}`}
          data-cafe-google-trends="" aria-labelledby={`${instanceId}-heading`} aria-busy={view === "trends" && loading}>
          <header className={styles.header}>
            <h2 id={`${instanceId}-heading`} className={styles.title}>{title}</h2>
            <div className={styles.actions}>
              {view === "trends" && !international && sourceUrl && <a className={styles.source} href={sourceUrl}
                target="_blank" rel="noopener noreferrer" onClick={(event) => event.stopPropagation()}>View source</a>}
              <FullscreenButton isFullscreen={isFullscreen} onClick={toggleFullscreen} label={title} />
            </div>
          </header>
          <div className={styles.controls} data-trends-controls="">
            <div className={styles.viewTabs} role="tablist" aria-label="Data source">
              {views.map((source, sourceIndex) => (
                <button key={source.id} type="button" role="tab" id={`${instanceId}-source-${source.id}`}
                  aria-controls={`${instanceId}-source-panel-${source.id}`} aria-selected={view === source.id}
                  tabIndex={view === source.id ? 0 : -1}
                  className={`${styles.viewTab}${view === source.id ? ` ${styles.activeView}` : ""}`}
                  onClick={(event) => { event.stopPropagation(); selectView(source.id); }}
                  onKeyDown={(event) => {
                    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                    event.preventDefault(); event.stopPropagation();
                    const nextIndex = event.key === "Home" ? 0 : event.key === "End" ? views.length - 1
                      : (sourceIndex + (event.key === "ArrowRight" ? 1 : -1) + views.length) % views.length;
                    const next = views[nextIndex].id;
                    selectView(next);
                    event.currentTarget.parentElement.querySelector(`[id="${instanceId}-source-${next}"]`)?.focus();
                  }}>{source.label}</button>
              ))}
            </div>
            <div className={styles.areaPicker} role="group" aria-label="Search area">
              {areaButtons.map((option) => <button key={option.id} type="button" data-trends-area={option.id}
                className={`${styles.areaButton}${area === option.id ? ` ${styles.activeArea}` : ""}`}
                aria-label={option.label} aria-pressed={area === option.id}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => { event.stopPropagation(); selectArea(option.id); }}>
                {areaButtonLabels[option.id] || option.label}
              </button>)}
            </div>
            <div className={styles.tabs} role="group" aria-label="Categories">
              {categories.map((category, index) => (
                <button key={category.id} type="button"
                  className={`${styles.tab} ${styles[`category_${category.id}`] || ""}${category.id === selected.id ? ` ${styles.activeTab}` : ""}`}
                  aria-pressed={category.id === selected.id}
                  ref={(node) => { if (node) tabRefs.current.set(category.id, node); else tabRefs.current.delete(category.id); }}
                  onClick={(event) => { event.stopPropagation(); selectTab(category); }}
                  onKeyDown={(event) => {
                    let next;
                    if (event.key === "ArrowRight") next = (index + 1) % categories.length;
                    else if (event.key === "ArrowLeft") next = (index - 1 + categories.length) % categories.length;
                    else if (event.key === "Home") next = 0;
                    else if (event.key === "End") next = categories.length - 1;
                    else return;
                    event.preventDefault(); event.stopPropagation(); selectTab(categories[next], true);
                  }}>{category.label}</button>
              ))}
            </div>
          </div>
          <div role="tabpanel" id={`${instanceId}-source-panel-trends`} aria-labelledby={`${instanceId}-source-trends`}
            hidden={view !== "trends"} className={styles.viewPanel}>
            {view === "trends" && <>
              <p className={styles.subtitle}>{data?.label || areaLabel} · Past {data?.hours || 24} hours
                {collectedAt && <> · Updated <CollectionTime value={data.collectedAt} /></>}</p>
              {!data && <div className={styles.fallback} role="status">
                <p>{unavailable && !loading ? `Live Google Trends for ${areaLabel} are temporarily unavailable.` : `Loading Google Trends for ${areaLabel}…`}</p>
                {international && failedCoverage && !loading && <p>{failedCoverage.included?.length || 0} of {failedCoverage.requested?.length || 20} countries available. At least 12 countries across 3 regions are required.</p>}
                {unavailable && !loading && <button type="button" className={styles.retry}
                  onClick={(event) => { event.stopPropagation(); restartRefresh(); }}>Try again</button>}
              </div>}
              {international && data && <div className={styles.internationalInfo}>
                <p className={styles.coverageSummary}>{includedCountries.length} of {requestedCountries.length || 20} countries · International sample</p>
                {unavailableCountries.length > 0 && <p className={styles.coverageWarning} role="status">Unavailable: {unavailableCountries.map(({ label }) => label).join(", ")}.</p>}
                <details className={styles.rules}>
                  <summary>Coverage and sources</summary>
                  <p>Ranked by country count, then combined approximate volume. This sample is not an official worldwide ranking.</p>
                  <ul className={styles.countrySources}>{requestedCountries.map((country) => <li key={country.geo}>
                    <a href={`https://trends.google.com/trending?geo=${encodeURIComponent(country.geo)}&hours=24`}
                      target="_blank" rel="noopener noreferrer" onClick={(event) => event.stopPropagation()}>{country.label}</a>
                  </li>)}</ul>
                </details>
              </div>}
              {data && <>
                <div className={styles.listHeader}>
                  <h3>{selected.label}</h3>
                  <span>{visibleTrends.length} trends · {international ? "Country reach" : "Search volume"}</span>
                </div>
                {comparison && <p className={styles.refreshStatus} role="status">{comparison === "coverage_changed" ? "Country coverage changed; rank changes are paused." : "Rank comparison is unavailable for this collection."}</p>}
                {visibleTrends.length ? <ol className={styles.list}>
                  {visibleTrends.map((trend, index) => {
                    const movement = rankMovement(trial, data, selected.id, trend, index + 1);
                    const showMovement = movement && ["up", "down", "new"].includes(movement.kind);
                    const countries = (trend.countries || []).map(({ label, geo }) => label || geo);
                    const countryCount = trend.countryCount ?? countries.length;
                    const timing = trendTiming(trend);
                    return <li key={`${trend.title}-${index}`}>
                      <button className={styles.trend} type="button" data-google-trend={trend.title}
                        aria-label={`Rank ${index + 1}. ${trend.title}. ${movement ? `${movement.description} ` : ""}Categories: ${categoriesForTrend(trend).map(({ label }) => label).join(", ") || "Uncategorized"}. ${compactNumber.format(trend.volume || 0)} or more ${international ? "combined approximate " : ""}searches.${international ? ` Appearing in ${countryCount} countries: ${countries.join(", ")}.` : ""} Open related news.`}
                        onClick={(event) => { event.stopPropagation(); dismissUrlTrend(); setPopupTrend(trend.title); }}>
                        <span className={styles.rank} aria-hidden="true">{index + 1}</span>
                        <span className={styles.trendContent}>
                          <span className={styles.titleLine}>
                            <span className={styles.trendTitle}>{trend.title}</span>
                            {showMovement && <span className={`${styles.rankChange} ${styles[`rank_${movement.kind}`]}`} title={`${movement.description}${validDate(trial?.comparedCollectedAt) ? ` Compared with ${collectionDate.format(new Date(trial.comparedCollectedAt))}.` : ""}`}>{movement.label}</span>}
                          </span>
                          {international && <span className={styles.countryList} title={countries.join(", ")}>{countries.slice(0, 3).join(", ")}{countries.length > 3 ? ` +${countries.length - 3} more` : ""}</span>}
                        </span>
                        <span className={styles.metrics}>
                          {international && <span className={styles.countryCount}>{countryCount} <span className={styles.searches}>countries</span></span>}
                          <span className={styles.volume}>{compactNumber.format(trend.volume || 0)}+ <span className={styles.searches}>searches</span></span>
                          {Number.isFinite(trend.growth) && trend.growth > 0 && <span className={styles.growth}>+{compactNumber.format(trend.growth)}%</span>}
                          {timing && <span className={styles.timing}>{timing}</span>}
                        </span>
                      </button>
                    </li>;
                  })}
                </ol> : <p className={styles.empty}>No trend in this category for the past {data?.hours || 24} hours.</p>}
                {departures.length > 0 && <details className={styles.departures}>
                  <summary>Left the top 50 ({departures.length})</summary>
                  <ul>{departures.map((trend) => <li key={trend.title}>{trend.title} <span>· previously #{trend.previousRank}</span></li>)}</ul>
                </details>}
              </>}
              {loading && data && <p className={styles.refreshStatus} role="status">Refreshing {areaLabel}…</p>}
              {unavailable && !loading && data && <div className={styles.refreshError} role="status">
                Refresh unavailable. Showing the last collected {areaLabel} snapshot from {collectedAt}.
                <button type="button" className={styles.retry} onClick={(event) => { event.stopPropagation(); restartRefresh(); }}>Try again</button>
              </div>}
              {trialUnavailable && data && <p className={styles.refreshStatus} role="status">Rank tracking could not refresh.</p>}
              <GoogleNewsLiveFeed categoryId={selected.id} area={area} trial={trial} loading={loading} unavailable={trialUnavailable} />
            </>}
          </div>
          <div role="tabpanel" id={`${instanceId}-source-panel-dataforseo`} aria-labelledby={`${instanceId}-source-dataforseo`}
            hidden={view !== "dataforseo"} className={styles.viewPanel}>
            {view === "dataforseo" && <SearchDemandWorkspace mode="rising" area={area} categoryId={selected.id} categoryLabel={selected.label} zoneTrends={zoneTrends} />}
          </div>
          <div role="tabpanel" id={`${instanceId}-source-panel-keywords`} aria-labelledby={`${instanceId}-source-keywords`}
            hidden={view !== "keywords"} className={styles.viewPanel}>
            {view === "keywords" && <SearchDemandWorkspace mode="top" area={area} categoryId={selected.id} categoryLabel={selected.label} zoneTrends={zoneTrends} />}
          </div>
        </section>
        {activePopupTrend && <GoogleTrendsPopup trend={activePopupTrend} area={linkedPopup && !popupTrend ? linkedPopup.area : area}
          queries={popupQueries(data, activePopupTrend)} onClose={closePopup} />}
      </>)}
    </FullscreenPanel>
    <SearchLab />
  </>);
}
