"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { startVisibleRefresh } from "../lib/visibleRefresh.js";
import { GOOGLE_TRENDS_CATEGORIES } from "../lib/googleTrends.js";
import FullscreenPanel, { FullscreenButton } from "./FullscreenPanel.jsx";
import GoogleTrendsPopup from "./GoogleTrendsPopup.jsx";
import styles from "./GoogleTrendsCategories.module.css";

const areas = [
  { id: "new-york", label: "New York State" },
  { id: "us", label: "United States" },
  { id: "international", label: "International" }
];
const preferenceKey = "cafe:google-trends:area";
const emptyEntry = { data: null, unavailable: false, loading: false, failedCoverage: null };
// One shared selection and refresh for desktop/mobile, with independent caches
// for each area. A failed regional request must never display another area.
const initialSnapshot = { area: "us", entries: {} };
let snapshot = initialSnapshot;
const subscribers = new Set();
let stopRefresh = null;
let preferenceLoaded = false;

function notifySubscribers() { subscribers.forEach((notify) => notify()); }

function updateEntry(area, next) {
  snapshot = { ...snapshot, entries: { ...snapshot.entries, [area]: next } };
  notifySubscribers();
}

function beginRefresh() {
  if (stopRefresh || !subscribers.size) return;
  stopRefresh = startVisibleRefresh(async (signal) => {
    const area = snapshot.area;
    updateEntry(area, { ...(snapshot.entries[area] || emptyEntry), loading: true });
    try {
      const response = await fetch(`/api/google-trends?area=${area}`, { cache: "no-store", signal });
      const data = await response.json();
      if (!response.ok) {
        const error = new Error("Google Trends source unavailable");
        error.coverage = data?.coverage;
        throw error;
      }
      if (data?.area !== area || !Array.isArray(data.categories) || !data.categories.length ||
          !data.categories.every((category) => typeof category.id === "string" &&
            typeof category.label === "string" && Array.isArray(category.trends)) ||
          !Number.isFinite(Date.parse(data.collectedAt))) {
        throw new Error("Invalid Google Trends snapshot");
      }
      if (signal.aborted) return;
      updateEntry(area, { data, unavailable: false, loading: false, failedCoverage: null });
    } catch (error) {
      if (signal.aborted) return;
      updateEntry(area, {
        ...(snapshot.entries[area] || emptyEntry), unavailable: true, loading: false,
        failedCoverage: error?.coverage || null
      });
    }
  }, { intervalMs: 10 * 60 * 1000 });
}

function restartRefresh() {
  stopRefresh?.();
  stopRefresh = null;
  beginRefresh();
}

function selectArea(area, persist = true) {
  if (!areas.some((option) => option.id === area) || snapshot.area === area) return;
  stopRefresh?.();
  stopRefresh = null;
  snapshot = { ...snapshot, area };
  if (persist) {
    try { localStorage.setItem(preferenceKey, area); } catch { /* Private browsing can disable storage. */ }
  }
  notifySubscribers();
  beginRefresh();
}

function storageChanged(event) {
  if (event.key === preferenceKey) selectArea(event.newValue || "us", false);
}

function subscribe(listener) {
  subscribers.add(listener);
  if (!preferenceLoaded) {
    preferenceLoaded = true;
    try {
      const saved = localStorage.getItem(preferenceKey);
      if (areas.some(({ id }) => id === saved)) snapshot = { ...snapshot, area: saved };
    } catch { /* Keep the US default when storage is unavailable. */ }
  }
  if (subscribers.size === 1) window.addEventListener("storage", storageChanged);
  beginRefresh();
  return () => {
    subscribers.delete(listener);
    if (!subscribers.size) {
      stopRefresh?.();
      stopRefresh = null;
      window.removeEventListener("storage", storageChanged);
    }
  };
}

const getSnapshot = () => snapshot;
const getServerSnapshot = () => initialSnapshot;
const compactNumber = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const colorCategories = GOOGLE_TRENDS_CATEGORIES.filter(({ id }) => id !== "all");

function categoriesForTrend(trend) {
  // Use Google's classification, not membership in each tab's top 50: a
  // multi-category trend may rank outside one of those shorter lists.
  return colorCategories.filter(({ googleIds }) =>
    (trend.categoryIds || []).some((id) => googleIds.includes(id)));
}

export default function GoogleTrendsCategories({ onAvailabilityChange }) {
  const { area, entries } = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const { data, unavailable, loading, failedCoverage } = entries[area] || emptyEntry;
  const [selectedId, setSelectedId] = useState(null);
  const [popupTrend, setPopupTrend] = useState(null);
  const tabRefs = useRef(new Map());
  const instanceId = useId().replace(/:/g, "");
  const categories = data?.categories || [];
  const selected = categories.find((category) => category.id === selectedId) || categories[0];
  const areaLabel = areas.find(({ id }) => id === area)?.label || "United States";
  const international = area === "international";

  useEffect(() => {
    // The original edition contains US data, so it is only a valid fallback
    // for the US selection. Regional failures never reveal it under NY/World.
    onAvailabilityChange?.(area !== "us" || Boolean(data));
  }, [area, data, onAvailabilityChange]);
  useEffect(() => { setPopupTrend(null); }, [area]);

  function selectTab(category, focus = false) {
    setSelectedId(category.id);
    if (focus) {
      const tab = tabRefs.current.get(category.id);
      tab?.focus({ preventScroll: true });
      tab?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }

  const collectedAt = data ? new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", month: "short", day: "numeric",
    hour: "numeric", minute: "2-digit", timeZoneName: "short"
  }).format(new Date(data.collectedAt)) : null;
  const trends = (selected?.trends || []).slice(0, 50);
  const sourceUrl = /^https:\/\/trends\.google\.com\//.test(data?.sourceUrl || "")
    ? data.sourceUrl : `https://trends.google.com/trending?geo=${area === "new-york" ? "US-NY" : "US"}&hours=24`;
  const coverage = data?.coverage;
  const requestedCountries = coverage?.requested || [];
  const includedCountries = coverage?.included || [];
  const unavailableCountries = coverage?.unavailable || [];

  return (
    <FullscreenPanel title="Google Trends">
      {({ isFullscreen, toggleFullscreen }) => (
      <>
    <section className={`${styles.section}${isFullscreen ? ` ${styles.fullscreen}` : ""}`} aria-labelledby={`${instanceId}-heading`} aria-busy={loading}>
      <header className={styles.header}>
        <h2 id={`${instanceId}-heading`} className={styles.title}>Google Trends</h2>
        <div className={styles.actions}>
        {!international && <a className={styles.source} href={sourceUrl} target="_blank" rel="noopener noreferrer"
          onClick={(event) => event.stopPropagation()}>View source</a>}
        <FullscreenButton isFullscreen={isFullscreen} onClick={toggleFullscreen} label="Google Trends" />
        </div>
      </header>
      <div className={styles.areaPicker}>
        <label htmlFor={`${instanceId}-area`}>Search area</label>
        <select id={`${instanceId}-area`} value={area} aria-describedby={`${instanceId}-area-description`}
          onChange={(event) => { event.stopPropagation(); selectArea(event.target.value); }}>
          {areas.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
        </select>
      </div>
      <p id={`${instanceId}-area-description`} className={styles.subtitle}>
        {data?.label || areaLabel} · Past {data?.hours || 24} hours · Up to 50 per category
        {area === "new-york" && <span className={styles.areaHint}>The whole state, including New York City.</span>}
      </p>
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
      {selected?.id === "all" && (
        <div className={styles.legend}>
          <p className={styles.legendTitle}>Category colors</p>
          <ul className={styles.legendItems} aria-label="Category color legend">
            {colorCategories.map((category) => (
              <li key={category.id} className={`${styles.badge} ${styles[`category_${category.id}`]}`}>
                <span className={styles.colorDot} aria-hidden="true" />{category.label}
              </li>
            ))}
          </ul>
        </div>
      )}
      {categories.map((category) => (
        <div key={category.id} id={`${instanceId}-panel-${category.id}`} role="tabpanel"
          aria-labelledby={`${instanceId}-tab-${category.id}`} tabIndex={0}
          hidden={category.id !== selected?.id} className={styles.panel}>
          {category.id === selected?.id && (
            <>
              <p className={styles.resultCount} role="status">
                {trends.length} of {category.total ?? category.trends.length} trends · {international
                  ? "Ranked by country count, then combined approximate volume"
                  : "Ranked by approximate search volume"}
              </p>
              {trends.length ? (
                <ol className={styles.list}>
                  {trends.map((trend, index) => {
                    const memberships = categoriesForTrend(trend);
                    const categoryLabels = memberships.map(({ label }) => label).join(", ") || "Uncategorized";
                    const countryLabels = (trend.countries || []).map(({ label, geo }) => label || geo);
                    const countryCount = trend.countryCount ?? countryLabels.length;
                    const countriesDescription = international
                      ? ` Appearing in ${countryCount} ${countryCount === 1 ? "country" : "countries"}: ${countryLabels.join(", ")}.` : "";
                    return (
                    <li key={`${trend.title}-${index}`}>
                      <button className={styles.trend} type="button" data-google-trend={trend.title}
                        aria-label={`${trend.title}. Categories: ${categoryLabels}.${countriesDescription} ${compactNumber.format(trend.volume || 0)} or more ${international ? "combined approximate " : ""}searches. Open related news.`}
                        onClick={(event) => { event.stopPropagation(); setPopupTrend(trend.title); }}>
                        <span className={styles.rank} aria-hidden="true">{index + 1}</span>
                        <span className={styles.trendContent}>
                          <span className={styles.trendTitle}>{trend.title}</span>
                          <span className={styles.badges}>
                            {memberships.length ? memberships.map((membership) => (
                              <span key={membership.id} className={`${styles.badge} ${styles[`category_${membership.id}`]}`}>
                                <span className={styles.colorDot} aria-hidden="true" />{membership.label}
                              </span>
                            )) : <span className={styles.badge}>Uncategorized</span>}
                          </span>
                          {international && <span className={styles.countryList} title={countryLabels.join(", ")}>
                            {countryLabels.slice(0, 3).join(", ")}{countryLabels.length > 3 ? ` +${countryLabels.length - 3} more` : ""}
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
                        </span>
                      </button>
                    </li>
                    );
                  })}
                </ol>
              ) : <p className={styles.empty}>No trends available in this category for the past {data?.hours || 24} hours.</p>}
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
    </section>
    {popupTrend && <GoogleTrendsPopup trend={popupTrend} onClose={() => setPopupTrend(null)} />}
      </>
      )}
    </FullscreenPanel>
  );
}
