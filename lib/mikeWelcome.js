// Mike's welcome at the bar: when a visitor writes and no other visitor answers
// within 15 seconds, Mike says one of the lines below, once per visit. It all
// happens in that visitor's own browser: nothing is sent to an AI, nothing is
// stored, no counter or alert moves, and nobody else sees it. The café's own
// characters are not in the live data, so they never count as an answer.
import { trackMikeWelcome } from "./analytics.js";

export const WAIT_MS = 15_000;
export const SHOW_MS = 120_000; // as long as any message at the bar
export const MIKE_MENTION = /(^|[^a-z])mike\b|@mike/i;

const LINES = [
  "Hey, welcome in! What brought you here?",
  "Hi there, good to see you. What brings you by?",
  "Hey! Pull up a stool. What's on your mind today?",
  "Welcome to the café! The news and trends of the day, and a bar to chat at. First time here?"
];
const NIGHT_LINE = "Hey, welcome in! Quiet night. What brought you here?";

export function welcomeLine(hour, random = Math.random()) {
  const lines = hour >= 21 || hour < 5 ? [...LINES, NIGHT_LINE] : LINES;
  return lines[Math.floor(random * lines.length)];
}

// Has another visitor spoken at the bar since this message?
export function isAnswered(mine, payload) {
  return (payload?.regulars?.recent || []).some((entry) =>
    entry?.authorId && entry.authorId !== mine.authorId && entry.timestamp > mine.timestamp);
}

const mikeIsTalking = (payload) => Boolean(payload?.mike?.turns?.length && payload.mike.expiresAt > Date.now());

const DONE_KEY = "cafe-mike-welcome"; // "shown", then "wrote" once the visitor went on
let memory = "";
function state(next) {
  if (next) memory = next;
  try {
    if (next) window.sessionStorage.setItem(DONE_KEY, next);
    return window.sessionStorage.getItem(DONE_KEY) || memory;
  } catch { return memory; }
}

let mine = null, timer = null, hideTimer = null, latest = null, listening = false, line = "";
const subscribers = new Set();
function show(next) {
  if (line === next) return;
  line = next;
  subscribers.forEach((tell) => tell());
}

function stopWaiting() {
  clearTimeout(timer);
  timer = null;
  mine = null;
}

function onUpdate({ detail }) {
  latest = detail;
  if (mine && isAnswered(mine, detail)) stopWaiting();
  // A real talk with Mike takes the place of the welcome.
  if (mikeIsTalking(detail)) hideWelcome();
}

function speak() {
  timer = null;
  if (!mine) return;
  // The page is in the background: Mike waits for the visitor to come back.
  if (document.hidden) return;
  const late = Date.now() - mine.sentAt > SHOW_MS;
  stopWaiting();
  if (late || state() || mikeIsTalking(latest)) return;
  state("shown");
  show(welcomeLine(new Date().getHours()));
  hideTimer = setTimeout(hideWelcome, SHOW_MS);
  trackMikeWelcome("mike_welcome");
}

function listen() {
  if (listening) return;
  listening = true;
  window.addEventListener("seats-remote-update", onUpdate);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && mine && !timer) speak(); });
}

// Called once the server has accepted a message at the bar, so never for one
// that the filter refused. A message that names Mike already goes to him.
export function wroteAtBar(entry, message) {
  if (typeof window === "undefined" || !entry?.authorId || !Number.isFinite(entry.timestamp)) return;
  if (state()) { wentOn("counter"); return; }
  if (MIKE_MENTION.test(message)) { stopWaiting(); return; }
  if (mine) return; // already waiting since an earlier message
  listen();
  mine = { authorId: entry.authorId, timestamp: entry.timestamp, sentAt: Date.now() };
  timer = setTimeout(speak, WAIT_MS);
}

// The visitor wrote again after the welcome, at the bar or to Mike. Told once.
export function wentOn(place) {
  if (typeof window === "undefined") return;
  if (state() === "shown") {
    state("wrote");
    trackMikeWelcome("wrote_after_mike_welcome", place);
  } else if (place === "mike") stopWaiting();
}

export function hideWelcome() {
  clearTimeout(hideTimer);
  show("");
}

export const subscribeWelcome = (tell) => { listen(); subscribers.add(tell); return () => subscribers.delete(tell); };
export const readWelcome = () => line;
