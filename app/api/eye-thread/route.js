import { withStorageErrors } from "../../../lib/storagePolicy.js";
import { communityRejection, getAuthorId } from "../../../lib/communitySafety.js";
import {
  getEyeThread,
  appendEyeTurn,
  clearEyeThread
} from "../../../lib/eyeThreadStore.js";
import { invalidateCafeState } from "../../../lib/stateStore.js";

// Gatekeeper déterministe : il garde la porte rouge. Une seule entrée valide,
// le password "the eye". Tout autre input → "Please move back." et le thread
// expire en 4s pour fermer la conversation. Pas de LLM, pas d'interrogation —
// le visiteur doit déjà connaître le code (rumeur, indice ailleurs, etc.).
const PASSWORD_RE = /\bthe\s*eye\b/i;
const PASSWORD_TTL_MS = 30_000; // succès : conversation reste 30s
const REJECT_TTL_MS   = 4_000;  // refus : se ferme rapidement

const WELCOME_LINES = [
  "The eye. Welcome.",
  "Then it's yours. Step in.",
  "I see you already know. Welcome."
];

function getIp(request) {
  const fwd = request.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return request.headers.get("x-real-ip") || "127.0.0.1";
}

const lastCall = new Map();
const COOLDOWN_MS = 4000;

function publicThread(thread, ip) {
  if (!thread) return null;
  const { ownerIp, ...rest } = thread;
  return { ...rest, isYours: !ownerIp || ownerIp === ip };
}

async function handleGET(request) {
  const thread = await getEyeThread();
  return Response.json({ thread: publicThread(thread, getIp(request)) });
}

async function handlePOST(request) {
  const ip = getIp(request);
  const now = Date.now();
  if (now - (lastCall.get(ip) || 0) < COOLDOWN_MS) {
    return Response.json({ error: "slow down" }, { status: 429 });
  }
  lastCall.set(ip, now);

  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "invalid json" }, { status: 400 });
  }
  const question = typeof body?.question === "string" ? body.question.trim() : "";
  const asker = typeof body?.asker === "string" ? body.asker.trim() : "";
  if (!question || question.length > 500 || asker.length > 40) {
    return Response.json({ error: "bad question" }, { status: 400 });
  }
  const rejected = communityRejection(asker, question);
  if (rejected) return rejected;

  // 1. Append le turn user (avec l'IP comme owner si premier turn). On
  //    décide tout de suite du TTL final : si le password est correct on
  //    garde 30s, sinon on raccourcit à 4s pour clore vite.
  const isPasswordCorrect = PASSWORD_RE.test(question);
  const ttlMs = isPasswordCorrect ? PASSWORD_TTL_MS : REJECT_TTL_MS;

  const afterUser = await appendEyeTurn(
    "user",
    { asker: asker || "anonymous", message: question, authorId: getAuthorId(ip) },
    ip,
    ttlMs
  );

  // 2. Réponse déterministe : welcome (random parmi 3 lignes) ou rejet sec.
  const answer = isPasswordCorrect
    ? WELCOME_LINES[Math.floor(Math.random() * WELCOME_LINES.length)]
    : "Please move back.";

  // 3. Append le turn gatekeeper avec le même TTL court/long.
  const finalThread = await appendEyeTurn(
    "gatekeeper",
    { message: answer },
    null,
    ttlMs,
    afterUser.id
  );
  if(!finalThread)return Response.json({error:"Conversation changed. Please refresh."},{status:409});
  await invalidateCafeState();
  return Response.json({ thread: publicThread(finalThread, ip) });
}

async function handleDELETE(request) {
  const ip = getIp(request);
  const thread = await getEyeThread();
  // Seul le starter (même IP) peut clore la conversation.
  if (thread && thread.ownerIp && thread.ownerIp !== ip) {
    return Response.json(
      { error: "only the person who started can close" },
      { status: 403 }
    );
  }
  if(!await clearEyeThread(thread?.id??null))return Response.json({error:"Conversation changed. Please refresh."},{status:409});
  await invalidateCafeState();
  return Response.json({ ok: true });
}

export const GET = withStorageErrors(handleGET);
export const POST = withStorageErrors(handlePOST);
export const DELETE = withStorageErrors(handleDELETE);
