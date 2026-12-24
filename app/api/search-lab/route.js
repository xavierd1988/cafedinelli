import { getSearchLabSnapshot, getSearchLabStatus, isSearchLabFresh } from "../../../lib/searchLabSchedule.js";

export const dynamic = "force-dynamic";

// The Search lab's latest data for the website: ?view=questions or
// ?view=emerging, or { snapshot: null } before the first collection.
// ?view=fresh says whether that data is recent enough to be shown.
// ?status=1 reports the collections without their data.
export async function GET(request) {
  const noStore = { "Cache-Control": "no-store" };
  try {
    const params = new URL(request.url).searchParams;
    if (params.get("status") === "1") return Response.json(await getSearchLabStatus(), { headers: noStore });
    const view = params.get("view");
    if (view === "fresh") return Response.json({ fresh: await isSearchLabFresh() },
      { headers: { "Cache-Control": "public, s-maxage=300, stale-while-revalidate=900" } });
    if (view !== "questions" && view !== "emerging") return Response.json({ error: "invalid view" }, { status: 400, headers: noStore });
    return Response.json({ snapshot: await getSearchLabSnapshot(view) },
      { headers: { "Cache-Control": "public, s-maxage=300, stale-while-revalidate=900" } });
  } catch {
    return Response.json({ error: "Search lab temporarily unavailable" }, { status: 503, headers: noStore });
  }
}
