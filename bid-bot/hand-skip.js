/**
 * Row "Mark skipped" by hand (mark_queue_job_skipped) and its undo (undo_queue_job_skip,
 * popup row button "Undo skip", 2026-11-29). A hand skip uses up the row's apply attempts
 * (`skippedByHand: true`, applyAttempts = max) so Start never re-opens it; the undo puts a
 * built, not-applied row back into the Generate + Apply backlog without rebuilding it.
 * Pending rows can be hand-skipped too (2026-12-01): they become `skipped` and are never built
 * or opened; the undo sends them back to `pending`.
 */

/**
 * Built, not-applied row with a job link and apply attempts left — the row-state part of
 * background.js `isHostedApplyBacklogJob` (which adds the board / inactive / person checks).
 * A cover letter is not required (resume-only apply, 2026-11-29).
 */
export function builtRowHasApplyAttemptsLeft(j = {}, maxAttempts = 3, { ignoreAttempts = false } = {}) {
  if (!j || j.status !== "done" || j.applied || j.setAside) return false; // set aside = the user's (set-aside.js)
  if (!(j.jobDir || j.hasFiles)) return false;
  if (!String(j.jdLink || "").trim()) return false;
  if (ignoreAttempts) return true;
  // Legacy rows only had applyAttempted — count as one try.
  const n = Number(j.applyAttempts || 0) > 0 ? Number(j.applyAttempts) : j.applyAttempted ? 1 : 0;
  return n < maxAttempts;
}

/** Row states that have no built files yet (the batch would still build them). */
const UNBUILT_STATUSES = new Set(["", "pending", "error", "failed"]);

/**
 * "Mark skipped" is offered on every row that is not running, not Applied and not already
 * skipped by hand — pending rows too (2026-12-01), so a misfit can be skipped (with its reason
 * on the sheet) before the AI builds files for it.
 */
export function canMarkSkippedByHand(j = {}) {
  return Boolean(j && j.status !== "running" && !j.applied && !j.skippedByHand);
}

/**
 * Queue patch for a hand skip. Built rows keep `done` (files kept); a row that was never built
 * (pending / error / failed) becomes `skipped`, so Start neither builds nor opens it. Same
 * storage shape for both: `skippedByHand: true` + `error: "Skipped — <reason>"`, attempts used up.
 * @param {object} j queue row
 * @param {string} statusText sheet status text ("Skipped — <reason>")
 */
export function handSkipPatch(j, statusText, maxAttempts = 3, { sheetError = "" } = {}) {
  const status = String(j?.status || "");
  return {
    status: UNBUILT_STATUSES.has(status) ? "skipped" : status,
    applied: false,
    applyAttempted: true,
    applyAttempts: maxAttempts,
    skippedByHand: true,
    ...(j?.setAside ? { setAside: false } : {}),
    handSkipPrevStatus: status,
    error: sheetError ? `${statusText} (sheet failed: ${sheetError})` : statusText
  };
}

/**
 * Sheet status written when the hand skip of an unbuilt row is undone. The row's link stays on
 * the sheet (the skip wrote "Skipped — <reason>" there), and a link on the sheet normally makes
 * Start skip the row as a duplicate — this status says "queued again, build it".
 * Never starts with Applied / Ready / Inactive (sheet-sync.js status readers).
 */
export const HAND_SKIP_UNDONE_SHEET_STATUS = "Queued — skip undone";

export function isRequeuedSheetStatus(status) {
  return /^\s*queued\s*[—–-]\s*skip undone\b/i.test(String(status || ""));
}

/**
 * Sheet links for the duplicate gates, minus links whose every sheet row says "Queued — skip
 * undone". A link that also has another row (Applied, Ready, Skipped, …) stays known. Without
 * `linkStatuses` (older Apps Script deployment) the list is returned unchanged.
 * @param {string[]} links
 * @param {Array<{ link: string, status: string }>} linkStatuses
 * @param {(link: string) => string} normalize
 */
export function dropRequeuedSheetLinks(links, linkStatuses, normalize = (l) => String(l || "").trim()) {
  const list = Array.isArray(links) ? links : [];
  if (!Array.isArray(linkStatuses) || !linkStatuses.length) return list;
  const requeued = new Set();
  const other = new Set();
  for (const row of linkStatuses) {
    const key = normalize(row?.link || "");
    if (!key) continue;
    (isRequeuedSheetStatus(row?.status) ? requeued : other).add(key);
  }
  if (!requeued.size) return list;
  return list.filter((link) => {
    const key = normalize(link);
    return !(requeued.has(key) && !other.has(key));
  });
}

/** Row the user skipped by hand that is not Applied — "Undo skip" is offered. */
export function canUndoHandSkip(j = {}) {
  return Boolean(j && j.skippedByHand && !j.applied && j.status !== "running");
}

/**
 * Queue patch that undoes a hand skip. Throws a user-facing error when the row cannot be
 * restored. Built rows stay `done` (files kept → backlog applies them); unbuilt rows go back
 * to `pending`.
 */
export function undoHandSkipPatch(j) {
  if (!j) throw new Error("Row was not found.");
  if (j.applied) throw new Error(`Row ${j.csvRow} is already Applied.`);
  if (j.status === "running") throw new Error("Row is still running — pause first.");
  if (!j.skippedByHand) throw new Error(`Row ${j.csvRow} was not skipped by hand.`);
  // A row skipped before it was built goes back to pending even when disk hydration attached a
  // look-alike folder (repost of an older row); only a real build (status done) stays done.
  const wasUnbuilt = UNBUILT_STATUSES.has(String(j.handSkipPrevStatus ?? "-"));
  const built = j.status === "done" || (!wasUnbuilt && Boolean(j.jobDir || j.hasFiles));
  return {
    status: built ? "done" : "pending",
    skippedByHand: false,
    handSkipUndoneAt: new Date().toISOString(),
    applyAttempted: false,
    applyAttempts: 0,
    error: ""
  };
}
