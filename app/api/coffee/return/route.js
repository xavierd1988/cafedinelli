import {
  COFFEE_COOKIE,
  coffeeConfig,
  coffeePassEndingAt,
  coffeePassSecondsLeft,
  fetchCheckoutSession,
  paidPlan
} from "../../../../lib/coffeePass.js";
import { rememberPaidConnection } from "../../../../lib/coffeeConnection.js";
import { passKeyFor } from "../../../../lib/coffeeKey.js";
import { noteCreatorSale } from "../../../../lib/creatorLinks.js";
import { extractIp } from "../../../../lib/presenceStore.js";
import { getRedis } from "../../../../lib/redis.js";
import { ntfyPush } from "../../../../lib/ntfyPush.js";
import { telegramPush } from "../../../../lib/telegramPush.js";

export const dynamic = "force-dynamic";

// Stripe sends the buyer back here (Payment Link → "Don't show confirmation
// page" → https://www.dinelliscafe.com/api/coffee/return?session_id={CHECKOUT_SESSION_ID}).
// The payment is checked with Stripe itself before a pass is given. The
// coffee, the month and the year all come back here.
export async function GET(request) {
  const url = new URL(request.url);
  const home = new URL("/", url);
  const config = coffeeConfig();
  let session = null;
  // Also while the café is free: someone may have been on the Stripe page.
  if (config.ready) {
    try { session = await fetchCheckoutSession(url.searchParams.get("session_id"), config.stripeKey); } catch { session = null; }
  }
  const paid = paidPlan(session);
  if (!paid) {
    home.searchParams.set("coffee", "not-paid");
    return Response.redirect(home, 303);
  }
  // ?coffee=paid: the café then shows this coffee's pass key to copy down.
  home.searchParams.set("coffee", "paid");
  const headers = new Headers({ Location: home.toString(), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  // Counted from the payment itself, so reopening this link later adds nothing.
  const pass = coffeePassEndingAt(config.stripeKey, paid.endsAt);
  // Made now, so it is ready when the café asks for it (see coffeeKey).
  try { await passKeyFor(getRedis(), pass, paid.endsAt, config.stripeKey); } catch {}
  // Other browsers on the same connection get the coffee on their own.
  try { await rememberPaidConnection(getRedis(), extractIp(request), config.stripeKey, paid.endsAt); } catch {}
  // A sale brought by a creator's link: tell the owner, once.
  try {
    await noteCreatorSale(getRedis(), session, paid.plan, (message) =>
      Promise.allSettled([telegramPush({ ...message, icon: "☕" }), ntfyPush({ ...message, tags: ["coffee"] })]));
  } catch {}
  headers.append("Set-Cookie", `${COFFEE_COOKIE}=${pass}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${coffeePassSecondsLeft(pass, config.stripeKey)}`);
  return new Response(null, { status: 303, headers });
}
