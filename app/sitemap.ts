import type { MetadataRoute } from "next";

const SITE_URL = "https://www.dinelliscafe.com";

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    {
      url: `${SITE_URL}/`,
      changeFrequency: "daily",
      priority: 1,
    },
    ...["dinellis-cafe", "support", "privacy"].map((path) => ({
      url: `${SITE_URL}/${path}`,
      changeFrequency: "monthly" as const,
      priority: path === "dinellis-cafe" ? 0.8 : 0.3,
    })),
  ];
}
