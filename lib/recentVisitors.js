import { createHmac } from "node:crypto";
import { coffeeConfig } from "./coffeePass.js";
import { connectionOf } from "./coffeeConnection.js";
import { getRedis } from "./redis.js";
import { throwIfPersistentStorage } from "./storagePolicy.js";

// "Online recently" on the To Go Counter: everyone who was online over the
// last 7 days, today included. Each visitor counts once a day, the way Vercel
// Analytics counts them, so someone back three days in a row counts three
// times. Only real visits: no floor and no made-up number.
// Only a keyed hash of the connection is kept (never the address), different
// each day, and it is deleted once its day is out of the 7.
const KEY = "cafe:visitors:recent";
const DAY_MS = 24 * 3600_000;
export const RECENT_DAYS = 7;

// The café kept no history before this counter. These are the visitors that
// Vercel Analytics measured on those days (read on 2026-12-24). They leave the
// count by themselves, one day at a time, and are all gone on 2026-12-31.
// The counter started during 24 December. Vercel had measured 24 visitors by
// then, and 2 of them were still around and got recorded here too: 22 are left,
// so that everyone recorded since adds one.
export const MEASURED_BEFORE = Object.freeze({
  "2026-12-18": 2,
  "2026-12-19": 3,
  "2026-12-20": 1,
  "2026-12-21": 2,
  "2026-12-22": 14,
  "2026-12-23": 28,
  "2026-12-24": 22
});

// Days are UTC, as in Vercel Analytics.
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const firstDayStart = (now) => Math.floor(now / DAY_MS) * DAY_MS - (RECENT_DAYS - 1) * DAY_MS;

export async function recordRecentVisitor(ip, { store, secret, now = Date.now() } = {}) {
  const connection = connectionOf(ip);
  const key = secret ?? coffeeConfig().stripeKey;
  if (!connection || !key) return false;
  const day = dayOf(now);
  const visitor = createHmac("sha256", key).update(`visitor:${day}:${connection}`).digest("base64url").slice(0, 22);
  try {
    await (store ?? getRedis()).zadd(KEY, { score: now, member: `${day}:${visitor}` });
    return true;
  } catch (error) {
    throwIfPersistentStorage(error);
    return false;
  }
}

export async function countRecentVisitors({ store, now = Date.now(), measured = MEASURED_BEFORE } = {}) {
  const db = store ?? getRedis();
  const start = firstDayStart(now);
  await db.zremrangebyscore(KEY, 0, start - 1);
  const seen = {};
  for (const member of await db.zrange(KEY, 0, -1)) {
    const day = String(member).slice(0, 10);
    seen[day] = (seen[day] || 0) + 1;
  }
  let total = 0;
  for (let i = 0; i < RECENT_DAYS; i += 1) {
    const day = dayOf(start + i * DAY_MS);
    total += (seen[day] || 0) + (measured[day] || 0);
  }
  return total;
}

// The live state is rebuilt about once a second: read the week at most every
// 20 seconds per server instead.
const CACHE_MS = 20_000;
let cached = null;
export async function getRecentVisitors(now = Date.now()) {
  if (cached && now >= cached.at && now - cached.at < CACHE_MS) return cached.count;
  const count = await countRecentVisitors({ now });
  cached = { at: now, count };
  return count;
}
