import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";
import {
  isScreeningConsentQuestion,
  screeningConsentKind,
  SCREENING_CONSENT_ANSWER
} from "../standard-answers.js";
import { personToApplicantInfo } from "../profiles.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");
const m = /\/\/ @pure-begin screening-consent[^\n]*\n([\s\S]*?)\/\/ @pure-end screening-consent/.exec(src);
assert.ok(m, "screening-consent block not found in content/autofill.js");
const sandbox = {};
vm.runInNewContext(`${m[1]}\nthis.kind = screeningConsentKind;`, sandbox);

const CONSENT = [
  // Ashby #129 (Fundingo, 2026-11-29) — yes/no buttons, left unanswered, submit bounced.
  ["Are you willing to undergo a background check, in accordance with local law/regulations?", "background"],
  ["Do you consent to a background check?", "background"],
  ["I authorize a criminal background check as a condition of employment", "background"],
  ["Are you willing to submit to a drug screen?", "drug"],
  ["Do you agree to drug testing prior to employment?", "drug"],
  ["This position is subject to a background investigation. Do you agree?", "background"]
];
const NOT_CONSENT = [
  "Have you ever failed a drug test?",
  "Have you ever been denied employment after a background check?",
  "Background check",
  "Describe your background",
  "Years of software/data engineering experience"
];

test("background-check / drug-screen consent questions → standard Yes", () => {
  assert.equal(SCREENING_CONSENT_ANSWER, "Yes");
  for (const [q, kind] of CONSENT) {
    assert.equal(screeningConsentKind(q), kind, q);
    assert.equal(isScreeningConsentQuestion(q), true, q);
  }
});

test("history / bare-label questions are not consent (profile, bank or the user decide)", () => {
  for (const q of NOT_CONSENT) assert.equal(isScreeningConsentQuestion(q), false, q);
});

test("content/autofill.js uses the same rule (Ashby yes/no groups, checkboxes, selects)", () => {
  for (const [q, kind] of CONSENT) assert.equal(sandbox.kind(q), kind, q);
  for (const q of NOT_CONSENT) assert.equal(sandbox.kind(q), "", q);
  // The content copy is the standard-answers block verbatim (re-indented).
  const sa = readFileSync(join(root, "standard-answers.js"), "utf8");
  const sm = /\/\/ @pure-begin screening-consent[^\n]*\n([\s\S]*?)\/\/ @pure-end screening-consent/.exec(sa);
  const squash = (t) => t.replace(/\s+/g, " ").trim();
  assert.equal(squash(m[1]), squash(sm[1]));
});

test("every profile answers consent Yes unless its extras say otherwise", () => {
  const info = personToApplicantInfo({ name: "Jordan Avery" });
  assert.equal(info.backgroundCheckConsent, "yes");
  assert.equal(info.drugTestConsent, "yes");
  const own = personToApplicantInfo({ name: "X Y", autofillExtras: { "drug test": "No" } });
  assert.equal(own.drugTestConsent, "no");
});
