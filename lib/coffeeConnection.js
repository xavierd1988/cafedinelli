import { createHmac } from "node:crypto";
import { COFFEE_PASS_MS, cafeDay, secondsUntilNextCafeDay } from "./coffeePass.js";

// Same internet connection, same coffee: for its 12 hours the café remembers
// the connection that paid (only a keyed hash of its address, never the
// address itself), so another browser at the same home opens the coffee on
// its own. Elsewhere (a phone on 4G), the pass key does it (see coffeeKey).
// A month or a year is shared 12 hours at a time, renewed at each visit of the
// reader who paid: a connection changes hands, and a library or a café must not
// hand out a whole month to everyone who walks in.
const MAX_SHARE_MS = COFFEE_PASS_MS + 60_000;
const IP_PREFIX = "cafe:coffee:v1:ip:";
const LOOK_PREFIX = "cafe:coffee:v1:look:";

function hash(secret, context, value) {
  return createHmac("sha256", secret).update(`${context}:${value}`).digest("base64url").slice(0, 32);
}

// One home shares one IPv4 address; with IPv6 each device has its own
// address inside the home's /64 network, so only that prefix counts.
export function connectionOf(ip) {
  const value = String(ip || "").trim().toLowerCase();
  if (!value || value === "unknown" || value === "127.0.0.1" || value === "::1") return null;
  const mapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return mapped[1];
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) return value;
  if (!value.includes(":") || !/^[0-9a-f:]+$/.test(value)) return null;
  const [head, tail = ""] = value.split("::");
  const left = head ? head.split(":") : [];
  const right = value.includes("::") && tail ? tail.split(":") : [];
  const groups = value.includes("::") ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right] : left;
  if (groups.length !== 8) return null;
  return groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

const ttlSeconds = (endsAt, now) => Math.max(1, Math.ceil((endsAt - now) / 1000));
const validEnd = (endsAt, now) => Number.isSafeInteger(endsAt) && endsAt > now && endsAt - now <= MAX_SHARE_MS;

export async function rememberPaidConnection(store, ip, secret, passEndsAt, now = Date.now()) {
  const connection = connectionOf(ip);
  const endsAt = Math.min(passEndsAt, now + COFFEE_PASS_MS);
  if (!connection || !secret || !validEnd(endsAt, now)) return false;
  await store.set(IP_PREFIX + hash(secret, "ip", connection), endsAt, { ex: ttlSeconds(endsAt, now) });
  return true;
}

// When the coffee paid from this connection ends, or 0.
export async function paidConnectionEndsAt(store, ip, secret, now = Date.now()) {
  const connection = connectionOf(ip);
  if (!connection || !secret) return 0;
  const endsAt = Number(await store.get(IP_PREFIX + hash(secret, "ip", connection)));
  return validEnd(endsAt, now) ? endsAt : 0;
}

// When today's free look started for this connection (ms): the first visit of
// the café day sets it, and it is forgotten at midnight in New York. null when
// the connection is not known. Again only a keyed hash of the address is kept.
export async function freeLookStartHere(store, ip, secret, now = Date.now()) {
  const connection = connectionOf(ip);
  if (!connection || !secret) return null;
  const at = new Date(now);
  const key = LOOK_PREFIX + hash(secret, "look", `${cafeDay(at)}:${connection}`);
  if (await store.set(key, now, { nx: true, ex: Math.max(1, secondsUntilNextCafeDay(at)) })) return now;
  const startedAt = Number(await store.get(key));
  return Number.isSafeInteger(startedAt) && startedAt > 0 && startedAt <= now ? startedAt : null;
}
