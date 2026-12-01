import { createHash } from "node:crypto";
import { getLatestNewsletter } from "./newsletterStore.js";
import { getNewsletterEdition } from "./newsletterEdition.js";
import { pickTrendName } from "./newsletterParse.js";

export const NEWSLETTER_PUBLICATION_URL = "https://www.dinelliscafe.com/";
const MAX_HTML = 1_000_000;
const MAX_SECTIONS = 20;
const MAX_ITEMS = 50;
const omitted = new Set(["head", "script", "style", "noscript", "template", "iframe", "object", "embed", "svg", "math", "form", "input", "button", "select", "textarea", "footer"]);
const voidTags = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const blockTags = new Set(["p", "div", "tr", "td", "th", "li", "section", "article", "br", "h1", "h2", "h3", "h4", "h5", "h6"]);
const hash = (value) => createHash("sha256").update(value).digest("hex").slice(0, 24);
const namedEntities = { amp: "&", nbsp: " ", quot: '"', apos: "'", lt: "<", gt: ">", mdash: "—", ndash: "–",
  hellip: "…", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", bull: "•", middot: "·", copy: "©", reg: "®",
  trade: "™", euro: "€", pound: "£", ensp: " ", emsp: " ", thinsp: " " };
function decodeEntities(value) {
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, code) => {
    const lower = code.toLowerCase();
    if (namedEntities[lower]) return namedEntities[lower];
    if (!lower.startsWith("#")) return entity;
    const point = lower.startsWith("#x") ? parseInt(lower.slice(2), 16) : Number(lower.slice(1));
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : "�";
  });
}
function tidy(value, limit = 1000) {
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").replace(/\s+/gu, " ").trim().slice(0, limit);
}
function attributes(opening) {
  const values = {};
  for (const match of opening.matchAll(/\s([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    values[match[1].toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? "");
  }
  return values;
}

// Read-only tokenization: never execute HTML or return its markup/attributes.
// Keep offsets and ancestry so nested cards/tables retain their actual section
// boundaries instead of borrowing rows from the next published section.
function parseHtml(html) {
  const root = { tag: "root", children: [], start: 0, end: html.length, hidden: false };
  const stack = [root];
  const elements = [];
  const tokens = /<!--[\s\S]*?-->|<![^>]*>|<\/?([a-z][\w:-]*)\b(?:[^>"']|"[^"]*"|'[^']*')*>|[^<]+|</gi;
  for (const match of html.matchAll(tokens)) {
    const token = match[0];
    if (token.startsWith("<!")) continue;
    if (!match[1]) {
      stack.at(-1).children.push({ text: decodeEntities(token), parent: stack.at(-1), start: match.index });
      continue;
    }
    const tag = match[1].toLowerCase();
    if (token.startsWith("</")) {
      const index = stack.findLastIndex((node) => node.tag === tag);
      if (index > 0) {
        for (let i = index; i < stack.length; i++) stack[i].end = match.index + token.length;
        stack.length = index;
      }
      continue;
    }
    if (elements.length >= 20_000 || stack.length > 100) throw new Error("Newsletter structure exceeds limits");
    const parent = stack.at(-1);
    const attrs = attributes(token);
    const hidden = parent.hidden || omitted.has(tag) || "hidden" in attrs || attrs["aria-hidden"] === "true"
      || /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(attrs.style || "");
    const node = { tag, attrs, hidden, parent, start: match.index, openingEnd: match.index + token.length, end: html.length, children: [] };
    parent.children.push(node);
    elements.push(node);
    if (voidTags.has(tag) || /\/\s*>$/.test(token)) node.end = node.openingEnd;
    else stack.push(node);
  }
  return { root, elements };
}
function text(node, limit = 1000, skipSourceLabels = false) {
  const parts = [];
  function visit(current) {
    if (current.hidden) return;
    if (current.text !== undefined) { parts.push(current.text); return; }
    if (skipSourceLabels && current.tag === "a" && /^source$/i.test(text(current, 100))) return;
    if (blockTags.has(current.tag)) parts.push(" ");
    for (const child of current.children || []) visit(child);
    if (blockTags.has(current.tag)) parts.push(" ");
  }
  visit(node);
  return tidy(parts.join(""), limit);
}
function descendants(node, predicate) {
  const result = [];
  function visit(current) {
    for (const child of current.children || []) {
      if (child.hidden) continue;
      if (predicate(child)) result.push(child);
      visit(child);
    }
  }
  visit(node);
  return result;
}
function hasAncestor(node, predicate) {
  for (let parent = node.parent; parent; parent = parent.parent) if (predicate(parent)) return true;
  return false;
}

function publicUrl(value) {
  let url;
  try { url = new URL(value, NEWSLETTER_PUBLICATION_URL); } catch { return null; }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (url.protocol !== "https:" || url.username || url.password || !host.includes(".")
    || /(?:^|\.)(?:localhost|local|internal|invalid|test|example)$/.test(host)
    || /^(?:0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(host)
    || host.includes(":")) return null;
  if (/unsubscribe|manage.preferences/i.test(url.pathname)) return null;
  for (const key of url.searchParams.keys()) {
    if (/(?:token|password|secret|api.?key|authorization|^auth$|email|unsubscribe)/i.test(key)) return null;
  }
  return url.href.length <= 2000 ? url.href : null;
}
function firstUrl(node) {
  for (const anchor of descendants(node, ({ tag }) => tag === "a")) {
    const value = anchor.attrs.href && publicUrl(anchor.attrs.href);
    if (value) return value;
  }
  return null;
}
function itemFrom(node) {
  let title = "";
  let body = text(node, 4000, true);
  if (node.tag === "tr") {
    const cells = descendants(node, ({ tag }) => tag === "td");
    if (!cells.length) return null;
    const values = cells.map((cell) => text(cell, 2000, true));
    title = pickTrendName(values);
    body = values.filter((value) => value && !/^\d{1,3}\s*[.):\-]?$/u.test(value)).map((value) => {
      const unranked = value.replace(/^\d{1,3}\s*[.):\-]\s*/u, "");
      return unranked.startsWith(title) ? unranked.slice(title.length).replace(/^\s*[:—–-]\s*/u, "") : unranked;
    }).filter(Boolean).join(" · ");
  } else if (node.tag === "div" && /^\d{1,3}\s*[.):\-]/u.test(body)) {
    const spans = descendants(node, ({ tag }) => tag === "span");
    if (spans.length >= 2) title = pickTrendName(spans.map((span) => text(span, 2000, true)));
    body = body.replace(/^\d{1,3}\s*[.):\-]\s*/u, "");
  }
  if (!title) {
    const heading = descendants(node, ({ tag }) => ["strong", "b", "h5", "h6"].includes(tag))[0];
    title = heading ? text(heading, 500) : "";
  }
  if (title && body.startsWith(title)) body = body.slice(title.length).replace(/^\s*[:—–-]\s*/u, "");
  title = tidy(title, 500);
  body = tidy(body, 1000);
  if (!title && !body) return null;
  return { title, text: body, url: firstUrl(node) };
}
function sectionItems(elements, start, end, sectionId) {
  const candidates = elements.filter((node) => {
    if (node.hidden || node.start < start || node.start >= end || !["p", "tr", "li", "div"].includes(node.tag)) return false;
    if (hasAncestor(node, (parent) => ["tr", "li", "p"].includes(parent.tag))) return false;
    if (node.tag === "div") {
      const rankedCard = /^\d{1,3}\s*[.):\-]/u.test(text(node, 100));
      if (!rankedCard || descendants(node, ({ tag }) => ["div", "p", "tr", "li"].includes(tag)).length) return false;
    }
    return true;
  });
  const seen = new Set();
  const items = candidates.flatMap((node) => {
    const item = itemFrom(node);
    if (!item) return [];
    const id = hash(`${sectionId}\0${item.title}\0${item.text}\0${item.url || ""}`);
    if (seen.has(id)) return [];
    seen.add(id);
    return [{ ...item, id, position: node.start }];
  });
  // Preserve all 50 ranked rows when a section also has explanatory notes.
  const chosen = items.length > MAX_ITEMS
    ? [...items.filter(({ title }) => title).slice(0, MAX_ITEMS), ...items.filter(({ title }) => !title)].slice(0, MAX_ITEMS).sort((a, b) => a.position - b.position)
    : items;
  return chosen.map(({ position, ...item }) => item);
}

export function projectNewsletterWidget(newsletter, now = Date.now()) {
  if (!newsletter) return null;
  if (typeof newsletter.html !== "string" || !newsletter.html.trim() || newsletter.html.length > MAX_HTML) throw new Error("Newsletter content unavailable");
  const edition = getNewsletterEdition(newsletter, now);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(new Date(now)).reduce((result, part) => ({ ...result, [part.type]: part.value }), {});
  const todayDate = `${today.year}-${today.month}-${today.day}`;
  if (!edition.date || edition.date > todayDate) throw new Error("Newsletter edition date unavailable");
  const { root, elements } = parseHtml(newsletter.html);
  const firstTitle = elements.find(({ tag, hidden }) => tag === "h1" && !hidden);
  const subject = typeof newsletter.subject === "string" ? newsletter.subject.slice(0, 2000) : "";
  const title = text(parseHtml(subject).root, 500) || (firstTitle ? text(firstTitle, 500) : "");
  const received = typeof newsletter.receivedAt === "string" && Number.isFinite(Date.parse(newsletter.receivedAt)) ? newsletter.receivedAt : null;
  const id = hash(`${edition.date}\0${title}\0${received || ""}`);
  const headings = elements.filter(({ tag, hidden }) => !hidden && /^h[234]$/.test(tag)).slice(0, MAX_SECTIONS + 1);
  const introEnd = headings[0]?.start ?? newsletter.html.length;
  const intro = tidy(elements.filter((node) => !node.hidden && node.tag === "p" && node.start < introEnd
    && !hasAncestor(node, (parent) => parent.tag === "p")).map((node) => text(node, 1500)).join("\n"), 1500);
  const sections = headings.slice(0, MAX_SECTIONS).map((heading, index) => {
    const sectionTitle = text(heading, 500);
    const sectionId = hash(`${id}\0${index}\0${sectionTitle}`);
    let end = headings[index + 1]?.start ?? newsletter.html.length;
    const container = heading.parent;
    if (["div", "section", "article"].includes(container?.tag)
      && descendants(container, ({ tag }) => /^h[234]$/.test(tag)).length === 1) end = Math.min(end, container.end);
    return { id: sectionId, title: sectionTitle, items: sectionItems(elements, heading.end, end, sectionId) };
  });
  if (!headings.length) {
    const sectionId = hash(`${id}\0unsectioned`);
    sections.push({ id: sectionId, title: "", items: sectionItems(elements, firstTitle?.end || root.start, root.end, sectionId) });
  }
  return { id, editionDate: edition.date, title, intro, publishedAt: received,
    publicationUrl: NEWSLETTER_PUBLICATION_URL, stale: edition.date < todayDate, sections };
}

export async function getNewsletterWidget({ getNewsletter = getLatestNewsletter, now = Date.now } = {}) {
  return projectNewsletterWidget(await getNewsletter(), now());
}
