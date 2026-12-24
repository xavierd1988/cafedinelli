import { CREATOR_COOKIE, CREATOR_COOKIE_SECONDS, creatorName } from "../../../lib/creatorLinks.js";

export const dynamic = "force-dynamic";

// A creator's link: remembers who sent this visitor for 30 days, then opens
// the café with the first 12 hours free, as these links were sent out saying.
export async function GET(request, { params }) {
  const name = creatorName((await params).name);
  const home = new URL("/", request.url);
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (name) {
    home.searchParams.set("utm_source", name);
    home.searchParams.set("utm_medium", "paid");
    home.searchParams.set("utm_campaign", "creator");
    const secure = home.protocol === "https:" ? "; Secure" : "";
    headers.append("Set-Cookie", `${CREATOR_COOKIE}=${name}; Path=/; Max-Age=${CREATOR_COOKIE_SECONDS}; HttpOnly; SameSite=Lax${secure}`);
  }
  headers.set("Location", home.pathname + home.search);
  return new Response(null, { status: 303, headers });
}
