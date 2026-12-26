"use client";

import { useState } from "react";
import { openSourceLink } from "../lib/sourceLink.js";
import NewsletterContent from "./NewsletterContent.jsx";
import XTrendsPopup from "./XTrendsPopup.jsx";
import TikTokTrendsPopup from "./TikTokTrendsPopup.jsx";
import YouTubePopup from "./YouTubePopup.jsx";
import TopicPopup from "./TopicPopup.jsx";
import MobileShopDialog from "./MobileShopDialog.jsx";

// Reuse the desktop source panels in the mobile paper as well. Google Trends
// remains owned by NewsletterContent, including its independent live filters.
export default function MobileNewsletter({ html, shopOpen = false, onShopClose }) {
  const [popup, setPopup] = useState(null);
  const [product, setProduct] = useState(null);
  function handleClick(event) {
    for (const [attribute, kind] of [["data-x-trend", "x"], ["data-tiktok-trend", "tiktok"],
      ["data-youtube-trend", "youtube"], ["data-amazon-product", "product"]]) {
      const row = event.target.closest?.(`[${attribute}]`);
      if (!row) continue;
      const title = (row.getAttribute(attribute) || "").trim().slice(0, 120);
      if (!title) return;
      event.preventDefault(); event.stopPropagation();
      if (kind === "product") setProduct(title);
      else setPopup({ kind, title });
      return;
    }
    const link = event.target.closest?.("a[href]");
    if (!link) return;
    if (openSourceLink(event, link)) return;
    let url;
    try { url = new URL(link.href); } catch { return; }
    if (!["http:", "https:"].includes(url.protocol)) return;
    const title = (link.textContent || "").trim().slice(0, 120);
    if (!title) return;
    event.preventDefault(); event.stopPropagation();
    if (/(^|\.)(amazon\.com|amzn\.to)$/i.test(url.hostname)) setProduct(title);
    else setPopup({ kind: "topic", title, url: url.href });
  }
  return <>
    <NewsletterContent className="m-newsletter-html" html={html} onClick={handleClick} />
    {popup?.kind === "x" && <XTrendsPopup trend={popup.title} onClose={() => setPopup(null)} />}
    {popup?.kind === "tiktok" && <TikTokTrendsPopup trend={popup.title} onClose={() => setPopup(null)} />}
    {popup?.kind === "youtube" && <YouTubePopup trend={popup.title} onClose={() => setPopup(null)} />}
    {popup?.kind === "topic" && <TopicPopup topic={popup.title} articleHref={popup.url} onClose={() => setPopup(null)} />}
    {(shopOpen || product !== null) && <MobileShopDialog html={html} selectedName={product}
      onClose={() => { setProduct(null); onShopClose?.(); }} />}
  </>;
}
