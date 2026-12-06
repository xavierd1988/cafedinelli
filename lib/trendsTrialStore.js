import { randomUUID } from "node:crypto";
import { getRedis } from "./redis.js";
import { GOOGLE_TRENDS_AREAS } from "./googleTrends.js";

export const TRIAL_DURATION_MS = 24 * 60 * 60 * 1000;
export const TRIAL_INTERVAL_MS = 10 * 60 * 1000;
export const TRIAL_HISTORY_MS = 3 * 24 * 60 * 60 * 1000;
export const CONTINUOUS_HISTORY_DAYS = 7;
export const CONTINUOUS_HISTORY_MS = CONTINUOUS_HISTORY_DAYS * 24 * 60 * 60 * 1000;
export const CONTINUOUS_HISTORY_SLOTS = CONTINUOUS_HISTORY_MS / TRIAL_INTERVAL_MS;
export const TRIAL_AREAS = GOOGLE_TRENDS_AREAS.filter((area) => area.trendingSupported !== false).map(({ id }) => id);
const PREFIX = "cafe:trends-trial:v1";
const LOCK_MS = 120_000;
// cafe.redis_command('mget') appends each value to its result one key at a
// time, so its cost grows with the square of the key count: measured on the
// real SQL, 870 report records took 9.5 s in one call and 0.05 s per page of
// 48. In production one call exceeded the ten-second statement limit, so
// report reads use short pages with bounded parallelism.
export const REPORT_PAGE_SIZE = 48;
const REPORT_PAGE_CONCURRENCY = 3;
export const REPORT_MAX_HOURS = CONTINUOUS_HISTORY_DAYS * 24;

function decode(value) {
  return typeof value === "string" ? JSON.parse(value) : value;
}

function compactRecord(record) {
  return {
    slot: record.slot, status: record.status, outcome: record.outcome || null,
    scheduledAt: record.scheduledAt, startedAt: record.startedAt, finishedAt: record.finishedAt || null,
    metrics: record.metrics || null, sources: record.sources || null, errors: record.errors || [],
    newsSummary: record.newsSummary || null,
    areas: Object.fromEntries(Object.entries(record.snapshots || {}).map(([area, snapshot]) => [area, {
      collectedAt: snapshot.collectedAt, comparedCollectedAt: snapshot.comparedCollectedAt,
      comparisonComparable: snapshot.comparisonComparable, comparisonReason: snapshot.comparisonReason,
      categories: snapshot.categories.map((category) => {
        const changes = { up: 0, down: 0, new: 0, stable: 0, baseline: 0, not_comparable: 0, out: category.out.length };
        for (const row of category.rankings) changes[row.change]++;
        return { id: category.id, count: category.rankings.length, changes };
      })
    }]))
  };
}

// Bounded trials retain their fixed deadline. Continuous metadata and latest
// snapshots are durable; per-bucket history expires on a seven-day rolling window.
export function createTrendsTrialStore({ redis, now = Date.now } = {}) {
  const client = () => redis || getRedis();
  const key = (suffix) => `${PREFIX}:${suffix}`;
  const ttl = (trial) => Math.max(1, Math.ceil(((trial.mode === "continuous" ? now() + CONTINUOUS_HISTORY_MS : trial.endsAt + TRIAL_HISTORY_MS) - now()) / 1000));
  const trialKey = key("current");
  const summaryKey = (trial) => key(`${trial.id}:summary`);
  const latestKey = (trial, area) => key(`${trial.id}:latest:${area}`);
  const slotKey = (trial, slot) => key(`${trial.id}:slot:${slot}`);
  const reportKey = (trial, slot) => key(`${trial.id}:report:${slot}`);
  const lockKey = key("collection-lock");

  return {
    async read(area) {
      const trial = decode(await client().get(trialKey));
      if (!trial) return { trial: null, summary: null, latest: {} };
      const areas = area ? [area] : TRIAL_AREAS;
      const values = await client().mget(summaryKey(trial), ...areas.map((id) => latestKey(trial, id)));
      return {
        trial,
        summary: decode(values[0]),
        latest: Object.fromEntries(areas.map((id, index) => [id, decode(values[index + 1]) || null]))
      };
    },
    async start(trial, summary) {
      const saved = await client().eval(`
        if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
        redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[3])
        redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3])
        return 1
      `, [trialKey, summaryKey(trial)], [JSON.stringify(trial), JSON.stringify(summary), ttl(trial)]);
      return Number(saved) === 1;
    },
    async activateContinuous(trial, summary, token) {
      const existing = decode(await client().get(trialKey));
      const migrating = existing && existing.mode !== "continuous";
      const firstBucket = Math.floor(trial.startedAt / TRIAL_INTERVAL_MS);
      const legacySlots = migrating ? Array.from({ length: 144 }, (_, slot) => slot) : [];
      const saved = await client().eval(`
        if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
        local current = redis.call('GET', KEYS[2])
        if current and cjson.decode(current).id ~= cjson.decode(ARGV[2]).id then return 0 end
        redis.call('SET', KEYS[2], ARGV[2])
        if redis.call('EXISTS', KEYS[3]) == 0 then redis.call('SET', KEYS[3], ARGV[3]) else redis.call('PERSIST', KEYS[3]) end
        local areaCount = tonumber(ARGV[4])
        for i = 4, 3 + areaCount do redis.call('PERSIST', KEYS[i]) end
        local deadlines = cjson.decode(ARGV[5])
        for i, deadline in ipairs(deadlines) do
          redis.call('EXPIREAT', KEYS[2 + areaCount + i * 2], deadline)
          redis.call('EXPIREAT', KEYS[3 + areaCount + i * 2], deadline)
        end
        return 1
      `, [lockKey, trialKey, summaryKey(trial), ...TRIAL_AREAS.map((area) => latestKey(trial, area)),
        ...legacySlots.flatMap((slot) => [slotKey(trial, slot), reportKey(trial, slot)])],
      [token, JSON.stringify(trial), JSON.stringify(summary), TRIAL_AREAS.length,
        JSON.stringify(legacySlots.map((slot) => Math.ceil(((firstBucket + slot + 1) * TRIAL_INTERVAL_MS + CONTINUOUS_HISTORY_MS) / 1000)))]);
      return Number(saved) === 1;
    },
    async acquireLock() {
      const token = randomUUID();
      const saved = await client().set(lockKey, token, { nx: true, px: LOCK_MS });
      return saved ? token : null;
    },
    async releaseLock(token) {
      await client().eval(`
        if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
        return 0
      `, [lockKey], [token]);
    },
    async getSlot(trial, slot) {
      return decode(await client().get(slotKey(trial, slot)));
    },
    async readReport(trial, { hours } = {}) {
      const last = Math.max(0, Math.floor(now() / TRIAL_INTERVAL_MS) - Math.floor(trial.startedAt / TRIAL_INTERVAL_MS));
      const continuous = trial.mode === "continuous";
      const windowSlots = Number.isInteger(hours) && hours > 0
        ? Math.min(continuous ? CONTINUOUS_HISTORY_SLOTS : 144, Math.ceil(hours * 60 * 60 * 1000 / TRIAL_INTERVAL_MS)) : null;
      const end = continuous ? last : Math.min(last, 143);
      const count = continuous ? Math.min(windowSlots ?? CONTINUOUS_HISTORY_SLOTS, last + 1)
        : windowSlots ? Math.min(windowSlots, end + 1) : 144;
      const first = continuous || windowSlots ? end - count + 1 : 0;
      const keys = Array.from({ length: count }, (_, index) => reportKey(trial, first + index));
      const pages = [];
      for (let index = 0; index < keys.length; index += REPORT_PAGE_SIZE) pages.push(keys.slice(index, index + REPORT_PAGE_SIZE));
      const values = new Array(pages.length);
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(REPORT_PAGE_CONCURRENCY, pages.length) }, async () => {
        while (next < pages.length) {
          const page = next++;
          values[page] = await client().mget(...pages[page]);
        }
      }));
      return values.flat().map(decode).filter(Boolean);
    },
    async claimSlot(trial, slot, record, summary, token) {
      const saved = await client().eval(`
        if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
        if redis.call('EXISTS', KEYS[2]) == 1 then return 0 end
        redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[4])
        if ARGV[#ARGV] == 'continuous' then redis.call('SET', KEYS[3], ARGV[3]) else redis.call('SET', KEYS[3], ARGV[3], 'EX', ARGV[4]) end
        redis.call('SET', KEYS[4], ARGV[5], 'EX', ARGV[4])
        return 1
      `, [lockKey, slotKey(trial, slot), summaryKey(trial), reportKey(trial, slot)],
      [token, JSON.stringify(record), JSON.stringify(summary), ttl(trial), JSON.stringify(compactRecord(record)), trial.mode || "trial"]);
      return Number(saved) === 1;
    },
    async finishSlot(trial, slot, record, summary, snapshots, token) {
      const areas = Object.keys(snapshots).filter((area) => TRIAL_AREAS.includes(area));
      const saved = await client().eval(`
        if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
        local previous = redis.call('GET', KEYS[2])
        if not previous or cjson.decode(previous).status ~= 'running' then return 0 end
        redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[4])
        if ARGV[#ARGV] == 'continuous' then redis.call('SET', KEYS[3], ARGV[3]) else redis.call('SET', KEYS[3], ARGV[3], 'EX', ARGV[4]) end
        redis.call('SET', KEYS[4], ARGV[5], 'EX', ARGV[4])
        for i = 5, #KEYS do
          if ARGV[#ARGV] == 'continuous' then redis.call('SET', KEYS[i], ARGV[i + 1]) else redis.call('SET', KEYS[i], ARGV[i + 1], 'EX', ARGV[4]) end
        end
        return 1
      `, [lockKey, slotKey(trial, slot), summaryKey(trial), reportKey(trial, slot), ...areas.map((area) => latestKey(trial, area))],
      [token, JSON.stringify(trial.mode === "continuous" ? compactRecord(record) : record), JSON.stringify(summary), ttl(trial), JSON.stringify(compactRecord(record)), ...areas.map((area) => JSON.stringify(snapshots[area])), trial.mode || "trial"]);
      return Number(saved) === 1;
    }
  };
}

export const trendsTrialStore = createTrendsTrialStore();
