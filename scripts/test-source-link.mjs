import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { openSourceLink } from "../lib/sourceLink.js";

function click(href, textContent) {
  const link = { href, textContent, target: "", rel: "" };
  return { link, prevented: false, stopped: false,
    preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } };
}

// A "Source" link goes to the article itself, in a new tab.
for (const text of ["Source", " source ", "View source", "Read the source →", "Sources", "Source: BBC"]) {
  const event = click("https://example.com/story/one", text);
  assert.equal(openSourceLink(event, event.link), true, text);
  assert.equal(event.prevented, false, "the browser follows the link itself");
  assert.equal(event.stopped, true);
  assert.equal(event.link.target, "_blank");
  assert.equal(event.link.rel, "noopener noreferrer");
}

// Everything else keeps its own window: titled links, the shop, unsafe addresses.
for (const [href, text] of [["https://example.com/a", "Published headline"], ["https://example.com/a", "Resources"],
  ["https://example.com/a", ""], ["https://www.amazon.com/dp/X", "Source"], ["https://amzn.to/x", "Source"],
  ["javascript:alert(1)", "Source"], ["data:text/html,x", "Source"], ["not-a-url", "Source"]]) {
  const event = click(href, text);
  assert.equal(openSourceLink(event, event.link), false, `${href} ${text}`);
  assert.equal(event.stopped, false);
  assert.equal(event.link.target, "");
}
assert.equal(openSourceLink(click("", ""), null), false);

// Both papers ask it after the trend rows and before the topic window.
for (const file of ["PaperPanel.jsx", "MobileNewsletter.jsx"]) {
  const code = await readFile(new URL(`../components/${file}`, import.meta.url), "utf8");
  const at = code.search(/if \(openSourceLink\((e|event), link\)\) return;/);
  assert.ok(at > code.indexOf("data-youtube-trend"), `${file}: after the rows`);
  assert.ok(at < code.search(/setTopicPopup\(\{|kind: "topic", title/), `${file}: before the topic window`);
}
console.log("source links ok");
