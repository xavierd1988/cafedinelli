import assert from "node:assert/strict";
import { noteConnection, offerFor, readNote, strongerNote } from "../lib/coffeeRegular.js";
import { isTuffDay } from "../lib/coffeeMike.js";

const links = { month: "m", year: "y" };
assert.equal(offerFor(null, links), "coffee", "nothing yet: only the $2 coffee");
assert.equal(offerFor("coffee", links), "coffee-month", "after a coffee");
assert.equal(offerFor("month", links), "coffee-month-year", "after a month: all three");
assert.equal(offerFor("month", { month: "m", year: null }), "coffee-month");
assert.equal(offerFor("month", { month: null, year: null }), "coffee");

assert.equal(strongerNote("month", "coffee"), "month");
assert.equal(strongerNote("coffee", "month"), "month");
assert.equal(strongerNote(null, "coffee"), "coffee");
assert.equal(strongerNote(null, null), null);
assert.equal(readNote("month; x"), null);
assert.equal(readNote("2026-12-23"), null, "an older note, a visit without a coffee, no longer counts");

const data = new Map();
const store = { get: async (k) => data.get(k) ?? null, set: async (k, v, o) => { assert.ok(o.ex > 0); data.set(k, v); return "OK"; } };
const secret = "sk_test_" + "x".repeat(40);
assert.equal(await noteConnection(store, "203.0.113.7", secret, null), null);
assert.equal(data.size, 0, "a visit alone is not kept");
assert.equal(await noteConnection(store, "203.0.113.7", secret, "coffee"), "coffee");
assert.equal(await noteConnection(store, "203.0.113.7", secret, null), "coffee", "another browser, same connection");
assert.equal(await noteConnection(store, "203.0.113.7", secret, "month"), "month");
assert.equal(await noteConnection(store, "203.0.113.7", secret, "coffee"), "month");
assert.equal(await noteConnection(store, "203.0.113.8", secret, null), null);
assert.ok([...data.keys()].every((key) => !key.includes("203.0.113")), "the address itself is never stored");

// Mike: only "tuff day" or "tough day".
for (const yes of ["Tuff day", "Tough day", "tough day!", "tuff day.", "TUFF DAY", "I had a tuff day", "tuffday"]) assert.ok(isTuffDay(yes), yes);
for (const no of ["", null, "fine", "good day", "tuff", "tough", "how are you?", "tuffest daylight"]) assert.equal(isTuffDay(no), false, String(no));

console.log("coffee regular tests ok");
