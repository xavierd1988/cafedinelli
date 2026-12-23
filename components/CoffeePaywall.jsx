"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import styles from "./CoffeePaywall.module.css";

// After a short free look, Mike asks for a $2 coffee to read and chat for 12
// hours. Readers who already had a coffee also see a rolled newspaper, a month
// at $9.99; once a month is over, a year is offered too (the server says which,
// see coffeeRegular). The $2 bill is always there. Shown only when payments are set up and this visitor has
// no coffee running. With ?coffee=preview, preview-month or preview-year the
// window shows anyway, so the owner can see each offer on the live site; its
// buttons then go nowhere and it closes with Escape.
const PREVIEW_LINK = "#coffee-preview";
const PREVIEWS = { preview: "coffee", "preview-month": "coffee-month", "preview-year": "coffee-month-year" };
const FREE_LOOK_MS = 20000;

export default function CoffeePaywall() {
  // What is offered: { kind, coffee, month, year, preview }, links included.
  const [offer, setOffer] = useState(null);
  const [notPaid, setNotPaid] = useState(false);
  // The coffee running here: its pass key (CAFE-7K4M) and when it ends.
  const [coffee, setCoffee] = useState(null);
  const [showKey, setShowKey] = useState(false);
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
    const previewKind = PREVIEWS[params.get("coffee")];
    if (previewKind) {
      const preview = { kind: previewKind, coffee: PREVIEW_LINK, month: PREVIEW_LINK, year: PREVIEW_LINK, preview: true };
      timer = setTimeout(() => setOffer(preview), previewKind === "coffee" ? freeLookLeftHere(FREE_LOOK_MS) : 0);
      return () => clearTimeout(timer);
    }
    const check = () => fetch("/api/coffee/status", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((status) => {
        if (cancelled || !status?.enabled || !status.paymentLink) return;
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
  }, []);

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
    if (!coffee?.passKey) return null;
    return <PassKey passKey={coffee.passKey} endsAt={coffee.endsAt} open={showKey} setOpen={setShowKey} />;
  }

  // Mike speaks: the bubble starts at his mouth, to his right. Tapping him
  // opens a chat with him.
  const mike = (
    <div className={styles.mike}>
      <button type="button" className={styles.mikeButton} aria-label="Talk to Mike" onClick={() => setChat({ value: "", said: [], reply: null })}>
        <Barman />
      </button>
      <div className={styles.bubble}>
        <h2 id="coffee-title" className={styles.title}>{MIKE_LINES[offer.kind] || MIKE_LINES.coffee}</h2>
        <svg className={styles.tail} viewBox="0 0 20 22" aria-hidden="true">
          <path d="M0 0h4c0 9 3 16 16 22-9 1-16-1-20-5z" />
        </svg>
      </div>
    </div>
  );

  return (
    <div className={styles.backdrop} role="dialog" aria-modal="true" aria-labelledby="coffee-title">
      <div className={styles.card} ref={cardRef} style={shift.x || shift.y ? { transform: `translate(${shift.x}px, ${shift.y}px)` } : undefined}>
        {offer.kind === "coffee" ? (
          <>
            {/* Mike stands behind the bill: his head and shoulders rise above it. */}
            <div className={styles.stage} ref={stageRef}>
              {mike}
              <DollarBill />
            </div>
            <PayButtons href={offer.coffee} />
          </>
        ) : (
          <div className={`${styles.pair} ${offer.kind === "coffee-month-year" ? styles.trio : ""}`} ref={stageRef}>
            <div className={styles.side}>
              <div className={styles.stage}>
                {mike}
                <DollarBill />
              </div>
              <PayButtons href={offer.coffee} />
            </div>
            <span className={styles.or}>or</span>
            <div className={styles.side}>
              <div className={styles.stage}>
                <Paper href={offer.month} price="$9.99" time={offer.kind === "coffee-month" ? "Monthly" : "1 month"} />
              </div>
              <PaperButton href={offer.month} price="$9.99" time="1 month" />
            </div>
            {offer.kind === "coffee-month-year" && (
              <>
                <span className={styles.or}>or</span>
                <div className={styles.side}>
                  <div className={styles.stage}>
                    <Paper href={offer.year} price="$39.99" time="1 year" stack />
                  </div>
                  <PaperButton href={offer.year} price="$39.99" time="1 year" />
                </div>
              </>
            )}
          </div>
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

const MIKE_LINES = {
  coffee: (
    <>
      A lucky $2 to support an independent initiative. If you want to read{" "}
      <span className={styles.real}>REAL</span> news and chat, buy us a coffee{" "}
      <span className={styles.emoji} aria-hidden="true">☕</span>
    </>
  ),
  "coffee-month": (
    <>
      Good to see you again! $2 or monthly?{" "}
      <span className={styles.emoji} aria-hidden="true">🗞️</span>
    </>
  ),
  "coffee-month-year": (
    <>
      Welcome back! A coffee, a month, or the whole year?{" "}
      <span className={styles.emoji} aria-hidden="true">🗞️</span>
    </>
  )
};

function PayButtons({ href }) {
  return (
    <div className={styles.buttons}>
      <a className={`${styles.pay} ${styles.apple}`} href={href} aria-label="Pay $2 with Apple Pay">
        <AppleMark /> Pay
      </a>
      <a className={`${styles.pay} ${styles.stripe}`} href={href} aria-label="Pay $2 with Stripe">
        Pay with <StripeWord />
      </a>
    </div>
  );
}

function PaperButton({ href, price, time }) {
  return (
    <div className={styles.buttons}>
      <a className={`${styles.pay} ${styles.paperPay}`} href={href}>{time} · {price}</a>
    </div>
  );
}

// The café's paper, rolled up with a red band: a month. Three of them tied
// together: a year. The price is written on it, and it opens the payment.
function Paper({ href, price, time, stack = false }) {
  return (
    <a className={styles.paper} href={href} aria-label={`${time} for ${price}`}>
      <svg viewBox={stack ? "0 -8 440 176" : "0 36 440 116"} aria-hidden="true">
        <defs>
          <linearGradient id="coffee-roll" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#cfc6b2" />
            <stop offset="0.28" stopColor="#fbf7ec" />
            <stop offset="0.62" stopColor="#efe8d6" />
            <stop offset="1" stopColor="#a89d86" />
          </linearGradient>
          <linearGradient id="coffee-band" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#8e1414" />
            <stop offset="0.3" stopColor="#e23a32" />
            <stop offset="1" stopColor="#7c0f0f" />
          </linearGradient>
        </defs>
        {stack && <Roll y={-44} scale={0.94} />}
        {stack && <Roll y={-22} scale={0.97} />}
        <Roll y={stack ? 14 : 0} />
        <text x="196" y={(stack ? 14 : 0) + 86} className={styles.paperName}>DINELLI&apos;S CAFÉ</text>
        <text x="196" y={(stack ? 14 : 0) + 122} className={styles.paperPrice}>{time} {price}</text>
        <rect x="336" y={stack ? 6 : 38} width="20" height={stack ? 158 : 112} rx="5" fill="url(#coffee-band)" />
      </svg>
    </a>
  );
}

function Roll({ y, scale = 1 }) {
  return (
    <g transform={`translate(${(1 - scale) * 220} ${y}) scale(${scale} 1)`}>
      <path d="M26 40H410a18 54 0 0 1 0 108H26a18 54 0 0 1 0-108z" fill="url(#coffee-roll)" stroke="#8f856f" />
      <path d="M44 52H400M44 136H400" stroke="#6f6753" strokeWidth="1.5" strokeDasharray="38 5 22 5" opacity="0.55" />
      <ellipse cx="410" cy="94" rx="18" ry="54" fill="#e6dec9" stroke="#8f856f" />
      <path d="M410 52a13 42 0 1 0 11 42a9 30 0 1 0-11 28a6 20 0 1 0-5-26" fill="none" stroke="#8f856f" strokeWidth="1.6" />
    </g>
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
function DollarBill() {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img className={styles.bill} src="/coffee/two-dollar-bill.jpg" width="720" height="305" alt="Two dollar bill" />
  );
}

function AppleMark() {
  return (
    <svg width="21" height="25" viewBox="0 0 17 20" aria-hidden="true" fill="currentColor">
      <path d="M14.1 10.6c0-2.6 2.1-3.8 2.2-3.9-1.2-1.8-3.1-2-3.7-2-1.6-.2-3.1.9-3.9.9-.8 0-2-.9-3.4-.9C3.6 4.8 2 5.8 1.1 7.4c-1.8 3.2-.5 7.8 1.3 10.4.9 1.3 1.9 2.7 3.3 2.6 1.3-.1 1.8-.8 3.4-.8 1.6 0 2 .8 3.4.8 1.4 0 2.3-1.3 3.2-2.6 1-1.5 1.4-2.9 1.4-3-.1 0-2.9-1.1-3-4.2zM11.6 3c.7-.9 1.2-2.1 1.1-3.3-1 0-2.3.7-3 1.6-.7.8-1.2 2-1.1 3.2 1.1.1 2.3-.6 3-1.5z" />
    </svg>
  );
}

function StripeWord() {
  return <span className={styles.stripeWord}>stripe</span>;
}
