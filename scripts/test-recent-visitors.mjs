import assert from "node:assert/strict";
import test from "node:test";
import { countRecentVisitors, recordRecentVisitor, MEASURED_BEFORE, RECENT_DAYS } from "../lib/recentVisitors.js";

// The café storage's sorted-set behaviour, in memory.
function fakeStore() {
  const sets = new Map();
  const of = (key) => { assert.ok(key.startsWith("cafe:")); if (!sets.has(key)) sets.set(key, new Map()); return sets.get(key); };
  return {
    members: () => [...sets.values()].flatMap((set) => [...set.keys()]),
    async zadd(key, { score, member }) { const set = of(key), added = set.has(member) ? 0 : 1; set.set(member, score); return added; },
    async zremrangebyscore(key, low, high) { for (const [m, s] of of(key)) if (s >= low && s <= high) of(key).delete(m); },
    async zrange(key) { return [...of(key)].sort((a, b) => a[1] - b[1]).map(([m]) => m); }
  };
}
const secret = "sk_test_" + "x".repeat(40);
const at = (value) => Date.parse(value);
const none = {};

test("a visitor counts once a day, whatever the number of visits or tabs", async () => {
  const store = fakeStore();
  for (const time of ["2027-01-05T09:00:00Z", "2027-01-05T09:01:00Z", "2027-01-05T22:00:00Z"]) await recordRecentVisitor("203.0.113.7", { store, secret, now: at(time) });
  await recordRecentVisitor("203.0.113.8", { store, secret, now: at("2027-01-05T10:00:00Z") });
  assert.equal(await countRecentVisitors({ store, now: at("2027-01-05T23:00:00Z"), measured: none }), 2);
  await recordRecentVisitor("203.0.113.7", { store, secret, now: at("2027-01-06T09:00:00Z") });
  assert.equal(await countRecentVisitors({ store, now: at("2027-01-06T10:00:00Z"), measured: none }), 3);
});

test("a day leaves the count, and the storage, after 7 days", async () => {
  const store = fakeStore();
  await recordRecentVisitor("203.0.113.7", { store, secret, now: at("2027-01-05T00:00:00Z") });
  assert.equal(await countRecentVisitors({ store, now: at("2027-01-11T23:59:59Z"), measured: none }), 1);
  assert.equal(await countRecentVisitors({ store, now: at("2027-01-12T00:00:00Z"), measured: none }), 0);
  assert.deepEqual(store.members(), []);
});

test("nothing is invented: no visitor means 0, and local or unknown addresses do not count", async () => {
  const store = fakeStore();
  for (const ip of ["127.0.0.1", "::1", "unknown", "", null]) assert.equal(await recordRecentVisitor(ip, { store, secret, now: at("2027-01-05T09:00:00Z") }), false);
  assert.equal(await countRecentVisitors({ store, now: at("2027-01-05T10:00:00Z") }), 0);
});

test("the address is never stored, and its fingerprint changes every day", async () => {
  const store = fakeStore();
  await recordRecentVisitor("203.0.113.7", { store, secret, now: at("2027-01-05T09:00:00Z") });
  await recordRecentVisitor("203.0.113.7", { store, secret, now: at("2027-01-06T09:00:00Z") });
  const members = store.members();
  assert.ok(members.every((member) => !member.includes("203.0.113.7")));
  assert.notEqual(members[0].slice(11), members[1].slice(11));
});

test("the days measured by Vercel start the count, each new visitor adds one, and they are gone in a week", async () => {
  const store = fakeStore();
  const noon = at("2026-12-24T12:00:00Z");
  assert.equal(Object.keys(MEASURED_BEFORE).length, RECENT_DAYS);
  const before = await countRecentVisitors({ store, now: noon });
  assert.equal(before, 72);
  for (const [i, ip] of ["203.0.113.7", "203.0.113.8", "203.0.113.9"].entries()) {
    await recordRecentVisitor(ip, { store, secret, now: noon });
    assert.equal(await countRecentVisitors({ store, now: noon }), before + i + 1, "a new visitor shows at once");
  }
  await recordRecentVisitor("203.0.113.7", { store, secret, now: noon + 60_000 });
  assert.equal(await countRecentVisitors({ store, now: noon + 60_000 }), 75, "the same visitor counts once a day");
  assert.equal(await countRecentVisitors({ store, now: at("2026-12-25T12:00:00Z") }), 73);
  assert.equal(await countRecentVisitors({ store, now: at("2026-12-31T00:00:00Z") }), 0);
});
