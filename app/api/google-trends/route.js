import { GOOGLE_TRENDS_SOURCE, parseGoogleTrendsHtml, groupGoogleTrends } from "../../../lib/googleTrends.js";

export const dynamic = "force-dynamic";
export const maxDuration = 15;

const CACHE_MS = 10 * 60 * 1000;
let cached = null;
let pending = null;

async function collectTrends() {
  const response = await fetch(GOOGLE_TRENDS_SOURCE, {
    cache: "no-store",
    signal: AbortSignal.timeout(9000),
    headers: { "Accept": "text/html", "Accept-Language": "en-US,en;q=0.9" }
  });
  if (!response.ok) throw new Error(`Google Trends HTTP ${response.status}`);
  const trends = parseGoogleTrendsHtml(await response.text());
  const result = groupGoogleTrends(trends, new Date().toISOString());
  cached = { expiresAt: Date.now() + CACHE_MS, result };
  return result;
}

export async function GET() {
  try {
    if (!cached || cached.expiresAt <= Date.now()) {
      if (!pending) pending = collectTrends().finally(() => { pending = null; });
      await pending;
    }
    const remainingSeconds = Math.max(0, Math.floor((cached.expiresAt - Date.now()) / 1000));
    return Response.json(cached.result, {
      headers: { "Cache-Control": `public, max-age=0, s-maxage=${remainingSeconds}, stale-while-revalidate=60` }
    });
  } catch (error) {
    console.warn("google-trends:", error?.message || "Source unavailable");
    return Response.json({ error: "Google Trends is temporarily unavailable", sourceUrl: GOOGLE_TRENDS_SOURCE }, {
      status: 503, headers: { "Cache-Control": "no-store" }
    });
  }
}
