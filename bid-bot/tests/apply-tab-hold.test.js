import test from "node:test";
import assert from "node:assert/strict";
import {
  heldTabApplyHint,
  heldTabInfo,
  holdsAfterStart,
  isTabHeld,
  isTabHeldByOtherRow,
  mayAdoptNewTab,
  withTabHold,
  withoutRowHolds,
  withoutTabHold
} from "../apply-tab-hold.js";

const MAX = 3;

// #189 homedepot Workday paused on step 3 (2026-11-29).
const paused = {
  csvRow: 189,
  company: "The Home Depot",
  status: "done",
  jobDir: "Jordan-SF/189 - The Home Depot - Salesforce Developer",
  jdLink: "https://homedepot.wd5.myworkdayjobs.com/job/189",
  applied: false,
  applyAttempted: true,
  applyAttempts: 1,
  error: "Needs hand-off"
};
const onHold = { ...paused, csvRow: 190, skippedByHand: true, applyAttempts: MAX, error: "On hold - CAPTCHA" };

test("hold / release one tab", () => {
  const h = withTabHold({}, 501, { csvRow: 189, reason: "handoff" }, 1000);
  assert.equal(isTabHeld(h, 501), true);
  assert.equal(isTabHeld(h, "501"), true);
  assert.deepEqual(heldTabInfo(h, 501), { csvRow: 189, reason: "handoff", at: 1000 });
  assert.equal(isTabHeld(withoutTabHold(h, 501), 501), false);
});

test("bad tab ids are never held", () => {
  assert.deepEqual(withTabHold({}, undefined, { csvRow: 1 }), {});
  assert.deepEqual(withTabHold({}, 0, { csvRow: 1 }), {});
  assert.equal(isTabHeld(null, 5), false);
});

test("release all tabs of one row (Mark applied, row Apply / Retry)", () => {
  let h = withTabHold({}, 501, { csvRow: 189 });
  h = withTabHold(h, 502, { csvRow: 189 });
  h = withTabHold(h, 600, { csvRow: 190 });
  const next = withoutRowHolds(h, "189");
  assert.deepEqual(Object.keys(next), ["600"]);
});

test("held tab is off limits for another row, not for its own row", () => {
  const h = withTabHold({}, 501, { csvRow: 189 });
  assert.equal(isTabHeldByOtherRow(h, 501, 200), true);
  assert.equal(isTabHeldByOtherRow(h, 501, 189), false);
  assert.equal(isTabHeldByOtherRow(h, 501, ""), true);
  assert.equal(isTabHeldByOtherRow(h, 999, 200), false);
});

test("Start releases rows the batch retries, keeps On hold / exhausted / unknown rows", () => {
  let h = withTabHold({}, 501, { csvRow: 189 });
  h = withTabHold(h, 600, { csvRow: 190 });
  h = withTabHold(h, 700, { csvRow: 191 });
  h = withTabHold(h, 800, { csvRow: 999 });
  const exhausted = { ...paused, csvRow: 191, applyAttempts: MAX };
  const next = holdsAfterStart(h, [paused, onHold, exhausted], MAX);
  assert.deepEqual(Object.keys(next).sort(), ["600", "700", "800"]);
});

test("a running apply never adopts held tabs or tabs opened by another tab", () => {
  const h = withTabHold({}, 501, { csvRow: 189 });
  assert.equal(mayAdoptNewTab(h, { id: 501, url: "https://x.wd5.myworkdayjobs.com/" }, 400), false);
  assert.equal(mayAdoptNewTab(h, { id: 777, openerTabId: 300 }, 400), false);
  assert.equal(mayAdoptNewTab(h, { id: 778, openerTabId: 400 }, 400), true);
  assert.equal(mayAdoptNewTab(h, { id: 779 }, 400), true);
  assert.equal(mayAdoptNewTab(h, null, 400), false);
});

test("Autofill on a held tab uses the held row's own files, not the job applied last", () => {
  const holds = withTabHold({}, 7, { csvRow: "189", reason: "needs_review" });
  const queue = [onHold, paused];
  assert.deepEqual(heldTabApplyHint(heldTabInfo(holds, 7), queue), {
    csvRow: 189,
    jobDir: paused.jobDir,
    jdLink: paused.jdLink
  });
  assert.equal(heldTabApplyHint(heldTabInfo(holds, 7), [onHold]), null);
  assert.equal(heldTabApplyHint(null, queue), null);
});
