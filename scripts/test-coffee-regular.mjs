import assert from "node:assert/strict";
import { COFFEE_COOKIE, COFFEE_PASS_MS, cafeDay, coffeePassEndingAt, createCoffeePass } from "../lib/coffeePass.js";
import { REGULAR_COOKIE, coffeeNote, offerFor, readNote, strongerNote } from "../lib/coffeeRegular.js";
import { isTuffDay } from "../lib/coffeeMike.js";

const links = { month: "m", year: "y" };
const day1 = new Date("2026-12-24T23:00:00Z"); // 6 PM in New York
const day2 = new Date("2026-12-25T13:00:00Z"); // 8 AM the next morning
const had = "coffee.2026-12-24";
assert.equal(offerFor(null, links, day1), "coffee", "nothing yet: only the $2 coffee");
assert.equal(offerFor(had, links, day1), "coffee", "the same day, once the coffee is over: still only the coffee");
assert.equal(offerFor(had, links, new Date("2026-12-25T04:59:00Z")), "coffee", "11:59 PM in New York is the same day");
assert.equal(offerFor(had, links, new Date("2026-12-25T05:00:00Z")), "coffee-month", "midnight in New York: another day");
assert.equal(offerFor(had, links, day2), "coffee-month", "back on another day");
assert.equal(offerFor("month", links, day2), "coffee-month-year", "after a month: all three");
assert.equal(offerFor("month", { month: "m", year: null }, day2), "coffee-month");
assert.equal(offerFor("month", { month: null, year: null }, day2), "coffee");
assert.equal(offerFor(had, { month: null, year: null }, day2), "coffee");

assert.equal(coffeeNote(day1.getTime() + COFFEE_PASS_MS), had, "dated the day it was taken, not the day it ends");

assert.equal(strongerNote("month", had), "month");
assert.equal(strongerNote(had, "month"), "month");
assert.equal(strongerNote(null, had), had);
assert.equal(strongerNote("coffee.2026-12-30", had), had, "the first coffee counts, so a second one does not start over");
assert.equal(strongerNote(null, null), null);
assert.equal(readNote(had), had);
assert.equal(readNote("month"), "month");
for (const no of ["coffee", "month; x", "2026-12-23", "coffee.today", null]) assert.equal(readNote(no), null, String(no));

// The status route: only this browser's own cookie counts. (Storage is not
// reachable here, and the offer must not need it.)
const secret = "sk_test_" + "x".repeat(40);
process.env.STRIPE_SECRET_KEY = secret;
process.env.CAFE_PAYMENTS = "on";
process.env.CAFE_COFFEE_PAYMENT_LINK = "https://buy.stripe.com/coffee";
process.env.CAFE_MONTH_PAYMENT_LINK = "https://buy.stripe.com/month";
process.env.CAFE_YEAR_PAYMENT_LINK = "https://buy.stripe.com/year";
const { GET } = await import("../app/api/coffee/status/route.js");
const visit = async (cookie = "") => {
  const response = await GET(new Request("https://www.dinelliscafe.com/api/coffee/status", { headers: { cookie, "x-real-ip": "203.0.113.7" } }));
  const note = response.headers.getSetCookie().find((line) => line.startsWith(`${REGULAR_COOKIE}=`))?.split(";")[0].split("=")[1];
  return { ...(await response.json()), note };
};
const today = cafeDay(new Date());
const month = await visit(`${COFFEE_COOKIE}=${coffeePassEndingAt(secret, Date.now() + 20 * 24 * 3600 * 1000)}`);
assert.deepEqual([month.unlocked, month.note], [true, "month"]);
const paid = await visit(`${COFFEE_COOKIE}=${createCoffeePass(secret)}`);
assert.deepEqual([paid.unlocked, paid.note], [true, `coffee.${today}`]);
const newcomer = await visit();
assert.deepEqual([newcomer.offer, newcomer.note], ["coffee", undefined], "a newcomer, even after others paid on this connection");
assert.equal((await visit("cafe_had=month")).offer, "coffee", "the first cookie, shared by connection, no longer counts");
assert.equal((await visit(`${REGULAR_COOKIE}=coffee.${today}`)).offer, "coffee", "the same day");
assert.equal((await visit(`${REGULAR_COOKIE}=coffee.2026-12-01`)).offer, "coffee-month", "another day");
assert.equal((await visit(`${REGULAR_COOKIE}=month`)).offer, "coffee-month-year");

// Mike: only "tuff day" or "tough day".
for (const yes of ["Tuff day", "Tough day", "tough day!", "tuff day.", "TUFF DAY", "I had a tuff day", "tuffday"]) assert.ok(isTuffDay(yes), yes);
for (const no of ["", null, "fine", "good day", "tuff", "tough", "how are you?", "tuffest daylight"]) assert.equal(isTuffDay(no), false, String(no));

console.log("coffee regular tests ok");
