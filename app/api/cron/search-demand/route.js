import { runSearchDemand } from "../../../../lib/searchDemandSchedule.js";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Called every ten minutes by Vercel Cron. Posts a DataForSEO collection when
// one is due (see SEARCH_DEMAND_MODE) and collects finished tasks otherwise.
export async function GET(request) {
  const headers = { "Cache-Control": "no-store" };
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ error: "unauthorized" }, { status: 401, headers });
  }
  try {
    return Response.json(await runSearchDemand(), { headers });
  } catch {
    return Response.json({ error: "Search demand collection temporarily unavailable" }, { status: 503, headers });
  }
}

export const POST = GET;
