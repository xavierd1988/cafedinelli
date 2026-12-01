import { cafeNewsService, parseCafeNewsRequest, CAFE_NEWS_FRESH_MS } from "../../../lib/cafeNews.js";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(request) {
  try {
    const options = parseCafeNewsRequest(request.url);
    const result = await cafeNewsService.getNews(options);
    const remaining = Math.max(0, Math.floor((Date.parse(result.collectedAt) + CAFE_NEWS_FRESH_MS - Date.now()) / 1000));
    return Response.json(result, { headers: { "Cache-Control": `public, max-age=0, s-maxage=${result.stale ? 30 : Math.min(60, remaining)}` } });
  } catch (error) {
    if (error instanceof RangeError) return Response.json({ error: error.message }, { status: 400, headers: { "Cache-Control": "no-store" } });
    return Response.json({ error: "News temporarily unavailable" }, { status: 503,
      headers: { "Cache-Control": "no-store", "Retry-After": "15" } });
  }
}
