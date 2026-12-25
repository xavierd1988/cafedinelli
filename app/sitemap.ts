import type { MetadataRoute } from "next";
import { listAnswerPages } from "@/lib/answerPages.js";

const SITE_URL = "https://www.dinelliscafe.com";

export const dynamic = "force-dynamic";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  // A storage outage must not take the main pages out of the sitemap.
  const answers: { slug: string; publishedAt: string }[] = await listAnswerPages().catch(() => []);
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
    ...(answers.length ? [{ url: `${SITE_URL}/why`, lastModified: answers[0].publishedAt, changeFrequency: "daily" as const, priority: 0.6 }] : []),
    ...answers.map(({ slug, publishedAt }) => ({ url: `${SITE_URL}/why/${slug}`, lastModified: publishedAt, priority: 0.5 })),
  ];
}
