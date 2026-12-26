const SOURCE_TEXT = /^\W*((view|read|see)\s+)?((the|original)\s+)?sources?\b/i;
const SHOP_HOST = /(^|\.)(amazon\.com|amzn\.to)$/i;

// A link that only says "Source" names no topic: let the browser open the
// article itself, in a new tab, instead of a window built from the word.
export function openSourceLink(event, link) {
  if (!link || !SOURCE_TEXT.test(link.textContent || "")) return false;
  let url;
  try { url = new URL(link.href); } catch { return false; }
  if (!["http:", "https:"].includes(url.protocol) || SHOP_HOST.test(url.hostname)) return false;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  event.stopPropagation();
  return true;
}
