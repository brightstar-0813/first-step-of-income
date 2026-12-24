/**
 * Resume-only auto-apply (product decision 2026-11-29: "in case of no cover letter, should
 * apply with just resume"). A built row whose cover-letter PDF was not created is still
 * applied in Generate + Apply with only the resume; same submit policy (ats/adapters.js).
 * A cover-letter upload field stays empty; a site that then blocks Submit → needs_review
 * "Cover letter required but none built". Storage `apply_without_cover_letter: false`
 * restores the old deferral.
 */

export const APPLY_WITHOUT_COVER_KEY = "apply_without_cover_letter";

export const NO_COVER_DEFERRED_NOTE =
  "Cover letter not created — auto-apply deferred until cover PDF exists";
export const NO_COVER_RESUME_ONLY_NOTE =
  "Cover letter not created — will apply with resume only";
export const RESUME_ONLY_STATUS = "applied with resume only (no cover letter)";
export const COVER_REQUIRED_DETAIL = "Cover letter required but none built";

/** Default on: only an explicit `false` turns resume-only apply off. */
export function isApplyWithoutCoverEnabled(stored = {}) {
  return stored?.[APPLY_WITHOUT_COVER_KEY] !== false;
}

function fileName(doc) {
  return String(doc?.fileName || "");
}

function hasBase64(doc) {
  return Boolean(doc?.base64);
}

/**
 * Which files a hosted apply may use for this row.
 * @returns {{ apply: boolean, resumeOnly: boolean, detail: string }}
 */
export function uploadDocsApplyDecision(docs, { allowWithoutCover = true } = {}) {
  const coverName = fileName(docs?.coverLetter);
  const coverLooksLikeResume = /resume/i.test(coverName) && !/cover/i.test(coverName);
  const hasCover = hasBase64(docs?.coverLetter) && !coverLooksLikeResume;
  const resumeName = fileName(docs?.resume);
  const resumeLooksLikeCover = /cover/i.test(resumeName) && !/resume/i.test(resumeName);
  const hasResume = hasBase64(docs?.resume) && !resumeLooksLikeCover;
  if (hasCover) return { apply: true, resumeOnly: false, detail: "" };
  if (hasResume && allowWithoutCover) {
    return { apply: true, resumeOnly: true, detail: RESUME_ONLY_STATUS };
  }
  if (!hasResume && allowWithoutCover) {
    return {
      apply: false,
      resumeOnly: false,
      detail: "Resume PDF missing — regenerate files before auto-apply"
    };
  }
  return {
    apply: false,
    resumeOnly: false,
    detail: coverLooksLikeResume
      ? "Cover slot resolved to a resume file — regenerate cover letter"
      : "Cover letter missing — regenerate cover before auto-apply"
  };
}

const COVER_RETRY_HINT_RE = /\s*Resume PDF was saved — use Retry on this row for the letter\.?/g;
const COVER_SUMMARY_RE = /^Cover letter (?:incomplete|response was unusable)\b/i;

function coverReasonLine(text) {
  return String(text || "").replace(COVER_RETRY_HINT_RE, "").replace(/\s+/g, " ").trim();
}

/**
 * Why a build ended without a cover letter, for the row note: what each attempt returned
 * (`trail`, "Codex 1: no closing line") plus the final error. Skip / Stop sentinels → "".
 */
export function coverFailureReason(err, trail = [], max = 240) {
  const last = coverReasonLine(err?.message ?? err);
  if (/^__[A-Z_]+__/.test(last)) return "";
  const parts = (Array.isArray(trail) ? trail : []).map(coverReasonLine).filter(Boolean);
  // The closing "Cover letter incomplete / unusable" error only sums up the attempts.
  const summary = parts.length > 0 && COVER_SUMMARY_RE.test(last);
  if (last && !summary && !parts.some((p) => p.includes(last))) parts.push(last);
  const text = parts.join("; ");
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** Queue note right after a build (row error column); `reason` says why no letter was created. */
export function buildCoverNote(coverLetterSaved, allowWithoutCover = true, reason = "") {
  if (coverLetterSaved) return "";
  const note = allowWithoutCover ? NO_COVER_RESUME_ONLY_NOTE : NO_COVER_DEFERRED_NOTE;
  const why = coverReasonLine(reason);
  return why ? `${note} (${why})` : note;
}

/** Apply right after the build (Generate + Apply) — with or without a cover PDF. */
export function shouldApplyAfterBuild(coverLetterSaved, allowWithoutCover = true) {
  return Boolean(coverLetterSaved) || Boolean(allowWithoutCover);
}

/** Cover-letter upload fields the page had but the bot left empty (no cover PDF). */
export function skippedCoverFields(uploadSkipped = []) {
  return (Array.isArray(uploadSkipped) ? uploadSkipped : []).filter(
    (row) => row && row.reason === "no-cover-letter-doc"
  );
}

const COVER_BLOCK_RE =
  /cover\s*letter|letter of (interest|motivation)|attach|upload|file|document/i;

/**
 * Resume-only run that stopped before Submit because of the empty cover-letter field?
 * Needs a skipped cover field AND either a validation text about the cover / a file, or a
 * required cover field with no other unanswered question.
 */
export function isCoverRequiredBlock(result = {}) {
  if (!result?.resumeOnly) return false;
  if (String(result.status || "") !== "needs_review") return false;
  const fields = Array.isArray(result.coverFieldsSkipped) ? result.coverFieldsSkipped : [];
  if (!fields.length) return false;
  const detail = String(result.detail || "");
  if (/CAPTCHA|sign-?in|log-?in|password|verification code/i.test(detail)) return false;
  if (COVER_BLOCK_RE.test(detail)) return true;
  const unanswered = Array.isArray(result.unansweredLabels) ? result.unansweredLabels : [];
  return fields.some((f) => f.required) && unanswered.length === 0;
}

/**
 * Final wording for a resume-only hosted apply: submitted → "applied with resume only
 * (no cover letter)"; cover field blocked Submit → needs_review "Cover letter required…".
 */
export function finalizeResumeOnlyResult(result = {}) {
  if (!result?.resumeOnly) return result;
  const status = String(result.status || "");
  if (status === "submitted") {
    const detail = String(result.detail || "").trim();
    return {
      ...result,
      detail: detail ? `${detail} — ${RESUME_ONLY_STATUS}` : RESUME_ONLY_STATUS
    };
  }
  if (isCoverRequiredBlock(result)) {
    const detail = String(result.detail || "").trim();
    return {
      ...result,
      status: "needs_review",
      coverRequired: true,
      pauseKind: "cover_letter_required",
      detail: detail && !/cover letter required but none built/i.test(detail)
        ? `${COVER_REQUIRED_DETAIL} (${detail.slice(0, 160)})`
        : COVER_REQUIRED_DETAIL
    };
  }
  return result;
}
