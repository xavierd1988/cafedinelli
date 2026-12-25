"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { EDGE, GAP, placeBubble } from "../lib/cafeGuide.js";
import styles from "./CafeGuide.module.css";

// Each place on the phone layout and in the café scene: the first one that is
// on screen is lit. A place that is missing today is left out of the guide.
const STEPS = [
  {
    find: () => firstSection([".m-newsletter-html", ".paper-newsletter-html"]),
    title: "Today’s news",
    text: "Read it here. Scroll down to see everything people are talking about."
  },
  {
    find: () => sourceLink([".m-newsletter-html", ".paper-newsletter-html"]),
    title: "The sources",
    text: "Tap “Source” under a story to see where it comes from.",
    sceneText: "Click “Source” under a story to see where it comes from."
  },
  {
    find: () => shown([".m-chat-mike-btn", ".mike-silhouette"]),
    title: "Mike, the bartender",
    text: "Tap his button to chat with him.",
    sceneText: "Click him at the counter to chat with him."
  },
  {
    find: () => shown([".m-shop-open", ".paper-masthead-arrow"]),
    title: "The Shop",
    text: "Tap this button to see the products people are buying.",
    sceneText: "Click this arrow to see the products people are buying."
  }
];

function isShown(node) {
  const box = node?.getBoundingClientRect();
  return Boolean(box && box.width > 1 && box.height > 1 && getComputedStyle(node).visibility !== "hidden");
}

function shown(selectors) {
  for (const selector of selectors) {
    for (const node of document.querySelectorAll(selector)) if (isShown(node)) return node;
  }
  return null;
}

// The first block of news: the card around the first heading, or its text.
function firstSection(selectors) {
  const paper = shown(selectors);
  const heading = [...(paper?.querySelectorAll("h2, h3") || [])].find(isShown);
  return heading ? heading.parentElement === paper ? heading : heading.parentElement : paper;
}

function sourceLink(selectors) {
  const paper = shown(selectors);
  return [...(paper?.querySelectorAll("a[href]") || [])].find((link) => /^sources?$/i.test(link.textContent.trim()) && isShown(link)) || null;
}

// Tablets are drawn larger with CSS zoom, and older browsers then give the
// sizes before zoom. The top bar always spans the screen, which tells.
function zoomGap(node) {
  const bar = document.querySelector(".m-header");
  if (!bar?.offsetParent && getComputedStyle(bar || document.body).position !== "sticky") return 1;
  const zoom = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--m-zoom")) || 1;
  const width = bar?.getBoundingClientRect().width || 0;
  if (zoom === 1 || !width || !node.closest(".m-shell")) return 1;
  return Math.abs(width * zoom - window.innerWidth) < 24 ? zoom : 1;
}

function measure(node) {
  const box = node.getBoundingClientRect();
  const by = zoomGap(node);
  return { x: box.x * by, y: box.y * by, width: box.width * by, height: box.height * by };
}

function scrollerOf(node) {
  for (let parent = node.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
    const overflow = getComputedStyle(parent).overflowY;
    if (/auto|scroll/.test(overflow) && parent.scrollHeight > parent.clientHeight + 1) return parent;
  }
  return null;
}

function isFixed(node) {
  for (let parent = node; parent && parent !== document.body; parent = parent.parentElement) {
    if (getComputedStyle(parent).position === "fixed") return true;
  }
  return false;
}

// Brings the place to the upper part of the screen, leaving room for the words.
function bringIntoView(node) {
  const move = measure(node).y - Math.round(window.innerHeight * 0.24);
  const scroller = scrollerOf(node);
  if (scroller) scroller.scrollTop += move;
  else if (!isFixed(node)) window.scrollBy({ top: move, behavior: "instant" });
}

// A long place is lit only at its top, so the arrow and the words still fit
// under it, or beside it on a very low screen.
function lit(node, wordsHeight) {
  const box = measure(node);
  const pad = 6;
  const top = Math.max(4, box.y - pad);
  const left = Math.max(4, box.x - pad);
  const room = window.innerHeight - top - GAP - wordsHeight - EDGE - 1;
  const height = Math.min(box.y + box.height + pad - top, window.innerHeight * 0.36, box.height > 120 && room >= 70 ? room : Infinity);
  const width = Math.min(box.x + box.width + pad, window.innerWidth - 4) - left;
  return { x: Math.round(left), y: Math.round(top), width: Math.round(width), height: Math.round(height) };
}

// The arrow stands between the lit place and the words (its box is 40 x 46).
function arrowAt({ side, spot, arrow }) {
  if (side === "below") return { left: arrow - 20, top: spot.y + spot.height + 2 };
  if (side === "above") return { left: arrow - 20, top: spot.y - 48 };
  return { left: side === "right" ? spot.x + spot.width + 5 : spot.x - 45, top: arrow - 23 };
}

export default function CafeGuide({ onEnd }) {
  // The places found when the guide starts, in order.
  const [steps, setSteps] = useState(null);
  const [index, setIndex] = useState(0);
  const [place, setPlace] = useState(null);
  const bubbleRef = useRef(null);
  const nextRef = useRef(null);
  const endRef = useRef(onEnd);
  endRef.current = onEnd;

  // The news may still be on its way: look again for a few seconds.
  useEffect(() => {
    let tries = 0;
    const look = () => {
      tries += 1;
      const found = STEPS.filter((step) => step.find());
      if (found.length < STEPS.length && tries < 12) return;
      clearInterval(timer);
      if (found.length) setSteps(found);
      else endRef.current?.();
    };
    const timer = setInterval(look, 500);
    look();
    return () => clearInterval(timer);
  }, []);

  const step = steps?.[index];

  useLayoutEffect(() => {
    if (!step) return;
    const first = step.find();
    if (first) bringIntoView(first);
    let last = "";
    const follow = () => {
      const node = step.find();
      const bubble = bubbleRef.current;
      if (!node || !bubble) return;
      const spot = lit(node, bubble.offsetHeight);
      const next = {
        spot,
        phone: Boolean(node.closest(".m-shell")),
        ...placeBubble({
          spot,
          bubble: { width: 380, height: bubble.offsetHeight },
          screen: { width: window.innerWidth, height: window.innerHeight }
        })
      };
      const signature = JSON.stringify(next);
      if (signature !== last) { last = signature; setPlace(next); }
    };
    follow();
    // The page keeps living under the guide (pictures, live lists, rotation).
    const timer = setInterval(follow, 200);
    window.addEventListener("resize", follow);
    return () => { clearInterval(timer); window.removeEventListener("resize", follow); };
  }, [step]);

  // Only once the words are placed: a hidden button cannot take the focus.
  const placed = Boolean(place);
  useEffect(() => { if (step && placed) nextRef.current?.focus({ preventScroll: true }); }, [step, placed]);

  useEffect(() => {
    if (!steps) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event) => { if (event.key === "Escape") endRef.current?.(); };
    window.addEventListener("keydown", onKey);
    return () => { document.body.style.overflow = previous; window.removeEventListener("keydown", onKey); };
  }, [steps]);

  if (!step) return null;
  const isLast = index === steps.length - 1;
  const spot = place?.spot;
  const words = place?.phone === false && step.sceneText ? step.sceneText : step.text;

  return (
    <div className={styles.guide} role="dialog" aria-modal="true" aria-labelledby="cafe-guide-title" aria-describedby="cafe-guide-text">
      {spot && <div className={styles.spot} style={{ left: spot.x, top: spot.y, width: spot.width, height: spot.height }} />}
      {place && place.side !== "none" && (
        <svg className={`${styles.arrow} ${styles[place.side]}`} viewBox="0 0 40 46" aria-hidden="true" style={arrowAt(place)}>
          <path d="M20 3L36 21H26V44H14V21H4Z" />
        </svg>
      )}
      <div ref={bubbleRef} className={styles.bubble}
        style={place ? { left: place.left, top: place.top, width: place.width } : { visibility: "hidden", left: 12, top: 12 }}>
        <p className={styles.count}>{index + 1} of {steps.length}</p>
        <div aria-live="polite">
          <h2 id="cafe-guide-title">{step.title}</h2>
          <p id="cafe-guide-text">{words}</p>
        </div>
        <div className={styles.actions}>
          {!isLast && <button type="button" className={styles.skip} onClick={() => endRef.current?.()}>Skip</button>}
          <button ref={nextRef} type="button" className={styles.next}
            onClick={() => (isLast ? endRef.current?.() : setIndex(index + 1))}>
            {isLast ? "Got it" : "Next"}
          </button>
        </div>
      </div>
    </div>
  );
}
