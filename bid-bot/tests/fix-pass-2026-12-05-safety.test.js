/**
 * Autofill safety pass 2026-12-05: placeholder answers, start date, Skills tag input (Paylocity);
 * carrier field, "how many years" counts, travel, state residence (Lever); EEO chips / pills
 * (Oracle HCM, Ashby); phone mirror + placeholder gap label (Ashby); education entries in
 * screeners (Indeed); never a decline-type EEO answer.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

import {
  isStartDateQuestion,
  startDateAnswer,
  stateResidenceAnswer,
  stateResidenceStates
} from "../standard-answers.js";
import {
  isEducationEntryText,
  isJunkAutofillAnswer,
  isPlaceholderAnswerText,
  isSkillTokenList,
  isSkillsTagQuestion,
  isYearsCountAnswer,
  isYearsCountQuestion,
  shouldExcludeFromAi
} from "../autofill-junk.js";
import { personToApplicantInfo } from "../profiles.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8").replace(/\r\n/g, "\n");
const runnerSrc = readFileSync(join(root, "autofill-runner.js"), "utf8").replace(/\r\n/g, "\n");

function block(name) {
  const re = new RegExp(`// @pure-begin ${name}[^\\n]*\\n([\\s\\S]*?)// @pure-end ${name}`);
  const m = re.exec(src);
  assert.ok(m, `${name} block not found in content/autofill.js`);
  return m[1];
}

const sanity = {};
vm.runInNewContext(
  `${block("fill-value-sanity")}
   Object.assign(out, { selectMirrorAppliesTo, valueEchoesPlaceholder, isPhoneCarrierLabel, isPlaceholderValueText });`,
  { out: sanity }
);

const eeo = {};
vm.runInNewContext(`${block("eeo-guard")}\nObject.assign(out, { isEeoDeclineText, isEeoDeclineToken });`, { out: eeo });

test("placeholder answers are junk everywhere; N/A stays a real answer", () => {
  for (const t of ["To Be Confirmed", "To be determined.", "TBD", "Not provided", "Not specified", "[Your answer]", "<insert date>", "Unknown"]) {
    assert.equal(isPlaceholderAnswerText(t), true, t);
    assert.equal(isJunkAutofillAnswer(t, { questionLabel: "Earliest start date" }), true, t);
    assert.equal(sanity.isPlaceholderValueText(t), true, t);
  }
  for (const t of ["N/A", "Yes", "12/05/2026", "Immediately", "Java, Python"]) {
    assert.equal(isPlaceholderAnswerText(t), false, t);
    assert.equal(sanity.isPlaceholderValueText(t), false, t);
  }
  // The content script refuses to type them and ignores them as profile values.
  assert.match(src, /if \(isPlaceholderValueText\(value\)\) return false;/);
  assert.match(src, /!isPlaceholderValueText\(direct\)\) return String\(direct\)\.trim\(\);/);
});

test("start date: standard answer immediately (today / the ASAP option), never AI", () => {
  for (const q of ["Earliest start date", "Date Available", "When can you start?", "Available Start Date*", "How soon could you start?"]) {
    assert.equal(isStartDateQuestion(q), true, q);
    assert.equal(shouldExcludeFromAi(q), true, q);
  }
  for (const q of ["End date", "Graduation date", "If you need a notice period, explain", "Which shift can you start on?"]) {
    assert.equal(isStartDateQuestion(q), false, q);
  }
  assert.equal(startDateAnswer([], new Date(2026, 11, 5)), "12/05/2026");
  assert.equal(startDateAnswer(["2 weeks", "Immediately", "1 month"]), "Immediately");
  assert.equal(startDateAnswer(["2 weeks", "1 month"]), "");
  assert.match(runnerSrc, /if \(isStartDateQuestion\(q\.label\)\) \{[\s\S]{0,300}startDateAnswer\(/);
  assert.match(src, /earliestStartDate: \[\n\s+"start date",\n\s+"earliest start",\n\s+"date available"/);
});

test("Skills tag input: short skill tokens or nothing", () => {
  assert.equal(isSkillsTagQuestion("Skills"), true);
  assert.equal(isSkillsTagQuestion("Key Skills*"), true);
  assert.equal(isSkillsTagQuestion("Describe your skills with Kubernetes"), false);
  assert.equal(isSkillTokenList("Java, Python, AWS Lambda"), true);
  assert.equal(isSkillTokenList("I have strong skills in Java. I also know Python."), false);
  assert.equal(isJunkAutofillAnswer("Java, Python, AWS", { questionLabel: "Skills" }), false);
  assert.equal(
    isJunkAutofillAnswer("Experienced engineer with a strong record of delivering cloud platforms at scale for many teams", {
      questionLabel: "Skills"
    }),
    true
  );
});

test("how-many-years fields take a count or stay empty", () => {
  assert.equal(isYearsCountQuestion("How many years have you held your AWS certification?"), true);
  assert.equal(isYearsCountQuestion("Are you over 18 years of age?"), false);
  for (const a of ["5", "5+", "3 - 5 years", "10 yrs", "None", "Less than 1 year", "5 years of experience", "Five"]) {
    assert.equal(isYearsCountAnswer(a), true, a);
  }
  for (const a of ["Yes", "I hold the AWS Solutions Architect certification", "Since 2019"]) {
    assert.equal(isYearsCountAnswer(a), false, a);
    assert.equal(isJunkAutofillAnswer(a, { questionLabel: "How many years have you been certified?" }), true, a);
  }
  // A certification sentence is no answer to a count question.
  assert.match(runnerSrc, /if \(certAnswer && !isJunkAutofillAnswer\(certAnswer, \{ questionLabel: q\.label \}\)\)/);
});

test("education entries never answer yes/no or years screeners", () => {
  assert.equal(isEducationEntryText("Bachelor of Science in Computer Science, State University"), true);
  assert.equal(isEducationEntryText("Master's degree in Information Systems"), true);
  assert.equal(isEducationEntryText("Yes, I have 5 years of experience"), false);
  const edu = "Bachelor of Science in Computer Science";
  assert.equal(isJunkAutofillAnswer(edu, { questionLabel: "Do you have experience with Kubernetes?" }), true);
  assert.equal(isJunkAutofillAnswer(edu, { questionLabel: "How many years of Python experience do you have?" }), true);
  assert.equal(isJunkAutofillAnswer(edu, { questionLabel: "Highest degree and field of study" }), false);
});

test("state residence: Yes / No from the profile's state, never AI", () => {
  const va = { state: "VA", city: "Ashburn", country: "United States" };
  const ny = { state: "New York", city: "Albany", country: "United States" };
  assert.deepEqual(stateResidenceStates("Do you reside in New York?"), ["NY"]);
  assert.deepEqual(stateResidenceStates("Do you live in West Virginia?"), ["WV"]);
  assert.deepEqual(stateResidenceStates("Are you willing to relocate to New York?"), []);
  assert.deepEqual(stateResidenceStates("Do you live in the United States?"), []);
  assert.equal(stateResidenceAnswer("Do you reside in New York?", va), "No");
  assert.equal(stateResidenceAnswer("Do you reside in New York?", ny), "Yes");
  assert.equal(stateResidenceAnswer("Do you currently reside in the state of Virginia?", va), "Yes");
  assert.equal(stateResidenceAnswer("Do you live in West Virginia?", va), "No");
  assert.equal(stateResidenceAnswer("Do you reside in New York City?", ny), "");
  assert.equal(stateResidenceAnswer("Do you reside in New York?", {}), "");
  assert.equal(shouldExcludeFromAi("Do you reside in New York?"), true);
  assert.match(runnerSrc, /if \(choice && stateResidenceStates\(q\.label\)\.length\)/);
});

test("travel select: the profile's willingToTravel only", () => {
  assert.equal(personToApplicantInfo({ willingToTravel: "Yes" }).willingToTravel, "Yes");
  assert.equal(personToApplicantInfo({}).willingToTravel || "", "");
  assert.match(src, /willingToTravel: \["willing to travel"/);
  assert.match(src, /willingToTravel: \{ yes: \["Yes"\], no: \["No"\] \}/);
});

test("carrier / provider fields never take the phone", () => {
  assert.equal(sanity.isPhoneCarrierLabel("Mobile carrier"), true);
  assert.equal(sanity.isPhoneCarrierLabel("Wireless provider"), true);
  assert.equal(sanity.isPhoneCarrierLabel("Phone number"), false);
  assert.equal(sanity.isPhoneCarrierLabel("I agree to receive texts. Message and data rates from your carrier may apply to every message."), false);
  assert.match(src, /\(key === "phone" \|\| key === "phoneDeviceType"\) && isPhoneCarrierLabel\(primary\)\) continue;/);
  assert.match(src, /function matchApplicantKeyFromControl\(el\) \{\n[^\n]*\n[^\n]*\n\s+if \(isPhoneCarrierLabel\(/);
});

test("Ashby phone: typed inputs never borrow a select mirror; placeholder is no value / no label", () => {
  assert.equal(sanity.selectMirrorAppliesTo({ tag: "INPUT", type: "tel" }), false);
  assert.equal(sanity.selectMirrorAppliesTo({ tag: "INPUT", type: "text" }), false);
  assert.equal(sanity.selectMirrorAppliesTo({ tag: "INPUT", type: "text", role: "combobox" }), true);
  assert.equal(sanity.selectMirrorAppliesTo({ tag: "INPUT", type: "text", selectLike: true }), true);
  assert.equal(sanity.selectMirrorAppliesTo({ tag: "SELECT" }), true);
  assert.equal(sanity.selectMirrorAppliesTo({ tag: "DIV" }), true);
  assert.equal(sanity.valueEchoesPlaceholder("(555) 555-5555", "(555) 555-5555"), true);
  assert.equal(sanity.valueEchoesPlaceholder("(703) 555-0100", "(555) 555-5555"), false);
  assert.equal(sanity.valueEchoesPlaceholder("", ""), false);
  assert.match(src, /!currentValue &&\n\s+selectMirrorAppliesTo\(\{/);
  assert.match(src, /return valueEchoesPlaceholder\(v, el\.getAttribute\?\.\("placeholder"\)\) \? "" : v;/);
  assert.match(src, /const label = gapLabelForControl\(invalid\);/);
  assert.match(src, /const label = gapLabelForControl\(required\);/);
});

test("EEO chips / pills match through the per-key option lists; decline never picked", () => {
  // clickChipValue routes EEO keys through expandValueCandidates + pickOptionIndex.
  assert.match(
    src,
    /if \(key && EEO_FILL_KEYS\.has\(key\)\) \{\n\s+const candidates = expandValueCandidates\(key, want\);\n\s+if \(!candidates\.length\) return false;\n\s+const eeoIdx = pickOptionIndex\(labels, candidates, key\);/
  );
  for (const t of ["I decline to self-identify", "Prefer not to say", "I don't wish to answer", "Choose not to disclose"]) {
    assert.equal(eeo.isEeoDeclineText(t), true, t);
  }
  for (const t of ["Asian", "Male", "I am not a protected veteran", "No, I do not have a disability"]) {
    assert.equal(eeo.isEeoDeclineText(t), false, t);
  }
  assert.equal(eeo.isEeoDeclineToken("prefer_not"), true);
  assert.equal(eeo.isEeoDeclineToken("asian"), false);
  // fillControl / option matching keep refusing decline options for EEO keys.
  assert.match(src, /if \(key && EEO_FILL_KEYS\.has\(key\) && isEeoDeclineToken\(value\)\) return false;/);
  assert.match(src, /if \(key && EEO_FILL_KEYS\.has\(key\) && isEeoDeclineText\(optionText\)\) return false;/);
});
