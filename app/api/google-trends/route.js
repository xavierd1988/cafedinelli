import { throwIfPersistentStorage } from "../../../lib/storagePolicy.js";
import { GOOGLE_TRENDS_AREAS, googleTrendsSource } from "../../../lib/googleTrends.js";
import { createGoogleTrendsCollector } from "../../../lib/googleTrendsSource.js";
import { getTrialAreaSnapshot } from "../../../lib/trendsTrial.js";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const collector = createGoogleTrendsCollector();

export async function GET(request) {
  const area = new URL(request?.url || "https://www.dinelliscafe.com/api/google-trends").searchParams.get("area") || "us";
  const location = GOOGLE_TRENDS_AREAS.find(({ id }) => id === area);
  if (!location) return Response.json({ error: "Unknown Google Trends area." }, { status: 400 });
  if (location.trendingSupported === false) return Response.json({ area, label: location.label, geo: location.geo,
    trendingSupported: false, error: location.unavailableMessage, sourceUrl: location.sourceUrl }, {
    status: 501, headers: { "Cache-Control": "public, max-age=0, s-maxage=3600" }
  });
  try {
    // Trial readers share the scheduled snapshot, including the final clearly
    // dated collection. Opening more tabs never creates more trial collections.
    const trial = await getTrialAreaSnapshot(area).catch((error) => { throwIfPersistentStorage(error); return null; });
    if (trial?.result && ["active", "completed"].includes(trial.trial?.status)) {
      return Response.json(trial.result, { headers: { "Cache-Control": "public, max-age=0, s-maxage=30" } });
    }
    const cached = await collector.getArea(area);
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
