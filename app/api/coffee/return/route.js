import {
  COFFEE_COOKIE,
  coffeeConfig,
  coffeePassEndsAt,
  coffeePassSecondsLeft,
  createCoffeePass,
  fetchCheckoutSession,
  isPaidCoffeeSession
} from "../../../../lib/coffeePass.js";
import { rememberPaidConnection } from "../../../../lib/coffeeShare.js";
import { extractIp } from "../../../../lib/presenceStore.js";
import { getRedis } from "../../../../lib/redis.js";

export const dynamic = "force-dynamic";

// Stripe sends the buyer back here (Payment Link → "Don't show confirmation
// page" → https://www.dinelliscafe.com/api/coffee/return?session_id={CHECKOUT_SESSION_ID}).
// The payment is checked with Stripe itself before today's pass is given.
export async function GET(request) {
  const url = new URL(request.url);
  const home = new URL("/", url);
  const config = coffeeConfig();
  let session = null;
  if (config.enabled) {
    try { session = await fetchCheckoutSession(url.searchParams.get("session_id"), config.stripeKey); } catch { session = null; }
  }
  if (!isPaidCoffeeSession(session)) {
    home.searchParams.set("coffee", "not-paid");
    return Response.redirect(home, 303);
  }
  const headers = new Headers({ Location: home.toString(), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  // 12 hours from the payment itself, so reopening this link later adds nothing.
  const pass = createCoffeePass(config.stripeKey, new Date(Number(session.created) * 1000));
  // Other browsers on the same connection get the coffee too (see coffeeShare).
  try {
    await rememberPaidConnection(getRedis(), extractIp(request), config.stripeKey, coffeePassEndsAt(pass, config.stripeKey));
  } catch {}
  headers.append("Set-Cookie", `${COFFEE_COOKIE}=${pass}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${coffeePassSecondsLeft(pass, config.stripeKey)}`);
  return new Response(null, { status: 303, headers });
}
