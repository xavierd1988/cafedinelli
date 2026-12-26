"use client";

import { useEffect, useRef, useState } from "react";
import { trackBarTalk } from "../lib/analytics.js";
import { saidWhen, takeAnswer, talkOf } from "../lib/barTalk.js";
import { useCommunitySafety } from "./CommunitySafety.jsx";
import safety from "./CommunitySafety.module.css";
import styles from "./BarTalk.module.css";

// The last thing a visitor said at the bar, always in sight, and behind it all
// that was said over the last 24 hours. No green dot and no seat here: the dot
// means "a real person, here now", and these people may have left.
export default function BarTalk() {
  const { reportMessage, blockAuthor } = useCommunitySafety();
  const [payload, setPayload] = useState(null);
  const [now, setNow] = useState(0);
  const [me, setMe] = useState(null);
  const [error, setError] = useState("");
  const dialogRef = useRef(null);

  useEffect(() => {
    const onUpdate = (event) => {
      setPayload(event.detail);
      setNow(Date.now());
      const answer = takeAnswer(talkOf(event.detail));
      if (answer) trackBarTalk("counter_reply_received", answer);
    };
    window.addEventListener("seats-remote-update", onUpdate);
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => { window.removeEventListener("seats-remote-update", onUpdate); clearInterval(timer); };
  }, []);

  const talk = talkOf(payload, now);
  const last = talk[0];

  function open() {
    setError("");
    dialogRef.current?.showModal();
    trackBarTalk("bar_talk_open", { messages: talk.length });
    fetch("/api/bar-talk", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null)).then(setMe).catch(() => {});
  }

  async function remove(entry) {
    setError("");
    try {
      const response = await fetch("/api/bar-talk", {
        method: "DELETE", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timestamp: entry.timestamp, authorId: entry.authorId })
      });
      if (!response.ok) throw new Error();
      setPayload((current) => ({ ...current, regulars: { ...current.regulars,
        recent: current.regulars.recent.filter((item) => item.timestamp !== entry.timestamp || item.authorId !== entry.authorId) } }));
    } catch { setError("The message could not be removed. Please try again."); }
  }

  return (
    <>
      {last && (
        <button type="button" className={styles.last} data-bar-talk onClick={open} aria-label={`Said at the bar: ${talk.length} in the last 24 hours`}>
          <span className={styles.who}>{last.nickname || "anonymous"} · {saidWhen(last.timestamp, now)}</span>
          <span className={styles.line}><span className={styles.text}>{last.message}</span>{talk.length > 1 && <span className={styles.more}>+{talk.length - 1}</span>}</span>
        </button>
      )}
      <dialog ref={dialogRef} className={safety.dialog} aria-labelledby="cafe-talk-title">
        <div className={safety.head}>
          <h2 id="cafe-talk-title">Said at the bar</h2>
          <button type="button" aria-label="Close" onClick={() => dialogRef.current?.close()}>Close</button>
        </div>
        <p className={safety.note}>What visitors wrote over the last 24 hours. They may have left since.</p>
        {error && <p role="alert" className={safety.status}>{error}</p>}
        {talk.length === 0 && <p>Nothing yet.</p>}
        <ul className={safety.list}>
          {talk.map((entry) => (
            <li key={`${entry.timestamp}-${entry.authorId}`} className={safety.entry}>
              <strong>{entry.nickname || "anonymous"}</strong> <time className={safety.meta} dateTime={new Date(entry.timestamp).toISOString()}>{saidWhen(entry.timestamp, now)}</time>
              <p className={safety.message}>{entry.message}</p>
              <div className={safety.actions}>
                {me && entry.authorId && (me.owner || me.authorId === entry.authorId) && <button type="button" onClick={() => remove(entry)}>Remove</button>}
                {me?.authorId !== entry.authorId && <button type="button" onClick={() => reportMessage({ ...entry, source: "seat" })}>Report message</button>}
                {entry.authorId && me?.authorId !== entry.authorId && <button type="button" onClick={() => blockAuthor(entry)}>Block author</button>}
              </div>
            </li>
          ))}
        </ul>
      </dialog>
    </>
  );
}
