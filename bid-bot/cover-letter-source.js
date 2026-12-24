/**
 * Cover-letter TEXT boxes (Breezy `candidate.cover_letter`, JazzHR "Cover Letter", …).
 *
 * A letter is job-specific: it may only come from the letter built for THIS row
 * (job-docs record matching csvRow + jobDir). Never the Q&A bank, a learned answer,
 * profile extras or an AI answer — those held another row's letter (#92 Marlabs got
 * "Dear Yoga Alliance Hiring Team", 2026-11-29; JazzHR #38 got #27's letter, 11-15).
 * No stored letter for this row → the box stays empty and the run reports it.
 */

import { folderSegment, jobDirMatchesCsvRow } from "./job-folder.js";

const COVER_TEXT_RE =
  /\bcover(?:ing)?[\s_.-]*letter\b|\bcoverletter\b|\bletter\s+of\s+(?:interest|intent|motivation|application)\b|\bmotivation(?:al)?\s+letter\b/i;

/** "Do you have / want to add a cover letter?" is a choice, not the letter itself. */
const COVER_CHOICE_RE = /^(?:do|did|would|will|are|can|have)\b.*\?$|\b(?:upload|attach|attachment|file|pdf|docx?)\b/i;

const CHOICE_TYPES = new Set(["select", "radio", "checkbox", "choice", "combobox"]);

/**
 * Is this free-text question the cover letter itself?
 * @param {string | { label?: string, fieldType?: string, type?: string, options?: unknown[] }} q
 */
export function isCoverLetterTextQuestion(q) {
  const label = typeof q === "string" ? q : String(q?.label || "");
  const type = typeof q === "string" ? "" : String(q?.fieldType || q?.type || "").toLowerCase();
  const options = typeof q === "string" ? [] : Array.isArray(q?.options) ? q.options : [];
  const l = String(label || "").replace(/\s+/g, " ").trim();
  if (!l || !COVER_TEXT_RE.test(l)) return false;
  if (CHOICE_TYPES.has(type) || options.length) return false;
  if (COVER_CHOICE_RE.test(l)) return false;
  return true;
}

function normalizeCsvRow(csvRow) {
  if (csvRow == null || String(csvRow).trim() === "" || Number.isNaN(Number(csvRow))) return null;
  return Number(csvRow);
}

function sameFolder(a, b) {
  const left = folderSegment(a).toLowerCase();
  const right = folderSegment(b).toLowerCase();
  return Boolean(left && right && left === right);
}

/**
 * This row's own letter text from its job-docs record, or "".
 * The record must name the same row (csvRow) and, when both are known, the same folder.
 * @param {{ csvRow?: number|null, jobDir?: string, folderName?: string, coverText?: string } | null} record
 * @param {{ csvRow?: number|string|null, jobDir?: string }} job the row being applied
 */
export function pickRowCoverText(record, { csvRow, jobDir } = {}) {
  const text = String(record?.coverText || "").trim();
  if (!text) return "";
  const wantRow = normalizeCsvRow(csvRow);
  const recRow = normalizeCsvRow(record?.csvRow);
  const recDir = String(record?.jobDir || record?.folderName || "").trim();
  const wantDir = String(jobDir || "").trim();
  if (wantRow == null && !wantDir) return "";
  if (wantRow != null) {
    if (recRow !== wantRow) return "";
    if (recDir && !jobDirMatchesCsvRow(recDir, wantRow)) return "";
  }
  if (wantDir && recDir && !sameFolder(recDir, wantDir)) return "";
  if (wantRow == null && !recDir) return "";
  return text;
}
