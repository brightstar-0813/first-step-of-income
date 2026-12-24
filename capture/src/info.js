/**
 * Print the effective settings of one track as JSON (for the FSOI agent / dashboard).
 * Sheet addresses are reported as set / not set only.
 *
 *   node src/info.js --track de
 */
import { config } from "./config.js";

const sources = {};
for (const [k, v] of Object.entries(config)) {
  const m = /^capture([A-Z]\w*)$/.exec(k);
  if (m && typeof v === "boolean") sources[m[1].toLowerCase()] = v;
}

console.log(
  JSON.stringify({
    track: config.trackId,
    label: config.trackLabel,
    home: config.home,
    csv: config.csvLatestPath,
    sources,
    searchQueries: config.searchQueries || [],
    roleTitles: config.roleTitles || [],
    recentDays: config.recentDays,
    maxPages: config.maxPages,
    diceMode: config.diceMode,
    syncJobsSheet: config.syncJobsSheet,
    sheetMode: config.sheetMode,
    jobsSheetName: config.jobsSheetName,
    excludeBidTrackingSheet: config.excludeBidTrackingSheet,
    jobsSheetWebappUrlSet: Boolean(config.jobsSheetWebappUrl),
    jobsSheetUrlSet: Boolean(config.jobsSheetUrl),
    slackWebhookUrlSet: Boolean(config.slackWebhookUrl),
    bidTrackingSheetSet: Boolean(config.bidTrackingSheetUrl || config.bidTrackingSheetId),
  })
);
