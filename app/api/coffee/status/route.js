import { COFFEE_COOKIE, FREE_LOOK_SECONDS, coffeeConfig, isValidCoffeePass, readCookie } from "../../../../lib/coffeePass.js";

export const dynamic = "force-dynamic";

// Whether this visitor already bought today's coffee. Never returns a secret.
export async function GET(request) {
  const config = coffeeConfig();
  const unlocked = config.enabled && isValidCoffeePass(readCookie(request.headers.get("cookie"), COFFEE_COOKIE), config.stripeKey);
  return Response.json(
    { enabled: config.enabled, unlocked, paymentLink: config.enabled ? config.paymentLink : null, freeSeconds: FREE_LOOK_SECONDS },
    { headers: { "Cache-Control": "no-store" } }
  );
}
