import assert from "node:assert/strict";
import { CODES_PER_DAY, CODE_TRIES, OWNER_COOKIE, OWNER_SECONDS, cronRejection, isOwner, ownerCookieValue, redeemOwnerCode, sendOwnerCode } from "../lib/ownerAccess.js";

function fakeStore() {
  const data = new Map();
  let clock = 0;
  const live = (key) => { const e = data.get(key); return e && e.until > clock ? e : null; };
  return {
    tick(ms) { clock += ms; },
    async get(key) { return live(key) ? JSON.parse(live(key).value) : null; },
    async set(key, value, { ex, nx } = {}) {
      if (nx && live(key)) return null;
      data.set(key, { value: JSON.stringify(value), until: ex ? clock + ex * 1000 : Infinity });
      return "OK";
    },
    async del(...keys) { keys.forEach((k) => data.delete(k)); return keys.length; }
  };
}
const secret = "test-secret-for-owner-access";
const env = { CRON_SECRET: secret };
const now = Date.parse("2026-12-24T12:00:00Z");
const withCookie = (value) => new Request("http://localhost/api/ntfy", { headers: value ? { cookie: `${OWNER_COOKIE}=${value}` } : {} });

// Cookie: only a signed one, not over, and never without a secret.
const cookie = ownerCookieValue(secret, now);
assert.equal(isOwner(withCookie(cookie), env, now), true);
assert.equal(isOwner(withCookie(null), env, now), false);
assert.equal(isOwner(withCookie(cookie), env, now + OWNER_SECONDS * 1000 + 1), false);
assert.equal(isOwner(withCookie(cookie), {}, now), false);
assert.equal(isOwner(withCookie(ownerCookieValue("other", now)), env, now), false);
assert.equal(isOwner(withCookie(`${now * 2}.${cookie.split(".")[1]}`), env, now), false);

// Program routes: the key and nothing else.
const bearer = (value) => new Request("http://localhost/", { headers: value ? { authorization: value } : {} });
assert.equal(cronRejection(bearer(`Bearer ${secret}`), env), null);
for (const bad of [null, "Bearer", "Bearer wrong", secret]) assert.equal(cronRejection(bearer(bad), env).status, 401);
assert.equal(cronRejection(bearer("Bearer "), {}).status, 401);

// Code: sent once, works once.
{
  const store = fakeStore(), sent = [];
  const send = async (code) => { sent.push(code); return true; };
  assert.deepEqual(await sendOwnerCode(store, send, secret, now), { sent: true });
  assert.deepEqual(await sendOwnerCode(store, send, secret, now), { sent: true });
  assert.equal(sent.length, 1);
  assert.match(sent[0], /^\d{6}$/);
  assert.equal(await redeemOwnerCode(store, sent[0], secret), true);
  assert.equal(await redeemOwnerCode(store, sent[0], secret), false);
}
// Wrong tries use the code up; it also ends after ten minutes.
{
  const store = fakeStore(), sent = [];
  const send = async (code) => { sent.push(code); return true; };
  await sendOwnerCode(store, send, secret, now);
  const wrong = sent[0] === "000000" ? "000001" : "000000";
  for (let i = 0; i < CODE_TRIES; i++) assert.equal(await redeemOwnerCode(store, wrong, secret), false);
  assert.equal(await redeemOwnerCode(store, sent[0], secret), false);
  for (let i = 1; i < CODES_PER_DAY; i++) {
    store.tick(11 * 60_000);
    assert.equal(await redeemOwnerCode(store, sent.at(-1), secret), false);
    assert.deepEqual(await sendOwnerCode(store, send, secret, now), { sent: true });
  }
  store.tick(11 * 60_000);
  assert.deepEqual(await sendOwnerCode(store, send, secret, now), { error: "tries" });
  assert.equal(sent.length, CODES_PER_DAY);
}
// Telegram down: the code is not kept waiting.
{
  const store = fakeStore();
  assert.deepEqual(await sendOwnerCode(store, async () => false, secret, now), { error: "unavailable" });
  assert.equal(await store.get("cafe:owner:v1:code"), null);
}
console.log("owner access: ok");
