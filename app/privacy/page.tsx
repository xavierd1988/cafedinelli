import type { Metadata, Viewport } from "next";
import InfoFrame from "@/components/InfoFrame";
import styles from "../info.module.css";

export const metadata: Metadata = { title: "Privacy Policy — Dinelli’s Café", description: "How Dinelli’s Café handles chat, device and service data.", alternates: { canonical: "/privacy" } };
export const viewport: Viewport = { maximumScale: 5 };

export default function PrivacyPage() {
  return <InfoFrame><article className={styles.legal}>
    <p className={styles.eyebrow}>Dinelli’s Café</p>
    <h1>Privacy Policy</h1>
    <p className={styles.updated}>Updated December 25, 2026</p>
    <p>This notice covers the Dinelli’s Café website and its iPhone and iPad app, including the web content displayed inside the app. The service is operated by ITHAC LLC. Contact <a href="mailto:hello@dinelliscafe.com">hello@dinelliscafe.com</a> with privacy questions or deletion requests.</p>
    <h2>Information used by the Café</h2>
    <ul>
      <li><strong>Chat and presence:</strong> your chosen nickname, messages, session identifiers, IP address and activity times are processed to display conversations and presence, remember your nickname and limit abuse. What you write at the bar stays visible to other visitors for 24 hours, with your nickname and the time, even after you leave your seat. To show how many people came over the last 7 days, the Café keeps a coded fingerprint of your internet connection (not the IP address itself), different each day, for up to about 7 days. You do not need to create an account.</li>
      <li><strong>Buying a coffee:</strong> payment is handled by Stripe; the Café only checks with Stripe that the coffee, month or year was paid and keeps no card details. After paying you get a short pass key to open the same coffee on another device; it stops working when the coffee, month or year ends. So the coffee also opens on its own in your other browsers at home, the Café keeps a coded fingerprint of the internet connection that paid (not the IP address itself) for 12 hours at a time, then deletes it. To offer a month or a year to readers who already had a coffee, a cookie remembers only the day of your first coffee, or that you had a month. If you come from a creator’s or partner’s link, the first 12 hours are free, and a cookie kept for 90 days remembers only that you had them. If you come from a creator’s link, a cookie kept for 30 days remembers which creator, and that name is sent to Stripe with your payment so the creator can be paid. To count the free minutes once a day, a cookie and the same kind of fingerprint, both deleted at midnight in New York, remember when the first visit of the day began. To limit guessing, wrong pass keys are counted per connection for ten minutes, using a coded fingerprint rather than the IP address itself.</li>
      <li><strong>Local preferences:</strong> the website and app remember settings such as your selected area and category, sound preferences and blocked chat authors. The native app can save an edition and article bookmarks on your device.</li>
      <li><strong>Usage and diagnostics:</strong> hosting services process technical request information. In a regular web browser, analytics and performance services also process page views, interactions and performance measurements. Campaign parameters may be included when you arrive through a campaign link. The Café also keeps its own daily totals for its “What America is searching for” pages and for visits sent by a search engine: how many visits, how long the page was on screen, and whether the reader walked in. These totals hold no IP address, cookie or identifier.</li>
    </ul>
    <div className={styles.notice}><p><strong>Chat is public.</strong> Messages, nicknames and conversations with Mike can be visible to other Café visitors. Do not post passwords, contact details, financial information or other private information.</p></div>
    <h2>Mike and artificial intelligence</h2>
    <p>Mike is an AI character. Before your first AI request, the Café asks for your permission to send your nickname, message and relevant conversation history to Groq, the AI service provider, to generate a response. You can decline and continue reading the Café. You can withdraw that permission from Chat safety. Responses may be inaccurate, and the conversation can be public.</p>
    <h2>Services that receive information</h2>
    <p>Vercel hosts the website. Supabase stores service data, including chat and nickname records. Moderator notifications may pass through Telegram and ntfy when those channels are enabled. Groq receives the AI conversation data described above only after permission.</p>
    <p>In a regular web browser, the site’s Google Tag Manager configuration loads Google Analytics, Microsoft Clarity, Meta Pixel, Reddit Pixel and X Ads for audience analysis and advertising or conversion measurement. The App Store version of the iPhone and iPad app blocks these known analytics and advertising scripts and their collection endpoints, including Vercel Analytics and Speed Insights, before loading the Café. This does not remove technical requests needed to display content or ordinary hosting logs.</p>
    <p>Embedded media, radio, weather and external source links connect to their respective providers. Those providers receive the network information needed for a request and apply their own privacy practices. Weather is set to New York; the app does not request your device’s location.</p>
    <h2>Storage and deletion</h2>
    <p>Preferences and saved reading stay on your device until you clear them or remove the app. Server records support the Café, recent conversations and moderation. You can remove your own message from the list of what was said at the bar while you are on the same internet connection. A message disappearing from the live display does not guarantee immediate deletion from storage, logs or backups. Reports may be retained to investigate abuse.</p>
    <p>To request access, correction or deletion of information you have posted, email <a href="mailto:hello@dinelliscafe.com?subject=Dinelli%27s%20Caf%C3%A9%20privacy%20request">hello@dinelliscafe.com</a> with your nickname, approximate date and enough context to locate the record. We may need to verify that a request relates to you. Information already seen or copied by other visitors may remain with them.</p>
    <h2>Your choices</h2>
    <p>You can read without posting, avoid optional AI requests, report inappropriate content and block chat authors from Chat safety. Clearing website data resets local preferences and permissions. You can contact us for help with server data. We update this page when the service’s handling of information changes.</p>
  </article></InfoFrame>;
}
