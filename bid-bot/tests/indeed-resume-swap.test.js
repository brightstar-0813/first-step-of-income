import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";
import { indeedResumeGateDecision, isSmartApplyUrl, smartApplyResumePageKind } from "../indeed-resume.js";

// Row #83 (2026-11-29): SmartApply opened at Review with an OLD stored resume
// ("Jordan Avery_Resume.pdf", water/wastewater-tailored, Oct 30) — same name as the row's file.

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");
const m = /\/\/ @pure-begin indeed-resume-swap[^\n]*\n([\s\S]*?)\/\/ @pure-end indeed-resume-swap/.exec(src);
assert.ok(m, "indeed-resume-swap block not found in content/autofill.js");
const sandbox = {};
vm.runInNewContext(
  `${m[1]}
this.fileNamesInText = fileNamesInText;
this.isEditResumeLabel = isEditResumeLabel;
this.indeedResumeFrameKind = indeedResumeFrameKind;
this.IR_RESUME_OPTIONS_RE = IR_RESUME_OPTIONS_RE;
this.IR_UPLOAD_DIFFERENT_RE = IR_UPLOAD_DIFFERENT_RE;`,
  sandbox
);
const { fileNamesInText, isEditResumeLabel, indeedResumeFrameKind, IR_RESUME_OPTIONS_RE, IR_UPLOAD_DIFFERENT_RE } =
  sandbox;
const plain = (v) => JSON.parse(JSON.stringify(v));

const REVIEW = "https://smartapply.indeed.com/beta/indeedapply/form/review-module";
const SELECTION = "https://smartapply.indeed.com/beta/indeedapply/form/resume-selection-module/resume-selection";
const ROW_FILE = "Jordan Avery_Resume.pdf";

const REVIEW_TEXT = `Please review your application
You will not be able to make changes after you submit your application.
Contact information  Edit
Jordan Avery
Resume  Edit resume
Jordan Avery_Resume.pdf
Uploaded Oct 30, 2026
Submit your application`;

test("SmartApply URLs and page kinds", () => {
  assert.equal(isSmartApplyUrl(REVIEW), true);
  assert.equal(isSmartApplyUrl("https://www.indeed.com/viewjob?jk=1"), false);
  assert.equal(isSmartApplyUrl("https://smartapply.indeed.com.evil.example/x"), false);
  assert.equal(smartApplyResumePageKind(REVIEW), "review");
  assert.equal(smartApplyResumePageKind(SELECTION), "selection");
  assert.equal(smartApplyResumePageKind("https://smartapply.indeed.com/beta/indeedapply/form/questions-module/questions/1"), "");
  // Frame-level: the review contents sit in a same-origin iframe (URL may differ) → text decides.
  assert.equal(indeedResumeFrameKind("/beta/indeedapply/form/review-module", ""), "review");
  assert.equal(indeedResumeFrameKind("/x/iframe", REVIEW_TEXT), "review");
  assert.equal(indeedResumeFrameKind("/x", "Add a resume for the employer\nResume options\nContinue"), "selection");
  assert.equal(indeedResumeFrameKind(SELECTION.replace(/^https:\/\/[^/]+/, ""), ""), "selection");
  assert.equal(indeedResumeFrameKind("/x", "Answer these questions from the employer"), "");
});

test("review page: file names and swap controls", () => {
  assert.deepEqual(plain(fileNamesInText(REVIEW_TEXT)), [ROW_FILE]);
  assert.deepEqual(plain(fileNamesInText("Resume\nold_cv.docx\nCover letter: Letter 1.pdf")), [
    "old_cv.docx",
    "Letter 1.pdf"
  ]);
  assert.equal(isEditResumeLabel("Edit resume"), true);
  assert.equal(isEditResumeLabel("Edit your resume"), true);
  assert.equal(isEditResumeLabel("Edit"), false); // contact-info Edit is not the resume
  assert.equal(IR_RESUME_OPTIONS_RE.test("Resume options"), true);
  assert.equal(IR_UPLOAD_DIFFERENT_RE.test("Upload a different file"), true);
  assert.equal(IR_UPLOAD_DIFFERENT_RE.test("Upload"), false);
});

test("gate: an old stored resume on Review → swap path, even with the same file name", () => {
  const names = fileNamesInText(REVIEW_TEXT);
  assert.deepEqual(
    indeedResumeGateDecision({ url: REVIEW, rowFileName: ROW_FILE, hasRowFile: true, reviewNames: names }),
    { verdict: "swap" }
  );
  // A different stored resume name → swap as well.
  assert.equal(
    indeedResumeGateDecision({ url: REVIEW, rowFileName: ROW_FILE, hasRowFile: true, reviewNames: ["old_cv.pdf"] })
      .verdict,
    "swap"
  );
});

test("gate: swapped this run and Review shows the row's file → ok", () => {
  assert.deepEqual(
    indeedResumeGateDecision({
      url: REVIEW,
      rowFileName: ROW_FILE,
      hasRowFile: true,
      swappedThisRun: true,
      swapAttempted: true,
      reviewNames: ["Resume Jordan Avery_Resume.pdf"]
    }),
    { verdict: "ok" }
  );
});

test("gate: cannot confirm → needs_review, never submit", () => {
  const cases = [
    { url: REVIEW, rowFileName: ROW_FILE, hasRowFile: true, swapAttempted: true, reviewNames: [ROW_FILE] },
    { url: REVIEW, rowFileName: ROW_FILE, hasRowFile: true, swappedThisRun: true, swapAttempted: true, reviewNames: ["old_cv.pdf"] },
    { url: REVIEW, rowFileName: ROW_FILE, hasRowFile: true, swappedThisRun: true, swapAttempted: true, reviewNames: [] },
    { url: REVIEW, rowFileName: "", hasRowFile: false, reviewNames: [ROW_FILE] }
  ];
  for (const state of cases) {
    const d = indeedResumeGateDecision(state);
    assert.equal(d.verdict, "unconfirmed", JSON.stringify(state));
    assert.match(d.detail, /SmartApply resume not replaced/);
  }
});

test("gate: not SmartApply → skip (other sites unchanged)", () => {
  assert.equal(indeedResumeGateDecision({ url: "https://job-boards.greenhouse.io/a/jobs/1" }).verdict, "skip");
  assert.equal(indeedResumeGateDecision({ url: "https://www.dice.com/job-applications/x/wizard" }).verdict, "skip");
});

test("runner: the resume gate runs before every multi-step Submit click", () => {
  const runner = readFileSync(join(root, "autofill-runner.js"), "utf8");
  const start = runner.indexOf("export async function startMultiStepApplyOnTab");
  const end = runner.indexOf("\nfunction diceJobIdFromUrl", start);
  const body = runner.slice(start, end);
  const submitClicks = [...body.matchAll(/preferredType: "submit", autoSubmit: true/g)].map((x) => x.index);
  assert.ok(submitClicks.length >= 3);
  for (const at of submitClicks) {
    const before = body.slice(Math.max(0, at - 3000), at);
    assert.match(before, /await indeedResumeGate\(\)/, `no resume gate before submit at ${at}`);
  }
});
