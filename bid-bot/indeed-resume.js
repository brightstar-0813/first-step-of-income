/**
 * Hosted Indeed Apply (smartapply.indeed.com) resume check before Submit (2026-11-29, row #83).
 * SmartApply can open straight at Review with an OLD stored resume (row #83 had an October
 * water/wastewater resume with the same file name as the row's file). A file name on Review is
 * therefore no proof: the row's resume counts as attached only after the bot uploaded it in
 * this run (Review → Edit resume → Resume options → Upload a different file → Continue) and
 * Review then shows that file name. Anything else → the row stops before Submit.
 */

export function isSmartApplyUrl(url) {
  try {
    const u = new URL(String(url || ""));
    return u.protocol === "https:" && /^smartapply\.indeed\.com$/i.test(u.hostname);
  } catch {
    return false;
  }
}

/** "review" | "selection" | "" for a SmartApply page. */
export function smartApplyResumePageKind(url) {
  if (!isSmartApplyUrl(url)) return "";
  const path = new URL(url).pathname;
  if (/\/resume-selection-module\b|\/resume-module\b|\/resume\b/i.test(path)) return "selection";
  if (/\/review-module\b|\/review\b/i.test(path)) return "review";
  return "";
}

/**
 * SmartApply resume step (12-03): the page pre-selects the resume stored in the Indeed account.
 * On the selection page the bot uploads the row's *_Resume.pdf once per run (also on hand-off
 * runs without auto submit), before the normal Continue click.
 * @param {{url: string, pageKind?: string, swappedThisRun?: boolean, tried?: boolean}} state
 *   `pageKind` = kind read from the page when the URL does not tell.
 */
export function smartApplySelectionUploadNeeded(state = {}) {
  if (!isSmartApplyUrl(state.url)) return false;
  if (state.swappedThisRun || state.tried) return false;
  const kind = smartApplyResumePageKind(state.url) || String(state.pageKind || "");
  return kind === "selection";
}

function sameFileName(a, b) {
  const norm = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
  const shown = norm(a);
  const want = norm(b);
  // Page text may put a label before the name on the same line ("Resume Jordan_Resume.pdf").
  return Boolean(shown && want) && (shown === want || shown.endsWith(` ${want}`));
}

/**
 * @param {{url: string, rowFileName?: string, hasRowFile?: boolean, swappedThisRun?: boolean,
 *   swapAttempted?: boolean, reviewNames?: string[]}} state
 * @returns {{verdict: "skip" | "ok" | "swap" | "unconfirmed", detail?: string}}
 */
export function indeedResumeGateDecision(state = {}) {
  if (!isSmartApplyUrl(state.url)) return { verdict: "skip" };
  if (!state.hasRowFile || !String(state.rowFileName || "").trim()) {
    return {
      verdict: "unconfirmed",
      detail: "SmartApply resume not replaced — no resume file found for this row. Not submitted."
    };
  }
  const names = Array.isArray(state.reviewNames) ? state.reviewNames : [];
  const shown = names.some((n) => sameFileName(n, state.rowFileName));
  if (state.swappedThisRun) {
    return shown
      ? { verdict: "ok" }
      : {
          verdict: "unconfirmed",
          detail: `SmartApply resume not replaced — Review does not show ${state.rowFileName} after the upload. Not submitted.`
        };
  }
  if (state.swapAttempted) {
    return {
      verdict: "unconfirmed",
      detail: `SmartApply resume not replaced — could not upload ${state.rowFileName}. Not submitted.`
    };
  }
  return { verdict: "swap" };
}
