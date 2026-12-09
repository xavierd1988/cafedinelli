// Search lab: two test views built from Google Autocomplete (via DataForSEO),
// United States, English. Pure functions only (no network, no storage), safe
// for the browser and for tests. See docs/search-lab.md.
//
// 1. "Questions people type": the exact questions Google completes from
//    question starts ("why is", "how to"…), each start followed by nothing,
//    then by every letter a–z.
// 2. "Emerging searches": every word or two-word name inside all those
//    completions (question starts plus a few discovery starts such as
//    "best"), compared with the previous collections: brand-new words, words
//    that appear in more and more different phrases (variants), and how fast
//    that number changes. The best candidates get a 7-day Google Trends curve.

export const SEARCH_LAB_SCHEMA_VERSION = 1;
export const SEARCH_LAB_LOCATION = { code: 2840, name: "United States", geo: "US" };
export const SEARCH_LAB_LANGUAGE = "en";
export const SEARCH_LAB_LETTERS = ["", ..."abcdefghijklmnopqrstuvwxyz"];

// Question starts: shown in "Questions people type" and analysed.
export const SEARCH_LAB_QUESTION_SEEDS = [
  "why is", "why are", "why did", "how to", "how do i", "how much", "what is",
  "what happened to", "who is", "when is", "can i", "is it safe to", "should i", "where to buy"
];
// Discovery starts: analysed for emerging words only.
export const SEARCH_LAB_DISCOVERY_SEEDS = ["best", "new", "buy", "free"];
export const SEARCH_LAB_SEEDS = [...SEARCH_LAB_QUESTION_SEEDS, ...SEARCH_LAB_DISCOVERY_SEEDS];

// How many collections before "New" means something: before that, every
// word is new to the system. 2 collections = 12 hours at 4 a day, so that
// the 1-day test (4 collections) shows New marks and stages in its last two.
export const SEARCH_LAB_BASELINE_SWEEPS = 2;
// A word first seen within this many collections still counts as emerging.
export const SEARCH_LAB_EMERGING_WINDOW = 4;
// Counts kept per word (one per collection) to measure acceleration.
export const SEARCH_LAB_SERIES_LENGTH = 8;
// Words not seen for this long leave the index; phrases sooner.
export const SEARCH_LAB_TOKEN_RETENTION_SWEEPS = 120; // 30 days at 4 a day
// A word never seen in more than one phrase is forgotten sooner.
export const SEARCH_LAB_RARE_TOKEN_RETENTION_SWEEPS = 8; // 2 days
export const SEARCH_LAB_PHRASE_RETENTION_SWEEPS = 28; // 7 days
// Hard caps (the store refuses values above 200,000 JSON nodes or 8 MB):
// beyond them, the entries seen longest ago leave first.
export const SEARCH_LAB_MAX_INDEXED_TERMS = 120_000;
export const SEARCH_LAB_MAX_INDEXED_PHRASES = 120_000;
// Snapshot size guards for the website.
export const SEARCH_LAB_MAX_PHRASES_PER_TERM = 10;
export const SEARCH_LAB_MAX_STEADY_TERMS = 200;
export const SEARCH_LAB_MAX_MOVING_TERMS = 600;
// Candidates that get a Google Trends 7-day curve, per collection.
export const SEARCH_LAB_CONFIRM_COUNT = 15;

export const SEARCH_LAB_STAGES = [
  { id: "emerging", label: "Emerging", description: "First seen in the last 24 hours, in at least two different phrases." },
  { id: "accelerating", label: "Accelerating", description: "More different phrases than before, and the increase is large." },
  { id: "peak", label: "Peak", description: "At or near its highest number of phrases, no longer rising." },
  { id: "fading", label: "Fading", description: "Well below its highest number of phrases." },
  { id: "steady", label: "Steady", description: "No clear change." },
  { id: "baseline", label: "Baseline", description: "Not enough collections yet to compare." }
];
const STAGE_ORDER = new Map(SEARCH_LAB_STAGES.map(({ id }, index) => [id, index]));

export function searchLabSeedTag(seed, letter) {
  return `${seed}|${letter}`;
}

export function searchLabKeyword(seed, letter) {
  return letter ? `${seed} ${letter}` : seed;
}

// One autocomplete request per start and letter: 18 × 27 = 486.
export function searchLabAutocompleteTasks() {
  return SEARCH_LAB_SEEDS.flatMap((seed) => SEARCH_LAB_LETTERS.map((letter) => {
    const tag = searchLabSeedTag(seed, letter);
    return { seed, letter, tag, body: { keyword: searchLabKeyword(seed, letter),
      location_code: SEARCH_LAB_LOCATION.code, language_code: SEARCH_LAB_LANGUAGE, tag } };
  }));
}

export function normalizePhrase(value) {
  return String(value ?? "").normalize("NFKC").toLocaleLowerCase("en-US").replace(/\s+/g, " ").trim();
}

// Suggestions of one autocomplete result, in Google's order, without
// duplicates or empty strings.
export function normalizeSuggestions(items) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (item?.type && item.type !== "autocomplete") continue;
    const phrase = normalizePhrase(item?.suggestion);
    if (!phrase || phrase.length > 200 || seen.has(phrase)) continue;
    seen.add(phrase);
    out.push(phrase);
  }
  return out;
}

// Words that never make a trend on their own.
const STOP_WORDS = new Set(`a an the and or but nor of to in on at by for with from into onto about above after against
along among around as before behind below beside between beyond during except inside near off out outside over past
since than through till toward towards under until up upon via within without vs versus per
i me my mine we us our ours you your yours he him his she her hers it its they them their theirs this that these those
is are was were be been being am do does did doing done have has had having will would shall should can could may
might must not no yes if so then there here when where why how what who whom whose which whether while
much many more most some any all each every few other another such own same very just also too only even
get got gets getting make makes made making go goes going went use used using take want need like know
best new buy free safe happened happen happens happening near now today tonight tomorrow yesterday
someone something anything everything nothing way ways thing things one ones two time times
com www http https org net`.split(/\s+/));
for (const seed of SEARCH_LAB_SEEDS) for (const word of seed.split(" ")) STOP_WORDS.add(word);

export function isSearchLabStopWord(word) {
  return STOP_WORDS.has(word);
}

// The words of a phrase, in order, as kept for analysis: possessive "'s"
// removed, function words and single letters dropped, pure numbers dropped.
// Returns positions so that only truly adjacent words form a two-word name.
export function phraseWords(phrase) {
  const raw = normalizePhrase(phrase).split(/[^a-z0-9'+.&-]+/).filter(Boolean);
  const words = [];
  raw.forEach((value, position) => {
    const word = value.replace(/^['.&+-]+|['.&-]+$/g, "").replace(/'s$/, "").replace(/'/g, "");
    if (!word || STOP_WORDS.has(word)) return;
    if (/^\d+$/.test(word)) return;
    if (word.length < 3 && !(word.length === 2 && /\d/.test(word))) return;
    words.push({ word, position });
  });
  return words;
}

export function phraseTerms(phrase) {
  const words = phraseWords(phrase);
  const terms = new Set(words.map(({ word }) => word));
  for (let index = 1; index < words.length; index++) {
    if (words[index].position === words[index - 1].position + 1) terms.add(`${words[index - 1].word} ${words[index].word}`);
  }
  return [...terms];
}

// results: { "why is|a": ["why is apple stock down", …], … } (failed tasks absent).
// Returns every distinct phrase with where it was found (best rank first).
export function collectSearchLabPhrases(results) {
  const phrases = new Map();
  for (const seed of SEARCH_LAB_SEEDS) {
    for (const letter of SEARCH_LAB_LETTERS) {
      const list = results?.[searchLabSeedTag(seed, letter)];
      if (!Array.isArray(list)) continue;
      list.forEach((phrase, rank) => {
        const entry = phrases.get(phrase);
        if (!entry) phrases.set(phrase, { phrase, seeds: new Set([seed]), firstSeed: seed, letter, rank: rank + 1 });
        else {
          entry.seeds.add(seed);
          if (rank + 1 < entry.rank) entry.rank = rank + 1;
        }
      });
    }
  }
  return phrases;
}

const median = (values) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

// Stage of one term from its counts of distinct phrases, one per collection
// (oldest first, current last). `firstSweep`, `sweep` are collection numbers.
export function searchLabStage({ counts, max, firstSweep, sweep, baselineReady }) {
  if (!baselineReady) return "baseline";
  const current = counts.at(-1) || 0;
  const previous = counts.length > 1 ? counts.at(-2) || 0 : 0;
  const before = median(counts.slice(0, -1));
  const firstSeenAfterBaseline = firstSweep > SEARCH_LAB_BASELINE_SWEEPS;
  if (firstSeenAfterBaseline && sweep - firstSweep < SEARCH_LAB_EMERGING_WINDOW && current >= 2) return "emerging";
  if (current >= 3 && current - previous >= 2 && current >= 1.5 * Math.max(1, before)) return "accelerating";
  if (max >= 4 && current >= 0.8 * max && current <= previous && max >= 1.5 * Math.max(1, before)) return "peak";
  if (max >= 4 && current <= 0.6 * max && current <= previous) return "fading";
  return "steady";
}

// Transparent sort key within a stage: new words first, then the increase
// in different phrases, then how many different starts lead to it.
export function searchLabScore({ isNew, delta, seeds, count }) {
  return (isNew ? 3 : 0) + Math.max(0, delta) + 0.5 * seeds + Math.log2(1 + count);
}

// The index is stored compactly (one string per entry): the store refuses
// values with more than 200,000 JSON nodes.
// term: "first,last,max,count count …"   phrase: "first:last"
export function packTerm({ f, l, m, c }) {
  return `${f},${l},${m},${c.join(" ")}`;
}

export function unpackTerm(value) {
  if (typeof value !== "string") return null;
  const [f, l, m, c = ""] = value.split(",");
  const entry = { f: Number(f), l: Number(l), m: Number(m), c: c ? c.split(" ").map(Number) : [] };
  return [entry.f, entry.l, entry.m].every(Number.isSafeInteger) && entry.c.every(Number.isSafeInteger) ? entry : null;
}

function capIndex(index, max, freshness) {
  const keys = Object.keys(index);
  if (keys.length <= max) return;
  keys.map((key) => [key, freshness(index[key])]).sort((a, b) => a[1] - b[1])
    .slice(0, keys.length - max).forEach(([key]) => { delete index[key]; });
}

function unpackPhrase(value) {
  if (typeof value !== "string") return null;
  const parts = value.split(":").map(Number);
  return parts.length === 2 && parts.every(Number.isSafeInteger) ? parts : null;
}

export function emptySearchLabIndex() {
  return { schemaVersion: SEARCH_LAB_SCHEMA_VERSION, sweep: 0, sweeps: [], terms: {}, phrases: {} };
}

// Updates the index with one collection and returns the two snapshots the
// website shows. Never throws on odd input; failed requests are just absent.
// index.terms[term] = packTerm({ f: first sweep, l: last sweep, c: [counts], m: max })
// index.phrases[phrase] = "first sweep:last sweep"
export function analyseSearchLabSweep(results, index = emptySearchLabIndex(), { now = new Date(), slot = null, requested = 0, failedTags = [] } = {}) {
  const sweep = (index.sweep || 0) + 1;
  const previousSweeps = index.sweeps?.length || 0;
  const baselineReady = previousSweeps >= SEARCH_LAB_BASELINE_SWEEPS;
  const phrases = collectSearchLabPhrases(results);
  const collectedAt = now.toISOString();

  // Phrases: new = first seen in the last 24 hours (4 collections), and
  // after the baseline, when "first seen" starts to mean something.
  const phraseIndex = { ...(index.phrases || {}) };
  const newPhrases = new Set();
  for (const phrase of phrases.keys()) {
    const known = unpackPhrase(phraseIndex[phrase]);
    const first = known ? known[0] : sweep;
    phraseIndex[phrase] = `${first}:${sweep}`;
    if (baselineReady && first > SEARCH_LAB_BASELINE_SWEEPS && sweep - first < SEARCH_LAB_EMERGING_WINDOW) newPhrases.add(phrase);
  }
  for (const [phrase, value] of Object.entries(phraseIndex)) {
    const known = unpackPhrase(value);
    if (!known || sweep - known[1] >= SEARCH_LAB_PHRASE_RETENTION_SWEEPS) delete phraseIndex[phrase];
  }
  capIndex(phraseIndex, SEARCH_LAB_MAX_INDEXED_PHRASES, (value) => unpackPhrase(value)?.[1] ?? 0);

  // Terms: distinct phrases and distinct starts per term.
  const termPhrases = new Map();
  for (const entry of phrases.values()) {
    for (const term of phraseTerms(entry.phrase)) {
      let value = termPhrases.get(term);
      if (!value) termPhrases.set(term, value = { phrases: [], seeds: new Set() });
      value.phrases.push(entry);
      entry.seeds.forEach((seed) => value.seeds.add(seed));
    }
  }
  // A two-word name replaces its single words when it carries most of them;
  // a rare two-word combination is left to its single words.
  // Two-word combinations seen in a single phrase are not tracked at all.
  // Hidden terms stay in the index (so "first seen" stays true) but are not
  // shown.
  const singles = new Map([...termPhrases].filter(([term]) => !term.includes(" ")).map(([term, value]) => [term, value.phrases.length]));
  const covered = new Set();
  for (const [term, value] of [...termPhrases]) {
    if (!term.includes(" ")) continue;
    const count = value.phrases.length;
    if (count < 2) { termPhrases.delete(term); continue; }
    const parts = term.split(" ");
    if (count < 0.5 * Math.min(...parts.map((part) => singles.get(part) || count))) { covered.add(term); continue; }
    parts.forEach((part) => { if (count >= 0.8 * (singles.get(part) || Infinity)) covered.add(part); });
  }

  const termIndex = { ...(index.terms || {}) };
  const rows = [];
  for (const [term, value] of termPhrases) {
    const count = value.phrases.length;
    const known = unpackTerm(termIndex[term]);
    const counts = [...(known?.c || [])];
    // Collections where the term was absent count as zero.
    const missed = known ? Math.max(0, sweep - known.l - 1) : 0;
    for (let index = 0; index < Math.min(missed, SEARCH_LAB_SERIES_LENGTH); index++) counts.push(0);
    counts.push(count);
    const series = counts.slice(-SEARCH_LAB_SERIES_LENGTH);
    const entry = { f: known?.f ?? sweep, l: sweep, c: series, m: Math.max(known?.m || 0, count) };
    termIndex[term] = packTerm(entry);
    if (covered.has(term) || count < 2) continue;
    const previous = series.length > 1 ? series.at(-2) : 0;
    const stage = searchLabStage({ counts: series, max: entry.m, firstSweep: entry.f, sweep, baselineReady });
    const isNew = stage === "emerging";
    const sorted = value.phrases.sort((a, b) => (newPhrases.has(b.phrase) - newPhrases.has(a.phrase)) || a.rank - b.rank || a.phrase.localeCompare(b.phrase));
    rows.push({ term, stage, count, previous: series.length > 1 ? previous : null, delta: series.length > 1 ? count - previous : null,
      seeds: value.seeds.size, firstSeenSweep: entry.f, firstSeenAt: null, max: entry.m, series,
      score: Math.round(searchLabScore({ isNew, delta: series.length > 1 ? count - previous : 0, seeds: value.seeds.size, count }) * 100) / 100,
      phrases: sorted.slice(0, SEARCH_LAB_MAX_PHRASES_PER_TERM).map(({ phrase }) => ({ phrase, isNew: newPhrases.has(phrase) })),
      newPhrases: sorted.filter(({ phrase }) => newPhrases.has(phrase)).length });
  }
  // Absent terms: a zero is recorded the next time they appear (see above);
  // old ones leave the index.
  for (const [term, value] of Object.entries(termIndex)) {
    const entry = unpackTerm(value);
    if (!entry || sweep - entry.l >= (entry.m <= 1 ? SEARCH_LAB_RARE_TOKEN_RETENTION_SWEEPS : SEARCH_LAB_TOKEN_RETENTION_SWEEPS)) delete termIndex[term];
  }
  capIndex(termIndex, SEARCH_LAB_MAX_INDEXED_TERMS, (value) => { const entry = unpackTerm(value); return entry ? entry.l + Math.min(entry.m, 50) / 100 : 0; });

  const sweeps = [...(index.sweeps || []), { n: sweep, at: collectedAt, slot }].slice(-SEARCH_LAB_TOKEN_RETENTION_SWEEPS);
  const sweepTimes = new Map(sweeps.map(({ n, at }) => [n, at]));
  rows.forEach((row) => { row.firstSeenAt = sweepTimes.get(row.firstSeenSweep) || null; });

  rows.sort((a, b) => STAGE_ORDER.get(a.stage) - STAGE_ORDER.get(b.stage) || b.score - a.score || b.count - a.count || a.term.localeCompare(b.term));
  const moving = rows.filter(({ stage }) => stage !== "steady" && stage !== "baseline").slice(0, SEARCH_LAB_MAX_MOVING_TERMS);
  const resting = rows.filter(({ stage }) => stage === "steady" || stage === "baseline")
    .sort((a, b) => b.count - a.count || b.seeds - a.seeds || a.term.localeCompare(b.term)).slice(0, SEARCH_LAB_MAX_STEADY_TERMS);

  const coverage = { location: SEARCH_LAB_LOCATION.name, language: SEARCH_LAB_LANGUAGE, seeds: SEARCH_LAB_SEEDS.length,
    letters: SEARCH_LAB_LETTERS.length, requested: requested || SEARCH_LAB_SEEDS.length * SEARCH_LAB_LETTERS.length,
    failed: failedTags.length };
  const base = { schemaVersion: SEARCH_LAB_SCHEMA_VERSION, collectedAt, slot, sweep, baselineReady,
    baselineRemaining: Math.max(0, SEARCH_LAB_BASELINE_SWEEPS - previousSweeps), coverage };

  const questions = { ...base, kind: "questions", groups: SEARCH_LAB_QUESTION_SEEDS.map((seed) => {
    const list = [...phrases.values()].filter((entry) => entry.firstSeed === seed)
      .sort((a, b) => (newPhrases.has(b.phrase) - newPhrases.has(a.phrase)) || SEARCH_LAB_LETTERS.indexOf(a.letter) - SEARCH_LAB_LETTERS.indexOf(b.letter) || a.rank - b.rank);
    const failed = failedTags.filter((tag) => tag.startsWith(`${seed}|`)).length;
    return { seed, failed, phrases: list.map(({ phrase }) => ({ phrase, isNew: newPhrases.has(phrase) })) };
  }), phrases: phrases.size, newPhrases: newPhrases.size };

  const emerging = { ...base, kind: "emerging", stages: SEARCH_LAB_STAGES,
    terms: [...moving, ...resting], totals: { phrases: phrases.size, terms: rows.length,
      byStage: Object.fromEntries(SEARCH_LAB_STAGES.map(({ id }) => [id, rows.filter((row) => row.stage === id).length])) },
    confirmation: { status: "none", requested: 0, terms: [] } };

  const nextIndex = { schemaVersion: SEARCH_LAB_SCHEMA_VERSION, sweep, sweeps, terms: termIndex, phrases: phraseIndex };
  return { questions, emerging, index: nextIndex };
}

// Terms that get a 7-day Google Trends curve: moving ones first, by score.
export function searchLabConfirmCandidates(emerging, count = SEARCH_LAB_CONFIRM_COUNT) {
  const order = ["emerging", "accelerating", "peak", "baseline", "steady", "fading"];
  return [...(emerging?.terms || [])]
    .filter(({ term }) => term.length <= 80)
    .sort((a, b) => order.indexOf(a.stage) - order.indexOf(b.stage) || b.score - a.score || b.count - a.count)
    .slice(0, count).map(({ term }) => term);
}

// A Google Trends "Interest over time" item (past 7 days, usually hourly) →
// a short summary and a compact curve (about 42 points of 4 hours).
export function summarizeTrendsCurve(item, { buckets = 42 } = {}) {
  const points = (Array.isArray(item?.data) ? item.data : [])
    .map((point) => ({ t: Number(point?.timestamp) * 1000, v: point?.missing_data ? null : Number(point?.values?.[0]) }))
    .filter(({ t, v }) => Number.isFinite(t) && (v === null || Number.isFinite(v)))
    .sort((a, b) => a.t - b.t);
  const known = points.filter(({ v }) => v !== null);
  if (!known.length || known.every(({ v }) => v === 0)) return { status: "too-small", label: "Too small for Google Trends", curve: [] };
  const end = known.at(-1).t;
  const avg = (list) => list.length ? list.reduce((sum, { v }) => sum + v, 0) / list.length : 0;
  const last24 = known.filter(({ t }) => t > end - 24 * 3600e3);
  const prior = known.filter(({ t }) => t <= end - 24 * 3600e3);
  const last6 = known.filter(({ t }) => t > end - 6 * 3600e3);
  const peak = known.reduce((best, point) => point.v > best.v ? point : best, known[0]);
  const a24 = avg(last24), aPrior = avg(prior), a6 = avg(last6);
  let status = "steady";
  if (prior.length && aPrior < 3 && a24 >= 10) status = "new";
  else if (a24 >= 2 * Math.max(1, aPrior) && a6 >= a24) status = "rising";
  else if (peak.t > end - 48 * 3600e3 && a6 <= 0.6 * peak.v) status = "past-peak";
  else if (prior.length && a24 <= 0.7 * aPrior) status = "falling";
  const labels = { new: "New this week", rising: "Rising", "past-peak": "Past its peak", falling: "Falling", steady: "Steady" };
  const start = points[0].t;
  const width = Math.max(1, (end - start) / buckets);
  const curve = Array.from({ length: buckets }, (_, index) => {
    const slice = known.filter(({ t }) => t >= start + index * width && (index === buckets - 1 ? t <= end : t < start + (index + 1) * width));
    return slice.length ? Math.round(avg(slice)) : null;
  });
  return { status, label: labels[status], last24: Math.round(a24), previous: Math.round(aPrior), curve };
}

export function searchLabExploreUrl(term) {
  const params = new URLSearchParams({ hl: "en", geo: SEARCH_LAB_LOCATION.geo, q: term, date: "now 7-d" });
  return `https://trends.google.com/trends/explore?${params}`;
}

export function searchLabGoogleUrl(phrase) {
  return `https://www.google.com/search?${new URLSearchParams({ q: phrase })}`;
}

export function validateSearchLabSnapshot(snapshot, kind) {
  const problems = [];
  if (!snapshot || typeof snapshot !== "object") return ["not an object"];
  if (snapshot.schemaVersion !== SEARCH_LAB_SCHEMA_VERSION) problems.push("schemaVersion");
  if (snapshot.kind !== kind) problems.push("kind");
  if (!Number.isFinite(Date.parse(snapshot.collectedAt))) problems.push("collectedAt");
  if (kind === "questions" && !(Array.isArray(snapshot.groups) && snapshot.groups.every((group) => typeof group?.seed === "string" && Array.isArray(group.phrases)
    && group.phrases.every((entry) => typeof entry?.phrase === "string")))) problems.push("groups");
  if (kind === "emerging" && !(Array.isArray(snapshot.terms) && snapshot.terms.every((row) => typeof row?.term === "string"
    && STAGE_ORDER.has(row.stage) && Number.isFinite(row.count) && Array.isArray(row.phrases)))) problems.push("terms");
  return problems;
}
