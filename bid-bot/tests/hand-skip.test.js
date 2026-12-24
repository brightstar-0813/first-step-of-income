import test from "node:test";
import assert from "node:assert/strict";
import {
  builtRowHasApplyAttemptsLeft,
  canUndoHandSkip,
  undoHandSkipPatch,
  canMarkSkippedByHand,
  handSkipPatch,
  HAND_SKIP_UNDONE_SHEET_STATUS,
  isRequeuedSheetStatus,
  dropRequeuedSheetLinks
} from "../hand-skip.js";
import { NO_COVER_RESUME_ONLY_NOTE } from "../resume-only-apply.js";

const MAX = 3;

// #179 DaVita after "Mark skipped" (2026-11-29): built, not applied, attempts used up.
const handSkipped = {
  csvRow: 179,
  company: "DaVita",
  title: "Salesforce Developer",
  status: "done",
  jobDir: "Jordan-SF/179 - DaVita - Salesforce Developer",
  jdLink: "https://careers.davita.com/job/123",
  applied: false,
  applyAttempted: true,
  applyAttempts: MAX,
  skippedByHand: true,
  error: "Skipped — cover letter not created"
};

test("built row without a cover letter is in the apply backlog (resume-only apply)", () => {
  const row = { ...handSkipped, skippedByHand: false, applyAttempts: 0, applyAttempted: false, error: NO_COVER_RESUME_ONLY_NOTE };
  assert.equal(builtRowHasApplyAttemptsLeft(row, MAX), true);
});

test("hand-skipped row is out of the backlog; Undo skip is offered", () => {
  assert.equal(builtRowHasApplyAttemptsLeft(handSkipped, MAX), false);
  assert.equal(canUndoHandSkip(handSkipped), true);
  assert.equal(canUndoHandSkip({ ...handSkipped, applied: true }), false);
  assert.equal(canUndoHandSkip({ ...handSkipped, skippedByHand: false }), false);
});

test("undo_queue_job_skip patch puts a built row back into the backlog", () => {
  const patch = undoHandSkipPatch(handSkipped);
  assert.equal(patch.status, "done");
  assert.equal(patch.skippedByHand, false);
  assert.equal(patch.applyAttempts, 0);
  assert.equal(patch.applyAttempted, false);
  assert.equal(patch.error, "");
  assert.ok(patch.handSkipUndoneAt);
  const restored = { ...handSkipped, ...patch };
  assert.equal(builtRowHasApplyAttemptsLeft(restored, MAX), true);
  assert.equal(canUndoHandSkip(restored), false);
});

test("undo on an unbuilt hand-skipped row sends it back to pending", () => {
  const patch = undoHandSkipPatch({ csvRow: 5, status: "skipped", skippedByHand: true, jdLink: "https://x.y/1" });
  assert.equal(patch.status, "pending");
});

test("undo refuses Applied, running and not-hand-skipped rows", () => {
  assert.throws(() => undoHandSkipPatch({ ...handSkipped, applied: true }), /already Applied/);
  assert.throws(() => undoHandSkipPatch({ ...handSkipped, status: "running" }), /still running/);
  assert.throws(() => undoHandSkipPatch({ ...handSkipped, skippedByHand: false }), /not skipped by hand/);
  assert.throws(() => undoHandSkipPatch(null), /not found/);
});

test("backlog rule keeps the old row-state checks", () => {
  assert.equal(builtRowHasApplyAttemptsLeft({ ...handSkipped, ...undoHandSkipPatch(handSkipped), jdLink: "" }, MAX), false);
  assert.equal(builtRowHasApplyAttemptsLeft({ ...handSkipped, applyAttempts: 0, jobDir: "", hasFiles: false }, MAX), false);
  assert.equal(builtRowHasApplyAttemptsLeft({ ...handSkipped, applyAttempts: 0, status: "pending" }, MAX), false);
  // Legacy rows with only applyAttempted count as one try.
  assert.equal(builtRowHasApplyAttemptsLeft({ ...handSkipped, applyAttempts: 0, applyAttempted: true }, MAX), true);
  // Retriable sheet-duplicate skips ignore the attempt ceiling.
  assert.equal(builtRowHasApplyAttemptsLeft(handSkipped, MAX, { ignoreAttempts: true }), true);
});

/* Mark skipped on pending rows (2026-12-01): a misfit seen at queue review is skipped before the
 * AI builds files for it — same storage shape as a built row's hand skip. */
const pendingRow = {
  csvRow: 14,
  company: "Amaze Systems",
  title: "Salesforce Developer",
  status: "pending",
  jdLink: "https://www.dice.com/job-detail/abc",
  applied: false
};

test("Mark skipped is offered on pending, error, built and skipped rows — not running / Applied / hand-skipped", () => {
  assert.equal(canMarkSkippedByHand(pendingRow), true);
  assert.equal(canMarkSkippedByHand({ ...pendingRow, status: "error" }), true);
  assert.equal(canMarkSkippedByHand({ ...pendingRow, status: "failed" }), true);
  assert.equal(canMarkSkippedByHand({ ...pendingRow, status: "skipped", error: "Skipped (pre-check) — non-US posting" }), true);
  assert.equal(canMarkSkippedByHand({ ...handSkipped, skippedByHand: false }), true);
  assert.equal(canMarkSkippedByHand({ ...pendingRow, status: "running" }), false);
  assert.equal(canMarkSkippedByHand({ ...pendingRow, status: "done", applied: true }), false);
  assert.equal(canMarkSkippedByHand(handSkipped), false);
  assert.equal(canMarkSkippedByHand(null), false);
});

test("hand skip of a pending row: status skipped, same shape as a built row's skip, never opened", () => {
  const patch = handSkipPatch(pendingRow, "Skipped — hybrid/on-site", MAX);
  assert.deepEqual(patch, {
    status: "skipped",
    applied: false,
    applyAttempted: true,
    applyAttempts: MAX,
    skippedByHand: true,
    handSkipPrevStatus: "pending",
    error: "Skipped — hybrid/on-site"
  });
  const row = { ...pendingRow, ...patch };
  // Not pending / error → the batch never picks it to build; not done → never in the apply backlog.
  assert.notEqual(row.status, "pending");
  assert.equal(builtRowHasApplyAttemptsLeft(row, MAX), false);
  assert.equal(builtRowHasApplyAttemptsLeft(row, MAX, { ignoreAttempts: true }), false);
  assert.equal(canUndoHandSkip(row), true);
  assert.equal(canMarkSkippedByHand(row), false);
  assert.equal(handSkipPatch({ ...pendingRow, status: "error" }, "Skipped", MAX).status, "skipped");
  assert.equal(handSkipPatch({ ...pendingRow, status: "failed" }, "Skipped", MAX).status, "skipped");
});

test("hand skip of a built or already skipped row keeps its status (as before)", () => {
  const built = { ...handSkipped, skippedByHand: false, applyAttempts: 0, applyAttempted: false, error: "" };
  const patch = handSkipPatch(built, "Skipped — cover letter not created", MAX);
  assert.equal(patch.status, "done");
  assert.equal(patch.handSkipPrevStatus, "done");
  assert.equal(patch.skippedByHand, true);
  assert.equal(patch.applyAttempts, MAX);
  assert.equal(builtRowHasApplyAttemptsLeft({ ...built, ...patch }, MAX), false);
  assert.equal(handSkipPatch({ ...pendingRow, status: "skipped" }, "Skipped — closed", MAX).status, "skipped");
  assert.equal(
    handSkipPatch(built, "Skipped — closed", MAX, { sheetError: "timeout" }).error,
    "Skipped — closed (sheet failed: timeout)"
  );
});

test("undo of a hand-skipped pending row restores pending — also when a look-alike folder was attached", () => {
  const skipped = { ...pendingRow, ...handSkipPatch(pendingRow, "Skipped — hybrid/on-site", MAX) };
  const patch = undoHandSkipPatch(skipped);
  assert.equal(patch.status, "pending");
  assert.equal(patch.skippedByHand, false);
  assert.equal(patch.applyAttempts, 0);
  assert.equal(patch.error, "");
  // Disk hydration matched an older row's folder (repost): still not a built row.
  const hydrated = { ...skipped, jobDir: "Applications-SF/89_11-20_Amaze Systems-Salesforce Developer", hasFiles: true };
  assert.equal(undoHandSkipPatch(hydrated).status, "pending");
  // Rows skipped by an older build (no handSkipPrevStatus) keep the old rule.
  assert.equal(undoHandSkipPatch({ ...hydrated, handSkipPrevStatus: undefined }).status, "done");
  // A real build (status done) is never sent back to pending.
  assert.equal(undoHandSkipPatch({ ...hydrated, status: "done" }).status, "done");
});

test("requeued sheet status: only links whose every sheet row says so leave the duplicate gates", () => {
  assert.equal(isRequeuedSheetStatus(HAND_SKIP_UNDONE_SHEET_STATUS), true);
  assert.equal(isRequeuedSheetStatus("queued - skip undone"), true);
  assert.equal(isRequeuedSheetStatus("Skipped — hybrid/on-site"), false);
  assert.equal(isRequeuedSheetStatus("Ready"), false);
  assert.equal(isRequeuedSheetStatus("Applied 12/1/2026"), false);
  assert.equal(isRequeuedSheetStatus(""), false);
  assert.doesNotMatch(HAND_SKIP_UNDONE_SHEET_STATUS, /^\s*(applied|ready|inactive)\b/i);

  const lower = (l) => String(l || "").trim().toLowerCase();
  const links = ["https://a.com/1", "https://b.com/2", "https://c.com/3", "https://D.com/4"];
  const statuses = [
    { link: "https://a.com/1", status: "Applied 11/30/2026" },
    { link: "https://b.com/2", status: HAND_SKIP_UNDONE_SHEET_STATUS },
    // Same link twice: one row requeued, one Applied → still known.
    { link: "https://c.com/3", status: HAND_SKIP_UNDONE_SHEET_STATUS },
    { link: "https://C.com/3", status: "Applied 11/29/2026" },
    { link: "https://d.com/4", status: "Skipped — closed" }
  ];
  assert.deepEqual(dropRequeuedSheetLinks(links, statuses, lower), ["https://a.com/1", "https://c.com/3", "https://D.com/4"]);
  // Older Apps Script deployment without linkStatuses, or nothing requeued → unchanged.
  assert.equal(dropRequeuedSheetLinks(links, [], lower), links);
  assert.equal(dropRequeuedSheetLinks(links, undefined, lower), links);
  assert.equal(dropRequeuedSheetLinks(links, statuses.slice(0, 1), lower), links);
  assert.deepEqual(dropRequeuedSheetLinks(null, statuses, lower), []);
});
