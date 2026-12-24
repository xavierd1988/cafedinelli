import { withStorageErrors, throwIfPersistentStorage } from "../../../lib/storagePolicy.js";
import { getRedis } from "../../../lib/redis.js";
import { invalidateCafeState } from "../../../lib/stateStore.js";
import { ownerRejection } from "../../../lib/ownerAccess.js";

const KEY = "cafe:pixoo:muted";

// Upstash REST client retourne les strings numériques comme numbers après
// JSON.parse (ex: redis.set(key,"1") → redis.get(key) retourne 1, pas "1").
// On compare donc avec === 1 (number) partout.
function isMuted(val) {
  return val === 1 || val === true || val === "1";
}

async function handleGET() {
  const redis = getRedis();
  const val = await redis.get(KEY);
  return Response.json({ muted: isMuted(val) });
}

async function handlePOST(request) {
  const rejected = ownerRejection(request);
  if (rejected) return rejected;
  const redis = getRedis();
  const val = await redis.get(KEY);
  const nextMuted = !isMuted(val);
  await redis.set(KEY, nextMuted ? 1 : 0);
  try { await invalidateCafeState(); } catch (error) { throwIfPersistentStorage(error); }
  return Response.json({ muted: nextMuted });
}

export const GET = withStorageErrors(handleGET);
export const POST = withStorageErrors(handlePOST);
