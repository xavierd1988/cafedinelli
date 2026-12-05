"use client";

import { useId } from "react";
import styles from "./SearchDemandPreview.module.css";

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

export default function SearchDemandPreview({ area = "us", categoryId = "news", onSelectCategory }) {
  const id = useId();
  const selected = categories.find((category) => category.id === categoryId) || categories[0];
  const currentArea = Object.hasOwn(areas, area) ? area : "us";
  const panelId = `${id}-results`;
  const headingId = `${id}-heading`;
  const tableHeadingId = `${id}-table-heading`;
  const localArea = currentArea === "new-york" || currentArea === "california";

  return (
    <section className={styles.preview} aria-labelledby={headingId}>
      <div className={styles.header}>
        <h3 className={styles.title} id={headingId}>Monthly search estimates</h3>
        <span className={styles.previewLabel}>Layout preview</span>
      </div>
      <p className={styles.description}>
        Monthly search estimates, separate from the past 24 hours shown in Trending now.
      </p>
      <p className={styles.area}>
        <span className={styles.areaLabel}>Search area</span>
        <strong>{areas[currentArea]}</strong>
      </p>

      <div className={styles.categoryGrid} role="group" aria-label="Search demand categories">
        {categories.map((category) => (
          <button
            className={`${styles.card} ${styles[`category_${category.id}`]} ${selected.id === category.id ? styles.selectedCard : ""}`}
            key={category.id}
            type="button"
            aria-pressed={selected.id === category.id}
            aria-controls={panelId}
            aria-label={`${category.label}, expressions not collected`}
            onClick={() => onSelectCategory?.(category.id)}
          >
            <span className={styles.cardLabel}>{category.label}</span>
            <strong className={styles.cardValue} aria-hidden="true">—</strong>
            <span className={styles.cardMetric} aria-hidden="true">Expressions</span>
          </button>
        ))}
      </div>

      <div
        className={`${styles.results} ${styles[`category_${selected.id}`]}`}
        id={panelId}
        role="region"
        aria-labelledby={tableHeadingId}
      >
        <div className={styles.resultsHeader}>
          <h4 className={styles.resultsTitle} id={tableHeadingId}>{selected.label} search phrases</h4>
          <span className={styles.period}>Monthly estimates</span>
        </div>
        <table className={styles.table} aria-labelledby={tableHeadingId}>
          <colgroup>
            <col className={styles.phraseColumn} />
            <col className={styles.volumeColumn} />
            <col className={styles.trendColumn} />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Search phrase</th>
              <th scope="col">Monthly searches</th>
              <th scope="col">12-month trend</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td colSpan={3} className={styles.emptyCell}>
                <div className={styles.emptyState}>
                  <strong>Awaiting first collection</strong>
                  <span>Search phrases and estimates will appear here.</span>
                </div>
              </td>
            </tr>
            {Array.from({ length: 5 }, (_, index) => (
              <tr className={styles.placeholderRow} key={index} aria-hidden="true">
                <td><span className={`${styles.placeholder} ${styles.phrasePlaceholder}`} /></td>
                <td><span className={`${styles.placeholder} ${styles.volumePlaceholder}`} /></td>
                <td><span className={`${styles.placeholder} ${styles.trendPlaceholder}`} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <dl className={styles.metadata}>
        <div>
          <dt>Collection date</dt>
          <dd>Not collected</dd>
        </div>
        <div>
          <dt>Planned source</dt>
          <dd>DataForSEO</dd>
        </div>
      </dl>
      {localArea && (
        <p className={styles.coverageNote}>Local estimates for expressions discovered nationally.</p>
      )}
      {currentArea === "international" && (
        <p className={styles.coverageNote}>A 20-country sample, with country-level estimates.</p>
      )}
    </section>
  );
}
