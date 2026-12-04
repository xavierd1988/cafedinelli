import { randomUUID } from "node:crypto";
import { getAuthorId, moderationAuthorized, validAuthorId } from "./communitySafety.js";
import { extractIp } from "./presenceStore.js";

export const REPORTS_KEY = "cafe:moderation:reports";
const SOURCES = new Set(["seat", "secret-room", "mike", "gatekeeper"]);
const noStore = { "Cache-Control": "no-store" };
const problem = (message, status = 400) => Response.json({ error: message, message }, { status, headers: noStore });

export function validateCommunityReport(body, now = Date.now()) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !SOURCES.has(body.source)) return null;
  if (body.authorId !== undefined && body.authorId !== null && body.authorId !== "" && !validAuthorId(body.authorId)) return null;
  if (typeof body.message !== "string" || !body.message.trim() || body.message.length > 500) return null;
  if (body.nickname !== undefined && (typeof body.nickname !== "string" || body.nickname.length > 40)) return null;
  if (body.reason !== undefined && (typeof body.reason !== "string" || body.reason.length > 500)) return null;
  if (!Number.isSafeInteger(body.timestamp) || body.timestamp < 1 || body.timestamp > now + 300000) return null;
  return {
    source: body.source, authorId: body.authorId || null,
    nickname: (body.nickname || "anonymous").trim(), message: body.message.trim(),
    timestamp: body.timestamp, reason: (body.reason || "Offensive or abusive content").trim(),
  };
}

export function createCommunityReportHandlers({ store, notify = async () => {}, env = process.env, now = Date.now, id = randomUUID }) {
  return {
    async POST(request) {
      const origin = request.headers.get("origin");
      if (origin && origin !== new URL(request.url).origin) return problem("Invalid report origin.", 403);
      // Read a bounded stream: Content-Length alone is not trustworthy.
      const reader = request.body?.getReader();
      if (!reader) return problem("Invalid report.");
      let size = 0, chunks = [];
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > 4096) { await reader.cancel(); return problem("Report is too large.", 413); }
        chunks.push(part.value);
      }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return problem("Invalid report."); }
      const report = validateCommunityReport(body, now());
      if (!report) return problem("Invalid report. Include the message and when it appeared.");
      const reporterId = getAuthorId(extractIp(request), env);
      const db = store();
      const lock = await db.set(`cafe:moderation:rate:${reporterId}`, 1, { nx: true, ex: 30 });
      if (!lock) return problem("Please wait 30 seconds before sending another report.", 429);
      const entry = { id: id(), ...report, reporterId, reportedAt: now(), status: "new", userSubmittedSnapshot: true };
      await db.lpush(REPORTS_KEY, entry);
      await db.ltrim(REPORTS_KEY, 0, 499);
      // Reports are retained even if a notification service is unavailable.
      try { await notify(entry); } catch { /* The private queue remains authoritative. */ }
      return Response.json({ ok: true, reportId: entry.id, message: "Report sent to the café moderation team. You can also contact hello@dinelliscafe.com." }, { headers: noStore });
    },
    async GET(request) {
      if (!moderationAuthorized(request, env)) return problem("Unauthorized.", 401);
      const reports = await store().lrange(REPORTS_KEY, 0, 499);
      return Response.json({ reports }, { headers: noStore });
    },
  };
}
