import { COFFEE_COOKIE, coffeeConfig, coffeePassSecondsLeft, createCoffeePass } from "../../../../lib/coffeePass.js";
import { MIKE_GIFT_REPLY, isTuffDay } from "../../../../lib/coffeeMike.js";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store" };

// The chat with Mike on the paywall. "Tuff day" or "tough day" opens the café for 12 hours
// in this browser, for free; he does not answer anything else.
export async function POST(request) {
  const config = coffeeConfig();
  if (!config.enabled) return Response.json({ error: "off" }, { status: 404, headers: noStore });
  let body = null;
  try { body = await request.json(); } catch { body = null; }
  const message = typeof body?.message === "string" ? body.message.slice(0, 200) : "";
  if (!isTuffDay(message)) return Response.json({ reply: null, unlocked: false }, { headers: noStore });
  const pass = createCoffeePass(config.stripeKey);
  const headers = new Headers(noStore);
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  headers.append("Set-Cookie", `${COFFEE_COOKIE}=${pass}; Path=/; Max-Age=${coffeePassSecondsLeft(pass, config.stripeKey)}; HttpOnly; SameSite=Lax${secure}`);
  return Response.json({ reply: MIKE_GIFT_REPLY, unlocked: true }, { headers });
}
