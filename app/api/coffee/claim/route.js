import QRCode from "qrcode";
import { COFFEE_COOKIE, coffeeConfig, coffeePassEndingAt, coffeePassSecondsLeft } from "../../../../lib/coffeePass.js";
import { createClaim, takeApprovedClaim } from "../../../../lib/coffeeShare.js";
import { getRedis } from "../../../../lib/redis.js";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store" };

// "Already paid on another device?": the blocked browser asks for a code and
// shows it as a QR code to scan with the device that paid.
export async function POST(request) {
  const config = coffeeConfig();
  if (!config.enabled) return Response.json({ error: "off" }, { status: 404, headers: noStore });
  try {
    const code = await createClaim(getRedis());
    const link = new URL(`/api/coffee/share?c=${code}`, request.url).toString();
    const qr = await QRCode.toString(link, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
    return Response.json({ code, qr }, { headers: noStore });
  } catch {
    return Response.json({ error: "unavailable" }, { status: 503, headers: noStore });
  }
}

// The blocked browser asks every few seconds whether its code was scanned;
// once it was, it gets the same coffee as the device that paid.
export async function GET(request) {
  const config = coffeeConfig();
  if (!config.enabled) return Response.json({ unlocked: false }, { headers: noStore });
  let endsAt = 0;
  try { endsAt = await takeApprovedClaim(getRedis(), new URL(request.url).searchParams.get("c")); } catch { endsAt = 0; }
  const pass = endsAt ? coffeePassEndingAt(config.stripeKey, endsAt) : null;
  const seconds = pass ? coffeePassSecondsLeft(pass, config.stripeKey) : 0;
  if (!seconds) return Response.json({ unlocked: false }, { headers: noStore });
  const headers = new Headers(noStore);
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  headers.append("Set-Cookie", `${COFFEE_COOKIE}=${pass}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Lax${secure}`);
  return Response.json({ unlocked: true }, { headers });
}
