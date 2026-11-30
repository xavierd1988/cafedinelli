import { runNewsTrial, startNewsTrial } from "../../../../lib/trendsTrial.js";
import { collectGoogleTrendsSnapshots } from "../../../../lib/googleTrendsSource.js";
import { collectGoogleNewsFeeds } from "../../../../lib/googleNewsFeeds.js";
import { NEWS_TRIAL_CONFIG } from "../../../../lib/newsTrialConfig.js";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request) {
  const headers = { "Cache-Control": "no-store" };
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ error: "unauthorized" }, { status: 401, headers });
  }
  try {
    // Vercel invokes this on a fixed cadence. Only this short, explicit arming
    // window may create the one-off experiment; later calls cannot restart it.
    if (Date.now() < Date.parse(NEWS_TRIAL_CONFIG.armedUntil)) {
      await startNewsTrial({ idempotencyKey: NEWS_TRIAL_CONFIG.id });
    }
    const result = await runNewsTrial({
      collectSnapshots: collectGoogleTrendsSnapshots,
      collectNews: collectGoogleNewsFeeds
    });
    return Response.json(result, { headers });
  } catch {
    return Response.json({ error: "Trial collection temporarily unavailable" }, { status: 503, headers });
  }
}

export const POST = GET;
