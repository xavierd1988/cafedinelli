import type { Metadata, Viewport } from "next";
import { Manrope } from "next/font/google";
import CafeLanding from "@/components/CafeLanding";

const sans = Manrope({ subsets: ["latin"], variable: "--font-cafe-sans", display: "swap" });

export const metadata: Metadata = {
  title: "Dinelli’s Café — The internet café",
  description: "Talk to a friend. Explore the trends. Discover what’s new on the internet. Welcome to Dinelli’s Café.",
  alternates: { canonical: "/dinellis-cafe" },
  openGraph: { title: "Dinelli’s Café — The internet café", description: "Talk to a friend. Explore the trends. Discover what’s new on the internet.", locale: "en_US", images: [{ url: "/images/cafe-hopper-v1.png", width: 1536, height: 1024, alt: "Dinelli’s Café in warm amber light" }] }
};
export const viewport: Viewport = { maximumScale: 5, themeColor: "#08090a" };

export default function CafePresentation() {
  return <CafeLanding className={sans.variable} />;
}
