import assert from "node:assert/strict";
import { noteConnection, offerFor, readNote, strongerNote } from "../lib/coffeeRegular.js";
import { isTuffDay } from "../lib/coffeeMike.js";

const links = { month: "m", year: "y" };
const today = "2026-12-23";
assert.equal(offerFor(null, today, links), "coffee");
assert.equal(offerFor(today, today, links), "coffee", "first day: only the $2 coffee");
assert.equal(offerFor("2026-12-22", today, links), "coffee-month", "back another day");
assert.equal(offerFor("coffee", today, links), "coffee-month", "back after a coffee");
assert.equal(offerFor("month", today, links), "month-year", "back after a month");
assert.equal(offerFor("month", today, { month: "m", year: null }), "coffee-month");
assert.equal(offerFor("month", today, { month: null, year: null }), "coffee");

assert.equal(strongerNote("2026-12-20", "2026-12-23"), "2026-12-20");
assert.equal(strongerNote("month", "coffee"), "month");
assert.equal(strongerNote(null, today), today);
assert.equal(readNote("month; x"), null);

const data = new Map();
const store = { get: async (k) => data.get(k) ?? null, set: async (k, v, o) => { assert.ok(o.ex > 0); data.set(k, v); return "OK"; } };
const secret = "sk_test_" + "x".repeat(40);
assert.equal(await noteConnection(store, "203.0.113.7", secret, "2026-12-22"), "2026-12-22");
assert.equal(await noteConnection(store, "203.0.113.7", secret, today), "2026-12-22", "the same connection, a day later");
assert.equal(await noteConnection(store, "203.0.113.7", secret, "month"), "month");
assert.equal(await noteConnection(store, "203.0.113.7", secret, "coffee"), "month");
assert.equal(await noteConnection(store, "203.0.113.8", secret, today), today);
assert.ok([...data.keys()].every((key) => !key.includes("203.0.113")), "the address itself is never stored");

// Mike: only "tuff day" or "tough day".
for (const yes of ["Tuff day", "Tough day", "tough day!", "tuff day.", "TUFF DAY", "I had a tuff day", "tuffday"]) assert.ok(isTuffDay(yes), yes);
for (const no of ["", null, "fine", "good day", "tuff", "tough", "how are you?", "tuffest daylight"]) assert.equal(isTuffDay(no), false, String(no));

console.log("coffee regular tests ok");
