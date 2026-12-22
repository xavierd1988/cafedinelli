import { createHmac, timingSafeEqual } from "node:crypto";

// "Buy a coffee": after a short free look, reading and chatting at the café
// costs $2 for 12 hours from the payment, wherever the reader lives. Payment goes through a Stripe Payment
// Link (Apple Pay, Google Pay and cards). The paywall stays off until both
// settings exist, so the site never blocks readers without a way to pay.

export const COFFEE_COOKIE = "cafe_coffee";
export const FREE_LOOK_COOKIE = "cafe_free_look";
export const FREE_LOOK_SECONDS = 20;
export const COFFEE_PRICE_CENTS = 200;
export const COFFEE_PASS_HOURS = 12;
const COFFEE_PASS_MS = COFFEE_PASS_HOURS * 3600 * 1000;
const TIME_ZONE = "America/New_York";
const CONTEXT = "cafe-coffee-pass-v2";
const FREE_LOOK_CONTEXT = "cafe-free-look-v1";

export function coffeeConfig(env = process.env) {
  const paymentLink = String(env.CAFE_COFFEE_PAYMENT_LINK || "").trim();
  const stripeKey = String(env.STRIPE_SECRET_KEY || "").trim();
  const validLink = /^https:\/\/(buy\.stripe\.com|checkout\.stripe\.com)\/[A-Za-z0-9_/-]+$/.test(paymentLink);
  return {
    enabled: validLink && stripeKey.length >= 20,
    paymentLink: validLink ? paymentLink : null,
    stripeKey: stripeKey || null
  };
}

// The café day: YYYY-MM-DD in New York.
export function cafeDay(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (type) => parts.find((part) => part.type === type)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

// Seconds until the next midnight in New York (the pass ends with the day).
export function secondsUntilNextCafeDay(now = new Date()) {
  const today = cafeDay(now);
  let low = 1, high = 26 * 3600;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (cafeDay(new Date(now.getTime() + mid * 1000)) === today) low = mid + 1;
    else high = mid;
  }
  return low;
}

function signature(secret, payload) {
  return createHmac("sha256", secret).update(`${CONTEXT}\0${payload}`).digest("base64url");
}

// The pass keeps when it ends: 12 hours after the payment.
export function createCoffeePass(secret, paidAt = new Date()) {
  return coffeePassEndingAt(secret, paidAt.getTime() + COFFEE_PASS_MS);
}

// The same coffee, handed to another browser: it ends when the first one does.
export function coffeePassEndingAt(secret, endsAt) {
  if (!secret || !Number.isSafeInteger(endsAt)) return null;
  const payload = String(endsAt);
  return `${payload}.${signature(secret, payload)}`;
}

// When this pass ends (ms), or 0 when it is missing, forged or over.
export function coffeePassEndsAt(value, secret, now = new Date()) {
  const left = coffeePassSecondsLeft(value, secret, now);
  return left > 0 ? Number(String(value).split(".")[0]) : 0;
}

// Seconds of coffee left on this pass now (0 when missing, forged or over).
export function coffeePassSecondsLeft(value, secret, now = new Date()) {
  if (!value || !secret || typeof value !== "string" || value.length > 200) return 0;
  const [payload, sig, extra] = value.split(".");
  if (!/^\d{1,16}$/.test(payload || "") || !sig || extra !== undefined) return 0;
  const expected = Buffer.from(signature(secret, payload));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return 0;
  const left = Number(payload) - now.getTime();
  if (left <= 0 || left > COFFEE_PASS_MS + 60_000) return 0;
  return Math.ceil(left / 1000);
}

export function isValidCoffeePass(value, secret, now = new Date()) {
  return coffeePassSecondsLeft(value, secret, now) > 0;
}

// The free look is counted once per café day, from the first visit: a signed
// cookie keeps when it started, so reloading the page does not give another
// 20 seconds. Returns the seconds left now and the cookie value to keep.
export function freeLookState(value, secret, now = new Date()) {
  const started = readFreeLookStart(value, secret, now);
  const startedAt = started ?? now.getTime();
  const left = Math.max(0, FREE_LOOK_SECONDS - Math.floor((now.getTime() - startedAt) / 1000));
  return { secondsLeft: Math.min(FREE_LOOK_SECONDS, left), cookie: started === null ? signFreeLook(secret, startedAt) : null };
}

function signFreeLook(secret, startedAt) {
  const payload = String(startedAt);
  return `${payload}.${createHmac("sha256", secret).update(`${FREE_LOOK_CONTEXT}\0${payload}`).digest("base64url")}`;
}

function readFreeLookStart(value, secret, now) {
  if (!value || !secret || typeof value !== "string" || value.length > 200) return null;
  const [payload, sig, extra] = value.split(".");
  if (!/^\d{1,16}$/.test(payload || "") || !sig || extra !== undefined) return null;
  const expected = Buffer.from(signFreeLook(secret, Number(payload)).split(".")[1]);
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  const startedAt = Number(payload);
  // Yesterday's free look, or one dated in the future, does not count.
  if (startedAt > now.getTime() + 60_000 || cafeDay(new Date(startedAt)) !== cafeDay(now)) return null;
  return startedAt;
}

export function readCookie(header, name) {
  for (const part of String(header || "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

// A Checkout Session from the café's Payment Link counts when it is paid,
// at least $2 in USD, and was paid less than 12 hours ago. With Stripe's
// Adaptive Pricing a reader abroad may pay in their own currency: the session
// then keeps the original dollar amount in currency_conversion.
function paidDollarCents(session) {
  if (String(session.currency || "").toLowerCase() === "usd") return Number(session.amount_total);
  const conversion = session.currency_conversion;
  if (conversion && String(conversion.source_currency || "").toLowerCase() === "usd") return Number(conversion.amount_total);
  return NaN;
}

export function isPaidCoffeeSession(session, now = new Date()) {
  if (!session || typeof session !== "object") return false;
  const created = Number(session.created);
  return session.object === "checkout.session"
    && session.status === "complete"
    && session.payment_status === "paid"
    && paidDollarCents(session) >= COFFEE_PRICE_CENTS
    && Number.isFinite(created)
    && created * 1000 <= now.getTime() + 60_000
    && now.getTime() - created * 1000 < COFFEE_PASS_MS;
}

export async function fetchCheckoutSession(sessionId, stripeKey, fetchImpl = fetch) {
  if (!/^cs_(live|test)_[A-Za-z0-9]{10,200}$/.test(String(sessionId || ""))) return null;
  const response = await fetchImpl(`https://api.stripe.com/v1/checkout/sessions/${sessionId}`, {
    headers: { Authorization: `Bearer ${stripeKey}` },
    cache: "no-store"
  });
  if (!response.ok) return null;
  return response.json();
}
