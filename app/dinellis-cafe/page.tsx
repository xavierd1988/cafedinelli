import type { Metadata, Viewport } from "next";
import InfoFrame from "@/components/InfoFrame";
import styles from "../info.module.css";

export const metadata: Metadata = {
  title: "Dinelli’s Café — Le café internet",
  description: "Découvrez le café virtuel Dinelli’s Café, ses conversations au comptoir et son journal d’actualités et de tendances.",
  alternates: { canonical: "/dinellis-cafe" },
  openGraph: { title: "Dinelli’s Café", description: "Le café internet pour prendre le pouls du jour.", images: [{ url: "/images/cafe-officiel.jpg", width: 624, height: 435, alt: "Le café virtuel Dinelli’s Café" }] }
};
export const viewport: Viewport = { maximumScale: 5 };

export default function CafePresentation() {
  return (
    <InfoFrame french>
      <div className={styles.content}>
        <section className={styles.hero} aria-labelledby="cafe-title">
          <p className={styles.eyebrow}>Le café internet</p>
          <h1 id="cafe-title">Dinelli’s Café</h1>
          <p className={styles.intro}>Un endroit où s’arrêter, discuter au comptoir et prendre le pouls du jour.</p>
          <a className={styles.button} href="/">Entrer dans le Café</a>
        </section>
        <figure className={styles.photo}>
          {/* Capture fidèle du site officiel, sans image de café inventée. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/images/cafe-officiel.jpg" width="624" height="435" alt="La façade du café virtuel Dinelli’s Café, son enseigne lumineuse et ses six sièges au comptoir." fetchPriority="high" />
          <figcaption>Vue du café virtuel sur le site officiel.</figcaption>
        </figure>
        <section className={styles.section} id="reseau-social" aria-labelledby="social-title">
          <div><p className={styles.eyebrow}>Le réseau social</p><h2 id="social-title">La conversation commence au comptoir.</h2></div>
          <div>
            <p>Choisissez un surnom, prenez un siège et partagez une idée avec les autres visiteurs. Les discussions du Café sont publiques.</p>
            <p>Mike, le personnage du Café animé par une IA, peut aussi rejoindre la conversation lorsque vous le sollicitez.</p>
            <a href="/">Rejoindre le comptoir</a>
          </div>
        </section>
        <section className={styles.section} id="news" aria-labelledby="news-title">
          <div><p className={styles.eyebrow}>Les news</p><h2 id="news-title">Le journal est sur la table.</h2></div>
          <div>
            <p>Retrouvez l’édition du Café et explorez les sujets qui attirent l’attention, avec leurs sources.</p>
            <ul>
              <li>Les actualités et les sujets du moment.</li>
              <li>Les recherches Google Trends, par zone et par catégorie.</li>
              <li>Les tendances des réseaux et les liens pour aller plus loin.</li>
            </ul>
            <a className={styles.button} href="/#newsletter">Lire le journal</a>
          </div>
        </section>
      </div>
    </InfoFrame>
  );
}
