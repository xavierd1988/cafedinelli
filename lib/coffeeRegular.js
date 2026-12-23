import { createHmac } from "node:crypto";
import { connectionOf } from "./coffeeConnection.js";

// Which offer a blocked reader sees:
// - no coffee yet: the $2 coffee, one day;
// - after a coffee: $2, or a month at $9.99;
// - after a month (or a year): all three, $2, a month, or a year at $39.99.
// The $2 bill is always there.
// The reader is recognised by a cookie, or by a keyed hash of the internet
// connection, never the address itself. This only picks what is offered; it
// opens nothing, so neither needs to be a secret.
export const REGULAR_COOKIE = "cafe_regular";
export const REGULAR_COOKIE_SECONDS = 400 * 24 * 3600;
const CONNECTION_SECONDS = 60 * 24 * 3600;
const PREFIX = "cafe:coffee:v3:regular:";

// A note is what the reader already had: "coffee" or "month"; else null.
export function readNote(value) {
  return /^(coffee|month)$/.test(String(value || "")) ? String(value) : null;
}

// The one that says most.
export function strongerNote(a, b) {
  return [a, b].includes("month") ? "month" : a || b || null;
}

export function offerFor(note, { month, year }) {
  if (note === "month" && month && year) return "coffee-month-year";
  return note && month ? "coffee-month" : "coffee";
}

// Keeps `note` for this connection when it says more than what is known, and
// returns the stronger of the two.
export async function noteConnection(store, ip, secret, note) {
  const connection = connectionOf(ip);
  if (!connection || !secret) return note;
  const key = PREFIX + createHmac("sha256", secret).update(`regular:${connection}`).digest("base64url").slice(0, 32);
  const known = readNote(await store.get(key));
  const best = strongerNote(known, note);
  if (best && best !== known) await store.set(key, best, { ex: CONNECTION_SECONDS });
  return best;
}
