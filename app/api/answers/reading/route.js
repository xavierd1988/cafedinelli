import { getVisits, isRobot, recordVisit } from "../../../../lib/answerVisits.js";

export const dynamic = "force-dynamic";

const nothing = () => new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });

// Sent by components/ReadingMeter.jsx. Never tells the page whether it counted.
export async function POST(request) {
  try {
    if (request.headers.get("sec-fetch-site") === "cross-site" || isRobot(request.headers.get("user-agent"))) return nothing();
    const text = await request.text();
    if (text.length <= 400) await recordVisit(JSON.parse(text));
  } catch { /* a lost count must never disturb a reader */ }
  return nothing();
}

// Totals by day and page: read by the marketing dashboard.
export async function GET() {
  try {
    return Response.json({ days: await getVisits() }, { headers: { "Cache-Control": "public, max-age=0, s-maxage=60" } });
  } catch {
    return Response.json({ error: "Counts temporarily unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
