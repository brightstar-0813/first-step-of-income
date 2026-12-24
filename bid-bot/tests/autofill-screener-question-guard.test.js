import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

// Indeed screeners 2026-12-03: education entries filled question-shaped labels
// ("Bachelor's degree + 5 years … Salesforce development?") and "US citizen?" textareas stayed empty.

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");
const m = /\/\/ @pure-begin screener-question-guard[^\n]*\n([\s\S]*?)\/\/ @pure-end screener-question-guard/.exec(src);
assert.ok(m, "screener-question-guard block not found in content/autofill.js");

const sandbox = {};
vm.runInNewContext(
  `${m[1]}
this.isScreenerQuestionLabel = isScreenerQuestionLabel;
this.isScreenerQuestionNorm = isScreenerQuestionNorm;
this.freeTextYesNoAnswer = freeTextYesNoAnswer;
this.HISTORY_ENTRY_TEXT_KINDS = HISTORY_ENTRY_TEXT_KINDS;
this.EDUCATION_ENTRY_KEYS = EDUCATION_ENTRY_KEYS;`,
  sandbox
);
const { isScreenerQuestionLabel, isScreenerQuestionNorm, freeTextYesNoAnswer } = sandbox;

test("question-shaped labels are screeners, not education entry fields", () => {
  for (const label of [
    "Bachelor's degree + 5 years of Salesforce development?",
    "Do you have a Bachelor's degree in Computer Science?",
    "Are you a US citizen? *",
    "Have you completed the following level of education: Bachelor's degree",
    "Will you be able to reliably commute?",
    "Can you obtain a DHS Public Trust? (required)",
    "Does your degree include coursework in statistics",
    "How many years of experience do you have with Apex",
    "Degree and 3 years of related experience"
  ]) {
    assert.equal(isScreenerQuestionLabel(label), true, label);
  }
});

test("real entry field labels stay entry fields", () => {
  for (const label of [
    "Degree",
    "School name *",
    "Field of study",
    "Highest degree earned",
    "Years attended",
    "Company",
    "Job title (required)",
    ""
  ]) {
    assert.equal(isScreenerQuestionLabel(label), false, label);
  }
});

test("normalized labels (punctuation already stripped) are checked without the '?'", () => {
  assert.equal(isScreenerQuestionNorm("do you have a bachelor s degree"), true);
  assert.equal(isScreenerQuestionNorm("bachelor s degree 5 years salesforce development"), true);
  assert.equal(isScreenerQuestionNorm("highest degree"), false);
  assert.equal(isScreenerQuestionNorm("years of attendance"), false);
});

test("education keys and entry kinds that the guard covers", () => {
  assert.deepEqual([...sandbox.EDUCATION_ENTRY_KEYS].sort(), ["fieldOfStudy", "highestDegree", "schoolName"]);
  assert.ok(sandbox.HISTORY_ENTRY_TEXT_KINDS.has("degree"));
  assert.ok(sandbox.HISTORY_ENTRY_TEXT_KINDS.has("school"));
});

test("free-text US citizen question gets the profile's own Yes / No", () => {
  assert.equal(freeTextYesNoAnswer("citizenship", "us_citizen", "Are you a US citizen?"), "Yes");
  assert.equal(freeTextYesNoAnswer("citizenship", "U.S. Citizen", "Are you a U.S. citizen?"), "Yes");
  assert.equal(freeTextYesNoAnswer("citizenship", "Yes", "Are you a United States citizen?"), "Yes");
  assert.equal(freeTextYesNoAnswer("citizenship", "Permanent Resident", "Are you a US citizen?"), "No");
  assert.equal(freeTextYesNoAnswer("citizenship", "H-1B visa", "Are you a US citizen?"), "No");
  assert.equal(freeTextYesNoAnswer("citizenship", "Not a citizen", "Are you a US citizen?"), "No");
});

test("no clear profile answer or not a yes/no question → leave empty (never invent)", () => {
  assert.equal(freeTextYesNoAnswer("citizenship", "", "Are you a US citizen?"), "");
  assert.equal(freeTextYesNoAnswer("citizenship", "Prefer not to say", "Are you a US citizen?"), "");
  assert.equal(freeTextYesNoAnswer("citizenship", "us_citizen", "Citizenship"), "");
  assert.equal(freeTextYesNoAnswer("citizenship", "us_citizen", "Can you obtain a DHS Public Trust?"), "");
  assert.equal(freeTextYesNoAnswer("requireSponsorship", "No", "Will you require visa sponsorship?"), "No");
  assert.equal(freeTextYesNoAnswer("requireSponsorship", "maybe later", "Will you require sponsorship?"), "");
});

test("history classifier and key matcher use the guard", () => {
  assert.ok(/function classifyHistoryField\(el, sectionKind\)[\s\S]{0,600}isScreenerQuestionLabel\(/.test(src));
  assert.ok(/EDUCATION_ENTRY_KEYS\.has\(key\) && isScreenerQuestionNorm\(primary\)/.test(src));
  assert.ok((src.match(/freeTextYesNoAnswer\(/g) || []).length >= 2, "fillControl types the yes/no answer");
});
