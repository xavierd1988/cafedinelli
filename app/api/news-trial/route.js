import { getNewsTrialStatus, getNewsTrialReport, startNewsTrial } from "../../../lib/trendsTrial.js";
import { getTrialNewsFeeds } from "../../../lib/googleNewsFeeds.js";
import { NEWS_TRIAL_CONFIG } from "../../../lib/newsTrialConfig.js";
import { GOOGLE_TRENDS_AREAS } from "../../../lib/googleTrends.js";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
const headers = { "Cache-Control": "no-store" };

export async function GET(request) {
  const area = new URL(request.url).searchParams.get("area") || "us";
  if (!GOOGLE_TRENDS_AREAS.some(({ id }) => id === area)) {
    return Response.json({ error: "invalid area" }, { status: 400, headers });
  }
  try {
    if (new URL(request.url).searchParams.get("report") === "1") {
      return Response.json(await getNewsTrialReport(), { headers });
    }
    return Response.json(await getNewsTrialStatus({ area, getNewsFeeds: getTrialNewsFeeds }), { headers });
  } catch {
    return Response.json({ error: "Trial status temporarily unavailable" }, { status: 503, headers });
  }
}

export async function POST(request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ error: "unauthorized" }, { status: 401, headers });
  }
  if (!(Date.now() < Date.parse(NEWS_TRIAL_CONFIG.armedUntil))) {
    return Response.json({ error: "Trial activation window closed" }, { status: 409, headers });
  }
  try {
    return Response.json(await startNewsTrial({ idempotencyKey: NEWS_TRIAL_CONFIG.id }), { headers });
  } catch {
    return Response.json({ error: "Trial persistence temporarily unavailable" }, { status: 503, headers });
  }
}
