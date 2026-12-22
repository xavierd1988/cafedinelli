import { COFFEE_COOKIE, coffeeConfig, coffeePassEndingAt, coffeePassSecondsLeft } from "../../../../lib/coffeePass.js";
import { redeemPassKey } from "../../../../lib/coffeeKey.js";
import { extractIp } from "../../../../lib/presenceStore.js";
import { getRedis } from "../../../../lib/redis.js";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store" };

// "I already have a pass key": opens the coffee paid on another device.
export async function POST(request) {
  const config = coffeeConfig();
  if (!config.enabled) return Response.json({ error: "off" }, { status: 404, headers: noStore });
  let body = null;
  try { body = await request.json(); } catch { body = null; }
  const input = typeof body?.key === "string" ? body.key.slice(0, 40) : "";
  let result;
  try { result = await redeemPassKey(getRedis(), input, extractIp(request), config.stripeKey); }
  catch { return Response.json({ error: "unavailable" }, { status: 503, headers: noStore }); }
  if (result.error) return Response.json({ error: result.error }, { status: result.error === "tries" ? 429 : 400, headers: noStore });
  const pass = coffeePassEndingAt(config.stripeKey, result.endsAt);
  const seconds = coffeePassSecondsLeft(pass, config.stripeKey);
  if (!seconds) return Response.json({ error: "wrong" }, { status: 400, headers: noStore });
  const headers = new Headers(noStore);
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  headers.append("Set-Cookie", `${COFFEE_COOKIE}=${pass}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Lax${secure}`);
  return Response.json({ unlocked: true }, { headers });
}
