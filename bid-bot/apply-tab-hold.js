/**
 * Held apply tabs (2026-11-29, user decision; #189 homedepot Workday, RippleHire / SmartRecruiters
 * tabs that disappeared). Once a row stops with its apply tab left open — hand-off pause,
 * "Stopped so you can review", blocker, CAPTCHA, a hand skip ("On hold - …") — that tab belongs
 * to the user / operator. The bot must not fill, advance, submit or close it until the user acts:
 *   - Start / Resume releases holds of rows the batch will retry (built, not applied, attempts
 *     left, not skipped by hand) — the retry may then submit and close that tab as before;
 *   - row Apply / Retry on that row releases its hold;
 *   - Mark applied releases it (the operator closes the tab);
 *   - closing the tab drops it.
 * While held: `closeApplyTab` leaves it open, `openJobAndApply` never reuses it for ANOTHER row,
 * a running apply never adopts it as a "new tab", and the panel Autofill button does one fill
 * pass only (no Next / Save and Continue / Submit).
 *
 * Storage `held_apply_tabs` = { [tabId]: { csvRow, reason, at } }. Pure helpers below + small
 * chrome.storage wrappers (SW only).
 */

import { builtRowHasApplyAttemptsLeft } from "./hand-skip.js";

export const HELD_TABS_KEY = "held_apply_tabs";

function tabKey(tabId) {
  const id = Number(tabId);
  return Number.isFinite(id) && id > 0 ? String(id) : "";
}

function sameRow(a, b) {
  if (a == null || a === "" || b == null || b === "") return false;
  return Number(a) === Number(b);
}

/** @returns {{csvRow: any, reason: string, at: number} | null} */
export function heldTabInfo(holds, tabId) {
  const key = tabKey(tabId);
  if (!key || !holds || typeof holds !== "object") return null;
  const hit = holds[key];
  return hit && typeof hit === "object" ? hit : null;
}

/**
 * The held row's own job, for the fill pass on its tab. Never the job applied last: a running batch
 * has moved on to other rows, and that would attach another company's resume.
 */
export function heldTabApplyHint(info, queue = []) {
  const job = (Array.isArray(queue) ? queue : []).find((j) => sameRow(j?.csvRow, info?.csvRow));
  return job ? { csvRow: job.csvRow, jobDir: job.jobDir || "", jdLink: job.jdLink || "" } : null;
}

export function isTabHeld(holds, tabId) {
  return Boolean(heldTabInfo(holds, tabId));
}

/** Held by a row other than `csvRow` (no csvRow given → any hold counts). */
export function isTabHeldByOtherRow(holds, tabId, csvRow) {
  const info = heldTabInfo(holds, tabId);
  if (!info) return false;
  if (csvRow == null || csvRow === "") return true;
  return !sameRow(info.csvRow, csvRow);
}

export function withTabHold(holds, tabId, { csvRow = "", reason = "" } = {}, now = Date.now()) {
  const key = tabKey(tabId);
  const next = { ...(holds && typeof holds === "object" ? holds : {}) };
  if (!key) return next;
  next[key] = { csvRow: csvRow ?? "", reason: String(reason || "").slice(0, 120), at: now };
  return next;
}

export function withoutTabHold(holds, tabId) {
  const key = tabKey(tabId);
  const next = { ...(holds && typeof holds === "object" ? holds : {}) };
  if (key) delete next[key];
  return next;
}

export function withoutRowHolds(holds, csvRow) {
  const next = {};
  for (const [key, info] of Object.entries(holds && typeof holds === "object" ? holds : {})) {
    if (!sameRow(info?.csvRow, csvRow)) next[key] = info;
  }
  return next;
}

/**
 * Holds to keep when the user clicks Start / Resume: rows the batch will retry lose their hold
 * (Start = the user's go for that row); hand-skipped, applied-elsewhere, exhausted and unknown
 * rows keep theirs, so later batch steps never close or reuse those tabs.
 */
export function holdsAfterStart(holds, queue = [], maxAttempts = 3) {
  const rows = Array.isArray(queue) ? queue : [];
  const next = {};
  for (const [key, info] of Object.entries(holds && typeof holds === "object" ? holds : {})) {
    const row = rows.find((j) => sameRow(j?.csvRow, info?.csvRow));
    const retried = Boolean(row) && !row.skippedByHand && builtRowHasApplyAttemptsLeft(row, maxAttempts);
    if (!retried) next[key] = info;
  }
  return next;
}

/**
 * May a running apply adopt this newly seen tab as the apply's own popup / redirect?
 * Never a held tab, never a tab another tab opened (Outlook link, a held row's tab, the
 * operator's own tabs carry a different opener).
 */
export function mayAdoptNewTab(holds, newTab, applyTabId) {
  if (!newTab || newTab.id == null) return false;
  if (isTabHeld(holds, newTab.id)) return false;
  const opener = newTab.openerTabId;
  if (opener != null && Number(opener) !== Number(applyTabId)) return false;
  return true;
}

// ---- chrome.storage wrappers (SW) ------------------------------------------

export async function readHeldTabs() {
  try {
    const data = await chrome.storage.local.get(HELD_TABS_KEY);
    const holds = data?.[HELD_TABS_KEY];
    return holds && typeof holds === "object" ? holds : {};
  } catch {
    return {};
  }
}

async function writeHeldTabs(holds) {
  try {
    await chrome.storage.local.set({ [HELD_TABS_KEY]: holds });
  } catch {
    /* ignore */
  }
}

export async function holdApplyTab(tabId, info = {}) {
  if (!tabKey(tabId)) return;
  await writeHeldTabs(withTabHold(await readHeldTabs(), tabId, info));
}

export async function releaseApplyTab(tabId) {
  if (!tabKey(tabId)) return;
  const holds = await readHeldTabs();
  if (!isTabHeld(holds, tabId)) return;
  await writeHeldTabs(withoutTabHold(holds, tabId));
}

export async function releaseRowApplyTabs(csvRow) {
  const holds = await readHeldTabs();
  const next = withoutRowHolds(holds, csvRow);
  if (Object.keys(next).length !== Object.keys(holds).length) await writeHeldTabs(next);
}

export async function releaseHeldTabsForStart(queue, maxAttempts = 3) {
  const holds = await readHeldTabs();
  const next = holdsAfterStart(holds, queue, maxAttempts);
  if (Object.keys(next).length !== Object.keys(holds).length) await writeHeldTabs(next);
}
