import { withStorageErrors, throwIfPersistentStorage } from "../../../lib/storagePolicy.js";
import { getRedis } from "../../../lib/redis.js";
import { invalidateCafeState } from "../../../lib/stateStore.js";
import { ownerRejection } from "../../../lib/ownerAccess.js";

// Mute des notifications ntfy.sh (push iPhone) pour les messages et
// nouveaux online. Stocké en Redis, lu par le dashboard pixoo-dashboard
// via SSE — si muté, le dashboard ne fait pas de POST à ntfy.sh.
//
// Indépendant du mute Pixoo : tu peux couper les push iPhone sans
// couper le buzz physique du Pixoo, et inversement.
const KEY = "cafe:ntfy:muted";

function isMuted(val) {
  return val === 1 || val === true || val === "1";
}

async function handleGET() {
  try {
    const redis = getRedis();
    const v = await redis.get(KEY);
    return Response.json({ muted: isMuted(v) });
  } catch (error) {
    throwIfPersistentStorage(error);
    return Response.json({ muted: false });
  }
}

async function handlePOST(request) {
  const rejected = ownerRejection(request);
  if (rejected) return rejected;
  try {
    const url = new URL(request.url);
    // ?set=1 → force mute ON, ?set=0 → force mute OFF.
    // Sans ?set → toggle (comportement historique).
    const setParam = url.searchParams.get("set");
    const redis = getRedis();
    let nextMuted;
    if (setParam === "1") {
      nextMuted = true;
    } else if (setParam === "0") {
      nextMuted = false;
    } else {
      const v = await redis.get(KEY);
      nextMuted = !isMuted(v);
    }
    await redis.set(KEY, nextMuted ? 1 : 0);
    try { await invalidateCafeState(); } catch (error) { throwIfPersistentStorage(error); }
    return Response.json({ muted: nextMuted });
  } catch (e) {
    throwIfPersistentStorage(e);
    return Response.json({ error: "redis failed", detail: e?.message }, { status: 500 });
  }
}

export const GET = withStorageErrors(handleGET);
export const POST = withStorageErrors(handlePOST);
