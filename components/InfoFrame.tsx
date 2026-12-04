import type { ReactNode } from "react";
import styles from "../app/info.module.css";

export default function InfoFrame({ children, french = false }: { children: ReactNode; french?: boolean }) {
  return (
    <main className={styles.shell} lang={french ? "fr" : "en"}>
      <header className={styles.header}>
        <a className={styles.brand} href="/dinellis-cafe">Dinelli’s Café</a>
        <nav className={styles.nav} aria-label={french ? "Navigation du café" : "Café navigation"}>
          <a href="/">{french ? "Entrer dans le Café" : "Open the Café"}</a>
          <a href="/support">{french ? "Assistance" : "Support"}</a>
          <a href="/privacy">{french ? "Confidentialité" : "Privacy"}</a>
        </nav>
      </header>
      {children}
      <footer className={styles.footer}>
        <p>Dinelli’s Café · ITHAC LLC</p>
        <a href="mailto:hello@dinelliscafe.com">hello@dinelliscafe.com</a>
      </footer>
    </main>
  );
}
