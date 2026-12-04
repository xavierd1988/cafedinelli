import Homepage from "@/components/Homepage";
import type { Metadata } from "next";

export const metadata: Metadata = { alternates: { canonical: "/" } };

export default function HomePage() {
  return <Homepage />;
}
