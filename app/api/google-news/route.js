import { withStorageErrors, throwIfPersistentStorage } from "../../../lib/storagePolicy.js";
// =============================================================================
// /api/google-news?q=keyword
// =============================================================================
// Retourne les 5 derniers articles Google News pour un mot-clé.
//
// Shared per-keyword/area Redis cache, refreshed after ten minutes. The morning
// snapshot is accepted only while genuinely fresh; source failures retain its
// original timestamp. This endpoint does not regenerate the daily newsletter.
// =============================================================================

import { getCachedGoogleNews, findNewsForKeyword } from "../../../lib/googleNewsStore.js";
import { getRedis } from "../../../lib/redis.js";
import { createHash } from "node:crypto";
import { GOOGLE_TRENDS_AREAS } from "../../../lib/googleTrends.js";

export const dynamic = "force-dynamic";
const FRESH_MS = 10 * 60 * 1000;
const headers = { "Cache-Control": "public, max-age=0, s-maxage=60" };

function decodeHtmlEntities(s) {
  if (!s) return "";
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n, 10)));
}

function stripCdata(s) {
  if (!s) return "";
  return s.replace(/^\s*<!\[CDATA\[/, "").replace(/\]\]>\s*$/, "").trim();
}

function pickTag(itemXml, tag) {
  const m = itemXml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`));
  return m ? decodeHtmlEntities(stripCdata(m[1])) : "";
}

async function fetchLiveRss(q, area) {
  const context = area === "new-york" ? '("New York" OR NYC)'
    : area === "california" ? '(California OR "Los Angeles" OR "San Francisco" OR "San Diego")'
    : "";
  const query = context ? `(${q}) ${context}` : q;
  const rssUrl =
    `https://news.google.com/rss/search?q=${encodeURIComponent(query)}` +
    `&hl=en-US&gl=US&ceid=US:en`;

  let xml;
  try {
    const r = await fetch(rssUrl, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15"
      },
      cache: "no-store", signal: AbortSignal.timeout(7000)
    });
    if (!r.ok) return null;
    xml = await r.text();
    if (!/<rss[\s>]/i.test(xml)) return null;
  } catch {
    return null;
  }

  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = re.exec(xml)) !== null && items.length < 5) {
    const itemXml = m[1];
    const title = pickTag(itemXml, "title");
    const link = pickTag(itemXml, "link");
    const source = pickTag(itemXml, "source");
    const pubDate = pickTag(itemXml, "pubDate");
    if (title && /^https:\/\//i.test(link)) {
      items.push({ title, link, source, pubDate });
    }
  }
  return items;
}

async function handleGET(request) {
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") || "").trim().slice(0, 200);
  const area = url.searchParams.get("area") || "us";
  if (!GOOGLE_TRENDS_AREAS.some(({ id }) => id === area)) return Response.json({ error: "invalid area" }, { status: 400 });
  if (!q) {
    return Response.json({ error: "missing q" }, { status: 400 });
  }

  const key = `cafe:google:news:live:${createHash("sha256").update(`${area}:${q.toLowerCase()}`).digest("hex")}`;
  let previous = null;
  const fresh = (entry) => entry && Array.isArray(entry.items) && entry.items.length &&
    Number.isFinite(Date.parse(entry.collectedAt)) && Date.now() - Date.parse(entry.collectedAt) >= 0 &&
    Date.now() - Date.parse(entry.collectedAt) < FRESH_MS;
  try {
    previous = await getRedis().get(key);
    if (typeof previous === "string") previous = JSON.parse(previous);
    if (fresh(previous)) return Response.json(previous, { headers });
  } catch (error) { throwIfPersistentStorage(error); }

  // A daily snapshot is usable only while genuinely less than ten minutes old.
  try {
    const store = area === "us" ? await getCachedGoogleNews() : null;
    if (store) {
      const cached = findNewsForKeyword(store, q);
      if (cached && cached.length > 0) {
        const cachedResponse = {
          query: q,
          area,
          items: cached.slice(0, 5),
          source: "cache",
          collectedAt: new Date(store.generatedAt).toISOString(),
          generatedAt: store.generatedAt
        };
        if (fresh(cachedResponse)) return Response.json(cachedResponse, { headers });
        if (!previous) previous = cachedResponse;
      }
    }
  } catch (err) {
    throwIfPersistentStorage(err);
    console.warn("google-news cache read:", err?.message || err);
  }

  // 2) Fallback live : RSS Google News.
  const items = await fetchLiveRss(q, area);
  if (items === null && previous?.items?.length) return Response.json({ ...previous, stale: true }, { headers });
  if (items === null) return Response.json({ query: q, area, error: "Google News temporarily unavailable" }, {
    status: 503, headers: { "Cache-Control": "no-store" }
  });
  const result = { query: q, area, items, source: "live", collectedAt: new Date().toISOString(),
    edition: "Google News US edition, English" };
  if (items.length) {
    try { await getRedis().set(key, result, { ex: 24 * 3600 }); } catch (error) { throwIfPersistentStorage(error); }
  }
  return Response.json(result, { headers });
}

export const GET = withStorageErrors(handleGET);
