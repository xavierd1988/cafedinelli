"use client";

import { useEffect, useId, useState } from "react";
import styles from "./SearchDemandPreview.module.css";
import { searchDemandGroupRows } from "../lib/searchDemand.js";

const categories = [
  { id: "news", label: "News" },
  { id: "finance", label: "Finance" },
  { id: "tech", label: "Tech" },
  { id: "lifestyle", label: "Lifestyle" }
];

const areas = {
  "new-york": "New York State",
  california: "California",
  us: "United States",
  international: "International · 20-country sample"
};

let snapshotRequest;

function loadSnapshot() {
  if (!snapshotRequest) {
    snapshotRequest = fetch("/data/search-demand-snapshot.json", { cache: "no-cache" })
      .then((response) => {
        if (response.status === 404) return null;
        if (!response.ok) throw new Error("Snapshot unavailable");
        return response.json();
      })
      .then((snapshot) => {
        if (snapshot && (snapshot.schemaVersion !== 1 || !Array.isArray(snapshot.datasets))) {
          throw new Error("Invalid snapshot");
        }
        return snapshot;
      })
      .catch((error) => {
        snapshotRequest = undefined;
        throw error;
      });
  }
  return snapshotRequest;
}

function findDataset(snapshot, area, country, category) {
  const datasets = snapshot?.datasets || [];
  if (area === "international") {
    return datasets.find((dataset) => dataset.category === category && dataset.country === country
      && (dataset.area === "international" || dataset.area === "us"));
  }
  return datasets.find((dataset) => dataset.area === area && dataset.category === category);
}

function getGroups(dataset, categoryLabel) {
  if (!dataset) return [];
  if (Array.isArray(dataset.groups)) return dataset.groups;
  return [{ code: "all", name: categoryLabel, status: dataset.status,
    top: dataset.top || [], rising: dataset.rising || [] }];
}

// Shared display rules (lib/searchDemand.js): function-word phrases such as
// "and" are hidden, and growth appears only under the topic it belongs to.
function getPhrases(groups, mode) {
  return new Set(groups.flatMap((group) => searchDemandGroupRows(group, mode).map((item) => item.query))).size;
}

function formatMetric(item, mode) {
  const value = item.label ?? item.value;
  if (value == null || value === "") return "—";
  if (mode === "top") return String(value);
  const numeric = typeof value === "number" ? value : Number(String(value).replace(/,/g, ""));
  return Number.isFinite(numeric)
    ? `${numeric > 0 ? "+" : ""}${numeric.toLocaleString("en-US")}%`
    : String(value);
}

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Not collected"
    : date.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) + " UTC";
}

function getGoogleTrendsUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "trends.google.com"
      && ["/trends/explore", "/explore"].includes(url.pathname) ? url.href : null;
  } catch { return null; }
}

export default function SearchDemandPreview({ area = "us", categoryId = "news", onSelectCategory }) {
  const id = useId();
  const [snapshotState, setSnapshotState] = useState({ snapshot: null, loaded: false, error: false });
  const [country, setCountry] = useState("US");
  const [mode, setMode] = useState("top");
  const [groupCode, setGroupCode] = useState("");
  const selected = categories.find((category) => category.id === categoryId) || categories[0];
  const currentArea = Object.hasOwn(areas, area) ? area : "us";
  const panelId = `${id}-results`;
  const headingId = `${id}-heading`;
  const tableHeadingId = `${id}-table-heading`;

  useEffect(() => {
    let active = true;
    loadSnapshot().then((snapshot) => {
      if (active) setSnapshotState({ snapshot, loaded: true, error: false });
    }).catch(() => {
      if (active) setSnapshotState({ snapshot: null, loaded: true, error: true });
    });
    return () => { active = false; };
  }, []);

  const { snapshot, loaded, error } = snapshotState;
  const countries = (snapshot?.coverage?.countries || []).map((item) => typeof item === "string"
    ? { code: item, name: item } : item).filter((item) => item.code);
  const currentCountry = countries.find((item) => item.code === country) || countries[0];
  const countryCode = currentCountry?.code || "US";
  const dataset = findDataset(snapshot, currentArea, countryCode, selected.id);
  const groups = getGroups(dataset, selected.label);
  const group = groups.find((item) => String(item.code) === groupCode)
    || (groups.length === 1 ? groups[0] : null);
  const visibleGroups = group ? [group] : groups;
  const rows = visibleGroups.flatMap((topic) => searchDemandGroupRows(topic, mode)
    .map((item) => ({ ...item, topicName: topic.name, topicCode: topic.code })));
  const googleTrendsUrl = getGoogleTrendsUrl(group?.googleTrendsUrl);
  const datasetFailed = dataset?.status === "failed";
  const partial = dataset?.status === "partial";
  const collectionCategories = snapshot?.coverage?.categories?.map((item) => typeof item === "string" ? item : item.id);
  const notIncluded = snapshot && collectionCategories && !collectionCategories.includes(selected.id);
  const emptyHeading = error ? "Snapshot unavailable"
    : notIncluded ? "Not included in this collection"
      : !snapshot ? "Awaiting first collection"
        : datasetFailed || group?.status === "failed" ? "Collection unavailable"
          : !dataset || dataset.status === "pending" ? "Awaiting this collection"
            : mode === "rising" ? `No rising phrases for ${group ? "this topic" : "these topics"} in the sample`
              : `No phrases returned for ${group ? "this topic" : "these topics"}`;
  const emptyDescription = error ? "The saved collection could not be loaded. Please reload the page."
    : !snapshot ? "Search phrases will appear here after the first collection."
      : notIncluded ? "No data was collected for this category."
        : datasetFailed || group?.status === "failed" ? "This source did not return a usable result."
          : "Google Trends may return fewer results for this location and period.";

  return (
    <section className={styles.preview} aria-labelledby={headingId}>
      <div className={styles.header}>
        <h3 className={styles.title} id={headingId}>What people searched for</h3>
        <span className={styles.previewLabel}>{snapshot ? "One-time collection" : "Layout preview"}</span>
      </div>
      <p className={styles.description}>
        Search phrases from Google Trends, with popularity and growth over the past seven days.
      </p>
      <p className={styles.area}>
        <span className={styles.areaLabel}>Search area</span>
        <strong>{areas[currentArea]}</strong>
      </p>
      {currentArea === "international" && countries.length > 0 && (
        <div className={styles.countryControl}>
          <label htmlFor={`${id}-country`}>Country</label>
          <div className={styles.selectWrapper}>
            <select id={`${id}-country`} value={countryCode} onChange={(event) => setCountry(event.target.value)}>
              {countries.map((item) => <option key={item.code} value={item.code}>{item.name || item.code}</option>)}
            </select>
          </div>
        </div>
      )}

      <div className={styles.categoryGrid} role="group" aria-label="Search demand categories">
        {categories.map((category) => {
          const categoryDataset = findDataset(snapshot, currentArea, countryCode, category.id);
          const count = categoryDataset && !["pending", "failed"].includes(categoryDataset.status)
            ? getPhrases(getGroups(categoryDataset, category.label), mode) : null;
          return (
          <button
            className={`${styles.card} ${styles[`category_${category.id}`]} ${selected.id === category.id ? styles.selectedCard : ""}`}
            key={category.id}
            type="button"
            aria-pressed={selected.id === category.id}
            aria-controls={panelId}
            aria-label={`${category.label}, ${count == null ? "not collected" : `${count} phrases in this sample`}`}
            onClick={() => onSelectCategory?.(category.id)}
          >
            <span className={styles.cardLabel}>{category.label}</span>
            <strong className={styles.cardValue} aria-hidden="true">{count ?? "—"}</strong>
            <span className={styles.cardMetric} aria-hidden="true">{count == null ? "Not collected" : "Phrases in sample"}</span>
          </button>
          );
        })}
      </div>

      <div
        className={`${styles.results} ${styles[`category_${selected.id}`]}`}
        id={panelId}
        role="region"
        aria-labelledby={tableHeadingId}
        aria-busy={!loaded}
      >
        <div className={styles.resultsHeader}>
          <h4 className={styles.resultsTitle} id={tableHeadingId}>{selected.label} search phrases</h4>
          <span className={styles.period}>{snapshot?.period?.label || "Past 7 days"}{partial ? " · Partial collection" : ""}</span>
        </div>
        <div className={styles.resultControls}>
          <div className={styles.modeControls} role="group" aria-label="Phrase ranking">
            {[["top", "Top searches"], ["rising", "Rising searches"]].map(([value, label]) => (
              <button key={value} type="button" aria-pressed={mode === value}
                className={mode === value ? styles.activeMode : ""} onClick={() => setMode(value)}>{label}</button>
            ))}
          </div>
          {groups.length > 1 && (
            <div className={styles.topicControl}>
              <label htmlFor={`${id}-topic`}>Topic within {selected.label}</label>
              <div className={styles.selectWrapper}>
                <select id={`${id}-topic`} value={String(group?.code ?? "")} onChange={(event) => setGroupCode(event.target.value)}>
                  <option value="">All topics</option>
                  {groups.map((item) => <option key={item.code} value={String(item.code)}>{item.name}</option>)}
                </select>
              </div>
            </div>
          )}
        </div>
        {groups.length > 0 && <p className={styles.sourceCategory}>
          {group ? <>Google Trends topic: <strong>{group.name}</strong></> : "All topics · grouped by source topic"}
          {googleTrendsUrl && <> · <a href={googleTrendsUrl} target="_blank" rel="noopener noreferrer">View on Google Trends</a></>}
        </p>}
        <table className={styles.table} aria-labelledby={tableHeadingId}>
          <colgroup>
            <col className={styles.phraseColumn} />
            <col className={styles.metricColumn} />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Search phrase</th>
              <th scope="col">{mode === "top" ? "Interest index" : "Growth"}</th>
            </tr>
          </thead>
          <tbody>
            {rows.length > 0 ? rows.map((item, index) => (
              <tr className={styles.phraseRow} key={`${item.topicCode}-${item.query}-${index}`}>
                <td>
                  <bdi>{item.query}</bdi>
                  {!group && <span className={styles.phraseTopic}>{item.topicName}</span>}
                </td>
                <td className={styles.metricValue}>{formatMetric(item, mode)}</td>
              </tr>
            )) : <tr>
              <td colSpan={2} className={styles.emptyCell}>
                <div className={styles.emptyState}>
                  <strong>{emptyHeading}</strong>
                  <span>{emptyDescription}</span>
                </div>
              </td>
            </tr>}
            {!snapshot && Array.from({ length: 5 }, (_, index) => (
              <tr className={styles.placeholderRow} key={index} aria-hidden="true">
                <td><span className={`${styles.placeholder} ${styles.phrasePlaceholder}`} /></td>
                <td><span className={`${styles.placeholder} ${styles.volumePlaceholder}`} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={styles.coverageNote}>
        Interest is relative to the leading phrase in each Google Trends topic (100). Scores are comparable only within the same topic, not across topics or countries. Growth compares the preceding period.
        {" "}These figures are not monthly search counts.
        {mode === "rising" && " Rising shows growth for the saved phrases of each topic; Breakout means growth of at least 5,000%."}
      </p>

      <dl className={styles.metadata}>
        <div>
          <dt>Collection date</dt>
          <dd>{snapshot?.collectedAt ? formatDate(snapshot.collectedAt) : "Not collected"}</dd>
        </div>
        <div>
          <dt>{snapshot ? "Source" : "Planned source"}</dt>
          <dd>{snapshot?.source || "Google Trends via DataForSEO"}</dd>
        </div>
      </dl>
      {currentArea === "international" && (
        <p className={styles.coverageNote}>A 20-country sample. Each country is shown separately; interest scores are not added together.</p>
      )}
    </section>
  );
}
