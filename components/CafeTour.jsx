"use client";

import { useEffect, useRef, useState } from "react";
import { trackTour } from "../lib/analytics.js";
import { keywordsForTour, productsForTour, trendsForTour } from "../lib/cafeTour.js";
import styles from "./CafeTour.module.css";

// The opening tour: the café itself, then one idea per screen, a moving picture made of today's own
// news, searches and products, a few large words and one large button. A quiet
// Skip under it closes the tour, like the last button; so does a tap on a headline
// of the news screen, which opens the paper at that story. The free reading time
// starts after any of them (see CoffeePaywall).
const SCREENS = [
  { id: "cafe", title: "The café that serves what people Google, every morning.", text: "News, searches, trends. Fresh today.", next: "Show me" },
  { id: "searches", title: "Updated every 10 minutes.", text: "Precise. Accurate. The exact words people type." },
  { id: "news", title: "What really happened. Stop missing it.", text: "The whole day, in a few lines." },
  { id: "topics", title: "Look by category.", text: "News, finance, tech, sports." },
  { id: "tools", title: "What the pros pay for.", text: "The fastest-rising keywords." },
  { id: "shop", title: "What do people buy?", text: "All in the Shop." },
  { id: "bar", title: "Your friends are at the bar.", text: "Sit down. Say hello." }
];
const TOPIC_MS = 1900;

function readHeadlines() {
  for (const paper of document.querySelectorAll(".m-newsletter-html, .paper-newsletter-html")) {
    const heading = [...paper.querySelectorAll("h2, h3")].find((node) => /headlines/i.test(node.textContent));
    const rows = [...(heading?.parentElement?.querySelectorAll("strong, b") || [])].map((node) => {
      const title = node.textContent.trim().replace(/:$/, "");
      const after = node.nextSibling?.nodeType === 3 ? node.nextSibling.textContent.trim().replace(/^:\s*/, "") : "";
      return { title, after };
    }).filter((row) => row.title.length > 8 && row.after.length > 20);
    if (rows.length) return rows.slice(0, 3);
  }
  return [];
}

// The story behind a headline of the news screen, in the paper on the page.
function showStory(title) {
  const story = [...document.querySelectorAll(".m-newsletter-html, .paper-newsletter-html")]
    .flatMap((paper) => [...paper.querySelectorAll("strong, b")])
    .find((node) => node.getClientRects().length && node.textContent.trim().replace(/:$/, "") === title)?.parentElement;
  if (!story) return;
  story.scrollIntoView({ block: "center" });
  story.animate?.([{ backgroundColor: "#ffe9a8" }, { backgroundColor: "#ffe9a8", offset: 0.6 }, { backgroundColor: "transparent" }], 2600);
}

function useTourData() {
  const [data, setData] = useState({ headlines: [], trends: { searches: [], topics: [], updatedAt: 0 }, keywords: [], products: [] });
  useEffect(() => {
    const abort = new AbortController();
    const load = (url, pick) => fetch(url, { signal: abort.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((json) => { if (json && !abort.signal.aborted) setData((now) => ({ ...now, ...pick(json) })); })
      .catch(() => {});
    load("/api/google-trends?area=us", (json) => ({ trends: trendsForTour(json) }));
    load("/api/search-demand?area=us", (json) => ({ keywords: keywordsForTour(json) }));
    load("/api/products", (json) => ({ products: productsForTour(json) }));
    // The news is already on the page behind, or about to be.
    let tries = 0;
    const look = () => {
      const headlines = readHeadlines();
      if (headlines.length) setData((now) => ({ ...now, headlines }));
      if (headlines.length || ++tries > 40) clearInterval(timer);
    };
    const timer = setInterval(look, 400);
    look();
    return () => { abort.abort(); clearInterval(timer); };
  }, []);
  return data;
}

// What people type pops up, card after card, in five places; then the next
// searches take the places in turn.
const PLACES = 5, POP_MS = 1300;
function Searches({ searches, updatedAt }) {
  const [turn, setTurn] = useState(0);
  const moves = searches.length > PLACES;
  useEffect(() => {
    if (!moves || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let timer = null;
    const start = setTimeout(() => { timer = setInterval(() => setTurn((now) => now + 1), POP_MS); }, 1600);
    return () => { clearTimeout(start); clearInterval(timer); };
  }, [moves]);
  const places = Array.from({ length: PLACES }, (_, place) => {
    if (!searches.length) return null;
    // How many times this place has changed, and so which search it shows.
    const changes = Math.floor((turn + PLACES - 1 - place) / PLACES);
    return searches[(place + changes * PLACES) % Math.max(searches.length, PLACES)] || null;
  });
  const time = updatedAt ? new Date(updatedAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : "";
  return (
    <div className={styles.live}>
      <p><i /><GoogleLogo />{time ? `Updated ${time}` : "Every 10 minutes"}</p>
      <ul>
        {places.map((row, place) => (
          <li key={`${place} ${row?.words || ""}`} style={{ "--i": turn ? 0 : place }}>
            <Lens />
            {row ? <span><b>{row.words}</b><small><span>{row.about}</span> · {row.count}{row.rise && <em>↑ {row.rise}</em>}</small></span> : <span><i className={styles.blank} /></span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function GoogleLogo() {
  return (
    <svg className={styles.g} viewBox="4 4 40 40" aria-hidden="true">
      <path fill="#FFC107" d="M43.611 20.083H42V20H24v8h11.303c-1.649 4.657-6.08 8-11.303 8-6.627 0-12-5.373-12-12s5.373-12 12-12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4 12.955 4 4 12.955 4 24s8.955 20 20 20 20-8.955 20-20c0-1.341-.138-2.65-.389-3.917z" />
      <path fill="#FF3D00" d="M6.306 14.691l6.571 4.819C14.655 15.108 18.961 12 24 12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4 16.318 4 9.656 8.337 6.306 14.691z" />
      <path fill="#4CAF50" d="M24 44c5.166 0 9.86-1.977 13.409-5.192l-6.19-5.238C29.211 35.091 26.715 36 24 36c-5.202 0-9.619-3.317-11.283-7.946l-6.522 5.025C9.505 39.556 16.227 44 24 44z" />
      <path fill="#1976D2" d="M43.611 20.083H42V20H24v8h11.303c-.792 2.237-2.231 4.166-4.087 5.571l6.193 5.236C36.971 39.205 44 34 44 24c0-1.341-.138-2.65-.389-3.917z" />
    </svg>
  );
}

function Lens() {
  return <svg className={styles.lens} viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" /><path d="M15.5 15.5L21 21" /></svg>;
}

function Ranking({ rows, unit, compact = false }) {
  const largest = Math.max(1, ...rows.map((row) => row.size || 0));
  const lines = rows.length ? rows : Array.from({ length: 5 }, () => null);
  return (
    <ol className={`${styles.ranking}${compact ? ` ${styles.compact}` : ""}`}>
      {lines.map((row, index) => (
        <li key={row?.title || index} style={{ "--i": index, "--size": (row?.size || 0) / largest }}>
          <span className={styles.rank}>{index + 1}</span>
          {row ? <span className={styles.name}>{row.title}</span> : <span className={styles.blank} />}
          {row && <span className={styles.count}>{row.count}{unit && <small>{unit}</small>}</span>}
        </li>
      ))}
    </ol>
  );
}

function Topics({ topics }) {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (topics.length < 2) return;
    const timer = setInterval(() => setIndex((now) => (now + 1) % topics.length), TOPIC_MS);
    return () => clearInterval(timer);
  }, [topics.length]);
  const topic = topics[index % (topics.length || 1)];
  return (
    <div className={styles.card}>
      <div className={styles.chips}>
        {topics.map((item) => <span key={item.id} className={item === topic ? styles.chipOn : undefined}>{item.label}</span>)}
      </div>
      <Ranking key={topic?.id || "blank"} rows={topic?.rows.slice(0, 4) || []} unit="searches" compact />
    </div>
  );
}

function Picture({ id, data, onStory, onNext }) {
  // A tap on the café goes in, like the button below it.
  if (id === "cafe") return <div className={styles.front} onClick={onNext} />;
  if (id === "news") {
    const rows = data.headlines.length ? data.headlines : [null, null, null];
    // Anywhere on the card: a tap beside the stories opens the first one.
    const open = (event) => {
      const row = data.headlines[Number(event.target.closest("button")?.value || 0)];
      if (row) onStory(row.title);
    };
    return (
      <div className={`${styles.card} ${styles.paper}`} onClick={open}>
        <p className={styles.kicker}>Today’s headlines</p>
        {rows.map((row, index) => (row ? (
          <button key={row.title} type="button" value={index} className={styles.story} style={{ "--i": index }}>
            <strong>{row.title}</strong><span>{row.after}</span>
          </button>
        ) : (
          <div key={index} className={styles.story} style={{ "--i": index }}><i className={styles.blank} /><i className={styles.blank} /></div>
        )))}
      </div>
    );
  }
  if (id === "searches") return <Searches searches={data.trends.searches} updatedAt={data.trends.updatedAt} />;
  if (id === "topics") return <Topics topics={data.trends.topics} />;
  if (id === "tools") {
    return <div className={`${styles.card} ${styles.rising}`}><p className={styles.kicker}>Rising keywords · 7 days</p><Ranking rows={data.keywords} /></div>;
  }
  if (id === "shop") {
    const items = data.products.length ? data.products : Array.from({ length: 6 }, () => null);
    return (
      <div className={styles.shop}>
        {items.map((item, index) => (
          <div key={item?.image || index} style={{ "--i": index }}>
            <span className={styles.photo}>{item && <img src={item.image} alt="" referrerPolicy="no-referrer" />}</span>
            {item ? <><b>{item.name}</b><em>{item.price}</em></> : <span className={styles.blank} />}
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className={styles.bar}>
      <span style={{ "--i": 1 }}>Hey! You saw the news?</span>
      <span style={{ "--i": 4 }}>Just reading it now</span>
      <span style={{ "--i": 7 }}>Come sit with us</span>
    </div>
  );
}

export default function CafeTour({ onEnd, measured = false }) {
  const [index, setIndex] = useState(0);
  const startedRef = useRef(0);
  const data = useTourData();
  const boxRef = useRef(null);
  const nextRef = useRef(null);
  const touchRef = useRef(null);
  const screen = SCREENS[index];
  const isLast = index === SCREENS.length - 1;
  const go = (step) => setIndex((now) => Math.max(0, Math.min(SCREENS.length - 1, now + step)));

  // Which screens are seen, never what is on them; previews are not counted.
  useEffect(() => {
    if (!measured) return;
    if (!startedRef.current) startedRef.current = Date.now();
    trackTour("tour_start");
    trackTour("tour_screen", { screen: SCREENS[index].id, number: index + 1 });
  }, [measured, index]);
  const leave = (step) => {
    if (measured) trackTour(step, { screen: screen.id, number: index + 1, seconds: Math.max(1, Math.round((Date.now() - startedRef.current) / 1000)) });
    onEnd();
  };
  // Once the tour is gone, and the page scrolls again.
  const openStory = (title) => { leave("tour_headline"); setTimeout(() => showStory(title), 60); };

  // The page waits behind: it does not scroll, and the keyboard stays here.
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    nextRef.current?.focus({ preventScroll: true });
    const onKey = (event) => {
      if (event.key !== "Tab") return;
      const buttons = [...boxRef.current.querySelectorAll("button:not(:disabled)")];
      const at = buttons.indexOf(document.activeElement);
      event.preventDefault();
      buttons[(at + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => { document.body.style.overflow = previous; window.removeEventListener("keydown", onKey); };
  }, []);

  // A swipe turns the screens too, but only a button leaves the tour.
  const onTouchEnd = (event) => {
    const start = touchRef.current;
    touchRef.current = null;
    const end = event.changedTouches[0];
    if (!start || !end) return;
    const x = end.clientX - start.x;
    if (Math.abs(x) > 50 && Math.abs(x) > 1.5 * Math.abs(end.clientY - start.y)) go(x < 0 ? 1 : -1);
  };

  return (
    <div className={styles.tour} role="dialog" aria-modal="true" aria-labelledby="cafe-tour-title" aria-describedby="cafe-tour-text"
      onTouchStart={(event) => { touchRef.current = { x: event.touches[0].clientX, y: event.touches[0].clientY }; }} onTouchEnd={onTouchEnd}>
      <div ref={boxRef} className={styles.window}>
        <div className={`${styles.stage} ${styles[screen.id]}`} aria-hidden={screen.id !== "news"}>
          <div key={screen.id} className={styles.picture}><Picture id={screen.id} data={data} onStory={openStory} onNext={() => go(1)} /></div>
        </div>
        <div className={styles.words}>
          <div key={screen.id} className={styles.text} aria-live="polite">
            <h2 id="cafe-tour-title">{screen.title}</h2>
            <p id="cafe-tour-text">{screen.text}</p>
          </div>
          <div className={styles.dots} role="img" aria-label={`${index + 1} of ${SCREENS.length}`}>
            {SCREENS.map((item, at) => <i key={item.id} className={at === index ? styles.dotOn : undefined} />)}
          </div>
          <button ref={nextRef} type="button" className={styles.next} onClick={() => (isLast ? leave("tour_done") : go(1))}>
            {screen.next || (isLast ? "Enter the café" : "Continue")}
          </button>
          {/* Each keeps its place, so a quick second tap never hits the other. */}
          <div className={styles.quiet}>
            <button type="button" disabled={index === 0} onClick={() => { go(-1); nextRef.current?.focus({ preventScroll: true }); }}>Back</button>
            <button type="button" disabled={isLast} onClick={() => leave("tour_skip")}>Skip</button>
          </div>
        </div>
      </div>
    </div>
  );
}
