import assert from "node:assert/strict";
import { darkColor, darkDeclarations, darkPaper } from "../lib/darkPaper.js";

const light = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };

// Every pair of the mail stays easy to read.
const grounds = ["#ffffff", "#f8faff", "#fff5f5", "#ffebee", "#fff0d9", "#dcf7e6", "#fce4ec", "#f0fff5", "#f4f6fa"];
const words = ["#333333", "#777777", "#999999", "#2980b9", "#4285f4", "#ff0000", "#c62828", "#8a5200", "#17693a", "#c2185b"];
for (const ground of grounds) for (const word of words) {
  const ratio = contrast(darkColor(ground, "ground"), darkColor(word, "text"));
  assert.ok(ratio >= 4.5, `${word} on ${ground}: ${ratio.toFixed(2)}`);
}
assert.equal(darkColor("#1a1a2e", "ground"), "#1a1a2e");
assert.equal(darkColor("#ffffff", "text"), "#ffffff");
assert.equal(darkDeclarations("border-radius:10px;padding:4px"), "border-radius:10px;padding:4px");
assert.match(darkDeclarations('background:#fff url("a.svg#fff")'), /#fff url/);
const html = darkPaper('<p title="#fff" style="background:#fff;color:#333">Storm #333 <a href="/x#fff">more</a></p>');
assert.ok(html.includes('title="#fff"') && html.includes("Storm #333") && html.includes("/x#fff"));
assert.ok(!html.includes("background:#fff;"));
assert.equal(darkDeclarations("background: rgb(240, 249, 255)"), darkDeclarations("background: #f0f9ff"));
assert.equal(darkDeclarations("background: rgba(255,255,255,0.2)"), "background: rgba(255,255,255,0.2)");
assert.equal(darkPaper(null), "");
console.log("dark paper ok");
