import { getRedis } from "./redis.js";
import { listAnswerPages, newYorkClock } from "./answerPages.js";

// How many people the search pages bring, and how long they stay. Totals only:
// no address, no cookie, no identifier, nothing that links two visits.
const PREFIX = "cafe:answers:v1:visits";
const DAILY_KEY = `${PREFIX}:daily`;
const eventsKey = (day) => `${PREFIX}:events:${day}`;
const MAX_EVENTS = 20_000;
const KEEP_DAYS = 400;
const MAX_SECONDS = 1800;
export const SITE_PAGE = "site"; // any page outside /why, counted only when a search engine sent the reader
const SOURCES = new Set(["google", "search", "other"]);
const BOT = /bot|crawl|spider|slurp|preview|headless|lighthouse|facebookexternalhit|monitor|curl|python|node/i;
const empty = () => ({ visits: 0, seconds: 0, overMinute: 0, entered: 0 });

export const isRobot = (userAgent) => !userAgent || BOT.test(userAgent);

export function cleanVisit(body) {
  if (!body || typeof body !== "object") return null;
  const { page, source, kind } = body;
  if (typeof page !== "string" || !/^[a-z0-9][a-z0-9-]{0,119}$/.test(page) || !SOURCES.has(source)) return null;
  if (page === SITE_PAGE && source === "other") return null;
  if (kind === "visit" || kind === "minute" || kind === "entered") return { p: page, s: source, k: kind };
  const seconds = Math.round(Number(body.seconds));
  return kind === "time" && seconds >= 1 && seconds <= MAX_SECONDS ? { p: page, s: source, k: "time", n: seconds } : null;
}

export async function recordVisit(body, { redis, now = Date.now } = {}) {
  const visit = cleanVisit(body);
  if (!visit) return false;
  const db = redis || getRedis();
  if (visit.p !== SITE_PAGE && visit.p !== "list" && !(await listAnswerPages({ redis: db })).some(({ slug }) => slug === visit.p)) return false;
  const key = eventsKey(newYorkClock(now()).day);
  await db.lpush(key, visit);
  await db.ltrim(key, 0, MAX_EVENTS - 1);
  return true;
}

// { page: { source: { visits, seconds, overMinute, entered } } }
export function foldEvents(events) {
  const pages = {};
  for (const { p, s, k, n } of events || []) {
    const cell = ((pages[p] ||= {})[s] ||= empty());
    if (k === "visit") cell.visits++;
    else if (k === "minute") cell.overMinute++;
    else if (k === "entered") cell.entered++;
    else if (k === "time") cell.seconds += n;
  }
  return pages;
}

const previousDay = (day) => new Date(Date.parse(`${day}T12:00:00Z`) - 24 * 3600_000).toISOString().slice(0, 10);

// Called by the cron: a finished day becomes one line of totals, its events go.
export async function closeVisitDays({ redis, now = Date.now } = {}) {
  const db = redis || getRedis();
  const daily = await db.get(DAILY_KEY) || {};
  let day = newYorkClock(now()).day;
  for (let i = 0; i < 7; i++) {
    day = previousDay(day);
    if (daily[day]) continue;
    const events = await db.lrange(eventsKey(day), 0, -1);
    if (!events?.length) continue;
    daily[day] = foldEvents(events);
    await db.set(DAILY_KEY, Object.fromEntries(Object.entries(daily).sort().slice(-KEEP_DAYS)));
    await db.del(eventsKey(day));
  }
}

export async function getVisits({ redis, now = Date.now, days = 28 } = {}) {
  const db = redis || getRedis();
  const { day } = newYorkClock(now());
  const [daily, first] = [await db.get(DAILY_KEY) || {}, new Date(Date.parse(`${day}T12:00:00Z`) - (days - 1) * 24 * 3600_000).toISOString().slice(0, 10)];
  const all = { ...daily };
  for (const open of [previousDay(day), day]) {
    if (!daily[open]) all[open] = foldEvents(await db.lrange(eventsKey(open), 0, -1));
  }
  return Object.entries(all).filter(([date, pages]) => date >= first && Object.keys(pages).length).sort()
    .map(([date, pages]) => ({ date, pages }));
}
