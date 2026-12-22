import { COFFEE_COOKIE, coffeeConfig, coffeePassEndsAt, readCookie } from "../../../../lib/coffeePass.js";
import { SHARE_LIMIT, approveClaim } from "../../../../lib/coffeeShare.js";
import { getRedis } from "../../../../lib/redis.js";

export const dynamic = "force-dynamic";

const MESSAGES = {
  ok: ["☕ Done", "Your coffee is now open on your other device. You can close this page."],
  full: ["Already shared", `This coffee is already open on ${SHARE_LIMIT} other devices.`],
  expired: ["Code expired", "Ask for a new QR code on the other device, then scan it again."],
  nopass: ["No coffee here", "Scan the QR code with the phone or computer where you paid the $2 coffee."]
};

// Opened by the device that paid, when it scans the QR code shown on a
// blocked browser: hands its coffee over to that browser.
export async function GET(request) {
  const config = coffeeConfig();
  let result = "nopass";
  const pass = readCookie(request.headers.get("cookie"), COFFEE_COOKIE);
  const endsAt = config.enabled ? coffeePassEndsAt(pass, config.stripeKey) : 0;
  if (endsAt) {
    try { result = await approveClaim(getRedis(), new URL(request.url).searchParams.get("c"), pass, endsAt, config.stripeKey); }
    catch { result = "expired"; }
  }
  const [title, text] = MESSAGES[result];
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title} · Dinelli's Café</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#1c1410;color:#f6ead8;font:17px/1.5 Georgia,serif;text-align:center;padding:24px;box-sizing:border-box}h1{font-size:28px;margin:0 0 8px}a{color:#e8b86b}</style></head>
<body><main><h1>${title}</h1><p>${text}</p><p><a href="/">Back to the café</a></p></main></body></html>`;
  return new Response(html, { status: result === "ok" ? 200 : 400, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}
