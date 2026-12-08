"use client";

import { useId, useState } from "react";
import { useSearchDemand } from "./TrendsDemandPanel.jsx";
import { demandDatasets, demandForRubric, spikingTrends } from "../lib/trendSignals.js";
import styles from "./SearchDemandWorkspace.module.css";

const RUBRICS = [
  ["news", "News"], ["finance", "Finance"], ["tech", "Tech"],
  ["lifestyle", "Lifestyle"], ["entertainment", "Entertainment"], ["sports", "Sports"]
];
const numberFormat = new Intl.NumberFormat("en-US");
const dateFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short"
});
const normalize = (value) => String(value || "").normalize("NFKC").toLocaleLowerCase("en-US").trim();
const validDate = (value) => Number.isFinite(Date.parse(value));

function collectGroups(datasets, categoryId) {
  const rubrics = categoryId === "all" ? RUBRICS : RUBRICS.filter(([id]) => id === categoryId);
  return rubrics.flatMap(([id, label]) => (demandForRubric(datasets, id) || []).map((group) => ({
    ...group, rubric: label, rubricId: id
  })));
}

function rowsForMode(groups, mode, geo, zoneTrends, canCompareTrends) {
  const seen = new Set();
  const rows = [];
  for (const group of groups) {
    for (const [sourceIndex, item] of (mode === "rising" ? group.rising : group.everyday).entries()) {
      const key = `${geo}|${group.code}|${normalize(item.query)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ ...item, key, topic: group.name, topicCode: group.code, rubric: group.rubric,
        collectedAt: group.collectedAt, sourceIndex,
        spikes: canCompareTrends ? [...new Set(spikingTrends(item.query, zoneTrends))] : [] });
    }
  }
  if (mode === "rising") rows.sort((a, b) => {
    const breakout = (row) => /breakout/i.test(row.label || "") ? 1 : 0;
    return breakout(b) - breakout(a) || (Number.isFinite(b.value) ? b.value : -Infinity) - (Number.isFinite(a.value) ? a.value : -Infinity)
      || a.topic.localeCompare(b.topic) || a.sourceIndex - b.sourceIndex;
  });
  // Top remains in topic/source order: its index cannot rank different topics.
  return rows;
}

function metricValue(row, mode) {
  if (row.label) return row.label;
  return mode === "rising" ? `${row.value > 0 ? "+" : ""}${numberFormat.format(row.value)}%` : `${numberFormat.format(row.value)}/100`;
}

function exploreUrl(row, geo, period) {
  const params = new URLSearchParams({ hl: "en", cat: String(row.topicCode), geo, q: row.query });
  if (period === "past_7_days") params.set("date", "now 7-d");
  else if (period === "past_24_hours") params.set("date", "now 1-d");
  return `https://trends.google.com/trends/explore?${params}`;
}

export default function SearchDemandWorkspace({ area, categoryId = "all", categoryLabel = "All", zoneTrends = [], mode = "rising" }) {
  const demand = useSearchDemand(area);
  const [country, setCountry] = useState("US");
  const id = useId().replace(/:/g, "");
  const snapshot = demand.snapshot;
  const international = area === "international";
  const countries = (snapshot?.coverage?.countries || []).map((entry) => typeof entry === "string" ? { code: entry, name: entry } : entry);
  const selectedCountry = countries.some(({ code }) => code === country) ? country : countries[0]?.code || "US";
  const geo = area === "new-york" ? "US-NY" : area === "california" ? "US-CA" : international ? selectedCountry : "US";
  const datasets = demandDatasets(snapshot, area, selectedCountry);
  const groups = collectGroups(datasets, categoryId);
  const rows = rowsForMode(groups, mode, geo, zoneTrends, !international);
  const failed = groups.filter(({ status }) => status === "failed");
  const collected = validDate(snapshot?.collectedAt) ? dateFormat.format(new Date(snapshot.collectedAt)) : null;
  const historical = collected && Date.now() - Date.parse(snapshot.collectedAt) > 24 * 60 * 60 * 1000;
  // Changing the edition or filters starts a fresh, compact list.
  const listScope = [area, categoryId, mode, geo, snapshot?.collectedAt].join("|");

  return <section className={styles.workspace} aria-label={mode === "top" ? "Top keywords" : "DataForSEO search demand"} aria-busy={demand.loading} data-search-demand-workspace="">
    <p className={styles.meta} title="Google Trends via DataForSEO">
      {snapshot?.period?.label || "Past 7 days"}{collected && <> · Updated <time dateTime={snapshot.collectedAt}>{collected}</time></>}
    </p>
    {demand.loading ? <p className={styles.notice} role="status">Loading keywords…</p>
      : !snapshot ? <p className={styles.notice} role="status">Keywords are temporarily unavailable.</p>
      : <>
        {historical && <p className={styles.warning} role="status">The latest available collection is more than 24 hours old.</p>}
        {international && countries.length > 0 && <label className={styles.country} htmlFor={`${id}-country`}>Country
          <select id={`${id}-country`} value={selectedCountry} onClick={(event) => event.stopPropagation()}
            onChange={(event) => { event.stopPropagation(); setCountry(event.target.value); }}>
            {countries.map(({ code, name }) => <option key={code} value={code}>{name || code}</option>)}
          </select>
        </label>}
        <p className={styles.context}>{mode === "rising" ? "Growth compared with the previous period." : "Interest within each topic, on a scale of 0–100."}</p>
        {failed.length > 0 && <p className={styles.warning} role="status">Unavailable topics: {failed.map(({ name }) => name).join(", ")}.</p>}
        {!groups.length ? <p className={styles.notice}>No collection for this category and area yet.</p>
          : !rows.length ? <p className={styles.notice}>No keywords for this category and area.</p>
          : <KeywordTable key={listScope} rows={rows} mode={mode} geo={geo} period={snapshot.period?.timeRange}
              showTopics={categoryId === "all" || groups.length > 1} categoryLabel={categoryLabel} />}
      </>}
  </section>;
}

function KeywordTable({ rows, mode, geo, period, showTopics, categoryLabel }) {
  const [limit, setLimit] = useState(20);
  const visible = rows.slice(0, limit);
  const remaining = rows.length - visible.length;
  return <>
    <div className={styles.tableWrap}>
      <table className={styles.table} aria-label={`${categoryLabel} ${mode === "top" ? "top keywords" : "rising keywords"}`}>
        <thead><tr><th scope="col">Keyword</th><th scope="col" className={styles.metric}
          title={mode === "rising" ? "Growth versus the previous period. Breakout is shown as reported." : "Relative interest for the same topic, area and period. This index is not search volume."}>
          {mode === "rising" ? "Growth" : "Interest"}
        </th></tr></thead>
        <tbody>{visible.map((row) => <tr key={row.key}>
          <td><a href={exploreUrl(row, geo, period)} target="_blank" rel="noopener noreferrer"
            title={`Explore ${row.query} on Google Trends`} onClick={(event) => event.stopPropagation()}>{row.query}</a>
            {showTopics && <span className={styles.topic}>{row.topic}</span>}
          </td>
          <td className={styles.metric}>{metricValue(row, mode)}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <div className={styles.listFooter}>
      <span role="status">{visible.length} of {rows.length} keywords</span>
      {remaining > 0 && <button className={styles.more} type="button"
        onClick={(event) => { event.stopPropagation(); setLimit((value) => value + 20); }}>
        Show {Math.min(20, remaining)} more
      </button>}
    </div>
  </>;
}
