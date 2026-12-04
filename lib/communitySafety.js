import { createHmac, timingSafeEqual } from "node:crypto";
import { StorageUnavailableError } from "./storagePolicy.js";

export const MIKE_CONSENT_VERSION = "groq-v1";
export const COMMUNITY_ERROR = "Please keep the café respectful. Threats, hateful abuse and sexual exploitation are not allowed.";

// A narrow first-line filter, complemented by visitor blocking and reports.
// Normalize invisible characters, accents and common substitutions so simple
// spelling obfuscation cannot bypass the same rule on another posting route.
function normalized(value) {
  return String(value || "").normalize("NFKD").replace(/[\u0300-\u036f\u200b-\u200f\u2060\ufeff]/g, "")
    .toLowerCase().replace(/[‘’]/g, "'").replace(/[013457@!]/g, (c) => ({ 0: "o", 1: "i", 3: "e", 4: "a", 5: "s", 7: "t", "@": "a", "!": "i" }[c]));
}

const ABUSE = [
  /\b(?:nigg(?:er|a)s?|fagg?ots?|kikes?|chinks?)\b/i,
  /\b(?:kill|gas|exterminate)\s+(?:all\s+)?(?:the\s+)?(?:jews|muslims|blacks|gays|immigrants)\b/i,
  /\b(?:i(?:\s+will|'ll)|im\s+going\s+to|i\s+am\s+going\s+to)\s+(?:kill|rape|murder)\s+(?:you|u)\b/i,
  /\b(?:go\s+)?kill\s+yourself\b|\bkys\b/i,
  /\b(?:je\s+vais\s+te\s+(?:tuer|violer)|va\s+te\s+suicider)\b/i,
  /\b(?:child\s+porn|sex\s+with\s+(?:a\s+)?(?:child|minor)|pornographie\s+infantile)\b/i,
];

export function isAbusiveContent(value) {
  return ABUSE.some((pattern) => pattern.test(normalized(value)));
}

export function communityRejection(...values) {
  return values.some(isAbusiveContent)
    ? Response.json({ error: "content_not_allowed", message: COMMUNITY_ERROR }, { status: 400 })
    : null;
}

export function mikeConsentRejection(body) {
  return body?.aiConsent === MIKE_CONSENT_VERSION ? null : Response.json({
    error: "ai_consent_required",
    message: "Before talking to Mike, agree to share your nickname and messages with Groq, our AI provider. Read /privacy for details."
  }, { status: 403 });
}

export function getAuthorId(ip, env = process.env) {
  const secret = env.CAFE_MODERATION_SECRET || env.CAFE_DATABASE_URL ||
    (env.NODE_ENV !== "production" ? "cafe-local-development-only" : "");
  if (!secret) throw new StorageUnavailableError();
  return "cafe_" + createHmac("sha256", secret).update("community-author-v1\0" + String(ip || "unknown")).digest("hex").slice(0, 32);
}

export function validAuthorId(value) {
  return typeof value === "string" && /^cafe_[a-f0-9]{32}$/.test(value);
}

export function publicCommunityEntry(entry) {
  if (!entry || typeof entry !== "object") return entry;
  const { ip, ...rest } = entry;
  return { ...rest, ...(validAuthorId(rest.authorId) ? {} : ip ? { authorId: getAuthorId(ip) } : {}) };
}

export function moderationAuthorized(request, env = process.env) {
  const expected = env.NEWSLETTER_SECRET;
  const provided = request.headers.get("x-newsletter-secret");
  if (!expected || !provided) return false;
  const a = Buffer.from(expected), b = Buffer.from(provided);
  return a.length === b.length && timingSafeEqual(a, b);
}
