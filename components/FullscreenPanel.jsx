"use client";

import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import styles from "./FullscreenPanel.module.css";

// Nested panels share the scroll lock: closing Google Trends must not unlock
// the page while the surrounding newsletter is still expanded.
let scrollLockCount = 0;
let originalOverflow = null;

function lockPageScroll() {
  if (!scrollLockCount++) {
    originalOverflow = [document.documentElement, document.body].map((node) => ({
      node, value: node.style.getPropertyValue("overflow"),
      priority: node.style.getPropertyPriority("overflow")
    }));
    originalOverflow.forEach(({ node }) => node.style.setProperty("overflow", "hidden", "important"));
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--scrollLockCount) return;
    originalOverflow?.forEach(({ node, value, priority }) => {
      if (value) node.style.setProperty("overflow", value, priority);
      else node.style.removeProperty("overflow");
    });
    originalOverflow = null;
  };
}

function capturePosition(host, anchor) {
  const nodes = new Set([host, ...host.querySelectorAll("*")]);
  for (let parent = anchor; parent; parent = parent.parentElement) nodes.add(parent);
  return {
    scroll: [...nodes].filter((node) => node.scrollTop || node.scrollLeft)
      .map((node) => ({ node, top: node.scrollTop, left: node.scrollLeft })),
    x: window.scrollX, y: window.scrollY,
    focus: document.activeElement
  };
}

function restorePosition(position) {
  if (!position) return;
  position.scroll.forEach(({ node, top, left }) => {
    if (node.isConnected) { node.scrollTop = top; node.scrollLeft = left; }
  });
  window.scrollTo({ left: position.x, top: position.y, behavior: "instant" });
  if (position.focus?.isConnected) position.focus.focus?.({ preventScroll: true });
}

export function FullscreenButton({ isFullscreen = false, onClick, label = "panel", className = "" }) {
  const action = isFullscreen ? `Exit ${label} full screen` : `Open ${label} in full screen`;
  return (
    <button type="button" className={`${styles.button} ${className}`}
      aria-label={action} aria-expanded={isFullscreen} title={action}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => { event.preventDefault(); event.stopPropagation(); onClick?.(event); }}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={isFullscreen
          ? "M3 9h6V3m6 0v6h6M3 15h6v6m6 0v-6h6"
          : "M9 3H3v6m12-6h6v6M3 15v6h6m6 0h6v-6"} />
      </svg>
      <span>{isFullscreen ? "Exit full screen" : "Full screen"}</span>
    </button>
  );
}

// "first" stands in the page itself, before any script has run; the panel then
// takes its place in the same paint.
export default function FullscreenPanel({ title = "Panel", first = null, children }) {
  const anchorRef = useRef(null);
  const dialogRef = useRef(null);
  const contentRef = useRef(null);
  const closeRef = useRef(null);
  const hostRef = useRef(null);
  const expandedRef = useRef(false);
  const releaseScrollRef = useRef(null);
  const positionRef = useRef(null);
  const [host, setHost] = useState(null);
  const [isFullscreen, setFullscreen] = useState(false);
  const headingId = useId();

  const restoreHost = useCallback(() => {
    const node = hostRef.current;
    if (!node || !anchorRef.current) return;
    node.style.display = "contents";
    node.style.removeProperty("height");
    node.style.removeProperty("width");
    node.setAttribute("data-fullscreen", "false");
    anchorRef.current.appendChild(node);
  }, []);

  const exitFullscreen = useCallback(() => {
    if (!expandedRef.current) return;
    expandedRef.current = false;
    // Return the same portal target before closing the dialog. React retains
    // the component instances, chosen tab, and all their existing DOM nodes.
    restoreHost();
    if (dialogRef.current?.open) dialogRef.current.close();
    releaseScrollRef.current?.();
    releaseScrollRef.current = null;
    setFullscreen(false);
  }, [restoreHost]);

  const toggleFullscreen = useCallback(() => {
    if (expandedRef.current) { exitFullscreen(); return; }
    const node = hostRef.current;
    const dialog = dialogRef.current;
    if (!node || !dialog || !contentRef.current || !anchorRef.current) return;
    positionRef.current = capturePosition(node, anchorRef.current);
    releaseScrollRef.current = lockPageScroll();
    node.style.display = "block";
    node.style.height = "100%";
    node.style.width = "100%";
    node.setAttribute("data-fullscreen", "true");
    contentRef.current.appendChild(node);
    try {
      dialog.showModal();
      expandedRef.current = true;
      setFullscreen(true);
      closeRef.current?.focus({ preventScroll: true });
    } catch {
      restoreHost();
      releaseScrollRef.current?.();
      releaseScrollRef.current = null;
      restorePosition(positionRef.current);
      positionRef.current = null;
    }
  }, [exitFullscreen, restoreHost]);

  useLayoutEffect(() => {
    const node = document.createElement("div");
    node.setAttribute("data-fullscreen-host", "");
    node.setAttribute("data-fullscreen", "false");
    node.style.display = "contents";
    hostRef.current = node;
    anchorRef.current?.appendChild(node);
    setHost(node);
    return () => {
      expandedRef.current = false;
      restoreHost();
      if (dialogRef.current?.open) dialogRef.current.close();
      releaseScrollRef.current?.();
      releaseScrollRef.current = null;
      node.remove();
      if (hostRef.current === node) hostRef.current = null;
    };
  }, [restoreHost]);

  useLayoutEffect(() => {
    if (!isFullscreen && positionRef.current) {
      restorePosition(positionRef.current);
      positionRef.current = null;
    }
  }, [isFullscreen]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    // Listen on the actual DOM capture path. The moved host is a separate
    // React portal, so its events do not traverse the dialog's React fiber.
    function preservePanelUnderPopup(event) {
      if (event.key === "Escape" && contentRef.current?.querySelector('[role="dialog"]')) {
        event.preventDefault();
      }
    }
    dialog.addEventListener("keydown", preservePanelUnderPopup, true);
    return () => dialog.removeEventListener("keydown", preservePanelUnderPopup, true);
  }, [host]);

  return (
    <>
      <div ref={anchorRef} className={styles.anchor}>{!host && first}</div>
      {host && createPortal(children({ isFullscreen, toggleFullscreen }), host)}
      {host && createPortal(
        <dialog ref={dialogRef} className={styles.dialog} aria-labelledby={headingId}
          data-fullscreen-panel={title}
          onCancel={(event) => { event.preventDefault(); event.stopPropagation(); exitFullscreen(); }}
          onClose={exitFullscreen}>
          <header className={styles.toolbar}>
            <h2 id={headingId} className={styles.title}>{title}</h2>
            <button ref={closeRef} type="button" className={styles.button}
              aria-label={`Exit ${title} full screen`} title="Exit full screen (Esc)"
              onClick={(event) => { event.stopPropagation(); exitFullscreen(); }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 9h6V3m6 0v6h6M3 15h6v6m6 0v-6h6" />
              </svg>
              <span>Exit full screen</span>
            </button>
          </header>
          <div ref={contentRef} className={styles.content} data-fullscreen-content="" />
        </dialog>, document.body
      )}
    </>
  );
}
