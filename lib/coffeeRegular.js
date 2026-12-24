import { COFFEE_PASS_MS, cafeDay } from "./coffeePass.js";

// Which offer a blocked reader sees:
// - no coffee yet, or the first one was today: the $2 coffee, one day;
// - back on another day after a coffee: $2, or a month at $9.99;
// - after a month (or a year): all three, $2, a month, or a year at $39.99.
// The $2 bill is always there.
// The reader is recognised by a cookie in this browser only. It is not shared
// through the internet connection: a newcomer at the same home, café or mobile
// network must see the $2 coffee first. This only picks what is offered; it
// opens nothing, so the cookie does not need to be a secret.
// (The first cookie, "cafe_had", was shared that way, so it no longer counts.)
export const REGULAR_COOKIE = "cafe_reader";
export const REGULAR_COOKIE_SECONDS = 400 * 24 * 3600;

// A note is what the reader already had: "month", or "coffee." and the café
// day (New York) of their first coffee; else null.
export function readNote(value) {
  return /^(coffee\.\d{4}-\d{2}-\d{2}|month)$/.test(String(value || "")) ? String(value) : null;
}

// The note for a coffee that ends at `endsAt`: dated the day it was taken.
export function coffeeNote(endsAt) {
  return `coffee.${cafeDay(new Date(endsAt - COFFEE_PASS_MS))}`;
}

// The one that says most: a month, else the earliest coffee.
export function strongerNote(a, b) {
  if ([a, b].includes("month")) return "month";
  return [a, b].filter(Boolean).sort()[0] || null;
}

export function offerFor(note, { month, year }, now = new Date()) {
  if (note === "month" && month && year) return "coffee-month-year";
  const cameBack = note === "month" || (note && note < `coffee.${cafeDay(now)}`);
  return cameBack && month ? "coffee-month" : "coffee";
}
