import {
  COFFEE_COOKIE, FREE_LOOK_COOKIE, coffeeConfig, freeLookState, isValidCoffeePass, readCookie,
  secondsUntilNextCafeDay
} from "../../../../lib/coffeePass.js";

export const dynamic = "force-dynamic";

// Whether this visitor already bought today's coffee, and how much of today's
// free look is left (counted from the first visit, so a reload does not reset
// it). Never returns a secret.
export async function GET(request) {
  const config = coffeeConfig();
  const cookies = request.headers.get("cookie");
  const unlocked = config.enabled && isValidCoffeePass(readCookie(cookies, COFFEE_COOKIE), config.stripeKey);
  const headers = new Headers({ "Cache-Control": "no-store" });
  let freeSeconds = 0;
  if (config.enabled && !unlocked) {
    const state = freeLookState(readCookie(cookies, FREE_LOOK_COOKIE), config.stripeKey);
    freeSeconds = state.secondsLeft;
    if (state.cookie) {
      const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
      headers.append("Set-Cookie", `${FREE_LOOK_COOKIE}=${state.cookie}; Path=/; Max-Age=${secondsUntilNextCafeDay()}; HttpOnly; SameSite=Lax${secure}`);
    }
  }
  return Response.json(
    { enabled: config.enabled, unlocked, paymentLink: config.enabled ? config.paymentLink : null, freeSeconds },
    { headers }
  );
}
