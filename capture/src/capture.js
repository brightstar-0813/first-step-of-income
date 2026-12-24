/**
 * Capture track jobs — public APIs/feeds first (Greenhouse, Lever, Ashby,
 * Remotive, Jobicy, Remote OK, WWR, Working Nomads, Jobspresso, SkipTheDrive,
 * Arc.dev, Remote Rocketship, NoDesk, Dynamite Jobs, JustRemote, Himalayas,
 * Jobgether, Arbeitnow, The Muse, USAJOBS, Adzuna), plus Dice, JobRight,
 * Built In, and Playwright ZipRecruiter.
 * Monster / CareerBuilder stay off by default (use the Chrome extension). Optional Google Jobs via SerpAPI.
 */

import { chromium } from "playwright";
import { config } from "./config.js";
import { browserLaunchOptions } from "./browser.js";
import { searchDiceJobs } from "./dice/search.js";
import { scrapeJobDetails } from "./dice/detail.js";
import { searchDiceApiJobs } from "./dice/api.js";
import { searchJobrightJobs } from "./jobright/search.js";
import { searchBuiltinJobs } from "./builtin/search.js";
import { searchGreenhouseJobs } from "./greenhouse/search.js";
import { searchLeverJobs } from "./lever/search.js";
import { searchAshbyJobs } from "./ashby/search.js";
import { searchZiprecruiterJobs } from "./ziprecruiter/search.js";
import { searchMonsterJobs } from "./monster/search.js";
import { searchIndeedJobs } from "./indeed/search.js";
import { searchIndeedApiJobs } from "./indeed/api.js";
import { searchSimplyhiredJobs } from "./simplyhired/search.js";
import { searchCareerbuilderJobs } from "./careerbuilder/search.js";
import { searchRemotiveJobs } from "./remotive/search.js";
import { searchJobicyJobs } from "./jobicy/search.js";
import { searchRemoteokJobs } from "./remoteok/search.js";
import { searchWwrJobs } from "./wwr/search.js";
import { searchHimalayasJobs } from "./himalayas/search.js";
import { searchJobgetherJobs } from "./jobgether/search.js";
import { searchArbeitnowJobs } from "./arbeitnow/search.js";
import { searchThemuseJobs } from "./themuse/search.js";
import { searchWorkingnomadsJobs } from "./workingnomads/search.js";
import { searchJobspressoJobs } from "./jobspresso/search.js";
import { searchSkipthedriveJobs } from "./skipthedrive/search.js";
import { searchArcJobs } from "./arc/search.js";
import { searchRemoterocketshipJobs } from "./remoterocketship/search.js";
import { searchNodeskJobs } from "./nodesk/search.js";
import { searchDynamitejobsJobs } from "./dynamitejobs/search.js";
import { searchJustremoteJobs } from "./justremote/search.js";
import { searchUsajobsJobs } from "./usajobs/search.js";
import { searchAdzunaJobs } from "./adzuna/search.js";
import { searchGoogleJobs } from "./googlejobs/search.js";
import { captureRuleReason, looksTrackTitle } from "./filter.js";
import {
  beginRun,
  finishRun,
  upsertJob,
  syncCsv,
  closeStore,
  getMeta,
  setMeta,
  pruneStore,
  repairJobrightUrls,
  removeJobsWhere,
} from "./store.js";
import {
  loadBidTrackingExclusions,
  isExcludedBySheet,
} from "./sheet-exclude.js";
import { readCsvFile } from "./csv.js";
import { writeJobsSheet } from "./sheet-append.js";
import { notifyCaptureComplete, notifyCaptureFailed } from "./slack.js";

let running = false;
let sheetExclusions = null;

function ingestJobs(jobs, runId, counts, newJobs) {
  for (const job of jobs) {
    if (!job?.id) {
      counts.skippedCount += 1;
      continue;
    }
    if (isExcludedBySheet(job, sheetExclusions)) {
      counts.skippedCount += 1;
      console.log(`[filter] skip ${job.id}: already on bid-tracking sheet`);
      continue;
    }
    const reason = captureRuleReason(job);
    if (reason) {
      counts.skippedCount += 1;
      console.log(`[filter] skip ${job.id}: ${reason}`);
      continue;
    }
    const { status, job: saved } = upsertJob(job, runId);
    if (status === "new") {
      counts.newCount += 1;
      newJobs.push(saved);
    } else {
      counts.updatedCount += 1;
    }
  }
}

function enabledSources() {
  // Status/log order mirrors apply yield: Built In → Himalayas → Greenhouse → Dice → …
  const out = [];
  if (config.captureBuiltin) out.push("builtin");
  if (config.captureHimalayas) out.push("himalayas");
  if (config.captureGreenhouse) out.push("greenhouse");
  if (config.captureDice) out.push("dice");
  if (config.captureLever) out.push("lever");
  if (config.captureAshby) out.push("ashby");
  if (config.captureRemotive) out.push("remotive");
  if (config.captureJobicy) out.push("jobicy");
  if (config.captureRemoteok) out.push("remoteok");
  if (config.captureWwr) out.push("wwr");
  if (config.captureJobgether) out.push("jobgether");
  if (config.captureArbeitnow) out.push("arbeitnow");
  if (config.captureThemuse) out.push("themuse");
  if (config.captureWorkingnomads) out.push("workingnomads");
  if (config.captureJobspresso) out.push("jobspresso");
  if (config.captureSkipthedrive) out.push("skipthedrive");
  if (config.captureArc) out.push("arc");
  if (config.captureRemoterocketship) out.push("remoterocketship");
  if (config.captureNodesk) out.push("nodesk");
  if (config.captureDynamitejobs) out.push("dynamitejobs");
  if (config.captureJustremote) out.push("justremote");
  if (config.captureUsajobs) out.push("usajobs");
  if (config.captureAdzuna) out.push("adzuna");
  if (config.captureGooglejobs) out.push("googlejobs");
  if (config.captureZiprecruiter) out.push("ziprecruiter");
  if (config.captureMonster) out.push("monster");
  if (config.captureIndeed) out.push("indeed");
  if (config.captureSimplyhired) out.push("simplyhired");
  if (config.captureCareerbuilder) out.push("careerbuilder");
  if (config.captureJobright) out.push("jobright");
  return out;
}

/** Per-run source health: { source, jobs, status, note }. */
let sourceHealth = [];

/** ok | empty | degraded | blocked | auth | error */
function recordHealth(name, result, err) {
  const jobs = Array.isArray(result?.jobs) ? result.jobs.length : 0;
  let status = result?.status;
  if (err) status = "error";
  else if (!status) status = result?.blocked ? "blocked" : jobs ? "ok" : "empty";
  const note = err ? err.message : String(result?.note || "");
  sourceHealth.push({ source: name, jobs, status, note });
}

/** Runs one adapter; `fn` must return the adapter result ({ jobs, status?, note?, blocked? }). */
async function runNamedSource(name, fn) {
  try {
    const result = await fn();
    recordHealth(name, result, null);
    return result;
  } catch (err) {
    console.warn(`[capture] ${name} failed: ${err.message}`);
    recordHealth(name, null, err);
    return null;
  }
}

function logHealthSummary() {
  if (!sourceHealth.length) return;
  console.log("[capture] source health:");
  for (const h of sourceHealth) {
    const flag = ["ok", "empty"].includes(h.status) ? "  " : "!!";
    console.log(
      `  ${flag} ${h.source.padEnd(14)} ${h.status.padEnd(9)} jobs=${String(h.jobs).padEnd(4)} ${h.note}`
    );
  }
  const bad = sourceHealth.filter((h) => !["ok", "empty"].includes(h.status));
  if (bad.length) {
    console.warn(
      `[capture] WARNING unhealthy sources: ${bad.map((h) => `${h.source}(${h.status})`).join(", ")}`
    );
  }
}

async function collectFeedJobs() {
  // Himalayas + Greenhouse first among feeds (highest apply yield after Built In).
  const runners = [];
  if (config.captureHimalayas) runners.push(["himalayas", searchHimalayasJobs]);
  if (config.captureGreenhouse) runners.push(["greenhouse", searchGreenhouseJobs]);
  if (config.captureLever) runners.push(["lever", searchLeverJobs]);
  if (config.captureAshby) runners.push(["ashby", searchAshbyJobs]);
  if (config.captureRemotive) runners.push(["remotive", searchRemotiveJobs]);
  if (config.captureJobicy) runners.push(["jobicy", searchJobicyJobs]);
  if (config.captureRemoteok) runners.push(["remoteok", searchRemoteokJobs]);
  if (config.captureWwr) runners.push(["wwr", searchWwrJobs]);
  if (config.captureJobgether) runners.push(["jobgether", searchJobgetherJobs]);
  if (config.captureArbeitnow) runners.push(["arbeitnow", searchArbeitnowJobs]);
  if (config.captureThemuse) runners.push(["themuse", searchThemuseJobs]);
  if (config.captureWorkingnomads)
    runners.push(["workingnomads", searchWorkingnomadsJobs]);
  if (config.captureJobspresso) runners.push(["jobspresso", searchJobspressoJobs]);
  if (config.captureSkipthedrive)
    runners.push(["skipthedrive", searchSkipthedriveJobs]);
  if (config.captureArc) runners.push(["arc", searchArcJobs]);
  if (config.captureRemoterocketship)
    runners.push(["remoterocketship", searchRemoterocketshipJobs]);
  if (config.captureNodesk) runners.push(["nodesk", searchNodeskJobs]);
  if (config.captureDynamitejobs)
    runners.push(["dynamitejobs", searchDynamitejobsJobs]);
  if (config.captureJustremote)
    runners.push(["justremote", searchJustremoteJobs]);
  if (config.captureUsajobs) runners.push(["usajobs", searchUsajobsJobs]);
  if (config.captureAdzuna) runners.push(["adzuna", searchAdzunaJobs]);
  if (config.captureGooglejobs) runners.push(["googlejobs", searchGoogleJobs]);
  if (config.captureIndeed && config.indeedMode === "api") {
    runners.push(["indeed", searchIndeedApiJobs]);
  }
  if (config.captureSimplyhired) runners.push(["simplyhired", searchSimplyhiredJobs]);
  if (!runners.length) return [];

  const batches = await Promise.all(
    runners.map(async ([name, fn]) => {
      const result = await runNamedSource(name, fn);
      const jobs = result?.jobs || [];
      console.log(`[capture] ${name} jobs: ${jobs.length}`);
      return jobs;
    })
  );
  return batches.flat();
}

export async function runCapture({ skipSlack = false } = {}) {
  if (running) {
    return { ok: false, error: "Capture already in progress" };
  }
  running = true;
  const runId = beginRun();
  const counts = { newCount: 0, updatedCount: 0, skippedCount: 0 };
  const newJobs = [];
  const enabled = enabledSources();

  console.log(
    `[capture] run #${runId} starting (q=${config.searchQ}) sources=${enabled.join(",")}`
  );

  let browser;
  try {
    sheetExclusions = null;
    sourceHealth = [];
    if (config.excludeBidTrackingSheet && (config.bidTrackingSheetUrl || config.bidTrackingSheetId)) {
      sheetExclusions = await loadBidTrackingExclusions();
      if (!sheetExclusions.ok) {
        console.warn(
          `[sheet] exclusions unavailable (${sheetExclusions.error}) — continuing without sheet filter`
        );
      }
    }

    const feedPromise = collectFeedJobs();

    browser = await chromium.launch(browserLaunchOptions(config.headless));

    // Built In before Dice (highest Playwright yield).
    if (config.captureBuiltin) {
      await runNamedSource("builtin", async () => {
        const result = await searchBuiltinJobs(browser);
        console.log(`[capture] builtin jobs: ${result.jobs.length}`);
        ingestJobs(result.jobs, runId, counts, newJobs);
        return result;
      });
    }

    if (config.captureDice) {
      await runNamedSource("dice", async () => {
        if (config.diceMode === "api") {
          const { jobs } = await searchDiceApiJobs();
          ingestJobs(jobs, runId, counts, newJobs);
          return { jobs, note: jobs.length ? "" : "API returned no matching jobs" };
        }
        const { jobs: stubs } = await searchDiceJobs(browser);
        const relevant = stubs.filter((s) => looksTrackTitle(s.title));
        const skippedTitle = stubs.length - relevant.length;
        console.log(
          `[capture] dice listings: ${stubs.length}` +
            (skippedTitle
              ? ` (skip ${skippedTitle} unrelated titles before detail)`
              : "")
        );
        const details = await scrapeJobDetails(browser, relevant);
        console.log(`[capture] dice details: ${details.length}`);
        ingestJobs(details, runId, counts, newJobs);
        return {
          jobs: details,
          note: stubs.length ? "" : "search returned no listings",
        };
      });
    }

    if (config.captureZiprecruiter) {
      await runNamedSource("ziprecruiter", async () => {
        const result = await searchZiprecruiterJobs(browser);
        console.log(
          `[capture] ziprecruiter jobs: ${result.jobs.length}${result.blocked ? " (blocked)" : ""}`
        );
        ingestJobs(result.jobs, runId, counts, newJobs);
        return result;
      });
    }

    if (config.captureMonster) {
      await runNamedSource("monster", async () => {
        const result = await searchMonsterJobs(browser);
        console.log(
          `[capture] monster jobs: ${result.jobs.length}${result.blocked ? " (blocked)" : ""}`
        );
        ingestJobs(result.jobs, runId, counts, newJobs);
        return result;
      });
    }

    if (config.captureIndeed && config.indeedMode === "browser") {
      await runNamedSource("indeed", async () => {
        const result = await searchIndeedJobs(browser);
        console.log(
          `[capture] indeed jobs: ${result.jobs.length}${result.blocked ? " (blocked)" : ""}`
        );
        ingestJobs(result.jobs, runId, counts, newJobs);
        return result;
      });
    }

    if (config.captureCareerbuilder) {
      await runNamedSource("careerbuilder", async () => {
        const result = await searchCareerbuilderJobs(browser);
        console.log(
          `[capture] careerbuilder jobs: ${result.jobs.length}${result.blocked ? " (blocked)" : ""}`
        );
        ingestJobs(result.jobs, runId, counts, newJobs);
        return result;
      });
    }

    const feedJobs = await feedPromise;
    if (feedJobs.length) {
      ingestJobs(feedJobs, runId, counts, newJobs);
    }

    // JobRight last among browser sources (lowest source priority).
    if (config.captureJobright) {
      await runNamedSource("jobright", async () => {
        const result = await searchJobrightJobs(browser);
        console.log(`[capture] jobright jobs: ${result.jobs.length}`);
        ingestJobs(result.jobs, runId, counts, newJobs);
        return result;
      });
    }

    const repaired = repairJobrightUrls();
    if (repaired.repaired > 0) {
      console.log(
        `[capture] repaired ${repaired.repaired} incomplete JobRight URLs`
      );
    }

    const pruned = pruneStore();
    if (pruned.removed > 0) {
      console.log(
        `[capture] pruned ${pruned.removed} legacy jobs no longer matching rule`
      );
    }

    if (sheetExclusions?.ok) {
      const { removed } = removeJobsWhere((job) =>
        isExcludedBySheet(job, sheetExclusions)
      );
      if (removed > 0) {
        console.log(
          `[capture] removed ${removed} jobs already on bid-tracking sheet`
        );
      }
      // Don't Slack-notify "new" jobs that were on the sheet after all.
      for (let i = newJobs.length - 1; i >= 0; i -= 1) {
        if (isExcludedBySheet(newJobs[i], sheetExclusions)) {
          newJobs.splice(i, 1);
          counts.newCount = Math.max(0, counts.newCount - 1);
        }
      }
    }

    const csvOut = syncCsv();
    console.log(
      `[capture] done — new=${counts.newCount} updated=${counts.updatedCount} skipped=${counts.skippedCount}`
    );
    console.log(
      `[capture] csv=${csvOut.csvPath} (rows=${csvOut.count})`
    );
    const parts = Object.entries(csvOut.bySource || {})
      .filter(([, v]) => v.count > 0)
      .map(([src, v]) => `${src}=${v.count}`)
      .join(", ");
    if (parts) {
      console.log(`[capture] per-source csv: ${parts}`);
    }
    logHealthSummary();
    setMeta(
      "last_source_health",
      JSON.stringify({ runId, at: new Date().toISOString(), sources: sourceHealth })
    );

    let sheetOut = null;
    if (config.syncJobsSheet) {
      try {
        const csvRows = readCsvFile(csvOut.latestPath || config.csvLatestPath);
        console.log(
          `[sheet] ${config.sheetMode}: ${csvRows.length} jobs in ${csvOut.latestPath || config.csvLatestPath}`
        );
        const { ledger, doneIds, ...out } = await writeJobsSheet(csvRows, getMeta("sheet_ledger"));
        sheetOut = out;
        if (ledger) setMeta("sheet_ledger", ledger);
        if (sheetOut.skipped) {
          console.log(
            `[sheet] sync skipped${sheetOut.error ? ` (${sheetOut.error})` : ""}`
          );
        } else {
          console.log(
            `[sheet] ${sheetOut.sheetName}: appended=${sheetOut.appended} duplicate=${sheetOut.duplicate} failed=${sheetOut.failed} total=${sheetOut.total}`
          );
          if (sheetOut.error) console.warn(`[sheet] ${sheetOut.error}`);
        }
      } catch (sheetErr) {
        console.warn(`[sheet] ${sheetErr.message}`);
      }
    }

    if (!skipSlack) {
      try {
        await notifyCaptureComplete({
          webhookUrl: config.slackWebhookUrl,
          runId,
          source: enabled.join("+"),
          ...counts,
          newJobs,
          health: sourceHealth,
        });
      } catch (slackErr) {
        console.warn(`[slack] ${slackErr.message}`);
      }
    }

    finishRun(runId, counts);
    return {
      ok: true,
      runId,
      ...counts,
      newJobs,
      csvPath: csvOut.csvPath,
      latestPath: csvOut.latestPath,
      csvCount: csvOut.count,
      lastCsv: getMeta("last_csv_path"),
      sheet: sheetOut,
      health: sourceHealth,
    };
  } catch (err) {
    const error = err.message || String(err);
    console.error(`[capture] failed: ${error}`);
    finishRun(runId, counts, error);
    if (!skipSlack) {
      await notifyCaptureFailed({ webhookUrl: config.slackWebhookUrl, runId, error }).catch((slackErr) =>
        console.warn(`[slack] ${slackErr.message}`)
      );
    }
    return { ok: false, runId, ...counts, error };
  } finally {
    if (browser) await browser.close().catch(() => {});
    running = false;
  }
}

export function isCaptureRunning() {
  return running;
}

const isMain =
  process.argv[1] &&
  (process.argv[1].endsWith("capture.js") ||
    process.argv[1].replace(/\\/g, "/").endsWith("/src/capture.js"));

if (isMain) {
  runCapture()
    .then((result) => {
      closeStore();
      process.exit(result.ok ? 0 : 1);
    })
    .catch((err) => {
      console.error(err);
      closeStore();
      process.exit(1);
    });
}
