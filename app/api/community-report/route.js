import { getRedis } from "../../../lib/redis.js";
import { withStorageErrors } from "../../../lib/storagePolicy.js";
import { createCommunityReportHandlers } from "../../../lib/communityReports.js";
import { telegramPush } from "../../../lib/telegramPush.js";
import { ntfyPush } from "../../../lib/ntfyPush.js";

export const runtime = "nodejs";
const handlers = createCommunityReportHandlers({
  store: getRedis,
  async notify(report) {
    const title = "Café moderation report";
    const body = `${report.id}\n${report.source} · ${report.nickname}\n${report.message}\nReason: ${report.reason}`;
    await Promise.allSettled([
      telegramPush({ title, body, icon: "⚑" }),
      ntfyPush({ title, body, priority: 5, tags: ["warning"] }),
    ]);
  },
});
export const POST = withStorageErrors(handlers.POST);
export const GET = withStorageErrors(handlers.GET);
