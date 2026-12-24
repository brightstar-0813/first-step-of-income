import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { smartApplySelectionUploadNeeded } from "../indeed-resume.js";

// 12-03: SmartApply's resume step kept the resume stored in the Indeed account. The bot must pick
// upload and attach the row's *_Resume.pdf on the selection page (hand-off runs included).

const SEL = "https://smartapply.indeed.com/beta/indeedapply/form/resume-selection-module/resume-selection";
const REVIEW = "https://smartapply.indeed.com/beta/indeedapply/form/review-module";
const QUESTIONS = "https://smartapply.indeed.com/beta/indeedapply/form/questions-module/questions/1";

test("selection page → upload the row's resume once", () => {
  assert.equal(smartApplySelectionUploadNeeded({ url: SEL }), true);
  assert.equal(smartApplySelectionUploadNeeded({ url: SEL, tried: true }), false);
  assert.equal(smartApplySelectionUploadNeeded({ url: SEL, swappedThisRun: true }), false);
});

test("page kind read from the page counts when the URL does not tell", () => {
  const odd = "https://smartapply.indeed.com/beta/indeedapply/form/step-2";
  assert.equal(smartApplySelectionUploadNeeded({ url: odd }), false);
  assert.equal(smartApplySelectionUploadNeeded({ url: odd, pageKind: "selection" }), true);
});

test("other pages and other hosts → no upload here", () => {
  assert.equal(smartApplySelectionUploadNeeded({ url: REVIEW }), false);
  assert.equal(smartApplySelectionUploadNeeded({ url: QUESTIONS }), false);
  assert.equal(smartApplySelectionUploadNeeded({ url: "https://www.indeed.com/viewjob?jk=1" }), false);
  assert.equal(smartApplySelectionUploadNeeded({ url: "", pageKind: "selection" }), false);
  assert.equal(smartApplySelectionUploadNeeded(), false);
});

test("runner uploads on the selection page after each fill, not only before auto Submit", () => {
  const src = readFileSync(new URL("../autofill-runner.js", import.meta.url), "utf8");
  assert.ok(src.includes("async function uploadRowResumeOnSmartApplySelection()"));
  assert.ok(/op: "upload", resume: doc/.test(src));
  const fill = src.indexOf("const fillRes = await startAutofillOnTab(currentTabId, applyHint);");
  const call = src.indexOf("await uploadRowResumeOnSmartApplySelection()", fill);
  const probe = src.indexOf("probe = await getApplyActionFromTab(currentTabId)", fill);
  assert.ok(fill > 0 && call > fill && probe > call, "upload runs between fill and the action probe");
  const body = src.slice(src.indexOf("async function uploadRowResumeOnSmartApplySelection()"), call);
  assert.ok(!/effectiveAutoSubmit/.test(body.slice(0, body.indexOf("/** \"ok\" (submit may go on)"))));
});
