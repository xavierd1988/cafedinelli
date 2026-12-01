import { getNewsletterWidget } from "../../../lib/newsletterWidget.js";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const edition = await getNewsletterWidget();
    if (!edition) return Response.json({ error: "No published newsletter is available" }, { status: 404, headers: { "Cache-Control": "no-store" } });
    return Response.json(edition, { headers: { "Cache-Control": "public, max-age=0, s-maxage=60" } });
  } catch {
    return Response.json({ error: "Newsletter temporarily unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
