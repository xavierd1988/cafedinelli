import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { readCookie } from "./coffeePass.js";

// The café's own switches (mute the owner's notifications, the Pixoo screen)
// sit on the public page, so the server asks who is there. The owner proves it
// once per browser: a six-digit code goes to the owner's Telegram, is typed at
// the cash register, and a signed cookie then remembers this browser.
export const OWNER_COOKIE = "cafe_owner";
export const OWNER_SECONDS = 365 * 24 * 3600;
export const CODE_SECONDS = 10 * 60;
export const CODE_TRIES = 5;
export const CODES_PER_DAY = 6;
const PREFIX = "cafe:owner:v1:";
const CONTEXT = "cafe-owner-v1";

const sign = (secret, kind, value) => createHmac("sha256", secret).update(`${CONTEXT}\0${kind}\0${value}`).digest("base64url");
function same(a, b) {
  const left = Buffer.from(String(a)), right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
}
const decode = (value) => (typeof value === "string" ? JSON.parse(value) : value);
const secretFrom = (env) => String(env.CRON_SECRET || "").trim();

export function ownerCookieValue(secret, now = Date.now()) {
  const endsAt = String(now + OWNER_SECONDS * 1000);
  return `${endsAt}.${sign(secret, "cookie", endsAt)}`;
}

export function isOwner(request, env = process.env, now = Date.now()) {
  const secret = secretFrom(env);
  const value = readCookie(request.headers.get("cookie"), OWNER_COOKIE);
  if (!secret || !value || value.length > 200) return false;
  const [endsAt, sig, extra] = value.split(".");
  if (!/^\d{1,16}$/.test(endsAt || "") || !sig || extra !== undefined) return false;
  return same(sig, sign(secret, "cookie", endsAt)) && Number(endsAt) > now;
}

export function ownerRejection(request) {
  return isOwner(request) ? null
    : Response.json({ error: "owner_only" }, { status: 403, headers: { "Cache-Control": "no-store" } });
}

// Debug and collection routes run by a program: same key as the cron routes.
export function cronRejection(request, env = process.env) {
  const secret = secretFrom(env);
  return secret && same(request.headers.get("authorization") || "", `Bearer ${secret}`) ? null
    : Response.json({ error: "unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } });
}

// Sends a new code, unless one is still waiting or the day's codes are used up.
export async function sendOwnerCode(store, send, secret, now = Date.now()) {
  if (!secret) return { error: "unavailable" };
  if (await store.get(PREFIX + "code")) return { sent: true };
  const day = new Date(now).toISOString().slice(0, 10);
  let slot = 0;
  for (let i = 1; i <= CODES_PER_DAY && !slot; i++) {
    if (await store.set(`${PREFIX}sent:${day}:${i}`, 1, { nx: true, ex: 2 * 24 * 3600 })) slot = i;
  }
  if (!slot) return { error: "tries" };
  const code = String(randomInt(1_000_000)).padStart(6, "0");
  const id = `${day}:${slot}`;
  const kept = await store.set(PREFIX + "code", { id, hash: sign(secret, "code", `${id}:${code}`) }, { nx: true, ex: CODE_SECONDS });
  if (!kept) return { sent: true };
  if (!(await send(code))) {
    await store.del(PREFIX + "code");
    return { error: "unavailable" };
  }
  return { sent: true };
}

// A code works once, for ten minutes, with CODE_TRIES tries in all.
export async function redeemOwnerCode(store, input, secret) {
  const entry = secret ? decode(await store.get(PREFIX + "code")) : null;
  if (!entry?.hash || !/^\d{6}$/.test(String(input || ""))) return false;
  let slot = false;
  for (let i = 1; i <= CODE_TRIES && !slot; i++) {
    slot = Boolean(await store.set(`${PREFIX}try:${entry.id}:${i}`, 1, { nx: true, ex: CODE_SECONDS }));
  }
  if (!slot || !same(entry.hash, sign(secret, "code", `${entry.id}:${input}`))) return false;
  // Only one browser can use it, even when two send it together.
  if (!(await store.set(`${PREFIX}used:${entry.id}`, 1, { nx: true, ex: CODE_SECONDS }))) return false;
  await store.del(PREFIX + "code");
  return true;
}
