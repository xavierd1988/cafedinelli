import { createHmac, randomInt } from "node:crypto";
import { COFFEE_PASS_HOURS } from "./coffeePass.js";

// The coffee pass key: after paying, the reader gets a short key such as
// CAFE-7K4M, big and easy to copy down. Typed on another phone or computer,
// it opens the same coffee there until it ends. One key opens at most
// DEVICE_LIMIT other devices; wrong guesses are limited per connection.
export const DEVICE_LIMIT = 5;
export const TRY_LIMIT = 8;
export const TRY_WINDOW_SECONDS = 10 * 60;
// No 0/O, 1/I/L: nothing to confuse when copying by hand.
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const KEY_LENGTH = 4;
const MAX_PASS_MS = COFFEE_PASS_HOURS * 3600 * 1000 + 60_000;
const PREFIX = "cafe:coffee:v2:";

function hash(secret, context, value) {
  return createHmac("sha256", secret).update(`${context}:${value}`).digest("base64url").slice(0, 32);
}
const decode = (value) => (typeof value === "string" ? JSON.parse(value) : value);
const ttlSeconds = (endsAt, now) => Math.max(1, Math.ceil((endsAt - now) / 1000));
const validEnd = (endsAt, now) => Number.isSafeInteger(endsAt) && endsAt > now && endsAt - now <= MAX_PASS_MS;

// "cafe 7k4m", "CAFE-7K4M", "7K4M" → "7K4M"; anything else → null.
export function normalizePassKey(input) {
  const letters = String(input || "").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^CAFE/, "");
  if (letters.length !== KEY_LENGTH || [...letters].some((c) => !ALPHABET.includes(c))) return null;
  return letters;
}
export const showPassKey = (key) => `CAFE-${key}`;

// The key of this coffee (made once, the same on every device that has it).
export async function passKeyFor(store, pass, endsAt, secret, now = Date.now()) {
  if (!pass || !secret || !validEnd(endsAt, now)) return null;
  const mine = PREFIX + "pass:" + hash(secret, "pass", pass);
  const existing = decode(await store.get(mine))?.key;
  if (normalizePassKey(existing)) return existing;
  for (let attempt = 0; attempt < 8; attempt++) {
    const key = Array.from({ length: KEY_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
    const taken = !(await store.set(PREFIX + "key:" + hash(secret, "key", key), { endsAt, pass: hash(secret, "pass", pass) }, { nx: true, ex: ttlSeconds(endsAt, now) }));
    if (taken) continue;
    await store.set(mine, { key }, { ex: ttlSeconds(endsAt, now) });
    return key;
  }
  return null;
}

// Typed on another device. Returns { endsAt } or { error: "wrong" | "tries" | "full" }.
export async function redeemPassKey(store, input, who, secret, now = Date.now()) {
  // Every attempt takes one of TRY_LIMIT slots for this connection, for ten minutes.
  let slot = false;
  const tries = PREFIX + "tries:" + hash(secret, "who", who || "unknown");
  for (let i = 1; i <= TRY_LIMIT && !slot; i++) slot = Boolean(await store.set(`${tries}:${i}`, 1, { nx: true, ex: TRY_WINDOW_SECONDS }));
  if (!slot) return { error: "tries" };
  const key = normalizePassKey(input);
  if (!key) return { error: "wrong" };
  const entry = decode(await store.get(PREFIX + "key:" + hash(secret, "key", key)));
  const endsAt = Number(entry?.endsAt);
  if (!entry || !validEnd(endsAt, now)) return { error: "wrong" };
  let device = false;
  for (let i = 1; i <= DEVICE_LIMIT && !device; i++) {
    device = Boolean(await store.set(`${PREFIX}device:${entry.pass}:${i}`, 1, { nx: true, ex: ttlSeconds(endsAt, now) }));
  }
  if (!device) return { error: "full" };
  return { endsAt };
}
