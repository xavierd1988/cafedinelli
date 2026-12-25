import { getLatestNewsletter } from "./newsletterStore.js";

// The edition that travels inside the first page, so readers see the news even
// when their phone's next request fails.

// The daily collection writes this note in both languages; the site is in English.
export function englishOnly(newsletter) {
  if (typeof newsletter?.html !== "string") return newsletter;
  return { ...newsletter, html: newsletter.html.replace(/\s*\(Données indisponibles lors de cette collecte\)/g, "") };
}

// Never breaks nor delays the page: without storage (or if it is slow) the
// page goes out without the edition and the browser asks for it, as before.
export async function getFirstEdition({ read = getLatestNewsletter, waitMs = 5000 } = {}) {
  let timer;
  try {
    const late = new Promise((resolve) => { timer = setTimeout(resolve, waitMs, null); });
    const newsletter = englishOnly(await Promise.race([read(), late]));
    return typeof newsletter?.html === "string" && newsletter.html.trim() ? newsletter : null;
  } catch (error) {
    console.warn("firstEdition: page sent without the edition", error?.message);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const VOID = new Set(["br", "hr", "img", "wbr", "col"]);
const TEXT = new Set(["a", "abbr", "b", "cite", "code", "em", "i", "mark", "q", "s", "small", "span", "strong", "sub", "sup", "time", "u"]);
const BLOCK = new Set(["article", "blockquote", "caption", "colgroup", "dd", "div", "dl", "dt", "figcaption", "figure", "h1", "h2", "h3",
  "h4", "h5", "h6", "li", "ol", "p", "section", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "ul"]);

// Written into the page itself, a stray closing tag would break everything
// around the edition, and a script would run. So only plain markup whose tags
// all match goes in; anything else is shown by the browser a moment later.
export function fitsInFirstHtml(html) {
  if (typeof html !== "string" || /<!--|<!|<\?|\son[a-z]+\s*=|javascript:/i.test(html)) return false;
  const open = [];
  for (const [, closing, rawName] of html.matchAll(/<(\/?)([a-z][^\s/>]*)(?:"[^"]*"|'[^']*'|[^'">])*>/gi)) {
    const name = rawName.toLowerCase();
    if (VOID.has(name)) { if (closing) return false; continue; }
    if (!TEXT.has(name) && !BLOCK.has(name)) return false;
    if (closing) { if (open.pop() !== name) return false; continue; }
    // A browser closes a paragraph by itself when a block starts inside it.
    if (BLOCK.has(name) && open.includes("p")) return false;
    if (name === "a" && open.includes("a")) return false;
    open.push(name);
  }
  // A "<" left over is a tag this reader could not make out.
  const rest = html.replace(/<\/?[a-z](?:"[^"]*"|'[^']*'|[^'">])*>/gi, "");
  return open.length === 0 && !/<[a-z/]/i.test(rest);
}
