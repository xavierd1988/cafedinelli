import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../lib/paperViewport.js", import.meta.url), "utf8");
const { paperViewportHeight, startPaperViewportFill } = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
);
const property = "--paper-viewport-min-height";
let passed = 0;
function test(name, run) { run(); passed++; console.log(`PASS ${name}`); }
function near(actual, expected) { assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`); }

function eventTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, callback) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(callback);
    },
    removeEventListener(type, callback) { listeners.get(type)?.delete(callback); },
    emit(type) { [...(listeners.get(type) || [])].forEach((callback) => callback()); },
    listenerCount() { return [...listeners.values()].reduce((sum, set) => sum + set.size, 0); }
  };
}

function fixture({ visual = true, observers = true } = {}) {
  const frames = new Map(), mutations = [], resizes = [], values = new Map(), classes = new Set();
  const rect = { top: 100, width: 400, left: 0 };
  let nextFrame = 0, reads = 0, writes = 0;
  const notify = (list) => list.filter((item) => item.connected).forEach((item) => item.callback());
  const element = {
    classList: { contains: (name) => classes.has(name) },
    getBoundingClientRect() { reads++; return { ...rect }; },
    style: {
      width: "800px",
      getPropertyValue: (name) => values.get(name) || "",
      setProperty(name, value) { values.set(name, value); writes++; notify(mutations); },
      removeProperty(name) { values.delete(name); notify(mutations); }
    }
  };
  const view = { ...eventTarget(), innerHeight: 900,
    requestAnimationFrame(callback) { frames.set(++nextFrame, callback); return nextFrame; },
    cancelAnimationFrame(id) { frames.delete(id); }
  };
  if (visual) view.visualViewport = { ...eventTarget(), height: 900, offsetTop: 0 };
  function observerClass(list) {
    return class {
      constructor(callback) { this.callback = callback; this.connected = false; list.push(this); }
      observe(target) { assert.equal(target, element); this.connected = true; }
      disconnect() { this.connected = false; }
    };
  }
  if (observers) {
    view.MutationObserver = observerClass(mutations);
    view.ResizeObserver = observerClass(resizes);
  }
  const stop = startPaperViewportFill(element, view);
  return {
    element, view, rect, stop, values, mutations, resizes,
    get reads() { return reads; }, get writes() { return writes; }, get pending() { return frames.size; },
    value() { return Number.parseFloat(values.get(property)); },
    mutate() { notify(mutations); }, resize() { notify(resizes); },
    fullscreen(enabled) {
      enabled ? classes.add("is-fullscreen") : classes.delete("is-fullscreen");
      notify(mutations);
    },
    flush() {
      let count = 0;
      while (frames.size) {
        assert.ok(++count <= 10, "controller must settle instead of observing its own writes forever");
        const pending = [...frames.values()]; frames.clear(); pending.forEach((callback) => callback());
      }
    }
  };
}

test("scaled coordinates fill the viewport with the intended 2px bleed", () => {
  near(paperViewportHeight({ top: 100, renderedWidth: 400, localWidth: 800, viewportBottom: 900 }), 1604);
});
test("portrait tablet projection fills the letterboxed desktop scene", () => {
  const scale = 768 / 1600;
  const top = (1024 - 900 * scale) / 2 + 96 / 2.54 + 6.8 * scale;
  const height = paperViewportHeight({ top, renderedWidth: 805.4 * scale, localWidth: 805.4, viewportBottom: 1024 });
  assert.ok(height > 821.8);
  near(top + height * scale, 1026);
});
test("short landscape requires shrinking the saved panel, not only growing it", () => {
  const scale = 250 / 900, top = 96 / 2.54 + 6.8 * scale;
  const height = paperViewportHeight({ top, renderedWidth: 805.4 * scale, localWidth: 805.4, viewportBottom: 250 });
  assert.ok(height < 821.8);
  near(top + height * scale, 252);
});
test("hidden, zero-sized, invalid and nonfinite geometry does not produce a CSS height", () => {
  const valid = { top: 100, renderedWidth: 400, localWidth: 800, viewportBottom: 900 };
  for (const invalid of [{ renderedWidth: 0 }, { localWidth: 0 }, { renderedWidth: -1 },
    { top: NaN }, { viewportBottom: Infinity }, { localWidth: undefined }]) {
    assert.equal(paperViewportHeight({ ...valid, ...invalid }), null);
  }
  assert.equal(paperViewportHeight({ ...valid, top: 1000 }), 0);
});
test("controller coalesces events and settles after its own style mutation", () => {
  const f = fixture();
  for (let index = 0; index < 20; index++) { f.view.emit("resize"); f.resize(); f.mutate(); }
  assert.equal(f.pending, 1);
  f.flush(); assert.equal(f.value(), 1604); assert.equal(f.writes, 1); assert.equal(f.pending, 0);
  f.resize(); f.flush(); assert.equal(f.writes, 1);
  f.stop();
});
test("VisualViewport uses its real bottom, including its offset and resize/scroll events", () => {
  const f = fixture();
  f.view.visualViewport.height = 600; f.view.visualViewport.offsetTop = 20;
  f.flush(); assert.equal(f.value(), 1044);
  f.view.visualViewport.offsetTop = 40; f.view.visualViewport.emit("scroll");
  f.flush(); assert.equal(f.value(), 1084);
  f.view.visualViewport.height = 500; f.view.visualViewport.emit("resize");
  f.flush(); assert.equal(f.value(), 884); f.stop();
});
test("innerHeight fallback works without VisualViewport or observers", () => {
  const f = fixture({ visual: false, observers: false });
  f.flush(); assert.equal(f.value(), 1604);
  f.view.innerHeight = 700; f.view.emit("resize"); f.flush(); assert.equal(f.value(), 1204);
  f.stop(); assert.equal(f.view.listenerCount(), 0);
});
test("hidden desktop is ignored and measured when it becomes visible again", () => {
  const f = fixture(); f.rect.width = 0; f.flush();
  assert.equal(f.writes, 0);
  f.rect.width = 400; f.resize(); f.flush(); assert.equal(f.value(), 1604);
  f.rect.width = 0; f.view.emit("resize"); f.flush(); assert.equal(f.writes, 1);
  f.rect.width = 600; f.resize(); f.flush(); near(f.value(), 1069.34);
  f.stop();
});
test("fullscreen skips scene measurement and exiting fullscreen restores it", () => {
  const f = fixture(); f.flush(); const reads = f.reads;
  f.fullscreen(true); f.rect.top = 0; f.rect.width = 900;
  f.resize(); f.view.emit("resize"); f.flush(); assert.equal(f.reads, reads);
  assert.equal(f.value(), 1604);
  f.fullscreen(false); f.rect.top = 200; f.rect.width = 400; f.flush();
  assert.equal(f.value(), 1404); f.stop();
});
test("vertical drag and local-width changes recompute in the current scene scale", () => {
  const f = fixture(); f.flush();
  f.rect.top = 200; f.mutate(); f.flush(); assert.equal(f.value(), 1404);
  f.element.style.width = "1000px"; f.rect.width = 500; f.mutate(); f.flush();
  assert.equal(f.value(), 1404); f.stop();
});
test("horizontal shop translation leaves the vertical fill stable", () => {
  const f = fixture(); f.flush(); f.rect.left += 900; f.mutate(); f.flush();
  assert.equal(f.value(), 1604); assert.equal(f.writes, 1); f.stop();
});
test("cleanup cancels pending frames, removes listeners/height and disconnects observers", () => {
  const f = fixture(); f.flush(); f.view.emit("resize"); assert.equal(f.pending, 1);
  f.stop(); assert.equal(f.pending, 0); assert.equal(f.values.has(property), false);
  assert.equal(f.view.listenerCount(), 0); assert.equal(f.view.visualViewport.listenerCount(), 0);
  assert.ok([...f.mutations, ...f.resizes].every((observer) => !observer.connected));
  const reads = f.reads; f.view.emit("resize"); f.resize(); f.mutate(); f.flush();
  assert.equal(f.reads, reads);
});

// Pin the layout contract that makes the computed *smaller* height effective.
// This checks declarations, not pixel rendering: actual browser QA remains separate.
const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
test("normal panel applies both fill bounds; fullscreen releases both", () => {
  const uncommented = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const declarations = (selector) => [...uncommented.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((match) => match[1].split(",").some((value) => value.trim() === selector))
    .map((match) => match[2]).join("\n");
  const normal = declarations(".paper-panel"), fullscreen = declarations(".paper-panel.is-fullscreen");
  assert.match(normal, /min-height:\s*var\(--paper-viewport-min-height,\s*0px\)/);
  assert.match(normal, /max-height:\s*var\(--paper-viewport-min-height,\s*none\)/);
  assert.match(fullscreen, /min-height:\s*0\s*;/);
  assert.match(fullscreen, /max-height:\s*none\s*;/);
});

console.log(`${passed} paper viewport tests passed.`);
