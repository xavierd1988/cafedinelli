// The measures of the opening tour: start, each screen, end, once each, with
// the ad's name, even when Clarity arrives late.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

globalThis.document = { title: "Café" };
globalThis.window = { location: { href: "https://www.dinelliscafe.com/?utm_content=calm", pathname: "/", search: "?utm_source=facebook&utm_content=calm" } };
const { trackTour } = await import("../lib/analytics.js");

trackTour("tour_start");
trackTour("tour_screen", { screen: "news", number: 1 });
trackTour("tour_screen", { screen: "searches", number: 2 });
trackTour("tour_screen", { screen: "news", number: 1 }); // Back: not twice
const early = window.clarity.q.map((call) => [...call]);
assert.deepEqual(early.filter(([kind]) => kind === "event").map(([, name]) => name), ["tour_start", "tour_1_news", "tour_2_searches"]);
assert.deepEqual(early[0], ["set", "ad", "calm"]);

const calls = [];
window.clarity = (...call) => calls.push(call); // Clarity is there now
trackTour("tour_done", { seconds: 21 });
trackTour("something_else");
assert.deepEqual(calls, [["set", "ad", "calm"], ["set", "tour_seconds", "21"], ["event", "tour_done"]]);
assert.deepEqual(window.dataLayer.map((entry) => [entry.event, entry.tour_screen, entry.tour_screen_number, entry.tour_seconds]), [
  ["tour_start", undefined, undefined, undefined], ["tour_screen", "news", 1, undefined],
  ["tour_screen", "searches", 2, undefined], ["tour_done", undefined, undefined, 21]]);

calls.length = 0;
trackTour("tour_skip", { screen: "searches", number: 2, seconds: 6 });
assert.deepEqual(calls, [["set", "ad", "calm"], ["set", "tour_seconds", "6"], ["set", "tour_skipped_at", "2_searches"], ["event", "tour_skip"]]);
calls.length = 0;
trackTour("tour_headline", { screen: "news", number: 1, seconds: 4 });
assert.deepEqual(calls, [["set", "ad", "calm"], ["set", "tour_seconds", "4"], ["event", "tour_headline"]], "neither a skip nor an end");
calls.length = 0;
trackTour("tour_off");
trackTour("tour_off"); // once per visit
assert.deepEqual(calls, [["set", "ad", "calm"], ["event", "tour_off"]]);

const paywall = await readFile(new URL("../components/CoffeePaywall.jsx", import.meta.url), "utf8");
assert.match(paywall, /measured=\{tour === "first"\}/, "previews are not counted");
assert.match(paywall, /if \(due && off\) trackTour\("tour_off"\);/, "only a visit that would have had the tour");
console.log("tour measures: ok");
