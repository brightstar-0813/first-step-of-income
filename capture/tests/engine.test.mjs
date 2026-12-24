// Engine behaviour per track: capture rules and config (sheet writing is opt-in).
// Each case runs in its own process because the track is fixed at import time.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function run(track, code, settings) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "fsoi-cap-"));
  if (settings) fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify(settings));
  const env = { ...process.env, FSOI_CAPTURE_HOME: home, FSOI_TRACK: track };
  for (const k of Object.keys(env)) if (/^(SYNC_JOBS_SHEET|JOBS_SHEET_|BID_TRACKING_|SEARCH_Q)/.test(k)) delete env[k];
  try {
    const out = execFileSync(process.execPath, ["--input-type=module", "-e", code], { cwd: root, env, encoding: "utf8" });
    return JSON.parse(out.trim().split("\n").pop());
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

const RULES = `
import { captureRuleReason } from "./src/filter.js";
const job = (o) => ({ work_arrangement: "Remote", location: "United States", url: "https://example.com/j/1", description: "", ...o });
const t = JSON.parse(process.env.TITLE_JSON);
console.log(JSON.stringify({
  keep: captureRuleReason(job({ title: t.keep })),
  hybrid: captureRuleReason(job({ title: t.keep, work_arrangement: "Hybrid" })),
  india: captureRuleReason(job({ title: t.keep, location: "Remote, India" })),
  linkedin: captureRuleReason(job({ title: t.keep, url: "https://www.linkedin.com/jobs/view/1" })),
  off: captureRuleReason(job({ title: "Account Executive" })),
}));`;

const TITLES = { sf: "Salesforce Developer", fs: "Full Stack Engineer", de: "Data Engineer", ai: "AI Engineer" };

for (const [track, keep] of Object.entries(TITLES)) {
  test(`${track}: capture rules`, () => {
    process.env.TITLE_JSON = JSON.stringify({ keep });
    const r = run(track, RULES);
    assert.equal(r.keep, null);
    assert.equal(r.hybrid, "not remote");
    assert.equal(r.india, "location not US");
    assert.equal(r.linkedin, "LinkedIn URL excluded");
    assert.match(r.off, /^low .* relevance$/);
  });
}

const CFG = `
import { config } from "./src/config.js";
console.log(JSON.stringify({
  track: config.trackId, sync: config.syncJobsSheet, webapp: config.jobsSheetWebappUrl,
  sheet: config.jobsSheetUrl, bid: config.bidTrackingSheetUrl, name: config.jobsSheetName,
  dice: config.captureDice, remotive: config.captureRemotive, diceMode: config.diceMode,
}));`;

test("sheet writing is off and no sheet address is built in", () => {
  for (const track of Object.keys(TITLES)) {
    const c = run(track, CFG);
    assert.equal(c.track, track);
    assert.equal(c.sync, false);
    assert.equal(c.webapp, "");
    assert.equal(c.sheet, "");
    assert.equal(c.bid || "", "");
  }
});

test("settings.json turns sheet writing on and picks sources", () => {
  const c = run("de", CFG, {
    syncJobsSheet: true,
    jobsSheetWebappUrl: "https://example.invalid/exec",
    jobsSheetName: "My-DE-Jobs",
    diceMode: "api",
    sources: { dice: false, remotive: true },
  });
  assert.equal(c.sync, true);
  assert.equal(c.webapp, "https://example.invalid/exec");
  assert.equal(c.name, "My-DE-Jobs");
  assert.equal(c.dice, false);
  assert.equal(c.remotive, true);
  assert.equal(c.diceMode, "api");
});
