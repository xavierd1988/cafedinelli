// The three measures of the price window: once each, with the ad's name,
// and never anything the reader typed. Run: node scripts/test-price-measures.mjs
import assert from "node:assert/strict";

const clarityCalls = [];
const store = new Map();
globalThis.document = { title: "Café" };
globalThis.window = {
  location: { href: "https://www.dinelliscafe.com/?utm_content=calm", pathname: "/", search: "?utm_source=facebook&utm_medium=paid-social&utm_campaign=test1&utm_content=calm" },
  sessionStorage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) },
  clarity: (...args) => clarityCalls.push(args)
};
const { trackPriceWindow } = await import("../lib/analytics.js");

trackPriceWindow("price_window_view", { offer: "coffee" });
trackPriceWindow("price_window_view", { offer: "coffee" });
window.location.search = ""; // the ad's name is kept for the visit
trackPriceWindow("pay_click", { offer: "coffee", payTarget: "bill" });
window.clarity = undefined; // no Clarity: the page goes on
trackPriceWindow("mike_message", { offer: "coffee" });
trackPriceWindow("something_else");

assert.deepEqual(clarityCalls, [["set", "ad", "calm"], ["event", "price_window_view"], ["set", "ad", "calm"], ["set", "pay_target", "bill"], ["event", "pay_click"]]);
assert.deepEqual(window.dataLayer.map((entry) => entry.event), ["price_window_view", "pay_click", "mike_message"]);
assert.ok(window.dataLayer.every((entry) => entry.content === "calm" && entry.offer === "coffee"));
assert.deepEqual(window.dataLayer.map((entry) => entry.pay_target), [undefined, "bill", undefined]);
console.log("price measures: ok");
