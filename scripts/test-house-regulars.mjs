import assert from "node:assert/strict";
import test from "node:test";
import { HOUSE_CAST, OVERLAP_MS, buildHouseDay, houseScene } from "../lib/houseRegulars.js";
import { GOODBYES, HELLOS, MORNING_TALK, NIGHT_TALK, TALK, parseTalk } from "../lib/houseTalk.js";

const HOUR = 3600_000;
const start = Date.parse("2026-12-24T09:00:00Z");

test("a whole day at the bar: always one or two characters, never more, on different seats", () => {
  let two = 0, steps = 0;
  const seats = new Set(), names = new Set();
  for (let now = start - HOUR; now < start + 25 * HOUR; now += 1000) {
    const scene = houseScene(now);
    assert.ok(scene.length === 1 || scene.length === 2, `${scene.length} at ${new Date(now).toISOString()}`);
    assert.equal(new Set(scene.map((guest) => guest.seat)).size, scene.length);
    assert.equal(new Set(scene.map((guest) => guest.name)).size, scene.length);
    scene.forEach((guest) => { seats.add(guest.seat); names.add(guest.name); });
    steps += 1; two += scene.length === 2 ? 1 : 0;
  }
  assert.ok(two / steps > 0.97, `two characters ${Math.round((100 * two) / steps)}% of the time`);
  assert.equal(seats.size, 6);
  assert.equal(names.size, HOUSE_CAST.length);
});

test("there is always a bubble on screen, and two of them for five seconds at each answer", () => {
  let both = 0, longest = 0;
  for (let now = start - HOUR; now < start + 25 * HOUR; now += 500) {
    const bubbles = houseScene(now).filter((guest) => guest.message);
    assert.ok(bubbles.length >= 1, `no bubble at ${new Date(now).toISOString()}`);
    assert.equal(bubbles.filter((guest) => guest.isLatest).length, 1);
    both = bubbles.length === 2 ? both + 500 : 0;
    longest = Math.max(longest, both);
  }
  assert.equal(longest, OVERLAP_MS);
  assert.ok(parseTalk(GOODBYES).every((talk) => !talk.at(-1).first), "the one who stays has the last word");
  for (const turn of buildHouseDay(20811)) {
    [turn.carried, ...turn.lines].forEach((line, i, all) => {
      const answer = all[i + 1];
      if (!answer || answer.who === line.who) return;
      assert.equal(houseScene(answer.at + 100).filter((guest) => guest.message).length, 2, answer.text);
      assert.equal(houseScene(answer.at + OVERLAP_MS - 100).filter((guest) => guest.message).length, 2, answer.text);
      assert.equal(houseScene(answer.at + OVERLAP_MS + 100).filter((guest) => guest.message).length, 1, answer.text);
    });
  }
});

test("they take turns: the one who has been there longest leaves, and someone else comes", () => {
  const turns = buildHouseDay(20000);
  assert.ok(turns.length > 120, String(turns.length));
  assert.ok(turns.every((turn) => turn.end - turn.start >= 180_000 && turn.end - turn.start <= 1_700_000));
  turns.slice(1).forEach((turn, i) => {
    assert.equal(turn.start, turns[i].end);
    assert.deepEqual(turn.staying, turns[i].coming);
    assert.notEqual(turn.coming.who, turns[i].staying.who, "nobody comes straight back");
  });
});

test("everyone sees the same scene, and two days differ", () => {
  assert.deepEqual(buildHouseDay(20000), buildHouseDay(20000));
  assert.notDeepEqual(buildHouseDay(20000)[3].lines.map((l) => l.text), buildHouseDay(20001)[3].lines.map((l) => l.text));
});

test("lines come in order, inside their turn, from the two who are seated, without repeating soon", () => {
  const seen = new Map();
  for (const turn of [20000, 20811, 20812, 20900].flatMap((day) => buildHouseDay(day))) {
    assert.ok(turn.lines.length >= 8, `${turn.lines.length} lines`);
    turn.lines.forEach((line, i) => {
      assert.ok(line.at > turn.start && line.at < turn.end);
      if (i) {
        const gap = line.at - turn.lines[i - 1].at;
        assert.ok(gap >= (line.who === turn.lines[i - 1].who ? 5000 : 15_000), `${gap} ms before "${line.text}"`);
      }
      assert.ok([turn.staying.who, turn.coming.who].includes(line.who));
    });
    assert.ok(parseTalk(GOODBYES).some((talk) => talk[talk.length - 1].text === turn.lines.at(-1).text), "a goodbye ends every turn");
    const opening = turn.lines.map((l) => l.text).join("|");
    assert.ok(!seen.has(opening)); seen.set(opening, true);
  }
});

test("a real visitor always comes first: the character moves, or leaves when the bar is full", () => {
  const now = start + 5 * HOUR + 60_000;
  const [first] = houseScene(now);
  const moved = houseScene(now, new Set([first.seat]));
  assert.equal(moved.length, 2);
  assert.ok(moved.every((guest) => guest.seat !== first.seat));
  assert.equal(houseScene(now, new Set([1, 2, 3, 4, 5])).length, 1);
  assert.equal(houseScene(now, new Set([1, 2, 3, 4, 5, 6])).length, 0);
});

test("the lines are short, plain and between two people", () => {
  const talks = [TALK, MORNING_TALK, NIGHT_TALK, HELLOS, GOODBYES].flatMap(parseTalk);
  assert.ok(parseTalk(TALK).length >= 150, String(parseTalk(TALK).length));
  assert.equal(new Set(parseTalk(TALK).map((t) => JSON.stringify(t))).size, parseTalk(TALK).length);
  for (const talk of talks) {
    assert.ok(talk[0].first && talk.some((line) => !line.first));
    for (const { text } of talk) {
      assert.ok(text.length > 0 && text.length <= 40, text);
      assert.ok(!/https?:|\$|[/+]/.test(text), text);
      assert.ok(!/[.,!;:'…]/.test(text), `typed too neatly: ${text}`);
    }
  }
});
