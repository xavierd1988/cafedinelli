"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { fetchFreshJson, startVisibleRefresh } from "../lib/visibleRefresh.js";
import { GOOGLE_TRENDS_CATEGORIES } from "../lib/googleTrends.js";
import FullscreenPanel, { FullscreenButton } from "./FullscreenPanel.jsx";
import GoogleTrendsPopup from "./GoogleTrendsPopup.jsx";
import styles from "./GoogleTrendsCategories.module.css";

// Desktop and mobile mount together. Share one request and one visible refresh
// subscription so they always show the same collected snapshot.
const initialSnapshot = { data: null, unavailable: false };
let snapshot = initialSnapshot;
const subscribers = new Set();
let stopRefresh = null;

function subscribe(listener) {
  subscribers.add(listener);
  if (!stopRefresh) {
    stopRefresh = startVisibleRefresh(async (signal) => {
      try {
        const data = await fetchFreshJson("/api/google-trends", signal);
        if (!Array.isArray(data?.categories) || !data.categories.length ||
            !data.categories.every((category) => typeof category.id === "string" &&
              typeof category.label === "string" && Array.isArray(category.trends)) ||
            !Number.isFinite(Date.parse(data.collectedAt))) {
          throw new Error("Invalid Google Trends snapshot");
        }
        if (signal.aborted) return;
        snapshot = { data, unavailable: false };
      } catch {
        if (signal.aborted) return;
        snapshot = { data: snapshot.data, unavailable: true };
      }
      subscribers.forEach((notify) => notify());
    }, { intervalMs: 10 * 60 * 1000 });
  }
  return () => {
    subscribers.delete(listener);
    if (!subscribers.size) {
      stopRefresh?.();
      stopRefresh = null;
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
  const { data, unavailable } = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const [selectedId, setSelectedId] = useState(null);
  const [popupTrend, setPopupTrend] = useState(null);
  const tabRefs = useRef(new Map());
  const instanceId = useId().replace(/:/g, "");
  const categories = data?.categories || [];
  const selected = categories.find((category) => category.id === selectedId) || categories[0];

  useEffect(() => {
    onAvailabilityChange?.(Boolean(data));
  }, [data, onAvailabilityChange]);

  function selectTab(category, focus = false) {
    setSelectedId(category.id);
    if (focus) {
      const tab = tabRefs.current.get(category.id);
      tab?.focus({ preventScroll: true });
      tab?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }

  if (!data) {
    return (
      <p className={styles.fallback} role="status">
        {unavailable
          ? "Live Google Trends are unavailable. The newsletter’s original Google section is shown below."
          : "Loading live Google Trends… The newsletter’s Google section remains available below."}
      </p>
    );
  }

  const collectedAt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", month: "short", day: "numeric",
    hour: "numeric", minute: "2-digit", timeZoneName: "short"
  }).format(new Date(data.collectedAt));
  const trends = (selected?.trends || []).slice(0, 50);
  const sourceUrl = /^https:\/\/trends\.google\.com\//.test(data.sourceUrl || "")
    ? data.sourceUrl : "https://trends.google.com/trending?geo=US&hours=24";

  return (
    <FullscreenPanel title="Google Trends">
      {({ isFullscreen, toggleFullscreen }) => (
      <>
    <section className={`${styles.section}${isFullscreen ? ` ${styles.fullscreen}` : ""}`} aria-labelledby={`${instanceId}-heading`}>
      <header className={styles.header}>
        <h2 id={`${instanceId}-heading`} className={styles.title}>Google Trends</h2>
        <div className={styles.actions}>
        <a className={styles.source} href={sourceUrl} target="_blank" rel="noopener noreferrer"
          onClick={(event) => event.stopPropagation()}>View source</a>
        <FullscreenButton isFullscreen={isFullscreen} onClick={toggleFullscreen} label="Google Trends" />
        </div>
      </header>
      <p className={styles.subtitle}>United States · Past {data.hours || 24} hours · Up to 50 per category</p>
      <div className={styles.tabs} role="tablist" aria-label="Google Trends categories">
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
      </div>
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
                {trends.length} of {category.total ?? category.trends.length} trends · Ranked by approximate search volume
              </p>
              {trends.length ? (
                <ol className={styles.list}>
                  {trends.map((trend, index) => {
                    const memberships = categoriesForTrend(trend);
                    const categoryLabels = memberships.map(({ label }) => label).join(", ") || "Uncategorized";
                    return (
                    <li key={`${trend.title}-${index}`}>
                      <button className={styles.trend} type="button" data-google-trend={trend.title}
                        aria-label={`${trend.title}. Categories: ${categoryLabels}. ${compactNumber.format(trend.volume || 0)} or more searches. Open related news.`}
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
                        </span>
                        <span className={styles.metrics}>
                          <span className={styles.volume}>{compactNumber.format(trend.volume || 0)}+</span>
                          <span className={styles.searches}>searches</span>
                          {Number.isFinite(trend.growth) && trend.growth > 0 && (
                            <span className={styles.growth}>+{compactNumber.format(trend.growth)}%</span>
                          )}
                        </span>
                      </button>
                    </li>
                    );
                  })}
                </ol>
              ) : <p className={styles.empty}>No trends available in this category for the past {data.hours || 24} hours.</p>}
            </>
          )}
        </div>
      ))}
      <p className={styles.collected}>Collected {collectedAt}. Updated separately from this newsletter edition.</p>
      {unavailable && <p className={styles.refreshError} role="status">Refresh unavailable. Showing the last collected snapshot.</p>}
    </section>
    {popupTrend && <GoogleTrendsPopup trend={popupTrend} onClose={() => setPopupTrend(null)} />}
      </>
      )}
    </FullscreenPanel>
  );
}
