"use client";

import { useEffect } from "react";

// Both responsive trees exist in the document. Follow a widget link only to
// the visible paper, including when its newsletter/portal arrives later.
export function startCafeLinkTarget({ window: browser, document: page }) {
  let observer;
  let timeout;
  let frame;
  function clear() {
    observer?.disconnect(); observer = null;
    browser.clearTimeout(timeout);
    if (frame) browser.cancelAnimationFrame(frame);
  }
  function follow() {
    clear();
    const section = browser.location.hash.slice(1);
    if (!["newsletter", "google-trends"].includes(section)) return;
    const selector = section === "newsletter" ? "[data-cafe-newsletter]" : "[data-cafe-google-trends]";
    function scroll() {
      const target = [...page.querySelectorAll(selector)].find((node) => node.getClientRects().length && node.getBoundingClientRect().width > 0);
      if (!target) return false;
      target.scrollIntoView({ block: "start", behavior: "instant" });
      clear();
      return true;
    }
    function schedule() {
      if (!frame) frame = browser.requestAnimationFrame(() => { frame = null; scroll(); });
    }
    // Wait one layout turn so changing the URL's area/category can settle.
    frame = browser.requestAnimationFrame(() => { frame = null; scroll(); });
    observer = new browser.MutationObserver(schedule);
    observer.observe(page.body, { childList: true, subtree: true });
    timeout = browser.setTimeout(clear, 15_000);
  }
  follow();
  browser.addEventListener("hashchange", follow);
  return () => { clear(); browser.removeEventListener("hashchange", follow); };
}

export default function CafeLinkTarget() {
  useEffect(() => startCafeLinkTarget({ window, document }), []);
  return null;
}
