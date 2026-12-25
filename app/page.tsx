import Homepage from "@/components/Homepage";
import type { Metadata } from "next";
import { fitsInFirstHtml, getFirstEdition } from "@/lib/firstEdition";

// Kept ready by the CDN with the edition inside. A new edition refreshes it at
// once (see api/newsletter); this is only a safety net.
export const revalidate = 300;

const TITLE = "Dinelli’s Café — The internet, freshly stocked every morning.";
const DESCRIPTION = "Today’s headlines, what America is searching for, and a seat at the counter. A morning internet café, open every day.";
const SHARE_IMAGE = { url: "/images/cafe-share.jpg", width: 1200, height: 630, alt: "Dinelli’s Café at night, in warm amber light" };

export const metadata: Metadata = {
  description: DESCRIPTION,
  alternates: { canonical: "/" },
  openGraph: { type: "website", url: "/", siteName: "Dinelli’s Café", title: TITLE, description: DESCRIPTION, locale: "en_US", images: [SHARE_IMAGE] },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION, images: [SHARE_IMAGE] },
};

const STRUCTURED_DATA = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: "Dinelli’s Café",
  url: "https://www.dinelliscafe.com/",
  description: DESCRIPTION,
  inLanguage: "en-US",
  publisher: { "@type": "Organization", name: "ITHAC LLC", email: "hello@dinelliscafe.com" },
};

export default async function HomePage() {
  const firstEdition = await getFirstEdition();
  return <>
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(STRUCTURED_DATA).replace(/</g, "\\u003c") }} />
    <Homepage firstEdition={firstEdition} firstHtml={fitsInFirstHtml(firstEdition?.html)} />
  </>;
}
