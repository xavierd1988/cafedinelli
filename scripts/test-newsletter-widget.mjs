import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { projectNewsletterWidget, getNewsletterWidget, NEWSLETTER_PUBLICATION_URL } from "../lib/newsletterWidget.js";

const now = Date.parse("2026-11-30T18:00:00Z");
const receivedAt = "2026-11-30T14:42:49.704Z";
const entry = (html, extra = {}) => ({ date: "2026-11-30", subject: "Today's Trends — Monday, November 30, 2026", receivedAt, html, ...extra });
const publishedShape = `<div><div><h1>📊 TODAY'S TRENDS</h1><p>Monday, November 30, 2026</p><p>USA • Collected 9:38–9:45 AM ET • 5/6 sections verified</p></div>
<div><h2>📰 TODAY'S HEADLINES</h2><p><strong>🌋 Alaska quake, no tsunami:</strong> Existing published description. <span>AP • Nov 30</span> <a href="https://apnews.com/article/alaska-earthquake">Source</a></p>
<p><strong>Another published headline:</strong> Existing second paragraph. <a href="https://apnews.com/article/another-story">Source</a></p></div>
<div><h2>🔍 GOOGLE TRENDS — TOP 25</h2><p>Only two items were returned. Original collection note.</p><table><tr><td>1.</td><td>Michelle Yeoh</td><td>200+ searches</td><td><a href="https://trends.google.com/trending/rss?geo=US">Source</a></td></tr><tr><td>2.</td><td>Mexico U-17</td><td>1000+ searches</td></tr></table></div>
<div><h2>🚀 MOVERS</h2><p>Données indisponibles lors de cette collecte</p></div><div><h2>💡 INSIGHTS</h2><p>Existing text without a separate title. <a href="https://www.amazon.com/Best-Sellers/zgbs">Source</a></p></div>
<div><p>Auto-generated footer outside the section</p></div></div>`;
const results = [];
async function test(name, task) {
  try { await task(); results.push({ name, ok: true }); }
  catch (error) { results.push({ name, ok: false, error: error.stack }); }
}

await test("the editorial edition becomes plain structured sections with its original dates and URLs", async () => {
  const result = projectNewsletterWidget(entry(publishedShape), now);
  assert.equal(result.title, entry("").subject); assert.equal(result.editionDate, "2026-11-30");
  assert.equal(result.publishedAt, receivedAt); assert.equal(result.stale, false); assert.equal(result.publicationUrl, NEWSLETTER_PUBLICATION_URL);
  assert.match(result.intro, /5\/6 sections verified/); assert.equal(result.sections.length, 4);
  assert.equal(result.sections[0].items.length, 2);
  assert.equal(result.sections[0].items[0].title, "🌋 Alaska quake, no tsunami:");
  assert.equal(result.sections[0].items[0].text, "Existing published description. AP • Nov 30");
  assert.equal(result.sections[0].items[0].url, "https://apnews.com/article/alaska-earthquake");
  const google = result.sections[1].items;
  assert.equal(google.length, 3); assert.equal(google[1].title, "Michelle Yeoh"); assert.equal(google[1].text, "200+ searches");
  assert.equal(google[1].url, "https://trends.google.com/trending/rss?geo=US");
  assert.equal(result.sections[3].items[0].title, "");
  assert.equal(result.sections[3].items[0].text, "Existing text without a separate title.");
  assert.ok(!JSON.stringify(result).includes("Auto-generated footer"));
  assert.ok(!JSON.stringify(result).includes("<h2"));
  assert.deepEqual(projectNewsletterWidget(entry(publishedShape), now), result, "IDs and projection remain stable");
});

await test("the source edition day is evaluated in New York and never relabelled as today's date", async () => {
  const original = entry("<h1>Published title</h1><h2>News</h2><p>Existing content</p>", { subject: "" });
  const beforeMidnightNY = projectNewsletterWidget(original, Date.parse("2026-12-01T02:00:00Z"));
  assert.equal(beforeMidnightNY.stale, false); assert.equal(beforeMidnightNY.title, "Published title");
  const nextDay = projectNewsletterWidget(original, Date.parse("2026-12-01T06:00:00Z"));
  assert.equal(nextDay.stale, true); assert.equal(nextDay.editionDate, "2026-11-30"); assert.equal(nextDay.publishedAt, receivedAt);
  assert.throws(() => projectNewsletterWidget(entry("<p>Content</p>", { date: "2026-02-30" }), now));
  assert.throws(() => projectNewsletterWidget(entry("<p>Future</p>", { date: "2026-12-01" }), now));
  assert.equal(projectNewsletterWidget(entry("<p>Content</p>", { receivedAt: "bad" }), now).publishedAt, null);
});

await test("all 50 ranked rows survive explanatory notes and old cell layouts", async () => {
  const rows = Array.from({ length: 50 }, (_, i) => `<tr><td>${i + 1}. Existing topic ${i + 1} — Existing detail ${i + 1}</td><td>${100 + i}K searches</td></tr>`).join("");
  const result = projectNewsletterWidget(entry(`<h2>GOOGLE TRENDS</h2><p>Published collection note</p><table>${rows}</table>`), now);
  assert.equal(result.sections[0].items.length, 50);
  assert.equal(result.sections[0].items[0].title, "Existing topic 1");
  assert.equal(result.sections[0].items[0].text, "Existing detail 1 · 100K searches");
  assert.equal(result.sections[0].items[49].title, "Existing topic 50");
});

await test("ranked cards, empty sections and paragraphs keep their actual boundaries", async () => {
  const html = `<h2>Empty section</h2><h2>Cards</h2><div><span>1. Original item — Published detail</span><span>+30%</span></div>
  <h2>Third section</h2><p>Actual unheaded paragraph</p>`;
  const result = projectNewsletterWidget(entry(html), now);
  assert.deepEqual(result.sections[0].items, []);
  assert.equal(result.sections[1].items.length, 1); assert.equal(result.sections[1].items[0].title, "Original item");
  assert.match(result.sections[1].items[0].text, /Published detail.*\+30%/);
  assert.equal(result.sections[2].items[0].title, ""); assert.equal(result.sections[2].items[0].text, "Actual unheaded paragraph");
});

await test("scripts, hidden content, forms and private fields are excluded rather than copied to the native app", async () => {
  const html = `<h1>Visible title</h1><script><h2>Hidden heading</h2>secret-code</script><style>.private{}</style>
  <h2>Visible section</h2><p><strong>Visible item</strong> Visible content</p><p hidden>hidden-password</p>
  <div style="display:none"><p>hidden-tracking</p></div><form><p>form-password</p></form><footer><p>unsubscribe-secret</p></footer>`;
  const result = projectNewsletterWidget(entry(html, { apiKey: "entry-private-key", internalNote: "entry-private-note" }), now);
  assert.equal(result.sections.length, 1); assert.equal(result.sections[0].items.length, 1);
  const json = JSON.stringify(result);
  for (const value of ["secret-code", "hidden-password", "hidden-tracking", "form-password", "unsubscribe-secret", "entry-private-key", "entry-private-note", "<script>"]) assert.ok(!json.includes(value), value);
});

await test("only public HTTPS source URLs are returned, with no tracking credentials or private network links", async () => {
  const rejected = ["javascript:alert(1)", "http://apnews.com/story", "mailto:private@example.com", "https://user:password@apnews.com/story", "https://127.0.0.1/private", "https://10.0.0.1/private", "https://192.168.1.1/private", "https://172.16.1.1/private", "https://[::1]/private", "https://host.internal/private", "https://example.com/unsubscribe/secret", "https://example.com/story?token=private", "https://example.com/story?email=private"];
  const html = `<h2>Sources</h2>${rejected.map((url) => `<p><strong>Existing item</strong> Existing text <a href="${url}">Source</a></p>`).join("")}
  <p><strong>Public relative link</strong> Existing text <a href="/published-story">Source</a></p>
  <p><strong>Public source</strong><a href="https://apnews.com/story?a=1&amp;b=2">Source</a></p>`;
  const result = projectNewsletterWidget(entry(html), now);
  const urls = result.sections[0].items.map(({ url }) => url).filter(Boolean);
  assert.deepEqual(urls, ["https://www.dinelliscafe.com/published-story", "https://apnews.com/story?a=1&b=2"]);
});

await test("entities, text sizes and collection sizes remain bounded without synthesizing extra text", async () => {
  const largeItems = Array.from({ length: 55 }, (_, item) => `<p><strong>${"title ".repeat(90)}${item}</strong>${"body ".repeat(230)}</p>`).join("");
  const html = `<h1>Fallback</h1><p>${"intro ".repeat(600)}</p><h2>Large section</h2>${largeItems}${Array.from({ length: 23 }, (_, section) => `<h2>Section ${section} &amp; existing</h2><p>Existing text.</p>`).join("")}`;
  assert.ok(html.length < 1_000_000);
  const result = projectNewsletterWidget(entry(html, { subject: "A &amp; B &mdash; &#x1F4F0;" }), now);
  assert.equal(result.title, "A & B — 📰"); assert.ok(result.intro.length <= 1500); assert.equal(result.sections.length, 20);
  assert.ok(result.sections.every(({ items }) => items.length <= 50 && items.every(({ title, text }) => title.length <= 500 && text.length <= 1000)));
  assert.throws(() => projectNewsletterWidget(entry("x".repeat(1_000_001)), now));
});

await test("reading the projection uses only the latest published newsletter source", async () => {
  let reads = 0;
  const result = await getNewsletterWidget({ now: () => now, getNewsletter: async () => { reads++; return entry(publishedShape); } });
  assert.equal(reads, 1); assert.equal(result.editionDate, "2026-11-30");
  assert.equal(await getNewsletterWidget({ now: () => now, getNewsletter: async () => null }), null);
  await assert.rejects(getNewsletterWidget({ now: () => now, getNewsletter: async () => { throw new Error("Redis secret"); } }));
});

await test("the route returns the approved compact contract and safe 404/503 responses", async () => {
  let source = await fs.readFile(new URL("../app/api/newsletter-widget/route.js", import.meta.url), "utf8");
  source = source.replace(/^import [^\n]+;\r?\n/gm, "").replace(/\bexport /g, "");
  const load = (getNewsletterWidget) => new Function("getNewsletterWidget", `${source}\nreturn GET;`)(getNewsletterWidget);
  const edition = projectNewsletterWidget(entry(publishedShape), now);
  const success = await load(async () => edition)();
  assert.equal(success.status, 200); assert.equal(success.headers.get("cache-control"), "public, max-age=0, s-maxage=60");
  assert.deepEqual(await success.json(), edition);
  const missing = await load(async () => null)(); assert.equal(missing.status, 404);
  const unavailable = await load(async () => { throw new Error("Redis secret private-value"); })(); assert.equal(unavailable.status, 503);
  assert.ok(!JSON.stringify(await unavailable.json()).includes("private-value"));
  assert.equal(unavailable.headers.get("cache-control"), "no-store");
});

if (process.argv[2]) await test("the captured public edition preserves its eight real published sections", async () => {
  const published = JSON.parse(await fs.readFile(process.argv[2], "utf8"));
  const result = projectNewsletterWidget(published, Math.max(now, Date.parse(`${published.date}T23:00:00Z`)));
  assert.equal(result.editionDate, published.date); assert.equal(result.publishedAt, published.receivedAt);
  assert.equal(result.sections.length, 8); assert.equal(result.sections[0].items.length, 3);
  assert.ok(result.sections.every(({ items }) => items.length <= 50));
  console.log(JSON.stringify({ publicEdition: result.editionDate, bytes: Buffer.byteLength(JSON.stringify(result)),
    sections: result.sections.map(({ title, items }) => ({ title, items: items.length })) }));
});

for (const result of results) console.log(`${result.ok ? "PASS" : "FAIL"} ${result.name}${result.error ? `\n${result.error}` : ""}`);
if (results.some(({ ok }) => !ok)) process.exitCode = 1;
else console.log(`\n${results.length} newsletter widget tests passed.`);
