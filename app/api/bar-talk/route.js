import { getAuthorId, validAuthorId } from "../../../lib/communitySafety.js";
import { isOwner } from "../../../lib/ownerAccess.js";
import { extractIp } from "../../../lib/presenceStore.js";
import { removeRegular } from "../../../lib/regularsStore.js";
import { refreshCafeState } from "../../../lib/stateStore.js";
import { withStorageErrors } from "../../../lib/storagePolicy.js";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store" };

// Which messages this visitor may remove: their own, or all for the owner.
async function handleGET(request) {
  return Response.json({ authorId: getAuthorId(extractIp(request)), owner: isOwner(request) }, { headers: noStore });
}

// Takes one message out of the last 24 hours, for everyone.
async function handleDELETE(request) {
  let body = null;
  try { body = await request.json(); } catch { body = null; }
  const { timestamp, authorId } = body || {};
  if (!Number.isSafeInteger(timestamp) || !validAuthorId(authorId)) {
    return Response.json({ error: "invalid" }, { status: 400, headers: noStore });
  }
  if (authorId !== getAuthorId(extractIp(request)) && !isOwner(request)) {
    return Response.json({ error: "not_yours" }, { status: 403, headers: noStore });
  }
  const removed = await removeRegular({ timestamp, authorId });
  if (removed) await refreshCafeState();
  return Response.json({ ok: true, removed }, { headers: noStore });
}

export const GET = withStorageErrors(handleGET);
export const DELETE = withStorageErrors(handleDELETE);
