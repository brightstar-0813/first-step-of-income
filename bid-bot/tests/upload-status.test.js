import test from "node:test";
import assert from "node:assert/strict";
import { attachedUploadNames, formatAutofillSummary } from "../autofill-summary.js";

const docs = {
  resume: { fileName: "Avery_Resume.pdf" },
  coverLetter: { fileName: "Avery_Cover Letter.pdf" }
};

test("Breezy (one file input): only the resume is reported, the cover letter is not claimed (#92)", () => {
  const uploaded = [{ kind: "resume", fileName: "Avery_Resume.pdf", label: "cResume", verified: true }];
  const out = attachedUploadNames(uploaded, docs);
  assert.equal(out.resumeName, "Avery_Resume.pdf");
  assert.equal(out.coverName, "");
  assert.equal(out.files, "Avery_Resume.pdf");
  assert.match(out.note, /cover letter not attached/);
  const text = formatAutofillSummary({ uploadedCount: 1, uploadResumeName: out.resumeName, uploadCoverName: out.coverName, uploadNote: out.note });
  assert.match(text, /uploaded Avery_Resume\.pdf/);
  assert.doesNotMatch(text, /uploaded [^·]*Cover Letter\.pdf/);
});

test("both inputs filled: both names, no note", () => {
  const uploaded = [
    { kind: "resume", fileName: "Avery_Resume.pdf", verified: true },
    { kind: "coverLetter", fileName: "Avery_Cover Letter.pdf", verified: true }
  ];
  const out = attachedUploadNames(uploaded, docs);
  assert.equal(out.files, "Avery_Resume.pdf + Avery_Cover Letter.pdf");
  assert.equal(out.note, "");
});

test("a step without upload fields reports nothing attached and stays quiet", () => {
  const out = attachedUploadNames([], docs);
  assert.equal(out.files, "");
  assert.equal(out.resumeName, "");
  assert.equal(out.coverName, "");
  assert.equal(out.note, "");
});

test("an unverified attempt still names the file, a verified duplicate wins", () => {
  const uploaded = [
    { kind: "resume", fileName: "old.pdf", verified: false },
    { kind: "resume", fileName: "Avery_Resume.pdf", verified: true }
  ];
  assert.equal(attachedUploadNames(uploaded, docs).resumeName, "Avery_Resume.pdf");
});
