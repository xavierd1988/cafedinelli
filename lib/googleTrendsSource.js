import {
  GOOGLE_TRENDS_AREAS, INTERNATIONAL_COUNTRIES, googleTrendsSource,
  parseGoogleTrendsHtml, aggregateInternationalTrends, internationalCoverage,
  sufficientInternationalCoverage, groupGoogleTrends, annotateTrendZones
} from "./googleTrends.js";

const CACHE_MS = 10 * 60 * 1000;

// An instance owns its cache and a global four-request limit. The trial uses a
// new instance for each slot, so every recorded snapshot is actually collected.
export function createGoogleTrendsCollector({ onFetch, signal, deadlineAt } = {}) {
  const countries = new Map();
  const countryRequests = new Map();
  const areas = new Map();
  const areaRequests = new Map();
  let active = 0;
  const queue = [];
  async function limited(work) {
    if (active >= 4) await new Promise((resolve) => queue.push(resolve));
    else active++;
    try { return await work(); }
    finally {
      const next = queue.shift();
      if (next) next();
      else active--;
    }
  }
  function checkDeadline() {
    signal?.throwIfAborted();
    const deadline = typeof deadlineAt === "string" ? Date.parse(deadlineAt) : Number(deadlineAt);
    if (deadline && Date.now() >= deadline) throw new Error("Collection deadline reached");
  }
  async function collectCountry(geo) {
    const previous = countries.get(geo);
    if (previous?.expiresAt > Date.now()) return previous;
    if (!countryRequests.has(geo)) {
      const request = limited(async () => {
        checkDeadline();
        const began = Date.now();
        let status = 0;
        let responseBytes = 0;
        let ok = false;
        try {
          const timeout = AbortSignal.timeout(7000);
          const response = await fetch(googleTrendsSource(geo), {
            cache: "no-store", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
            headers: { Accept: "text/html", "Accept-Language": "en-US,en;q=0.9" }
          });
          status = response.status;
          const body = await response.text();
          responseBytes = new TextEncoder().encode(body).byteLength;
          if (!response.ok) throw new Error(`Google Trends ${geo} HTTP ${status}`);
          const trends = parseGoogleTrendsHtml(body, geo);
          const value = { trends, collectedAt: new Date().toISOString(), expiresAt: Date.now() + CACHE_MS };
          countries.set(geo, value);
          ok = true;
          return value;
        } finally {
          onFetch?.({ source: "google-trends", geo, status, ok, responseBytes, durationMs: Date.now() - began });
        }
      }).finally(() => countryRequests.delete(geo));
      countryRequests.set(geo, request);
    }
    return countryRequests.get(geo);
  }
  async function collectArea(location) {
    if (location.geo) {
      const source = await collectCountry(location.geo);
      return { result: groupGoogleTrends(source.trends, source.collectedAt, { area: location.id }), expiresAt: source.expiresAt };
    }
    const settled = await Promise.allSettled(INTERNATIONAL_COUNTRIES.map(async (country) => ({
      country, ...await collectCountry(country.geo)
    })));
    const results = settled.filter(({ status }) => status === "fulfilled").map(({ value }) => value);
    const coverage = internationalCoverage(results.map(({ country }) => country.geo));
    if (!sufficientInternationalCoverage(coverage)) {
      const error = new Error("International coverage is insufficient: at least 12 countries across three regions are required");
      error.coverage = coverage;
      throw error;
    }
    const collectedAt = results.map(({ collectedAt }) => collectedAt).sort()[0];
    const expiresAt = Math.min(...results.map(({ expiresAt }) => expiresAt), Date.now() + (coverage.complete ? CACHE_MS : 60000));
    return { result: groupGoogleTrends(aggregateInternationalTrends(results), collectedAt, { area: location.id, coverage }), expiresAt };
  }
  async function getArea(area) {
    const location = GOOGLE_TRENDS_AREAS.find(({ id }) => id === area);
    if (!location) throw new Error("Unknown Google Trends area");
    if (location.trendingSupported === false) throw new Error(location.unavailableMessage);
    if (!areas.get(area) || areas.get(area).expiresAt <= Date.now()) {
      if (!areaRequests.has(area)) {
        areaRequests.set(area, collectArea(location).then((value) => { areas.set(area, value); })
          .finally(() => areaRequests.delete(area)));
      }
      await areaRequests.get(area);
    }
    return areas.get(area);
  }
  return { getArea };
}

export async function collectGoogleTrendsSnapshots(options = {}) {
  const collector = createGoogleTrendsCollector(options);
  const entries = await Promise.all(GOOGLE_TRENDS_AREAS.filter(({ trendingSupported }) => trendingSupported !== false).map(async ({ id }) => {
    try { return [id, await collector.getArea(id)]; }
    catch (error) { return [id, { error: error.message, coverage: error.coverage }]; }
  }));
  // Every area is collected together, so each trend can say in which other
  // areas the same search is trending ("In 3/4 zones").
  const collected = Object.fromEntries(entries);
  const zoned = annotateTrendZones(Object.fromEntries(entries.filter(([, entry]) => entry?.result).map(([id, entry]) => [id, entry.result])));
  for (const [id, result] of Object.entries(zoned)) collected[id] = { ...collected[id], result };
  return collected;
}
