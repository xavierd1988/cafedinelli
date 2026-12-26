import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { COFFEE_COOKIE, coffeePassEndingAt, coffeePassSecondsLeft } from "../lib/coffeePass.js";
import { CREATOR_COOKIE } from "../lib/creatorLinks.js";

// While the café is free (no CAFE_PAYMENTS=on), with Stripe still set up.
// Storage is not reachable here: none of this may need it.
const secret = "sk_test_" + "x".repeat(40);
delete process.env.CAFE_PAYMENTS;
process.env.STRIPE_SECRET_KEY = secret;
process.env.CAFE_COFFEE_PAYMENT_LINK = "https://buy.stripe.com/coffee";
process.env.CAFE_MONTH_PAYMENT_LINK = "https://buy.stripe.com/month";
const { GET: status } = await import("../app/api/coffee/status/route.js");
const { GET: back } = await import("../app/api/coffee/return/route.js");
const site = "https://www.dinelliscafe.com";
const visit = async (cookie = "", query = "") => {
  const response = await status(new Request(`${site}/api/coffee/status${query}`, { headers: { cookie, "x-real-ip": "203.0.113.7" } }));
  return { ...(await response.json()), cookies: response.headers.getSetCookie() };
};

// Nobody is asked to pay: newcomers, regulars, or readers whose free look was used up.
for (const cookie of ["", "cafe_regular=month", `cafe_free_look=${Date.now() - 3600_000}.x`]) {
  const seen = await visit(cookie);
  assert.deepEqual([seen.enabled, seen.unlocked, seen.paymentLink, seen.monthLink, seen.offer, seen.passKey], [false, true, null, null, null, null], cookie);
  assert.deepEqual(seen.cookies, [], "no free look is counted");
}
// A creator's visitor keeps their first free coffee for the day payments return.
assert.deepEqual((await visit(`${CREATOR_COOKIE}=sam`, "?from=ad")).cookies, []);

// A month already paid keeps its own end.
const endsAt = Date.now() + 20 * 24 * 3600_000;
const month = await visit(`${COFFEE_COOKIE}=${coffeePassEndingAt(secret, endsAt)}`);
assert.deepEqual([month.enabled, month.unlocked, month.coffeeEndsAt], [false, true, endsAt]);

// Someone who was on the Stripe page when the café became free gets what they paid for.
const session = { object: "checkout.session", status: "complete", payment_status: "paid", currency: "usd", amount_total: 999, created: Math.floor(Date.now() / 1000) };
const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  if (String(url).startsWith("https://api.stripe.com/")) return { ok: true, json: async () => session };
  throw new Error("offline");
};
const paid = await back(new Request(`${site}/api/coffee/return?session_id=cs_test_a1B2c3D4e5F6g7`, { headers: { "x-real-ip": "203.0.113.7" } }));
globalThis.fetch = realFetch;
assert.equal(new URL(paid.headers.get("location")).searchParams.get("coffee"), "paid");
const pass = paid.headers.getSetCookie().find((line) => line.startsWith(`${COFFEE_COOKIE}=`)).split(";")[0].split("=")[1];
assert.ok(coffeePassSecondsLeft(pass, secret) > 30 * 24 * 3600);

// In the browser: the window needs "enabled"; a pass key alone only shows the key.
const paywall = readFileSync(new URL("../components/CoffeePaywall.jsx", import.meta.url), "utf8");
assert.match(paywall, /if \(cancelled \|\| !\(status\?\.passKey \|\| \(status\?\.enabled && status\.paymentLink\)\)\) return;/);

console.log("free café tests ok");
