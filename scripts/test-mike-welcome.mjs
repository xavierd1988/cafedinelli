import assert from "node:assert/strict";
import { mock } from "node:test";

const target = () => new EventTarget();
const store = new Map();
globalThis.window = Object.assign(target(), {
  location: { href: "https://cafe.test/", search: "", pathname: "/" },
  sessionStorage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)), removeItem: (key) => store.delete(key) }
});
window.localStorage = window.sessionStorage;
globalThis.document = Object.assign(target(), { hidden: false, referrer: "", cookie: "" });
globalThis.fetch = () => { throw new Error("Mike's welcome never uses the network"); };
mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-12-26T02:00:00Z") });

let copy = 0;
async function visit() {
  store.clear();
  globalThis.window.dataLayer = [];
  document.hidden = false;
  const welcome = await import(`../lib/mikeWelcome.js?visit=${++copy}`);
  let seen = "";
  const stop = welcome.subscribeWelcome(() => { seen = welcome.readWelcome(); });
  const names = () => window.dataLayer.map((item) => item.event).filter((name) => name?.includes("welcome"));
  return { ...welcome, stop, names, seen: () => seen };
}
const entry = () => ({ authorId: "me", timestamp: Date.now() });
const live = (recent, mike = null) => window.dispatchEvent(new CustomEvent("seats-remote-update", { detail: { regulars: { recent }, mike } }));

{
  const v = await visit();
  const mine = entry();
  v.wroteAtBar(mine, "what is this site?");
  live([mine, { authorId: "old", timestamp: mine.timestamp - 1000 }]); // myself, or someone before me, is no answer
  mock.timers.tick(14_900);
  assert.equal(v.seen(), "", "nothing before 15 seconds");
  mock.timers.tick(200);
  assert.ok(v.seen(), "Mike speaks once nobody answered");
  assert.deepEqual(v.names(), ["mike_welcome"]);
  v.wroteAtBar(entry(), "oh hi"); v.wroteAtBar(entry(), "anyone?"); v.wentOn("mike");
  assert.deepEqual(v.names(), ["mike_welcome", "wrote_after_mike_welcome"], "told once");
  mock.timers.tick(120_000);
  assert.equal(v.seen(), "", "gone after two minutes, like any message");
  v.wroteAtBar(entry(), "still here"); mock.timers.tick(60_000);
  assert.equal(v.seen(), "", "once per visit");
  assert.ok(!JSON.stringify(window.dataLayer).includes("what is this site"), "never the message");
}
{
  const v = await visit();
  const mine = entry();
  v.wroteAtBar(mine, "hello"); mock.timers.tick(9000);
  live([{ authorId: "someone", timestamp: Date.now() }]); mock.timers.tick(60_000);
  assert.equal(v.seen(), "", "a real answer keeps Mike quiet");
  v.wroteAtBar(entry(), "still there?"); mock.timers.tick(15_000);
  assert.ok(v.seen(), "a later message left alone is welcomed");
  live([], { turns: [{ role: "user" }], expiresAt: Date.now() + 60_000 });
  assert.equal(v.seen(), "", "a real talk with Mike takes its place");
}
{
  const v = await visit();
  v.wroteAtBar(entry(), "hey mike"); mock.timers.tick(60_000);
  assert.equal(v.seen(), "", "a message to Mike already goes to him");
  v.wroteAtBar(undefined, "refused"); mock.timers.tick(60_000);
  assert.equal(v.seen(), "", "nothing for a message that was not accepted");
}
{
  const v = await visit();
  v.wroteAtBar(entry(), "hello"); document.hidden = true; mock.timers.tick(40_000);
  assert.equal(v.seen(), "", "not while the page is hidden");
  document.hidden = false; document.dispatchEvent(new Event("visibilitychange"));
  assert.ok(v.seen(), "said when the visitor comes back");
}
const { welcomeLine } = await visit();
const all = (hour) => new Set(Array.from({ length: 100 }, (_, i) => welcomeLine(hour, i / 100)));
assert.ok([...all(23)].some((line) => /night/i.test(line)));
for (const hour of [5, 11, 20]) assert.ok(![...all(hour)].some((line) => /night|morning|evening/i.test(line)));
console.log("mike welcome tests ok");
process.exit(0);
