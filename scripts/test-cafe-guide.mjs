import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { guideIsDone, guideIsDue, placeBubble, shouldGuide } from "../lib/cafeGuide.js";

// Once per device, only after the café was opened here, never without storage.
const saved = new Map();
globalThis.window = { localStorage: { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) } };
assert.equal(shouldGuide(), false, "never on arrival");
guideIsDue();
assert.equal(shouldGuide(), true);
guideIsDone();
assert.equal(shouldGuide(), false);
guideIsDue();
assert.equal(shouldGuide(), false, "a second coffee does not bring it back");
Object.defineProperty(globalThis.window, "localStorage", { get() { throw new Error("blocked"); } });
guideIsDue(); guideIsDone();
assert.equal(shouldGuide(), false);

// The words never leave the screen nor cover the lit place when there is room.
for (const screen of [{ width: 360, height: 560 }, { width: 411, height: 780 }, { width: 820, height: 1100 }, { width: 1133, height: 577 }, { width: 1440, height: 860 }]) {
  for (const spot of [{ x: 8, y: 120, width: 200, height: 40 }, { x: screen.width - 60, y: screen.height - 50, width: 52, height: 44 }, { x: screen.width / 2, y: screen.height / 3, width: 40, height: 20 }]) {
    const bubble = { width: 380, height: 210 };
    const at = placeBubble({ spot, bubble, screen });
    assert.notEqual(at.side, "none");
    assert.ok(at.left >= 12 && at.left + at.width <= screen.width - 12 && at.top >= 12 && at.top + bubble.height <= screen.height - 12);
    assert.ok(at.side === "below" ? at.top >= spot.y + spot.height + 45 : at.top + bubble.height <= spot.y - 45);
    assert.ok(at.arrow >= at.left + 30 && at.arrow <= at.left + at.width - 30);
  }
}
assert.equal(placeBubble({ spot: { x: 0, y: 100, width: 300, height: 300 }, bubble: { width: 380, height: 300 }, screen: { width: 360, height: 500 } }).side, "none");

// A phone held sideways: the words go beside the place, on either side.
for (const x of [60, 480]) {
  const spot = { x, y: 90, width: 250, height: 140 };
  const at = placeBubble({ spot, bubble: { width: 380, height: 230 }, screen: { width: 780, height: 390 } });
  assert.equal(at.side, x === 60 ? "right" : "left");
  assert.ok(at.side === "right" ? at.left >= spot.x + spot.width + 45 : at.left + at.width <= spot.x - 45);
  assert.ok(at.left >= 12 && at.left + at.width <= 768 && at.top >= 12 && at.top + 230 <= 378);
}

// The guide starts after the pass key card, and a visit that arrives already
// open (a free coffee from a link) is not something the reader did.
const paywall = await readFile(new URL("../components/CoffeePaywall.jsx", import.meta.url), "utf8");
assert.match(paywall, /guide && !showKey/);
assert.equal((paywall.match(/guideIsDue\(\)/g) || []).length, 4, "paid, unlocked from elsewhere, pass key, Mike");
assert.match(paywall, /if \(justPaid\) guideIsDue\(\)/);
// Off for readers for now: only the owner's preview starts it.
assert.deepEqual(paywall.match(/setGuide\([^)]*\)/g), ['setGuide("preview")', "setGuide(false)"]);
console.log("PASS: the guide shows once, after opening the café, and its words stay on screen.");
