// Browser-only preferences. The public author identifier is supplied by the
// server; changing a nickname never changes which author a visitor has blocked.
export const BLOCKED_AUTHORS_KEY = "cafe-blocked-authors-v1";
export const MIKE_CONSENT_KEY = "cafe-mike-groq-consent-v1";
export const MIKE_CONSENT_VERSION = "groq-v1";
let memoryBlocked = [];
let latestPayload = null;

export function readBlockedAuthors(storage) {
  try {
    const source = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
    const value = source?.getItem(BLOCKED_AUTHORS_KEY);
    if (value) {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) memoryBlocked = parsed.filter((entry) =>
        entry && typeof entry.authorId === "string" && /^cafe_[a-f0-9]{32}$/.test(entry.authorId))
        .slice(0, 200).map(({ authorId, nickname }) => ({ authorId, nickname: String(nickname || "Visitor").slice(0, 40) }));
    } else if (source) memoryBlocked = [];
  } catch { /* Keep this session's preferences when storage is unavailable. */ }
  return memoryBlocked;
}

export function saveBlockedAuthors(authors) {
  memoryBlocked = authors.slice(0, 200);
  try { window.localStorage.setItem(BLOCKED_AUTHORS_KEY, JSON.stringify(memoryBlocked)); } catch {}
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("cafe-blocklist-change"));
    redispatchCommunityPayload();
  }
}

export function filterCommunityPayload(payload, blockedAuthors = readBlockedAuthors()) {
  const blocked = new Set(blockedAuthors.map((author) => author.authorId));
  const visible = (entry) => !entry?.authorId || !blocked.has(entry.authorId);
  // Mike's answer can refer to the previous speaker. Hide the conversation
  // together when a blocked participant contributed to it.
  const mike = payload.mike?.turns?.some((turn) => !visible(turn)) ? null : payload.mike;
  const eye = payload.eye?.turns?.some((turn) => !visible(turn)) ? null : payload.eye;
  return {
    ...payload,
    seats: (payload.seats || []).filter(visible),
    secretRoom: (payload.secretRoom || []).filter(visible),
    regulars: { ...payload.regulars, recent: (payload.regulars?.recent || []).filter(visible) },
    mike, eye
  };
}

export function publishCommunityPayload(payload) {
  latestPayload = payload;
  window.dispatchEvent(new CustomEvent("community-raw-update", { detail: payload }));
  redispatchCommunityPayload();
}

export function redispatchCommunityPayload() {
  if (!latestPayload || typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("seats-remote-update", { detail: filterCommunityPayload(latestPayload) }));
}

export function hasMikeConsent() {
  try { return window.sessionStorage.getItem(MIKE_CONSENT_KEY) === MIKE_CONSENT_VERSION; } catch { return false; }
}

export function saveMikeConsent(allowed) {
  try {
    if (allowed) window.sessionStorage.setItem(MIKE_CONSENT_KEY, MIKE_CONSENT_VERSION);
    else window.sessionStorage.removeItem(MIKE_CONSENT_KEY);
  } catch { /* Consent still applies to the explicit request being approved. */ }
}
