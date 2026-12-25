import assert from "node:assert/strict";
import { fillAmazonSections, fillLatestEdition, withAmazonLists } from "../lib/amazonSections.js";
import { fitsInFirstHtml } from "../lib/firstEdition.js";
import { getAmazonNewsletterNames, getNewsletterRows, markNewsletterRows } from "../lib/newsletterParse.js";

const card = (title, body) => `<div style="padding:22px;"><h2 style="color:#ff9900;">${title}</h2>${body}</div>`;
const empty = '<table style="width:100%;"></table><p style="color:#888;">Data unavailable for this collection. (Données indisponibles lors de cette collecte)</p>';
const youtube = card("▶️ YOUTUBE — TOP 15", "<table><tr><td>1.</td><td>A video</td><td>5M views</td></tr></table><p>Scope.</p>");
const insights = card("💡 INSIGHTS OF THE DAY", "<p>Data unavailable for one source.</p>");
const paper = (best = empty, movers = empty) => `<div>${youtube}${card("🛒 AMAZON BEST SELLERS — TOP 15", best)}${card("🚀 AMAZON MOVERS &amp; SHAKERS — TOP 15", movers)}${insights}</div>`;
const product = (name, bought, serial) => ({ asin: `B00000000${serial}`, name, title: name, image: `https://m.media-amazon.com/images/I/${serial}.jpg`, price: "$9.99", bought });
const at = Date.parse("2026-12-25T14:36:00Z");
const shelf = { collectedAt: "2026-12-25T13:22:00Z", lists: {
  best: [product('Bags "Strong" & <Tough>', 100000, 1), product("Mascara", 0, 2)], bought: [product("Paper Towels", 1500, 3)] } };

const html = fillAmazonSections(paper(), shelf);
assert.deepEqual(getAmazonNewsletterNames(html), ['Bags "Strong" & <Tough>', "Mascara", "Paper Towels"]);
assert.deepEqual([...new Set(getNewsletterRows(html).map(({ section }) => section))],
  ["▶️ YOUTUBE — TOP 15", "🛒 AMAZON BEST SELLERS — TOP 2", "🚀 AMAZON MOST BOUGHT — TOP 1"]);
assert.ok(!/movers/i.test(html), "never presented as Amazon's Movers & Shakers");
assert.match(html, /100K\+ bought/); assert.match(html, /1\.5K\+ bought/); assert.match(html, />Best Seller</);
assert.match(html, /Collected December 25,? (at )?8:22/);
assert.ok(html.includes(youtube) && html.includes(insights), "the rest of the paper is untouched");
assert.equal(html.match(/unavailable/g).length, 1);
assert.ok(fitsInFirstHtml(html));
assert.equal(markNewsletterRows(html).match(/data-amazon-product/g).length, 3);
assert.equal(fillAmazonSections(html, shelf), html, "a second pass changes nothing");

// What the paper printed itself stays, and nothing is printed without lists.
const own = '<table><tr><td>1.</td><td>Own product</td><td>#1 in Toys</td></tr></table>';
assert.deepEqual(getAmazonNewsletterNames(fillAmazonSections(paper(own), shelf)), ["Own product", "Paper Towels"]);
assert.equal(fillAmazonSections(paper(), { lists: { best: [], bought: [] } }), paper());
assert.equal(fillAmazonSections(paper(), { products: [] }), paper());

const edition = { date: "2026-12-25", receivedAt: "a", html: paper() };
assert.equal((await withAmazonLists(edition, { shelf: async () => shelf, at })).html, html);
assert.equal(await withAmazonLists(edition, { shelf: async () => shelf, at: at + 25 * 3600e3 }), edition, "old lists are not printed");
assert.equal(await withAmazonLists(edition, { shelf: async () => null, at }), edition);
{
  const { warn } = console; console.warn = () => {};
  try { assert.equal(await withAmazonLists(edition, { shelf: async () => { throw new Error("down"); }, at }), edition); } finally { console.warn = warn; }
}

// Lists that come after the paper.
let stored = edition, saves = 0;
const options = { read: async () => stored, save: async (entry) => { saves++; stored = entry; }, shelf: async () => shelf, at };
assert.equal(await fillLatestEdition(options), true);
assert.deepEqual([stored.html, stored.receivedAt, saves], [html, "a", 1]);
assert.equal(await fillLatestEdition(options), false);
let reads = 0;
assert.equal(await fillLatestEdition({ ...options, read: async () => (reads++ ? { ...edition, receivedAt: "b" } : edition) }), false);
assert.equal(await fillLatestEdition({ ...options, read: async () => null }), false);
assert.equal(saves, 1);
console.log("amazon sections: ok");
