import type { Metadata, Viewport } from "next";
import InfoFrame from "@/components/InfoFrame";
import styles from "../info.module.css";

export const metadata: Metadata = { title: "Support — Dinelli’s Café", description: "Help, contact, refunds and community safety for Dinelli’s Café.", alternates: { canonical: "/support" } };
export const viewport: Viewport = { maximumScale: 5 };

export default function SupportPage() {
  return <InfoFrame><article className={styles.legal}>
    <p className={styles.eyebrow}>Dinelli’s Café</p>
    <h1>How can we help?</h1>
    <p>For the website, the iPhone, iPad or Android app, or widgets, contact <a href="mailto:hello@dinelliscafe.com">hello@dinelliscafe.com</a>. Include your device, app version and a short description. Please leave out passwords and private financial or medical information.</p>
    <h2>Reading and widgets</h2>
    <p>The Café displays the latest available edition and timestamps. A source can be unavailable or an edition can be older than today. Open the Café to refresh. In the iPhone app, pull down to reload. In the Android app, open the ••• menu and choose Reload. Widget updates are scheduled by iOS and may arrive later than an update on the website.</p>
    <h2 id="refunds">Payments and refunds</h2>
    <p>Each payment is made once and never renews on its own. If you are not happy with a purchase made on the website, ask for a refund within 7 days of paying and we will give you your money back in full. Email <a href="mailto:hello@dinelliscafe.com?subject=Dinelli%27s%20Caf%C3%A9%20refund">hello@dinelliscafe.com</a> from the address on your receipt, with the date and amount. The refund goes back to the card or wallet you paid with. Your bank may take 5 to 10 business days to show it.</p>
    <p>Purchases made in the iPhone or iPad app are handled by Apple: ask for a refund at <a href="https://reportaproblem.apple.com">reportaproblem.apple.com</a>. Purchases made in the Android app are handled by Google Play: ask for a refund at <a href="https://play.google.com/store/account/orderhistory">play.google.com</a>.</p>
    <h2>Chat safety and reports</h2>
    <p>Open <strong>Chat safety</strong> in the Café to report a message or block its author. Blocking hides that author’s public content on your device; you can review and remove blocks in the same panel. You can also send a report to <a href="mailto:hello@dinelliscafe.com?subject=Dinelli%27s%20Caf%C3%A9%20content%20report">hello@dinelliscafe.com</a>, including the nickname, approximate time and the content concerned.</p>
    <p>Public conversations are for respectful discussion. Harassment, threats, hateful abuse, sexual exploitation, illegal content and spam are not allowed. Reports are sent to the operator for review and moderation. Do not share someone else’s personal information.</p>
    <h2>Mike</h2>
    <p>Mike is an AI character, not a human adviser. AI requests require your permission to share the message, nickname and relevant conversation history with Groq. You can withdraw permission from Chat safety. Read the <a href="/privacy">Privacy Policy</a> before posting private information.</p>
    <h2>Privacy and deletion requests</h2>
    <p>For access, correction or deletion of your server data, email <a href="mailto:hello@dinelliscafe.com?subject=Dinelli%27s%20Caf%C3%A9%20privacy%20request">hello@dinelliscafe.com</a>. Include your nickname and approximate date. See the <a href="/privacy">Privacy Policy</a> for details.</p>
    <a className={styles.button} href="/">Return to the Café</a>
  </article></InfoFrame>;
}
