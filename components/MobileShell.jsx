"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useNickname } from "./NicknameContext.jsx";
import { isMuted, setMuted, subscribeMuted } from "../lib/sounds.js";
import { trackEvent, trackSeatTaken } from "../lib/analytics.js";
import { getNewsletterEdition } from "../lib/newsletterEdition.js";
import { withoutTitleBlock } from "../lib/newsletterTitle.js";
import { EDITION_REFRESH, fetchFreshJson, startVisibleRefresh } from "../lib/visibleRefresh.js";
import { darkPaper } from "../lib/darkPaper.js";
import MobileNewsletter from "./MobileNewsletter.jsx";
import FullscreenPanel, { FullscreenButton } from "./FullscreenPanel.jsx";
import { useCommunitySafety } from "./CommunitySafety.jsx";
import { hideWelcome, MIKE_MENTION, readWelcome, subscribeWelcome, wentOn, wroteAtBar } from "../lib/mikeWelcome.js";
import { filterCommunityPayload, MIKE_CONSENT_VERSION, readBlockedAuthors } from "../lib/communityClient.js";

const RECENT_LOCAL_TTL_MS = 6000;

// Codes météo WMO → icône emoji
const WMO_ICONS = {
  0: "☀", 1: "🌤", 2: "⛅", 3: "☁",
  45: "🌫", 48: "🌫",
  51: "🌦", 53: "🌦", 55: "🌦",
  61: "🌧", 63: "🌧", 65: "🌧",
  71: "❄", 73: "❄", 75: "❄", 77: "❄",
  80: "🌧", 81: "🌧", 82: "⛈",
  95: "⛈", 96: "⛈", 99: "⛈"
};

// firstEdition came with the page; firstHtml says it may be written in it as is.
export default function MobileShell({ firstEdition = null, firstHtml = false }) {
  const { nickname, setNickname } = useNickname();
  const { requestMikeConsent } = useCommunitySafety();
  const [mikeError, setMikeError] = useState("");
  const welcome = useSyncExternalStore(subscribeWelcome, readWelcome, () => "");
  const [nickDraft, setNickDraft] = useState("");
  const [newsletter, setNewsletter] = useState(firstEdition);
  const [newsletterLoading, setNewsletterLoading] = useState(!firstEdition);
  const [shopOpen, setShopOpen] = useState(false);
  const [editionNow, setEditionNow] = useState(null);
  const [chatDraft, setChatDraft] = useState("");
  const [chatBusy, setChatBusy] = useState(false);
  const [chatError, setChatError] = useState("");
  const [mikeQ, setMikeQ] = useState("");
  const [mikeBusy, setMikeBusy] = useState(false);
  const [mikeOpen, setMikeOpen] = useState(false);
  const [mikeThread, setMikeThread] = useState(null);
  // Si l'utilisateur ferme une sheet d'un thread dont il n'est pas le starter,
  // on retient l'id pour ne pas rouvrir auto à chaque poll. Reset quand un
  // nouveau thread démarre (id différent).
  const dismissedThreadIdRef = useRef(null);
  const [balloons, setBalloons] = useState([]);
  useEffect(() => {
    const hideBlocked = () => {
      const authors = new Set(readBlockedAuthors().map((entry) => entry.authorId));
      setBalloons((current) => current.filter((entry) => !authors.has(entry.authorId)));
    };
    window.addEventListener("cafe-blocklist-change", hideBlocked);
    window.addEventListener("storage", hideBlocked);
    return () => {
      window.removeEventListener("cafe-blocklist-change", hideBlocked);
      window.removeEventListener("storage", hideBlocked);
    };
  }, []);

  // Radio FIP
  const audioRef = useRef(null);
  const [radioPlaying, setRadioPlaying] = useState(false);
  const [radioTrack, setRadioTrack] = useState(null);

  // Pour ignorer les anciens messages qui arrivent au premier poll
  // (sinon une montgolfière par message historique = bordel visuel).
  const seenTimestampsRef = useRef(new Set());
  const initializedRef = useRef(false);
  // Une seule silhouette par IP — on garde le siège attribué au premier post
  // pour éviter des 409 sur les posts suivants (sinon le random pickerait
  // un autre siège et le serveur refuserait).
  const myStickySeatRef = useRef(null);
  // Dédup par contenu pour les messages qu'on vient d'envoyer localement :
  // le serveur leur donne un timestamp légèrement différent du Date.now()
  // client, donc le poll les redétecterait sinon comme nouveaux.
  const recentLocalRef = useRef(new Map()); // `${nick}|${msg}` → ts

  // Météo de New York (Open-Meteo), sans accès à la position du visiteur.
  const [weather, setWeather] = useState(null);

  // Mute du son d'ambiance (chimes seats + Mike). Persistant via localStorage.
  const [muted, setMutedState] = useState(false);
  useEffect(() => {
    setMutedState(isMuted());
    return subscribeMuted(setMutedState);
  }, []);

  useEffect(() => {
    setNickDraft(nickname);
  }, [nickname]);

  // La dernière édition peut être antérieure à aujourd'hui.
  useEffect(() => {
    return startVisibleRefresh(async (signal) => {
      const data = await fetchFreshJson("/api/newsletter", signal);
      if (signal.aborted) return;
      if (data?.newsletter) {
        setNewsletter((previous) => JSON.stringify(previous) === JSON.stringify(data.newsletter)
          ? previous : data.newsletter);
      }
      // Only an answer ends "Loading": a failed try says nothing about the edition.
      setNewsletterLoading(false);
    }, EDITION_REFRESH);
  }, []);

  // Heure + date pour la ligne unique du Duo fermé (app iOS) : l'app cache la
  // barre d'état d'iOS là-bas, la page affiche donc les siennes.
  const [clock, setClock] = useState(null);
  useEffect(() => {
    const update = () => {
      const now = new Date();
      const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" })
        .formatToParts(now)
        .filter((part) => part.type !== "dayPeriod")
        .map((part) => part.value)
        .join("")
        .trim();
      const date = now.toLocaleDateString("en-US", { month: "short", day: "numeric" });
      setClock({ time, date });
    };
    update();
    const id = setInterval(update, 15000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const tick = () => setEditionNow(Date.now());
    tick();
    const id = setInterval(tick, 60000);
    return () => clearInterval(id);
  }, []);
  const edition = getNewsletterEdition(newsletter, editionNow);
  // Short here: the date stands right above it.
  const editionStatus = newsletterLoading ? "Loading latest edition…" : edition.statusLabel.split(" • ")[0];
  // The date is written once, above the paper; without a sure date the
  // edition keeps its own title.
  const paperHtml = useMemo(
    () => (edition.date ? withoutTitleBlock(newsletter?.html) : newsletter?.html),
    [edition.date, newsletter?.html]
  );
  // Kept as it came: this copy stands only until the page's script runs.
  const [firstMarkup] = useState({ __html: darkPaper(paperHtml) });

  // Polling chat partagé : à chaque update, on spawn une montgolfière pour
  // les nouveaux messages uniquement, et on sync le thread Mike.
  useEffect(() => {
    function handler(e) {
      const incomingMike = e.detail?.mike;
      if (incomingMike && (incomingMike.expiresAt || 0) > Date.now()) {
        setMikeThread(incomingMike);
        // Plus d'auto-open : un mini-ping signale juste l'activité, l'utilisateur
        // décide de l'ouvrir s'il veut suivre la conversation.
      } else {
        setMikeThread(null);
      }
      const recent = e.detail?.regulars?.recent || [];
      if (!initializedRef.current) {
        recent.forEach((r) => seenTimestampsRef.current.add(r.timestamp));
        initializedRef.current = true;
        return;
      }
      const now = Date.now();
      // recent est newest-first ; on inverse pour spawn dans l'ordre chronologique
      const fresh = recent
        .filter((r) => !seenTimestampsRef.current.has(r.timestamp))
        .filter((r) => {
          // Dédup contenu : si on vient de poster localement le même message,
          // on a déjà spawn la bulle, on saute celle du serveur.
          const key = `${r.nickname || "anonymous"}|${r.message}`;
          const localTs = recentLocalRef.current.get(key);
          if (localTs && now - localTs < RECENT_LOCAL_TTL_MS) {
            recentLocalRef.current.delete(key);
            seenTimestampsRef.current.add(r.timestamp);
            return false;
          }
          return true;
        })
        .reverse();
      fresh.forEach((r) => {
        seenTimestampsRef.current.add(r.timestamp);
        spawnBalloon(r);
      });
    }
    window.addEventListener("seats-remote-update", handler);
    return () => window.removeEventListener("seats-remote-update", handler);
  }, []);

  function spawnBalloon(entry) {
    const id = `${entry.timestamp}-${Math.random().toString(36).slice(2, 8)}`;
    // position horizontale aléatoire (15% → 75% du viewport pour rester lisible)
    const left = 15 + Math.random() * 60;
    // léger drift horizontal pendant la montée (style montgolfière qui dérive)
    const drift = (Math.random() - 0.5) * 60;
    const duration = 9 + Math.random() * 4;
    const next = {
      id,
      authorId: entry.authorId,
      nickname: entry.nickname || "anonymous",
      message: entry.message,
      left,
      drift,
      duration
    };
    setBalloons((b) => [...b, next]);
    setTimeout(() => {
      setBalloons((b) => b.filter((x) => x.id !== id));
    }, duration * 1000 + 200);
    return id;
  }

  function commitNickname() {
    const trimmed = nickDraft.trim();
    if (trimmed !== nickname) setNickname(trimmed);
  }

  async function sendChat() {
    const trimmed = chatDraft.trim();
    if (!trimmed || chatBusy) return;
    setChatBusy(true);
    setChatError("");
    const seatId =
      myStickySeatRef.current || Math.floor(Math.random() * 6) + 1;
    const speaker = nickname || "anonymous";
    // spawn local immédiat pour feedback + marque le contenu pour la dédup poll
    const localEntry = { nickname: speaker, message: trimmed, timestamp: Date.now() };
    seenTimestampsRef.current.add(localEntry.timestamp);
    const localKey = `${speaker}|${trimmed}`;
    recentLocalRef.current.set(localKey, localEntry.timestamp);
    const balloonId = spawnBalloon(localEntry);
    try {
      let res = await fetch("/api/seats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: seatId, nickname: speaker, message: trimmed })
      });
      let data = await res.json().catch(() => null);
      // Si 409 (cette IP est déjà à un autre siège), on retry sur ce siège-là.
      if (res.status === 409 && data?.seatId) {
        myStickySeatRef.current = data.seatId;
        res = await fetch("/api/seats", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: data.seatId,
            nickname: speaker,
            message: trimmed
          })
        });
        data = await res.json().catch(() => null);
      }
      if (!res.ok) throw new Error(data?.message || data?.error || "Message not sent. Please try again.");
      if (data?.entry?.id) {
        myStickySeatRef.current = data.entry.id;
        trackEvent("counter_message_submit", {
          seat_id: data.entry.id,
          source: "mobile_counter"
        });
        trackSeatTaken({ seatId: data.entry.id, source: "mobile_counter" });
        wroteAtBar(data.entry, trimmed);
      }
      if (data?.entry?.timestamp) {
        seenTimestampsRef.current.add(data.entry.timestamp);
      }
      setChatDraft("");
      if (MIKE_MENTION.test(trimmed)) {
        askMikeWith(trimmed);
      }
    } catch (error) {
      setBalloons((current) => current.filter((balloon) => balloon.id !== balloonId));
      if (recentLocalRef.current.get(localKey) === localEntry.timestamp) {
        recentLocalRef.current.delete(localKey);
      }
      seenTimestampsRef.current.delete(localEntry.timestamp);
      setChatError(error.message || "Message not sent. Please try again.");
    } finally {
      setChatBusy(false);
    }
  }

  async function askMikeWith(question) {
    setMikeOpen(true);
    if (!await requestMikeConsent()) return;
    setMikeError("");
    setMikeBusy(true);
    try {
      const res = await fetch("/api/mike-thread", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, asker: nickname || "", aiConsent: MIKE_CONSENT_VERSION })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || "Mike could not reply. Please try again.");
      wentOn("mike");
      if (data?.thread) setMikeThread(filterCommunityPayload({ mike: data.thread }).mike);
    } catch {
      setMikeError("Mike could not reply. Please check your message and try again.");
    }
    setMikeBusy(false);
  }

  function askMike() {
    const trimmed = mikeQ.trim();
    if (!trimmed || mikeBusy) return;
    askMikeWith(trimmed);
    setMikeQ("");
  }

  async function closeMikeThread() {
    setMikeOpen(false);
    if (mikeThread?.isYours) {
      // Owner : on supprime le thread pour tout le monde.
      setMikeThread(null);
      try {
        await fetch("/api/mike-thread", { method: "DELETE" });
      } catch {
        /* silencieux */
      }
    } else if (mikeThread) {
      // Non-owner : on cache localement, le thread reste actif côté serveur.
      dismissedThreadIdRef.current = mikeThread.id;
    }
  }

  // Setup radio audio + listeners (une fois)
  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    if (!a.src) a.src = "https://icecast.radiofrance.fr/fip-hifi.aac";
    function onPlay() { setRadioPlaying(true); }
    function onPause() { setRadioPlaying(false); }
    a.addEventListener("play", onPlay);
    a.addEventListener("pause", onPause);
    return () => {
      a.removeEventListener("play", onPlay);
      a.removeEventListener("pause", onPause);
    };
  }, []);

  // Métadonnées track quand la radio joue
  useEffect(() => {
    if (!radioPlaying) return;
    function fetchTrack() {
      fetch("https://api.radiofrance.fr/livemeta/pull/7")
        .then((r) => r.json())
        .then((data) => {
          const steps = data?.steps || {};
          const live = data?.levels?.[0]?.items?.[0];
          const step = live ? steps[live] : null;
          if (step?.title) {
            setRadioTrack({
              title: step.title,
              artist: step.authors || step.titreAlbum || ""
            });
          }
        })
        .catch(() => {});
    }
    fetchTrack();
    const id = setInterval(fetchTrack, 30 * 1000);
    return () => clearInterval(id);
  }, [radioPlaying]);

  function toggleRadio() {
    const a = audioRef.current;
    if (!a) return;
    if (radioPlaying) {
      a.pause();
      setRadioTrack(null);
    } else {
      a.play().catch(() => {});
    }
  }

  // Both responsive views can be mounted. Use a fixed public city so neither
  // view requests the visitor's current location, including when CSS hides it.
  useEffect(() => {
    let cancelled = false;
    const abort = new AbortController();
    function fetchWeather() {
      const url = "https://api.open-meteo.com/v1/forecast?latitude=40.71&longitude=-74.0&current_weather=true&timezone=America%2FNew_York&temperature_unit=fahrenheit";
      fetch(url, { signal: abort.signal })
        .then((response) => {
          if (!response.ok) throw new Error("Weather unavailable");
          return response.json();
        })
        .then((data) => {
          if (cancelled) return;
          const cw = data?.current_weather;
          if (!cw) return;
          setWeather({
            temp: Math.round(cw.temperature),
            icon: WMO_ICONS[cw.weathercode] || "🌡",
            city: "New York"
          });
        })
        .catch(() => {});
    }
    fetchWeather();
    return () => { cancelled = true; abort.abort(); };
  }, []);

  const paper = ({ isFullscreen = false, toggleFullscreen, body }) => (
    <section data-cafe-newsletter className={`m-section m-newsletter${isFullscreen ? " is-fullscreen" : ""}`}>
      <div className="m-newsletter-heading">
        <div className="m-edition">
          <h2>{edition.dateLabel || "Trend digest"}</h2>
          <p role="status">{editionStatus}</p>
        </div>
        <button type="button" className="m-shop-open" onClick={() => setShopOpen(true)}>Shop</button>
        <FullscreenButton isFullscreen={isFullscreen} onClick={toggleFullscreen} label="Newsletter" />
      </div>
      {body}
    </section>
  );

  return (
    <div className="m-shell" data-file="MobileShell.jsx">
      {/* HEADER STICKY HAUT — brand + radio + nickname */}
      <header className="m-header" data-duo-line>
        <div className="m-header-row">
          <h1 className="m-brand">Dinelli's Café</h1>
          <button
            type="button"
            className={`m-radio-btn${radioPlaying ? " is-playing" : ""}`}
            onClick={toggleRadio}
            aria-label={radioPlaying ? "Pause FIP" : "Play FIP"}
            title={radioPlaying ? "Pause" : "Play FIP — Radio France"}
          >
            {radioPlaying ? "⏸" : "▶"}
          </button>
          <button
            type="button"
            className={`m-mute-btn${muted ? " is-muted" : ""}`}
            onClick={() => setMuted(!muted)}
            aria-label={muted ? "Unmute café sounds" : "Mute café sounds"}
            title={muted ? "Sound off" : "Mute café sounds"}
          >
            {muted ? "🔇" : "🔊"}
          </button>
          <input
            className="m-nick-input"
            placeholder="your name"
            value={nickDraft}
            onChange={(e) => setNickDraft(e.target.value.slice(0, 40))}
            onBlur={commitNickname}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                e.target.blur();
              }
            }}
            aria-label="Your name"
            maxLength={40}
          />
        </div>
        <div className="m-meta-row">
          {weather && (
            <div className="m-weather" aria-label="New York weather">
              <span className="m-weather-icon" aria-hidden="true">{weather.icon}</span>
              <span className="m-weather-temp">{weather.temp}°F</span>
              {weather.city && (
                <span className="m-weather-city"><span className="m-weather-sep"> · </span>{weather.city}</span>
              )}
            </div>
          )}
          {radioPlaying && (
            <div className="m-radio-track" aria-live="polite">
              <span className="m-radio-pulse" aria-hidden="true" />
              <span className="m-radio-station">FIP</span>
              {radioTrack ? (
                <span className="m-radio-title">
                  {radioTrack.title}
                  {radioTrack.artist && ` — ${radioTrack.artist}`}
                </span>
              ) : (
                <span className="m-radio-title m-radio-title-live">Live</span>
              )}
            </div>
          )}
        </div>
        {/* Seulement dans l'app iOS, sur l'iPhone Duo fermé : heure, date,
            Wi-Fi et menu de l'app sur la même ligne que le reste. */}
        <div className="m-duo-clock m-duo-only" aria-label="Time">
          <span className="m-duo-time">{clock?.time}</span>
          <span className="m-duo-date">{clock?.date}</span>
        </div>
        <DuoNetworkGlyph />
        <button
          type="button"
          className="m-duo-menu m-duo-only"
          onClick={() => window.webkit?.messageHandlers?.cafeMenu?.postMessage("open")}
          aria-label="Café menu"
        >
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <circle cx="5" cy="10" r="1.6" /><circle cx="10" cy="10" r="1.6" /><circle cx="15" cy="10" r="1.6" />
          </svg>
        </button>
        <audio ref={audioRef} preload="none" />
      </header>

      {/* CONTENU SCROLLABLE — newsletter + mike */}
      <main className="m-content">
        {/* The café at a glance, and what this place is. The picture is a CSS
            background, so the news never waits for it. */}
        <div className="m-hero">
          <p>The day’s news and trends, and a seat at the bar to chat.</p>
        </div>
        <FullscreenPanel title={newsletter?.subject || "Trend digest"} first={paper({
          body: firstEdition && firstHtml
            ? <div className="m-newsletter-html" dangerouslySetInnerHTML={firstMarkup} />
            : null
        })}>
        {(panel) => paper({
          ...panel,
          body: newsletter
            ? <MobileNewsletter html={paperHtml} shopOpen={shopOpen} onShopClose={() => setShopOpen(false)} />
            : null
        })}
        </FullscreenPanel>

        {/* Espace pour que le contenu ne soit pas mangé par la barre chat */}
        <div className="m-bottom-spacer" aria-hidden="true" />
      </main>

      {/* COUCHE MONTGOLFIÈRES — bulles qui montent */}
      <div className="m-balloons" aria-live="polite">
        {balloons.map((b) => (
          <div
            key={b.id}
            className="m-balloon"
            style={{
              left: `${b.left}%`,
              animationDuration: `${b.duration}s`,
              "--drift": `${b.drift}px`
            }}
          >
            <em className="m-balloon-author">{b.nickname}</em>
            <span className="m-balloon-text">{b.message}</span>
          </div>
        ))}
      </div>

      {/* MINI PING : signale qu'une conversation Mike est active sans
          l'ouvrir d'office. Tap pour voir la conv complète. */}
      {mikeThread && mikeThread.turns?.length > 0 && !mikeOpen && (
        <button
          type="button"
          className="m-mike-ping"
          onClick={() => setMikeOpen(true)}
          aria-label="Open Mike conversation"
        >
          <span className="m-mike-ping-pulse" aria-hidden="true" />
          <span className="m-mike-ping-text">
            mike is talking
            {(() => {
              const askers = new Set(
                mikeThread.turns
                  .filter((t) => t.role === "user" && t.asker)
                  .map((t) => t.asker)
              );
              if (askers.size > 0) {
                return ` with ${Array.from(askers).slice(0, 2).join(", ")}${askers.size > 2 ? "…" : ""}`;
              }
              return "";
            })()}
          </span>
        </button>
      )}

      {/* MIKE'S WELCOME: nobody answered this visitor (lib/mikeWelcome.js). A tap
          opens the talk with Mike, which asks for agreement before any AI. */}
      {welcome && !mikeOpen && (
        <div className="m-mike-welcome" role="status">
          <button type="button" className="m-mike-welcome-open" onClick={() => { hideWelcome(); setMikeOpen(true); }}>
            <em>Mike (AI)</em>
            <span>{welcome}</span>
            <strong>Tap to talk to Mike</strong>
          </button>
          <button type="button" className="m-mike-welcome-close" onClick={hideWelcome} aria-label="Close Mike's welcome">×</button>
        </div>
      )}

      {/* CHAT INPUT FIXE BAS — Send + bouton Mike qui ouvre la sheet */}
      <form
        className="m-chat-bar"
        onSubmit={(e) => {
          e.preventDefault();
          sendChat();
        }}
      >
        {chatError && (
          <span role="alert" style={{ position: "absolute", bottom: "100%", left: 12,
            right: 12, padding: "8px 12px", background: "#291b13", color: "#f5e6c5" }}>
            {chatError}
          </span>
        )}
        <input
          placeholder="Say something at the bar…"
          value={chatDraft}
          onChange={(e) => {
            setChatDraft(e.target.value.slice(0, 140));
            setChatError("");
          }}
          maxLength={140}
          disabled={chatBusy}
        />
        <button type="submit" disabled={!chatDraft.trim() || chatBusy}>
          Send
        </button>
        <button
          type="button"
          className="m-chat-mike-btn"
          onClick={() => setMikeOpen(true)}
          aria-label="Open Mike conversation"
        >
          Mike
        </button>
      </form>

      {/* BOTTOM SHEET MIKE — affiche le thread partagé en temps réel.
          Pas de backdrop assombrissant : le report newsletter reste lisible
          et interactif derrière. Fermeture via ×. */}
      {mikeOpen && (
          <div
            className="m-mike-sheet"
            role="dialog"
            aria-label="Mike the bartender"
          >
            <div className="m-mike-sheet-head">
              <h3>Mike — the bartender</h3>
              <button
                type="button"
                className="m-mike-sheet-close"
                onClick={closeMikeThread}
                aria-label={
                  !mikeThread || mikeThread.isYours
                    ? "Close conversation"
                    : "Hide"
                }
                title={
                  !mikeThread || mikeThread.isYours
                    ? "Close (everyone)"
                    : "Hide (still open for everyone)"
                }
              >
                ×
              </button>
            </div>
            <div className="m-mike-sheet-body">
              {mikeError && <p role="alert">{mikeError}</p>}
              {mikeThread && mikeThread.turns.length > 0 ? (
                <div className="m-mike-thread">
                  {mikeThread.turns.map((t) => (
                    <div
                      key={t.timestamp}
                      className={`m-mike-turn m-mike-turn-${t.role}`}
                    >
                      <em>{t.role === "user" ? (t.asker || "anonymous") : "mike"}</em>
                      <span>{t.message}</span>
                    </div>
                  ))}
                  {mikeBusy && (
                    <div className="m-mike-turn m-mike-turn-mike m-mike-turn-thinking">
                      <em>mike</em>
                      <span>…</span>
                    </div>
                  )}
                </div>
              ) : (
                <p className="m-empty">
                  {mikeBusy ? "Mike is thinking…" : "Ask Mike anything. Everyone in the café will see the conversation."}
                </p>
              )}
            </div>
            <form
              className="m-inline-input"
              onSubmit={(e) => {
                e.preventDefault();
                askMike();
              }}
            >
              <input
                autoFocus
                placeholder="Ask the bartender…"
                value={mikeQ}
                onChange={(e) => setMikeQ(e.target.value.slice(0, 200))}
                maxLength={200}
                disabled={mikeBusy}
              />
              <button type="submit" disabled={!mikeQ.trim() || mikeBusy}>
                Ask
              </button>
            </form>
          </div>
      )}
    </div>
  );
}

// Le Wi-Fi tel qu'iOS le dessine sur l'iPhone Duo : le signal dans un anneau
// ouvert, quatre points gris sous l'ouverture. L'app donne le type de réseau
// (html[data-app-network] : wifi, cellular ou none).
function DuoNetworkGlyph() {
  return (
    <span className="m-duo-network m-duo-only" role="img" aria-label="Network">
      <svg viewBox="0 0 28 30" aria-hidden="true">
        <path className="m-duo-ring" d="M 4.99 19.31 A 11 11 0 1 1 23.01 19.31" />
        <g className="m-duo-wifi">
          <path d="M 8.34 11.34 A 8 8 0 0 1 19.66 11.34" />
          <path d="M 10.82 13.82 A 4.5 4.5 0 0 1 17.18 13.82" />
          <circle cx="14" cy="16.6" r="1.4" />
        </g>
        <g className="m-duo-cellular">
          <rect x="8.4" y="14.2" width="2" height="3.4" rx="0.6" />
          <rect x="11.6" y="12.4" width="2" height="5.2" rx="0.6" />
          <rect x="14.8" y="10.6" width="2" height="7" rx="0.6" />
          <rect x="18" y="8.8" width="2" height="8.8" rx="0.6" />
        </g>
        <path className="m-duo-offline" d="M 9 8.5 L 19 18.5" />
        <g className="m-duo-dots">
          <circle cx="8.28" cy="23.12" r="1.7" />
          <circle cx="12.13" cy="24.55" r="1.7" />
          <circle cx="15.87" cy="24.55" r="1.7" />
          <circle cx="19.72" cy="23.12" r="1.7" />
        </g>
      </svg>
    </span>
  );
}
