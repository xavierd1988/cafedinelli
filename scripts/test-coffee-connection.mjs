import assert from "node:assert/strict";
import { connectionOf, freeLookStartHere, paidConnectionEndsAt, rememberPaidConnection } from "../lib/coffeeConnection.js";

// A store with the café storage's get / set (ex, nx) / del behaviour.
function fakeStore() {
  const data = new Map();
  let clock = 0;
  return {
    tick(ms) { clock += ms; },
    keys: () => [...data.keys()],
    async get(key) { const e = data.get(key); if (!e || e.until <= clock) return null; return JSON.parse(e.value); },
    async set(key, value, { ex, nx } = {}) {
      assert.ok(key.startsWith("cafe:"));
      const e = data.get(key);
      if (nx && e && e.until > clock) return null;
      data.set(key, { value: JSON.stringify(value), until: ex ? clock + ex * 1000 : Infinity });
      return "OK";
    },
    async del(...keys) { keys.forEach((k) => data.delete(k)); return keys.length; }
  };
}

const secret = "sk_test_" + "x".repeat(40);
const now = Date.parse("2026-12-22T17:00:00Z");
const endsAt = now + 12 * 3600_000;
// One home = one IPv4 address, or one IPv6 /64 network.
assert.equal(connectionOf("203.0.113.7"), "203.0.113.7");
assert.equal(connectionOf("::ffff:203.0.113.7"), "203.0.113.7");
assert.equal(connectionOf("2a01:e0a:1f:2c40:a1b2:c3d4:e5f6:1"), "2a01:e0a:1f:2c40::/64");
assert.equal(connectionOf("2a01:e0a:1f:2c40::9"), "2a01:e0a:1f:2c40::/64");
assert.equal(connectionOf("2a01:0e0a:001f:2c40:0:0:0:9"), "2a01:e0a:1f:2c40::/64");
for (const bad of ["127.0.0.1", "::1", "unknown", "", null, "not an ip", "1.2.3"]) assert.equal(connectionOf(bad), null);

// Same connection: paid once, opens in another browser for the rest of the 12 h.
{
  const store = fakeStore();
  assert.ok(await rememberPaidConnection(store, "203.0.113.7", secret, endsAt, now));
  assert.equal(await paidConnectionEndsAt(store, "203.0.113.7", secret, now + 3600_000), endsAt);
  assert.equal(await paidConnectionEndsAt(store, "203.0.113.8", secret, now), 0, "another connection gets nothing");
  assert.equal(await paidConnectionEndsAt(store, "203.0.113.7", secret, endsAt), 0, "over after 12 h");
  assert.ok(store.keys().every((key) => !key.includes("203.0.113.7")), "the address itself is never stored");
  assert.equal(await rememberPaidConnection(store, "127.0.0.1", secret, endsAt, now), false);
  // A month is shared 12 hours at a time, not whole.
  assert.ok(await rememberPaidConnection(store, "203.0.113.9", secret, now + 31 * 24 * 3600_000, now));
  assert.equal(await paidConnectionEndsAt(store, "203.0.113.9", secret, now), now + 12 * 3600_000);
}

// The free look starts once a day per connection, whatever the browser.
{
  const store = fakeStore();
  assert.equal(await freeLookStartHere(store, "203.0.113.7", secret, now), now);
  store.tick(90_000);
  assert.equal(await freeLookStartHere(store, "203.0.113.7", secret, now + 90_000), now, "a second visit does not restart it");
  assert.equal(await freeLookStartHere(store, "203.0.113.8", secret, now + 90_000), now + 90_000, "another connection has its own");
  assert.equal(await freeLookStartHere(store, "127.0.0.1", secret, now), null);
  assert.ok(store.keys().every((key) => !key.includes("203.0.113")), "the address itself is never stored");
  const tomorrow = now + 24 * 3600_000;
  store.tick(24 * 3600_000);
  assert.equal(await freeLookStartHere(store, "203.0.113.7", secret, tomorrow), tomorrow, "a new day gives a new free look");
}
// A visitor cannot pick an address with a header of their own.
const { extractIp } = await import("../lib/presenceStore.js");
assert.equal(extractIp(new Request("https://cafe.test", { headers: { "cf-connecting-ip": "198.51.100.1", "true-client-ip": "198.51.100.2", "x-real-ip": "203.0.113.7" } })), "203.0.113.7");

console.log("coffee connection tests ok");
