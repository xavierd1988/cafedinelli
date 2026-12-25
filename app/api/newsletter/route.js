import { withStorageErrors } from "../../../lib/storagePolicy.js";
// ".js" so that the tests can load this route outside Next.
import { revalidatePath } from "next/cache.js";
import { getLatestNewsletter, saveNewsletter } from "../../../lib/newsletterStore.js";
import { englishOnly } from "../../../lib/firstEdition.js";
import { withAmazonLists } from "../../../lib/amazonSections.js";

// Si le HTML envoyé contient <body>...</body>, on garde uniquement le contenu
// du body (pour éviter de doubler html/head/title qui ne servent à rien dans
// le panneau).
function extractBody(html) {
  if (typeof html !== "string") return "";
  const match = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  return match ? match[1] : html;
}

async function handleGET() {
  const newsletter = englishOnly(await getLatestNewsletter());
  return Response.json({ newsletter });
}

async function handlePOST(request) {
  const expected = process.env.NEWSLETTER_SECRET;
  if (!expected) {
    return Response.json(
      { error: "NEWSLETTER_SECRET not configured on server" },
      { status: 500 }
    );
  }

  const provided = request.headers.get("x-newsletter-secret");
  if (provided !== expected) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "invalid json" }, { status: 400 });
  }

  const html = typeof body?.html === "string" ? body.html : "";
  if (!html.trim()) {
    return Response.json({ error: "missing html field" }, { status: 400 });
  }

  const subject = typeof body?.subject === "string"
    ? body.subject.trim().slice(0, 200)
    : "";
  const receivedAt = new Date();
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(receivedAt).map(({ type, value }) => [type, value]));
  const today = `${parts.year}-${parts.month}-${parts.day}`;
  const date = body?.date === undefined ? today : body.date;
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return Response.json({ error: "invalid edition date; use YYYY-MM-DD" }, { status: 400 });
  }
  if (date !== today) {
    return Response.json({ error: "edition date must be today in America/New_York", expectedDate: today }, { status: 409 });
  }

  const entry = {
    subject,
    date,
    html: extractBody(html),
    receivedAt: receivedAt.toISOString()
  };
  await saveNewsletter(await withAmazonLists(entry));
  // The home page carries the edition: rebuild it for the next reader.
  try { revalidatePath("/"); } catch (error) { console.warn("newsletter: home page not refreshed", error?.message); }
  return Response.json({ ok: true, entry: { subject, date, receivedAt: entry.receivedAt } });
}

export const GET = withStorageErrors(handleGET);
export const POST = withStorageErrors(handlePOST);
