import type { Metadata, Viewport } from "next";
import { cache } from "react";
import InfoFrame from "@/components/InfoFrame";
import { listAnswerPages } from "@/lib/answerPages.js";
import styles from "./why.module.css";

export const dynamic = "force-dynamic";
export const viewport: Viewport = { maximumScale: 5, themeColor: "#110c0b" };

type Entry = { slug: string; question: string; publishedAt: string };
const readPages = cache(async (): Promise<Entry[]> => listAnswerPages());

export async function generateMetadata(): Promise<Metadata> {
  const pages = await readPages();
  return {
    title: "Why is everyone searching for that? — Dinelli’s Café",
    description: "Short, sourced answers about what America is searching for.",
    alternates: { canonical: "/why" },
    ...(pages.length ? {} : { robots: { index: false, follow: true } }),
  };
}

export default async function WhyIndex() {
  const pages = await readPages();
  return (
    <InfoFrame>
      <article className={styles.article}>
        <h1>Why is everyone searching for that?</h1>
        <p className={styles.note}>Short answers about what America is searching for, with the reporting behind each one.</p>
        {pages.length ? (
          <ul className={styles.list}>
            {pages.slice(0, 300).map(({ slug, question, publishedAt }) => (
              <li key={slug}>
                <a href={`/why/${slug}`}>{question}</a>
                <small>{new Date(publishedAt).toLocaleDateString("en-US", { dateStyle: "long", timeZone: "America/New_York" })}</small>
              </li>
            ))}
          </ul>
        ) : <p>The first answers are on their way.</p>}
      </article>
    </InfoFrame>
  );
}
