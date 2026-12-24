import test from "node:test";
import assert from "node:assert/strict";
import {
  APPLY_WITHOUT_COVER_KEY,
  COVER_REQUIRED_DETAIL,
  NO_COVER_DEFERRED_NOTE,
  NO_COVER_RESUME_ONLY_NOTE,
  RESUME_ONLY_STATUS,
  buildCoverNote,
  coverFailureReason,
  finalizeResumeOnlyResult,
  isApplyWithoutCoverEnabled,
  isCoverRequiredBlock,
  shouldApplyAfterBuild,
  skippedCoverFields,
  uploadDocsApplyDecision
} from "../resume-only-apply.js";

const resume = { fileName: "Avery_Resume.pdf", base64: "JVBERi0=" };
const cover = { fileName: "Avery_Cover Letter.pdf", base64: "JVBERi0=" };

test("setting apply_without_cover_letter defaults to on; only false turns it off", () => {
  assert.equal(isApplyWithoutCoverEnabled({}), true);
  assert.equal(isApplyWithoutCoverEnabled(undefined), true);
  assert.equal(isApplyWithoutCoverEnabled({ [APPLY_WITHOUT_COVER_KEY]: true }), true);
  assert.equal(isApplyWithoutCoverEnabled({ [APPLY_WITHOUT_COVER_KEY]: false }), false);
});

test("resume PDF without a cover letter → apply with the resume only (#179 DaVita)", () => {
  const out = uploadDocsApplyDecision({ resume, coverLetter: null });
  assert.equal(out.apply, true);
  assert.equal(out.resumeOnly, true);
  assert.equal(out.detail, RESUME_ONLY_STATUS);
});

test("both PDFs → normal apply; cover slot holding a resume counts as no cover", () => {
  assert.deepEqual(uploadDocsApplyDecision({ resume, coverLetter: cover }), {
    apply: true,
    resumeOnly: false,
    detail: ""
  });
  const swapped = uploadDocsApplyDecision({
    resume,
    coverLetter: { fileName: "Avery_Resume.pdf", base64: "JVBERi0=" }
  });
  assert.equal(swapped.apply, true);
  assert.equal(swapped.resumeOnly, true);
});

test("no resume PDF → never applies; setting off → old cover deferral", () => {
  const none = uploadDocsApplyDecision({ resume: null, coverLetter: null });
  assert.equal(none.apply, false);
  assert.match(none.detail, /Resume PDF missing/);
  const off = uploadDocsApplyDecision({ resume, coverLetter: null }, { allowWithoutCover: false });
  assert.equal(off.apply, false);
  assert.match(off.detail, /Cover letter missing/);
});

test("build note + apply-after-build follow the setting", () => {
  assert.equal(buildCoverNote(true), "");
  assert.equal(buildCoverNote(false), NO_COVER_RESUME_ONLY_NOTE);
  assert.equal(buildCoverNote(false, false), NO_COVER_DEFERRED_NOTE);
  assert.equal(shouldApplyAfterBuild(false), true);
  assert.equal(shouldApplyAfterBuild(false, false), false);
  assert.equal(shouldApplyAfterBuild(true, false), true);
});

test("submitted resume-only run says 'applied with resume only (no cover letter)'", () => {
  const out = finalizeResumeOnlyResult({
    status: "submitted",
    detail: "Your application is on its way",
    resumeOnly: true
  });
  assert.equal(out.status, "submitted");
  assert.match(out.detail, /applied with resume only \(no cover letter\)/);
  assert.equal(out.coverRequired, undefined);
});

test("required cover-letter upload left empty and Submit blocked → needs_review 'Cover letter required but none built'", () => {
  const out = finalizeResumeOnlyResult({
    status: "needs_review",
    detail: "Cover Letter is required",
    resumeOnly: true,
    coverFieldsSkipped: [{ label: "Cover Letter *", required: true }]
  });
  assert.equal(out.status, "needs_review");
  assert.equal(out.coverRequired, true);
  assert.equal(out.pauseKind, "cover_letter_required");
  assert.ok(out.detail.startsWith(COVER_REQUIRED_DETAIL));
});

test("generic validation text + a required empty cover field and no unanswered question → cover required", () => {
  assert.equal(
    isCoverRequiredBlock({
      status: "needs_review",
      detail: "Please complete all required fields",
      resumeOnly: true,
      coverFieldsSkipped: [{ label: "Cover letter", required: true }],
      unansweredLabels: []
    }),
    true
  );
});

test("other blockers stay as they are on a resume-only run", () => {
  const question = {
    status: "needs_review",
    detail: "A required answer needs review.",
    resumeOnly: true,
    coverFieldsSkipped: [{ label: "Cover letter (optional)", required: false }],
    unansweredLabels: ["Years of Salesforce experience?"]
  };
  assert.equal(finalizeResumeOnlyResult(question), question);
  const captcha = {
    status: "needs_review",
    detail: "CAPTCHA on the page — upload blocked",
    resumeOnly: true,
    coverFieldsSkipped: [{ label: "Cover letter", required: true }]
  };
  assert.equal(isCoverRequiredBlock(captcha), false);
  // No cover field on the page → never a cover-required stop.
  assert.equal(
    isCoverRequiredBlock({ status: "needs_review", detail: "upload failed", resumeOnly: true }),
    false
  );
  // Normal (with cover) runs are untouched.
  const normal = { status: "needs_review", detail: "Cover Letter is required" };
  assert.equal(finalizeResumeOnlyResult(normal), normal);
});

test("skippedCoverFields keeps only empty cover-letter upload fields", () => {
  const rows = skippedCoverFields([
    { reason: "no-cover-letter-doc", label: "Cover Letter", required: true },
    { reason: "no-file-inputs" },
    null
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].required, true);
  assert.deepEqual(skippedCoverFields(undefined), []);
});

const RETRY_HINT = "Resume PDF was saved — use Retry on this row for the letter.";

test("coverFailureReason lists what each cover attempt returned", () => {
  // The closing "incomplete" error only sums up the attempts; the retry hint is dropped.
  assert.equal(
    coverFailureReason(new Error(`Cover letter incomplete (no closing line, 212 words). ${RETRY_HINT}`), [
      "Codex 1: no closing line",
      "Codex 2: only 84 words",
      "ChatGPT fallback: no closing line"
    ]),
    "Codex 1: no closing line; Codex 2: only 84 words; ChatGPT fallback: no closing line"
  );
  assert.equal(
    coverFailureReason(new Error(`Cover letter response was unusable. ${RETRY_HINT}`), ["ChatGPT 3: resume JSON"]),
    "ChatGPT 3: resume JSON"
  );
  // The last error is already the last attempt: not repeated.
  assert.equal(
    coverFailureReason(new Error("Codex returned no stream."), [
      "Codex 1: only 84 words",
      "Codex 3: Codex returned no stream."
    ]),
    "Codex 1: only 84 words; Codex 3: Codex returned no stream."
  );
  // Another error after the attempts is added.
  assert.equal(
    coverFailureReason(new Error("Cover letter PDF was not downloaded"), ["Codex 1: only 84 words"]),
    "Codex 1: only 84 words; Cover letter PDF was not downloaded"
  );
});

test("coverFailureReason without attempts keeps the error text; Skip / Stop give no reason", () => {
  assert.equal(
    coverFailureReason(new Error(`Cover letter incomplete (ends mid-sentence, 190 words). ${RETRY_HINT}`)),
    "Cover letter incomplete (ends mid-sentence, 190 words)."
  );
  assert.equal(coverFailureReason("Timed out\n  waiting for the reply"), "Timed out waiting for the reply");
  assert.equal(coverFailureReason(null), "");
  assert.equal(coverFailureReason(undefined, ["Codex 1: empty reply"]), "Codex 1: empty reply");
  assert.equal(coverFailureReason(new Error("__SKIP__"), ["Codex 1: only 84 words"]), "");
  assert.equal(coverFailureReason(new Error("__STOP__")), "");
});

test("coverFailureReason is capped for the row note", () => {
  const trail = Array.from({ length: 12 }, (_, i) => `Codex ${i + 1}: Codex request failed: network error while reading the stream`);
  const out = coverFailureReason(new Error("Codex request failed: network error while reading the stream"), trail);
  assert.equal(out.length <= 240, true);
  assert.equal(out.endsWith("…"), true);
  assert.equal(out.startsWith("Codex 1: Codex request failed"), true);
  assert.equal(coverFailureReason(new Error("abcdefghij"), [], 6), "abcde…");
});

test("build note carries the reason no cover letter was created", () => {
  const reason = "Codex 1: no closing line; Codex 2: only 84 words";
  assert.equal(buildCoverNote(false, true, reason), `${NO_COVER_RESUME_ONLY_NOTE} (${reason})`);
  assert.equal(buildCoverNote(false, false, reason), `${NO_COVER_DEFERRED_NOTE} (${reason})`);
  // A saved letter, or no known reason: the note is unchanged.
  assert.equal(buildCoverNote(true, true, reason), "");
  assert.equal(buildCoverNote(false, true, ""), NO_COVER_RESUME_ONLY_NOTE);
  assert.equal(buildCoverNote(false, true, "  "), NO_COVER_RESUME_ONLY_NOTE);
  assert.equal(buildCoverNote(false, false, undefined), NO_COVER_DEFERRED_NOTE);
  assert.equal(buildCoverNote(false, true, `Cover letter incomplete (empty, 0 words). ${RETRY_HINT}`),
    `${NO_COVER_RESUME_ONLY_NOTE} (Cover letter incomplete (empty, 0 words).)`);
});
