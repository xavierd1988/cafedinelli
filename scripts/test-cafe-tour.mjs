import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { keywordsForTour, productsForTour, shouldTour, tourIsDone, trendsForTour } from "../lib/cafeTour.js";

// Once per device, and never at each visit when nothing can be remembered.
const saved = new Map();
globalThis.window = { localStorage: { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) } };
assert.equal(shouldTour(), true);
tourIsDone();
assert.equal(shouldTour(), false);
Object.defineProperty(globalThis.window, "localStorage", { get() { throw new Error("blocked"); } });
tourIsDone();
assert.equal(shouldTour(), false);

// The screens show the café's own lists, in their own order, and nothing else.
const trend = (title, volume) => ({ title, volume });
const trends = trendsForTour({ categories: [
  { id: "all", label: "All", trends: [trend("one", 500000), trend("two", 2000), trend("", 9)] },
  { id: "sports", label: "Sports", trends: [trend("ball", 1500)] },
  { id: "news", label: "News", trends: [trend("storm", 100)] },
  { id: "tech", label: "Tech", trends: [] }
] });
assert.deepEqual(trends.all, [{ title: "one", count: "500K+" }, { title: "two", count: "2K+" }]);
assert.deepEqual(trends.topics.map(({ id }) => id), ["news", "sports"]);
const rising = (query, value) => ({ query, value });
assert.deepEqual(keywordsForTour({ snapshot: { datasets: [
  { area: "us", groups: [{ rising: [rising("a", 90), rising("b", 10900)] }, { rising: [rising("a", 120)] }] },
  { area: "new-york", groups: [{ rising: [rising("c", 99999)] }] }
] } }), [{ title: "b", count: "+10,900%" }, { title: "a", count: "+120%" }]);
assert.deepEqual(productsForTour({ products: [{ name: "Mug", image: "https://x.test/a.jpg", price: "$2" }, { name: "No picture" }] }),
  [{ name: "Mug", image: "https://x.test/a.jpg", price: "$2" }]);
for (const empty of [null, {}, { categories: "x", products: 3, snapshot: {} }]) {
  assert.deepEqual(trendsForTour(empty), { all: [], topics: [] });
  assert.deepEqual(keywordsForTour(empty), []);
  assert.deepEqual(productsForTour(empty), []);
}

// First the tour, with no way to skip it, then the free look starts counting.
const paywall = await readFile(new URL("../components/CoffeePaywall.jsx", import.meta.url), "utf8");
assert.ok(paywall.indexOf('if (tour !== "over") return;') > 0 && paywall.indexOf('if (tour !== "over") return;') < paywall.indexOf("/api/coffee/status"));
assert.match(paywall, /if \(insideCafeApp\(\)\) return;\s+const step/, "never in the iOS app");
const tour = await readFile(new URL("../components/CafeTour.jsx", import.meta.url), "utf8");
assert.doesNotMatch(tour, /Skip|Escape/);
console.log("PASS: the opening tour shows once, with the café's own lists, before the free look.");
