import test from "node:test";
import assert from "node:assert/strict";
import {
  buildKnownCompanySet,
  buildSheetRowTsv,
  defaultSheetTabNameForPerson,
  isKnownCompany,
  emailBidSheetFields,
  formatAppliedStatus,
  resolveBidModeLabel,
  resolveSheetTabNameForPerson,
  sanitizeSheetTabName,
  partitionJobsBySheetLinks,
  BID_MODE_AUTO,
  BID_MODE_MANUAL,
  BID_MODE_EMAIL,
  BID_MODE_PROFILE
} from "../sheets.js";

test("sanitizeSheetTabName strips illegal Google Sheets characters", () => {
  assert.equal(sanitizeSheetTabName("Dandre / Hollis?"), "Dandre Hollis");
  assert.equal(sanitizeSheetTabName("A\\B*C[D]"), "A B C D");
});

test("sanitizeSheetTabName trims and caps length", () => {
  const long = "x".repeat(120);
  assert.equal(sanitizeSheetTabName(long).length, 100);
  assert.equal(sanitizeSheetTabName("  Hello  "), "Hello");
});

test("defaultSheetTabNameForPerson uses Firstname-TRACK", () => {
  assert.equal(
    defaultSheetTabNameForPerson({ label: "Riley Hartwell", name: "Riley Hartwell", roleTrack: "sf" }),
    "Riley-SF"
  );
  assert.equal(
    defaultSheetTabNameForPerson({ name: "Taylor Brooks", roleTrack: "de" }),
    "Taylor-DE"
  );
  assert.equal(defaultSheetTabNameForPerson({ name: "Edrwin" }), "Edrwin-SF");
  assert.equal(defaultSheetTabNameForPerson({}), "Profile-SF");
});

test("resolveSheetTabNameForPerson keeps explicit tabs, regenerates full-name leftovers", () => {
  assert.equal(
    resolveSheetTabNameForPerson({
      label: "Riley Hartwell",
      name: "Riley Hartwell",
      roleTrack: "sf",
      sheetTabName: "Riley-SF"
    }),
    "Riley-SF"
  );
  assert.equal(
    resolveSheetTabNameForPerson({
      label: "Riley Hartwell",
      name: "Riley Hartwell",
      roleTrack: "sf",
      sheetTabName: "Riley Hartwell"
    }),
    "Riley-SF"
  );
  assert.equal(
    resolveSheetTabNameForPerson({
      label: "Jane Doe",
      name: "Jane Doe",
      roleTrack: "fs",
      sheetTabName: "Team-Jane"
    }),
    "Team-Jane"
  );
});

test("buildSheetRowTsv ends with Bid mode after Status and has no JD column", () => {
  const row = buildSheetRowTsv({
    jobNo: "12",
    jobTitle: "SF Architect",
    companyName: "Acme",
    jdLink: "https://example.com/job",
    salary: "150k",
    status: "Ready",
    bidMode: "Auto bid",
    includeDate: false
  });
  assert.equal(row, "12\t\tSF Architect\tAcme\thttps://example.com/job\t150k\tReady\tAuto bid");
});

test("resolveBidModeLabel maps sources to sheet labels", () => {
  assert.equal(resolveBidModeLabel("batch"), BID_MODE_AUTO);
  assert.equal(resolveBidModeLabel("indeed-grab"), BID_MODE_AUTO);
  assert.equal(resolveBidModeLabel(""), BID_MODE_AUTO);
  assert.equal(resolveBidModeLabel("one-off"), BID_MODE_MANUAL);
  assert.equal(resolveBidModeLabel("Manual bid"), BID_MODE_MANUAL);
  assert.equal(resolveBidModeLabel("email-bid"), BID_MODE_EMAIL);
  assert.equal(resolveBidModeLabel("Email bid"), BID_MODE_EMAIL);
  assert.equal(resolveBidModeLabel("profile-apply"), BID_MODE_PROFILE);
  assert.equal(resolveBidModeLabel("profile"), BID_MODE_PROFILE);
  assert.equal(resolveBidModeLabel("Profile apply"), BID_MODE_PROFILE);
  assert.equal(resolveBidModeLabel("one-click"), BID_MODE_PROFILE);
});

test("Google LLC matches Google, and a blank company does not", () => {
  const known = buildKnownCompanySet(["Google LLC"]);
  assert.equal(isKnownCompany("Google", known), true);
  assert.equal(isKnownCompany("Google, Inc.", known), true);
  assert.equal(isKnownCompany("Amazon", known), false);
  assert.equal(isKnownCompany("", known), false);
});

test("duplicate jobs match the job URL, not the company name", () => {
  const split = partitionJobsBySheetLinks(
    [
      { company: "Google", jdLink: "https://jobs.example/1" },
      { company: "Google LLC", jdLink: "https://other.example/2" },
      { company: "Acme", jdLink: "https://jobs.example/1?utm_source=sheet" }
    ],
    ["https://jobs.example/1"]
  );
  assert.deepEqual(
    split.fresh.map((job) => job.jdLink),
    ["https://other.example/2"]
  );
  assert.deepEqual(
    split.duplicates.map((job) => job.jdLink),
    ["https://jobs.example/1", "https://jobs.example/1?utm_source=sheet"]
  );
});

test("email bid sheet row can be title and company only", () => {
  const fields = emailBidSheetFields({
    title: "Salesforce Developer",
    company: "Comtec"
  });
  assert.equal(fields.canRecord, true);
  assert.equal(fields.jobTitle, "Salesforce Developer");
  assert.equal(fields.companyName, "Comtec");
  assert.equal(fields.jdLink, "");
  assert.equal(fields.bidSource, "email-bid");
  assert.equal(resolveBidModeLabel(fields.bidSource), BID_MODE_EMAIL);
  assert.match(formatAppliedStatus(new Date(2026, 9, 16, 17, 37)), /Applied 10\/16\/2026 5:37 PM/);
  assert.equal(emailBidSheetFields({}).canRecord, false);
});
