import {
  GOOGLE_TRENDS_AREAS, INTERNATIONAL_COUNTRIES, googleTrendsSource,
  parseGoogleTrendsHtml, aggregateInternationalTrends, internationalCoverage,
  sufficientInternationalCoverage, groupGoogleTrends
} from "../../../lib/googleTrends.js";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const CACHE_MS = 10 * 60 * 1000;
const countries = new Map();
const countryRequests = new Map();
const areas = new Map();
const areaRequests = new Map();

async function collectCountry(geo) {
  const previous = countries.get(geo);
  if (previous?.expiresAt > Date.now()) return previous;
  if (!countryRequests.has(geo)) {
    const request = (async () => {
      const response = await fetch(googleTrendsSource(geo), {
        cache: "no-store", signal: AbortSignal.timeout(7000),
        headers: { "Accept": "text/html", "Accept-Language": "en-US,en;q=0.9" }
      });
      if (!response.ok) throw new Error(`Google Trends ${geo} HTTP ${response.status}`);
      const trends = parseGoogleTrendsHtml(await response.text(), geo);
      const value = { trends, collectedAt: new Date().toISOString(), expiresAt: Date.now() + CACHE_MS };
      countries.set(geo, value);
      return value;
    })().finally(() => countryRequests.delete(geo));
    countryRequests.set(geo, request);
  }
  return countryRequests.get(geo);
}

async function collectArea(location) {
  if (location.geo) {
    const source = await collectCountry(location.geo);
    return { result: groupGoogleTrends(source.trends, source.collectedAt, { area: location.id }), expiresAt: source.expiresAt };
  }

  // Bound parallel upstream work; country-level caching also serves US readers.
  const results = [];
  let next = 0;
  async function worker() {
    while (next < INTERNATIONAL_COUNTRIES.length) {
      const country = INTERNATIONAL_COUNTRIES[next++];
      try {
        const source = await collectCountry(country.geo);
        results.push({ country, ...source });
      } catch { /* Coverage below records failures; a later request retries. */ }
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  results.sort((a, b) => INTERNATIONAL_COUNTRIES.indexOf(a.country) - INTERNATIONAL_COUNTRIES.indexOf(b.country));
  const coverage = internationalCoverage(results.map(({ country }) => country.geo));
  if (!sufficientInternationalCoverage(coverage)) {
    const error = new Error("International coverage is insufficient: at least 12 countries across three regions are required");
    error.coverage = coverage;
    throw error;
  }
  // Report the oldest actual collection time, never a fresh label on old data.
  const collectedAt = results.map(({ collectedAt }) => collectedAt).sort()[0];
  const trends = aggregateInternationalTrends(results);
  const expiresAt = Math.min(...results.map(({ expiresAt }) => expiresAt), Date.now() + (coverage.complete ? CACHE_MS : 60000));
  return { result: groupGoogleTrends(trends, collectedAt, { area: location.id, coverage }), expiresAt };
}

export async function GET(request) {
  const area = new URL(request?.url || "https://www.dinelliscafe.com/api/google-trends").searchParams.get("area") || "us";
  const location = GOOGLE_TRENDS_AREAS.find(({ id }) => id === area);
  if (!location) return Response.json({ error: "Unknown area. Choose us, new-york or international." }, { status: 400 });
  try {
    if (!areas.get(area) || areas.get(area).expiresAt <= Date.now()) {
      if (!areaRequests.has(area)) {
        areaRequests.set(area, collectArea(location).then((value) => { areas.set(area, value); })
          .finally(() => areaRequests.delete(area)));
      }
      await areaRequests.get(area);
    }
    const cached = areas.get(area);
    const remainingSeconds = Math.max(0, Math.floor((cached.expiresAt - Date.now()) / 1000));
    return Response.json(cached.result, {
      headers: { "Cache-Control": `public, max-age=0, s-maxage=${remainingSeconds}, stale-while-revalidate=60` }
    });
  } catch (error) {
    console.warn("google-trends:", error?.message || "Source unavailable");
    return Response.json({ area, label: location.label,
      error: area === "international" ? "International trends are temporarily unavailable because country coverage is insufficient." : "Google Trends is temporarily unavailable",
      ...(error?.coverage ? { coverage: error.coverage } : {}),
      sourceUrl: location.geo ? googleTrendsSource(location.geo) : "https://trends.google.com/trending" }, {
      status: 503, headers: { "Cache-Control": "no-store" }
    });
  }
}
