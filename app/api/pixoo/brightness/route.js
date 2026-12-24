import { withStorageErrors, throwIfPersistentStorage } from "../../../../lib/storagePolicy.js";
import { getRedis } from "../../../../lib/redis.js";
import { invalidateCafeState } from "../../../../lib/stateStore.js";
import { ownerRejection } from "../../../../lib/ownerAccess.js";

// Niveau brightness Pixoo (0-100). Stocké dans Redis pour persister entre
// reload de l'app et lectures par le dashboard Pixoo via SSE.
//
// Le dashboard pixoo-dashboard reçoit cette valeur dans les snapshots
// state, compare au précédent, et appelle Channel/SetBrightness sur le
// Pixoo physique uniquement quand la valeur change.
const KEY = "cafe:pixoo:brightness";
const DEFAULT_LEVEL = 100;

function parseLevel(val) {
  const n = parseInt(val, 10);
  return Number.isFinite(n) ? n : null;
}

async function handleGET() {
  try {
    const redis = getRedis();
    const v = await redis.get(KEY);
    const level = parseLevel(v);
    return Response.json({ level: level !== null ? level : DEFAULT_LEVEL });
  } catch (error) {
    throwIfPersistentStorage(error);
    return Response.json({ level: DEFAULT_LEVEL });
  }
}

async function handlePOST(request) {
  const rejected = ownerRejection(request);
  if (rejected) return rejected;
  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "invalid json" }, { status: 400 });
  }
  const level = parseLevel(body?.level);
  if (level === null || level < 0 || level > 100) {
    return Response.json({ error: "level must be an integer 0-100" }, { status: 400 });
  }
  try {
    const redis = getRedis();
    await redis.set(KEY, level);
    try { await invalidateCafeState(); } catch (error) { throwIfPersistentStorage(error); }
    return Response.json({ level });
  } catch (e) {
    throwIfPersistentStorage(e);
    return Response.json({ error: "redis failed", detail: e?.message }, { status: 500 });
  }
}

export const GET = withStorageErrors(handleGET);
export const POST = withStorageErrors(handlePOST);
