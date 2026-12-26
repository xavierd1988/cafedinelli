import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { keywordsForTour, productsForTour, searchesForTour, shouldTour, TOUR_ON, tourIsDone, tourIsOff, trendsForTour } from "../lib/cafeTour.js";

// Once per device, and never at each visit when nothing can be remembered.
const saved = new Map();
globalThis.window = { localStorage: { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) } };
assert.equal(TOUR_ON, false);
assert.equal(shouldTour(), false, "taken down: no tour, even on a new device");
assert.equal(shouldTour(true), true);
tourIsDone();
assert.equal(shouldTour(true), false);
Object.defineProperty(globalThis.window, "localStorage", { get() { throw new Error("blocked"); } });
tourIsDone();
assert.equal(shouldTour(true), false);

// ?tour=off: no tour for that visit, also once the address has lost it; another
// ad's link in the same tab gets its tour, and nobody else is touched.
const session = new Map();
const visit = (search) => { globalThis.window = { location: { search }, sessionStorage: { getItem: (key) => session.get(key) ?? null, setItem: (key, value) => session.set(key, value), removeItem: (key) => session.delete(key) } }; return tourIsOff(); };
assert.equal(visit("?utm_source=facebook&utm_content=calm"), false);
assert.equal(visit(""), false);
assert.equal(visit("?tour=on"), false);
assert.equal(visit("?utm_source=facebook&utm_content=calm&tour=off"), true);
assert.equal(visit(""), true);
assert.equal(visit("?utm_source=facebook&utm_content=calm"), false);
assert.equal(visit(""), false);
globalThis.window = { location: { search: "?tour=off" }, get sessionStorage() { throw new Error("blocked"); } };
assert.equal(tourIsOff(), true);
globalThis.window.location.search = "";
assert.equal(tourIsOff(), false);

// The screens show the café's own lists, in their own order, and nothing else.
const trend = (title, volume) => ({ title, volume });
const trends = trendsForTour({ categories: [
  { id: "all", label: "All", trends: [trend("one", 500000), trend("two", 2000), trend("", 9)] },
  { id: "sports", label: "Sports", trends: [trend("ball", 1500)] },
  { id: "news", label: "News", trends: [trend("storm", 100)] },
  { id: "tech", label: "Tech", trends: [] }
] });
assert.deepEqual(trends.topics[0].rows, [{ title: "one", count: "500K+", size: 500000 }, { title: "two", count: "2K+", size: 2000 }]);
assert.deepEqual(trends.topics.map(({ id }) => id), ["all", "news", "sports"]);
const rising = (query, value) => ({ query, value });
assert.deepEqual(keywordsForTour({ snapshot: { datasets: [
  { area: "us", groups: [{ rising: [rising("a", 90), rising("b", 10900)] }, { rising: [rising("a", 120)] }] },
  { area: "new-york", groups: [{ rising: [rising("c", 99999)] }] }
] } }), [{ title: "b", count: "+10,900%", size: 10900 }, { title: "a", count: "+120%", size: 120 }]);
assert.deepEqual(productsForTour({ products: [{ name: "Mug", image: "https://x.test/a.jpg", price: "$2" }, { name: "No picture" }] }),
  [{ name: "Mug", image: "https://x.test/a.jpg", price: "$2" }]);
for (const empty of [null, {}, { categories: "x", products: 3, snapshot: {} }]) {
  assert.deepEqual(trendsForTour(empty), { updatedAt: 0, searches: [], topics: [] });
  assert.deepEqual(keywordsForTour(empty), []);
  assert.deepEqual(productsForTour(empty), []);
}

// The words people type are Google's own, about that search only, and never cut or invented.
const queries = ["cvs", "is walgreens open on christmas", "cvs holiday hours", "is cvs open on christmas", "cvs near me"];
assert.deepEqual(searchesForTour([{ title: "christmas", volume: 9, queries: ["weather"] }, { title: "cvs", volume: 200000, growth: 1000, queries }, { title: "cvs again", queries }]),
  [{ words: "is cvs open on christmas", about: "cvs", count: "200K+", rise: "1,000%" }]);
assert.equal(trendsForTour({ collectedAt: "2026-12-25T18:10:50.247Z" }).updatedAt, Date.parse("2026-12-25T18:10:50.247Z"));

// First the tour, finished or skipped, then the free look starts counting.
const paywall = await readFile(new URL("../components/CoffeePaywall.jsx", import.meta.url), "utf8");
assert.ok(paywall.indexOf('if (tour !== "over") return;') > 0 && paywall.indexOf('if (tour !== "over") return;') < paywall.indexOf("/api/coffee/status"));
assert.match(paywall, /if \(insideCafeApp\(\)\) return;\s+const step/, "never in the iOS app");
const tour = await readFile(new URL("../components/CafeTour.jsx", import.meta.url), "utf8");
assert.match(tour, /disabled=\{isLast\} onClick=\{\(\) => leave\("tour_skip"\)\}>Skip</, "Skip on every screen but the last, which has its own way out");
assert.match(tour, /const leave = \(step\) => \{\s+if \(measured\) trackTour\(step, [^\n]+\n\s+onEnd\(\);/, "Skip ends the tour like the last button; previews are not counted");
assert.match(tour, /leave\("tour_headline"\); setTimeout\(\(\) => showStory\(title\)/, "a headline ends the tour, then opens its story");
assert.match(tour, /const SCREENS = \[\s+\{ id: "cafe", title: "The café that serves what people Google, every morning\."/, "the café and its promise come first");
assert.match(tour, /aria-hidden=\{screen.id !== "news"\}/, "the headlines are buttons: never hidden from a screen reader");
console.log("PASS: the opening tour shows once, with the café's own lists, before the free look.");
