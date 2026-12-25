import assert from "node:assert/strict";
import { withoutTitleBlock } from "../lib/newsletterTitle.js";

const news = '<div class="c"><h2>HEADLINES</h2><p>Storms <a href="https://x.test">Source</a></p></div>';
const title = '<div style="background:url(\'a>b\')"><h1>TODAY\'S TRENDS</h1><p>Thursday, December 24, 2026</p><p>USA</p></div>';
assert.equal(withoutTitleBlock(`<div>${title}\n${news}</div>`), `<div>\n${news}</div>`, "only the title block goes");
assert.equal(withoutTitleBlock(`<div><div><div>x</div></div>${title}${news}</div>`), `<div><div><div>x</div></div>${news}</div>`);
for (const kept of [
  `<div><h1>Title</h1>${news}</div>`, // the title is not in a block of its own
  `<div>${news}</div>`, "", "<h1>Alone</h1>", `</div>${title}`,
  `<div><h1>Title</h1><p>${"news ".repeat(80)}</p></div>`, '<div><h1><a href="/x">Story</a></h1></div>'
]) assert.equal(withoutTitleBlock(kept), kept);
assert.equal(withoutTitleBlock(undefined), undefined);
console.log("PASS: the edition's own title block is removed, and never any news.");
