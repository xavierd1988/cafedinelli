"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import styles from "./CoffeePaywall.module.css";

// After a short free look, a white card asks for a $1 coffee to read and
// chat today. Shown only when the server says payments are set up and this
// visitor has not bought today's coffee yet.
export default function CoffeePaywall() {
  const [offer, setOffer] = useState(null);
  const [notPaid, setNotPaid] = useState(false);
  const [shiftX, setShiftX] = useState(0);
  const stageRef = useRef(null);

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

  // On wide screens the bill sits in front of the paper (the daily report):
  // two thirds of it over the paper, the last third reaching into the café.
  useLayoutEffect(() => {
    if (!offer) return;
    const place = () => {
      const paper = document.getElementById("the-paper");
      const stage = stageRef.current;
      if (!paper || !stage || window.innerWidth < 1000) { setShiftX(0); return; }
      const box = paper.getBoundingClientRect();
      if (box.width < 300 || box.right <= 0) { setShiftX(0); return; }
      const billWidth = stage.offsetWidth;
      const centerX = box.right - billWidth / 6;
      const half = billWidth / 2 + 16;
      const clamped = Math.min(Math.max(centerX, half), window.innerWidth - half);
      setShiftX(Math.round(clamped - window.innerWidth / 2));
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [offer]);

  if (!offer) return null;

  return (
    <div className={styles.backdrop} role="dialog" aria-modal="true" aria-labelledby="coffee-title">
      <div className={styles.card} style={shiftX ? { transform: `translateX(${shiftX}px)` } : undefined}>
        {/* Mike, the barman, says it in a café speech bubble. */}
        <div className={styles.bubble}>
          <CoffeeCup />
          <h2 id="coffee-title" className={styles.title}>If you want to read <span className={styles.real}>real</span> news and chat, buy a coffee.</h2>
        </div>
        {/* Mike stands behind the bill: his head and shoulders rise above it. */}
        <div className={styles.stage} ref={stageRef}>
          <Barman />
          <DollarBill />
        </div>
        <div className={styles.buttons}>
        <a className={`${styles.pay} ${styles.apple}`} href={offer} aria-label="Pay $1 with Apple Pay">
          <AppleMark /> Pay
        </a>
        <a className={`${styles.pay} ${styles.stripe}`} href={offer} aria-label="Pay $1 with Stripe">
          Pay with <StripeWord />
        </a>
        </div>
        {notPaid && <p className={styles.error} role="alert">The payment did not go through. Try again?</p>}
      </div>
    </div>
  );
}

// Same black silhouette as Mike behind the bar: a round head on shoulders.
function Barman() {
  return (
    <svg className={styles.barman} viewBox="0 0 70 78" aria-hidden="true">
      <circle cx="35" cy="15" r="12" fill="#000" />
      <path d="M29.5 24h11v8h-11z" fill="#000" />
      <path d="M16 78V48c0-10 8-17 19-17s19 7 19 17v30z" fill="#000" />
    </svg>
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

// The real one-dollar note (public-domain photo, Wikimedia Commons), shown on
// one side and well under its printed size, as US rules for bill images ask.
function DollarBill() {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img className={styles.bill} src="/coffee/one-dollar-bill.jpg" width="720" height="307" alt="One dollar bill" />
  );
}

function AppleMark() {
  return (
    <svg width="17" height="20" viewBox="0 0 17 20" aria-hidden="true" fill="currentColor">
      <path d="M14.1 10.6c0-2.6 2.1-3.8 2.2-3.9-1.2-1.8-3.1-2-3.7-2-1.6-.2-3.1.9-3.9.9-.8 0-2-.9-3.4-.9C3.6 4.8 2 5.8 1.1 7.4c-1.8 3.2-.5 7.8 1.3 10.4.9 1.3 1.9 2.7 3.3 2.6 1.3-.1 1.8-.8 3.4-.8 1.6 0 2 .8 3.4.8 1.4 0 2.3-1.3 3.2-2.6 1-1.5 1.4-2.9 1.4-3-.1 0-2.9-1.1-3-4.2zM11.6 3c.7-.9 1.2-2.1 1.1-3.3-1 0-2.3.7-3 1.6-.7.8-1.2 2-1.1 3.2 1.1.1 2.3-.6 3-1.5z" />
    </svg>
  );
}

function StripeWord() {
  return <span className={styles.stripeWord}>stripe</span>;
}
