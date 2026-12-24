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
  for (const k of Object.keys(env)) if (/^(SYNC_JOBS_SHEET|SHEET_MODE|SLACK_WEBHOOK|JOBS_SHEET_|BID_TRACKING_|SEARCH_Q)/.test(k)) delete env[k];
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

// A stand-in for the Apps Script web app: one tab, dedupes by link like Code.gs.
const SHEET = `
import http from "node:http";
import { config } from "./src/config.js";
import { writeJobsSheet } from "./src/sheet-append.js";
let rows = [{ link: "mine" }]; const actions = [];
const srv = http.createServer((q, r) => { let b = ""; q.on("data", (c) => (b += c)); q.on("end", () => {
  const d = JSON.parse(b); actions.push(d.action); let out = { ok: true };
  if (d.action === "replaceWarehouse") rows = [];
  else if (d.jobLink === globalThis.failLink) out = { ok: false, error: "boom" };
  else if (rows.some((x) => x.link === d.jobLink)) out.duplicate = true;
  else rows.push({ link: d.jobLink });
  r.end(JSON.stringify(out)); }); });
await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
config.jobsSheetWebappUrl = "http://127.0.0.1:" + srv.address().port;
const job = (n) => ({ id: "j" + n, title: "T" + n, organization: "C", url: "u" + n });
const links = () => rows.map((x) => x.link).join(",");
globalThis.failLink = "u2";
const a = await writeJobsSheet([job(1), job(2)], null);
const first = links();
globalThis.failLink = "";
rows = rows.filter((x) => x.link !== "u1");            // the user deletes a row
const b = await writeJobsSheet([job(1), job(2), job(3)], a.ledger);
const second = links();
config.jobsSheetName = "Other";
const c = await writeJobsSheet([job(1)], b.ledger);     // another tab starts fresh
srv.close(); srv.closeAllConnections?.();
console.log(JSON.stringify({ mode: config.sheetMode, first, second, failed: a.failed, other: c.total, actions }));`;
const SHEET_SET = { syncJobsSheet: true, jobsSheetUrl: "https://docs.google.com/spreadsheets/d/T/edit" };

test("append (default) keeps existing rows, retries failures, never re-adds a deleted row", () => {
  const r = run("sf", SHEET, SHEET_SET);
  assert.equal(r.mode, "append");
  assert.equal(r.first, "mine,u1");
  assert.equal(r.failed, 1);
  assert.equal(r.second, "mine,u2,u3");
  assert.equal(r.other, 1);
  assert.ok(!r.actions.includes("replaceWarehouse"));
});

test("replace clears the tab and refills it every run", () => {
  const r = run("sf", SHEET, { ...SHEET_SET, sheetMode: "replace" });
  assert.equal(r.first, "u1");
  assert.equal(r.second, "u1,u2,u3");
});

test("CSV only never contacts the sheet", () => {
  const r = run("sf", SHEET, { ...SHEET_SET, syncJobsSheet: false });
  assert.deepEqual(r.actions, []);
  assert.equal(r.second, "mine");
});

test("Slack webhook comes from settings.json, is reported as set only, and a failure alert hides addresses", () => {
  const hook = "https://hooks.slack.com/services/" + "T0/B0/x";
  const r = run("ai", `
import https from "node:https";
import { EventEmitter } from "node:events";
let sent = "";
const fake = (...a) => { const cb = a.find((x) => typeof x === "function"); const q = new EventEmitter();
  q.setTimeout = () => q; q.write = (b) => { sent += b; return true; }; q.end = (b) => { if (b) sent += b;
    const r = new EventEmitter(); r.statusCode = 200; r.setEncoding = () => {}; r.headers = {}; r.resume = () => {}; cb?.(r); q.emit("response", r);
    setImmediate(() => { r.emit("data", Buffer.from("ok")); r.emit("end"); }); }; return q; };
https.request = fake;
globalThis.fetch = async (_u, o) => { sent += o.body; return new Response("ok"); };
const { syncBuiltinESMExports } = await import("node:module"); syncBuiltinESMExports();
const { config } = await import("./src/config.js");
const { notifyCaptureFailed } = await import("./src/slack.js");
await notifyCaptureFailed({ webhookUrl: config.slackWebhookUrl, runId: 7, error: "boom at https://secret.example/x?k=1" });
console.log(JSON.stringify({ hook: config.slackWebhookUrl, sent }));`, { slackWebhookUrl: hook });
  assert.equal(r.hook, hook);
  assert.match(r.sent, /capture failed.*run #7/);
  assert.match(r.sent, /boom at <url>/);
  assert.ok(!r.sent.includes("secret.example"));
});
