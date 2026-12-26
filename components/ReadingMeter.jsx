"use client";

import { useEffect } from "react";
import { meterPage, visitSource } from "../lib/readingMeter.js";

const URL = "/api/answers/reading";

// Shows nothing. Counts a visit to the search pages, and a visit to any other
// page only when a search engine sent it, with the time the page was on screen.
export default function ReadingMeter() {
  useEffect(() => {
    const source = visitSource(document.referrer, window.location.search);
    const page = meterPage(window.location.pathname, source);
    if (!page) return undefined;
    const send = (data) => {
      const body = JSON.stringify({ page, source, ...data });
      try { if (navigator.sendBeacon?.(URL, body)) return; } catch { /* use fetch */ }
      fetch(URL, { method: "POST", body, keepalive: true }).catch(() => {});
    };
    let since = document.visibilityState === "visible" ? performance.now() : null;
    let unsent = 0;
    let total = 0;
    let minute = false;
    const pause = () => {
      if (since === null) return;
      const seconds = (performance.now() - since) / 1000;
      since = null;
      unsent += seconds;
      total += seconds;
      const whole = Math.min(1800, Math.round(unsent));
      if (whole >= 1) { unsent = 0; send({ kind: "time", seconds: whole }); }
      if (!minute && total >= 60) { minute = true; send({ kind: "minute" }); }
    };
    const change = () => { if (document.visibilityState === "hidden") pause(); else since ??= performance.now(); };
    const resume = () => { if (document.visibilityState === "visible") since ??= performance.now(); };
    let entered = false;
    const click = (event) => {
      if (page === "site" || entered || !event.target?.closest?.('a[href="/"]')) return;
      entered = true;
      send({ kind: "entered" });
    };
    send({ kind: "visit" });
    document.addEventListener("visibilitychange", change);
    window.addEventListener("pagehide", pause);
    window.addEventListener("pageshow", resume);
    document.addEventListener("click", click, true);
    return () => {
      pause();
      document.removeEventListener("visibilitychange", change);
      window.removeEventListener("pagehide", pause);
      window.removeEventListener("pageshow", resume);
      document.removeEventListener("click", click, true);
    };
  }, []);
  return null;
}
