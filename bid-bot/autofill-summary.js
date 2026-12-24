/**
 * Shared autofill result text for popup, background status, and on-page toast.
 * @param {object} result
 */
export function formatAutofillSummary(result = {}) {
  const filled = Number(result.filledCount ?? result.filled ?? 0);
  const bankHits = Number(result.bankHits ?? 0);
  const aiHits = Number(result.aiHits ?? 0);
  const uploaded = Number(result.uploadedCount ?? result.uploaded ?? 0);
  const unmatched = Number(
    result.unmatchedAfterSecondPass ?? result.unmatched ?? result.unmatchedCount ?? 0
  );

  const parts = [];
  if (filled) parts.push(`Filled ${filled} field${filled === 1 ? "" : "s"}`);
  if (bankHits) parts.push(`${bankHits} from Q&A bank`);
  if (aiHits) {
    const aiLabel = String(result.aiLabel || result.aiProvider || "AI").trim() || "AI";
    parts.push(`${aiHits} from ${aiLabel}`);
  }
  if (uploaded) {
    const names = [result.uploadResumeName, result.uploadCoverName].filter(Boolean).join(" + ");
    parts.push(names ? `uploaded ${names}` : `uploaded ${uploaded} file${uploaded === 1 ? "" : "s"}`);
  }
  if (result.uploadNote) parts.push(String(result.uploadNote));

  let text = parts.length ? parts.join(" · ") : "Autofill complete";
  if (unmatched > 0) {
    text += ` · ${unmatched} unmatched — add to Q&A bank or set API key in .env`;
  }
  return text;
}

/**
 * Which of this row's PDFs the page actually took — from the content script's
 * `uploaded` rows, not from the files the row has. Breezy (#92 Marlabs, 2026-11-29)
 * has one file input; the status used to claim the cover letter too.
 * @param {Array<{ kind?: string, fileName?: string, verified?: boolean }>} uploadedRows
 * @param {{ resume?: { fileName?: string }, coverLetter?: { fileName?: string } } | null} docs
 * @returns {{ resumeName: string, coverName: string, files: string, note: string }}
 */
export function attachedUploadNames(uploadedRows = [], docs = null) {
  const rows = Array.isArray(uploadedRows) ? uploadedRows : [];
  const pick = (kind) => {
    const hits = rows.filter((r) => r && r.kind === kind && r.verified !== false);
    const any = hits[0] || rows.find((r) => r && r.kind === kind);
    return any ? String(any.fileName || "").trim() || (kind === "resume" ? "resume" : "cover letter") : "";
  };
  const resumeName = pick("resume");
  const coverName = pick("coverLetter");
  const files = [resumeName, coverName].filter(Boolean).join(" + ");
  const missing = [];
  if (docs?.resume?.fileName && !resumeName) missing.push("resume");
  if (docs?.coverLetter?.fileName && !coverName) missing.push("cover letter");
  // Only when the page took some file (it has upload fields): steps without uploads stay quiet.
  const note = missing.length && files ? `${missing.join(" + ")} not attached (no matching upload field)` : "";
  return { resumeName, coverName, files, note };
}
