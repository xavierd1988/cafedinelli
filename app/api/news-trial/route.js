import { getNewsTrialStatus, getNewsTrialReport, startContinuousNews } from "../../../lib/trendsTrial.js";
import { getTrialNewsFeeds } from "../../../lib/googleNewsFeeds.js";
import { NEWS_TRIAL_CONFIG } from "../../../lib/newsTrialConfig.js";
import { GOOGLE_TRENDS_AREAS } from "../../../lib/googleTrends.js";
import { REPORT_MAX_HOURS } from "../../../lib/trendsTrialStore.js";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
const headers = { "Cache-Control": "no-store" };

export async function GET(request) {
  const params = new URL(request.url).searchParams;
  const area = params.get("area") || "us";
  if (!GOOGLE_TRENDS_AREAS.some(({ id }) => id === area)) {
    return Response.json({ error: "invalid area" }, { status: 400, headers });
  }
  // Optional ?hours=1..168 limits the per-collection records of ?report=1.
  const hoursParam = params.get("hours");
  const hours = hoursParam === null ? undefined : Number(hoursParam);
  if (hours !== undefined && (!Number.isInteger(hours) || hours < 1 || hours > REPORT_MAX_HOURS)) {
    return Response.json({ error: `hours must be an integer from 1 to ${REPORT_MAX_HOURS}` }, { status: 400, headers });
  }
  try {
    if (params.get("report") === "1") {
      return Response.json(await getNewsTrialReport({ hours }), { headers });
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
  try {
    return Response.json(await startContinuousNews({ idempotencyKey: NEWS_TRIAL_CONFIG.id }), { headers });
  } catch {
    return Response.json({ error: "News persistence temporarily unavailable" }, { status: 503, headers });
  }
}
