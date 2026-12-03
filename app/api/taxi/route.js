import { withStorageErrors } from "../../../lib/storagePolicy.js";
// Taxi NYC partagé : un visiteur clique sur CornerCurve2 → POST ici
// stocke le timestamp dans Redis avec un TTL court. Tous les autres
// visiteurs récupèrent ce timestamp via /api/seats au prochain poll
// (max 3s de latence) et déclenchent leur animation locale.

import { getRedis } from "../../../lib/redis.js";
import { invalidateCafeState } from "../../../lib/stateStore.js";

const KEY = "cafe:taxi:summonedAt";
const TTL_SEC = 10; // un peu plus long que l'anim (6s) pour latence poll

async function handlePOST() {
  const now = Date.now();
  await getRedis().set(KEY, String(now), { ex: TTL_SEC });
  // Invalide la cache snapshot pour que tous les SSE poussent l'event
  // taxi au prochain tick (= ~300ms) plutôt que d'attendre 1.2s.
  await invalidateCafeState();
  return Response.json({ summonedAt: now });
}

async function handleGET() {
  const v = await getRedis().get(KEY);
  const ts = v ? Number(v) : null;
  return Response.json({ summonedAt: Number.isFinite(ts) ? ts : null });
}

export const POST = withStorageErrors(handlePOST);
export const GET = withStorageErrors(handleGET);
