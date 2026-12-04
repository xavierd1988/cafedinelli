import test from "node:test";
import assert from "node:assert/strict";
import { getAuthorId, publicCommunityEntry, isAbusiveContent, mikeConsentRejection } from "../lib/communitySafety.js";
import { createCommunityReportHandlers, REPORTS_KEY } from "../lib/communityReports.js";
import { POST as postSeat } from "../app/api/seats/route.js";
import { POST as postSecretSeat } from "../app/api/secret-room/route.js";
import { POST as postNickname } from "../app/api/nickname/route.js";
import { POST as postMike } from "../app/api/mike-thread/route.js";
import { POST as postLegacyMike } from "../app/api/mike/route.js";
import { POST as postEye } from "../app/api/eye-thread/route.js";

const env = { NODE_ENV: "test", CAFE_MODERATION_SECRET: "test-only-author-key", NEWSLETTER_SECRET: "test-only-review-key" };
const authorId = getAuthorId("192.0.2.8", env);
let serial = 0;
function request(body, headers = {}) {
  return new Request("https://www.dinelliscafe.com/api/community-report", {
    method: "POST", headers: { "Content-Type": "application/json", "x-forwarded-for": `192.0.2.${++serial}`, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
const sample = { source: "seat", authorId, nickname: "Visitor", message: "A message to review", timestamp: 1000 };

test("public identity stays stable across nickname changes without exposing the IP", () => {
  const ip = "192.0.2.8";
  assert.equal(getAuthorId(ip, env), authorId);
  assert.notEqual(getAuthorId("192.0.2.9", env), authorId);
  assert.notEqual(getAuthorId(ip, { ...env, CAFE_MODERATION_SECRET: "other-secret" }), authorId);
  const publicEntry = publicCommunityEntry({ ip, nickname: "Changed name", message: "Hello", timestamp: 1000 });
  assert.equal(Object.hasOwn(publicEntry, "ip"), false);
  assert.match(publicEntry.authorId, /^cafe_[a-f0-9]{32}$/);
  assert.equal(JSON.stringify(publicEntry).includes(ip), false);
  assert.throws(() => getAuthorId(ip, { NODE_ENV: "production" }), /unavailable/i);
});

test("filter rejects explicit abuse and basic obfuscation while allowing normal news discussion", () => {
  assert.equal(isAbusiveContent("I will kill you"), true);
  assert.equal(isAbusiveContent("Go k1ll yoursel\u200bf"), true);
  assert.equal(isAbusiveContent("Je vais te tuer"), true);
  assert.equal(isAbusiveContent("What is happening in the news today?"), false);
  assert.equal(isAbusiveContent("I disagree with that politician."), false);
});

test("every public posting route rejects abuse before any storage or AI side effect", async () => {
  const previousFetch = globalThis.fetch;
  let fetches = 0;
  globalThis.fetch = async () => { fetches++; throw new Error("Network must not run"); };
  try {
    const attempts = [
      [postSeat, { id: 1, nickname: "Visitor", message: "I will kill you" }],
      [postSecretSeat, { seatId: "7", nickname: "Visitor", message: "I will kill you" }],
      [postNickname, { nickname: "kill yourself" }],
      [postMike, { asker: "Visitor", question: "I will kill you", aiConsent: "groq-v1" }],
      [postLegacyMike, { speaker: "Visitor", question: "I will kill you", aiConsent: "groq-v1" }],
      [postEye, { asker: "Visitor", question: "I will kill you" }],
    ];
    for (const [handler, body] of attempts) {
      const response = await handler(request(body));
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error, "content_not_allowed");
    }
    assert.equal(fetches, 0);
  } finally { globalThis.fetch = previousFetch; }
});

test("both Mike endpoints reject missing or outdated consent before storage or AI", async () => {
  assert.equal(mikeConsentRejection({ aiConsent: true })?.status, 403);
  assert.equal(mikeConsentRejection({ aiConsent: "groq-v1" }), null);
  for (const handler of [postMike, postLegacyMike]) {
    for (const aiConsent of [undefined, "groq-v0", true]) {
      const response = await handler(request({ question: "Hello", aiConsent }));
      assert.equal(response.status, 403);
      assert.equal((await response.json()).error, "ai_consent_required");
    }
  }
});

function harness({ notify = async () => {} } = {}) {
  const calls = [];
  const queue = [];
  const db = {
    async set(...args) { calls.push(["set", ...args]); return "OK"; },
    async lpush(key, entry) { calls.push(["lpush", key]); queue.unshift(entry); },
    async ltrim(...args) { calls.push(["ltrim", ...args]); },
    async lrange(...args) { calls.push(["lrange", ...args]); return queue; },
  };
  const handlers = createCommunityReportHandlers({ store: () => db, notify, env, now: () => 2000, id: () => "report-test" });
  return { ...handlers, calls, queue, db };
}

test("invalid, forged and oversized reports never enter the moderation queue", async () => {
  const h = harness();
  for (const body of [
    { ...sample, authorId: "192.0.2.8" },
    { ...sample, source: "admin" },
    { ...sample, timestamp: 9999999999 },
    { ...sample, message: "x".repeat(501) },
    { ...sample, nickname: "x".repeat(41) },
    { ...sample, message: "" },
    "invalid-json",
  ]) assert.equal((await h.POST(request(body))).status, 400);
  assert.equal((await h.POST(request("x".repeat(5000)))).status, 413);
  assert.equal((await h.POST(request(sample, { origin: "https://unrelated.example" }))).status, 403);
  assert.equal(h.calls.length, 0);
});

test("report remains persisted if notification fails, and moderation queue is private", async () => {
  const h = harness({ notify: async () => { throw new Error("Notification offline"); } });
  const response = await h.POST(request({ ...sample, ip: "injected-ip", status: "approved" }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).reportId, "report-test");
  assert.equal(h.queue[0].status, "new");
  assert.equal(Object.hasOwn(h.queue[0], "ip"), false);
  assert.match(h.queue[0].reporterId, /^cafe_[a-f0-9]{32}$/);
  assert.ok(h.calls.some(([operation, key]) => operation === "lpush" && key === REPORTS_KEY));
  assert.equal((await h.GET(new Request("https://www.dinelliscafe.com/api/community-report"))).status, 401);
  const authorized = await h.GET(new Request("https://www.dinelliscafe.com/api/community-report", { headers: { "x-newsletter-secret": env.NEWSLETTER_SECRET } }));
  assert.equal(authorized.status, 200);
  assert.equal(authorized.headers.get("cache-control"), "no-store");
  assert.equal((await authorized.json()).reports.length, 1);
});

test("shared storage rate limit prevents report floods without extra queue writes", async () => {
  const h = harness();
  h.db.set = async () => null;
  assert.equal((await h.POST(request(sample))).status, 429);
  assert.equal(h.queue.length, 0);
});
