import { runShopProducts } from "../../../../lib/shopProducts.js";
import { cronRejection } from "../../../../lib/ownerAccess.js";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Called every ten minutes by Vercel Cron; pays for one collection a day at most.
export async function GET(request) {
  const rejected = cronRejection(request);
  if (rejected) return rejected;
  const headers = { "Cache-Control": "no-store" };
  try {
    const result = await runShopProducts();
    if (result.action !== "idle") console.log("shop-products", JSON.stringify(result));
    return Response.json(result, { headers });
  } catch {
    return Response.json({ error: "Shop collection temporarily unavailable" }, { status: 503, headers });
  }
}
