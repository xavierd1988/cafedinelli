import {
  COFFEE_COOKIE, FREE_LOOK_COOKIE, coffeeConfig, coffeePassEndingAt, coffeePassSecondsLeft, freeLookState, readCookie,
  secondsUntilNextCafeDay
} from "../../../../lib/coffeePass.js";
import { paidConnectionEndsAt } from "../../../../lib/coffeeShare.js";
import { extractIp } from "../../../../lib/presenceStore.js";
import { getRedis } from "../../../../lib/redis.js";

export const dynamic = "force-dynamic";

// Whether this visitor has a coffee running (in this browser, or paid from the
// same internet connection), and how much of today's free look is left
// (counted from the first visit, so a reload does not reset it). Never
// returns a secret.
export async function GET(request) {
  const config = coffeeConfig();
  const cookies = request.headers.get("cookie");
  const headers = new Headers({ "Cache-Control": "no-store" });
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  let coffeeSeconds = config.enabled ? coffeePassSecondsLeft(readCookie(cookies, COFFEE_COOKIE), config.stripeKey) : 0;
  if (config.enabled && coffeeSeconds === 0) {
    let endsAt = 0;
    try { endsAt = await paidConnectionEndsAt(getRedis(), extractIp(request), config.stripeKey); } catch { endsAt = 0; }
    if (endsAt) {
      const pass = coffeePassEndingAt(config.stripeKey, endsAt);
      coffeeSeconds = coffeePassSecondsLeft(pass, config.stripeKey);
      if (coffeeSeconds > 0) headers.append("Set-Cookie", `${COFFEE_COOKIE}=${pass}; Path=/; Max-Age=${coffeeSeconds}; HttpOnly; SameSite=Lax${secure}`);
    }
  }
  const unlocked = coffeeSeconds > 0;
  let freeSeconds = 0;
  if (config.enabled && !unlocked) {
    const state = freeLookState(readCookie(cookies, FREE_LOOK_COOKIE), config.stripeKey);
    freeSeconds = state.secondsLeft;
    if (state.cookie) {
      headers.append("Set-Cookie", `${FREE_LOOK_COOKIE}=${state.cookie}; Path=/; Max-Age=${secondsUntilNextCafeDay()}; HttpOnly; SameSite=Lax${secure}`);
    }
  }
  return Response.json(
    { enabled: config.enabled, unlocked, coffeeSeconds, paymentLink: config.enabled ? config.paymentLink : null, freeSeconds },
    { headers }
  );
}
