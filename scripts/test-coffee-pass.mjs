import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CREATOR_COOKIE } from "../lib/creatorLinks.js";
import {
  AD_COFFEE_COOKIE, adCoffeeDue, cafeDay, coffeeConfig, coffeePassSecondsLeft, createCoffeePass, fetchCheckoutSession, freeLookState, isPaidCoffeeSession, paidPlan, coffeePassEndingAt,
  isValidCoffeePass, readCookie, secondsUntilNextCafeDay
} from "../lib/coffeePass.js";

const secret = "sk_test_" + "x".repeat(40);
const noon = new Date("2026-12-22T17:00:00Z"); // 12:00 in New York
const lateNight = new Date("2026-12-23T04:30:00Z"); // 23:30 in New York, still Dec 22
const nextDay = new Date("2026-12-23T05:30:00Z"); // 00:30 in New York, Dec 23

assert.equal(cafeDay(noon), "2026-12-22");
assert.equal(cafeDay(lateNight), "2026-12-22");
assert.equal(cafeDay(nextDay), "2026-12-23");
assert.equal(secondsUntilNextCafeDay(noon), 12 * 3600);
assert.equal(secondsUntilNextCafeDay(lateNight), 30 * 60);

// The paywall stays off until a Stripe Payment Link and key both exist.
assert.equal(coffeeConfig({}).enabled, false);
assert.equal(coffeeConfig({ CAFE_COFFEE_PAYMENT_LINK: "https://buy.stripe.com/test_abc123" }).enabled, false);
assert.equal(coffeeConfig({ CAFE_COFFEE_PAYMENT_LINK: "https://evil.example/pay", STRIPE_SECRET_KEY: secret, CAFE_PAYMENTS: "on" }).enabled, false);
assert.equal(coffeeConfig({ CAFE_COFFEE_PAYMENT_LINK: "https://buy.stripe.com/test_abc123", STRIPE_SECRET_KEY: secret, CAFE_PAYMENTS: "on" }).enabled, true);
// The one switch: without CAFE_PAYMENTS=on the café is free, and the Stripe key stays for the rest.
const free = coffeeConfig({ CAFE_COFFEE_PAYMENT_LINK: "https://buy.stripe.com/test_abc123", STRIPE_SECRET_KEY: secret });
assert.deepEqual([free.enabled, free.ready, free.stripeKey], [false, true, secret]);
assert.equal(coffeeConfig({ CAFE_PAYMENTS: "on" }).enabled, false, "the switch alone never blocks readers without a way to pay");

// A pass lasts 12 hours from the payment, whatever the time zone, and only
// with the right secret.
const pass = createCoffeePass(secret, lateNight);
assert.ok(isValidCoffeePass(pass, secret, lateNight));
assert.ok(isValidCoffeePass(pass, secret, nextDay), "a coffee bought at 23:30 in New York does not stop at midnight");
assert.equal(coffeePassSecondsLeft(pass, secret, lateNight), 12 * 3600);
assert.equal(coffeePassSecondsLeft(pass, secret, new Date(lateNight.getTime() + 11 * 3600_000)), 3600);
assert.equal(isValidCoffeePass(pass, secret, new Date(lateNight.getTime() + 12 * 3600_000)), false);
assert.equal(isValidCoffeePass(createCoffeePass(secret, new Date(noon.getTime() + 366 * 86_400_000)), secret, noon), false, "no pass is longer than a year");
assert.equal(isValidCoffeePass(pass, "sk_test_" + "y".repeat(40), noon), false);
assert.equal(isValidCoffeePass(pass.replace(/.$/, (c) => (c === "A" ? "B" : "A")), secret, noon), false);
assert.equal(isValidCoffeePass("2026-12-22.forged", secret, noon), false);
assert.equal(isValidCoffeePass(`${noon.getTime() + 3600_000}.forged`, secret, noon), false);
assert.equal(isValidCoffeePass(null, secret, noon), false);
assert.equal(readCookie(`a=1; cafe_coffee=${pass}; b=2`, "cafe_coffee"), pass);

// Only a complete, paid, $2+ USD session from the last 12 hours counts.
const paid = { object: "checkout.session", status: "complete", payment_status: "paid", currency: "usd", amount_total: 200, created: Math.floor(noon.getTime() / 1000) };
assert.ok(isPaidCoffeeSession(paid, lateNight));
assert.equal(isPaidCoffeeSession({ ...paid, payment_status: "unpaid" }, noon), false);
assert.equal(isPaidCoffeeSession({ ...paid, status: "open" }, noon), false);
assert.equal(isPaidCoffeeSession({ ...paid, amount_total: 199 }, noon), false);
assert.equal(isPaidCoffeeSession({ ...paid, currency: "eur" }, noon), false);
assert.ok(isPaidCoffeeSession({ ...paid, currency: "eur", amount_total: 185, currency_conversion: { source_currency: "usd", amount_total: 200 } }, noon), "a reader paying in euros still gets the coffee");
assert.equal(isPaidCoffeeSession({ ...paid, currency: "eur", amount_total: 185, currency_conversion: { source_currency: "usd", amount_total: 150 } }, noon), false);
assert.equal(isPaidCoffeeSession({ ...paid, currency: "eur", currency_conversion: { source_currency: "eur", amount_total: 200 } }, noon), false);
assert.ok(isPaidCoffeeSession(paid, new Date(noon.getTime() + 11 * 3600_000)));
assert.equal(isPaidCoffeeSession(paid, new Date(noon.getTime() + 12 * 3600_000)), false, "a payment older than 12 hours opens nothing");
assert.equal(isPaidCoffeeSession(null, noon), false);

// Session ids are checked before any call to Stripe.
let calls = 0;
const fakeFetch = async (url, init) => { calls++; assert.match(url, /^https:\/\/api\.stripe\.com\/v1\/checkout\/sessions\/cs_test_/); assert.equal(init.headers.Authorization, `Bearer ${secret}`); return { ok: true, json: async () => paid }; };
assert.equal(await fetchCheckoutSession("../../v1/charges", secret, fakeFetch), null);
assert.equal(calls, 0);
assert.deepEqual(await fetchCheckoutSession("cs_test_a1B2c3D4e5F6g7", secret, fakeFetch), paid);
assert.equal(calls, 1);

// The free look counts from the first visit of the day; a reload does not reset it.
const first = freeLookState(null, secret, noon);
assert.equal(first.secondsLeft, 75);
assert.match(readFileSync(new URL("../components/CoffeePaywall.jsx", import.meta.url), "utf8"), /FREE_LOOK_MS = 75_000;/, "the browser counts the same time as the server");
assert.ok(first.cookie);
const later = freeLookState(first.cookie, secret, new Date(noon.getTime() + 10_000));
assert.equal(later.secondsLeft, 65);
assert.equal(later.cookie, null, "the start time is kept, not renewed");
// Cleared cookies: the first visit from the same connection still counts, and the new cookie keeps it.
const soonAfter = new Date(noon.getTime() + 20_000);
const cleared = freeLookState(null, secret, soonAfter, noon.getTime());
assert.equal(cleared.secondsLeft, 55);
assert.equal(freeLookState(cleared.cookie, secret, soonAfter).secondsLeft, 55);
// The browser's own earlier start wins over a new connection's.
assert.deepEqual(freeLookState(first.cookie, secret, soonAfter, soonAfter.getTime()), { secondsLeft: 55, cookie: null });
assert.equal(freeLookState(first.cookie, secret, new Date(noon.getTime() + 20_000)).secondsLeft, 55);
assert.equal(freeLookState(first.cookie, secret, new Date(noon.getTime() + 75_000)).secondsLeft, 0);
// A forged or yesterday's cookie starts a fresh count, and is replaced.
assert.equal(freeLookState(first.cookie.replace(/^\d+/, String(noon.getTime() + 3_600_000)), secret, new Date(noon.getTime() + 3_600_000)).cookie !== null, true);
assert.equal(freeLookState(first.cookie, "sk_test_" + "y".repeat(40), noon).cookie !== null, true);
assert.equal(freeLookState(first.cookie, secret, nextDay).secondsLeft, 75);

// The amount paid says what opens: 12 hours, a month or a year.
const DAY = 86_400_000;
const at = noon.getTime();
assert.deepEqual(paidPlan(paid, noon), { plan: "coffee", endsAt: at + 12 * 3600_000 });
assert.deepEqual(paidPlan({ ...paid, amount_total: 999 }, noon), { plan: "month", endsAt: at + 31 * DAY });
assert.deepEqual(paidPlan({ ...paid, amount_total: 3999 }, noon), { plan: "year", endsAt: at + 365 * DAY });
assert.equal(paidPlan({ ...paid, amount_total: 998 }, noon).plan, "coffee");
assert.equal(paidPlan({ ...paid, currency: "eur", amount_total: 920, currency_conversion: { source_currency: "usd", amount_total: 999 } }, noon).plan, "month");
assert.equal(paidPlan({ ...paid, amount_total: 999, payment_status: "unpaid" }, noon), null);
assert.ok(paidPlan({ ...paid, amount_total: 999 }, new Date(at + DAY)));
assert.equal(paidPlan({ ...paid, amount_total: 999 }, new Date(at + 3 * DAY)), null, "an old return link does not hand out the month again");
assert.ok(isValidCoffeePass(coffeePassEndingAt(secret, at + 31 * DAY), secret, new Date(at + 30 * DAY)));
assert.equal(isValidCoffeePass(coffeePassEndingAt(secret, at + 31 * DAY), secret, new Date(at + 31 * DAY)), false);

// Only a visitor from a /c/<name> link gets one free coffee per browser; an ad gives none.
const statusUrl = "https://www.dinelliscafe.com/api/coffee/status";
assert.equal(adCoffeeDue(`${statusUrl}?from=ad`, null), false, "a paid ad alone gives nothing");
assert.equal(adCoffeeDue(`${statusUrl}?from=ad`, `${CREATOR_COOKIE}=sam`), true);
assert.equal(adCoffeeDue(statusUrl, `${CREATOR_COOKIE}=sam`), false);
assert.equal(adCoffeeDue(statusUrl, null), false);
assert.equal(adCoffeeDue(`${statusUrl}?from=ad`, `${CREATOR_COOKIE}=sam; ${AD_COFFEE_COOKIE}=1`), false);

console.log("coffee pass tests ok");
