#!/usr/bin/env node
// Collects the "Search demand" snapshot by hand, in Live mode. The website
// collects it itself twice a day (lib/searchDemandSchedule.js).
// See docs/search-demand.md. Spending is explicit: without --run nothing is
// sent to DataForSEO.
//
//   node scripts/collect-search-demand.mjs                 plan: requests and estimated cost
//   node scripts/collect-search-demand.mjs --check [file]  validate a saved snapshot
//   node --env-file=.env.local scripts/collect-search-demand.mjs --run [--out file]
//        [--concurrency 4] [--allow-partial]
//
// --run needs DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD in the environment
// (keep them in the git-ignored .env.local, never in the repository). The new
// file is published when it is committed and pushed to main.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SEARCH_DEMAND_SNAPSHOT_FILE, validateSearchDemandSnapshot, searchDemandGroupRows, isNoisePhrase } from "../lib/searchDemand.js";
import { collectSearchDemand, searchDemandPlan, DATAFORSEO_EXPLORE_LIVE_PRICE_USD } from "../lib/searchDemandCollector.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] && !args[index + 1].startsWith("--") ? args[index + 1] : fallback;
};
const resolveFile = (value) => path.resolve(root, value || SEARCH_DEMAND_SNAPSHOT_FILE);
// More than this share of failed requests leaves the published file unchanged.
const MAX_FAILED_SHARE = 0.1;

function describe(snapshot) {
  const datasets = snapshot.datasets || [];
  const status = (value) => datasets.filter((dataset) => dataset.status === value).length;
  const groups = datasets.flatMap((dataset) => dataset.groups || []);
  const shown = new Set(datasets.flatMap((dataset) => (dataset.groups || []).flatMap((group) =>
    searchDemandGroupRows(group, "top").map(({ query }) => `${dataset.country}|${dataset.area}|${dataset.category}|${query}`)))).size;
  const hidden = groups.flatMap((group) => group.top || []).filter((item) => isNoisePhrase(item?.query)).length;
  return `${datasets.length} datasets (${status("complete")} complete, ${status("partial")} partial, ${status("failed")} failed), `
    + `${shown} phrases shown${hidden ? `, ${hidden} function-word phrases hidden` : ""}, collected ${snapshot.collectedAt}`;
}

async function check() {
  const file = resolveFile(option("--check"));
  const snapshot = JSON.parse(await fs.readFile(file, "utf8"));
  const problems = validateSearchDemandSnapshot(snapshot);
  if (problems.length) {
    console.error(`${path.relative(root, file)} is not valid:\n- ${problems.join("\n- ")}`);
    return 1;
  }
  console.log(`${path.relative(root, file)} is valid: ${describe(snapshot)}.`);
  return 0;
}

async function run() {
  const login = process.env.DATAFORSEO_LOGIN;
  const password = process.env.DATAFORSEO_PASSWORD;
  if (!login || !password) {
    console.error("DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD are required. Put them in .env.local and run:\n"
      + "  node --env-file=.env.local scripts/collect-search-demand.mjs --run");
    return 2;
  }
  const concurrency = Number(option("--concurrency", 4));
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) {
    console.error("--concurrency must be an integer from 1 to 8");
    return 2;
  }
  const plan = searchDemandPlan();
  console.log(`Collecting ${plan.requests} Google Trends requests (about $${plan.estimatedCostUsd.toFixed(2)})...`);
  let lastShown = 0;
  const { snapshot, stats } = await collectSearchDemand({ login, password, concurrency,
    onProgress: ({ done, total, failed }) => {
      if (done === total || done - lastShown >= 24) {
        lastShown = done;
        console.log(`  ${done}/${total} requests${failed ? `, ${failed} failed` : ""}`);
      }
    } });
  console.log(`Done in ${Math.round(stats.durationMs / 1000)} s: ${stats.succeeded} succeeded, ${stats.failed} failed, `
    + `${stats.retried} retried, DataForSEO cost $${stats.costUsd.toFixed(4)}.`);
  for (const error of stats.errors) console.log(`  ${error}`);
  const problems = validateSearchDemandSnapshot(snapshot);
  if (problems.length) {
    console.error(`The collected snapshot is not valid; nothing was written:\n- ${problems.join("\n- ")}`);
    return 1;
  }
  if (stats.failed > stats.requests * MAX_FAILED_SHARE && !flag("--allow-partial")) {
    console.error(`${stats.failed} of ${stats.requests} requests failed; the published file was left unchanged. `
      + "Retry later, or pass --allow-partial to save an incomplete collection.");
    return 1;
  }
  const file = resolveFile(option("--out"));
  const temporary = `${file}.${process.pid}.tmp`;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(temporary, `${JSON.stringify(snapshot)}\n`, { mode: 0o644 });
  await fs.rename(temporary, file);
  console.log(`Saved ${path.relative(root, file)}: ${describe(snapshot)}.`);
  console.log("Commit and push the file to main to publish it on the website.");
  return 0;
}

function showPlan() {
  const plan = searchDemandPlan();
  console.log(`Search demand collection plan: ${plan.zones} zones x ${plan.topics} topics = ${plan.requests} DataForSEO Live requests,`
    + ` about $${plan.estimatedCostUsd.toFixed(2)} at $${DATAFORSEO_EXPLORE_LIVE_PRICE_USD} each. Nothing was sent.`);
  console.log(`The website collects the same requests itself twice a day through the cheaper Standard queue (about $${plan.estimatedStandardCostUsd.toFixed(2)} each): docs/search-demand.md.`);
  console.log("To collect once by hand: node --env-file=.env.local scripts/collect-search-demand.mjs --run");
  return 0;
}

try {
  process.exitCode = flag("--check") ? await check() : flag("--run") ? await run() : showPlan();
} catch (error) {
  console.error(`Search demand collection failed: ${error?.message || error}`);
  process.exitCode = 1;
}
