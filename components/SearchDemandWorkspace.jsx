"use client";

import { useId, useState } from "react";
import { useSearchDemand, newSinceLabel } from "./TrendsDemandPanel.jsx";
import { demandDatasets, demandForRubric, isQuestion, spikingTrends } from "../lib/trendSignals.js";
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

function csvCell(value) {
  let text = String(value ?? "");
  if (/^[\s]*[=+\-@\t\r]/u.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

function exportRows(rows, { mode, geo, snapshot, since }) {
  const records = [["Query", "Topic", "Topic code", "Rubric", "Geo", "Metric", "Value", "Label", "New since previous collection", "Previous collection", "Also trending", "Period", "Collected at", "Source"]];
  rows.forEach((row) => records.push([row.query, row.topic, row.topicCode, row.rubric, geo,
    mode === "rising" ? "Growth percent" : "Relative interest 0-100 within this topic",
    row.value ?? "", row.label || "", since && row.isNew ? "Yes" : "", snapshot.comparedWith || "", row.spikes.join("; "),
    snapshot.period?.label || "", row.collectedAt || snapshot.collectedAt, snapshot.source]));
  const blob = new Blob(["\uFEFF", records.map((record) => record.map(csvCell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `dataforseo-${geo.toLowerCase()}-${mode}-${snapshot.collectedAt.slice(0, 10)}.csv`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function SearchDemandWorkspace({ area, categoryId = "all", categoryLabel = "All", zoneTrends = [] }) {
  const demand = useSearchDemand(area);
  const [country, setCountry] = useState("US");
  const [mode, setMode] = useState("rising");
  const [query, setQuery] = useState("");
  const [onlyNew, setOnlyNew] = useState(false);
  const [questions, setQuestions] = useState(false);
  const id = useId().replace(/:/g, "");
  const snapshot = demand.snapshot;
  const international = area === "international";
  const countries = (snapshot?.coverage?.countries || []).map((entry) => typeof entry === "string" ? { code: entry, name: entry } : entry);
  const selectedCountry = countries.some(({ code }) => code === country) ? country : countries[0]?.code || "US";
  const geo = area === "new-york" ? "US-NY" : area === "california" ? "US-CA" : international ? selectedCountry : "US";
  const datasets = demandDatasets(snapshot, area, selectedCountry);
  const groups = collectGroups(datasets, categoryId);
  const rows = rowsForMode(groups, mode, geo, zoneTrends, !international);
  const since = newSinceLabel(snapshot?.comparedWith, snapshot?.collectedAt);
  const newCount = since ? rows.filter((row) => row.isNew).length : 0;
  const questionCount = rows.filter((row) => isQuestion(row.query)).length;
  const needle = normalize(query);
  const filtered = rows.filter((row) => (!needle || normalize(`${row.query} ${row.topic} ${row.rubric}`).includes(needle))
    && (!onlyNew || !since || row.isNew) && (!questions || isQuestion(row.query)));
  const failed = groups.filter(({ status }) => status === "failed");
  const collected = validDate(snapshot?.collectedAt) ? dateFormat.format(new Date(snapshot.collectedAt)) : null;
  const historical = collected && Date.now() - Date.parse(snapshot.collectedAt) > 24 * 60 * 60 * 1000;

  return <section className={styles.workspace} aria-label="DataForSEO search demand" aria-busy={demand.loading} data-search-demand-workspace="">
    <header className={styles.heading}>
      <div>
        <h3>Search demand <span>DataForSEO</span></h3>
        <p className={styles.meta}>{categoryLabel} · {snapshot?.period?.label || "Past 7 days"}{collected && <> · Collected <time dateTime={snapshot.collectedAt}>{collected}</time></>}</p>
      </div>
      <button className={styles.button} type="button" disabled={!filtered.length || !snapshot}
        onClick={(event) => { event.stopPropagation(); exportRows(filtered, { mode, geo, snapshot, since }); }}>Export CSV</button>
    </header>
    {demand.loading ? <p className={styles.notice} role="status">Loading DataForSEO…</p>
      : !snapshot ? <p className={styles.notice} role="status">DataForSEO data is temporarily unavailable.</p>
      : <>
        {historical && <p className={styles.warning} role="status">Historical snapshot · more than 24 hours old. Collected {collected}.</p>}
        <div className={styles.toolbar}>
          <div className={styles.modes} role="group" aria-label="DataForSEO query ranking">
            <button type="button" aria-pressed={mode === "rising"} onClick={(event) => { event.stopPropagation(); setMode("rising"); }}>Rising</button>
            <button type="button" aria-pressed={mode === "top"} onClick={(event) => { event.stopPropagation(); setMode("top"); }}>Top searches</button>
          </div>
          {international && countries.length > 0 && <label className={styles.country} htmlFor={`${id}-country`}>Country
            <select id={`${id}-country`} value={selectedCountry} onClick={(event) => event.stopPropagation()}
              onChange={(event) => { event.stopPropagation(); setCountry(event.target.value); }}>
              {countries.map(({ code, name }) => <option key={code} value={code}>{name || code}</option>)}
            </select>
          </label>}
        </div>
        <p className={styles.context}>{mode === "rising" ? "Growth versus the previous period, highest first." : "Relative interest within each topic. Topics keep their source order."}</p>
        <div className={styles.filters}>
          <label className={styles.search} htmlFor={`${id}-search`}><span>Find a query or topic</span>
            <input id={`${id}-search`} type="search" value={query} placeholder="Search queries…" onClick={(event) => event.stopPropagation()}
              onChange={(event) => setQuery(event.target.value)} />
          </label>
          <label className={styles.check}><input type="checkbox" checked={Boolean(since && onlyNew)} disabled={!since}
            title={since ? `Absent from the previous collection ${since}` : "Available after two comparable collections"}
            onClick={(event) => event.stopPropagation()} onChange={(event) => setOnlyNew(event.target.checked)} />Only new{since && <span>{newCount}</span>}</label>
          <label className={styles.check}><input type="checkbox" checked={questions}
            onClick={(event) => event.stopPropagation()} onChange={(event) => setQuestions(event.target.checked)} />Questions & needs <span>{questionCount}</span></label>
        </div>
        <div className={styles.resultLine}><p role="status">{filtered.length} of {rows.length} queries{since && <> · New {since}</>}</p>
          {(query || onlyNew || questions) && <button className={styles.reset} type="button" onClick={(event) => { event.stopPropagation(); setQuery(""); setOnlyNew(false); setQuestions(false); }}>Clear filters</button>}
        </div>
        {failed.length > 0 && <p className={styles.warning} role="status">Partial collection · unavailable topics: {failed.map(({ name }) => name).join(", ")}.</p>}
        {!groups.length ? <p className={styles.notice}>No collection for this category and area yet.</p>
          : !rows.length ? <p className={styles.notice}>No {mode === "rising" ? "rising" : "top"} queries returned for this category and area.</p>
          : !filtered.length ? <p className={styles.notice}>No queries match these filters.</p>
          : <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="DataForSEO queries">
            <table className={styles.table}>
              <thead><tr><th scope="col">Search query</th><th scope="col">Topic</th><th scope="col" className={styles.metric}
                title={mode === "rising" ? "Percentage growth versus the previous period. Breakout is retained as reported." : "Google Trends interest index, 0–100 relative to the top phrase of the same topic, area and period; not search volume."}>{mode === "rising" ? "Growth" : "Interest"}</th><th scope="col">Signals</th></tr></thead>
              <tbody>{filtered.map((row) => <tr key={row.key}>
                <td><a href={exploreUrl(row, geo, snapshot.period?.timeRange)} target="_blank" rel="noopener noreferrer"
                  title={`Explore ${row.query} on Google Trends`} onClick={(event) => event.stopPropagation()}>{row.query}</a></td>
                <td className={styles.topic}>{row.topic}<span>{row.rubric}</span></td>
                <td className={styles.metric}>{metricValue(row, mode)}</td>
                <td className={styles.signals}>{since && row.isNew && <span className={styles.new} title={`Absent from the previous comparable collection ${since}`}>New</span>}
                  {row.spikes.length > 0 && <span className={styles.trending} title={`Also in Google Trending now: ${row.spikes.join(", ")}`}>Also trending</span>}
                  {!(since && row.isNew) && !row.spikes.length && <span className={styles.dash}>—</span>}</td>
              </tr>)}</tbody>
            </table>
          </div>}
        <p className={styles.footnote}>Google Trends related queries via DataForSEO · {mode === "top" ? "Interest is a topic-specific index, not search volume." : "Breakout is shown as reported by the source."}</p>
      </>}
  </section>;
}
