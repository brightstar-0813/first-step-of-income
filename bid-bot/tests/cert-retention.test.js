import test from "node:test";
import assert from "node:assert/strict";

import {
  applyCertificationsForOutput,
  certificationsForOutput,
  certificationsFromSourceText,
  countCertifications,
  extractMasterCertifications,
  mergeMissingCertifications
} from "../resume-text.js";
import { enforceMasterCertifications } from "../ai-answers.js";
import { resumeJsonToHtml } from "../templates/index.js";
import { builtinPeople, needAnyPerson } from "./helpers/local-people.js";

// Invented people and certification lists; real masters are only read generically below.
const SOURCE = `Morgan Blake Quinn Ellison
Senior Salesforce Developer

Certifications
- AWS Data Analytics Specialty — Amazon Web Services (AWS)
- SnowPro Core Certification — Snowflake
- AWS Solutions Architect Associate — Amazon Web Services (AWS)
- AWS Cloud Practitioner — Amazon Web Services (AWS)
- Datorama Certified Consultant — Datorama, a Salesforce company
- Terraform Associate — HashiCorp
- Domo Certified Consultant — Domo
`;

const SYNTHETIC_DE_MASTER = `Riley Hart
Senior Data Engineer

EXPERIENCE
Acme Data — Senior Data Engineer | 2019 - Present

EDUCATION
Example State University | BS, Computer Science | 2010 - 2014

CERTIFICATIONS
- Amazon Web Services Data Analytics Specialty – Amazon Web Services (AWS)
- SnowPro Core Certification – Snowflake
- Google Cloud Professional Data Engineer – Google Cloud
- Databricks Certified Data Engineer Associate – Databricks
- Datorama Certified Consultant – Datorama, a Salesforce Company
- Apache Airflow Fundamentals – Astronomer
- Domo Certified Consultant – Domo
- Teaching Certificate – Northfield Teachers College
`;

const masterCerts = (person) => extractMasterCertifications(person.masterResume || "");
const hasCertSection = (person) => masterCerts(person).hasSection;
const hasTwoPlusCerts = (person) => certificationsFromSourceText(person.masterResume || "").length >= 2;

test("certificationsFromSourceText reads every line under the Certifications heading", () => {
  const certs = certificationsFromSourceText(SOURCE);
  assert.equal(certs.length, 7);
  assert.match(certs[4], /^Datorama Certified Consultant/);
  assert.match(certs[6], /^Domo Certified Consultant/);
});

test("certificationsFromSourceText is empty without a certifications section", () => {
  assert.deepEqual(certificationsFromSourceText("Jane Doe\nSummary\nBuilds things."), []);
  assert.deepEqual(certificationsFromSourceText(""), []);
});

test("a draft that kept only two certifications gets the other five back", () => {
  const sourceCerts = certificationsFromSourceText(SOURCE);
  const draft = {
    name: "Morgan Blake Quinn Ellison",
    certifications: ["Datorama Certified Consultant", "Domo Certified Consultant"]
  };
  const merged = mergeMissingCertifications(draft, sourceCerts);
  assert.equal(merged.data.certifications.length, 7);
  assert.equal(merged.added.length, 5);
  // The two the model kept are not duplicated.
  assert.equal(
    merged.data.certifications.filter((c) => /Datorama Certified Consultant/.test(c)).length,
    1
  );
  assert.ok(merged.data.certifications.some((c) => /Amazon Web Services/.test(c)));
});

test("nothing is added when the draft already has every source certification", () => {
  const sourceCerts = certificationsFromSourceText(SOURCE);
  const draft = { certifications: [...sourceCerts] };
  const merged = mergeMissingCertifications(draft, sourceCerts);
  assert.deepEqual(merged.added, []);
  assert.equal(merged.data, draft);
});

test("name matching: a shortened label does not hide a different certification", () => {
  const merged = mergeMissingCertifications(
    { certifications: ["AWS"] },
    ["AWS Certified Cloud Practitioner — Amazon Web Services (AWS)"]
  );
  assert.equal(merged.added.length, 1);
  assert.equal(merged.data.certifications.length, 2);
});

test("object-shaped certifications from the model are matched by name", () => {
  const merged = mergeMissingCertifications(
    { certifications: [{ name: "Domo Certified Consultant" }] },
    ["Domo Certified Consultant — Domo", "SnowPro Core Certification — Snowflake"]
  );
  assert.equal(merged.added.length, 1);
  assert.equal(merged.added[0], "SnowPro Core Certification — Snowflake");
});

test("a draft without a certifications field receives the source list", () => {
  const merged = mergeMissingCertifications({ name: "X" }, ["SnowPro Core Certification — Snowflake"]);
  assert.deepEqual(merged.data.certifications, ["SnowPro Core Certification — Snowflake"]);
});

test("None. masters never yield a literal None certification", () => {
  const extracted = extractMasterCertifications("Name\nCERTIFICATIONS\nNone.\n");
  assert.equal(extracted.hasSection, true);
  assert.equal(extracted.explicitEmpty, true);
  assert.deepEqual(extracted.certifications, []);
  assert.deepEqual(certificationsFromSourceText("Name\nCERTIFICATIONS\nNone.\n"), []);
});

test("a no-other-certs disclaimer is not glued onto the SCA bullet", () => {
  const master = `Jordan
CERTIFICATIONS
- Salesforce Certified Administrator (SCA)
No developer-track, architect-track, or consultant-track Salesforce certification.
`;
  const certs = certificationsFromSourceText(master);
  assert.deepEqual(certs, ["Salesforce Certified Administrator (SCA)"]);
});

test("Platform Developer I does not suppress Platform Developer II", () => {
  const merged = mergeMissingCertifications(
    { certifications: ["Salesforce Certified Platform Developer I"] },
    [
      "Salesforce Certified Platform Developer I",
      "Salesforce Certified Platform Developer II"
    ]
  );
  assert.equal(merged.added.length, 1);
  assert.match(merged.added[0], /Developer II/);
});

test("every built-in master certification list is locked against invented certs", needAnyPerson(hasCertSection, "person with a CERTIFICATIONS section"), () => {
  for (const person of builtinPeople(hasCertSection)) {
    const master = person.masterResume;
    const { certifications, explicitEmpty } = masterCerts(person);
    const out = enforceMasterCertifications({ name: "X", certifications: ["Made Up", "AWS Solutions Architect"] }, master);
    if (explicitEmpty) {
      // Explicit "None." clears invented certs.
      assert.deepEqual(out.certifications, [], person.id);
      continue;
    }
    assert.equal(out.certifications.length, certifications.length, person.id);
    assert.ok(!out.certifications.includes("Made Up"), person.id);
    const fromSource = certificationsFromSourceText(master);
    assert.equal(fromSource.length, certifications.length, person.id);
    const locked = enforceMasterCertifications({ certifications: ["Domo Certified Consultant"] }, master);
    assert.equal(locked.certifications.length, fromSource.length, person.id);
  }
});

test("every built-in master certification list survives truncation and the print lock", needAnyPerson(hasTwoPlusCerts, "person with two or more certifications"), () => {
  for (const person of builtinPeople(hasTwoPlusCerts)) {
    const master = person.masterResume;
    const all = certificationsFromSourceText(master);
    const truncated = all.slice(-2);
    const out = certificationsForOutput({ name: "X", certifications: truncated }, { masterText: master });
    assert.equal(out.certifications.length, all.length, person.id);
    const result = applyCertificationsForOutput({ name: "X", certifications: truncated }, { masterText: master });
    assert.equal(result.before, 2, person.id);
    assert.equal(result.after, all.length, person.id);
    assert.equal(result.masterCount, all.length, person.id);
    assert.match(result.note, new RegExp(`locked ${all.length} certifications from master`), person.id);
  }
});

test("a synthetic DE master keeps every credential including a Teaching Certificate", () => {
  const certs = certificationsFromSourceText(SYNTHETIC_DE_MASTER);
  assert.equal(certs.length, 8);
  assert.ok(certs.some((c) => /SnowPro/i.test(c)));
  assert.ok(certs.some((c) => /Teaching Certificate/i.test(c)));
  const locked = enforceMasterCertifications({ certifications: ["Domo Certified Consultant"] }, SYNTHETIC_DE_MASTER);
  assert.equal(locked.certifications.length, certs.length);
});

const TRUNCATED_CERTS = ["Datorama Certified Consultant", "Domo Certified Consultant"];

const PASTE_ISSUER_LINES = [
  "Amazon Web Services Data Analytics Specialty – Amazon Web Services (AWS)",
  "SnowPro Core Certification – Snowflake",
  "Google Cloud Professional Data Engineer – Google Cloud",
  "Databricks Certified Data Engineer Associate – Databricks",
  "Datorama Certified Consultant – Datorama, a Salesforce Company",
  "Apache Airflow Fundamentals – Astronomer",
  "Domo Certified Consultant – Domo",
  "Teaching Certificate – Northfield Teachers College"
];

test("print lock restores every certification the model dropped", () => {
  const out = certificationsForOutput(
    { name: "Riley Hart", certifications: TRUNCATED_CERTS },
    { masterText: SYNTHETIC_DE_MASTER }
  );
  assert.equal(out.certifications.length, 8);
  assert.match(out.certifications[0], /Amazon Web Services Data Analytics Specialty/);
  const html = resumeJsonToHtml(out, "ats-modern");
  assert.match(html, /SnowPro/);
  assert.match(html, /Teaching Certificate/);
  assert.match(html, /Astronomer/);
});

test("preserveCertifications keeps pasted issuer lines instead of the master list", () => {
  const pasted = { name: "Riley Hart", certifications: PASTE_ISSUER_LINES };
  const out = certificationsForOutput(pasted, {
    masterText: SYNTHETIC_DE_MASTER,
    preserveCertifications: true
  });
  assert.equal(out, pasted);
  assert.deepEqual(out.certifications, PASTE_ISSUER_LINES);
  const html = resumeJsonToHtml(out, "ats-modern");
  assert.match(html, /Amazon Web Services \(AWS\)/);
  assert.match(html, /Datorama, a Salesforce Company/);
  assert.doesNotMatch(html, /SnowPro Core Certification \(Snowflake\)/);
});

test("applyCertificationsForOutput notes a lock from a truncated model list", () => {
  const result = applyCertificationsForOutput(
    { name: "Riley Hart", certifications: TRUNCATED_CERTS },
    { masterText: SYNTHETIC_DE_MASTER }
  );
  assert.equal(countCertifications(result.data), 8);
  assert.equal(result.before, 2);
  assert.equal(result.after, 8);
  assert.equal(result.masterCount, 8);
  assert.match(result.note, /locked 8 certifications from master/);
});

test("applyCertificationsForOutput preserve note keeps the preview count", () => {
  const result = applyCertificationsForOutput(
    { name: "Riley Hart", certifications: PASTE_ISSUER_LINES },
    { masterText: SYNTHETIC_DE_MASTER, preserveCertifications: true }
  );
  assert.equal(result.after, 8);
  assert.match(result.note, /kept from preview/);
  assert.deepEqual(result.data.certifications, PASTE_ISSUER_LINES);
});
