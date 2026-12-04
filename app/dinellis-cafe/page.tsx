import type { Metadata, Viewport } from "next";
import { DM_Sans, Instrument_Serif } from "next/font/google";
import CafeLanding from "@/components/CafeLanding";

const serif = Instrument_Serif({ subsets: ["latin"], weight: "400", style: ["normal", "italic"], variable: "--font-cafe-serif", display: "swap" });
const sans = DM_Sans({ subsets: ["latin"], variable: "--font-cafe-sans", display: "swap" });

export const metadata: Metadata = {
  title: "Dinelli’s Café — Internet, côté café",
  description: "Un journal à feuilleter, des conversations au comptoir et la radio en fond. Découvrez Dinelli’s Café, votre café sur Internet.",
  alternates: { canonical: "/dinellis-cafe" },
  openGraph: { title: "Dinelli’s Café — Internet, côté café", description: "Un lieu pour s’arrêter. Des idées à partager. Le monde à feuilleter.", locale: "fr_FR", images: [{ url: "/images/cafe-hopper-v1.png", width: 1536, height: 1024, alt: "Le café virtuel Dinelli’s Café, réinterprété en peinture" }] }
};
export const viewport: Viewport = { maximumScale: 5, themeColor: "#231714" };

export default function CafePresentation() {
  return <CafeLanding className={`${serif.variable} ${sans.variable}`} />;
}
