import assert from "node:assert/strict";
import { TALK_MS, answerTo, saidWhen, talkOf } from "../lib/barTalk.js";
import { filterCommunityPayload } from "../lib/communityClient.js";
import { withLocalPostgres } from "./test-cafe-postgres.mjs";

// What stays visible: 24 hours, newest first, nothing older.
const now = Date.parse("2026-12-26T02:00:00Z"); // 9 PM on the 25th in New York
const said = (ago, authorId = "a", message = "hi") => ({ timestamp: now - ago, authorId, message, nickname: "Sam" });
const minute = 60_000, hour = 60 * minute;
const payload = { regulars: { recent: [said(25 * hour), said(23 * hour), said(2 * minute), { timestamp: now, message: "" }] } };
assert.deepEqual(talkOf(payload, now).map((entry) => now - entry.timestamp), [2 * minute, 23 * hour]);
assert.deepEqual(talkOf(null, now), []);
assert.equal(TALK_MS, 24 * hour);
const at = (ago) => saidWhen(now - ago, now, "America/New_York").replace("\u202f", " ");
assert.deepEqual([at(5000), at(12 * minute), at(3 * hour), at(22 * hour)], ["just now", "12 min ago", "6:00 PM", "yesterday, 11:00 PM"]);

// Someone else's first message within ten minutes is an answer; mine is not.
const mine = said(9 * minute, "me");
assert.equal(answerTo(mine, [said(minute, "b"), said(3 * minute, "c"), said(5 * minute, "me"), said(20 * minute, "b")]).authorId, "c");
assert.equal(answerTo(mine, [said(5 * minute, "me")]), null);
assert.equal(answerTo(said(40 * minute, "me"), [said(minute, "b")]), null);

// A blocked author disappears from it as well.
const bad = "cafe_" + "b".repeat(32);
assert.deepEqual(talkOf(filterCommunityPayload({ regulars: { recent: [said(minute, bad), said(hour)] } }, [{ authorId: bad }]), now).map((entry) => entry.authorId), ["a"]);

// The real routes on a throwaway local database.
await withLocalPostgres(async ({ runtimeConnectionString }) => {
  Object.assign(process.env, { NODE_ENV: "test", CAFE_DATABASE_URL: runtimeConnectionString, CAFE_MODERATION_SECRET: "local-test", CRON_SECRET: "local-cron" });
  const realFetch = globalThis.fetch, realNow = Date.now;
  let clock = realNow();
  Date.now = () => clock;
  globalThis.fetch = async () => { throw new Error("offline"); };
  const seats = await import("../app/api/seats/route.js"), talk = await import("../app/api/bar-talk/route.js");
  const { ownerCookieValue, OWNER_COOKIE } = await import("../lib/ownerAccess.js");
  const { closeSupabaseStore } = await import("../lib/supabaseStore.js");
  const call = (route, method, path, ip, body, cookie = "") => route[method](new Request(`https://cafe.test${path}`, { method, headers: { "x-real-ip": ip, cookie, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }));
  const read = async () => (await call(seats, "GET", "/api/seats?silent=1", "198.51.100.9")).json();
  const post = async (ip, id, message) => (await call(seats, "POST", "/api/seats", ip, { id, nickname: "Sam", message, sessionId: `s-${ip}` })).json().finally(() => { clock += 1500; });
  try {
    const first = (await post("198.51.100.1", 1, "hello from ohio")).entry;
    const second = (await post("198.51.100.2", 2, "hi ohio")).entry;
    assert.equal((await call(seats, "POST", "/api/seats", "198.51.100.3", { id: 3, message: "go kill yourself" })).status, 400, "the insult filter still stands before everything");
    let state = await read();
    assert.deepEqual([state.seats.length, state.regulars.recent.length], [2, 2]);

    // Leaving frees the seat and keeps what was said.
    await call(seats, "DELETE", "/api/seats", "198.51.100.1");
    state = await read();
    assert.deepEqual(state.seats.map((seat) => seat.id), [2]);
    assert.deepEqual(state.regulars.recent.map((entry) => entry.message), ["hi ohio", "hello from ohio"]);
    assert.ok(!JSON.stringify(state.regulars).includes("198.51.100"), "no address leaves the server");

    // Three minutes later nobody is seated; the messages are still there. A day later, none.
const age = (ms) => { clock += ms; };
    const total = state.regulars.total;
    // Only the author or the owner may take a message out.
    const target = { timestamp: first.timestamp, authorId: first.authorId };
    assert.equal((await call(talk, "DELETE", "/api/bar-talk", "198.51.100.2", target)).status, 403);
    assert.equal((await call(talk, "DELETE", "/api/bar-talk", "198.51.100.1", { ...target, timestamp: "x" })).status, 400);
    assert.deepEqual(await (await call(talk, "GET", "/api/bar-talk", "198.51.100.1")).json(), { authorId: first.authorId, owner: false });
    assert.equal((await (await call(talk, "DELETE", "/api/bar-talk", "198.51.100.1", target)).json()).removed, true);
    state = await read();
    assert.deepEqual(state.regulars.recent.map((entry) => entry.message), ["hi ohio"]);
    assert.equal(state.regulars.total, total, "the counter does not move");
    await age(3 * minute);
    state = await read();
    assert.deepEqual([state.seats.length, state.regulars.recent.length > 0], [0, true]);
    const owner = `${OWNER_COOKIE}=${ownerCookieValue("local-cron")}`;
    const left = state.regulars.recent.find((entry) => entry.authorId === second.authorId);
    assert.equal((await (await call(talk, "DELETE", "/api/bar-talk", "198.51.100.77", { timestamp: left.timestamp, authorId: left.authorId }, owner)).json()).removed, true);
    await post("198.51.100.4", 4, "late");
    await age(25 * hour);
    assert.deepEqual((await read()).regulars.recent, []);
  } finally { globalThis.fetch = realFetch; Date.now = realNow; await closeSupabaseStore(); }
});
console.log("bar talk tests ok");
