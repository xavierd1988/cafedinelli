"use client";

import { useState } from "react";
import styles from "./GoogleNewsLiveFeed.module.css";

function formatTime(value) {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short"
  }).format(date) : null;
}

export default function GoogleNewsLiveFeed({ categoryId = "all", area = "us", trial }) {
  const [expanded, setExpanded] = useState(false);
  const feed = trial?.newsFeeds?.[area];
  const category = feed?.categories?.find(({ id }) => id === categoryId);
  if (!category) return null;
  if (!category.items?.length) return <section className={styles.feed} aria-label={`${category.label} Google News headlines`}>
    <header className={styles.header}><h3>Latest headlines · {category.label}</h3><span>{feed.label}</span></header>
    <p className={styles.updated} role="status">{category.unavailable
      ? "Google News is temporarily unavailable for this category. The next scheduled collection will try again."
      : "No recent headlines are available for this category."}</p>
  </section>;
  const items = category.items.slice(0, expanded ? 50 : 5);
  return <section className={styles.feed} aria-label={`${category.label} Google News headlines`}>
    <header className={styles.header}>
      <h3>Latest headlines · {category.label}</h3>
      <span>{feed.label}</span>
    </header>
    <p className={styles.updated}>News collected {formatTime(category.collectedAt) || "at an unknown time"}.
      {" "}Publication times are shown below. News coverage is separate from the Google search ranking.
      {category.unavailable && <strong> The latest refresh failed; these are the last available headlines.</strong>}
    </p>
    <ul className={styles.items}>
      {items.filter(({ link }) => /^https:\/\//i.test(link)).map((item) => <li key={item.link}>
        <a href={item.link} target="_blank" rel="noopener noreferrer" onClick={(event) => event.stopPropagation()}>{item.title}</a>
        <div>{item.source || "Publisher"}{formatTime(item.pubDate) && <> · <time dateTime={item.pubDate}>{formatTime(item.pubDate)}</time></>}</div>
      </li>)}
    </ul>
    {category.items.length > 5 && <button type="button" className={styles.more}
      onClick={(event) => { event.stopPropagation(); setExpanded(!expanded); }}>
      {expanded ? "Show fewer headlines" : `Show ${Math.min(category.items.length, 50)} headlines`}
    </button>}
  </section>;
}
