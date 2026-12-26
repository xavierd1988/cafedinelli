"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { filterCommunityPayload, hasMikeConsent, readBlockedAuthors, saveBlockedAuthors, saveMikeConsent } from "../lib/communityClient.js";
import styles from "./CommunitySafety.module.css";

const SafetyContext = createContext({ requestMikeConsent: async () => false, reportMessage() {}, blockAuthor() {} });
export const useCommunitySafety = () => useContext(SafetyContext);

function collectMessages(payload) {
  const entries = [
    ...(payload.regulars?.recent || []).map((entry) => ({ ...entry, source: "seat" })),
    ...(payload.seats || []).map((entry) => ({ ...entry, source: "seat" })),
    ...(payload.secretRoom || []).map((entry) => ({ ...entry, source: "secret-room" })),
    ...(payload.mike?.turns || []).map((turn) => ({ ...turn, nickname: turn.role === "user" ? turn.asker : "Mike (AI)", source: "mike" })),
    ...(payload.eye?.turns || []).map((turn) => ({ ...turn, nickname: turn.role === "user" ? turn.asker : "Gatekeeper", source: "gatekeeper" }))
  ];
  const seen = new Set();
  return entries.filter((entry) => {
    if (!entry.message) return false;
    const key = `${entry.source}|${entry.timestamp}|${entry.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0)).slice(0, 32);
}

export function CommunitySafetyProvider({ children }) {
  const safetyRef = useRef(null);
  const consentRef = useRef(null);
  const pendingConsentRef = useRef(null);
  const [payload, setPayload] = useState({});
  const [blocked, setBlocked] = useState([]);
  const [reporting, setReporting] = useState(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  useEffect(() => {
    const sync = () => setBlocked([...readBlockedAuthors()]);
    const onUpdate = (event) => setPayload(event.detail || {});
    sync();
    window.addEventListener("community-raw-update", onUpdate);
    window.addEventListener("cafe-blocklist-change", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("community-raw-update", onUpdate);
      window.removeEventListener("cafe-blocklist-change", sync);
      window.removeEventListener("storage", sync);
      pendingConsentRef.current?.(false);
    };
  }, []);

  const requestMikeConsent = useCallback(() => {
    if (hasMikeConsent()) return Promise.resolve(true);
    if (pendingConsentRef.current) return Promise.resolve(false);
    return new Promise((resolve) => {
      pendingConsentRef.current = resolve;
      consentRef.current?.showModal();
    });
  }, []);

  function finishConsent(allowed) {
    saveMikeConsent(allowed);
    consentRef.current?.close();
    const resolve = pendingConsentRef.current;
    pendingConsentRef.current = null;
    resolve?.(allowed);
  }

  function block(entry) {
    if (!entry.authorId) return;
    saveBlockedAuthors([...readBlockedAuthors().filter((item) => item.authorId !== entry.authorId),
      { authorId: entry.authorId, nickname: entry.nickname || "Visitor" }]);
    setStatus("Author blocked. Their messages are hidden on this device.");
  }

  // From the list of what was said at the bar: opens straight on the report.
  function reportMessage(entry) {
    setReporting(entry);
    setReason("");
    setStatus("");
    if (!safetyRef.current?.open) safetyRef.current?.showModal();
  }

  async function submitReport() {
    if (!reporting || busy) return;
    setBusy(true);
    setStatus("");
    try {
      const response = await fetch("/api/community-report", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: reporting.source, authorId: reporting.authorId,
          nickname: reporting.nickname || "anonymous", message: reporting.message,
          timestamp: reporting.timestamp, reason })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || "The report could not be sent. Please try again or contact hello@dinelliscafe.com.");
      setStatus(`Report received by the café moderation team. Reference: ${data.reportId || "saved"}.`);
      setReporting(null);
      setReason("");
    } catch (error) {
      setStatus(error.message || "The report could not be sent. Contact hello@dinelliscafe.com.");
    } finally { setBusy(false); }
  }

  const messages = collectMessages(filterCommunityPayload(payload, blocked));
  return (
    <SafetyContext.Provider value={{ requestMikeConsent, reportMessage, blockAuthor: block }}>
      {children}
      <button type="button" className={styles.launch} onClick={() => safetyRef.current?.showModal()}>Chat safety</button>
      <dialog ref={safetyRef} className={styles.dialog} aria-labelledby="cafe-safety-title" onCancel={() => setReporting(null)}>
        <div className={styles.head}>
          <h2 id="cafe-safety-title">Chat safety</h2>
          <button type="button" aria-label="Close chat safety" onClick={() => { safetyRef.current?.close(); setReporting(null); }}>Close</button>
        </div>
        <p>Report an abusive message to the café team, or block its author to hide their messages on this device.</p>
        <p className={styles.note}>At the bar, a green dot marks a real visitor. Sal, Dot, Gus, Nina and Leo are café characters.</p>
        <p className={styles.note}>Chat is public. Please avoid sharing personal information. <a href="/support">Support</a> · <a href="/privacy">Privacy</a></p>
        {status && <p role="status" className={styles.status}>{status}</p>}
        {reporting ? (
          <section aria-label="Report message">
            <h3>Report this message</h3>
            <p><strong>{reporting.nickname || "anonymous"}</strong></p>
            <p className={styles.message}>{reporting.message}</p>
            <label htmlFor="cafe-report-reason">What happened? (optional)</label>
            <textarea id="cafe-report-reason" className={styles.reason} value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} />
            <p className={styles.note}>The message and your explanation will be sent to the café moderation team.</p>
            <div className={styles.actions}>
              <button type="button" className={styles.primary} disabled={busy} onClick={submitReport}>{busy ? "Sending…" : "Send report"}</button>
              <button type="button" disabled={busy} onClick={() => { setReporting(null); setReason(""); }}>Cancel</button>
            </div>
          </section>
        ) : (
          <>
            <h3>Recent messages</h3>
            {messages.length === 0 && <p>No visible recent messages. You can also contact <a href="mailto:hello@dinelliscafe.com">hello@dinelliscafe.com</a>.</p>}
            <ul className={styles.list}>
              {messages.map((entry, index) => (
                <li key={`${entry.source}-${entry.timestamp}-${index}`} className={styles.entry}>
                  <strong>{entry.nickname || "anonymous"}</strong> <span className={styles.meta}>{entry.source === "secret-room" ? "Lounge" : entry.source === "mike" ? "Mike conversation" : entry.source === "gatekeeper" ? "At the door" : "At the bar"}</span>
                  <p className={styles.message}>{entry.message}</p>
                  <div className={styles.actions}>
                    <button type="button" onClick={() => reportMessage(entry)}>Report message</button>
                    {entry.authorId && <button type="button" onClick={() => block(entry)}>Block author</button>}
                  </div>
                </li>
              ))}
            </ul>
            <h3>Blocked authors</h3>
            {blocked.length === 0 ? <p className={styles.note}>No authors blocked.</p> : (
              <ul className={styles.list}>{blocked.map((author) => <li key={author.authorId} className={styles.entry}>
                <strong>{author.nickname}</strong><div className={styles.actions}><button type="button" onClick={() => saveBlockedAuthors(blocked.filter((entry) => entry.authorId !== author.authorId))}>Unblock author</button></div>
              </li>)}</ul>
            )}
            <h3>Mike privacy</h3>
            <p className={styles.note}>You can withdraw permission to send new messages to Groq. Previously shared public messages are covered by our <a href="/privacy">privacy policy</a>.</p>
            <button type="button" onClick={() => { saveMikeConsent(false); setStatus("Mike permission withdrawn. You will be asked before your next message is sent to Groq."); }}>Withdraw Mike permission</button>
          </>
        )}
      </dialog>
      <dialog ref={consentRef} className={styles.dialog} aria-labelledby="cafe-mike-consent-title" onCancel={(event) => { event.preventDefault(); finishConsent(false); }}>
        <h2 id="cafe-mike-consent-title">Before talking to Mike</h2>
        <p>Mike is an AI character powered by <strong>Groq</strong>. To generate a reply, your name and messages in this shared conversation are sent to Groq.</p>
        <p>Your messages and Mike’s replies are <strong>public to café visitors</strong>. Do not share private or sensitive information.</p>
        <p>Read our <a href="/privacy" target="_blank" rel="noopener noreferrer">privacy policy</a>. You can withdraw this permission in Chat safety.</p>
        <div className={styles.actions}>
          <button type="button" className={styles.primary} onClick={() => finishConsent(true)}>I agree, send to Groq</button>
          <button type="button" onClick={() => finishConsent(false)}>Cancel</button>
        </div>
      </dialog>
    </SafetyContext.Provider>
  );
}
