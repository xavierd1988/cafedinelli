"use client";

// DataForSEO column of the Trends desk: what people search in this rubric and
// zone (Rising and Everyday), with each phrase linked to the Trending now
// spikes it matches. Reads the static snapshot once per page; see
// docs/search-demand.md and docs/trends-desk.md.
import { useEffect, useState } from "react";
import { validateSearchDemandSnapshot } from "../lib/searchDemand.js";
import { demandForRubric, spikingTrends } from "../lib/trendSignals.js";
import styles from "./GoogleTrendsCategories.module.css";

// The scheduled collection (twice a day); before the first one, the static
// 2026-12-05 test file.
export const SEARCH_DEMAND_URL = "/api/search-demand";
export const SEARCH_DEMAND_FALLBACK_URL = "/data/search-demand-snapshot.json";
const numberFormat = new Intl.NumberFormat("en-US");
const dateFormat = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const requests = new Map();

const valid = (snapshot) => snapshot && validateSearchDemandSnapshot(snapshot).length === 0 ? snapshot : null;
async function readJson(fetchImpl, url) {
  try {
    const response = await fetchImpl(url);
    return response?.ok ? await response.json() : null;
  } catch { return null; }
}

// One request per area and page: only that area's datasets are downloaded.
export function loadSearchDemand(area, fetchImpl = globalThis.fetch) {
  if (!requests.has(area)) {
    requests.set(area, (async () => valid((await readJson(fetchImpl, `${SEARCH_DEMAND_URL}?area=${encodeURIComponent(area)}`))?.snapshot)
      || valid(await readJson(fetchImpl, SEARCH_DEMAND_FALLBACK_URL)))()
      .then((snapshot) => { if (!snapshot) requests.delete(area); return snapshot; }));
  }
  return requests.get(area);
}

export function useSearchDemand(area) {
  const [state, setState] = useState({ area: null, snapshot: null, loading: true });
  useEffect(() => {
    let live = true;
    loadSearchDemand(area).then((snapshot) => { if (live) setState({ area, snapshot, loading: false }); });
    return () => { live = false; };
  }, [area]);
  return state.area === area ? state : { area, snapshot: null, loading: true };
}

const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
const hourFormat = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" });

// "since this morning" / "since last night" / "since Dec 6, 7:05 PM": the
// collection the "New" phrases are compared with (New York time).
export function newSinceLabel(comparedWith, collectedAt) {
  const before = Date.parse(comparedWith);
  const now = Date.parse(collectedAt);
  if (!Number.isFinite(before) || !Number.isFinite(now)) return null;
  const hour = Number(hourFormat.format(new Date(before))) % 24;
  const day = (time) => dayFormat.format(new Date(time));
  if (day(before) === day(now) && hour < 12) return "since this morning";
  if (day(before) === day(now - 24 * 60 * 60 * 1000) && hour >= 17) return "since last night";
  return `since ${dateFormat.format(new Date(before))}`;
}

function risingValue(row) {
  return row.label || `+${numberFormat.format(row.value)}%`;
}

export default function TrendsDemandPanel({ rubricId, rubricLabel, demand, datasets, zoneTrends, international, country, onCountryChange }) {
  const groups = demand.snapshot ? demandForRubric(datasets, rubricId) : [];
  const rising = [];
  const seen = new Set();
  for (const group of groups || []) for (const row of group.rising) {
    const key = row.query.toLocaleLowerCase("en-US");
    if (!seen.has(key)) { seen.add(key); rising.push({ ...row, topic: group.name }); }
  }
  const everydayGroups = (groups || []).filter((group) => group.everyday.length);
  const failed = (groups || []).filter((group) => group.status === "failed").map(({ name }) => name);
  const countries = demand.snapshot?.coverage?.countries || [];
  const collectedAt = Date.parse(demand.snapshot?.collectedAt);
  const since = newSinceLabel(demand.snapshot?.comparedWith, demand.snapshot?.collectedAt);
  const newCount = since ? new Set([...rising, ...everydayGroups.flatMap((group) => group.everyday)]
    .filter((row) => row.isNew).map((row) => row.query.toLocaleLowerCase("en-US"))).size : 0;
  const newBadge = (row) => since && row.isNew
    ? <span className={`${styles.signal} ${styles.signal_new}`} title={`Not in the previous collection: new ${since}`}>New</span> : null;

  return (
    <aside className={styles.demand} aria-label={`${rubricLabel}: what people search, from DataForSEO`}>
      <p className={styles.columnLabel}>Demand · DataForSEO</p>
      {demand.loading ? <p className={styles.demandNote}>Loading DataForSEO…</p>
        : !demand.snapshot ? <p className={styles.demandNote}>DataForSEO data is unavailable right now.</p>
        : groups === null ? <p className={styles.demandNote}>Not collected by DataForSEO yet for this rubric. It appears with the next scheduled collection.</p>
        : <>
          <p className={styles.demandMeta}>
            {Number.isFinite(collectedAt) ? `Collected ${dateFormat.format(new Date(collectedAt))}` : "Collection date unknown"}
            {" · "}{demand.snapshot.period?.label || "Past 7 days"}
            {since && <> · <strong className={styles.newCount}>{newCount} new {since}</strong></>}
          </p>
          {international && countries.length > 0 && <label className={styles.countryPicker}>
            <span>Country</span>
            <select value={country} onChange={(event) => { event.stopPropagation(); onCountryChange(event.target.value); }}
              onClick={(event) => event.stopPropagation()}>
              {countries.map((item) => <option key={item.code} value={item.code}>{item.name}</option>)}
            </select>
          </label>}
          {rising.length > 0 && <div className={styles.demandGroup}>
            <p className={styles.demandTitle}>Rising · growing in this rubric</p>
            <ul className={styles.demandList}>
              {rising.map((row) => {
                const spikes = spikingTrends(row.query, zoneTrends);
                // Over 7 days "rising" includes stories from earlier in the
                // week: "Ahead of everyone" is kept for phrases that are new
                // since the previous collection and not spiking yet.
                const ahead = !spikes.length && since && row.isNew;
                return <li key={`${row.topic}-${row.query}`} className={styles.risingRow}>
                  <span className={styles.demandPhrase}>
                    <span>{row.query}</span>
                    {spikes.length > 0 && <span className={`${styles.signal} ${styles.signal_confirmed}`}
                      title={`Also spiking in Trending now: ${spikes.join(", ")}`}>Confirmed</span>}
                    {ahead && <span className={`${styles.signal} ${styles.signal_ahead}`}
                      title={`New ${since}, no Trending now spike in this area yet`}>Ahead of everyone</span>}
                    {!ahead && newBadge(row)}
                    {(groups || []).length > 1 && <span className={styles.demandTopic}>{row.topic}</span>}
                  </span>
                  <span className={styles.risingValue}>{risingValue(row)}</span>
                </li>;
              })}
            </ul>
          </div>}
          {everydayGroups.map((group) => <div key={group.code} className={styles.demandGroup}>
            <p className={styles.demandTitle}>Everyday · {group.name}</p>
            <ul className={styles.demandList}>
              {group.everyday.map((row) => {
                const spikes = spikingTrends(row.query, zoneTrends);
                const score = Math.max(0, Math.min(100, Number(row.value) || 0));
                return <li key={row.query} className={styles.everydayRow}>
                  <span className={spikes.length ? styles.everydayMatched : styles.demandPhrase}
                    title={spikes.length ? `Spiking in Trending now: ${spikes.join(", ")}` : undefined}>
                    {row.query}{spikes.length > 0 && <span className={styles.spikingMark}> ↔ spiking</span>}
                    {newBadge(row) && <> {newBadge(row)}</>}
                  </span>
                  <span className={styles.scoreBar} aria-hidden="true"><span style={{ width: `${score}%` }} /></span>
                  <span className={styles.score}>{row.label || numberFormat.format(row.value)}</span>
                </li>;
              })}
            </ul>
          </div>)}
          {!rising.length && !everydayGroups.length && <p className={styles.demandNote}>No DataForSEO phrases for this rubric in this area.</p>}
          {failed.length > 0 && <p className={styles.demandNote}>Not collected this time: {failed.join(", ")}.</p>}
          <p className={styles.demandNote}>Everyday score 0–100: interest relative to the top phrase of the same topic, area and period. Rising: growth versus the previous period.{since && " New: not in the previous collection."}</p>
        </>}
    </aside>
  );
}
