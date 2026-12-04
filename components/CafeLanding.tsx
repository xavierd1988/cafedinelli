"use client";

import Image from "next/image";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import styles from "./CafeLanding.module.css";

const sections = [
  { id: "le-cafe", label: "Le Café" },
  { id: "reseau-social", label: "Le Comptoir" },
  { id: "news", label: "Le Journal" }
];
const topics = [
  ["Actualités", "news"], ["Finance", "finance"], ["Tech", "tech"],
  ["Culture & loisirs", "entertainment"], ["Art de vivre", "lifestyle"], ["Sport", "sports"]
];

function Cup({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 64 64" fill="none" aria-hidden="true"><path d="M13 26h34v14c0 9-6 15-17 15S13 49 13 40V26Z" stroke="currentColor" strokeWidth="1.5" /><path d="M47 29h4a7 7 0 0 1 0 14h-5M8 58h45M24 18c-5-6 5-8 0-14M35 18c-5-6 5-8 0-14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>;
}

export default function CafeLanding({ className }: { className: string }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const progressRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuDestination = useRef<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeSection, setActiveSection] = useState("le-cafe");

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const elements = Array.from(root.querySelectorAll<HTMLElement>("[data-reveal]"));
    const reveal = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        (entry.target as HTMLElement).dataset.revealState = "visible";
        reveal.unobserve(entry.target);
      });
    }, { root, threshold: 0 });
    const clearMotion = () => {
      if (media.matches) elements.forEach((element) => { element.dataset.revealState = "visible"; });
    };
    if (!media.matches) {
      const bottom = root.getBoundingClientRect().bottom;
      elements.forEach((element) => {
        if (element.getBoundingClientRect().top >= bottom) {
          element.dataset.revealState = "pending";
          reveal.observe(element);
        }
      });
    }
    media.addEventListener("change", clearMotion);
    let frame = 0;
    const updateProgress = () => {
      const max = root.scrollHeight - root.clientHeight;
      if (progressRef.current) progressRef.current.style.transform = `scaleX(${max > 0 ? root.scrollTop / max : 0})`;
      const marker = root.getBoundingClientRect().top + root.clientHeight * 0.4;
      let current = "le-cafe";
      sections.forEach(({ id }) => {
        const section = root.querySelector<HTMLElement>(`#${id}`);
        if (section && section.getBoundingClientRect().top <= marker) current = id;
      });
      setActiveSection(current);
      frame = 0;
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(updateProgress); };
    root.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    updateProgress();
    const initialSection = sections.find(({ id }) => window.location.hash === `#${id}`);
    const initialFrame = initialSection ? requestAnimationFrame(() => {
      root.querySelector(`#${initialSection.id}`)?.scrollIntoView({ behavior: "instant", block: "start" });
    }) : 0;
    return () => {
      reveal.disconnect();
      elements.forEach((element) => { delete element.dataset.revealState; });
      media.removeEventListener("change", clearMotion);
      root.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      cancelAnimationFrame(frame);
      cancelAnimationFrame(initialFrame);
    };
  }, []);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 761px)");
    const closeOnDesktop = () => { if (media.matches) dialogRef.current?.close(); };
    media.addEventListener("change", closeOnDesktop);
    return () => media.removeEventListener("change", closeOnDesktop);
  }, []);

  const closeMenu = () => dialogRef.current?.close();
  const navigateFromMenu = (event: MouseEvent<HTMLAnchorElement>, id: string) => {
    event.preventDefault();
    menuDestination.current = id;
    closeMenu();
  };
  const onMenuClose = () => {
    setMenuOpen(false);
    const id = menuDestination.current;
    menuDestination.current = null;
    if (!id) {
      menuButtonRef.current?.focus({ preventScroll: true });
      return;
    }
    window.history.pushState(null, "", `#${id}`);
    // Wait until the native dialog has restored focus before moving to the chapter.
    requestAnimationFrame(() => {
      const target = rootRef.current?.querySelector<HTMLElement>(`#${id}`);
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "start" });
    });
  };

  return (
    <div ref={rootRef} className={`${styles.landing} ${className}`} lang="fr">
      <a className={styles.skip} href="#contenu">Aller au contenu</a>
      <header className={styles.header}>
        <a className={styles.brand} href="#le-cafe" aria-label="Dinelli’s Café, accueil">Dinelli’s <em>Café</em><span>LE CAFÉ INTERNET</span></a>
        <nav className={styles.navigation} aria-label="Navigation principale">
          {sections.map(({ id, label }) => <a key={id} href={`#${id}`} aria-current={activeSection === id ? "location" : undefined}>{label}</a>)}
        </nav>
        <a className={`${styles.button} ${styles.headerCta}`} href="/">Entrer dans le Café</a>
        <button ref={menuButtonRef} className={styles.menuButton} aria-expanded={menuOpen} aria-controls="cafe-menu" onClick={() => { dialogRef.current?.showModal(); setMenuOpen(true); }}>Menu<span aria-hidden="true"><i /><i /></span></button>
        <div ref={progressRef} className={styles.progress} aria-hidden="true" />
      </header>
      <dialog ref={dialogRef} id="cafe-menu" className={styles.menu} aria-label="Menu du Café" onClose={onMenuClose} onClick={(event) => { if (event.target === event.currentTarget) closeMenu(); }}>
        <div className={styles.menuInner}>
          <div className={styles.menuTop}><span>Dinelli’s Café</span><button onClick={closeMenu} aria-label="Fermer le menu">Fermer <span aria-hidden="true">×</span></button></div>
          <nav aria-label="Navigation mobile">{sections.map(({ id, label }) => <a key={id} href={`#${id}`} onClick={(event) => navigateFromMenu(event, id)}>{label}</a>)}</nav>
          <a className={styles.button} href="/">Entrer dans le Café</a>
          <p>Un lieu pour s’arrêter.<br />Des idées à partager.</p>
        </div>
      </dialog>
      <main id="contenu" tabIndex={-1}>
        <section id="le-cafe" className={styles.hero} aria-labelledby="cafe-title" tabIndex={-1}>
          <div className={styles.heroCopy}>
            <p className={styles.eyebrow}>Bienvenue chez Dinelli’s</p>
            <h1 id="cafe-title">Internet,<br /><em>côté café.</em></h1>
            <p className={styles.lead}>Un journal à feuilleter, des conversations qui se croisent et la radio en fond. Votre café sur Internet.</p>
            <a className={styles.button} href="/">Entrer dans le Café</a>
            <p className={styles.heroNote}>Un surnom suffit pour prendre place.</p>
          </div>
          <figure className={styles.artwork}>
            <div className={styles.artworkTop}><span>Dinelli’s Café</span><span>Un autre rythme, en ligne.</span></div>
            <Image src="/images/cafe-hopper-v1.png" width={1536} height={1024} sizes="(max-width: 760px) calc(100vw - 40px), (max-width: 1440px) 58vw, 820px" alt="Le café Dinelli peint dans une lumière ambrée : enseignes, six tabourets, porte rouge, télévision, radio et chat noir à la fenêtre." loading="eager" fetchPriority="high" />
            <figcaption><span>Le décor du Café, réinterprété en peinture.</span><span aria-hidden="true">CAFÉ · CONVERSATIONS · CURIOSITÉ</span></figcaption>
          </figure>
          <div className={styles.heroBottom}><span>Un lieu pour s’arrêter. Des idées à partager.</span><a href="#reseau-social">Découvrir le Café<span className={styles.scrollLine} aria-hidden="true" /></a></div>
        </section>
        <section id="reseau-social" className={styles.social} aria-labelledby="social-title" tabIndex={-1}>
          <div className={styles.sectionHeading} data-reveal><p className={styles.eyebrow}>Le réseau social, au comptoir</p><span>La porte est ouverte.</span></div>
          <div className={styles.socialGrid}>
            <div data-reveal><h2 id="social-title">On refait<br /><em>le monde ?</em></h2><p className={styles.socialIntro}>Une idée, une découverte, une question. Il y a toujours une bonne raison de s’arrêter au comptoir.</p><a className={`${styles.button} ${styles.darkButton}`} href="/">Prendre place</a></div>
            <div className={styles.counter} data-reveal>
              <div className={styles.counterSign}><Cup /><p>Les bonnes conversations<br />commencent par un simple<br /><em>bonjour.</em></p></div>
              <div className={styles.counterRail} aria-hidden="true"><span /><span /><span /><span /><span /><span /></div>
              <div className={styles.counterCaption}><span>Choisissez un surnom.</span><span>La conversation est publique.</span></div>
            </div>
          </div>
          <div className={styles.socialFoot} data-reveal>
            <p><strong>Le plaisir de se croiser.</strong> Entrez, prenez place et échangez avec les autres visiteurs, sans créer de compte.</p>
            <details className={styles.mike}><summary>Et Mike, c’est qui ?<span aria-hidden="true">+</span></summary><p>Mike est le personnage du Café animé par une intelligence artificielle. Vous pouvez le solliciter pour discuter ; votre accord est demandé avant l’envoi de messages au service d’IA. <a href="/privacy">En savoir plus sur la confidentialité</a>.</p></details>
          </div>
        </section>
        <section id="news" className={styles.news} aria-labelledby="news-title" tabIndex={-1}>
          <div className={styles.newsHeading} data-reveal><div><p className={styles.eyebrow}>Les news & les tendances</p><h2 id="news-title">Le monde change.<br /><em>Gardons le fil.</em></h2></div><p>Les grands sujets, les recherches qui montent, les liens pour comprendre. À lire à votre rythme, un café à la main.</p></div>
          <div className={styles.newspaper} data-reveal>
            <div className={styles.paperTop}><span>LE MONDE, DEPUIS LE COMPTOIR</span><span>À retrouver dans le Café</span></div>
            <div className={styles.masthead}>Le Journal <span>de Dinelli’s Café</span></div>
            <div className={styles.paperColumns}>
              <article className={styles.paperLead}><p className={styles.eyebrow}>Pour prendre le pouls</p><h3>Ce qui fait<br /><em>conversation.</em></h3><p>Retrouvez l’édition du Café : actualités, sujets du moment et tendances des réseaux, avec leurs sources pour poursuivre la lecture.</p><a className={styles.inkLink} href="/#newsletter">Ouvrir le journal</a></article>
              <article className={styles.paperTrends}><p className={styles.eyebrow}>Pour suivre sa curiosité</p><h3>Qu’est-ce qui<br />attire l’attention ?</h3><p>Explorez les recherches Google Trends par zone et par thème. De New York à l’international, changez de point de vue.</p><a className={styles.inkLink} href="/#google-trends">Explorer les tendances</a><div className={styles.topicLinks} aria-label="Tendances par thème">{topics.map(([label, category]) => <a key={category} href={`/?cafeArea=new-york&cafeCategory=${category}#google-trends`}>{label}</a>)}</div><p className={styles.topicNote}>Les thèmes s’ouvrent sur New York ; la zone se change dans le Café.</p></article>
            </div>
            <div className={styles.paperBottom}><span>À lire. À partager. À discuter.</span><Cup /><span>La suite se passe au comptoir.</span></div>
          </div>
        </section>
        <section className={styles.invitation} aria-labelledby="invitation-title">
          <div data-reveal><Cup className={styles.invitationCup} /><p className={styles.eyebrow}>On vous garde une place</p><h2 id="invitation-title">Faites comme<br /><em>chez vous.</em></h2><p>Pour cinq minutes ou pour refaire le monde.</p><a className={styles.button} href="/">Entrer dans le Café</a></div>
        </section>
      </main>
      <footer className={styles.footer}>
        <div className={styles.footerBrand}><a href="#le-cafe">Dinelli’s <em>Café</em></a><p>Un petit coin d’Internet.<br />Une autre façon d’y passer du temps.</p></div>
        <nav aria-label="Informations"><a href="/support">Aide & contact</a><a href="/privacy">Confidentialité</a><a href="mailto:hello@dinelliscafe.com">hello@dinelliscafe.com</a></nav>
        <div className={styles.footerBottom}><span>© {new Date().getFullYear()} ITHAC LLC · Dinelli’s Café</span><a href="#le-cafe">Retour en haut</a></div>
      </footer>
    </div>
  );
}
