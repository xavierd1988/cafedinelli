"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { trackPriceWindow, trackTour } from "../lib/analytics.js";
import { shouldTour, tourIsDone, tourIsOff } from "../lib/cafeTour.js";
import CafeTour from "./CafeTour.jsx";
import styles from "./CoffeePaywall.module.css";

// After a short free look, Mike asks for a $2 coffee to read and chat for 12
// hours. Readers back on another day after a coffee also see a pile of papers, a month
// at $9.99; once a month is over, a golden card, a year, too (the server says which,
// see coffeeRegular). The $2 bill is always there. Shown only when payments are on (see coffeeConfig) and this
// visitor has no coffee running. With ?coffee=preview, preview-month or preview-year the
// window shows anyway, so the owner can see each offer on the live site; its
// buttons then go nowhere and it closes with Escape.
const PREVIEW_LINK = "#coffee-preview";
const PREVIEWS = { preview: "coffee", "preview-month": "coffee-month", "preview-year": "coffee-month-year" };
const FREE_LOOK_MS = 75_000; // same as FREE_LOOK_SECONDS in lib/coffeePass.js

export default function CoffeePaywall() {
  // What is offered: { kind, coffee, month, year, preview }, links included.
  const [offer, setOffer] = useState(null);
  const [notPaid, setNotPaid] = useState(false);
  // The coffee running here: its pass key (CAFE-7K4M) and when it ends.
  const [coffee, setCoffee] = useState(null);
  const [showKey, setShowKey] = useState(false);
  // The opening tour, once per device: null until we know, then "first" or
  // "preview" while it shows, then "over". The free look starts after it.
  const [tour, setTour] = useState(null);
  // "I already have a pass key": the box to type it on another device.
  const [keyBox, setKeyBox] = useState(null);
  // The chat with Mike, opened by tapping him: the reader's messages so far.
  const [chat, setChat] = useState(null);
  const [shift, setShift] = useState({ x: 0, y: 0 });
  const stageRef = useRef(null);
  const cardRef = useRef(null);
  const shiftRef = useRef({ x: 0, y: 0 });
  const scrolledRef = useRef(false);

  useEffect(() => {
    if (insideCafeApp()) return;
    const step = new URLSearchParams(window.location.search).get("coffee");
    // ?coffee=preview-guide shows the tour, without marking it as seen. Back
    // from paying, or on the owner's other previews, there is no tour.
    if (step === "preview-guide") { setTour("preview"); return; }
    const off = tourIsOff();
    const due = !step && shouldTour();
    // With ?tour=off the free look simply starts at once (see tourIsOff).
    if (due && off) trackTour("tour_off");
    setTour(due && !off ? "first" : "over");
  }, []);

  useEffect(() => {
    if (tour !== "over") return;
    // Inside the iOS app the coffee is an In-App Purchase with its own
    // window (App Store rules), so this Stripe window never shows there.
    if (insideCafeApp()) return;
    let cancelled = false;
    let timer = null;
    const params = new URLSearchParams(window.location.search);
    const returnedUnpaid = params.get("coffee") === "not-paid";
    const justPaid = params.get("coffee") === "paid";
    if (justPaid || returnedUnpaid) {
      params.delete("coffee");
      const query = params.toString();
      window.history.replaceState(null, "", window.location.pathname + (query ? `?${query}` : "") + window.location.hash);
    }
    if (returnedUnpaid) setNotPaid(true);
    // ?coffee=preview-key shows the pass key card with a sample key.
    if (params.get("coffee") === "preview-key") {
      setCoffee({ passKey: "CAFE-7K4M", endsAt: Date.now() + 12 * 3600 * 1000 });
      setShowKey(true);
      return;
    }
    if (params.get("coffee") === "preview-guide") return;
    const previewKind = PREVIEWS[params.get("coffee")];
    if (previewKind) {
      const preview = { kind: previewKind, coffee: PREVIEW_LINK, month: PREVIEW_LINK, year: PREVIEW_LINK, preview: true };
      timer = setTimeout(() => setOffer(preview), previewKind === "coffee" ? freeLookLeftHere(FREE_LOOK_MS) : 0);
      return () => clearTimeout(timer);
    }
    // /c/<name> links land with utm_medium=paid: the server then gives a first coffee.
    const statusUrl = params.get("utm_medium") === "paid" ? "/api/coffee/status?from=ad" : "/api/coffee/status";
    const check = () => fetch(statusUrl, { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((status) => {
        // While the café is free, only a reader who already paid sees something: their pass key.
        if (cancelled || !(status?.passKey || (status?.enabled && status.paymentLink))) return;
        setCoffee(status.unlocked ? { passKey: status.passKey, endsAt: status.coffeeEndsAt } : null);
        if (status.unlocked) {
          // Right after paying, the pass key shows big, to copy down.
          if (justPaid && status.passKey) setShowKey(true);
          // Look again when the 12 hours are over, even if the tab stays open.
          const left = Number(status.coffeeSeconds);
          // (A month is longer than a timer can hold, so at most a day at a time.)
          if (Number.isFinite(left) && left > 0) timer = setTimeout(check, Math.min(left * 1000 + 1000, 24 * 3600 * 1000));
          return;
        }
        const serverLeft = Number(status.freeSeconds);
        const left = Number.isFinite(serverLeft) ? Math.max(0, serverLeft) * 1000 : FREE_LOOK_MS;
        // The server's count (a signed cookie) wins; this browser's own note
        // also counts, so neither a reload nor clearing one of them resets it.
        const wait = returnedUnpaid ? 0 : Math.min(left, freeLookLeftHere(FREE_LOOK_MS));
        const next = { kind: status.offer || "coffee", coffee: status.paymentLink, month: status.monthLink, year: status.yearLink };
        timer = setTimeout(() => setOffer(next), wait);
      })
      .catch(() => {});
    check();
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [tour]);

  // While the window blocks a reader, look again now and then: if the coffee
  // was just paid from another browser on the same connection, it opens here.
  useEffect(() => {
    if (!offer || offer.preview) return;
    const timer = setInterval(() => {
      fetch("/api/coffee/status", { cache: "no-store" })
        .then((response) => (response.ok ? response.json() : null))
        .then((status) => {
          if (!status?.unlocked) return;
          setCoffee({ passKey: status.passKey, endsAt: status.coffeeEndsAt });
          setKeyBox(null);
          setChat(null);
          setOffer(null);
        })
        .catch(() => {});
    }, 15000);
    return () => clearInterval(timer);
  }, [offer]);

  const openWithKey = (event) => {
    event.preventDefault();
    if (!keyBox || keyBox.busy) return;
    if (offer.preview) { setKeyBox({ ...keyBox, error: "Preview: nothing to open." }); return; }
    setKeyBox({ ...keyBox, busy: true, error: null });
    fetch("/api/coffee/key", {
      method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: keyBox.value })
    })
      .then((response) => response.json().catch(() => ({})))
      .then((result) => {
        if (result?.unlocked) { window.location.reload(); return; }
        const error = {
          wrong: "That pass key does not work. Check each letter and try again.",
          tries: "Too many tries. Wait ten minutes, then try again.",
          full: "This pass key is already used on too many devices."
        }[result?.error] || "Something went wrong. Try again in a moment.";
        setKeyBox((box) => ({ ...box, busy: false, error }));
      })
      .catch(() => setKeyBox((box) => ({ ...box, busy: false, error: "Something went wrong. Try again in a moment." })));
  };

  // Mike answers "tuff day" or "tough day" with a free coffee, and nothing else.
  const tellMike = (event) => {
    event.preventDefault();
    const text = chat?.value.trim();
    if (!text || chat.reply) return;
    setChat((now) => ({ ...now, value: "", said: [...now.said, text] }));
    if (offer.preview) return;
    trackPriceWindow("mike_message", { offer: offer.kind });
    fetch("/api/coffee/mike", {
      method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: text })
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((result) => {
        if (!result?.unlocked) return;
        setChat((now) => (now ? { ...now, reply: result.reply } : now));
        setTimeout(() => window.location.reload(), 3500);
      })
      .catch(() => {});
  };

  // Measured for the real window only, never for the owner's previews.
  useEffect(() => {
    if (offer && !offer.preview) trackPriceWindow("price_window_view", { offer: offer.kind });
  }, [offer]);

  const notePayClick = (event) => {
    const link = event.target.closest?.("a[href]");
    if (!link || offer.preview) return;
    const plan = ["coffee", "month", "year"].find((name) => offer[name] === link.getAttribute("href"));
    // Where they tapped: the bill, Mike's words, or else a button.
    if (plan) trackPriceWindow("pay_click", { offer: plan, payTarget: link.dataset.pay || "button" });
  };

  // The preview can be closed with Escape; the real window cannot.
  useEffect(() => {
    if (!offer?.preview) return;
    const close = (event) => { if (event.key === "Escape") setOffer(null); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [offer]);

  useEffect(() => {
    if (!offer) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previous; };
  }, [offer]);

  // On wide screens the whole set stands in front of the paper (the daily
  // report): two thirds of the bill on it, the last third reaching the café.
  useLayoutEffect(() => {
    if (!offer) return;
    const apply = (next) => { shiftRef.current = next; setShift(next); };
    const place = () => {
      const paper = document.getElementById("the-paper");
      const stage = stageRef.current;
      const card = cardRef.current;
      if (!paper || !stage || !card || window.innerWidth < 1000) { apply({ x: 0, y: 0 }); return; }
      const box = paper.getBoundingClientRect();
      if (box.width < 300 || box.right <= 0) { apply({ x: 0, y: 0 }); return; }
      const billWidth = stage.offsetWidth;
      // Two thirds of the bill over the paper, the last third into the café.
      const centerX = box.right - billWidth / 6;
      const half = billWidth / 2 + 16;
      const clamped = Math.min(Math.max(centerX, half), window.innerWidth - half);
      // Mike's head must sit below the paper's navy masthead, not on it.
      const cardBox = card.getBoundingClientRect();
      const naturalTop = stage.getBoundingClientRect().top - shiftRef.current.y;
      const naturalBottom = cardBox.bottom - shiftRef.current.y;
      const below = darkBandsBottom(paper, naturalTop) + 14;
      const room = window.innerHeight - 12 - naturalBottom;
      const y = Math.max(0, Math.min(below - naturalTop, room));
      apply({ x: Math.round(clamped - window.innerWidth / 2), y: Math.round(y) });
      // Short window: no room to move lower, so the edition scrolls instead
      // and its dark title block slides up above Mike's head. Done once.
      if (!scrolledRef.current && naturalTop + y < below) {
        scrolledRef.current = true;
        if (scrollDarkBandsAbove(paper, naturalTop + y)) requestAnimationFrame(place);
      }
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [offer]);

  if (!offer) {
    const endTour = () => { if (tour === "first") tourIsDone(); setTour("over"); };
    return (
      <>
        {coffee?.passKey && <PassKey passKey={coffee.passKey} endsAt={coffee.endsAt} open={showKey} setOpen={setShowKey} />}
        {(tour === "first" || tour === "preview") && <CafeTour onEnd={endTour} measured={tour === "first"} />}
      </>
    );
  }

  // Mike speaks: the bubble starts at his mouth, to his right. Tapping him
  // opens a chat with him; tapping his words about the $2 opens the payment.
  const mike = (
    <div className={styles.mike}>
      <button type="button" className={styles.mikeButton} aria-label="Talk to Mike" onClick={() => setChat({ value: "", said: [], reply: null })}>
        <Barman />
      </button>
      <div className={styles.bubble}>
        <h2 id="coffee-title" className={styles.title}><MikeLine offer={offer} /></h2>
        <svg className={styles.tail} viewBox="0 0 20 22" aria-hidden="true">
          <path d="M0 0h4c0 9 3 16 16 22-9 1-16-1-20-5z" />
        </svg>
      </div>
    </div>
  );

  return (
    <div className={styles.backdrop} role="dialog" aria-modal="true" aria-labelledby="coffee-title" onClickCapture={notePayClick}>
      <div className={styles.card} ref={cardRef} style={shift.x || shift.y ? { transform: `translate(${shift.x}px, ${shift.y}px)` } : undefined}>
        {offer.kind === "coffee" ? (
          <>
            {/* Mike stands behind the bill: his head and shoulders rise above it. */}
            <div className={styles.stage} ref={stageRef}>
              {mike}
              <DollarBill href={offer.coffee} />
            </div>
            <PayButtons href={offer.coffee} />
          </>
        ) : (
          <>
            {/* The bill stays in the middle, as on the first day; a pile of
                papers, the month, lies on its corner, and a golden card, the
                year, joins it once a month is over. */}
            <div className={`${styles.stage} ${styles.desk}`} ref={stageRef}>
              {mike}
              <div className={styles.table}>
                <DollarBill href={offer.coffee} />
                <Pile href={offer.month} className={offer.kind === "coffee-month" ? styles.alone : styles.left} />
                {offer.kind === "coffee-month-year" && <GoldCard href={offer.year} />}
              </div>
            </div>
            <div className={styles.row}>
              <PayButtons href={offer.coffee} />
              <div className={styles.buttons}>
                <PaperButton href={offer.month} price="$9.99" time="1 month" />
                {offer.kind === "coffee-month-year" && <PaperButton href={offer.year} price="$39.99" time="1 year" />}
              </div>
            </div>
          </>
        )}
        {offer.kind !== "coffee" && <p className={styles.once}>One payment. It never renews on its own.</p>}
        {notPaid && <p className={styles.error} role="alert">The payment did not go through. Try again?</p>}
        {!keyBox && (
          <button type="button" className={styles.elsewhere} onClick={() => setKeyBox({ value: "", error: null, busy: false })}>
            I already have a pass key
          </button>
        )}
      </div>
      {/* Its own window in the middle of the screen, outside the moving card,
          so the box, the message and the button are always in view. */}
      {keyBox && (
        <div className={styles.keyVeil}>
          <form className={`${styles.keyCard} ${styles.keyBox}`} onSubmit={openWithKey}>
            <label htmlFor="coffee-key">Type the pass key you got when you paid</label>
            <input id="coffee-key" className={styles.keyInput} value={keyBox.value} autoFocus
              autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={20}
              placeholder="CAFE-7K4M" onChange={(event) => setKeyBox({ ...keyBox, value: event.target.value.toUpperCase(), error: null })} />
            {keyBox.error && <p className={styles.keyError} role="alert">{keyBox.error}</p>}
            <div className={styles.keyActions}>
              <button type="submit" className={styles.keyOpen} disabled={keyBox.busy || !keyBox.value.trim()}>
                {keyBox.busy ? "Opening…" : "Open my coffee"}
              </button>
              <button type="button" className={styles.elsewhere} onClick={() => setKeyBox(null)}>Cancel</button>
            </div>
          </form>
        </div>
      )}
      {chat && (
        <div className={styles.keyVeil}>
          <form className={styles.chat} onSubmit={tellMike} aria-label="Chat with Mike">
            <div className={styles.chatTop}>
              <strong>Mike</strong>
              <button type="button" className={styles.chatClose} onClick={() => setChat(null)} aria-label="Close the chat">✕</button>
            </div>
            <div className={styles.chatLines} role="log" aria-live="polite">
              <p className={styles.fromMike}>How are you?</p>
              {chat.said.map((text, index) => <p key={index} className={styles.fromMe}>{text}</p>)}
              {chat.reply && <p className={styles.fromMike}>{chat.reply}</p>}
            </div>
            <div className={styles.chatBar}>
              <input className={styles.chatInput} value={chat.value} autoFocus autoComplete="off" maxLength={200}
                placeholder="Message" aria-label="Your message to Mike" disabled={Boolean(chat.reply)}
                onChange={(event) => setChat({ ...chat, value: event.target.value })} />
              <button type="submit" className={styles.chatSend} disabled={!chat.value.trim() || Boolean(chat.reply)} aria-label="Send">↑</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

// Readers tap Mike's words as much as the buttons, so they lead to the payment
// too. On the first day the whole bubble does; later each offer he names opens
// its own, so nobody who taps "the whole year" lands on the $2 page.
function MikeLine({ offer }) {
  const { kind, coffee, month, year } = offer;
  if (kind === "coffee-month") {
    return (
      <>
        Good to see you again! <Words href={coffee}>$2</Words> or <Words href={month}>monthly</Words>?{" "}
        <span className={styles.emoji} aria-hidden="true">📰</span>
      </>
    );
  }
  if (kind === "coffee-month-year") {
    return (
      <>
        Welcome back! <Words href={coffee}>A coffee</Words>, <Words href={month}>a month</Words>, or{" "}
        <Words href={year}>the whole year</Words>?{" "}
        <span className={styles.emoji} aria-hidden="true">💳</span>
      </>
    );
  }
  return (
    <Words href={coffee} whole>
      A lucky $2 to support an independent initiative. If you want to read{" "}
      <span className={styles.real}>REAL</span> news and chat, buy us a coffee{" "}
      <span className={styles.emoji} aria-hidden="true">☕</span>
    </Words>
  );
}

function Words({ href, whole = false, children }) {
  return <a className={`${styles.words} ${whole ? styles.wholeBubble : ""}`} href={href} data-pay="words">{children}</a>;
}

// Both open the same Stripe page: it shows the wallet this browser has, and
// takes any card from readers who have neither.
function PayButtons({ href }) {
  return (
    <div className={styles.buttons}>
      <a className={`${styles.pay} ${styles.wallet}`} href={href} aria-label="Pay $2 with Apple Pay">
        <AppleMark /> Pay
      </a>
      <a className={`${styles.pay} ${styles.wallet}`} href={href} aria-label="Pay $2 with Google Pay">
        <GoogleMark /> Pay
      </a>
    </div>
  );
}

function PaperButton({ href, price, time }) {
  return <a className={`${styles.pay} ${styles.paperPay}`} href={href}>{time} · {price}</a>;
}

// A pile of folded papers tied with string: a month. Seen from the front and a
// little from above, with the front page on top and the price on a label.
const PILE = [[4, 0], [-5, 1], [6, 2], [-2, 3], [3, 4], [-6, 5], [0, 6]];

function Pile({ href, className }) {
  return (
    <a className={`${styles.paper} ${className}`} href={href} aria-label="1 month for $9.99">
      <svg viewBox="0 0 440 262" aria-hidden="true">
        <defs>
          <linearGradient id="coffee-fold" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#fdf9ef" />
            <stop offset="0.55" stopColor="#e9e1cd" />
            <stop offset="1" stopColor="#a1957c" />
          </linearGradient>
          <linearGradient id="coffee-page" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#ddd4bf" />
            <stop offset="1" stopColor="#fbf7ec" />
          </linearGradient>
        </defs>
        {PILE.slice().reverse().map(([x, row]) => (
          <g key={row} transform={`translate(${x} ${106 + row * 21})`}>
            <rect x="14" y="0" width="412" height="22" rx="10" fill="url(#coffee-fold)" stroke="#8f856f" strokeWidth="1.2" />
            <path d="M28 8H414M26 13.5H416" stroke="#8f856f" strokeWidth="0.9" opacity="0.6" />
          </g>
        ))}
        {/* The front page on top. */}
        <path d="M78 10H370L432 110Q433 117 424 117H24Q15 117 16 110Z" fill="url(#coffee-page)" stroke="#8f856f" strokeWidth="1.2" />
        <text transform="translate(224 50) scale(1 0.8)" className={styles.pileName}>DINELLI&apos;S CAFÉ</text>
        <path d="M66 58H382M63 62H385" stroke="#2a241b" strokeWidth="1.4" />
        <path d="M180 70H268L276 104H172Z" fill="#8d846f" />
        <path d="M184 98l22-16 16 10 20-14 26 20z" fill="#5d5545" />
        <path d="M58 72H168M55 79H166M51 86H164M47 93H162M43 100H160M280 72H390M282 79H393M284 86H397M286 93H401M288 100H405" stroke="#6f6753" strokeWidth="2" strokeDasharray="30 4 18 4" opacity="0.7" />
        {/* String around the pile. */}
        <path d="M112 10L84 117V254M336 10L364 117V254" fill="none" stroke="#7a5a34" strokeWidth="4" />
        <path d="M112 10L84 117V254M336 10L364 117V254" fill="none" stroke="#d9b98a" strokeWidth="2" strokeDasharray="5 3" />
        <rect x="100" y="146" width="248" height="68" rx="4" fill="#fffdf6" stroke="#b3201b" strokeWidth="3" />
        <text x="224" y="191" className={styles.pilePrice}>1 month $9.99</text>
      </svg>
    </a>
  );
}

// A regular's golden card, with the price on it: a year.
function GoldCard({ href }) {
  return (
    <a className={`${styles.paper} ${styles.right}`} href={href} aria-label="1 year for $39.99">
      <svg viewBox="0 0 440 278" aria-hidden="true">
        <defs>
          <linearGradient id="coffee-gold" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#fff0b0" />
            <stop offset="0.35" stopColor="#eec04a" />
            <stop offset="0.55" stopColor="#ffe89a" />
            <stop offset="1" stopColor="#b57a12" />
          </linearGradient>
        </defs>
        <rect x="4" y="4" width="432" height="270" rx="24" fill="url(#coffee-gold)" stroke="#8a5a08" strokeWidth="3" />
        <rect x="18" y="18" width="404" height="242" rx="14" fill="none" stroke="#8a5a08" strokeWidth="1.5" opacity="0.6" />
        <text x="220" y="66" className={styles.cardName}>DINELLI&apos;S CAFÉ</text>
        <text x="223" y="106" className={styles.cardRank}>REGULAR</text>
        <path d="M60 124H380" stroke="#8a5a08" opacity="0.6" />
        <rect x="82" y="146" width="276" height="68" rx="4" fill="#fffdf6" stroke="#b3201b" strokeWidth="3" />
        <text x="220" y="191" className={styles.pilePrice}>1 year $39.99</text>
        <text x="220" y="246" className={styles.cardNote}>Open every day for a year</text>
      </svg>
    </a>
  );
}

// The coffee's pass key: shown big right after paying, then behind a small
// "Pass key" button in the corner, so it can be copied down at any time.
function PassKey({ passKey, endsAt, open, setOpen }) {
  // A coffee ends at an hour; a month or a year, on a day.
  const long = endsAt && endsAt - Date.now() > 24 * 3600 * 1000;
  const until = !endsAt ? null : long
    ? new Date(endsAt).toLocaleDateString([], { year: "numeric", month: "long", day: "numeric" })
    : new Date(endsAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (!open) {
    return (
      <button type="button" className={styles.keyChip} onClick={() => setOpen(true)} aria-label="Show my coffee pass key">
        ☕ Pass key
      </button>
    );
  }
  return (
    <div className={styles.keyVeil} role="dialog" aria-modal="true" aria-labelledby="coffee-key-title">
      <div className={styles.keyCard}>
        <h2 id="coffee-key-title" className={styles.keyTitle}>{long ? "Welcome, regular ☕" : "Thank you for the coffee ☕"}</h2>
        <p>Your pass key:</p>
        <p className={`${styles.keyBig} ${passKey.length > 9 ? styles.keyLong : ""}`}>{passKey}</p>
        <p>
          Write it down. On another phone or computer, tap <strong>I already have a pass key</strong> and type it
          {until ? <> — it works until <strong>{until}</strong>.</> : "."}
        </p>
        <button type="button" className={styles.keyOpen} onClick={() => setOpen(false)}>OK, I wrote it down</button>
      </div>
    </div>
  );
}

// The iOS app marks its web view with window.dinellisCafeApp (from 1.5);
// earlier builds are known by their Terms of Use bridge, "cafeTerms".
function insideCafeApp() {
  try {
    return Boolean(window.dinellisCafeApp || window.webkit?.messageHandlers?.cafeTerms);
  } catch {
    return false;
  }
}

// This browser's note of when today's free look started (New York day), kept
// in localStorage. Returns the milliseconds left, at most `total`.
function freeLookLeftHere(total) {
  try {
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
    const now = Date.now();
    const saved = JSON.parse(window.localStorage.getItem("cafe-free-look") || "null");
    const startedAt = saved && saved.day === day && Number(saved.startedAt) <= now ? Number(saved.startedAt) : now;
    if (startedAt === now) window.localStorage.setItem("cafe-free-look", JSON.stringify({ day, startedAt }));
    return Math.max(0, Math.min(total, total - (now - startedAt)));
  } catch {
    return total;
  }
}

// The bottom of the dark bands at the top of the paper (the navy masthead,
// then the edition's own dark title block): Mike's black head would vanish on
// them. Only wide bands that start near the top of the set are counted.
function darkBandsBottom(paper, setTop) {
  const paperBox = paper.getBoundingClientRect();
  let bottom = paperBox.top;
  for (const el of paper.querySelectorAll("*")) {
    const box = el.getBoundingClientRect();
    if (box.width < paperBox.width * 0.5 || box.height < 20) continue;
    if (box.top > Math.max(setTop, bottom) + 60 || box.bottom > paperBox.top + paperBox.height * 0.6) continue;
    if (isDarkBackground(getComputedStyle(el))) bottom = Math.max(bottom, box.bottom);
  }
  return bottom;
}

// Scrolls the paper's own content so every dark band that would sit behind
// Mike's head ends just above it. The masthead itself does not scroll, so it
// is left alone. Returns true if anything moved.
function scrollDarkBandsAbove(paper, headTop) {
  const paperBox = paper.getBoundingClientRect();
  for (const el of paper.querySelectorAll("*")) {
    const box = el.getBoundingClientRect();
    if (box.width < paperBox.width * 0.5 || box.height < 20) continue;
    if (box.bottom + 14 <= headTop || box.top > headTop + 60) continue;
    if (!isDarkBackground(getComputedStyle(el))) continue;
    const scroller = scrollableAncestor(el, paper);
    if (!scroller) continue;
    const before = scroller.scrollTop;
    scroller.scrollTop = before + (box.bottom + 14 - headTop);
    return scroller.scrollTop !== before;
  }
  return false;
}

function scrollableAncestor(el, stop) {
  for (let node = el.parentElement; node && node !== stop.parentElement; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if ((overflow === "auto" || overflow === "scroll") && node.scrollHeight > node.clientHeight) return node;
  }
  return null;
}

function isDarkBackground(style) {
  const source = /gradient/.test(style.backgroundImage) ? style.backgroundImage : style.backgroundColor;
  const match = source.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/);
  if (!match) return false;
  const alpha = match[4] === undefined ? 1 : Number(match[4]);
  const light = Number(match[1]) * 0.3 + Number(match[2]) * 0.59 + Number(match[3]) * 0.11;
  return alpha > 0.5 && light < 90;
}

// Mike as a bar silhouette (.inside-silhouette in globals.css): a slim 42x80
// box with rounded top corners (48%) and 12px at the bottom, a round head at
// 18% height, solid black below 29px.
function Barman() {
  return (
    <svg className={styles.barman} viewBox="0 0 42 80" aria-hidden="true">
      <defs>
        <clipPath id="coffee-mike-shape">
          <path d="M0 38.4A20.16 38.4 0 0 1 20.16 0H21.84A20.16 38.4 0 0 1 42 38.4V68A12 12 0 0 1 30 80H12A12 12 0 0 1 0 68Z" />
        </clipPath>
      </defs>
      <g clipPath="url(#coffee-mike-shape)" fill="#000">
        <circle cx="21" cy="14.4" r="14.5" />
        <rect x="0" y="28.5" width="42" height="51.5" />
      </g>
    </svg>
  );
}

// The real two-dollar note (public-domain photo, Wikimedia Commons), shown on
// one side only; its size follows the US rules for bill pictures (see .bill).
// Tapping it opens the $2 payment, like the buttons.
function DollarBill({ href }) {
  return (
    <a className={styles.bill} href={href} data-pay="bill" aria-label="Pay $2 with the two dollar bill">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/coffee/two-dollar-bill.jpg" width="720" height="305" alt="" />
    </a>
  );
}

function AppleMark() {
  return (
    <svg width="21" height="25" viewBox="0 0 17 20" aria-hidden="true" fill="currentColor">
      <path d="M14.1 10.6c0-2.6 2.1-3.8 2.2-3.9-1.2-1.8-3.1-2-3.7-2-1.6-.2-3.1.9-3.9.9-.8 0-2-.9-3.4-.9C3.6 4.8 2 5.8 1.1 7.4c-1.8 3.2-.5 7.8 1.3 10.4.9 1.3 1.9 2.7 3.3 2.6 1.3-.1 1.8-.8 3.4-.8 1.6 0 2 .8 3.4.8 1.4 0 2.3-1.3 3.2-2.6 1-1.5 1.4-2.9 1.4-3-.1 0-2.9-1.1-3-4.2zM11.6 3c.7-.9 1.2-2.1 1.1-3.3-1 0-2.3.7-3 1.6-.7.8-1.2 2-1.1 3.2 1.1.1 2.3-.6 3-1.5z" />
    </svg>
  );
}

function GoogleMark() {
  return (
    <svg width="24" height="24" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}
