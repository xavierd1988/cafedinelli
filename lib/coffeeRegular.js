import { createHmac } from "node:crypto";
import { connectionOf } from "./coffeeConnection.js";

// Which offer a blocked reader sees:
// - first day at the café: the $2 coffee;
// - back another day, or after a first coffee: $2, or a month at $9.99;
// - back after a month (or a year): a month, or a year at $39.99.
// The reader is recognised by a cookie, or by a keyed hash of the internet
// connection, never the address itself. This only picks what is offered; it
// opens nothing, so neither needs to be a secret.
export const REGULAR_COOKIE = "cafe_regular";
export const REGULAR_COOKIE_SECONDS = 400 * 24 * 3600;
const CONNECTION_SECONDS = 60 * 24 * 3600;
const PREFIX = "cafe:coffee:v3:regular:";

// A note is the café day of the first visit ("2026-12-23"), "coffee" or "month".
export function readNote(value) {
  return /^(coffee|month|\d{4}-\d{2}-\d{2})$/.test(String(value || "")) ? String(value) : null;
}
const rank = (note) => (note === "month" ? 3 : note === "coffee" ? 2 : note ? 1 : 0);

// The one that says most; between two first visits, the earlier.
export function strongerNote(a, b) {
  if (rank(a) !== rank(b)) return rank(a) > rank(b) ? a : b;
  return rank(a) === 1 && b < a ? b : a;
}

export function offerFor(note, today, { month, year }) {
  if (note === "month" && month && year) return "month-year";
  const back = rank(note) >= 2 || (rank(note) === 1 && note < today);
  return back && month ? "coffee-month" : "coffee";
}

// Keeps `note` for this connection when it says more than what is known, and
// returns the stronger of the two.
export async function noteConnection(store, ip, secret, note) {
  const connection = connectionOf(ip);
  if (!connection || !secret) return note;
  const key = PREFIX + createHmac("sha256", secret).update(`regular:${connection}`).digest("base64url").slice(0, 32);
  const known = readNote(await store.get(key));
  const best = strongerNote(known, note);
  if (best !== known) await store.set(key, best, { ex: CONNECTION_SECONDS });
  return best;
}
