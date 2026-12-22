import assert from "node:assert/strict";
import { coffeePassEndingAt, coffeePassEndsAt, createCoffeePass } from "../lib/coffeePass.js";
import {
  SHARE_LIMIT, approveClaim, connectionOf, createClaim, isClaimCode, paidConnectionEndsAt,
  rememberPaidConnection, takeApprovedClaim
} from "../lib/coffeeShare.js";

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
  assert.equal(await rememberPaidConnection(store, "203.0.113.9", secret, now + 48 * 3600_000, now), false, "no pass longer than 12 h");
}

// QR code: the blocked browser makes a code, the paying device approves it.
{
  const store = fakeStore();
  const pass = createCoffeePass(secret, new Date(now));
  assert.equal(coffeePassEndsAt(pass, secret, new Date(now)), endsAt);
  const code = await createClaim(store);
  assert.ok(isClaimCode(code));
  assert.equal(await takeApprovedClaim(store, code, now), 0, "nothing before the scan");
  assert.equal(await approveClaim(store, code, pass, endsAt, secret, now), "ok");
  assert.equal(await takeApprovedClaim(store, code, now), endsAt);
  assert.equal(await takeApprovedClaim(store, code, now), 0, "a code works once");
  assert.equal(await approveClaim(store, "x".repeat(32), pass, endsAt, secret, now), "expired");
  assert.equal(await approveClaim(store, "../../etc", pass, endsAt, secret, now), "expired");

  // At most SHARE_LIMIT other devices per coffee.
  for (let i = 1; i < SHARE_LIMIT; i++) assert.equal(await approveClaim(store, await createClaim(store), pass, endsAt, secret, now), "ok");
  assert.equal(await approveClaim(store, await createClaim(store), pass, endsAt, secret, now), "full");
  // Another coffee has its own devices.
  const other = createCoffeePass(secret, new Date(now + 1000));
  assert.equal(await approveClaim(store, await createClaim(store), other, endsAt + 1000, secret, now), "ok");

  // A code is good for ten minutes.
  const late = await createClaim(store);
  store.tick(11 * 60_000);
  assert.equal(await approveClaim(store, late, other, endsAt + 1000, secret, now), "expired");
}

// The handed-over pass ends when the first one does.
assert.equal(coffeePassEndsAt(coffeePassEndingAt(secret, endsAt), secret, new Date(now)), endsAt);
assert.equal(coffeePassEndsAt(coffeePassEndingAt(secret, endsAt), secret, new Date(endsAt)), 0);

console.log("coffee share tests ok");
