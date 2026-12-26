// What real visitors said at the bar over the last 24 hours. Who is seated right
// now is another matter (lib/seatStore.js, two minutes): a message here says
// nothing about its author still being around. The café's own characters are
// never in it, as what they say is not stored.
export const TALK_MS = 24 * 3600_000;

export function talkOf(payload, now = Date.now()) {
  return (payload?.regulars?.recent || [])
    .filter((entry) => entry?.message && Number.isFinite(entry.timestamp) && now - entry.timestamp < TALK_MS)
    .sort((a, b) => b.timestamp - a.timestamp);
}

// "just now", "12 min ago", then the time on the reader's own clock.
export function saidWhen(timestamp, now = Date.now(), timeZone) {
  const minutes = Math.floor((now - timestamp) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone }).format(timestamp);
  const day = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone });
  return day.format(timestamp) === day.format(now) ? time : `yesterday, ${time}`;
}

// The visitor's own last message, kept for this tab, to know when another
// person answers: the first message by someone else within ten minutes.
const MINE_KEY = "cafe-my-last-message";
const ANSWER_MS = 10 * 60_000;

export function rememberMine(entry) {
  if (!entry?.authorId || !Number.isFinite(entry.timestamp)) return;
  try { window.sessionStorage.setItem(MINE_KEY, JSON.stringify({ authorId: entry.authorId, timestamp: entry.timestamp })); } catch {}
}

export function answerTo(mine, talk) {
  if (!mine?.authorId) return null;
  return talk.filter((entry) => entry.authorId && entry.authorId !== mine.authorId
    && entry.timestamp > mine.timestamp && entry.timestamp - mine.timestamp < ANSWER_MS).at(-1) || null;
}

// The answer to this tab's last message, told once, or null.
export function takeAnswer(talk) {
  try {
    const mine = JSON.parse(window.sessionStorage.getItem(MINE_KEY) || "null");
    const answer = answerTo(mine, talk);
    if (!answer) return null;
    window.sessionStorage.removeItem(MINE_KEY);
    return { seconds: Math.round((answer.timestamp - mine.timestamp) / 1000) };
  } catch { return null; }
}
