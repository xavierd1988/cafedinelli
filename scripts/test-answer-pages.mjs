import assert from "node:assert/strict";
import { ANSWERS_PER_DAY, answerSlug, checkAnswer, getAnswerPage, getAnswerStatus, listAnswerPages, newYorkClock,
  pickHeadlines, pickTopics, runAnswerPages, topicRefusal } from "../lib/answerPages.js";

const NOON = Date.parse("2026-12-25T17:00:00Z"); // noon in New York
const trend = (extra = {}) => ({ title: "xo kitty season 4", volume: 20000, growth: 300, endedAt: null, startedAt: "2026-12-24T18:20:00.000Z",
  queries: ["xo kitty cancelled", "is xo kitty cancelled"], categoryIds: [4], ...extra });
const item = (title, source, pubDate = "2026-12-25T10:00:00.000Z") => ({ title: `${title} - ${source}`, link: `https://news.google.com/${answerSlug(title + source)}`, source, pubDate });
const NEWS = [
  item("Netflix Cancels 'XO, Kitty' Ahead of Season 4", "Variety"),
  item("'XO, Kitty' Season 4 Is Not Happening at Netflix", "Deadline"),
  item("Why 'XO, Kitty' Season 4 Was Canceled After 29.3 Million Views", "TVLine")
];
const GOOD = JSON.stringify({ question: "Why was XO, Kitty season 4 canceled?", answer: [
  { text: "Netflix has decided not to make a fourth season of XO, Kitty, according to several entertainment outlets.", sources: [1, 2] },
  { text: "The decision came even though the show drew 29.3 million views, TVLine reports.", sources: [3] }
] });

function memoryStore() {
  const data = new Map();
  return { data, get: async (key) => structuredClone(data.get(key) ?? null), del: async (key) => Number(data.delete(key)),
    set: async (key, value, options = {}) => { if (options.nx && data.has(key)) return null; data.set(key, structuredClone(value)); return "OK"; } };
}
const snapshot = (trends, at = NOON) => ({ collectedAt: new Date(at - 60_000).toISOString(), result: { categories: [{ trends }] } });

// Topics
assert.equal(topicRefusal(trend()), null);
for (const [extra, reason] of [
  [{ endedAt: "2026-12-25T00:00:00Z" }, "ended"], [{ volume: 2000 }, "volume"], [{ queries: ["one"] }, "queries"],
  [{ categoryIds: [17] }, "category"], [{ categoryIds: [4, 7] }, "category"], [{ categoryIds: [] }, "category"],
  [{ queries: ["keke wyatt", "keke wyatt son passed away"] }, "sensitive"], [{ title: "actor cause of death" }, "sensitive"],
  [{ title: "football games today" }, "short-lived"], [{ title: "날씨" }, "title"], [{ title: "погода сегодня a" }, "language"]
]) assert.equal(topicRefusal(trend(extra)), reason, JSON.stringify(extra));
assert.deepEqual(pickTopics({ categories: [{ trends: [trend({ volume: 5000, title: "small show" }), trend()] }, { trends: [trend()] }] }).map(({ slug }) => slug), ["xo-kitty-season-4", "small-show"]);

// Headlines
assert.equal(pickHeadlines(NEWS, "xo kitty season 4", NOON).headlines.length, 3);
assert.equal(pickHeadlines(NEWS, "xo kitty season 4", NOON).headlines[0].title, "Netflix Cancels 'XO, Kitty' Ahead of Season 4");
assert.equal(pickHeadlines([NEWS[0], NEWS[0], NEWS[1]], "xo kitty season 4", NOON).refusal, "few-sources", "one per publication");
assert.equal(pickHeadlines(NEWS, "xo kitty season 4", NOON + 5 * 86400_000).refusal, "few-sources", "old news");
assert.equal(pickHeadlines([item("The harry potter debut was watched", "A"), item("A singer makes a debut on Friday", "B")], "the debut", NOON).refusal, "few-sources");
assert.equal(pickHeadlines([...NEWS, item("XO Kitty season 4 star dies suddenly", "E"), item("Fans mourn XO Kitty season 4 star after death", "F")], "xo kitty season 4", NOON).refusal, "sensitive-news");

// The text may only say what the headlines say
const { headlines } = pickHeadlines(NEWS, "xo kitty season 4", NOON);
const check = (change) => { const draft = JSON.parse(GOOD); change(draft); return checkAnswer(JSON.stringify(draft), trend(), headlines).refusal; };
assert.equal(checkAnswer("```json\n" + GOOD + "\n```", trend(), headlines).page.answer.length, 2);
assert.equal(check((draft) => { draft.answer[1].text = "The decision came even though the show drew 45 million views, TVLine reports."; }), "writer-unsupported", "invented number");
assert.equal(check((draft) => { draft.answer[1].text = "The decision was made by Ted Sarandos even though the show drew 29.3 million views."; }), "writer-unsupported", "invented name");
assert.equal(check((draft) => { draft.answer[1].text = "Sarandos ended the show even though it drew 29.3 million views this year."; }), "writer-unsupported", "invented name first");
assert.equal(check((draft) => { draft.answer[1].sources = [1]; }), "writer-unsupported", "number from another source");
assert.equal(check((draft) => { draft.answer[1].sources = [9]; }), "writer-format");
assert.equal(check((draft) => { draft.answer[1].text += " <b>x</b>."; }), "writer-format");
assert.equal(check((draft) => { draft.question = "Why is Netflix canceled?"; }), "writer-topic");
assert.equal(check((draft) => { draft.answer[0].text = "Netflix was sued over the show XO, Kitty, according to several entertainment outlets this week."; }), "writer-sensitive");
assert.equal(checkAnswer('{"skip": true}', trend(), headlines).refusal, "writer-skipped");
assert.equal(checkAnswer("Sorry, I cannot", trend(), headlines).refusal, "writer-format");

assert.equal(check((draft) => { draft.answer[1].text = "Viewers had given the show 29.3 million views before that decision."; }), undefined, "a common first word is not a name");
assert.equal(check((draft) => { draft.answer[1].text = "Viewers had given the show 29.3\u202fmillion views before that well\u2011known decision."; }), undefined);
assert.ok(!/[\u2011\u202f]/.test(checkAnswer(GOOD.replace("29.3 million", "29.3\u202fmillion"), trend(), headlines).page.answer[1].text));
assert.equal(checkAnswer(GOOD.replace("29.3", "45"), trend(), headlines).detail, "45", "the refusal names what is not supported");

// A refused text gets one second try, told exactly what was wrong
{
  const at = (write) => ({ redis: memoryStore(), now: () => NOON, getTrends: async () => snapshot([trend()]), getNews: async () => NEWS, write });
  const seen = [];
  const fixed = await runAnswerPages(at(async ({ messages }) => { seen.push(messages.length); return seen.length === 1 ? GOOD.replace("29.3", "45") : (assert.match(messages[2].content, /"45" is not in the headlines/), GOOD); }));
  assert.deepEqual([fixed.outcome, seen], ["published", [1, 3]]);
  const stubborn = at(async () => GOOD.replace("29.3", "45"));
  assert.equal((await runAnswerPages(stubborn)).outcome, "no-suitable-topic", "still wrong: nothing is published");
  const kept = stubborn.redis.data.get("cafe:answers:v1:refusals")["xo-kitty-season-4"];
  assert.deepEqual([kept.reason, kept.detail, kept.until - NOON], ["writer-unsupported", "45", 4 * 3600_000]);
}

// One page per run, spaced, at most ten per New York day
{
  const redis = memoryStore();
  const run = (at, title, options = {}) => runAnswerPages({ redis, now: () => at, getTrends: async () => snapshot([trend({ title })], at),
    getNews: async () => NEWS.map((entry) => ({ ...entry, title: entry.title.replace("Season 4", title) })), write: async () => GOOD, ...options });
  assert.deepEqual(await getAnswerStatus({ redis, now: () => NOON }).then(({ total, writer }) => [total, writer]), [0, "unknown"]);
  assert.equal((await run(NOON, "xo kitty season 4")).outcome, "published");
  assert.equal((await run(NOON + 1800_000, "xo kitty season 5")).outcome, "spacing");
  assert.equal((await run(NOON + 3 * 3600_000, "xo kitty season 4")).outcome, "no-suitable-topic", "never the same page twice");
  assert.equal((await listAnswerPages({ redis })).length, 1);
  const page = await getAnswerPage("xo-kitty-season-4", { redis });
  assert.equal(page.headlines.length, 3);
  assert.equal(await getAnswerPage("../x", { redis }), null);
  assert.equal(redis.data.has("cafe:answers:v1:lock"), false, "the lock is released");

  const full = Array.from({ length: ANSWERS_PER_DAY }, (_, i) => ({ slug: `p${i}`, question: "Q?", publishedAt: new Date(NOON - (i + 1) * 3600_000).toISOString() }));
  redis.data.set("cafe:answers:v1:index", full);
  assert.equal((await run(NOON + 3 * 3600_000, "xo kitty season 6")).outcome, "day-complete");
  const status = await getAnswerStatus({ redis, now: () => NOON });
  assert.deepEqual([status.today, status.days["2026-12-25"], status.recent.length], Array(3).fill(ANSWERS_PER_DAY));
  assert.equal((await run(Date.parse("2026-12-26T08:00:00Z"), "x y")).outcome, "closed-hours");
}

// Failures never publish, never blame the topic, and stay visible
{
  const redis = memoryStore();
  const base = { redis, now: () => NOON, getTrends: async () => snapshot([trend()]), getNews: async () => NEWS, write: async () => GOOD };
  const error = console.error;
  console.error = () => {};
  try {
    const result = await runAnswerPages({ ...base, write: async () => { throw new Error('Groq 401: {"error":"expired"}'); } });
    assert.deepEqual([result.outcome, result.writer], ["writer-unavailable", "key-refused"]);
  } finally { console.error = error; }
  assert.equal((await getAnswerStatus({ redis, now: () => NOON })).writer, "key-refused");
  assert.equal(redis.data.has("cafe:answers:v1:refusals"), false);
  assert.equal((await runAnswerPages({ ...base, getNews: async () => { throw new Error("429"); } })).outcome, "news-unavailable");
  assert.equal((await runAnswerPages({ ...base, getTrends: async () => snapshot([trend()], NOON - 3 * 3600_000) })).outcome, "trends-not-fresh");
  assert.equal((await runAnswerPages({ ...base, getTrends: async () => null })).outcome, "trends-not-fresh");
  assert.equal((await listAnswerPages({ redis })).length, 0);
  let writes = 0;
  const bad = { ...base, write: async () => { writes++; return '{"skip":true}'; } };
  await runAnswerPages(bad); await runAnswerPages(bad);
  assert.equal(writes, 1, "a refused topic is not written again at the next run");
  redis.data.delete("cafe:answers:v1:refusals");
  redis.data.set("cafe:answers:v1:lock", "other");
  assert.equal((await runAnswerPages(base)).outcome, "busy");
  assert.equal(redis.data.get("cafe:answers:v1:lock"), "other");
}
assert.deepEqual(newYorkClock(Date.parse("2026-12-26T04:30:00Z")), { day: "2026-12-25", hour: 23 });
console.log("Answer pages: topics, sources, text checks, pace and failures are right.");
