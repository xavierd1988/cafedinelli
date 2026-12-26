import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import * as sourceLink from "../lib/sourceLink.js";
import * as newsletterParse from "../lib/newsletterParse.js";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const tests = [];
async function test(name, task) {
  try { await task(); tests.push({ name, ok: true }); }
  catch (error) { tests.push({ name, ok: false, error: error.stack }); }
}

// Run real component functions and event handlers with deterministic hooks.
// Child popup components are markers: no API, browser UI or live POST occurs.
function hooks() {
  const slots = []; let cursor = 0; let pending = []; let unmounted = false;
  const state = { writes: 0, writesAfterUnmount: 0 };
  function slot(kind, initial) {
    const index = cursor++;
    if (!slots[index]) slots[index] = { kind, ...initial };
    assert.equal(slots[index].kind, kind);
    return slots[index];
  }
  function effect(callback, deps) {
    const current = slot("effect", { deps: undefined, cleanup: null });
    if (!deps || !current.deps || deps.some((value, i) => !Object.is(value, current.deps[i]))) pending.push(() => {
      current.cleanup?.(); current.cleanup = callback(); current.deps = deps;
    });
  }
  const react = {
    useState(initial) {
      const current = slot("state", { value: typeof initial === "function" ? initial() : initial });
      return [current.value, (next) => {
        if (unmounted) state.writesAfterUnmount++;
        state.writes++; current.value = typeof next === "function" ? next(current.value) : next;
      }];
    },
    useRef(initial) { return slot("ref", { value: { current: initial } }).value; },
    useId() { return slot("id", { value: `test-${cursor}` }).value; },
    useEffect: effect, useLayoutEffect: effect,
    useMemo(make, deps) {
      const current = slot("memo", { deps: null });
      if (!current.deps || deps.some((value, i) => !Object.is(value, current.deps[i]))) {
        current.value = make(); current.deps = deps;
      }
      return current.value;
    },
    useCallback(callback, deps) { return react.useMemo(() => callback, deps); }
  };
  return { react, state,
    render(component, props) { cursor = 0; pending = []; return component(props); },
    flushEffects() { const effects = pending; pending = []; effects.forEach((run) => run()); },
    unmount() { unmounted = true; slots.forEach((current) => current.cleanup?.()); pending = []; }
  };
}
function elements(tree) {
  const result = [];
  function visit(value) {
    if (!value) return;
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (typeof value !== "object" || !value.props) return;
    result.push(value); visit(value.props.children);
  }
  visit(tree); return result;
}
function marker(name) { return function Marker() { return name; }; }
async function compile(file, runtime, overrides = {}) {
  const source = await readFile(new URL(`../components/${file}`, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { fileName: file, reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true, target: ts.ScriptTarget.ES2022 } });
  assert.equal(compiled.diagnostics.length, 0, `${file} compiles`);
  const module = { exports: {} };
  const moduleRequire = (name) => {
    if (name === "react") return runtime.react;
    if (name === "../lib/newsletterParse.js") return newsletterParse;
    if (name === "react-dom") return { createPortal: (node) => node };
    if (name === "../lib/sourceLink.js") return sourceLink;
    if (name in overrides) return { __esModule: true, default: overrides[name] };
    return require(name);
  };
  new Function("require", "module", "exports", compiled.outputText)(moduleRequire, module, module.exports);
  return module.exports;
}
async function mobileNewsletter() {
  const runtime = hooks();
  const names = ["NewsletterContent", "XTrendsPopup", "TikTokTrendsPopup", "YouTubePopup", "TopicPopup", "MobileShopDialog"];
  const children = Object.fromEntries(names.map((name) => [name, marker(name)]));
  const module = await compile("MobileNewsletter.jsx", runtime, Object.fromEntries(names.map((name) => [`./${name}.jsx`, children[name]])));
  return { runtime, children, render: (props = {}) => runtime.render(module.default, { html: "<h2>Published newsletter</h2>", ...props }) };
}
function clickEvent({ attribute, title, href, linkTitle = "Published article" } = {}) {
  const row = attribute ? { getAttribute: (name) => name === attribute ? title : null } : null;
  const link = href ? { href, textContent: linkTitle } : null;
  return { prevented: false, stopped: false,
    target: { closest(selector) { return selector === `[${attribute}]` ? row : selector === "a[href]" ? link : null; } },
    preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } };
}
const flushPromises = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

await test("each marked social row opens its matching existing popup and consumes the click once", async () => {
  for (const [attribute, popup] of [["data-x-trend", "XTrendsPopup"], ["data-tiktok-trend", "TikTokTrendsPopup"], ["data-youtube-trend", "YouTubePopup"]]) {
    const ui = await mobileNewsletter(); const before = ui.render();
    const paper = elements(before).find(({ type }) => type === ui.children.NewsletterContent);
    const event = clickEvent({ attribute, title: "  Published trend  ", href: "https://example.com/source" });
    paper.props.onClick(event);
    const tree = elements(ui.render());
    const selected = tree.find(({ type }) => type === ui.children[popup]);
    assert.equal(selected.props.trend, "Published trend"); assert.equal(event.prevented, true); assert.equal(event.stopped, true);
    assert.equal(tree.filter(({ type }) => [ui.children.XTrendsPopup, ui.children.TikTokTrendsPopup, ui.children.YouTubePopup, ui.children.TopicPopup].includes(type)).length, 1);
    selected.props.onClose();
    assert.ok(!elements(ui.render()).some(({ type }) => type === ui.children[popup]));
  }
});

await test("Google rows stay owned by NewsletterContent and never bubble into a generic article popup", async () => {
  const runtime = hooks(); const selected = []; const generalClicks = [];
  const Popup = marker("GoogleTrendsPopup");
  const module = await compile("NewsletterContent.jsx", runtime, { "./GoogleTrendsCategories.jsx": marker("GoogleTrendsCategories"), "./GoogleTrendsPopup.jsx": Popup });
  const tree = runtime.render(module.default, { html: "<h2>GOOGLE TRENDS</h2><table><tr><td>1. Existing trend</td><td>100K searches</td></tr></table>",
    onSelectTrend: (title) => selected.push(title), onClick: (event) => generalClicks.push(event) });
  const paper = elements(tree).find(({ type }) => type === "div");
  paper.props.ref.current = { contains: () => true };
  const event = clickEvent({ attribute: "data-google-trend", title: "Existing trend", href: "https://trends.google.com/" });
  paper.props.onClick(event);
  assert.deepEqual(selected, ["Existing trend"]); assert.equal(generalClicks.length, 0);
  assert.equal(event.prevented, true); assert.equal(event.stopped, true);
  assert.match(paper.props.dangerouslySetInnerHTML.__html, /data-google-trend="Existing trend"/);
});

await test("Amazon rows and real Amazon links open the mobile shop; unrelated domains remain article links", async () => {
  for (const event of [clickEvent({ attribute: "data-amazon-product", title: "Real product" }),
    clickEvent({ href: "https://www.amazon.com/dp/REAL", linkTitle: "Real product" }),
    clickEvent({ href: "https://amzn.to/example", linkTitle: "Real product" })]) {
    const ui = await mobileNewsletter(); let closed = 0;
    const paper = elements(ui.render()).find(({ type }) => type === ui.children.NewsletterContent);
    paper.props.onClick(event);
    const shop = elements(ui.render({ onShopClose: () => { closed++; } })).find(({ type }) => type === ui.children.MobileShopDialog);
    assert.equal(shop.props.selectedName, "Real product"); assert.equal(event.prevented, true);
    shop.props.onClose(); assert.equal(closed, 1);
    assert.ok(!elements(ui.render()).some(({ type }) => type === ui.children.MobileShopDialog));
  }
  const ui = await mobileNewsletter(); const paper = elements(ui.render()).find(({ type }) => type === ui.children.NewsletterContent);
  paper.props.onClick(clickEvent({ href: "https://amazon.com.example.org/story", linkTitle: "Real article" }));
  const article = elements(ui.render()).find(({ type }) => type === ui.children.TopicPopup);
  assert.equal(article.props.articleHref, "https://amazon.com.example.org/story");
  assert.ok(!elements(ui.render()).some(({ type }) => type === ui.children.MobileShopDialog));
  const opened = await mobileNewsletter();
  assert.ok(elements(opened.render({ shopOpen: true })).some(({ type }) => type === opened.children.MobileShopDialog));
});

await test("public article URLs are preserved and unsupported URL schemes do not open internal popups", async () => {
  const ui = await mobileNewsletter(); const event = clickEvent({ href: "https://apnews.com/article/published?source=cafe", linkTitle: "Published headline" });
  elements(ui.render()).find(({ type }) => type === ui.children.NewsletterContent).props.onClick(event);
  const popup = elements(ui.render()).find(({ type }) => type === ui.children.TopicPopup);
  assert.equal(popup.props.topic, "Published headline"); assert.equal(popup.props.articleHref, "https://apnews.com/article/published?source=cafe");
  for (const href of ["javascript:alert(1)", "mailto:reader@example.com", "data:text/html,hello", "not-a-url"]) {
    const invalid = await mobileNewsletter(); const click = clickEvent({ href });
    elements(invalid.render()).find(({ type }) => type === invalid.children.NewsletterContent).props.onClick(click);
    assert.ok(!elements(invalid.render()).some(({ type }) => type === invalid.children.TopicPopup));
    assert.equal(click.prevented, false);
  }
});

await test("the mobile shop reads the product cache once and never assigns approximate-match photos or prices", async () => {
  const original = { fetch: globalThis.fetch, document: globalThis.document };
  const calls = []; const node = { shows: 0, closes: 0, showModal() { this.shows++; }, close() { this.closes++; } };
  globalThis.document = { body: {} };
  globalThis.fetch = async (url, options) => {
    assert.equal(options.method || "GET", "GET", "This test must never submit a live POST"); calls.push({ url, options });
    return Response.json({ products: [
      { name: "Real product Plus", image: "https://images.example.com/wrong.jpg", price: "$999", amazonUrl: "https://www.amazon.com/dp/WRONG" },
      { name: "Other product", image: "https://images.example.com/right.jpg", price: "$19", amazonUrl: "https://www.amazon.com/dp/RIGHT" }
    ] });
  };
  const runtime = hooks(); const module = await compile("MobileShopDialog.jsx", runtime);
  const props = { html: "<h2>AMAZON BEST SELLERS</h2><table><tr><td>1. Real product</td><td>#1 Home</td></tr><tr><td>2. Other product</td><td>#2 Home</td></tr></table>", selectedName: "Real product", onClose() {} };
  try {
    let tree = runtime.render(module.default, props);
    tree.props.ref.current = node; runtime.flushEffects(); await flushPromises();
    tree = runtime.render(module.default, props); runtime.flushEffects();
    assert.equal(calls.length, 1); assert.equal(calls[0].url, "/api/products"); assert.equal(node.shows, 1);
    const cards = elements(tree).filter(({ props }) => props.className?.startsWith("m-shop-product"));
    assert.equal(cards.length, 2); assert.match(cards[0].props.className, /is-selected/);
    const firstImage = elements(cards[0]).find(({ type }) => type === "img");
    assert.equal(firstImage, undefined, "Real product Plus does not hydrate Real product");
    assert.equal(elements(cards[1]).find(({ type }) => type === "img").props.src, "https://images.example.com/right.jpg");
    assert.match(cards[0].props.href, /^https:\/\/www\.amazon\.com\/s\?k=Real%20product$/);
    runtime.unmount(); assert.equal(calls[0].options.signal.aborted, true); assert.equal(node.closes, 1);
  } finally { Object.assign(globalThis, original); }
});

await test("shop cleanup aborts pending reads; Escape, close and a real backdrop click close its dialog", async () => {
  const original = { fetch: globalThis.fetch, document: globalThis.document };
  globalThis.document = { body: {} };
  let resolve; let request;
  globalThis.fetch = (url, options) => { assert.equal(options.method || "GET", "GET"); request = options; return new Promise((done) => { resolve = done; }); };
  const runtime = hooks(); const module = await compile("MobileShopDialog.jsx", runtime);
  let closed = 0;
  const node = { showModal() {}, close() {} };
  try {
    const tree = runtime.render(module.default, { html: "", onClose: () => { closed++; } });
    tree.props.ref.current = node; runtime.flushEffects();
    const cancel = { prevented: false, preventDefault() { this.prevented = true; } };
    tree.props.onCancel(cancel); assert.equal(cancel.prevented, true); assert.equal(closed, 1);
    elements(tree).find(({ type, props }) => type === "button" && props["aria-label"] === "Close the shop").props.onClick();
    assert.equal(closed, 2);
    const dialog = { getBoundingClientRect: () => ({ left: 10, right: 100, top: 10, bottom: 100 }) };
    tree.props.onClick({ target: dialog, currentTarget: dialog, clientX: 50, clientY: 50 }); assert.equal(closed, 2);
    tree.props.onClick({ target: dialog, currentTarget: dialog, clientX: 5, clientY: 50 }); assert.equal(closed, 3);
    runtime.unmount(); assert.equal(request.signal.aborted, true);
    resolve(Response.json({ products: [] })); await flushPromises(); assert.equal(runtime.state.writesAfterUnmount, 0);
  } finally { Object.assign(globalThis, original); }
});

await test("the cache-only shop hides invalid external product URLs and keeps newsletter links on cache failure", async () => {
  const original = { fetch: globalThis.fetch, document: globalThis.document };
  globalThis.document = { body: {} };
  try {
    globalThis.fetch = async (url, options) => {
      assert.equal(url, "/api/products"); assert.equal(options.method || "GET", "GET");
      return Response.json({ products: [
        { name: "Valid", amazonUrl: "https://www.amazon.com/dp/VALID" },
        { name: "Wrong host", amazonUrl: "https://amazon.com.example.org/wrong" },
        { name: "Unsafe scheme", amazonUrl: "javascript:alert(1)" },
        { name: "HTTP", amazonUrl: "http://www.amazon.com/dp/INSECURE" }
      ] });
    };
    const runtime = hooks(); const module = await compile("MobileShopDialog.jsx", runtime);
    const props = { html: "", onClose() {} };
    let tree = runtime.render(module.default, props); tree.props.ref.current = { showModal() {}, close() {} };
    runtime.flushEffects(); await flushPromises(); tree = runtime.render(module.default, props);
    const cards = elements(tree).filter(({ props }) => props.className?.startsWith("m-shop-product"));
    assert.equal(cards.length, 1); assert.equal(cards[0].props.href, "https://www.amazon.com/dp/VALID");
    runtime.unmount();

    globalThis.fetch = async () => new Response("Unavailable", { status: 503 });
    const failed = hooks(); const failedModule = await compile("MobileShopDialog.jsx", failed);
    const fallbackProps = { html: "<h2>AMAZON</h2><table><tr><td>1. Published product</td><td>#1 Home</td></tr></table>", onClose() {} };
    let fallback = failed.render(failedModule.default, fallbackProps); fallback.props.ref.current = { showModal() {}, close() {} };
    failed.flushEffects(); await flushPromises(); fallback = failed.render(failedModule.default, fallbackProps);
    const fallbackCard = elements(fallback).find(({ props }) => props.className?.startsWith("m-shop-product"));
    assert.equal(fallbackCard.props.href, "https://www.amazon.com/s?k=Published%20product");
    assert.ok(elements(fallback).some(({ props }) => props.role === "status" && String(props.children).includes("Photos are unavailable")));
    failed.unmount();
  } finally { Object.assign(globalThis, original); }
});

function linkEnvironment(hash) {
  let sequence = 0;
  const frames = new Map(); const timers = new Map(); const listeners = new Map(); const observers = [];
  const targets = { "[data-cafe-newsletter]": [], "[data-cafe-google-trends]": [] };
  const browser = {
    location: { hash }, requestAnimationFrame(callback) { const id = ++sequence; frames.set(id, callback); return id; },
    cancelAnimationFrame(id) { frames.delete(id); },
    setTimeout(callback, ms) { assert.equal(ms, 15000); const id = ++sequence; timers.set(id, callback); return id; },
    clearTimeout(id) { timers.delete(id); },
    addEventListener(name, callback) { listeners.set(name, callback); }, removeEventListener(name) { listeners.delete(name); },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; this.active = false; observers.push(this); }
      observe(body, options) { assert.ok(body); assert.deepEqual(options, { childList: true, subtree: true }); this.active = true; }
      disconnect() { this.active = false; }
    }
  };
  return { browser, page: { body: {}, querySelectorAll: (selector) => targets[selector] || [] }, targets, frames, timers, listeners, observers,
    frame() { const queued = [...frames.values()]; frames.clear(); queued.forEach((callback) => callback()); },
    mutate() { observers.filter(({ active }) => active).forEach(({ callback }) => callback()); },
    expire() { const queued = [...timers.values()]; timers.clear(); queued.forEach((callback) => callback()); },
    changeHash(next) { browser.location.hash = next; listeners.get("hashchange")(); }
  };
}
function target(visible) { return { calls: [], getClientRects: () => visible ? [{}] : [],
  getBoundingClientRect: () => ({ width: visible ? 320 : 0 }), scrollIntoView(options) { this.calls.push(options); } }; }
const linkModule = await compile("CafeLinkTarget.jsx", hooks());

await test("hash navigation selects the visible mobile paper rather than the hidden desktop tree", async () => {
  const env = linkEnvironment("#newsletter"); const hidden = target(false); const mobile = target(true);
  env.targets["[data-cafe-newsletter]"] = [hidden, mobile];
  const stop = linkModule.startCafeLinkTarget({ window: env.browser, document: env.page });
  assert.equal(mobile.calls.length, 0, "URL state gets one layout turn before scrolling"); env.frame();
  assert.equal(hidden.calls.length, 0); assert.deepEqual(mobile.calls, [{ block: "start", behavior: "instant" }]);
  assert.ok(env.observers.every(({ active }) => !active)); assert.equal(env.timers.size, 0);
  stop(); assert.equal(env.listeners.size, 0); assert.equal(env.frames.size, 0);
});

await test("Google Trends waits for its asynchronous portal, coalesces mutations, then disconnects", async () => {
  const env = linkEnvironment("#google-trends");
  const stop = linkModule.startCafeLinkTarget({ window: env.browser, document: env.page });
  env.frame(); assert.ok(env.observers.some(({ active }) => active));
  const portal = target(true); env.targets["[data-cafe-google-trends]"] = [target(false), portal];
  env.mutate(); env.mutate(); assert.equal(env.frames.size, 1); env.frame();
  assert.equal(portal.calls.length, 1); env.mutate(); assert.equal(env.frames.size, 0);
  assert.ok(env.observers.every(({ active }) => !active)); stop();
});

await test("hash changes cancel previous targets and missing portals stop being observed after fifteen seconds", async () => {
  const env = linkEnvironment("#newsletter"); const paper = target(true); const trends = target(true);
  env.targets["[data-cafe-newsletter]"] = [paper]; env.targets["[data-cafe-google-trends]"] = [trends];
  const stop = linkModule.startCafeLinkTarget({ window: env.browser, document: env.page });
  env.changeHash("#google-trends"); env.frame();
  assert.equal(paper.calls.length, 0); assert.equal(trends.calls.length, 1);
  env.targets["[data-cafe-google-trends]"] = []; env.changeHash("#google-trends"); env.frame();
  assert.equal(env.timers.size, 1); env.expire(); assert.ok(env.observers.every(({ active }) => !active));
  env.targets["[data-cafe-google-trends]"] = [trends]; env.mutate(); env.frame(); assert.equal(trends.calls.length, 1);
  env.changeHash("#newsletter"); assert.equal(env.frames.size, 1);
  env.changeHash("#unrelated"); env.frame(); assert.equal(paper.calls.length, 0); assert.equal(env.timers.size, 0);
  env.changeHash("#newsletter"); assert.equal(env.frames.size, 1);
  stop(); env.frame(); assert.equal(paper.calls.length, 0, "unmount cancels a still-pending scroll");
  assert.ok(env.observers.every(({ active }) => !active)); assert.equal(env.timers.size, 0);
  assert.equal(env.frames.size, 0); assert.equal(env.listeners.size, 0);
});

for (const result of tests) console.log(`${result.ok ? "PASS" : "FAIL"} ${result.name}${result.error ? `\n${result.error}` : ""}`);
if (tests.some(({ ok }) => !ok)) process.exitCode = 1;
else console.log(`\n${tests.length} mobile cafe tests passed. No live POSTs or UI automation were used.`);
