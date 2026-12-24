import test from "node:test";
import assert from "node:assert/strict";
import { isCoverLetterTextQuestion, pickRowCoverText } from "../cover-letter-source.js";
import { isBankableQa, shouldExcludeFromAiAndBank } from "../autofill-junk.js";
import { activeRowContextPatch } from "../autofill-job-context.js";

const marlabsDir = "Jordan-SF/92_11-29_Marlabs LLC-Salesforce Solution Architect";
const exavaluDir = "Jordan-SF/38_11-29_Exavalu-Sr. Salesforce Developer";
const marlabsLetter = "Dear Marlabs Hiring Team,\n\nI lead Salesforce architecture work.\n\nThank you for your consideration.";
const yogaLetter = "Dear Yoga Alliance Hiring Team,\n\nYoga Alliance's focus on supporting a global community";

test("cover-letter text boxes are recognised (Breezy, JazzHR, variants)", () => {
  assert.equal(isCoverLetterTextQuestion({ label: "Cover Letter", fieldType: "textarea" }), true);
  assert.equal(isCoverLetterTextQuestion({ label: "candidate.cover_letter", fieldType: "textarea" }), true);
  assert.equal(isCoverLetterTextQuestion("Cover letter (optional)"), true);
  assert.equal(isCoverLetterTextQuestion("Please paste your cover letter below"), true);
  assert.equal(isCoverLetterTextQuestion("Letter of interest"), true);
});

test("cover-letter choices and uploads are not the letter text", () => {
  assert.equal(isCoverLetterTextQuestion({ label: "Cover Letter", fieldType: "radio", options: ["Yes", "No"] }), false);
  assert.equal(isCoverLetterTextQuestion("Would you like to include a cover letter?"), false);
  assert.equal(isCoverLetterTextQuestion("Upload cover letter (PDF)"), false);
  assert.equal(isCoverLetterTextQuestion("Why do you want to work here?"), false);
});

test("row-scoped: only this row's own letter is used (#92 never gets #38's)", () => {
  const own = { csvRow: 92, jobDir: marlabsDir, coverText: marlabsLetter };
  assert.equal(pickRowCoverText(own, { csvRow: 92, jobDir: marlabsDir }), marlabsLetter);
  assert.equal(pickRowCoverText(own, { csvRow: 92, jobDir: "" }), marlabsLetter);

  const otherRow = { csvRow: 38, jobDir: exavaluDir, coverText: yogaLetter };
  assert.equal(pickRowCoverText(otherRow, { csvRow: 92, jobDir: marlabsDir }), "");
  assert.equal(pickRowCoverText(otherRow, { csvRow: 92 }), "");

  // Record id says row 92 but the folder belongs to row 38 → not this row's letter.
  const mislabeled = { csvRow: 92, jobDir: exavaluDir, coverText: yogaLetter };
  assert.equal(pickRowCoverText(mislabeled, { csvRow: 92, jobDir: marlabsDir }), "");
  // Same row number, older build in another folder (rebuilt row) → not used.
  const olderBuild = { csvRow: 92, jobDir: "Jordan-SF/92_11-15_Yoga Alliance-Salesforce Developer", coverText: yogaLetter };
  assert.equal(pickRowCoverText(olderBuild, { csvRow: 92, jobDir: marlabsDir }), "");
});

test("row-scoped: no record / no text / unknown row → empty, never a fallback", () => {
  assert.equal(pickRowCoverText(null, { csvRow: 92, jobDir: marlabsDir }), "");
  assert.equal(pickRowCoverText({ csvRow: 92, jobDir: marlabsDir }, { csvRow: 92, jobDir: marlabsDir }), "");
  assert.equal(pickRowCoverText({ csvRow: 92, jobDir: marlabsDir, coverText: marlabsLetter }, {}), "");
});

test("cover letters never enter the Q&A bank, AI or extras paths", () => {
  assert.equal(isBankableQa("Cover Letter", yogaLetter), false);
  assert.equal(isBankableQa("candidate.cover_letter", "Dear Yoga Alliance Hiring Team,"), false);
  assert.equal(shouldExcludeFromAiAndBank("Cover Letter", []), true);
  assert.equal(shouldExcludeFromAiAndBank("Would you like to include a cover letter?", ["Yes", "No"]), false);
  assert.equal(isBankableQa("How many years of Salesforce experience do you have?", "11"), true);
});

test("panel / AI context follows the row being applied, not a stale job", () => {
  const data = {
    job_queue: [
      { csvRow: 38, title: "Sr. Salesforce Developer", company: "Exavalu", jdLink: "https://x.test/38" },
      { csvRow: 92, title: "Salesforce Solution Architect", company: "Marlabs LLC", jdLink: "https://builtin.com/job/92", jdText: "Marlabs JD" }
    ],
    last_job_title: "Salesforce Developer",
    last_job_company: "Yoga Alliance",
    last_company_name: "Yoga Alliance",
    last_jd_link: "https://jobgether.com/offer/abc-salesforce-developer",
    last_jd_text: "Who We Are: Yoga Alliance"
  };
  const patch = activeRowContextPatch(data, { csvRow: 92, jdLink: "https://marlabs.breezy.hr/p/1" });
  assert.equal(patch.last_job_title, "Salesforce Solution Architect");
  assert.equal(patch.last_job_company, "Marlabs LLC");
  assert.equal(patch.last_company_name, "Marlabs LLC");
  assert.equal(patch.last_jd_link, "https://builtin.com/job/92");
  assert.equal(patch.last_jd_text, "Marlabs JD");

  // Already current → nothing to write; unknown row → leave storage alone.
  assert.equal(activeRowContextPatch({ ...data, ...patch }, { csvRow: 92 }), null);
  assert.equal(activeRowContextPatch(data, { csvRow: 999 }), null);
});
