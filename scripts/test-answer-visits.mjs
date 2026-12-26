import assert from "node:assert/strict";
import { cleanVisit, closeVisitDays, getVisits, isRobot, recordVisit } from "../lib/answerVisits.js";
import { meterPage, visitSource } from "../lib/readingMeter.js";

const NOON = Date.parse("2026-12-26T17:00:00Z");
const DAY = 24 * 3600_000;

// Sources
for (const [referrer, search, expected] of [
  ["https://www.google.com/", "", "google"], ["https://www.google.co.uk/", "", "google"], ["https://google.fr/search?q=x", "", "google"],
  ["android-app://com.google.android.googlequicksearchbox/", "", "google"], ["https://mail.google.com/", "", "other"], ["https://news.google.com/", "", "other"],
  ["https://www.google.com/", "?gclid=abc", "other"], ["https://www.google.com/", "?utm_source=x", "other"], ["https://google.com.evil.example/", "", "other"],
  ["https://duckduckgo.com/", "", "search"], ["https://www.bing.com/", "", "search"], ["https://notbing.com/", "", "other"],
  ["https://m.facebook.com/", "", "other"], ["", "", "other"]
]) assert.equal(visitSource(referrer, search), expected, `${referrer} ${search}`);
assert.deepEqual([meterPage("/why/meta-glasses", "other"), meterPage("/why", "other"), meterPage("/", "google"), meterPage("/", "other"), meterPage("/shop", "search")],
  ["meta-glasses", "list", "site", null, "site"]);

// Only well-formed counts
for (const bad of [null, "x", {}, { page: "../x", source: "google", kind: "visit" }, { page: "a", source: "me", kind: "visit" }, { page: "a", source: "google", kind: "z" },
  { page: "a", source: "google", kind: "time", seconds: 99999 }, { page: "a", source: "google", kind: "time", seconds: "x" }, { page: "a", source: "google", kind: "time", seconds: -5 },
  { page: "site", source: "other", kind: "visit" }]) assert.equal(cleanVisit(bad), null, JSON.stringify(bad));
assert.deepEqual(cleanVisit({ page: "a", source: "google", kind: "time", seconds: 12.4, email: "x" }), { p: "a", s: "google", k: "time", n: 12 });
assert.equal(isRobot("Mozilla/5.0 (compatible; Googlebot/2.1)"), true);
assert.equal(isRobot(""), true);
assert.equal(isRobot("Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1"), false);

// Counting, reading, closing a day
const data = new Map([["cafe:answers:v1:index", [{ slug: "meta-glasses", question: "Q?", publishedAt: "2026-12-25T21:34:18.173Z" }]]]);
const redis = { get: async (k) => structuredClone(data.get(k) ?? null), set: async (k, v) => { data.set(k, structuredClone(v)); return "OK"; }, del: async (k) => Number(data.delete(k)),
  lpush: async (k, v) => data.set(k, [v, ...(data.get(k) || [])]), ltrim: async (k, a, b) => data.set(k, data.get(k).slice(a, b + 1)), lrange: async (k) => structuredClone(data.get(k) || []) };
const at = (now) => ({ redis, now: () => now });
const add = (body, now = NOON) => recordVisit({ page: "meta-glasses", source: "google", ...body }, at(now));
assert.equal(await add({ kind: "visit" }), true);
await add({ kind: "time", seconds: 50 });
await add({ kind: "time", seconds: 20 });
await add({ kind: "minute" });
await add({ kind: "entered" });
await add({ kind: "visit", page: "site" });
assert.equal(await add({ kind: "visit", page: "unknown-page" }), false, "an unknown page is not counted");
const expected = [{ date: "2026-12-26", pages: { "meta-glasses": { google: { visits: 1, seconds: 70, overMinute: 1, entered: 1 } }, site: { google: { visits: 1, seconds: 0, overMinute: 0, entered: 0 } } } }];
assert.deepEqual(sortPages(await getVisits(at(NOON))), expected);
await closeVisitDays(at(NOON));
assert.equal(data.has("cafe:answers:v1:visits:events:2026-12-26"), true, "today stays open");
assert.deepEqual(sortPages(await getVisits(at(NOON + DAY))), expected, "yesterday shows before it is closed");
await closeVisitDays(at(NOON + DAY));
await closeVisitDays(at(NOON + DAY));
assert.equal(data.has("cafe:answers:v1:visits:events:2026-12-26"), false);
assert.deepEqual(sortPages(await getVisits(at(NOON + DAY))), expected, "closing changes no total");
assert.deepEqual(await getVisits(at(NOON + 40 * DAY)), [], "older than 28 days");
function sortPages(days) { return days.map(({ date, pages }) => ({ date, pages: Object.fromEntries(Object.entries(pages).sort()) })); }
console.log("Answer visits: sources, clean counts, daily totals are right.");
