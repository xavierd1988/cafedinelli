import { withStorageErrors } from "../../../lib/storagePolicy.js";
import { OWNER_COOKIE, OWNER_SECONDS, ownerCookieValue, redeemOwnerCode, sendOwnerCode } from "../../../lib/ownerAccess.js";
import { telegramPush } from "../../../lib/telegramPush.js";
import { getRedis } from "../../../lib/redis.js";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store" };

// {} sends a code to the owner's Telegram; { code } checks it and remembers this browser.
async function handlePOST(request) {
  const secret = String(process.env.CRON_SECRET || "").trim();
  let body = null;
  try { body = await request.json(); } catch { body = null; }
  if (typeof body?.code === "string") {
    if (!(await redeemOwnerCode(getRedis(), body.code, secret))) {
      return Response.json({ error: "wrong" }, { status: 400, headers: noStore });
    }
    const headers = new Headers(noStore);
    const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
    headers.append("Set-Cookie", `${OWNER_COOKIE}=${ownerCookieValue(secret)}; Path=/; Max-Age=${OWNER_SECONDS}; HttpOnly; SameSite=Strict${secure}`);
    return Response.json({ owner: true }, { headers });
  }
  const result = await sendOwnerCode(getRedis(), (code) => telegramPush({
    title: "Your café code",
    body: `${code}\nType it at the cash register within 10 minutes. If you did not ask for it, ignore this message.`,
    icon: "🔑",
    evenWhenMuted: true
  }), secret);
  return Response.json(result, { status: result.error ? (result.error === "tries" ? 429 : 503) : 200, headers: noStore });
}

export const POST = withStorageErrors(handlePOST);
