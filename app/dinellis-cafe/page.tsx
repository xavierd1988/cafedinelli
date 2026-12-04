import type { Metadata, Viewport } from "next";
import Image from "next/image";
import InfoFrame from "@/components/InfoFrame";
import styles from "../info.module.css";

export const metadata: Metadata = {
  title: "Dinelli’s Café — Le café internet",
  description: "Découvrez le café virtuel Dinelli’s Café, ses conversations au comptoir et son journal d’actualités et de tendances.",
  alternates: { canonical: "/dinellis-cafe" },
  openGraph: { title: "Dinelli’s Café", description: "Le café internet pour prendre le pouls du jour.", images: [{ url: "/images/cafe-hopper-v1.png", width: 1536, height: 1024, alt: "Illustration peinte du café virtuel Dinelli’s Café" }] }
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
          <Image src="/images/cafe-hopper-v1.png" width={1536} height={1024}
            sizes="(max-width: 1120px) calc(100vw - 40px), 1080px"
            alt="Illustration peinte du café Dinelli : lumière ambrée, enseignes lumineuses, six tabourets, porte rouge, télévision, radio et chat noir à la fenêtre."
            loading="eager" fetchPriority="high" />
          <figcaption>Le décor du Café, réinterprété en peinture.</figcaption>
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
