"use client";

import { useEffect, useRef } from "react";

// Official NBA compilation: Michael Jordan's Top 60 Career Plays.
const VIDEO_ID = "jbW4f60dCNA";
let youtubeReady;

function loadYouTube() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (!youtubeReady) {
    youtubeReady = new Promise((resolve, reject) => {
      const previousReady = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        try {
          previousReady?.();
        } finally {
          resolve(window.YT);
        }
      };
      const script = document.createElement("script");
      script.src = "https://www.youtube.com/iframe_api";
      script.async = true;
      script.onerror = () => {
        script.remove();
        reject(new Error("YouTube player unavailable"));
      };
      document.head.appendChild(script);
    }).catch((error) => {
      youtubeReady = undefined;
      throw error;
    });
  }
  return youtubeReady;
}

export default function BasketballTV() {
  const hostRef = useRef(null);

  useEffect(() => {
    let disposed = false;
    let player;
    let initializing = false;
    const host = hostRef.current;

    function resume() {
      if (document.visibilityState !== "visible" || !host.getClientRects().length) return;
      if (!player?.playVideo) {
        initialize();
        return;
      }
      player.mute();
      if (player.getPlayerState() === 0) player.seekTo(0, true);
      player.playVideo();
    }

    function initialize() {
      if (disposed || player || initializing || !host.getClientRects().length) return;
      initializing = true;
      loadYouTube().then((YT) => {
        if (disposed) return;
        // YouTube replaces this child; React keeps ownership of the outer host.
        const mount = document.createElement("div");
        host.appendChild(mount);
        player = new YT.Player(mount, {
          width: 480,
          height: 330,
          videoId: VIDEO_ID,
          playerVars: {
            autoplay: 1,
            mute: 1,
            loop: 1,
            playlist: VIDEO_ID,
            playsinline: 1,
            controls: 0,
            disablekb: 1,
            fs: 0,
            rel: 0,
            origin: window.location.origin
          },
          events: {
            onReady: ({ target }) => {
              target.mute();
              target.setLoop(true);
              target.playVideo();
            },
            onStateChange: ({ data }) => {
              // Keep the TV running after an ending or browser-initiated pause.
              if (data === YT.PlayerState.ENDED || data === YT.PlayerState.PAUSED) resume();
            }
          }
        });
        const iframe = player.getIframe();
        iframe.title = "Michael Jordan's Top 60 Career Plays — NBA";
        iframe.referrerPolicy = "strict-origin-when-cross-origin";
        iframe.allow = "autoplay; encrypted-media; picture-in-picture";
        iframe.tabIndex = -1;
      }).catch(() => {
        // Resume initialization when the network or visitor returns.
      }).finally(() => { initializing = false; });
    }

    initialize();

    document.addEventListener("visibilitychange", resume);
    window.addEventListener("pageshow", resume);
    window.addEventListener("online", resume);
    window.addEventListener("resize", resume);
    window.addEventListener("pointerdown", resume);
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("pageshow", resume);
      window.removeEventListener("online", resume);
      window.removeEventListener("resize", resume);
      window.removeEventListener("pointerdown", resume);
      player?.destroy();
    };
  }, []);

  return (
    <section
      className="cafe-tv"
      aria-label="Michael Jordan highlights, playing on repeat without sound"
      data-file="BasketballTV.jsx"
    >
      <span className="cafe-tv-mount" aria-hidden="true" />
      <span className="cafe-tv-cabinet">
        <span className="cafe-tv-screen">
          <span className="cafe-tv-video" ref={hostRef} />
        </span>
        <span className="cafe-tv-controls" aria-hidden="true">
          <span className="cafe-tv-dial" />
          <span className="cafe-tv-speaker" />
        </span>
        <span className="cafe-tv-brand" aria-hidden="true">DINELLI</span>
      </span>
    </section>
  );
}
