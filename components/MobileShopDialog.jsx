"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getAmazonNewsletterNames } from "../lib/newsletterParse.js";

export default function MobileShopDialog({ html, selectedName, onClose }) {
  const dialog = useRef(null);
  const headingId = useId();
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const names = useMemo(() => getAmazonNewsletterNames(html || ""), [html]);
  const products = names.length ? names.map((name) => {
    // Never assign another product's image or price through an approximate
    // match. Newsletter-only entries retain their real title and search link.
    const match = data?.products?.find((item) => item.name?.toLowerCase() === name.toLowerCase());
    return { ...match, id: name, name, amazonUrl: match?.amazonUrl || `https://www.amazon.com/s?k=${encodeURIComponent(name)}` };
  }) : (data?.products || []);
  useEffect(() => {
    const abort = new AbortController();
    fetch("/api/products", { signal: abort.signal }).then((response) => {
      if (!response.ok) throw new Error("Unavailable");
      return response.json();
    }).then((next) => {
      if (!abort.signal.aborted) setData({ ...next, products: Array.isArray(next.products) ? next.products : [] });
    }).catch(() => { if (!abort.signal.aborted) setFailed(true); });
    return () => abort.abort();
  }, []);
  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);
  return createPortal(<dialog ref={dialog} className="m-shop-dialog" aria-labelledby={headingId}
    onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClick={(event) => { if (event.target === event.currentTarget) {
      const rect = event.currentTarget.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose();
    } }}>
    <header className="m-shop-head"><div><span>DINELLI’S CAFÉ</span><h2 id={headingId}>On the shelf</h2></div>
      <button type="button" onClick={onClose} aria-label="Close the shop">×</button></header>
    <div className="m-shop-content">
      {selectedName && <a className="m-shop-selected" href={`https://www.amazon.com/s?k=${encodeURIComponent(selectedName)}`}
        target="_blank" rel="noopener noreferrer"><span>FROM THE PAPER</span><strong>{selectedName}</strong><span>View on Amazon ↗</span></a>}
      {!data && !products.length && !failed && <p role="status">Opening the shelf…</p>}
      {failed && <p role="status">Photos are unavailable. The newsletter’s product links remain available.</p>}
      <div className="m-shop-grid">{products.map((product) => {
        let href;
        try { const url = new URL(product.amazonUrl); if (url.protocol === "https:" && /(^|\.)(amazon\.com|amzn\.to)$/i.test(url.hostname)) href = url.href; } catch { /* Invalid source links stay hidden. */ }
        if (!href) return null;
        return <a key={product.id || product.name} href={href} target="_blank" rel="noopener noreferrer"
          className={`m-shop-product${product.name === selectedName ? " is-selected" : ""}`}>
          <div className="m-shop-photo">{product.image ? <img src={product.image} alt="" loading="lazy" /> : <span aria-hidden="true">{product.emoji || "🛍"}</span>}</div>
          <strong>{product.title || product.name}</strong><span>{product.price || "View on Amazon ↗"}</span>
        </a>;
      })}</div>
      {data?.collectedAt && products.some(({ price }) => price) && <p className="m-shop-note">Photos and prices seen on Amazon on {
        new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(data.collectedAt))
      } (New York). Prices can change.</p>}
      {data && !products.length && <p>No products are available in this edition.</p>}
    </div>
  </dialog>, document.body);
}
