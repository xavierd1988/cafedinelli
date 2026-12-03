import { withStorageErrors, throwIfPersistentStorage, isStorageUnavailableError } from "../../../lib/storagePolicy.js";
// =============================================================================
// SSE STREAM — temps-réel sub-seconde au lieu du polling 3s
// =============================================================================
// Node runtime + ReadableStream :
//   1. Le client ouvre une seule connexion HTTP longue durée
//   2. Le serveur envoie un snapshot initial complet (équiv. /api/seats GET)
//   3. Toutes les ~1.2s le serveur re-lit le snapshot, compare via une
//      signature légère, et n'envoie un message SSE que si l'état a changé
//   4. Sur Vercel Hobby, la connexion se ferme à ~25s. Le navigateur
//      (EventSource natif) reconnecte tout seul, et on renvoie un nouveau
//      snapshot pour resync
//
// Côté coût Redis : 1 round-trip par tick × ~1.2s = ~50 polls/min/connexion.
// Avec 7 lectures pipelinées en parallèle (Promise.all), c'est ~350 ops/min
// par connexion. À comparer aux ~220 ops/min/onglet du polling 3s actuel.
// Pour de petits volumes c'est un break-even ; le gain principal est la
// LATENCE (1.2s vs 3s).
//
// Si le coût Redis devient un sujet, étape suivante : centraliser tout
// l'état dans une seule clé `cafe:state` (1 op au lieu de 7).
// =============================================================================

import { extractIp } from "../../../lib/presenceStore.js";
import { getCafeState, snapshotSignature } from "../../../lib/stateStore.js";

// Le pool PostgreSQL utilise TCP/TLS côté serveur. Le protocole SSE et
// sa rotation restent identiques pour les navigateurs et écrans connectés.
export const runtime = "nodejs";
export const maxDuration = 60;

// Pas de cache CDN — c'est du streaming temps-réel.
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

// Intervalle entre 2 ticks de re-lecture côté serveur. La cache
// cafe:state (1.2s) absorbe la majorité des ticks → la plupart sont
// des lectures de cache (1 op, ~10ms). Baissé à 200ms pour que les
// messages atterrissent sur le Pixoo en sub-300ms.
// Le client peut overrider via ?tick=NNN (ms) entre 100 et 1500.
const DEFAULT_TICK_MS = 200;
const MIN_TICK_MS = 100;
const MAX_TICK_MS = 1500;

// Ferme proprement la connexion avant la limite Vercel pour que le
// navigateur reconnecte cleanly. 24s de durée + reconnexion auto = pas
// de saut perceptible côté client.
const MAX_CONNECTION_MS = 24_000;

const encoder = new TextEncoder();

function sseEvent(name, data) {
  // Format SSE : event: <name>\ndata: <json>\n\n
  return encoder.encode(
    `event: ${name}\n` +
    `data: ${JSON.stringify(data)}\n\n`
  );
}

function sseComment(text) {
  // Les commentaires SSE servent de heartbeat (les proxies/CDN ne coupent
  // pas tant qu'il y a du trafic). Ligne qui démarre par ":".
  return encoder.encode(`: ${text}\n\n`);
}

async function handleGET(request) {
  const ip = extractIp(request);
  // sessionId fourni par le client (sessionStorage) → permet de compter
  // 2 onglets sur la même IP comme 2 visiteurs distincts. Fallback sur
  // l'IP seule si absent (ancienne version du client).
  const url = new URL(request.url);
  const sessionId = url.searchParams.get("sid") || null;
  // ?silent=1 → ne pas compter cette connexion comme un visiteur. Utilisé
  // par le dashboard Pixoo pour ne pas polluer le compteur online.
  const silent = url.searchParams.get("silent") === "1";
  const recordPing = !silent;
  // ?tick=NNN (ms) → vitesse de polling personnalisée. Le Pixoo dashboard
  // utilise tick=150 pour un push quasi-instantané ; le navigateur reste
  // sur 200ms par défaut.
  const tickQuery = Number(url.searchParams.get("tick"));
  const TICK_MS = Number.isFinite(tickQuery)
    ? Math.max(MIN_TICK_MS, Math.min(MAX_TICK_MS, tickQuery))
    : DEFAULT_TICK_MS;
  const startedAt = Date.now();
  // Resolve canonical storage before committing HTTP 200 to the stream.
  let initial;
  try {
    initial = await getCafeState(ip, { recordPing, sessionId });
  } catch (error) {
    throwIfPersistentStorage(error);
    initial = { seats: [], regulars: { total: 0, recent: [] },
      mike: null, eye: null, taxi: null, online: 1, secretRoom: [] };
  }
  let lastSig = snapshotSignature(initial);
  let timer;
  let cancelled = false;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(sseEvent("snapshot", initial));
      const close = () => {
        cancelled = true;
        clearTimeout(timer);
        try { controller.close(); } catch { /* already disconnected */ }
      };
      const tick = async () => {
        if (cancelled || request.signal.aborted) return close();
        if (Date.now() - startedAt > MAX_CONNECTION_MS) {
          try { controller.enqueue(sseEvent("bye", { reason: "rotate" })); } catch {}
          return close();
        }
        try {
          const state = await getCafeState(ip, { recordPing, sessionId });
          if (cancelled) return;
          const sig = snapshotSignature(state);
          if (sig !== lastSig) {
            lastSig = sig;
            controller.enqueue(sseEvent("state", state));
          } else controller.enqueue(sseComment("hb"));
        } catch (error) {
          if (isStorageUnavailableError(error)) {
            // Headers are already sent: signal the outage and reconnect through
            // the initial read, which will return HTTP 503 until storage recovers.
            try { controller.enqueue(sseEvent("error", { error: "Shared storage unavailable", status: 503 })); } catch {}
            return close();
          }
          try { controller.enqueue(sseComment("err")); } catch { return close(); }
        }
        if (!cancelled) timer = setTimeout(tick, TICK_MS);
      };
      timer = setTimeout(tick, TICK_MS);
      request.signal.addEventListener("abort", close, { once: true });
      if (request.signal.aborted) close();
    },
    cancel() { cancelled = true; clearTimeout(timer); }
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      // CORS/identification — innocuous mais utile en debug
      "X-Accel-Buffering": "no"
    }
  });
}

export const GET = withStorageErrors(handleGET);
