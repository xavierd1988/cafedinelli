// The collected edition opens with its own title block: the name and the date
// again, already written above the paper on phones. This takes that block out,
// and nothing else: a block that holds any news, link or table stays.
const MAX_TITLE_TEXT = 300;

export function withoutTitleBlock(html) {
  if (typeof html !== "string") return html;
  const heading = html.search(/<h1[\s>]/i);
  if (heading < 0) return html;
  const open = [];
  for (const tag of html.matchAll(/<(\/?)div\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi)) {
    if (!tag[1]) { open.push(tag.index); continue; }
    const start = open.pop();
    if (start === undefined) return html;
    const end = tag.index + tag[0].length;
    if (start > heading || end < heading) continue;
    // The smallest block around the title.
    const block = html.slice(start, end);
    const text = block.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    if (/<(h[2-6]|a|img|table|ul|ol)\b/i.test(block) || text.length > MAX_TITLE_TEXT) return html;
    return html.slice(0, start) + html.slice(end);
  }
  return html;
}
