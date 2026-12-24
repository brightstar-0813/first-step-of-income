import assert from "node:assert/strict";
import test from "node:test";
import { detectFederalProject, federalProjectVerdict } from "../job-prefilter.js";

const SF = "Salesforce Developer";

test("federal: rows from 12-03 that stalled on federal questions are skipped", () => {
  const hits = [
    { title: SF, company: "Trilogy Federal" },
    { title: SF, company: "Koniag Government Services" },
    { title: "Senior Salesforce Developer - Remote", company: "Anduril Industries" },
    { title: "MuleSoft Developer (Salesforce)", company: "Powerhouse", jdText: "Candidates must be able to obtain a Public Trust." },
    { title: `${SF} - Federal`, company: "Acme" },
    { title: "Cleared Salesforce Engineer", company: "Acme" },
    { title: SF, company: "Booz Allen Hamilton" }
  ];
  for (const job of hits) {
    const v = federalProjectVerdict(job);
    assert.equal(v.code, "federal_project", JSON.stringify(job));
    assert.equal(v.skip, true);
  }
});

test("federal: JD signals", () => {
  const jds = [
    "Must be able to obtain and maintain a Public Trust clearance.",
    "Active Secret clearance required.",
    "Selected candidates must pass a NACI background investigation.",
    "Are you an Alaska Native or ANC shareholder?",
    "Preference is given to shareholders of Koniag, Inc. and their descendants.",
    "You will support our federal government clients on Salesforce.",
    "The project supports the Department of Veterans Affairs.",
    "This role supports a DoD program.",
    "Client: Federal (No Security Clearance needed )",
    "Tier 2 investigation required after hire."
  ];
  for (const jdText of jds) assert.ok(detectFederalProject({ title: SF, company: "Acme", jdText }), jdText);
});

test("federal: commercial postings and boilerplate stay in", () => {
  const keep = [
    { company: "Federal Home Loan Bank of Chicago" },
    { company: "Navy Federal Credit Union" },
    { company: "FedEx" },
    { company: "Omnicell" },
    { jdText: "Cynet Systems is a leading technology staffing company serving Fortune 500 companies and government agencies." },
    { jdText: "Better Impact provides software that helps nonprofits, government agencies, healthcare organizations manage volunteers." },
    { jdText: "We comply with all applicable federal, state and local laws." },
    { jdText: "As a federal contractor, we are subject to VEVRAA." },
    { jdText: "This employer participates in E-Verify and will provide the Department of Homeland Security with information." },
    { jdText: "Background Screening: Fingerprint-based background clearance required" },
    { jdText: "Current employees must get clearance from HR before applying." },
    { jdText: "Experience with a headless CMS and Salesforce Experience Cloud." },
    { jdText: "Bachelor's degree, Federal University of Pernambuco, or similar." }
  ];
  for (const j of keep) {
    const v = federalProjectVerdict({ title: SF, company: "Acme", ...j });
    assert.equal(v.skip, false, JSON.stringify(j));
  }
});
