"use client";

import Image from "next/image";
import { useEffect, useRef } from "react";
import styles from "./CafeLanding.module.css";

const chapterIds = ["le-cafe", "reseau-social", "trends", "news"];
const clamp = (value: number) => Math.max(0, Math.min(1, value));

export default function CafeLanding({ className }: { className: string }) {
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const shortViewport = window.matchMedia("(max-height: 540px)");
    const chapters = Array.from(root.querySelectorAll<HTMLElement>("[data-chapter]"));
    const links = Array.from(root.querySelectorAll<HTMLAnchorElement>("[data-chapter-link]"));
    let measurements: { element: HTMLElement; top: number; height: number }[] = [];
    let frame = 0;

    const update = () => {
      const scroll = root.scrollTop;
      const viewport = root.clientHeight;
      let active = 0;
      measurements.forEach(({ element, top, height }, index) => {
        // One short pinned beat per chapter. Scroll remains entirely native.
        const progress = clamp((scroll - top) / Math.max(viewport * 0.3, height - viewport));
        const entrance = clamp((scroll + viewport - top) / (viewport * 0.76));
        const exit = index === measurements.length - 1 ? 0 : clamp((scroll - top - Math.max(0, height - viewport)) / (viewport * 0.7));
        const reveal = entrance * (1 - exit);
        element.style.setProperty("--progress", progress.toFixed(4));
        element.style.setProperty("--entrance", entrance.toFixed(4));
        element.style.setProperty("--exit", exit.toFixed(4));
        element.style.setProperty("--reveal", reveal.toFixed(4));
        if (scroll >= top - viewport * 0.45) active = index;
      });
      links.forEach((link, index) => {
        if (index === active) link.setAttribute("aria-current", "location");
        else link.removeAttribute("aria-current");
      });
      frame = 0;
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const measure = () => {
      const rootTop = root.getBoundingClientRect().top;
      measurements = chapters.map((element) => ({
        element,
        top: element.getBoundingClientRect().top - rootTop + root.scrollTop,
        height: element.offsetHeight
      }));
      schedule();
    };
    const setMotion = () => {
      root.dataset.motion = media.matches || shortViewport.matches ? "reduced" : "full";
      measure();
    };

    setMotion();
    root.addEventListener("scroll", schedule, { passive: true });
    media.addEventListener("change", setMotion);
    shortViewport.addEventListener("change", setMotion);
    const resize = new ResizeObserver(measure);
    chapters.forEach((element) => resize.observe(element));
    resize.observe(root);
    const initialChapter = chapterIds.find((id) => window.location.hash === `#${id}`);
    const initialFrame = initialChapter ? requestAnimationFrame(() => {
      root.querySelector(`#${initialChapter}`)?.scrollIntoView({ behavior: "instant", block: "start" });
    }) : 0;

    return () => {
      root.removeEventListener("scroll", schedule);
      media.removeEventListener("change", setMotion);
      shortViewport.removeEventListener("change", setMotion);
      resize.disconnect();
      cancelAnimationFrame(frame);
      cancelAnimationFrame(initialFrame);
      delete root.dataset.motion;
    };
  }, []);

  return (
    <div ref={rootRef} className={`${styles.landing} ${className}`} lang="en">
      <a className={styles.skip} href="#contenu">Skip to content</a>
      <header className={styles.header}>
        <a className={styles.brand} href="#le-cafe" aria-label="Dinelli’s Café, home">DINELLI’S CAFÉ</a>
        <a className={styles.headerEnter} href="/">Enter the café</a>
      </header>

      <nav className={styles.chapterNav} aria-label="Explore the café">
        {[["le-cafe", "The café"], ["reseau-social", "Talk to a friend"], ["trends", "Explore the trends"], ["news", "What’s new online"]].map(([id, label]) => (
          <a key={id} href={`#${id}`} data-chapter-link aria-label={label}><span /></a>
        ))}
      </nav>

      <main id="contenu" tabIndex={-1}>
        <section id="le-cafe" data-chapter className={`${styles.chapter} ${styles.hero}`} aria-labelledby="cafe-title" tabIndex={-1}>
          <div className={`${styles.stage} ${styles.heroStage}`}>
            <h1 id="cafe-title" className={styles.srOnly}>Dinelli’s Café. The internet café.</h1>
            <div className={styles.heroGlow} aria-hidden="true" />
            <div className={styles.poster}>
              <Image
                src="/images/cafe-hopper-v1.png"
                width={1536}
                height={1024}
                sizes="(max-width: 600px) calc(100vw - 24px), (max-width: 1200px) 90vw, 1120px"
                alt="Dinelli’s Café in warm amber light, with its neon signs, six stools, red door, television, radio and a black cat at the window."
                loading="eager"
                fetchPriority="high"
              />
            </div>
            <a className={styles.scrollHint} href="#reseau-social">Scroll to explore<span aria-hidden="true" /></a>
          </div>
        </section>

        <section id="reseau-social" data-chapter className={`${styles.chapter} ${styles.chat}`} aria-labelledby="chat-title" tabIndex={-1}>
          <div className={styles.stage}>
            <div className={styles.chatVisual} aria-hidden="true">
              <span className={styles.voiceLeft} /><span className={styles.voiceRight} />
              <span className={styles.connection} />
            </div>
            <div className={styles.message}>
              <h2 id="chat-title"><span>Talk to</span><span className={styles.accent}>a friend.</span></h2>
              <a className={styles.action} href="/">Take a seat</a>
            </div>
          </div>
        </section>

        <section id="trends" data-chapter className={`${styles.chapter} ${styles.trends}`} aria-labelledby="trends-title" tabIndex={-1}>
          <div className={styles.stage}>
            <div className={styles.trendVisual} aria-hidden="true">
              <svg viewBox="0 0 1000 360" preserveAspectRatio="none">
                <defs><linearGradient id="trend-line" x1="0" y1="1" x2="1" y2="0"><stop stopColor="#a96931" /><stop offset="1" stopColor="#f8c283" /></linearGradient></defs>
                <path className={styles.trendGrid} d="M0 90H1000M0 180H1000M0 270H1000M125 0V360M375 0V360M625 0V360M875 0V360" />
                <path className={styles.trendLine} pathLength="1" d="M0 300C100 300 90 205 185 215S290 290 365 205S450 255 530 155S640 185 715 105S825 150 895 65S960 25 1000 15" />
              </svg>
            </div>
            <div className={styles.message}>
              <h2 id="trends-title"><span>Explore</span><span>the <strong className={styles.accent}>trends.</strong></span></h2>
              <a className={styles.action} href="/#google-trends">See what’s trending</a>
            </div>
          </div>
        </section>

        <section id="news" data-chapter className={`${styles.chapter} ${styles.news}`} aria-labelledby="news-title" tabIndex={-1}>
          <div className={styles.stage}>
            <div className={styles.portal} aria-hidden="true"><span /><span /><span /></div>
            <div className={styles.message}>
              <h2 id="news-title"><span>What’s new</span><span>on the <strong className={styles.accent}>internet?</strong></span></h2>
              <a className={`${styles.action} ${styles.primary}`} href="/#newsletter">Find out</a>
            </div>
          </div>
        </section>
      </main>

      <footer className={styles.footer}>
        <span>© {new Date().getFullYear()} ITHAC LLC</span>
        <nav aria-label="Information"><a href="/support">Contact</a><a href="/privacy">Privacy</a><a href="/">Enter the café</a></nav>
      </footer>
    </div>
  );
}
