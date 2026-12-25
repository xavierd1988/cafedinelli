import assert from "node:assert/strict";
import { fitsInFirstHtml, getFirstEdition } from "../lib/firstEdition.js";
import { EDITION_REFRESH, startVisibleRefresh } from "../lib/visibleRefresh.js";

const settle = () => new Promise((resolve) => setImmediate(resolve));

// The page carries the edition, and still goes out when storage fails or is slow.
{
  const edition = { date: "2026-12-24", subject: "Trends", html: "<p>News (Données indisponibles lors de cette collecte)</p>" };
  assert.deepEqual(await getFirstEdition({ read: async () => edition }), { ...edition, html: "<p>News</p>" });
  assert.equal(await getFirstEdition({ read: async () => null }), null);
  assert.equal(await getFirstEdition({ read: async () => ({ html: " " }) }), null);
  assert.equal(await getFirstEdition({ read: () => new Promise(() => {}), waitMs: 5 }), null, "a slow storage never holds the page");
  const warn = console.warn;
  console.warn = () => {};
  try { assert.equal(await getFirstEdition({ read: async () => { throw new Error("down"); } }), null); } finally { console.warn = warn; }
}

// Only plain markup whose tags all match is written into the page itself.
{
  const good = '<div style="color:red"><h1>A &lt; B</h1><p>One <strong>two</strong><br><a href="https://x.test/?a>b">Source</a></p>'
    + "<table><tbody><tr><td>1</td></tr></tbody></table><ul><li>x</li></ul></div>\n<div>5 < 6</div>";
  assert.equal(fitsInFirstHtml(good), true);
  for (const [bad, why] of [
    ["<p>a</p></div>", "stray closing tag"], ["<div><p>a</p>", "tag left open"], ["<div><b>a</div></b>", "crossed tags"],
    ["<p><div>a</div></p>", "block in a paragraph"], ["<div><script>alert(1)</script></div>", "script"],
    ['<img src="x" onerror="alert(1)">', "handler"], ['<a href="javascript:alert(1)">a</a>', "script link"],
    ["<!-- a", "comment"], ["<main>a</main>", "page element"], ["<style>p{}</style>", "style"], ['<div title="a>b</div>', "open quote"],
    ["<a href='1'><a href='2'>x</a></a>", "nested links"], [null, "nothing"], [undefined, "nothing"]
  ]) assert.equal(fitsInFirstHtml(bad), false, why);
}

// After a failure the edition is asked for again within seconds, then calmly.
{
  const page = new EventTarget();
  page.visibilityState = "visible";
  const view = new EventTarget();
  const timers = new Map();
  let next = 0;
  view.setInterval = () => 1;
  view.clearInterval = () => {};
  view.setTimeout = (run, ms) => { timers.set(++next, { run, ms }); return next; };
  view.clearTimeout = (id) => { timers.delete(id); };
  const pending = () => [...timers.values()].map(({ ms }) => ms);
  const fire = (ms) => { const [id, timer] = [...timers].find(([, entry]) => entry.ms === ms); timers.delete(id); timer.run(); };
  let calls = 0;
  let mode = "fail";
  let aborted = false;
  const stop = startVisibleRefresh((signal) => {
    calls += 1;
    if (mode === "fail") return Promise.reject(new Error("network"));
    if (mode === "ok") return Promise.resolve();
    return new Promise((_, reject) => signal.addEventListener("abort", () => { aborted = true; reject(new Error("abort")); }));
  }, { window: view, document: page, ...EDITION_REFRESH });
  await settle();
  assert.deepEqual(pending(), [1000], "first new try after one second");
  for (const [now, then] of [[1000, 2000], [2000, 4000], [4000, 8000], [8000, 15000], [15000, 15000]]) {
    fire(now);
    await settle();
    assert.deepEqual(pending(), [then]);
  }
  assert.equal(calls, 6);
  mode = "hang";
  view.dispatchEvent(new Event("online"));
  await settle();
  assert.deepEqual(pending(), [12000], "a new try replaces the waiting one and is itself limited");
  fire(12000);
  await settle();
  assert.equal(aborted, true, "a try that hangs is given up");
  assert.deepEqual(pending(), [15000]);
  mode = "ok";
  fire(15000);
  await settle();
  assert.deepEqual(pending(), [], "nothing more once it worked");
  mode = "fail";
  view.dispatchEvent(new Event("focus"));
  await settle();
  assert.deepEqual(pending(), [1000], "the count starts over after a success");
  page.visibilityState = "hidden";
  fire(1000);
  await settle();
  assert.equal(calls, 9, "no request while the page is hidden");
  page.visibilityState = "visible";
  page.dispatchEvent(new Event("visibilitychange"));
  await settle();
  assert.equal(calls, 10);
  stop();
  assert.deepEqual(pending(), [], "leaving the page cancels the next try");
}

console.log("PASS: edition inside the page, storage failures, safe markup only, quick retries, hung requests, hidden page and cleanup.");
