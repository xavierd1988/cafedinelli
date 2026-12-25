import { getNewsletterRows } from "./newsletterParse.js";
import { getLatestNewsletter, saveNewsletter } from "./newsletterStore.js";
import { getShopProducts } from "./shopProducts.js";

// The morning paper leaves its two Amazon sections empty, because Amazon
// refuses its chart pages to robots. This prints our own lists there
// (lib/shopProducts.js). Movers & Shakers exists only on Amazon's site, so that
// section says what it really shows: the most bought products.
const MAX_AGE_MS = 24 * 3600e3;
const SECTIONS = [
  { heading: /best\s*sellers/i, list: "best", zebra: "#fff9f0", color: "#ff9900", badge: "#fff0d9", ink: "#8a5200",
    scope: "Products with Amazon’s Best Seller badge, most bought first." },
  { heading: /movers/i, list: "bought", zebra: "#f0fff5", color: "#27ae60", badge: "#dcf7e6", ink: "#17693a",
    scope: "The most bought products, without those listed above." }
];

const escape = (value) => String(value).replace(/[&"<>]/g, (char) => ({ "&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;" }[char]));
const amount = (value) => (value >= 1000 ? `${Math.floor(value / 100) / 10}K` : String(value));
const collected = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });

function table(products, { zebra, color, badge, ink, scope }, collectedAt) {
  const rows = products.map(({ asin, title, image, price, bought }, index) => `<tr style="background:${index % 2 ? "#ffffff" : zebra};">`
    + `<td style="padding:8px;color:${color};font-weight:700;width:32px;">${index + 1}.</td>`
    + `<td style="padding:8px;width:56px;"><img src="${escape(image)}" alt="" width="56" height="56" loading="lazy" style="width:56px;height:56px;object-fit:contain;border-radius:6px;background:#fff;display:block;"></td>`
    + `<td style="padding:8px;color:#333;"><a href="https://www.amazon.com/dp/${asin}" style="color:#333;text-decoration:none;">${escape(title)}</a></td>`
    + `<td style="padding:8px;text-align:right;"><span style="background:${badge};color:${ink};padding:3px 9px;border-radius:10px;font-size:11px;font-weight:700;display:inline-block;white-space:nowrap;">${bought ? `${amount(bought)}+ bought` : "Best Seller"}</span><br><span style="color:#777;font-size:11px;">${escape(price)}</span></td></tr>`).join("");
  return `<table style="width:100%;border-collapse:collapse;font-size:13px;">${rows}</table>`
    + `<p style="color:#888;font-size:11px;margin:10px 0 0;">${scope} Amazon.com, United States: 30 everyday searches, one product from each. “Bought” is Amazon’s count for the past month. Collected ${collected.format(new Date(collectedAt))}, New York time; prices can change.</p>`;
}

// Only an empty section is filled; whatever the paper printed itself stays.
export function fillAmazonSections(html, shelf) {
  if (typeof html !== "string" || !shelf?.lists) return html;
  const printed = new Set(getNewsletterRows(html).map(({ section }) => section));
  const headings = [...html.matchAll(/<h([234])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi)];
  let filled = html;
  for (let index = headings.length - 1; index >= 0; index--) {
    const [whole, , text] = headings[index];
    const section = /amazon/i.test(text) && SECTIONS.find(({ heading }) => heading.test(text));
    const products = section && shelf.lists[section.list];
    if (!products?.length || [...printed].some((name) => /amazon/i.test(name) && section.heading.test(name))) continue;
    const start = headings[index].index, end = headings[index + 1]?.index ?? html.length;
    const title = whole.replace(/MOVERS\s*(?:&amp;|&|AND)\s*SHAKERS/i, "MOST BOUGHT").replace(/TOP\s*15/i, `TOP ${products.length}`);
    const rest = html.slice(start + whole.length, end)
      .replace(/<table\b[^>]*>(?:\s|<\/?tbody[^>]*>)*<\/table\s*>/i, "")
      .replace(/<p\b[^>]*>[^<]*(?:unavailable|indisponible)[^<]*<\/p\s*>/i, "");
    filled = filled.slice(0, start) + title + table(products, section, shelf.collectedAt) + rest + filled.slice(end);
  }
  return filled;
}

// Never stops the paper: without lists it goes out as it came.
export async function withAmazonLists(edition, { shelf = getShopProducts, at = Date.now() } = {}) {
  try {
    const lists = await shelf();
    if (!lists || !(at - Date.parse(lists.collectedAt) < MAX_AGE_MS)) return edition;
    const html = fillAmazonSections(edition.html, lists);
    return html === edition.html ? edition : { ...edition, html };
  } catch (error) {
    console.warn("amazonSections: edition left as it came", error?.message);
    return edition;
  }
}

// For the lists that arrive after the paper. true when the paper changed.
export async function fillLatestEdition({ read = getLatestNewsletter, save = saveNewsletter, ...options } = {}) {
  const edition = await read();
  if (typeof edition?.html !== "string") return false;
  const filled = await withAmazonLists(edition, options);
  // A new paper may have come in meanwhile: it is never replaced by the old one.
  if (filled === edition || (await read())?.receivedAt !== edition.receivedAt) return false;
  await save(filled);
  return true;
}
