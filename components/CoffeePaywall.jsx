"use client";

import { useEffect, useState } from "react";
import styles from "./CoffeePaywall.module.css";

// After a short free look, a white card asks for a $1 coffee to read and
// chat today. Shown only when the server says payments are set up and this
// visitor has not bought today's coffee yet.
export default function CoffeePaywall() {
  const [offer, setOffer] = useState(null);
  const [notPaid, setNotPaid] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let timer = null;
    const params = new URLSearchParams(window.location.search);
    const returnedUnpaid = params.get("coffee") === "not-paid";
    if (returnedUnpaid) setNotPaid(true);
    fetch("/api/coffee/status", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((status) => {
        if (cancelled || !status?.enabled || status.unlocked || !status.paymentLink) return;
        const wait = returnedUnpaid ? 0 : Math.max(0, Number(status.freeSeconds) || 15) * 1000;
        timer = setTimeout(() => setOffer(status.paymentLink), wait);
      })
      .catch(() => {});
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, []);

  useEffect(() => {
    if (!offer) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previous; };
  }, [offer]);

  if (!offer) return null;

  return (
    <div className={styles.backdrop} role="dialog" aria-modal="true" aria-labelledby="coffee-title">
      <div className={styles.card}>
        <CoffeeCup />
        <h2 id="coffee-title" className={styles.title}>If you want to read and chat today, buy a coffee.</h2>
        <DollarBill />
        <p className={styles.price}>$1 · open all day, until midnight in New York</p>
        <a className={`${styles.pay} ${styles.apple}`} href={offer} aria-label="Pay $1 with Apple Pay">
          <AppleMark /> Pay
        </a>
        <a className={`${styles.pay} ${styles.google}`} href={offer} aria-label="Pay $1 with Google Pay">
          <GoogleMark /> Pay
        </a>
        {notPaid && <p className={styles.error} role="alert">The payment did not go through. Try again?</p>}
        <p className={styles.fine}>Secure payment by Stripe. Cards work too.</p>
      </div>
    </div>
  );
}

function CoffeeCup() {
  return (
    <svg className={styles.cup} width="44" height="40" viewBox="0 0 44 40" aria-hidden="true">
      <path d="M14 3c-2 3 2 4 0 7M21 3c-2 3 2 4 0 7M28 3c-2 3 2 4 0 7" fill="none" stroke="#b07a4f" strokeWidth="2" strokeLinecap="round" />
      <path d="M5 14h30v9a12 12 0 0 1-12 12h-6A12 12 0 0 1 5 23z" fill="#6b3f26" />
      <path d="M35 17h2.5a5 5 0 0 1 0 10H34" fill="none" stroke="#6b3f26" strokeWidth="3" />
      <rect x="2" y="36" width="36" height="3" rx="1.5" fill="#d9c3ad" />
    </svg>
  );
}

// An illustrated one-dollar note, not a copy of a real bill: a coffee cup
// sits where the portrait would be.
function DollarBill() {
  return (
    <svg className={styles.bill} viewBox="0 0 320 136" role="img" aria-label="One dollar">
      <rect x="1" y="1" width="318" height="134" rx="8" fill="#e6efdc" stroke="#5d7a4a" strokeWidth="2" />
      <rect x="10" y="10" width="300" height="116" rx="4" fill="none" stroke="#7d9867" strokeWidth="1.5" strokeDasharray="3 3" />
      <text x="24" y="40" fontFamily="Georgia, serif" fontSize="26" fontWeight="700" fill="#3f5a2f">1</text>
      <text x="284" y="40" fontFamily="Georgia, serif" fontSize="26" fontWeight="700" fill="#3f5a2f">1</text>
      <text x="24" y="118" fontFamily="Georgia, serif" fontSize="26" fontWeight="700" fill="#3f5a2f">1</text>
      <text x="284" y="118" fontFamily="Georgia, serif" fontSize="26" fontWeight="700" fill="#3f5a2f">1</text>
      <text x="160" y="28" textAnchor="middle" fontFamily="Georgia, serif" fontSize="11" letterSpacing="2" fill="#3f5a2f">DINELLI’S CAFÉ</text>
      <ellipse cx="160" cy="68" rx="34" ry="30" fill="#f4f8ef" stroke="#5d7a4a" strokeWidth="1.5" />
      <path d="M146 58h24v8a10 10 0 0 1-10 10h-4a10 10 0 0 1-10-10z" fill="#5d7a4a" />
      <path d="M170 60h3a4 4 0 0 1 0 8h-3" fill="none" stroke="#5d7a4a" strokeWidth="2.5" />
      <path d="M153 50c-1.5 2 1.5 3 0 5M160 50c-1.5 2 1.5 3 0 5M167 50c-1.5 2 1.5 3 0 5" fill="none" stroke="#5d7a4a" strokeWidth="1.5" strokeLinecap="round" />
      <text x="160" y="118" textAnchor="middle" fontFamily="Georgia, serif" fontSize="15" letterSpacing="3" fill="#3f5a2f">ONE DOLLAR</text>
    </svg>
  );
}

function AppleMark() {
  return (
    <svg width="17" height="20" viewBox="0 0 17 20" aria-hidden="true" fill="currentColor">
      <path d="M14.1 10.6c0-2.6 2.1-3.8 2.2-3.9-1.2-1.8-3.1-2-3.7-2-1.6-.2-3.1.9-3.9.9-.8 0-2-.9-3.4-.9C3.6 4.8 2 5.8 1.1 7.4c-1.8 3.2-.5 7.8 1.3 10.4.9 1.3 1.9 2.7 3.3 2.6 1.3-.1 1.8-.8 3.4-.8 1.6 0 2 .8 3.4.8 1.4 0 2.3-1.3 3.2-2.6 1-1.5 1.4-2.9 1.4-3-.1 0-2.9-1.1-3-4.2zM11.6 3c.7-.9 1.2-2.1 1.1-3.3-1 0-2.3.7-3 1.6-.7.8-1.2 2-1.1 3.2 1.1.1 2.3-.6 3-1.5z" />
    </svg>
  );
}

function GoogleMark() {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
      <path d="M19.6 10.2c0-.7-.1-1.4-.2-2H10v3.8h5.4a4.6 4.6 0 0 1-2 3v2.5h3.2c1.9-1.7 3-4.3 3-7.3z" fill="#4285F4" />
      <path d="M10 20c2.7 0 5-.9 6.6-2.4l-3.2-2.5c-.9.6-2 1-3.4 1-2.6 0-4.8-1.8-5.6-4.1H1.1v2.6A10 10 0 0 0 10 20z" fill="#34A853" />
      <path d="M4.4 12c-.2-.6-.3-1.3-.3-2s.1-1.4.3-2V5.4H1.1A10 10 0 0 0 0 10c0 1.6.4 3.1 1.1 4.6z" fill="#FBBC05" />
      <path d="M10 4c1.5 0 2.8.5 3.8 1.5l2.9-2.9A10 10 0 0 0 1.1 5.4L4.4 8C5.2 5.7 7.4 4 10 4z" fill="#EA4335" />
    </svg>
  );
}
