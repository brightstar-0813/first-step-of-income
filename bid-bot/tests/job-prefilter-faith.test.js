import assert from "node:assert/strict";
import test from "node:test";
import { detectFaithAttestation, faithAttestationVerdict } from "../job-prefilter.js";

const SF = "Sr. Salesforce Developer (Data Cloud)";

test("faith: attestation postings are skipped", () => {
  const jds = [
    "All employees must sign our Statement of Faith with their full legal name.",
    "Applicants agree with the Statement of Faith and the ministry's core values.",
    "Please read our Confession of Faith before applying.",
    "Candidates affirm our doctrinal statement and lifestyle covenant.",
    "Provide a pastoral reference as part of your application.",
    "Briefly describe your relationship with Jesus Christ.",
    "We are looking for a committed Christian who shares our mission."
  ];
  for (const jdText of jds) {
    const v = faithAttestationVerdict({ title: SF, company: "Prison Fellowship", jdText });
    assert.equal(v.skip, true, jdText);
    assert.equal(v.code, "faith_attestation");
  }
});

test("faith: ordinary postings stay in", () => {
  const keep = [
    "We hire without regard to race, color, religion, creed or national origin.",
    "Equal opportunity employer: we do not discriminate on the basis of faith or belief.",
    "Negotiate in good faith with vendors and partners.",
    "Our client is a faith-based nonprofit serving families.",
    "Report to Faith Johnson, Director of CRM.",
    "Build a reference architecture for Data Cloud."
  ];
  for (const jdText of keep) assert.equal(detectFaithAttestation({ title: SF, jdText }), "", jdText);
});
