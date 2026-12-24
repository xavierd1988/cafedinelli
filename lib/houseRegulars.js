import { GOODBYES, HELLOS, MORNING_TALK, NIGHT_TALK, TALK, parseTalk } from "./houseTalk.js";

// The café's own characters: five of them take turns at the bar, two at a time
// and never more. One sits down, chats with the other, and leaves when the next
// in line arrives, all day long. They are characters like Mike: on screen, real
// visitors carry a green dot and the characters do not (see Chat safety).
// Everything is worked out from the clock, so every visitor sees the same scene,
// and nothing is stored, sent or counted: no fake message in the public chat, no
// fake regular, no fake visitor.
export const HOUSE_LABEL = "café character";
export const HOUSE_CAST = Object.freeze([
  { name: "Sal", persona: { gender: "m", wig: 4, jacket: 1, pants: 1, shoes: 1 } },
  { name: "Dot", persona: { gender: "w", wig: 4, jacket: 3, pants: 1, shoes: 2 } },
  { name: "Gus", persona: { gender: "m", wig: 3, jacket: 3, pants: 2, shoes: 3 } },
  { name: "Nina", persona: { gender: "w", wig: 3, jacket: 2, pants: 3, shoes: 1 } },
  { name: "Leo", persona: { gender: "m", wig: 2, jacket: 4, pants: 3, shoes: 2 } }
]);

const DAY_MS = 24 * 3600_000;
const DAY_START_MS = 9 * 3600_000; // 4 or 5 AM in New York, the quiet hour
const ARRIVE_MS = 2500; // the stool stays empty while one leaves and one comes
export const LEAVING_MS = 900;
// A bubble stays until the other one speaks, then both show for this long: there
// is always one on screen.
export const OVERLAP_MS = 5000;
const BYE_MS = 130_000; // time kept at the end of the day to say goodbye
const TURN_MS = 420_000; // the last turn takes in whatever is shorter than this
const LIBRARY = { any: parseTalk(TALK), morning: parseTalk(MORNING_TALK), night: parseTalk(NIGHT_TALK), hello: parseTalk(HELLOS), bye: parseTalk(GOODBYES) };

function randomFrom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const between = (random, low, high) => low + random() * (high - low);
const pick = (random, list) => list[Math.floor(random() * list.length)];

// A deck that goes through everything once before anything comes back.
function deck(random, cards) {
  let left = [];
  return () => {
    if (!left.length) {
      left = [...cards];
      for (let i = left.length - 1; i > 0; i -= 1) {
        const j = Math.floor(random() * (i + 1));
        [left[i], left[j]] = [left[j], left[i]];
      }
    }
    return left.pop();
  };
}

const HOUR_FORMAT = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" });
const newYorkHour = (ms) => Number(HOUR_FORMAT.format(ms));

export function buildHouseDay(day, seatIds = [1, 2, 3, 4, 5, 6]) {
  const random = randomFrom(day * 7919 + 17);
  const start = day * DAY_MS + DAY_START_MS, end = start + DAY_MS;
  const next = { any: deck(random, LIBRARY.any), morning: deck(random, LIBRARY.morning), night: deck(random, LIBRARY.night), hello: deck(random, LIBRARY.hello), bye: deck(random, LIBRARY.bye) };
  const turns = [];
  const cast = HOUSE_CAST.map((_, index) => index);
  // `staying` was there before, `coming` has just sat down.
  let staying = { who: pick(random, cast), seat: pick(random, seatIds) };
  let gone = null;
  // What the one who stays said last: it is still up when the next one arrives.
  let carried = { at: start, who: staying.who, text: "mmmh" };
  let at = start;
  while (at < end) {
    const who = pick(random, cast.filter((index) => index !== staying.who && index !== gone?.who));
    const seat = pick(random, seatIds.filter((id) => id !== staying.seat && id !== gone?.seat));
    const coming = { who, seat };
    const lines = [];
    let clock = at + ARRIVE_MS + between(random, 5000, 12_000);
    // Nobody answers at once: they sip, look away, then type. Going on with one's
    // own thought is quicker, and now and then someone takes ages.
    const pause = (line, goesOn) => line.text.length * 130 + (goesOn
      ? between(random, 5000, 10_000)
      : random() < 0.2 ? between(random, 35_000, 55_000) : between(random, 15_000, 30_000));
    // Says one exchange, and tells whether it fits before `limit`.
    const say = (talk, opener, other, limit) => {
      const planned = [];
      let t = clock;
      for (const [index, line] of talk.entries()) {
        if (index) t += pause(line, line.first === talk[index - 1].first);
        planned.push({ at: t, seat: (line.first ? opener : other).seat, who: (line.first ? opener : other).who, text: line.text });
      }
      t += 1000;
      if (t > limit) return false;
      lines.push(...planned);
      clock = t;
      return true;
    };
    say(next.hello(), coming, staying, end);
    // A visit is two to four little chats, with quiet moments in between.
    for (let chats = 2 + Math.floor(random() * 3); chats > 0; chats -= 1) {
      clock += random() < 0.3 ? between(random, 55_000, 75_000) : between(random, 30_000, 55_000);
      const hour = newYorkHour(clock), roll = random();
      const special = hour >= 5 && hour < 10 ? "morning" : hour >= 22 || hour < 5 ? "night" : null;
      const talk = special && roll < 0.12 ? next[special]() : next.any();
      const [opener, other] = random() < 0.5 ? [staying, coming] : [coming, staying];
      if (!say(talk, opener, other, end - BYE_MS)) break;
    }
    // Nobody leaves without a word, and once it is said they go.
    clock = Math.min(clock + between(random, 20_000, 45_000), end - BYE_MS + 15_000);
    for (let tries = 0; tries < 40 && !say(next.bye(), staying, coming, end - LEAVING_MS); tries += 1);
    let until = clock + between(random, OVERLAP_MS, OVERLAP_MS + 4000);
    if (end - until < TURN_MS) until = end;
    turns.push({ start: at, end: until, staying, coming, carried, lines });
    carried = lines[lines.length - 1];
    gone = staying;
    staying = coming;
    at = until;
  }
  return turns;
}

let cache = null;
function turnsOf(day) {
  if (cache?.day !== day) cache = { day, turns: buildHouseDay(day) };
  return cache.turns;
}

// Who sits where at `now`, and what they are saying. `taken` holds the seats of
// real visitors: a character always gives up the seat and moves to a free one.
export function houseScene(now, taken = new Set(), seatIds = [1, 2, 3, 4, 5, 6]) {
  const turns = turnsOf(Math.floor((now - DAY_START_MS) / DAY_MS));
  const turn = turns.find((item) => now >= item.start && now < item.end);
  if (!turn) return [];
  const here = [{ ...turn.staying, leaving: now >= turn.end - LEAVING_MS }];
  if (now >= turn.start + ARRIVE_MS) here.push({ ...turn.coming, leaving: false });
  const said = [turn.carried, ...turn.lines].filter((line) => line.at <= now);
  const last = said[said.length - 1];
  const used = new Set(taken);
  // Those whose own seat is free keep it; the others take what is left.
  const placed = here.map((guest) => {
    if (used.has(guest.seat)) return null;
    used.add(guest.seat);
    return guest.seat;
  });
  return here.map((guest, index) => {
    let seat = placed[index];
    if (seat === null) {
      seat = seatIds.find((id) => !used.has(id)) ?? null;
      if (seat !== null) used.add(seat);
    }
    if (seat === null) return null;
    const spoke = said.findLastIndex((item) => item.who === guest.who);
    const line = said[spoke], answer = said[spoke + 1];
    const speaking = line && (!answer || now - answer.at < OVERLAP_MS);
    const { name, persona } = HOUSE_CAST[guest.who];
    return { seat, name, persona, leaving: guest.leaving, message: speaking ? line.text : "", saidAt: speaking ? line.at : 0, isLatest: Boolean(speaking && line === last) };
  }).filter(Boolean);
}
