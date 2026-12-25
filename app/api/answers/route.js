import { getAnswerStatus } from "../../../lib/answerPages.js";

export const dynamic = "force-dynamic";

// Public counters only: read by the marketing dashboard.
export async function GET() {
  try {
    return Response.json(await getAnswerStatus(), { headers: { "Cache-Control": "public, max-age=0, s-maxage=60" } });
  } catch {
    return Response.json({ error: "Status temporarily unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
