import { getLatestSearchDemand, getSearchDemandStatus } from "../../../lib/searchDemandSchedule.js";

export const dynamic = "force-dynamic";

const AREAS = new Set(["new-york", "california", "us", "international"]);

// The latest scheduled DataForSEO collection for the Trends desk, or
// { snapshot: null } before the first one (the page then shows the static
// 2026-12-05 file). ?area= keeps only that area's datasets (International
// also needs the United States one). ?status=1 reports the collections
// without their data.
export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    if (params.get("status") === "1") {
      return Response.json(await getSearchDemandStatus(), { headers: { "Cache-Control": "no-store" } });
    }
    const area = params.get("area");
    if (area !== null && !AREAS.has(area)) return Response.json({ error: "invalid area" }, { status: 400, headers: { "Cache-Control": "no-store" } });
    const latest = await getLatestSearchDemand();
    const snapshot = latest && area ? { ...latest, datasets: latest.datasets.filter((dataset) =>
      area === "international" ? dataset.area === "international" || dataset.area === "us" : dataset.area === area) } : latest;
    return Response.json({ snapshot },
      { headers: { "Cache-Control": "public, s-maxage=300, stale-while-revalidate=900" } });
  } catch {
    return Response.json({ error: "Search demand temporarily unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
