import { runAnswerPages } from "../../../../lib/answerPages.js";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Called every thirty minutes by Vercel Cron; publishes at most one page.
export async function GET(request) {
  const headers = { "Cache-Control": "no-store" };
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ error: "unauthorized" }, { status: 401, headers });
  }
  try {
    return Response.json(await runAnswerPages(), { headers });
  } catch {
    return Response.json({ error: "Answer pages temporarily unavailable" }, { status: 503, headers });
  }
}
