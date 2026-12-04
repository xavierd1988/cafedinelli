import test from "node:test";
import assert from "node:assert/strict";
import { filterCommunityPayload, readBlockedAuthors, BLOCKED_AUTHORS_KEY } from "../lib/communityClient.js";

const author = "cafe_" + "a".repeat(32);
const other = "cafe_" + "b".repeat(32);

test("blocking an author hides their renamed messages across every shared surface without changing the snapshot", () => {
  const hidden = { authorId: author, nickname: "A new nickname", message: "same author" };
  const shown = { authorId: other, nickname: "A new nickname", message: "different author" };
  const snapshot = {
    seats: [hidden, shown], secretRoom: [hidden, shown],
    regulars: { total: 7, recent: [hidden, shown] },
    mike: { turns: [{ ...hidden, role: "user" }, { role: "mike", message: "A reply mentioning the blocked speaker" }] },
    eye: { turns: [{ ...hidden, role: "user" }] }
  };
  const filtered = filterCommunityPayload(snapshot, [{ authorId: author }]);
  assert.deepEqual(filtered.seats, [shown]);
  assert.deepEqual(filtered.secretRoom, [shown]);
  assert.deepEqual(filtered.regulars, { total: 7, recent: [shown] });
  assert.equal(filtered.mike, null);
  assert.equal(filtered.eye, null);
  assert.equal(snapshot.seats.length, 2);
  assert.equal(snapshot.mike.turns.length, 2);
  assert.equal(filterCommunityPayload(snapshot, []).mike, snapshot.mike);
});

test("the saved block list validates public identifiers and supports clearing preferences", () => {
  let value = JSON.stringify([{ authorId: author, nickname: "Saved name" }, { authorId: "127.0.0.1", nickname: "Invalid" }, null]);
  const storage = { getItem: (key) => { assert.equal(key, BLOCKED_AUTHORS_KEY); return value; } };
  assert.deepEqual(readBlockedAuthors(storage), [{ authorId: author, nickname: "Saved name" }]);
  value = null;
  assert.deepEqual(readBlockedAuthors(storage), []);
  value = "{bad json";
  assert.deepEqual(readBlockedAuthors(storage), []);
});
