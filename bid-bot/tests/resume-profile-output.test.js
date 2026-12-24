import test from "node:test";
import assert from "node:assert/strict";

import {
  isGenericApplicationsDir,
  isGenericResumeFilePrefix,
  joinDownloadsRelativeDirs,
  normalizeDownloadsRelativeDir,
  normalizeResumeFilePrefix,
  outputDirFromPerson,
  personOutputNameToken,
  resolveOutputDirForPerson,
  resumeFilePrefixFromName
} from "../resume-profile.js";

test("resumeFilePrefixFromName uses last name token", () => {
  assert.equal(resumeFilePrefixFromName("Ada Lovelace"), "Lovelace_Resume");
  assert.equal(resumeFilePrefixFromName("Madonna"), "Madonna_Resume");
  assert.equal(resumeFilePrefixFromName(""), "Applicant_Resume");
});

test("bare Resume is generic; Hollis_Resume is not", () => {
  assert.equal(isGenericResumeFilePrefix(""), true);
  assert.equal(isGenericResumeFilePrefix("Resume"), true);
  assert.equal(isGenericResumeFilePrefix("_Resume"), true);
  assert.equal(isGenericResumeFilePrefix("Hollis_Resume"), false);
  assert.equal(isGenericResumeFilePrefix("Garcia"), false);
});

test("normalizeResumeFilePrefix upgrades bare Resume from person name", () => {
  assert.equal(normalizeResumeFilePrefix("Resume", "Riley Kumar"), "Kumar_Resume");
  assert.equal(normalizeResumeFilePrefix("Hollis_Resume", "Other"), "Hollis_Resume");
  assert.equal(normalizeResumeFilePrefix("", "Maria Garcia"), "Garcia_Resume");
});

test("outputDirFromPerson prefers sheet tab, then Applications-{Token}", () => {
  assert.equal(outputDirFromPerson({ resumeFilePrefix: "Hollis_Resume" }), "Applications-Hollis");
  assert.equal(
    outputDirFromPerson({ resumeFilePrefix: "Resume", name: "Riley Kumar" }),
    "Applications-Kumar"
  );
  assert.equal(outputDirFromPerson({ name: "Ada Lovelace" }), "Applications-Lovelace");
  assert.equal(
    outputDirFromPerson({ sheetTabName: "Hollis-SF", resumeFilePrefix: "Hollis_Resume" }),
    "Hollis-SF"
  );
});

test("personOutputNameToken prefers configured prefix over JSON-ish fallbacks", () => {
  assert.equal(
    personOutputNameToken({ resumeFilePrefix: "Garcia_Resume", name: "Wrong Name" }),
    "Garcia"
  );
  assert.equal(personOutputNameToken({ resumeFilePrefix: "Resume", name: "Pat Lee" }), "Lee");
});

test("normalizeDownloadsRelativeDir rejects absolute paths", () => {
  assert.equal(
    normalizeDownloadsRelativeDir("C:/Users/me/Downloads/Applications-Pat"),
    "Applications-Pat"
  );
  assert.equal(
    normalizeDownloadsRelativeDir("C:/Users/me/Downloads/BrightstarBids/Hollis"),
    "BrightstarBids/Hollis"
  );
  assert.equal(
    normalizeDownloadsRelativeDir("D:\\Work\\JobHunting\\Applications-Custom\\x"),
    "Applications-Custom/x"
  );
  assert.equal(normalizeDownloadsRelativeDir("/tmp/foo", "Applications"), "Applications");
  assert.equal(normalizeDownloadsRelativeDir("Applications-Pat/extra"), "Applications-Pat/extra");
  assert.equal(normalizeDownloadsRelativeDir("Applications"), "Applications");
});

test("resolveOutputDirForPerson uses sheet tab as the single save folder", () => {
  assert.equal(joinDownloadsRelativeDirs("BrightstarBids", "Applications-Hollis"), "BrightstarBids/Applications-Hollis");
  assert.equal(
    resolveOutputDirForPerson(
      { resumeFilePrefix: "Hollis_Resume", outputDir: "", sheetTabName: "Hollis-SF" },
      { saveRoot: "BrightstarBids" }
    ),
    "Hollis-SF"
  );
  assert.equal(
    resolveOutputDirForPerson({ outputDir: "TeamA/Hollis" }, { saveRoot: "BrightstarBids" }),
    "TeamA/Hollis"
  );
  assert.equal(
    resolveOutputDirForPerson({ resumeFilePrefix: "Hollis_Resume", outputDir: "" }),
    "Applications-Hollis"
  );
});

test("outputDirFromPerson prefers custom outputDir over sheet tab", () => {
  assert.equal(
    outputDirFromPerson({
      outputDir: "TeamA/Hollis",
      sheetTabName: "Hollis-SF",
      resumeFilePrefix: "Hollis_Resume"
    }),
    "TeamA/Hollis"
  );
});

test("isGenericApplicationsDir detects bare Applications only", () => {
  assert.equal(isGenericApplicationsDir("Applications"), true);
  assert.equal(isGenericApplicationsDir("Applications-Hollis"), false);
  assert.equal(isGenericApplicationsDir("BrightstarBids/Hollis"), false);
  assert.equal(isGenericApplicationsDir(""), true);
});
