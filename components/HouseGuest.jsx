"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { registerBubble, unregisterBubble } from "./bubbleManager.js";
import { HOUSE_LABEL, houseScene } from "../lib/houseRegulars.js";

// One clock for the whole bar: the scene is worked out again every 300 ms, and
// the seats render only when something changes.
const TICK_MS = 300;
const EMPTY = [];
const realSeats = new Set();
const listeners = new Set();
let scene = EMPTY;
let signature = "";
let timer = null;

function refresh() {
  if (document.hidden) return;
  const next = houseScene(Date.now(), realSeats);
  const key = JSON.stringify(next);
  if (key === signature) return;
  signature = key;
  scene = next;
  listeners.forEach((listener) => listener());
}
// Seat.jsx announces real visitors only: they always come first.
function onSeatState({ detail }) {
  if (detail?.occupied) realSeats.add(detail.id);
  else realSeats.delete(detail?.id);
  refresh();
}
function subscribe(listener) {
  listeners.add(listener);
  if (listeners.size === 1) {
    window.addEventListener("seat-state", onSeatState);
    timer = setInterval(refresh, TICK_MS);
    queueMicrotask(refresh);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    window.removeEventListener("seat-state", onSeatState);
    clearInterval(timer);
    timer = null;
  };
}

export function useHouseScene() {
  return useSyncExternalStore(subscribe, () => scene, () => EMPTY);
}

// A café character on a stool, with what they are saying.
export default function HouseGuest({ guest, seatRef, bubbleHost, shape }) {
  const bubbleRef = useRef(null);
  const { seat, name, persona: p, message, saidAt, isLatest, leaving } = guest;
  const showBubble = Boolean(message && bubbleHost);
  useEffect(() => {
    if (!showBubble) return;
    const key = 100 + seat; // never the key of a real visitor's bubble
    registerBubble(key, { getSeatEl: () => seatRef.current, getBubbleEl: () => bubbleRef.current });
    return () => unregisterBubble(key);
  }, [seat, seatRef, showBubble, saidAt]);

  return (
    <>
      {showBubble && createPortal(
        <span ref={bubbleRef} className={`speech-bubble house-bubble bubble-shape-${shape}${isLatest ? " is-latest-bubble" : ""}`}>
          <em>{name} <small>{HOUSE_LABEL}</small></em>
          <span>{message}</span>
        </span>, bubbleHost)}
      <span
        className={`seat-person is-remote-occupied house-person${leaving ? " is-leaving" : ""}${isLatest ? " is-talking" : ""} persona-${p.gender} wig-${p.gender}-${p.wig} jacket-${p.gender}-${p.jacket} pants-${p.gender}-${p.pants} shoes-${p.gender}-${p.shoes}`}
        role="img"
        aria-label={`${name}, ${HOUSE_LABEL}`}
        title={`${name}, ${HOUSE_LABEL}`}
      >
        <span className="person-wig" />
        <span className="person-head" />
        <span className="person-shoulders" />
        <span className="person-pants" />
        <span className="person-shoes person-shoes-l" />
        <span className="person-shoes person-shoes-r" />
      </span>
    </>
  );
}
