import assert from "node:assert/strict";
import { coffeePassEndingAt, coffeePassEndsAt, createCoffeePass } from "../lib/coffeePass.js";
import { DEVICE_LIMIT, TRY_LIMIT, normalizePassKey, passKeyFor, redeemPassKey, showPassKey } from "../lib/coffeeKey.js";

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
const pass = createCoffeePass(secret, new Date(now));
const endsAt = coffeePassEndsAt(pass, secret, new Date(now));
assert.equal(endsAt, now + 12 * 3600_000);

// Typed by hand: case, spaces, dash and the CAFE prefix do not matter.
assert.equal(normalizePassKey("CAFE-7K4M"), "7K4M");
assert.equal(normalizePassKey(" cafe 7k4m "), "7K4M");
assert.equal(normalizePassKey("7K4M"), "7K4M");
assert.equal(showPassKey("7K4M"), "CAFE-7K4M");
for (const bad of ["", null, "CAFE-7K4", "CAFE-7K4MM", "CAFE-0K4M", "CAFE-IK4M", "../x"]) assert.equal(normalizePassKey(bad), null);

{
  const store = fakeStore();
  const key = await passKeyFor(store, pass, endsAt, secret, now);
  assert.match(showPassKey(key), /^CAFE-[2-9A-HJKMNP-Z]{4}$/);
  assert.equal(await passKeyFor(store, pass, endsAt, secret, now), key, "one coffee, one key, on every device");
  assert.ok(store.keys().every((k) => !k.includes(key)), "the key itself is not a storage key");

  // Another device types it: the same coffee, ending at the same time.
  assert.deepEqual(await redeemPassKey(store, ` cafe-${key.toLowerCase()} `, "198.51.100.4", secret, now + 3600_000), { endsAt });
  assert.equal(coffeePassEndingAt(secret, endsAt), pass, "the other device gets the very same pass");
  assert.deepEqual(await redeemPassKey(store, "CAFE-2222", "198.51.100.5", secret, now), { error: "wrong" });
  assert.deepEqual(await redeemPassKey(store, key, "198.51.100.6", secret, endsAt), { error: "wrong" }, "over with the coffee");

  // At most DEVICE_LIMIT other devices.
  for (let i = 1; i < DEVICE_LIMIT; i++) assert.deepEqual(await redeemPassKey(store, key, `203.0.113.${i}`, secret, now), { endsAt });
  assert.deepEqual(await redeemPassKey(store, key, "203.0.113.99", secret, now), { error: "full" });

  // Guessing: TRY_LIMIT tries per connection, then ten minutes' wait.
  for (let i = 0; i < TRY_LIMIT; i++) assert.equal((await redeemPassKey(store, "CAFE-3333", "192.0.2.1", secret, now)).error, "wrong");
  assert.deepEqual(await redeemPassKey(store, key, "192.0.2.1", secret, now), { error: "tries" });
  store.tick(11 * 60_000);
  assert.equal((await redeemPassKey(store, "CAFE-3333", "192.0.2.1", secret, now)).error, "wrong");
}

// A month has a longer key, still easy to copy.
{
  const store = fakeStore();
  const month = now + 31 * 24 * 3600_000;
  const key = await passKeyFor(store, coffeePassEndingAt(secret, month), month, secret, now);
  assert.match(showPassKey(key), /^CAFE-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
  assert.deepEqual(await redeemPassKey(store, showPassKey(key).toLowerCase(), "198.51.100.4", secret, now), { endsAt: month });
  assert.deepEqual(await redeemPassKey(store, key.slice(0, 4), "198.51.100.4", secret, now), { error: "wrong" });
}

// Two coffees never share a key.
{
  const store = fakeStore();
  const keys = new Set();
  for (let i = 0; i < 200; i++) {
    const p = createCoffeePass(secret, new Date(now - i * 1000));
    keys.add(await passKeyFor(store, p, coffeePassEndsAt(p, secret, new Date(now)), secret, now));
  }
  assert.equal(keys.size, 200);
}

console.log("coffee pass key tests ok");
