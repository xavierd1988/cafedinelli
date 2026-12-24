"use client";

import { useEffect, useState } from "react";

// Shown in the X and TikTok windows when no post or video was collected for a
// topic: what the café can really get about it today, with its true source.
//   kind "news"  → Google News stories
//   kind "video" → the first YouTube result
const WEEK_MS = 7 * 24 * 3600 * 1000;
// A topic trending today: older stories, and family notices about someone with
// the same name, do not count.
const isRecent = (story) => Date.now() - Date.parse(story.pubDate) < WEEK_MS && !/\bobituary\b/i.test(story.title || "");

export default function TopicFallback({ topic, kind }) {
  const [items, setItems] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    setItems(null);
    const url = kind === "video"
      ? `/api/youtube-search?q=${encodeURIComponent(topic)}`
      : `/api/google-news?q=${encodeURIComponent(topic)}&area=us`;
    fetch(url, { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!controller.signal.aborted) setItems((Array.isArray(d?.items) ? d.items : []).filter(kind === "video" ? (v) => v.videoId : isRecent)); })
      .catch(() => { if (!controller.signal.aborted) setItems([]); });
    return () => controller.abort();
  }, [topic, kind]);

  const site = kind === "video" ? "TikTok" : "X";
  if (items === null) return <p className="tfb-note">Loading…</p>;
  return (
    <div className="tfb">
      <p className="tfb-note">
        {items.length === 0 ? `Nothing to show here for this topic. See it live on ${site} below.`
          : kind === "video" ? "TikTok videos are not available here right now. From YouTube, on this topic:"
            : "Posts from X are not available here right now. From Google News, on this topic:"}
      </p>
      {kind === "video" ? items.slice(0, 1).map((v) => (
        <a key={v.videoId} className="tfb-video" href={`https://www.youtube.com/watch?v=${v.videoId}`} target="_blank" rel="noopener noreferrer">
          {v.thumbnail && <img src={v.thumbnail} alt="" loading="lazy" />}
          <span className="tfb-title">{v.title}</span>
          <span className="tfb-meta">{["YouTube", v.channel, v.viewsText && `${v.viewsText} views`.replace(/watching views$/, "watching"), v.publishedText].filter(Boolean).join(" · ")}</span>
        </a>
      )) : items.slice(0, 5).map((story) => (
        <a key={story.link} className="tfb-story" href={story.link} target="_blank" rel="noopener noreferrer">
          <span className="tfb-title">{story.title}</span>
          {story.source && <span className="tfb-meta">{story.source}</span>}
        </a>
      ))}
      <style>{`
        .tfb { text-align: left; color: #fff; }
        .tfb-note { margin: 0 0 12px; font-size: 13px; line-height: 1.45; color: #a8a8a8; }
        .tfb-story, .tfb-video { display: block; color: inherit; text-decoration: none; }
        .tfb-story { padding: 11px 0; border-top: 1px solid rgba(128, 128, 128, 0.25); }
        .tfb-title { display: block; font-size: 15px; font-weight: 600; line-height: 1.35; }
        .tfb-story:hover .tfb-title, .tfb-video:hover .tfb-title { text-decoration: underline; }
        .tfb-meta { display: block; margin-top: 4px; font-size: 12px; opacity: 0.7; }
        .tfb-video img { display: block; width: 100%; aspect-ratio: 16 / 9; object-fit: cover; border-radius: 10px; margin-bottom: 10px; }
      `}</style>
    </div>
  );
}
