import { throwIfPersistentStorage } from "./storagePolicy.js";
// Compteur global "regulars" : nombre total de messages postés au café
// (toutes IPs / sessions confondues) + log des N derniers entrants.
//
// =============================================================================
// ZONE ISOLÉE — Ce module est CONÇU pour ne jamais retomber à zéro.
// =============================================================================
// Stratégie de robustesse :
//
// 1. BASE_REGULARS (= 201)
//    Plancher hardcodé : on additionne toujours cette valeur au compteur
//    Redis. Même si Redis est vide / inaccessible / a été flush, l'app
//    affichera AU MINIMUM 201. Quand un nouveau visiteur poste, le total
//    affiché passe à 202, 203, etc.
//    Pour bumper le baseline plus tard (ex. après plusieurs mois), il
//    suffit d'augmenter cette constante — pas besoin de toucher à Redis.
//
// 2. Try/catch autour de tous les appels Redis
//    Si Redis throw (env vars manquantes, network, etc.), getRegulars()
//    retourne quand même `{ total: BASE_REGULARS, recent: [] }` au lieu
//    de remonter une exception à l'API. Le client voit toujours un
//    compteur cohérent.
//
// 3. recordRegular() reste résilient : si l'INCR ou le LPUSH échouent,
//    on retourne quand même un total "best effort" pour que l'UI
//    n'affiche pas un saut bizarre.
//
// Clés Redis :
//   - cafe:regulars:total  (INCR à chaque message — delta seulement)
//   - cafe:regulars:recent (liste capée aux N derniers, LPUSH + LTRIM)
//
// The recent list is also what the café shows as "said at the bar": only the
// last 24 hours leave this module. A removed message gets a marker in the same
// list, { removed, authorId }, newer than it, so both age out together.
// =============================================================================

import { getRedis } from "./redis.js";
import { TALK_MS } from "./barTalk.js";

const TOTAL_KEY = "cafe:regulars:total";
const RECENT_KEY = "cafe:regulars:recent";
const RECENT_LIMIT = 60;

// Plancher du compteur. Le compteur affiché = BASE + delta Redis.
// Si Redis est à 0 → on affiche 201. Si Redis est à 50 → on affiche 251.
// Bump cette constante manuellement si tu veux relever le plancher
// (par ex. après une refonte / nettoyage volontaire).
const BASE_REGULARS = 201;

export async function recordRegular({ id, nickname, message, authorId }) {
  const entry = {
    id,
    ...(authorId ? { authorId } : {}),
    nickname: (nickname || "anonymous").slice(0, 40),
    message: (message || "").slice(0, 140),
    timestamp: Date.now()
  };

  let delta = 0;
  try {
    const r = getRedis();
    delta = await r.incr(TOTAL_KEY);
    await r.lpush(RECENT_KEY, entry);
    await r.ltrim(RECENT_KEY, 0, RECENT_LIMIT - 1);
  } catch (err) {
    throwIfPersistentStorage(err);
    // Redis indisponible : on logge mais on ne casse pas la requête.
    // L'utilisateur a posté, on lui retourne un total cohérent.
    console.warn("regularsStore: Redis indisponible, fallback BASE_REGULARS", err?.message);
  }

  return {
    total: BASE_REGULARS + (Number(delta) || 0),
    entry
  };
}

const parse = (item) => (typeof item === "string" ? JSON.parse(item) : item);

export function lastDay(items, now = Date.now()) {
  const list = (items || []).map(parse);
  const removed = new Set(list.filter((item) => item?.removed).map((item) => `${item.removed}|${item.authorId}`));
  return list.filter((item) => item?.message && now - item.timestamp < TALK_MS && !removed.has(`${item.timestamp}|${item.authorId}`));
}

export async function removeRegular({ timestamp, authorId }) {
  const db = getRedis();
  const found = lastDay(await db.lrange(RECENT_KEY, 0, RECENT_LIMIT - 1))
    .some((item) => item.timestamp === timestamp && item.authorId === authorId);
  if (!found) return false;
  await db.lpush(RECENT_KEY, { removed: timestamp, authorId, timestamp: Date.now() });
  await db.ltrim(RECENT_KEY, 0, RECENT_LIMIT - 1);
  return true;
}

export async function getRegulars() {
  let delta = 0;
  let recent = [];
  try {
    const r = getRedis();
    const [total, recentRaw] = await Promise.all([
      r.get(TOTAL_KEY),
      r.lrange(RECENT_KEY, 0, RECENT_LIMIT - 1)
    ]);
    delta = Number(total) || 0;
    recent = lastDay(recentRaw);
  } catch (err) {
    throwIfPersistentStorage(err);
    // Si Redis tombe, on retourne quand même un état cohérent : le
    // plancher 201 + une liste vide. Garantit que le compteur ne tombe
    // JAMAIS à 0 affiché côté client.
    console.warn("regularsStore.getRegulars: fallback BASE_REGULARS", err?.message);
  }
  return {
    total: BASE_REGULARS + delta,
    recent
  };
}

// Exporté pour les tests / outils qui veulent connaître le plancher.
export { BASE_REGULARS };
