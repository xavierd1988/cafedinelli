import { randomUUID } from "node:crypto";
import { getRedis } from "./redis.js";
import { GOOGLE_TRENDS_AREAS } from "./googleTrends.js";

export const TRIAL_DURATION_MS = 24 * 60 * 60 * 1000;
export const TRIAL_INTERVAL_MS = 10 * 60 * 1000;
export const TRIAL_HISTORY_MS = 3 * 24 * 60 * 60 * 1000;
export const TRIAL_AREAS = GOOGLE_TRENDS_AREAS.filter((area) => area.trendingSupported !== false).map(({ id }) => id);
const PREFIX = "cafe:trends-trial:v1";
const LOCK_MS = 120_000;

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

// Metadata, the current summary, and snapshots expire at one fixed deadline.
// Reads never extend retention or restart the bounded experiment.
export function createTrendsTrialStore({ redis, now = Date.now } = {}) {
  const client = () => redis || getRedis();
  const key = (suffix) => `${PREFIX}:${suffix}`;
  const ttl = (trial) => Math.max(1, Math.ceil((trial.endsAt + TRIAL_HISTORY_MS - now()) / 1000));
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
    async readReport(trial) {
      const values = await client().mget(...Array.from({ length: 144 }, (_, slot) => reportKey(trial, slot)));
      return values.map(decode).filter(Boolean);
    },
    async claimSlot(trial, slot, record, summary, token) {
      const saved = await client().eval(`
        if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
        if redis.call('EXISTS', KEYS[2]) == 1 then return 0 end
        redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[4])
        redis.call('SET', KEYS[3], ARGV[3], 'EX', ARGV[4])
        redis.call('SET', KEYS[4], ARGV[5], 'EX', ARGV[4])
        return 1
      `, [lockKey, slotKey(trial, slot), summaryKey(trial), reportKey(trial, slot)],
      [token, JSON.stringify(record), JSON.stringify(summary), ttl(trial), JSON.stringify(compactRecord(record))]);
      return Number(saved) === 1;
    },
    async finishSlot(trial, slot, record, summary, snapshots, token) {
      const areas = Object.keys(snapshots).filter((area) => TRIAL_AREAS.includes(area));
      const saved = await client().eval(`
        if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
        local previous = redis.call('GET', KEYS[2])
        if not previous or cjson.decode(previous).status ~= 'running' then return 0 end
        redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[4])
        redis.call('SET', KEYS[3], ARGV[3], 'EX', ARGV[4])
        redis.call('SET', KEYS[4], ARGV[5], 'EX', ARGV[4])
        for i = 5, #KEYS do redis.call('SET', KEYS[i], ARGV[i + 1], 'EX', ARGV[4]) end
        return 1
      `, [lockKey, slotKey(trial, slot), summaryKey(trial), reportKey(trial, slot), ...areas.map((area) => latestKey(trial, area))],
      [token, JSON.stringify(record), JSON.stringify(summary), ttl(trial), JSON.stringify(compactRecord(record)), ...areas.map((area) => JSON.stringify(snapshots[area]))]);
      return Number(saved) === 1;
    }
  };
}

export const trendsTrialStore = createTrendsTrialStore();
