// Offline checks for the Trends desk rules: how a Trending now spike is
// matched with DataForSEO phrases, and when each signal appears.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { annotateTrendZones, GOOGLE_TRENDS_CATEGORIES } from "../lib/googleTrends.js";
import {
  isQuestion, trendPhrases, phraseMatchesTrend, demandDatasets, demandForRubric, zoneDemand,
  trendSignals, trendBadges, spikingTrends, DEMAND_RUBRIC_SOURCES
} from "../lib/trendSignals.js";

const tests = [];
async function test(name, task) {
  try { await task(); tests.push({ name, ok: true }); }
  catch (error) { tests.push({ name, ok: false, error: error.stack }); }
}
const snapshot = JSON.parse(await fs.readFile(new URL("../public/data/search-demand-snapshot.json", import.meta.url), "utf8"));
const collectedAt = "2026-12-06T17:40:00.000Z";

await test("rubrics: Lifestyle before Entertainment, Sports last; every rubric has a demand rule", async () => {
  assert.deepEqual(GOOGLE_TRENDS_CATEGORIES.map(({ id }) => id), ["all", "news", "finance", "tech", "lifestyle", "entertainment", "sports"]);
  assert.deepEqual(Object.keys(DEMAND_RUBRIC_SOURCES).sort(), GOOGLE_TRENDS_CATEGORIES.slice(1).map(({ id }) => id).sort());
});

await test("questions are recognized, function words are not shown as searches", async () => {
  for (const text of ["how old is chuck schumer", "Is Fortnite down", "when will fortnite be back up", "gold price today", "pizza near me"]) assert.ok(isQuestion(text), text);
  for (const text of ["chuck schumer", "downton abbey", "fortnite server status"]) assert.ok(!isQuestion(text), text);
  assert.deepEqual(trendPhrases({ queries: ["schumer", "t", "and", 4, "", "how old is chuck schumer"] }), ["schumer", "how old is chuck schumer"]);
});

await test("a DataForSEO phrase matches a spike by title, search or whole words, never by a short or partial word", async () => {
  const buffett = { title: "warren buffett family holiday gifts", queries: [] };
  assert.ok(phraseMatchesTrend("warren buffett", buffett));
  assert.ok(phraseMatchesTrend("buffett", buffett));
  assert.ok(phraseMatchesTrend("nvidia", { title: "goldman sachs nvidia stock rating" }));
  assert.ok(phraseMatchesTrend("is fortnite down", { title: "fortnite infinite", queries: ["is fortnite down"] }));
  assert.ok(!phraseMatchesTrend("nfl", { title: "nfl playoff picture" }), "Single words under four letters never match inside a title");
  assert.ok(!phraseMatchesTrend("news", { title: "chuck schumer", queries: ["fox news anchor"] }), "Single words only match the title");
  assert.ok(!phraseMatchesTrend("buff", buffett), "No partial words");
  assert.ok(!phraseMatchesTrend("and", { title: "and" }), "Function words never match");
  assert.deepEqual(spikingTrends("warren buffett", [buffett, { title: "other" }]), ["warren buffett family holiday gifts"]);
});

await test("each zone reads its own DataForSEO datasets, International one country at a time", async () => {
  assert.ok(demandDatasets(snapshot, "new-york").every(({ area }) => area === "new-york"));
  assert.equal(demandDatasets(snapshot, "new-york").length, 4);
  assert.deepEqual(demandDatasets(snapshot, "international", "FR").map(({ country }) => country), ["FR", "FR", "FR", "FR"]);
  assert.ok(demandDatasets(snapshot, "international", "US").every(({ area, country }) => area === "us" && country === "US"));
  const ny = demandDatasets(snapshot, "new-york");
  assert.deepEqual(demandForRubric(ny, "sports").map(({ code }) => code), [20], "Sports uses the Sports topic");
  assert.ok(!demandForRubric(ny, "lifestyle").some(({ code }) => code === 20), "Lifestyle leaves Sports to its own rubric");
  assert.equal(demandForRubric(ny, "entertainment"), null, "The 2026-12-05 file has no Entertainment data");
  assert.deepEqual(demandForRubric(ny, "news")[0].rising.map(({ query }) => query), ["warren buffett", "buffett"]);
  const travel = demandForRubric(ny, "lifestyle").find(({ name }) => name === "Travel");
  assert.deepEqual(travel.everyday, [], "The function word to is not shown as a Travel search");
  assert.equal(demandForRubric([], "news"), null, "No dataset: not collected");
  assert.deepEqual(demandForRubric([{ category: "entertainment", groups: [{ code: 3, name: "Arts & Entertainment", status: "complete",
    top: [{ query: "golden globes", value: 100 }], rising: [{ query: "wicked", value: 400 }] }] }], "entertainment")
    .map(({ name, everyday, rising }) => [name, everyday.length, rising.length]), [["Arts & Entertainment", 1, 1]]);
});

await test("signals: confirmed, everyday demand, need, early, zones and flash in the pan", async () => {
  const demand = zoneDemand(demandDatasets(snapshot, "new-york"));
  const confirmed = trendSignals({ title: "warren buffett family holiday gifts", volume: 5000, growth: 1000,
    startedAt: "2026-12-05T18:20:00.000Z", endedAt: null, zones: ["new-york", "california"] }, { demand, collectedAt });
  assert.deepEqual(confirmed.confirmed, ["warren buffett", "buffett"]);
  assert.deepEqual(trendBadges(confirmed).map(({ label }) => label), ["Confirmed", "Everyday demand"]);
  const early = trendSignals({ title: "goldman sachs nvidia stock rating", volume: 100, growth: 800,
    startedAt: "2026-12-06T17:10:00.000Z", endedAt: null, zones: ["new-york", "california", "us"] }, { demand, collectedAt });
  assert.deepEqual(trendBadges(early).map(({ label }) => label), ["Early", "In 3 zones", "Everyday demand"]);
  assert.deepEqual(early.everyday, ["nvidia"]);
  const late = trendSignals({ title: "goldman sachs nvidia stock rating", volume: 100, growth: 800,
    startedAt: "2026-12-06T09:00:00.000Z", endedAt: null }, { demand, collectedAt });
  assert.equal(late.early, false, "More than six hours old is not early");
  assert.equal(trendSignals({ title: "x", volume: 2000, growth: 900, startedAt: "2026-12-06T17:00:00.000Z" }, { demand, collectedAt }).early, false,
    "More than 1,000 searches is not early");
  const need = trendSignals({ title: "chuck schumer", queries: ["chuck schumer retirement", "how old is chuck schumer", "t"],
    zones: ["new-york", "california", "us", "international"] }, { demand, collectedAt });
  assert.deepEqual(trendBadges(need).map(({ label }) => label), ["Need", "In 4 zones"]);
  assert.deepEqual(need.phrases, ["chuck schumer retirement", "how old is chuck schumer"]);
  const flash = trendSignals({ title: "wind advisory", queries: [], endedAt: "2026-12-06T14:10:00.000Z" }, { demand, collectedAt });
  assert.deepEqual(trendBadges(flash).map(({ label }) => label), ["Flash in the pan"]);
  assert.equal(trendSignals({ title: "hasan execution", queries: ["firing squad"], endedAt: "2026-12-06T14:00:00.000Z" }, { demand, collectedAt }).flash, false,
    "A finished spike with searches behind it is not a flash in the pan");
  assert.deepEqual(trendBadges(trendSignals({ title: "quiet" }, {})), [], "No data, no badge");
});

await test("zones list the areas where the same search trends, in area order", async () => {
  const result = (titles) => ({ categories: [{ id: "all", trends: titles.map((title) => ({ title })) }, { id: "news", trends: [] }] });
  const zoned = annotateTrendZones({ "new-york": result(["Chuck Schumer"]), us: result(["chuck  schumer", "only us"]),
    international: result(["CHUCK SCHUMER"]), california: { error: "unavailable" } });
  assert.deepEqual(zoned.us.categories[0].trends.map(({ zones }) => zones), [["new-york", "us", "international"], ["us"]]);
  assert.deepEqual(zoned.california, { error: "unavailable" });
});

for (const entry of tests) console.log(`${entry.ok ? "PASS" : "FAIL"} ${entry.name}${entry.error ? `\n${entry.error}` : ""}`);
if (tests.some(({ ok }) => !ok)) process.exitCode = 1;
else console.log(`\n${tests.length} trend signal tests passed.`);
