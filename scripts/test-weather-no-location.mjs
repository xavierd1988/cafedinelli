import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const results = [];
async function test(name, task) {
  try { await task(); results.push({ name, ok: true }); }
  catch (error) { results.push({ name, ok: false, error: error.stack }); }
}
const forecast = {
  timezone: "America/New_York",
  current_weather: { temperature: 62.2, weathercode: 3 },
  daily: { temperature_2m_max: [65.2, 64.1, 63.5, 61.3, 60.5], temperature_2m_min: [50, 49, 48, 47, 46],
    weathercode: [3, 0, 1, 2, 3], time: ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"] }
};
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

// Execute the actual weather effects from both responsive components. Other
// mobile effects (chat, Mike, radio) are intentionally not mounted or invoked.
async function weatherEffect(file) {
  const source = await readFile(new URL(`../components/${file}`, import.meta.url), "utf8");
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX);
  const effects = []; let icons = "{}";
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(parsed) === "WMO_ICONS") icons = node.initializer.getText(parsed);
    if (ts.isCallExpression(node) && node.expression.getText(parsed) === "useEffect"
      && node.arguments[0]?.getText(parsed).includes("https://api.open-meteo.com/")) effects.push(node.arguments[0].getText(parsed));
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  assert.equal(effects.length, 1, `${file} has one weather effect`);
  return (fetchImpl) => {
    const state = { weather: [], errors: [], requests: [], gpsCalls: 0, locationReads: 0, permissionCalls: 0 };
    const timers = new Map(); let timerId = 0;
    const navigator = { permissions: { query() { state.permissionCalls++; throw new Error("No permission query expected"); } } };
    Object.defineProperty(navigator, "geolocation", { get() {
      state.locationReads++;
      return { getCurrentPosition() { state.gpsCalls++; throw new Error("GPS must not be requested"); },
        watchPosition() { state.gpsCalls++; throw new Error("GPS must not be watched"); } };
    } });
    const effect = new Function("fetch", "setWeather", "setError", "setInterval", "clearInterval", "AbortController", "navigator",
      `const WMO_ICONS = ${icons}; return (${effects[0]})();`);
    const cleanup = effect(async (url, options = {}) => {
      assert.equal(options.method || "GET", "GET", "No live POST or mutation is permitted in this test");
      const request = new URL(url);
      assert.equal(request.origin, "https://api.open-meteo.com", "No geocoding or reverse geocoding service is contacted");
      assert.equal(request.pathname, "/v1/forecast");
      assert.equal(Number(request.searchParams.get("latitude")), 40.71);
      assert.equal(Number(request.searchParams.get("longitude")), -74);
      assert.equal(request.searchParams.get("timezone"), "America/New_York");
      assert.equal(request.searchParams.get("temperature_unit"), "fahrenheit");
      assert.equal(request.searchParams.get("current_weather"), "true");
      state.requests.push({ url: request, options });
      return fetchImpl ? fetchImpl(request, options) : { ok: true, json: async () => structuredClone(forecast) };
    }, (value) => state.weather.push(value), (value) => state.errors.push(value),
    (callback, delay) => { const id = ++timerId; timers.set(id, { callback, delay }); return id; },
    (id) => timers.delete(id), AbortController, navigator);
    return { state, timers, cleanup };
  };
}
const mobileEffect = await weatherEffect("MobileShell.jsx");
const desktopEffect = await weatherEffect("WeatherClock.jsx");

await test("both mounted responsive views show fixed New York weather without touching any location API", async () => {
  // CSS hides one tree; it does not prevent either component's mount effect.
  // Verify the pair for both visible viewport choices, not just the mobile one.
  for (const visibleViewport of ["mobile", "desktop"]) {
    const mobile = mobileEffect(); const desktop = desktopEffect(); await flush();
    for (const runtime of [mobile, desktop]) {
      assert.equal(runtime.state.gpsCalls, 0, visibleViewport);
      assert.equal(runtime.state.locationReads, 0, visibleViewport);
      assert.equal(runtime.state.permissionCalls, 0, visibleViewport);
      assert.equal(runtime.state.requests.length, 1);
      assert.equal(runtime.state.weather[0].city, "New York"); assert.equal(runtime.state.weather[0].temp, 62);
    }
    assert.equal(desktop.state.weather[0].timeZone, "America/New_York");
    assert.equal(desktop.state.weather[0].dates.length, 5);
    assert.deepEqual(desktop.state.weather[0].highs, [65, 64, 64, 61, 61]);
    mobile.cleanup(); desktop.cleanup();
  }
});

await test("the desktop's existing thirty-minute refresh remains fixed to New York and cleans up its timer", async () => {
  const desktop = desktopEffect(); await flush();
  assert.equal(desktop.timers.size, 1);
  const refresh = [...desktop.timers.values()][0]; assert.equal(refresh.delay, 30 * 60 * 1000);
  await refresh.callback(); await flush();
  assert.equal(desktop.state.requests.length, 2);
  assert.equal(desktop.state.requests[1].url.href, desktop.state.requests[0].url.href);
  assert.equal(desktop.state.gpsCalls, 0); assert.equal(desktop.state.locationReads, 0);
  desktop.cleanup(); assert.equal(desktop.timers.size, 0);
  assert.ok(desktop.state.requests.every(({ options }) => options.signal.aborted));
});

await test("source failures do not trigger a GPS fallback or fabricate weather", async () => {
  const mobile = mobileEffect(async () => ({ ok: false }));
  const desktop = desktopEffect(async () => ({ ok: false })); await flush();
  for (const runtime of [mobile, desktop]) {
    assert.equal(runtime.state.weather.length, 0); assert.equal(runtime.state.gpsCalls, 0); assert.equal(runtime.state.locationReads, 0);
    runtime.cleanup();
  }
  assert.deepEqual(desktop.state.errors, ["offline"]);
});

await test("unmount aborts both weather reads and ignores responses arriving afterward", async () => {
  for (const mount of [mobileEffect, desktopEffect]) {
    let resolve;
    const runtime = mount(() => new Promise((done) => { resolve = done; }));
    assert.equal(runtime.state.requests.length, 1);
    runtime.cleanup(); assert.equal(runtime.state.requests[0].options.signal.aborted, true);
    resolve({ ok: true, json: async () => structuredClone(forecast) }); await flush();
    assert.equal(runtime.state.weather.length, 0); assert.equal(runtime.state.errors.length, 0);
    assert.equal(runtime.state.gpsCalls, 0);
  }
});

await test("no rendered production source contains a browser geolocation request", async () => {
  async function check(directory) {
    for (const file of await readdir(directory, { withFileTypes: true })) {
      const url = new URL(file.name, directory);
      if (file.isDirectory()) await check(new URL(`${file.name}/`, directory));
      else if (/\.[cm]?[jt]sx?$/.test(file.name)) {
        const source = await readFile(url, "utf8");
        assert.doesNotMatch(source, /(?:\.geolocation|\bgetCurrentPosition\s*\(|\bwatchPosition\s*\()/, url.pathname);
      }
    }
  }
  for (const directory of ["components/", "app/", "lib/"]) await check(new URL(`../${directory}`, import.meta.url));
});

for (const result of results) console.log(`${result.ok ? "PASS" : "FAIL"} ${result.name}${result.error ? `\n${result.error}` : ""}`);
if (results.some(({ ok }) => !ok)) process.exitCode = 1;
else console.log(`\n${results.length} weather permission tests passed. All HTTP calls were mocked GETs.`);
