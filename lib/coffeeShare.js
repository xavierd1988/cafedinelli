import { createHmac, randomBytes } from "node:crypto";
import { COFFEE_PASS_HOURS } from "./coffeePass.js";

// A $2 coffee opens in other browsers too, two ways:
// 1. Same internet connection: for the 12 hours, the café remembers the
//    connection that paid (only a keyed hash of its address, never the address
//    itself), so another browser at the same home opens the coffee on its own.
// 2. Elsewhere (a phone on 4G): the blocked browser shows a QR code; the
//    reader scans it with the device that paid, and the coffee opens on the
//    blocked one. One coffee opens on at most SHARE_LIMIT other devices.
export const SHARE_LIMIT = 3;
export const CLAIM_SECONDS = 10 * 60;
const MAX_PASS_MS = COFFEE_PASS_HOURS * 3600 * 1000 + 60_000;
const IP_PREFIX = "cafe:coffee:v1:ip:";
const CLAIM_PREFIX = "cafe:coffee:v1:claim:";
const SLOT_PREFIX = "cafe:coffee:v1:share:";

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
const validEnd = (endsAt, now) => Number.isSafeInteger(endsAt) && endsAt > now && endsAt - now <= MAX_PASS_MS;

export async function rememberPaidConnection(store, ip, secret, endsAt, now = Date.now()) {
  const connection = connectionOf(ip);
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

export function isClaimCode(code) {
  return /^[A-Za-z0-9_-]{32}$/.test(String(code || ""));
}

export async function createClaim(store) {
  const code = randomBytes(24).toString("base64url");
  await store.set(CLAIM_PREFIX + code, { state: "pending" }, { ex: CLAIM_SECONDS });
  return code;
}

// Run on the device that paid, after it scanned the QR code. `pass` is its
// coffee cookie (already checked), `endsAt` when that coffee ends.
// Returns "ok", "expired" (no such pending code) or "full".
export async function approveClaim(store, code, pass, endsAt, secret, now = Date.now()) {
  if (!isClaimCode(code) || !validEnd(endsAt, now)) return "expired";
  const claim = await store.get(CLAIM_PREFIX + code);
  const state = typeof claim === "string" ? JSON.parse(claim)?.state : claim?.state;
  if (state === "ok") return "ok";
  if (state !== "pending") return "expired";
  const coffee = hash(secret, "pass", pass);
  let slot = false;
  for (let i = 1; i <= SHARE_LIMIT && !slot; i++) {
    slot = Boolean(await store.set(`${SLOT_PREFIX}${coffee}:${i}`, code, { nx: true, ex: ttlSeconds(endsAt, now) }));
  }
  if (!slot) return "full";
  await store.set(CLAIM_PREFIX + code, { state: "ok", endsAt }, { ex: CLAIM_SECONDS });
  return "ok";
}

// Run by the blocked device while it shows the QR code: when the coffee ends
// once approved (the code then stops working), or 0 while still waiting.
export async function takeApprovedClaim(store, code, now = Date.now()) {
  if (!isClaimCode(code)) return 0;
  const raw = await store.get(CLAIM_PREFIX + code);
  const claim = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (claim?.state !== "ok" || !validEnd(Number(claim.endsAt), now)) return 0;
  await store.del(CLAIM_PREFIX + code);
  return Number(claim.endsAt);
}
