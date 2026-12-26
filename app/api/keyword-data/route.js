import { timingSafeEqual } from "node:crypto";
import { cleanPhrases, getKeywordData } from "../../../lib/keywordData.js";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const headers = { "Cache-Control": "no-store" };
function allowed(request) {
  const expected = Buffer.from(process.env.NEWSLETTER_SECRET || ""), given = Buffer.from(request.headers.get("x-newsletter-secret") || "");
  return expected.length >= 16 && expected.length === given.length && timingSafeEqual(expected, given);
}

// Owner only: { "keywords": ["…"] } → Google figures for each phrase. Costs money, within a daily limit.
export async function POST(request) {
  if (!allowed(request)) return Response.json({ error: "unauthorized" }, { status: 401, headers });
  let phrases;
  try { phrases = cleanPhrases((await request.json())?.keywords); } catch { phrases = null; }
  if (!phrases) return Response.json({ error: "invalid keywords" }, { status: 400, headers });
  try {
    return Response.json(await getKeywordData(phrases), { headers });
  } catch (error) {
    // Only what DataForSEO itself says ("DataForSEO 40200: ..."), never the request or the keys.
    return Response.json({ error: /^(DataForSEO|HTTP) /.test(error?.message) ? error.message.slice(0, 160) : "keyword data temporarily unavailable" }, { status: 503, headers });
  }
}
