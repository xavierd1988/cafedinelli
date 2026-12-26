import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const originals = Object.fromEntries(["fetch", "window", "document", "setTimeout", "clearTimeout", "setInterval", "clearInterval"].map((name) => [name, globalThis[name]]));
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const event = { preventDefault() {}, stopPropagation() {}, key: "Enter" };
function nodes(value) {
  if (Array.isArray(value)) return value.flatMap(nodes);
  return value?.props ? [value, ...nodes(value.props.children)] : [];
}
const find = (tree, predicate) => nodes(tree).find(predicate);
const byClass = (name) => ({ props }) => props.className?.split(" ").includes(name);
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

// Execute real component handlers with the same deterministic hook approach as
// test-mobile-cafe.mjs. All browser I/O and timers stay inside this fixture.
async function ui(file) {
  const slots = []; let cursor = 0, effects = [], mySeat = null;
  const calls = [], spoke = [];
  const target = new EventTarget();
  target.sessionStorage = { getItem: () => "local-session" };
  target.addEventListener("seat-spoke", (e) => spoke.push(e.detail));
  Object.assign(globalThis, { window: target, document: { getElementById: () => ({}) },
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {} });
  const react = {
    useState(initial) {
      const index = cursor++;
      slots[index] ??= { value: typeof initial === "function" ? initial() : initial };
      return [slots[index].value, (value) => { slots[index].value = typeof value === "function" ? value(slots[index].value) : value; }];
    },
    useRef(initial) { const index = cursor++; return slots[index] ??= { current: initial }; },
    useMemo: (make) => make(),
    useSyncExternalStore: (subscribe, read) => read(),
    useEffect(run, deps) {
      const index = cursor++, previous = slots[index];
      if (!previous || deps.some((value, i) => !Object.is(value, previous.deps[i]))) {
        effects.push(() => { previous?.cleanup?.(); slots[index] = { deps, cleanup: run() }; });
      }
    }
  };
  const modules = {
    react, "react-dom": { createPortal: (node) => node },
    "./bubbleManager.js": { registerBubble() {}, unregisterBubble() {} },
    "./HouseGuest.jsx": { default() { return null; }, useHouseScene: () => [] },
    "./CommunitySafety.jsx": { useCommunitySafety: () => ({ requestMikeConsent: async () => true }) },
    "../lib/communityClient.js": { filterCommunityPayload: (payload) => payload, readBlockedAuthors: () => [], MIKE_CONSENT_VERSION: "groq-v1" },
    "./NicknameContext.jsx": { useNickname: () => ({ nickname: "local", setNickname() {} }) },
    "../lib/personaStore.js": { getPersona: () => ({ gender: "f" }), subscribePersona: () => () => {} },
    "../lib/mySeat.js": { getMySeat: () => mySeat, setMySeat: (id) => { mySeat = id; } },
    "../lib/analytics.js": { trackEvent() {}, trackSeatTaken() {} },
    "../lib/mikeWelcome.js": { MIKE_MENTION: /mike/i, hideWelcome() {}, readWelcome: () => "", subscribeWelcome: () => () => {}, wentOn() {}, wroteAtBar() {} },
    "../lib/sounds.js": { isMuted: () => false, setMuted() {}, subscribeMuted: () => () => {} },
    "../lib/newsletterEdition.js": { getNewsletterEdition: () => ({ statusLabel: "Ready" }) },
    "../lib/visibleRefresh.js": { startVisibleRefresh: () => () => {}, fetchFreshJson() {} },
    "./MobileNewsletter.jsx": { default: () => null },
    "./FullscreenPanel.jsx": { default: () => null, FullscreenButton: () => null }
  };
  const source = await readFile(new URL(`../components/${file}`, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { fileName: file, reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } });
  assert.equal(compiled.diagnostics.length, 0);
  const module = { exports: {} };
  new Function("require", "module", "exports", compiled.outputText)((name) => modules[name] || require(name), module, module.exports);
  let pending = deferred();
  globalThis.fetch = (url, options = {}) => {
    if (url !== "/api/seats") return Promise.resolve(Response.json({}));
    calls.push({ url, options });
    return options.method === "DELETE" ? Promise.resolve(Response.json({ ok: true })) : pending.promise;
  };
  const props = { seat: { id: 1, x: 100, seatY: 100, footY: 150 } };
  function render() {
    cursor = 0; effects = [];
    const tree = module.exports.default(props);
    effects.forEach((run) => run());
    return tree;
  }
  render();
  return { render, calls, spoke, pending, mySeat: () => mySeat,
    retry() { pending = deferred(); return pending; },
    remote(detail) { target.dispatchEvent(new CustomEvent("seats-remote-update", { detail })); },
    unmount() { slots.forEach((slot) => slot?.cleanup?.()); } };
}
function desktopDraft(client, value) {
  find(client.render(), byClass("seat")).props.onClick(event); // one click sits down and opens the box
  find(client.render(), byClass("bubble-input")).props.onChange({ target: { value } });
  return find(client.render(), byClass("bubble-input"));
}
function mobileDraft(client, value) {
  find(client.render(), ({ props }) => props.placeholder === "Say something at the bar…").props.onChange({ target: { value } });
  find(client.render(), byClass("m-chat-bar")).props.onSubmit(event);
}

try {
  for (const failure of [503, 409, "network"]) {
    const client = await ui("Seat.jsx");
    const input = desktopDraft(client, "Draft to retry");
    input.props.onKeyDown(event); input.props.onBlur();
    assert.equal(client.calls.length, 1, "Enter + blur sends once");
    assert.ok(find(client.render(), ({ props }) => props.children === "Draft to retry"));
    assert.equal(client.spoke.length, 0, "pending messages do not trigger Mike or counters");
    if (failure === "network") client.pending.reject(new Error("offline"));
    else client.pending.resolve(Response.json({}, { status: failure }));
    await flush();
    let tree = client.render();
    assert.equal(find(tree, byClass("bubble-input")).props.value, "Draft to retry");
    assert.ok(find(tree, ({ props }) => props.role === "alert"));
    assert.equal(find(tree, ({ props }) => props.children === "Draft to retry"), undefined);
    assert.equal(client.mySeat(), null);
    const retry = client.retry();
    find(tree, byClass("bubble-input")).props.onKeyDown(event);
    retry.resolve(Response.json({ entry: { id: 1, timestamp: Date.now() + 1 } }));
    await flush(); tree = client.render();
    assert.equal(find(tree, ({ props }) => props.role === "alert"), undefined);
    assert.equal(client.spoke.length, 1);
    client.unmount();
  }
  {
    const client = await ui("Seat.jsx");
    desktopDraft(client, "Rejected local").props.onKeyDown(event); client.render();
    client.remote({ seats: [{ id: 1, nickname: "visitor", message: "Keep this visitor", timestamp: Date.now() + 1000, sessionId: "other" }] });
    client.pending.resolve(Response.json({}, { status: 503 })); await flush();
    assert.ok(find(client.render(), ({ props }) => props.children === "Keep this visitor"), "late failure preserves a newer remote message");
    client.unmount();
  }
  {
    // Another stool: free to move before speaking; afterwards the box opens here.
    const client = await ui("Seat.jsx");
    const input = desktopDraft(client, "");
    input.props.onBlur();
    const ask = () => { const move = new CustomEvent("seat-move", { detail: { from: 1 }, cancelable: true }); globalThis.window.dispatchEvent(move); return !move.defaultPrevented; };
    client.render();
    assert.equal(ask(), true);
    assert.equal(find(client.render(), byClass("speech-bubble")), undefined, "the stool left behind is free again");
    find(client.render(), byClass("seat")).props.onClick(event);
    find(client.render(), byClass("bubble-input")).props.onChange({ target: { value: "I speak" } });
    find(client.render(), byClass("bubble-input")).props.onKeyDown(event);
    client.pending.resolve(Response.json({ entry: { id: 1, timestamp: Date.now() + 1 } })); await flush(); client.render();
    assert.equal(ask(), false);
    assert.ok(find(client.render(), byClass("bubble-input")), "one more click means one more message");
    client.unmount();
  }
  for (const failure of [503, 409, "network"]) {
    const client = await ui("MobileShell.jsx");
    client.remote({ regulars: { recent: [] } });
    mobileDraft(client, "@mike draft to retry");
    assert.equal(nodes(client.render()).filter(byClass("m-balloon")).length, 1);
    client.remote({ regulars: { recent: [{ nickname: "visitor", message: "Keep remote balloon", timestamp: Date.now() + 1000 }] } });
    if (failure === "network") client.pending.reject(new Error("offline"));
    else client.pending.resolve(Response.json({}, { status: failure }));
    await flush(); const tree = client.render();
    const input = find(tree, ({ props }) => props.placeholder === "Say something at the bar…");
    assert.equal(input.props.value, "@mike draft to retry"); assert.equal(input.props.disabled, false);
    assert.ok(find(tree, ({ props }) => props.role === "alert"));
    assert.deepEqual(nodes(tree).filter(byClass("m-balloon-text")).map(({ props }) => props.children), ["Keep remote balloon"]);
    assert.equal(client.calls.length, 1);
    assert.equal(find(tree, ({ props }) => props["aria-label"] === "Mike the bartender"), undefined);
    const retry = client.retry();
    find(tree, byClass("m-chat-bar")).props.onSubmit(event);
    retry.resolve(Response.json({ entry: { id: 1, timestamp: Date.now() + 1 } })); await flush();
    assert.equal(find(client.render(), ({ props }) => props.placeholder === "Say something at the bar…").props.value, "");
    client.unmount();
  }
  console.log("PASS chat UI: desktop/mobile HTTP + network rollback, draft retry, duplicate submit and remote-message preservation");
} finally {
  Object.assign(globalThis, originals);
}
