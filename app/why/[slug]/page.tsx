import type { Metadata, Viewport } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import InfoFrame from "@/components/InfoFrame";
import info from "@/app/info.module.css";
import { getAnswerPage } from "@/lib/answerPages.js";
import styles from "../why.module.css";

export const dynamic = "force-dynamic";
export const viewport: Viewport = { maximumScale: 5, themeColor: "#110c0b" };

type Answer = {
  slug: string; topic: string; question: string; answer: { text: string; sources: number[] }[];
  headlines: { title: string; source: string; url: string; publishedAt: string }[];
  queries: string[]; volume: number; trendsAt: string; publishedAt: string;
};
type Props = { params: Promise<{ slug: string }> };

const SITE_URL = "https://www.dinelliscafe.com";
const readPage = cache(async (slug: string): Promise<Answer | null> => getAnswerPage(slug));
const day = (value: string) => new Date(value).toLocaleDateString("en-US", { dateStyle: "long", timeZone: "America/New_York" });

function summary({ answer }: Answer) {
  const text = answer.map((sentence) => sentence.text).join(" ");
  return text.length <= 155 ? text : `${text.slice(0, 154).replace(/\s+\S*$/, "")}…`;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const page = await readPage((await params).slug);
  if (!page) return { title: "Not found — Dinelli’s Café", robots: { index: false } };
  const description = summary(page);
  return {
    title: page.question,
    description,
    alternates: { canonical: `/why/${page.slug}` },
    openGraph: { type: "article", title: page.question, description, url: `/why/${page.slug}`, siteName: "Dinelli’s Café", locale: "en_US",
      publishedTime: page.publishedAt, images: [{ url: "/images/cafe-hopper-v1.png", width: 1536, height: 1024, alt: "Dinelli’s Café in warm amber light" }] },
  };
}

export default async function WhyPage({ params }: Props) {
  const page = await readPage((await params).slug);
  if (!page) notFound();
  const jsonLd = {
    "@context": "https://schema.org", "@type": "Article", headline: page.question, description: summary(page),
    datePublished: page.publishedAt, dateModified: page.publishedAt, mainEntityOfPage: `${SITE_URL}/why/${page.slug}`,
    image: `${SITE_URL}/images/cafe-hopper-v1.png`,
    author: { "@type": "Organization", name: "Dinelli’s Café", url: SITE_URL },
    publisher: { "@type": "Organization", name: "Dinelli’s Café", url: SITE_URL },
  };
  return (
    <InfoFrame>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <article className={styles.article}>
        <p className={styles.eyebrow}><a href="/why">What America is searching for</a> · {day(page.publishedAt)}</p>
        <h1>{page.question}</h1>
        <div className={styles.answer}>
          {page.answer.map(({ text, sources }) => (
            <p key={text}>
              {text}
              <sup>{sources.map((number) => <a key={number} href={`#source-${number}`} aria-label={`Source ${number}`}>{number}</a>)}</sup>
            </p>
          ))}
        </div>
        <p className={styles.note}>
          Written by an AI from the headlines below, on {day(page.publishedAt)}. The story may have moved since. Something wrong?{" "}
          <a href="mailto:hello@dinelliscafe.com">Tell us</a>.
        </p>

        <h2>Who is reporting it</h2>
        <ol className={styles.sources}>
          {page.headlines.map(({ title, source, url, publishedAt }, index) => (
            <li key={url} id={`source-${index + 1}`}>
              <span>{index + 1}</span>
              <div>
                <a href={url} target="_blank" rel="nofollow noopener noreferrer">{title}</a>
                <small>{source} · {day(publishedAt)}</small>
              </div>
            </li>
          ))}
        </ol>

        <h2>What people type</h2>
        <ul className={styles.searches}>{page.queries.map((query) => <li key={query}>{query}</li>)}</ul>
        <p className={styles.note}>
          Google Trends put “{page.topic}” at {page.volume.toLocaleString("en-US")}+ searches in the United States over 24 hours, read on {day(page.trendsAt)}.
        </p>

        <aside className={styles.counter}>
          <h2>Talk about it at the counter</h2>
          <p>Dinelli’s Café is an internet café with a daily paper, a few stools and Mike, an AI barman.</p>
          <a className={info.button} href="/">Walk in</a>
        </aside>
      </article>
    </InfoFrame>
  );
}
