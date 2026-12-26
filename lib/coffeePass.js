import { createHmac, timingSafeEqual } from "node:crypto";
import { CREATOR_COOKIE } from "./creatorLinks.js";

// "Buy a coffee": after a short free look, reading and chatting at the café
// costs $2 for 12 hours from the payment, wherever the reader lives. Readers
// who come back can also take a month ($9.99), then a year ($39.99). Each is
// one payment through a Stripe Payment Link (Apple Pay, Google Pay, cards) and
// never renews on its own. The paywall stays off until the coffee link and the
// Stripe key exist, so the site never blocks readers without a way to pay.

// The one switch. Taken down on 2026-12-25 at the owner's request: the website
// is free for everyone, to bring people in first. To charge again, set
// CAFE_PAYMENTS=on in Vercel and redeploy. Everything else stays in place: the
// links, the key, and the passes of readers who already paid.
const paymentsOn = (env) => String(env.CAFE_PAYMENTS || "").trim() === "on";

export const COFFEE_COOKIE = "cafe_coffee";
export const FREE_LOOK_COOKIE = "cafe_free_look";
export const FREE_LOOK_SECONDS = 75; // the browser counts the same: FREE_LOOK_MS in CoffeePaywall.jsx
// Only visitors who come through a /c/<name> link get their first coffee free,
// because those links were sent out with that promise. Other paid ads give
// nothing. This cookie keeps it to once per browser for 90 days.
export const AD_COFFEE_COOKIE = "cafe_ad_coffee";
export const AD_COFFEE_COOKIE_SECONDS = 90 * 24 * 3600;
export const COFFEE_PRICE_CENTS = 200;
export const COFFEE_PASS_HOURS = 12;
export const COFFEE_PASS_MS = COFFEE_PASS_HOURS * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;
// Longest first: the amount paid says which one it is.
export const PLANS = [
  { id: "year", cents: 3999, ms: 365 * DAY_MS },
  { id: "month", cents: 999, ms: 31 * DAY_MS },
  { id: "coffee", cents: COFFEE_PRICE_CENTS, ms: COFFEE_PASS_MS }
];
export const MAX_PASS_MS = PLANS[0].ms + 60_000;
// A month or year is handed out only soon after paying; later, or on another
// device, the pass key opens it. An old return link is then worth nothing.
const LONG_PLAN_PICKUP_MS = 2 * DAY_MS;
const TIME_ZONE = "America/New_York";
const CONTEXT = "cafe-coffee-pass-v2";
const FREE_LOOK_CONTEXT = "cafe-free-look-v1";

function stripeLink(value) {
  const link = String(value || "").trim();
  return /^https:\/\/(buy\.stripe\.com|checkout\.stripe\.com)\/[A-Za-z0-9_/-]+$/.test(link) ? link : null;
}

export function coffeeConfig(env = process.env) {
  const paymentLink = stripeLink(env.CAFE_COFFEE_PAYMENT_LINK);
  const stripeKey = String(env.STRIPE_SECRET_KEY || "").trim();
  // ready: a payment can be checked. enabled: the café also asks for one.
  const ready = Boolean(paymentLink) && stripeKey.length >= 20;
  return {
    ready,
    enabled: ready && paymentsOn(env),
    paymentLink,
    monthLink: stripeLink(env.CAFE_MONTH_PAYMENT_LINK),
    yearLink: stripeLink(env.CAFE_YEAR_PAYMENT_LINK),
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
  if (left <= 0 || left > MAX_PASS_MS) return 0;
  return Math.ceil(left / 1000);
}

export function isValidCoffeePass(value, secret, now = new Date()) {
  return coffeePassSecondsLeft(value, secret, now) > 0;
}

// The free look is counted once per café day, from the first visit: a signed
// cookie keeps when it started, so reloading the page does not give another
// free look. When today's first visit from the same connection is known (see
// freeLookStartHere), the earlier start wins, so clearing cookies or a private
// window gives nothing more either. Returns the seconds left and the cookie to keep.
export function freeLookState(value, secret, now = new Date(), connectionStart = null) {
  const started = readFreeLookStart(value, secret, now);
  const startedAt = Math.min(started ?? now.getTime(), connectionStart ?? Infinity);
  const left = Math.max(0, FREE_LOOK_SECONDS - Math.floor((now.getTime() - startedAt) / 1000));
  return { secondsLeft: Math.min(FREE_LOOK_SECONDS, left), cookie: started !== startedAt ? signFreeLook(secret, startedAt) : null };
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

// Whether this visitor came through a /c/<name> link and may still get the gift.
export function adCoffeeDue(url, cookies) {
  return new URL(url).searchParams.get("from") === "ad"
    && Boolean(readCookie(cookies, CREATOR_COOKIE)) && !readCookie(cookies, AD_COFFEE_COOKIE);
}

export function readCookie(header, name) {
  for (const part of String(header || "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

// A Checkout Session from the café's Payment Links counts when it is paid, at
// least $2 in USD, and its time is not over. With Stripe's
// Adaptive Pricing a reader abroad may pay in their own currency: the session
// then keeps the original dollar amount in currency_conversion.
function paidDollarCents(session) {
  if (String(session.currency || "").toLowerCase() === "usd") return Number(session.amount_total);
  const conversion = session.currency_conversion;
  if (conversion && String(conversion.source_currency || "").toLowerCase() === "usd") return Number(conversion.amount_total);
  return NaN;
}

// What this payment opens: { plan: "coffee" | "month" | "year", endsAt }, or null.
export function paidPlan(session, now = new Date()) {
  if (!session || typeof session !== "object") return null;
  if (session.object !== "checkout.session" || session.status !== "complete" || session.payment_status !== "paid") return null;
  const cents = paidDollarCents(session);
  const plan = PLANS.find((item) => cents >= item.cents);
  const paidAt = Number(session.created) * 1000;
  if (!plan || !Number.isSafeInteger(paidAt) || paidAt > now.getTime() + 60_000) return null;
  const age = now.getTime() - paidAt;
  if (age >= Math.min(plan.ms, plan.id === "coffee" ? plan.ms : LONG_PLAN_PICKUP_MS)) return null;
  return { plan: plan.id, endsAt: paidAt + plan.ms };
}

export function isPaidCoffeeSession(session, now = new Date()) {
  return paidPlan(session, now) !== null;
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
