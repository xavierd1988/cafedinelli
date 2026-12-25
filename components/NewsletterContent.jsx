"use client";

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { markNewsletterRows } from "../lib/newsletterParse.js";
import { darkPaper } from "../lib/darkPaper.js";
import GoogleTrendsCategories from "./GoogleTrendsCategories.jsx";
import GoogleTrendsPopup from "./GoogleTrendsPopup.jsx";

// Generated editions have used both standalone tables and section cards.
// Locate the smallest complete Google section; never hide the newsletter's
// outer layout or any section belonging to another source.
function findGoogleSection(root) {
  const heading = [...root.querySelectorAll("h2, h3, h4")]
    .find((node) => /\bgoogle\s+trends?\b/i.test(node.textContent || ""));
  if (!heading) return null;
  let candidate = heading.parentElement;
  while (candidate && candidate !== root) {
    const headings = candidate.querySelectorAll("h2, h3, h4");
    if ([...headings].some((node) => node !== heading)) break;
    if (candidate.querySelector("table, ol, ul, [data-google-trend]")) return { node: candidate };
    candidate = candidate.parentElement;
  }

  // Flat editions: gather only the siblings through the next section heading.
  const level = Number(heading.tagName.slice(1));
  const section = document.createElement("div");
  heading.before(section);
  let node = heading;
  while (node) {
    const next = node.nextSibling;
    if (node !== heading && node.nodeType === 1) {
      const nextHeading = /^H[1-6]$/.test(node.tagName) ? node : node.querySelector("h2, h3, h4");
      if (nextHeading && Number(nextHeading.tagName.slice(1)) <= level) break;
    }
    section.appendChild(node);
    node = next;
  }
  return { node: section, grouped: true };
}

export default function NewsletterContent({ html, className, onClick, onSelectTrend }) {
  const rootRef = useRef(null);
  const [target, setTarget] = useState(null);
  const [available, setAvailable] = useState(false);
  const [popupTrend, setPopupTrend] = useState(null);
  const markedHtml = useMemo(() => darkPaper(markNewsletterRows(html || "")), [html]);
  const htmlPayload = useMemo(() => ({ __html: markedHtml }), [markedHtml]);
  const onAvailabilityChange = useCallback((next) => setAvailable(next), []);
  const selectTrend = useCallback((title) => {
    if (onSelectTrend) onSelectTrend(title);
    else setPopupTrend(title);
  }, [onSelectTrend]);
  const clickHandlers = useRef({ onClick, selectTrend });
  clickHandlers.current = { onClick, selectTrend };
  const handleClick = useCallback((event) => {
    const row = event.target.closest?.("[data-google-trend]");
    if (row && rootRef.current?.contains(row)) {
      event.preventDefault();
      event.stopPropagation();
      const title = (row.getAttribute("data-google-trend") || "").trim().slice(0, 120);
      if (title) clickHandlers.current.selectTrend(title);
      return;
    }
    clickHandlers.current.onClick?.(event);
  }, []);
  // Reapplying dangerouslySetInnerHTML would remove the portal host. Keep this
  // element stable while tab, request, and popup state changes around it.
  const newsletterMarkup = useMemo(() => (
    <div ref={rootRef} className={className} dangerouslySetInnerHTML={htmlPayload} onClick={handleClick} />
  ), [className, htmlPayload, handleClick]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const section = findGoogleSection(root);
    if (!section) { setTarget(null); return; }
    const host = document.createElement("div");
    host.setAttribute("data-google-categories", "");
    section.node.before(host);
    const previousDisplay = section.node.style.getPropertyValue("display");
    const previousPriority = section.node.style.getPropertyPriority("display");
    const nextTarget = { host, original: section.node, previousDisplay, previousPriority };
    setTarget(nextTarget);
    return () => {
      if (previousDisplay) section.node.style.setProperty("display", previousDisplay, previousPriority);
      else section.node.style.removeProperty("display");
      host.remove();
      if (section.grouped && section.node.parentNode) section.node.replaceWith(...section.node.childNodes);
    };
  }, [markedHtml]);

  useLayoutEffect(() => {
    if (!target) return;
    if (available) target.original.style.setProperty("display", "none", "important");
    else if (target.previousDisplay) target.original.style.setProperty("display", target.previousDisplay, target.previousPriority);
    else target.original.style.removeProperty("display");
  }, [target, available]);

  return (
    <>
      {newsletterMarkup}
      {target && createPortal(
        <GoogleTrendsCategories onAvailabilityChange={onAvailabilityChange} />,
        target.host
      )}
      {popupTrend && <GoogleTrendsPopup trend={popupTrend} onClose={() => setPopupTrend(null)} />}
    </>
  );
}
