import {
  COFFEE_COOKIE, FREE_LOOK_COOKIE, coffeeConfig, coffeePassEndsAt, freeLookState, readCookie,
  secondsUntilNextCafeDay
} from "../../../../lib/coffeePass.js";
import { passKeyFor, showPassKey } from "../../../../lib/coffeeKey.js";
import { getRedis } from "../../../../lib/redis.js";

export const dynamic = "force-dynamic";

// Whether this visitor has a coffee running, with its pass key to open it on
// another device, and how much of today's free look is left (counted from the
// first visit, so a reload does not reset it). Never returns a secret.
export async function GET(request) {
  const config = coffeeConfig();
  const cookies = request.headers.get("cookie");
  const headers = new Headers({ "Cache-Control": "no-store" });
  const pass = readCookie(cookies, COFFEE_COOKIE);
  const endsAt = config.enabled ? coffeePassEndsAt(pass, config.stripeKey) : 0;
  const unlocked = endsAt > 0;
  let passKey = null;
  if (unlocked) {
    try { passKey = await passKeyFor(getRedis(), pass, endsAt, config.stripeKey); } catch { passKey = null; }
  }
  let freeSeconds = 0;
  if (config.enabled && !unlocked) {
    const state = freeLookState(readCookie(cookies, FREE_LOOK_COOKIE), config.stripeKey);
    freeSeconds = state.secondsLeft;
    if (state.cookie) {
      const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
      headers.append("Set-Cookie", `${FREE_LOOK_COOKIE}=${state.cookie}; Path=/; Max-Age=${secondsUntilNextCafeDay()}; HttpOnly; SameSite=Lax${secure}`);
    }
  }
  return Response.json({
    enabled: config.enabled,
    unlocked,
    coffeeSeconds: unlocked ? Math.ceil((endsAt - Date.now()) / 1000) : 0,
    coffeeEndsAt: unlocked ? endsAt : null,
    passKey: passKey ? showPassKey(passKey) : null,
    paymentLink: config.enabled ? config.paymentLink : null,
    freeSeconds
  }, { headers });
}
