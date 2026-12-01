"use strict";
/* eslint-disable @typescript-eslint/no-require-imports -- Standalone Node entry point. */
const path = require("node:path");

async function main() {
  const root = path.resolve(__dirname, "..");
  process.chdir(root);
  // Use the same checkout and configured store as the local Jarvis server.
  require("@next/env").loadEnvConfig(root, process.env.NODE_ENV !== "production");
  require("./codexforge-brain-runtime.cjs");
  const { saveScheduledDailyBrief } = require("../src/lib/codexforge/trading-research/daily-brief.server.ts");
  const { newsBriefHref } = require("../src/lib/codexforge/trading-research/daily-brief-types.ts");
  const brief = await saveScheduledDailyBrief();
  console.log(JSON.stringify({ date: brief.date, capturedAt: brief.capturedAt, href: newsBriefHref(brief.id),
    quotes: brief.quotes.length, headlines: brief.headlines.length, coverage: brief.coverage }));
}

main().catch(error => {
  console.error("Could not save the scheduled market brief.", error.message);
  process.exitCode = 1;
});
