import { withStorageErrors } from "../../../../lib/storagePolicy.js";
// =============================================================================
// ENDPOINT — re-scrape Amazon sans repasser par Groq
// =============================================================================
// Réutilise les 30 produits déjà cachés (cafe:products:daily) et relance
// uniquement le scraping Amazon. Sert à 2 cas d'usage :
//
//   1. Multi-run merge : on enchaîne plusieurs runs depuis des IPs
//      différentes (rotation VPN). Par défaut, ce route ne re-scrape QUE
//      les produits qui n'ont PAS encore d'image — chaque run s'attaque
//      uniquement aux misses du précédent. Hits préservés, gaspillage
//      minimum côté Amazon. Voir scripts/morning-multirun.mjs.
//
//   2. Debug : comparer hit-rate dans des conditions réseau différentes
//      (avec/sans VPN, depuis un serveur vs résidentiel, etc.) sans
//      dépenser un appel Groq.
//
// Query params :
//   ?all=1     → rescrape TOUS les produits (force, pas seulement misses).
//                Utile pour mesurer le hit-rate brut d'une IP donnée.
//   ?dry=1     → calcule les hits mais ne sauvegarde pas dans Redis.
//                Par défaut, on sauvegarde si on a plus d'images qu'avant.
// =============================================================================

import { getCachedDailyProducts, saveDailyProducts } from "../../../../lib/dailyProductsStore.js";
import { cronRejection } from "../../../../lib/ownerAccess.js";

// 5min = beaucoup pour un scrape Amazon respectueux du quota. La logique
// passe en séquentiel + 5s entre les requêtes (cf. SCRAPE_DELAY_MS) →
// max 60 requêtes en 5min, ce qui couvre 30 produits + retries 1×.
export const maxDuration = 300;

// Amazon track les requêtes par IP. En benchmark direct (cf. plage
// d'expérimentations 2026-05) :
//   - 4 workers parallèles + 250ms : 27% hit-rate (throttle massif)
//   - 1 worker + 1s              : 27% (idem, le rythme suffit pas)
//   - 1 worker + 5s              : 53% (gros progrès, mais cluster de 503)
//   - 1 worker + 5s + retry 60s  : ~75-80% (le retry rattrape le throttle
//                                  temporaire qui reset en ~30-60s)
// On part sur 1+5s+retry. ~3min total vs ~10s avant, mais 30 produits/jour.
const SCRAPE_CONCURRENCY = 1;
const SCRAPE_DELAY_MS = 5000;
// Backoff après un 503 ou robot-check : Amazon te ban temporairement
// quand tu dépasses leur quota. Attendre ~60s suffit en général.
const RETRY_BACKOFF_MS = 60_000;
const MAX_RETRIES = 1;

const UA_POOL = [
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
];
function pickUA(seed) {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = ((h << 5) - h + seed.charCodeAt(i)) | 0;
  return UA_POOL[Math.abs(h) % UA_POOL.length];
}

function isAmazonImage(u) {
  return typeof u === "string" &&
    /^https?:\/\/(m\.media-amazon\.com|images-[a-z0-9-]+\.ssl-images-amazon\.com)\//i.test(u);
}

function looksLikeRobotCheck(html) {
  const head = html.slice(0, 4000).toLowerCase();
  return (
    head.includes("/errors/validatecaptcha") ||
    head.includes("type the characters you see") ||
    head.includes("api-services-support@amazon.com") ||
    head.includes("automated access to amazon data")
  );
}

// Une seule passe de scrape (sans retry). Renvoie un status descriptif
// pour que le caller décide quoi faire (retry après backoff, etc).
async function scrapeOnce(product) {
  const searchUrl = `https://www.amazon.com/s?k=${encodeURIComponent(product.search)}`;
  try {
    const res = await fetch(searchUrl, {
      headers: {
        "User-Agent": pickUA(product.search),
        "Accept-Language": "en-US,en;q=0.9",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
      },
      signal: AbortSignal.timeout(10000)
    });
    if (res.status === 503) return { imageUrl: null, asin: null, status: "http-503", transient: true };
    if (!res.ok)             return { imageUrl: null, asin: null, status: `http-${res.status}`, transient: false };
    const html = await res.text();
    if (looksLikeRobotCheck(html)) return { imageUrl: null, asin: null, status: "robot-check", transient: true };

    let imageUrl = null;
    let asin = null;
    const asinMatch = html.match(/data-asin="(B0[0-9A-Z]{8})"[^>]*>/);
    if (asinMatch) asin = asinMatch[1];
    const patterns = [
      /class="s-image"[^>]*src="([^"]+)"/,
      /<img[^>]+class="[^"]*s-image[^"]*"[^>]+src="([^"]+)"/,
      /<img[^>]+data-image-source-density="1"[^>]+src="([^"]+)"/,
      /<img[^>]+src="(https:\/\/m\.media-amazon\.com\/images\/I\/[^"]+)"/
    ];
    for (const re of patterns) {
      const m = html.match(re);
      if (m && isAmazonImage(m[1])) { imageUrl = m[1]; break; }
    }
    return {
      imageUrl,
      asin,
      status: imageUrl ? "ok" : "no-image-found",
      transient: false
    };
  } catch (err) {
    return { imageUrl: null, asin: null, status: `error:${err?.name || "unknown"}`, transient: true };
  }
}

// Scrape avec retry+backoff sur les erreurs transitoires (503,
// robot-check, network error). En benchmark, Amazon reset son throttle
// après ~30-60s, donc attendre 60s suffit pour rattraper la moitié des
// 503 d'une passe.
async function scrapeAmazonForImage(product) {
  let lastResult = null;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    if (attempt > 0) {
      // Backoff avant retry : laisse Amazon "oublier" le throttle.
      await new Promise((r) => setTimeout(r, RETRY_BACKOFF_MS));
    }
    lastResult = await scrapeOnce(product);
    if (lastResult.imageUrl) return lastResult;        // succès
    if (!lastResult.transient) return lastResult;      // 4xx, no-image-found → pas la peine
  }
  return lastResult;
}

async function handleGET(request) {
  const rejected = cronRejection(request);
  if (rejected) return rejected;
  const url = new URL(request.url);
  const dry = url.searchParams.get("dry") === "1";
  const all = url.searchParams.get("all") === "1";

  const cached = await getCachedDailyProducts();
  if (!cached || !Array.isArray(cached.products) || cached.products.length === 0) {
    return Response.json({ error: "no cached products to rescrape" }, { status: 400 });
  }

  // Détermine quels indices on attaque dans cette passe :
  //   - all=1 : tous les 30 (force scrape complet)
  //   - sinon : seulement les indices sans image (les "misses" à rattraper)
  const targetIndices = all
    ? cached.products.map((_, idx) => idx)
    : cached.products.map((_, idx) => idx).filter((idx) => !cached.products[idx].image);

  const startedAt = Date.now();
  // On part d'une copie complète des produits cachés — on ne touchera que
  // les indices visés. Les hits déjà présents passent intacts.
  const enriched = cached.products.map((p) => ({ ...p }));
  const statuses = {};
  let cursor = 0;
  async function worker() {
    while (cursor < targetIndices.length) {
      const idx = targetIndices[cursor++];
      const p = cached.products[idx];
      const { imageUrl, asin, status } = await scrapeAmazonForImage(p);
      enriched[idx] = {
        ...p,
        // Si on retrouve une nouvelle image on remplace, sinon on garde
        // l'image d'avant (lossless).
        image: imageUrl || p.image || null,
        asin: asin || p.asin || null
      };
      statuses[status] = (statuses[status] || 0) + 1;
      if (SCRAPE_DELAY_MS > 0) await new Promise((r) => setTimeout(r, SCRAPE_DELAY_MS));
    }
  }
  await Promise.all(Array.from({ length: SCRAPE_CONCURRENCY }, () => worker()));

  const newImages = enriched.filter((p) => p.image).length;
  const previousImages = cached.products.filter((p) => p.image).length;
  const newlyFound = enriched.filter((p, idx) => p.image && !cached.products[idx]?.image).length;
  const lost = enriched.filter((p, idx) => !p.image && cached.products[idx]?.image).length;

  let saved = false;
  if (!dry && newImages > previousImages) {
    const result = await saveDailyProducts({
      date: cached.date,
      generatedAt: Date.now(),
      products: enriched
    });
    saved = !!result;
  }

  return Response.json({
    ok: true,
    mode: all ? "all" : "misses-only",
    durationMs: Date.now() - startedAt,
    count: enriched.length,
    attempted: targetIndices.length,
    previousImages,
    newImages,
    newlyFound,
    lost,
    statuses,
    saved,
    dry
  });
}

export const GET = withStorageErrors(handleGET);
