import test from "node:test";
import assert from "node:assert/strict";
import {
  SHEET_SYNC_MISSING_FOLDER,
  csvRowFromListedFolder,
  formatSheetSyncStatus,
  matchFolderForJob,
  queueDisplayNo,
  reconcileQueueJobWithSheet,
  reconcileQueueWithSheetRows,
  sheetStatusLooksApplied,
  sheetStatusLooksInactive,
  sheetStatusLooksReady
} from "../sheet-sync.js";
import { csvRowFromFolderName } from "../job-folder.js";

const builtinLink = "https://builtin.com/job/salesforce-technical-lead/11462197";
const job = {
  csvRow: 19,
  title: "Salesforce Technical Lead",
  company: "American Society for the Prevention of Cruelty to Animals",
  jdLink: builtinLink,
  status: "pending",
  applied: false
};
const readyRow = {
  jobNo: "19",
  title: job.title,
  company: job.company,
  link: builtinLink,
  status: "Ready",
  bidMode: "Auto bid"
};
const folder = {
  csvRow: 19,
  jobDir: "Hollis-SF/19_10-6_American Society for the Prevention of Cruelty to Animals-Salesforce Technical Lead",
  hasResume: true,
  hasCover: true,
  resumeName: "Hollis_Resume.pdf",
  coverName: "Hollis_Cover Letter.pdf"
};

test("sheet status helpers", () => {
  assert.equal(sheetStatusLooksReady("Ready"), true);
  assert.equal(sheetStatusLooksApplied("Applied 10/6/2026 2:06 AM"), true);
  assert.equal(sheetStatusLooksInactive("inactive job"), true);
  assert.equal(sheetStatusLooksApplied("Ready"), false);
});

test("csvRowFromFolderName reads 19_10-6_ prefixes", () => {
  assert.equal(
    csvRowFromFolderName("Hollis-SF/19_10-6_American Society-Salesforce Technical Lead"),
    19
  );
  assert.equal(csvRowFromListedFolder({ jobDir: folder.jobDir, csvRow: null }), 19);
});

test("Ready plus resume folder becomes done and applyable", () => {
  const result = reconcileQueueJobWithSheet(job, readyRow, folder);
  assert.equal(result.kind, "ready");
  assert.equal(result.patch.status, "done");
  assert.equal(result.patch.applied, false);
  assert.equal(result.patch.hasFiles, true);
  assert.equal(result.patch.jobDir, folder.jobDir);
  assert.equal(result.patch.error, "");
});

test("Ready without a folder keeps Apply off and is not a sheet-duplicate skip", () => {
  const skipped = {
    ...job,
    status: "skipped",
    error: "Duplicate — same job link already in Google Sheet (or earlier in this CSV)"
  };
  const result = reconcileQueueJobWithSheet(skipped, readyRow, null);
  assert.equal(result.kind, "missing");
  assert.equal(result.patch.status, "skipped");
  assert.equal(result.patch.error, SHEET_SYNC_MISSING_FOLDER);
  assert.equal(result.patch.companySheetSkipLocked, false);
});

test("Applied on the sheet marks the queue row done and applied", () => {
  const result = reconcileQueueJobWithSheet(job, { ...readyRow, status: "Applied 10/5/2026 4:27 PM" }, folder);
  assert.equal(result.kind, "applied");
  assert.equal(result.patch.status, "done");
  assert.equal(result.patch.applied, true);
});

test("inactive job on the sheet stays unapplyable", () => {
  const result = reconcileQueueJobWithSheet(job, { ...readyRow, status: "inactive job" }, null);
  assert.equal(result.kind, "inactive");
  assert.equal(result.patch.inactive, true);
  assert.equal(result.patch.applied, false);
});

test("local Applied wins over a Ready sheet cell", () => {
  const result = reconcileQueueJobWithSheet({ ...job, applied: true, status: "done" }, readyRow, folder);
  assert.equal(result.kind, "applied");
  assert.equal(result.patch.applied, true);
});

test("running rows and jobs missing from the sheet are left alone", () => {
  assert.equal(reconcileQueueJobWithSheet({ ...job, status: "running" }, readyRow, folder).kind, "unchanged");
  assert.equal(reconcileQueueJobWithSheet(job, null, folder).kind, "unchanged");
});

test("matchFolderForJob uses the row-date folder name", () => {
  const hit = matchFolderForJob(job, [folder]);
  assert.equal(hit.jobDir, folder.jobDir);
});

test("reconcileQueueWithSheetRows counts only the queue and patches allUsJobs", () => {
  const pending = { ...job, status: "pending" };
  const extra = {
    csvRow: 22,
    title: "Principal Software Development Engineer",
    company: "Lumen Technologies",
    jdLink: "https://himalayas.app/companies/lumen-technologies/jobs/prm",
    status: "pending"
  };
  const { queue, allUsJobs, counts } = reconcileQueueWithSheetRows({
    queue: [pending],
    allUsJobs: [pending, extra],
    sheetRows: [readyRow],
    folders: [folder]
  });
  assert.equal(queue[0].status, "done");
  assert.equal(allUsJobs[0].status, "done");
  assert.equal(allUsJobs[1].status, "pending");
  assert.equal(counts.ready, 1);
  assert.equal(counts.applied, 0);
  assert.equal(counts.missing, 0);
});

test("formatSheetSyncStatus mentions native host when it is off", () => {
  const msg = formatSheetSyncStatus({
    sheetName: "Hollis-SF",
    counts: { ready: 12, applied: 40, inactive: 3, missing: 2 },
    nativeHost: false
  });
  assert.match(msg, /^Synced Hollis-SF: 12 ready to apply, 40 applied, 3 inactive, 2 missing folders\./);
  assert.match(msg, /Native host is off/);
});

test("sync sets sheetJobNo for badge without changing csvRow", () => {
  const cloudLink = "https://himalayas.app/companies/cloudmasonry/jobs/salesforce-solution-architect";
  const local = {
    csvRow: 285,
    title: "Senior Salesforce Developer",
    company: "Dia Software Solutions - Austin",
    jdLink: cloudLink,
    status: "pending",
    applied: false
  };
  const sheet = {
    row: 63,
    jobNo: "145",
    title: "Senior Salesforce Developer",
    company: "Dia Software Solutions",
    link: cloudLink,
    status: "Ready",
    bidMode: "Auto bid"
  };
  const folderOne = {
    csvRow: 145,
    jobDir: "Hollis-SF/145_10-15_Dia Software Solutions-Senior Salesforce Developer",
    hasResume: true,
    hasCover: true,
    resumeName: "Hollis_Resume.pdf",
    coverName: "Hollis_Cover Letter.pdf"
  };
  const { queue, counts } = reconcileQueueWithSheetRows({
    queue: [local],
    allUsJobs: [local],
    sheetRows: [sheet],
    folders: [folderOne]
  });
  assert.equal(queue[0].csvRow, 285);
  assert.equal(queue[0].sheetJobNo, 145);
  assert.equal(queue[0].jobNo, 145);
  assert.equal(queue[0].sheetRow, 63);
  assert.equal(queueDisplayNo(queue[0]), 145);
  assert.equal(queue[0].status, "done");
  assert.equal(queue[0].jobDir, folderOne.jobDir);
  assert.equal(counts.ready, 1);
});

test("sync matches sheet by title and loose company when link differs", () => {
  const local = {
    csvRow: 285,
    title: "Senior Salesforce Developer",
    company: "Dia Software Solutions - Austin",
    jdLink: "https://www.dice.com/job-detail/aaa",
    status: "pending",
    applied: false
  };
  const sheet = {
    row: 63,
    jobNo: "145",
    title: "Senior Salesforce Developer",
    company: "Dia Software Solutions",
    link: "https://www.dice.com/job-detail/bbb",
    status: "Ready",
    bidMode: "Auto bid"
  };
  const { queue } = reconcileQueueWithSheetRows({
    queue: [local],
    sheetRows: [sheet],
    folders: []
  });
  assert.equal(queueDisplayNo(queue[0]), 145);
  assert.equal(queue[0].csvRow, 285);
});

test("unchanged sheet status still updates sheetJobNo and sheetRow", () => {
  const link = "https://example.com/jobs/mystery-status";
  const local = {
    csvRow: 9,
    title: "Mystery Role",
    company: "Acme",
    jdLink: link,
    status: "pending",
    applied: false
  };
  const sheet = {
    row: 100,
    jobNo: "3",
    title: "Mystery Role",
    company: "Acme",
    link,
    status: "Waiting",
    bidMode: "Auto bid"
  };
  const { queue, counts } = reconcileQueueWithSheetRows({
    queue: [local],
    sheetRows: [sheet],
    folders: []
  });
  assert.equal(queue[0].status, "pending");
  assert.equal(queue[0].csvRow, 9);
  assert.equal(queue[0].sheetJobNo, 3);
  assert.equal(queue[0].sheetRow, 100);
  assert.equal(counts.unchanged, 1);
  assert.equal(counts.matched, 0);
});

test("invalid sheet jobNo leaves display on csvRow but still sets sheetRow", () => {
  const link = "https://example.com/jobs/no-number";
  const local = {
    csvRow: 9,
    title: "No Number",
    company: "Acme",
    jdLink: link,
    status: "pending",
    applied: false
  };
  const sheet = {
    row: 55,
    jobNo: "",
    title: "No Number",
    company: "Acme",
    link,
    status: "Waiting",
    bidMode: "Auto bid"
  };
  const { queue } = reconcileQueueWithSheetRows({
    queue: [local],
    sheetRows: [sheet],
    folders: []
  });
  assert.equal(queue[0].csvRow, 9);
  assert.equal(queueDisplayNo(queue[0]), 9);
  assert.equal(queue[0].sheetRow, 55);
});

test("running jobs keep local identity during sync", () => {
  const { queue } = reconcileQueueWithSheetRows({
    queue: [{ ...job, status: "running", csvRow: 9 }],
    sheetRows: [{ ...readyRow, row: 86, jobNo: "1" }],
    folders: [folder]
  });
  assert.equal(queue[0].csvRow, 9);
  assert.equal(queue[0].status, "running");
  assert.equal(queue[0].sheetJobNo, undefined);
  assert.equal(queue[0].sheetRow, undefined);
});

import { formatSkipStatus } from "../sheets.js";

test("skip status replaces Ready with a reason and never reads as Applied", () => {
  assert.equal(
    formatSkipStatus("same company and title as applied row 75 (different listing link)"),
    "Skipped — same company and title as applied row 75 (different listing link)"
  );
  assert.equal(formatSkipStatus("Skipped — duplicate"), "Skipped — duplicate");
  assert.equal(formatSkipStatus(""), "Skipped");
  assert.ok(!/^\s*applied\b/i.test(formatSkipStatus("applied elsewhere")));
  assert.ok(formatSkipStatus("x".repeat(300)).length <= 120);
});

import { shortSkipReason } from "../sheets.js";

test("short skip reasons for the sheet", () => {
  assert.equal(
    shortSkipReason("same company and title as applied row 75 (different listing link)"),
    "duplicate of applied row 75"
  );
  assert.equal(shortSkipReason("Duplicate — same job link already in Google Sheet (or earlier in this CSV)"), "duplicate");
  assert.equal(shortSkipReason("not applied (Apply needs review (login, CAPTCHA, or form blocker))"), "needs review");
  assert.equal(shortSkipReason("Inactive job"), "closed");
  assert.equal(shortSkipReason("Hybrid — 3 days in office"), "hybrid/on-site");
  assert.equal(shortSkipReason("UK only"), "non-US");
  assert.equal(shortSkipReason("Skipped — hybrid"), "hybrid/on-site");
  assert.equal(shortSkipReason(""), "");
  assert.ok(shortSkipReason("x".repeat(100)).length <= 40);
});
