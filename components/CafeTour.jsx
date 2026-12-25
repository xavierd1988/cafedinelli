"use client";

import { useEffect, useRef, useState } from "react";
import { keywordsForTour, productsForTour, trendsForTour } from "../lib/cafeTour.js";
import styles from "./CafeTour.module.css";

// The opening tour: one idea per screen, a moving picture made of today's own
// news, searches and products, a few large words and one button. There is no
// way to skip it; the free reading time starts after it (see CoffeePaywall).
const SCREENS = [
  { id: "news", title: "What really happened.", text: "The day’s headlines, in a few clear lines, each with its source." },
  { id: "searches", title: "What people are looking for.", text: "Understand what’s going on now, by what they search on Google." },
  { id: "topics", title: "Look by category.", text: "News, finance, tech, sports and more. Pick what you like." },
  { id: "tools", title: "What the pros pay for.", text: "The fastest-rising keywords, from paid professional tools." },
  { id: "shop", title: "What they buy.", text: "The products people are buying, all in the Shop." },
  { id: "bar", title: "Your friends are at the bar.", text: "Take a seat, say hello and chat. Mike, the bartender, is there too." }
];
// Two drafts for the owner to compare. Both go straight to the point: one idea
// a screen, read at a glance. ?tour=simple states it, ?tour=emotion adds the feeling.
const PRICE = "Look around for free. Then $2 for 12 hours.";
const SCREENS_SIMPLE = [
  { id: "news", title: "What really happened.", text: "The whole day, in a few lines." },
  { id: "searches", logo: true, title: "What everyone’s searching on Google.", text: "Real searches. Last 24 hours." },
  { id: "topics", title: "Look by category.", text: "News, finance, tech, sports." },
  { id: "tools", title: "What the pros pay for.", text: "The fastest-rising keywords." },
  { id: "shop", title: "What they buy.", text: "All in the Shop." },
  { id: "bar", title: "Your friends are at the bar.", text: "Sit down. Say hello.", note: PRICE }
];
const SCREENS_EMOTION = [
  { id: "news", noise: true, next: "Show me", title: "What really happened. Stop missing it.", text: "The whole day, in a few lines." },
  { id: "searches", logo: true, next: "What else?", title: "It’s on everyone’s mind. Right now.", text: "What people search on Google." },
  { id: "topics", next: "Keep going", title: "Look by category. Get hooked.", text: "News, finance, tech, sports." },
  { id: "tools", next: "I want to see", title: "What the pros pay for. Now you know too.", text: "The fastest-rising keywords." },
  { id: "shop", next: "One last thing", title: "What they buy. You’ll want it too.", text: "All in the Shop." },
  { id: "bar", next: "Come on in", title: "Don’t sit alone. Your friends are here.", text: "Mike saved you a seat at the bar.", note: PRICE }
];
const DRAFTS = { simple: SCREENS_SIMPLE, emotion: SCREENS_EMOTION };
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

function useTourData() {
  const [data, setData] = useState({ headlines: [], trends: { searches: [], topics: [] }, keywords: [], products: [] });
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

// A search box where today's searches type themselves. Under it, the very
// words people type about it, then how many searches that makes.
function Searches({ searches, logo }) {
  const [at, setAt] = useState({ index: 0, letters: 0 });
  const search = searches[at.index % (searches.length || 1)];
  const typing = Boolean(search) && at.letters < search.title.length;
  useEffect(() => {
    if (!search) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = setTimeout(() => setAt((now) => (typing
      ? { ...now, letters: still ? search.title.length : now.letters + 1 }
      : { index: now.index + 1, letters: 0 })), typing ? (at.letters ? 55 : 450) : 3400);
    return () => clearTimeout(timer);
  }, [search, typing, at.letters]);
  return (
    <div className={`${styles.google}${logo ? ` ${styles.withLogo}` : ""}`}>
      {logo && <div className={styles.logo}><GoogleLogo /><svg className={styles.arrow} viewBox="0 0 70 60"><path d="M4 12C34 4 56 18 54 50M42 38l12 13 12-14" /></svg></div>}
      <div className={`${styles.box}${search?.title.length > 22 ? ` ${styles.long}` : ""}`}>
        <Lens />
        <span>{search?.title.slice(0, at.letters)}<i className={styles.caret} /></span>
      </div>
      <div className={styles.typed}>
        <p className={styles.kicker}>What people type</p>
        <ul key={search?.title || "blank"}>
          {(search?.typed || [null, null, null]).map((words, index) => (
            <li key={words || index} style={{ "--i": index, visibility: words && typing ? "hidden" : undefined }}>
              <Lens />{words ? <span>{words}</span> : <span className={styles.blank} />}
            </li>
          ))}
        </ul>
      </div>
      <p className={styles.total} style={{ visibility: !search || typing ? "hidden" : undefined }}>
        <strong>{search?.count || "–"}</strong> searches in 24 hours<small>No. {search?.rank || 1} in the United States</small>
      </p>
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

// Too much at once: the day's searches everywhere, before the news falls into place.
function Noise({ topics }) {
  const words = topics.flatMap((topic) => topic.rows.map((row) => row.title)).filter((word, index, all) => all.indexOf(word) === index).slice(0, 12);
  return <div className={styles.noise}>{words.map((word, index) => <span key={word} style={{ "--i": index }}>{word}</span>)}</div>;
}

function Picture({ id, data, noise, logo }) {
  if (id === "news" && noise) {
    return <div className={styles.calm}><Noise topics={data.trends.topics} /><Picture id="news" data={data} /></div>;
  }
  if (id === "news") {
    const rows = data.headlines.length ? data.headlines : [null, null, null];
    return (
      <div className={`${styles.card} ${styles.paper}`}>
        <p className={styles.kicker}>Today’s headlines</p>
        {rows.map((row, index) => (
          <div key={row?.title || index} className={styles.story} style={{ "--i": index }}>
            {row ? <><strong>{row.title}</strong><span>{row.after}</span></> : <><i className={styles.blank} /><i className={styles.blank} /></>}
          </div>
        ))}
      </div>
    );
  }
  if (id === "searches") {
    return <Searches searches={data.trends.searches} logo={logo} />;
  }
  if (id === "topics") return <Topics topics={data.trends.topics} />;
  if (id === "tools") {
    return <div className={`${styles.card} ${styles.dark}`}><p className={styles.kicker}>Rising keywords · 7 days</p><Ranking rows={data.keywords} /></div>;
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

export default function CafeTour({ onEnd }) {
  const [index, setIndex] = useState(0);
  const [screens] = useState(() => DRAFTS[new URLSearchParams(window.location.search).get("tour")] || SCREENS);
  const data = useTourData();
  const boxRef = useRef(null);
  const nextRef = useRef(null);
  const touchRef = useRef(null);
  const screen = screens[index];
  const isLast = index === screens.length - 1;
  const go = (step) => setIndex((now) => Math.max(0, Math.min(screens.length - 1, now + step)));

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

  // A swipe turns the screens too, but only the button leaves the last one.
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
        <div className={`${styles.stage} ${styles[screen.id]}`} aria-hidden="true">
          <div key={screen.id} className={styles.picture}><Picture id={screen.id} data={data} noise={screen.noise} logo={screen.logo} /></div>
        </div>
        <div className={styles.words}>
          <div key={screen.id} className={styles.text} aria-live="polite">
            <h2 id="cafe-tour-title">{screen.title}</h2>
            <p id="cafe-tour-text">{screen.text}</p>
            {screen.note && <p className={styles.note}>{screen.note}</p>}
          </div>
          <div className={styles.dots} role="img" aria-label={`${index + 1} of ${screens.length}`}>
            {screens.map((item, at) => <i key={item.id} className={at === index ? styles.dotOn : undefined} />)}
          </div>
          <button ref={nextRef} type="button" className={styles.next} onClick={() => (isLast ? onEnd() : go(1))}>
            {screen.next || (isLast ? "Enter the café" : "Continue")}
          </button>
          <button type="button" className={styles.back} disabled={index === 0} onClick={() => { go(-1); nextRef.current?.focus({ preventScroll: true }); }}>Back</button>
        </div>
      </div>
    </div>
  );
}
