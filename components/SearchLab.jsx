"use client";

// Two containers under the Trends desk (docs/search-lab.md): "Questions people
// type" and "Emerging searches". Open for good since December 26, 2026 (owner);
// a visitor can still fold them. Nothing here starts a paid collection.
import { useEffect, useState } from "react";
import { searchLabExploreUrl, searchLabGoogleUrl, SEARCH_LAB_STAGES } from "../lib/searchLab.js";
import styles from "./SearchLab.module.css";

const numberFormat = new Intl.NumberFormat("en-US");
const dateFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short"
});
const stageLabel = Object.fromEntries(SEARCH_LAB_STAGES.map(({ id, label }) => [id, label]));
const stageDescription = Object.fromEntries(SEARCH_LAB_STAGES.map(({ id, description }) => [id, description]));
const stop = (event) => event.stopPropagation();

function useLabSnapshot(view, open) {
  const [state, setState] = useState({ loading: false, snapshot: null, error: false, loaded: false });
  useEffect(() => {
    if (!open || state.loaded) return;
    let cancelled = false;
    setState((value) => ({ ...value, loading: true }));
    fetch(`/api/search-lab?view=${view}`, { cache: "no-store" })
      .then((response) => response.ok ? response.json() : Promise.reject(new Error(String(response.status))))
      .then((json) => { if (!cancelled) setState({ loading: false, snapshot: json?.snapshot || null, error: false, loaded: true }); })
      .catch(() => { if (!cancelled) setState({ loading: false, snapshot: null, error: true, loaded: true }); });
    return () => { cancelled = true; };
  }, [view, open, state.loaded]);
  return state;
}

function Meta({ snapshot, children }) {
  const collected = Number.isFinite(Date.parse(snapshot?.collectedAt)) ? dateFormat.format(new Date(snapshot.collectedAt)) : null;
  const old = collected && Date.now() - Date.parse(snapshot.collectedAt) > 24 * 3600e3;
  return <>
    <p className={styles.meta}>United States · Google autocomplete via DataForSEO{collected && <> · Updated <time dateTime={snapshot.collectedAt}>{collected}</time></>}{children}</p>
    {old && <p className={styles.warning} role="status">The latest collection is more than 24 hours old.</p>}
    {snapshot && !snapshot.baselineReady && <p className={styles.note}>Building the baseline: “New” marks start after {snapshot.baselineRemaining} more
      collection{snapshot.baselineRemaining === 1 ? "" : "s"}. Until then every search is new to the system.</p>}
    {snapshot?.coverage?.failed > 0 && <p className={styles.warning} role="status">{snapshot.coverage.failed} of {snapshot.coverage.requested} requests failed in this collection.</p>}
  </>;
}

function LabBox({ title, summary, children, open, onToggle }) {
  return <details className={styles.box} open={open} onToggle={(event) => onToggle(event.currentTarget.open)} onClick={stop} onPointerDown={stop}>
    <summary className={styles.summary}>
      <span className={styles.boxTitle}>{title}</span>
      <span className={styles.summaryText}>{summary}</span>
    </summary>
    <div className={styles.body} tabIndex={0} role="region" aria-label={title}>{children}</div>
  </details>;
}

function Status({ state, empty }) {
  if (state.loading) return <p className={styles.notice} role="status">Loading…</p>;
  if (state.error) return <p className={styles.notice} role="status">Temporarily unavailable.</p>;
  if (!state.snapshot) return <p className={styles.notice} role="status">{empty}</p>;
  return null;
}

function QuestionGroup({ group }) {
  const [limit, setLimit] = useState(6);
  const visible = group.phrases.slice(0, limit);
  const fresh = group.phrases.filter(({ isNew }) => isNew).length;
  return <section className={styles.group}>
    <h4 className={styles.groupTitle}>{group.seed}…<span>{numberFormat.format(group.phrases.length)}{fresh > 0 && <> · <b>{fresh} new</b></>}</span></h4>
    {group.phrases.length ? <ul className={styles.phraseList}>{visible.map(({ phrase, isNew }) => <li key={phrase}>
      <a href={searchLabGoogleUrl(phrase)} target="_blank" rel="noopener noreferrer">{phrase}</a>
      {isNew && <span className={styles.new}>New</span>}
    </li>)}</ul> : <p className={styles.empty}>No suggestion{group.failed ? " (requests failed)" : ""}.</p>}
    {group.phrases.length > limit && <button type="button" className={styles.more} onClick={() => setLimit((value) => value + 30)}>
      Show {Math.min(30, group.phrases.length - limit)} more</button>}
  </section>;
}

export function QuestionsLab() {
  const [open, setOpen] = useState(true);
  const state = useLabSnapshot("questions", open);
  const snapshot = state.snapshot;
  return <LabBox title="Questions people type" summary="Exact questions Google completes, United States" open={open} onToggle={setOpen}>
    <Status state={state} empty="The first collection has not finished yet. It runs at 7 AM, 4 PM and 7 PM New York time." />
    {snapshot && <>
      <Meta snapshot={snapshot}> · {numberFormat.format(snapshot.phrases)} phrases{snapshot.baselineReady && <> · {numberFormat.format(snapshot.newPhrases)} new in the last 24 hours</>}</Meta>
      <p className={styles.context}>Each start is typed alone, then followed by every letter a–z. Questions first seen in the last 24 hours are marked New and come first in each group; click one to see Google’s results.</p>
      <div className={styles.groups}>{snapshot.groups.map((group) => <QuestionGroup key={group.seed} group={group} />)}</div>
    </>}
  </LabBox>;
}

function Sparkline({ curve }) {
  const points = (curve || []).map((value, index) => ({ value, index })).filter(({ value }) => Number.isFinite(value));
  if (points.length < 2) return null;
  const width = 84, height = 22, last = (curve.length - 1) || 1;
  const path = points.map(({ value, index }) => `${(index / last * width).toFixed(1)},${(height - 1 - value / 100 * (height - 2)).toFixed(1)}`).join(" ");
  return <svg className={styles.spark} viewBox={`0 0 ${width} ${height}`} width={width} height={height} aria-hidden="true">
    <polyline points={path} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
  </svg>;
}

function relative(at) {
  const time = Date.parse(at);
  if (!Number.isFinite(time)) return "—";
  const hours = Math.max(0, Math.round((Date.now() - time) / 3600e3));
  return hours < 1 ? "just now" : hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

function TermRow({ row }) {
  const [expanded, setExpanded] = useState(false);
  const phrases = expanded ? row.phrases : row.phrases.slice(0, 3);
  const delta = Number.isFinite(row.delta) && row.delta !== 0 ? `${row.delta > 0 ? "+" : ""}${row.delta}` : null;
  return <li className={styles.term}>
    <div className={styles.termMain}>
      <span className={`${styles.stage} ${styles[`stage_${row.stage}`] || ""}`} title={stageDescription[row.stage]}>{stageLabel[row.stage]}</span>{" "}
      <a className={styles.termName} href={searchLabExploreUrl(row.term)} target="_blank" rel="noopener noreferrer" title={`“${row.term}” on Google Trends, past 7 days`}>{row.term}</a>
      <ul className={styles.termPhrases}>{phrases.map(({ phrase, isNew }) => <li key={phrase}>
        <a href={searchLabGoogleUrl(phrase)} target="_blank" rel="noopener noreferrer">{phrase}</a>{isNew && <span className={styles.new}>New</span>}
      </li>)}</ul>
      {row.phrases.length > 3 && <button type="button" className={styles.link} onClick={() => setExpanded((value) => !value)}>
        {expanded ? "Fewer phrases" : `${row.phrases.length - 3} more phrase${row.phrases.length - 3 === 1 ? "" : "s"}`}</button>}
    </div>
    <dl className={styles.numbers}>
      <div><dt>Phrases</dt><dd>{row.count}{delta && <span className={row.delta > 0 ? styles.up : styles.down}> {delta}</span>}</dd></div>
      <div><dt>Starts</dt><dd>{row.seeds}</dd></div>
      <div><dt>First seen</dt><dd>{row.firstSeenSweep <= 1 ? "since start" : relative(row.firstSeenAt)}</dd></div>
      <div className={styles.trends}><dt>Google Trends 7 d</dt><dd>{row.trends
        ? <><Sparkline curve={row.trends.curve} /><span>{row.trends.label}</span></> : "—"}</dd></div>
    </dl>
  </li>;
}

export function EmergingLab() {
  const [open, setOpen] = useState(true);
  const [limit, setLimit] = useState(10);
  const state = useLabSnapshot("emerging", open);
  const snapshot = state.snapshot;
  const rows = snapshot?.terms || [];
  const byStage = snapshot?.totals?.byStage || {};
  return <LabBox title="Emerging searches" summary="New words and fast-growing variants in what people type" open={open} onToggle={setOpen}>
    <Status state={state} empty="The first collection has not finished yet. It runs at 7 AM, 4 PM and 7 PM New York time." />
    {snapshot && <>
      <Meta snapshot={snapshot}> · {numberFormat.format(snapshot.totals?.phrases || 0)} phrases analysed</Meta>
      <p className={styles.context}>Each word or name found in what people type, with how many different phrases contain it now, the change since the previous collection,
        how many different starts lead to it, and when it was first seen. A real trend spreads into more and more variants; a one-off news item stays in one or two.
        The top {snapshot.confirmation?.requested || 15} also get their Google Trends curve for the past 7 days{snapshot.confirmation?.status === "pending" ? " (arriving within the hour)" : ""}.</p>
      <ul className={styles.legend}>{SEARCH_LAB_STAGES.filter(({ id }) => byStage[id]).map(({ id, label, description }) =>
        <li key={id} title={description}><span className={`${styles.stage} ${styles[`stage_${id}`] || ""}`}>{label}</span> {numberFormat.format(byStage[id])}</li>)}</ul>
      {rows.length ? <ol className={styles.terms}>{rows.slice(0, limit).map((row) => <TermRow key={row.term} row={row} />)}</ol>
        : <p className={styles.empty}>No term with at least two phrases yet.</p>}
      <div className={styles.footer}>
        <span role="status">{Math.min(limit, rows.length)} of {numberFormat.format(rows.length)} terms shown{(snapshot.totals?.byStage?.steady || 0) > 200 ? " (the 200 largest steady ones included)" : ""}</span>
        {rows.length > limit && <button type="button" className={styles.more} onClick={() => setLimit((value) => value + 25)}>Show {Math.min(25, rows.length - limit)} more</button>}
      </div>
    </>}
  </LabBox>;
}

// Left out of the page until the server confirms a recent collection.
export default function SearchLab() {
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/search-lab?view=fresh", { cache: "no-store" })
      .then((response) => response.ok ? response.json() : null)
      .then((json) => { if (!cancelled) setFresh(json?.fresh === true); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);
  if (!fresh) return null;
  return <div className={styles.lab} data-search-lab="">
    <QuestionsLab />
    <EmergingLab />
  </div>;
}
