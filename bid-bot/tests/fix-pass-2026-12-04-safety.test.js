/**
 * Autofill safety pass 2026-12-04: Gusto work eligibility + "Add note" boxes, Lever URL /
 * social / referral fields and Yes/No checkbox pairs, company-culture quiz questions, Address
 * Line 2 copies, Deloitte Country reset, Oracle resume in the cover-letter slot.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

import { workEligibilityAnswer, workEligibilityKind } from "../standard-answers.js";
import {
  isCompanyCultureQuizQuestion,
  isMotivationQuestion,
  isUrlSocialOrReferralQuestion,
  shouldExcludeFromAi,
  shouldExcludeFromAiAndBank
} from "../autofill-junk.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8").replace(/\r\n/g, "\n");
const runnerSrc = readFileSync(join(root, "autofill-runner.js"), "utf8").replace(/\r\n/g, "\n");

function block(name) {
  const re = new RegExp(`// @pure-begin ${name}[^\\n]*\\n([\\s\\S]*?)// @pure-end ${name}`);
  const m = re.exec(src);
  assert.ok(m, `${name} block not found in content/autofill.js`);
  return m[1];
}

const hints = {};
vm.runInNewContext(
  `${block("field-safety-hints")}
   Object.assign(out, { isNoteBoxHint, addressLineTwoHint, sameStreetText, isUrlSocialOrReferralHint,
     isReferralPersonOrLinkLabel, yesNoPairBoxShouldCheck, selectKeepsCurrentChoice });`,
  { out: hints }
);

const auth = {};
vm.runInNewContext(
  `${block("auth-without-sponsorship")}
   Object.assign(out, { isAuthorizedWithoutSponsorship, asksSponsorshipNotCitizenship });`,
  { out: auth }
);

const usCitizen = { citizenship: "US Citizen", country: "United States", state: "VA", city: "Ashburn" };

test("work eligibility: sponsorship / authorized / working from within the US are profile facts", () => {
  const sponsor = "Will you now or in the future require sponsorship for employment visa status (e.g., H-1B visa status)?";
  assert.equal(workEligibilityKind(sponsor), "sponsorship");
  assert.equal(workEligibilityKind("Are you legally authorized to work in the United States?"), "authorized");
  assert.equal(workEligibilityKind("Are you authorized to work in the US without sponsorship?"), "authorized");
  assert.equal(workEligibilityKind("Will you be working from within the U.S. if hired?"), "us_location");
  assert.equal(workEligibilityKind("Add note"), "");
  assert.equal(workEligibilityKind("If yes, please explain your visa status"), "");
  assert.equal(workEligibilityKind("Are you willing to relocate outside the United States?"), "");

  // US citizen: sponsorship No, authorized Yes, working from the US Yes.
  assert.equal(workEligibilityAnswer("sponsorship", usCitizen), "No");
  assert.equal(workEligibilityAnswer("authorized", usCitizen), "Yes");
  assert.equal(workEligibilityAnswer("us_location", usCitizen), "Yes");
  // Explicit profile values win.
  assert.equal(workEligibilityAnswer("sponsorship", { needsSponsorship: "yes" }), "Yes");
  assert.equal(workEligibilityAnswer("sponsorship", { ...usCitizen, needsSponsorship: "no" }), "No");
  // Nothing in the profile: no answer (the row pauses, never a guess).
  assert.equal(workEligibilityAnswer("sponsorship", {}), "");
  assert.equal(workEligibilityAnswer("authorized", {}), "");
  assert.equal(workEligibilityAnswer("us_location", { country: "Canada", state: "ON" }), "");
  assert.equal(workEligibilityAnswer("us_location", { country: "United States" }), "");
});

test("work eligibility never goes to the Q&A bank or AI; the runner answers choices from the profile", () => {
  for (const label of [
    "Will you now or in the future require sponsorship?",
    "Are you legally authorized to work in the United States?",
    "Will you be working from within the U.S. if hired?"
  ]) {
    assert.equal(shouldExcludeFromAiAndBank(label), true, label);
    assert.equal(shouldExcludeFromAi(label), true, label);
  }
  assert.match(runnerSrc, /const eligibilityKind = workEligibilityKind\(q\.label\);/);
  assert.match(runnerSrc, /workEligibilityAnswer\(eligibilityKind, applicantInfo\)/);
  // The eligibility rule runs before the bank / extras lookup.
  assert.ok(
    runnerSrc.indexOf("workEligibilityKind(q.label)") < runnerSrc.indexOf("findQaMatches(profileId, q.label"),
    "eligibility rule must run before the bank"
  );
});

test("sponsorship question that mentions citizen routes to needsSponsorship, not citizenship", () => {
  const p = "will you now or in the future require sponsorship for employment visa status us citizens and permanent residents select no";
  assert.equal(auth.asksSponsorshipNotCitizenship(p), true);
  assert.equal(auth.asksSponsorshipNotCitizenship("are you a us citizen or do you require sponsorship"), false);
  assert.equal(auth.asksSponsorshipNotCitizenship("are you authorized to work without sponsorship"), false);
  assert.equal(auth.asksSponsorshipNotCitizenship("are you a us citizen"), false);
  assert.match(src, /if \(asksSponsorshipNotCitizenship\(primary\)\) return "needsSponsorship";/);
  assert.match(src, /key === "citizenship" && asksSponsorshipNotCitizenship\(primary\)/);
});

test("Gusto 'Add note' boxes are note boxes; real questions are not", () => {
  for (const t of ["Add note", "Add a note", "+ Add note", "Notes", "Comments (optional)", "Additional comments", "question_12_note"]) {
    assert.equal(hints.isNoteBoxHint(t), true, t);
  }
  for (const t of ["Will you be working from within the U.S. if hired?", "Why do you want to work here?", "Cover letter", "Notice period"]) {
    assert.equal(hints.isNoteBoxHint(t), false, t);
  }
  // The main loop, the text-question collector and the textarea Yes/No path all skip them.
  assert.match(src, /if \(isNoteBoxControl\(el\)\) continue;/);
  assert.match(src, /if \(isNoteBoxControl\(el\) \|\| isAddressLineTwoControl\(el\)\) continue;/);
  assert.match(src, /looksLikeCombobox\(el\) \|\| isNoteBoxControl\(el\)\s*\n\s*\? ""/);
});

test("URL / social / referral fields never take AI or bank free text", () => {
  for (const t of ["Twitter URL", "GitHub URL", "Portfolio", "Other website", "Referral Name or URL", "Who referred you?", "If referred, employee name"]) {
    assert.equal(isUrlSocialOrReferralQuestion(t), true, t);
    assert.equal(hints.isUrlSocialOrReferralHint(t), true, t);
    assert.equal(shouldExcludeFromAiAndBank(t), true, t);
  }
  assert.equal(hints.isUrlSocialOrReferralHint("urls[Twitter]"), true);
  for (const t of ["Why do you want to join us?", "Describe a project you are proud of", "Years of Python experience"]) {
    assert.equal(isUrlSocialOrReferralQuestion(t), false, t);
    assert.equal(hints.isUrlSocialOrReferralHint(t), false, t);
  }
  // A referral CHOICE question keeps its normal path (bank / standard answers).
  assert.equal(shouldExcludeFromAiAndBank("Were you referred by a current employee?", ["Yes", "No"]), false);
  assert.match(src, /ownFieldHints\(el\)\.some\(isUrlSocialOrReferralHint\)/);
});

test("'Referral Name or URL' is not the how-did-you-hear source field", () => {
  assert.equal(hints.isReferralPersonOrLinkLabel("referral name or url"), true);
  assert.equal(hints.isReferralPersonOrLinkLabel("who referred you"), true);
  assert.equal(hints.isReferralPersonOrLinkLabel("referral source"), false);
  assert.equal(hints.isReferralPersonOrLinkLabel("how did you hear about us if referral please list name"), false);
  assert.equal(hints.isReferralPersonOrLinkLabel("how did you hear about us"), false);
  assert.match(src, /key === "howDidYouHear" && isReferralPersonOrLinkLabel\(primary\)/);
});

test("Yes / No checkbox pair ticks only the box that is the answer", () => {
  assert.equal(hints.yesNoPairBoxShouldCheck(["Yes"], true), true);
  assert.equal(hints.yesNoPairBoxShouldCheck(["No"], true), false);
  assert.equal(hints.yesNoPairBoxShouldCheck(["Yes"], false), false);
  assert.equal(hints.yesNoPairBoxShouldCheck(["No"], false), true);
  assert.equal(hints.yesNoPairBoxShouldCheck(["", "", "no"], false), true);
  // A single consent box keeps the old rule (null → wantYes).
  assert.equal(hints.yesNoPairBoxShouldCheck(["I agree to the privacy policy", "", "on"], true), null);
  assert.match(src, /const shouldCheck = pairPick !== null/);
});

test("company-culture quiz questions are never AI / bank answered", () => {
  for (const t of ["How many core values do we have?", "Which of our values resonates most with you?", "Which of our leadership principles do you relate to?"]) {
    assert.equal(isCompanyCultureQuizQuestion(t), true, t);
    assert.equal(shouldExcludeFromAi(t), true, t);
    assert.equal(shouldExcludeFromAiAndBank(t), true, t);
  }
  for (const t of ["Why do you want to work at Acme?", "What does our mission mean to you?", "What do you value in a team?"]) {
    assert.equal(isCompanyCultureQuizQuestion(t), false, t);
  }
  assert.equal(isMotivationQuestion("Why do you want to work at Acme?"), true);
});

test("Address Line 2 never gets a copy of Line 1", () => {
  for (const t of ["Address Line 2", "address2", "addressLine2", "Apt, suite, unit (optional)", "address-line2", "street_2"]) {
    assert.equal(hints.addressLineTwoHint(t), true, t);
  }
  for (const t of ["Address Line 1", "Street address", "Street address, apt or suite", "City", "Address"]) {
    assert.equal(hints.addressLineTwoHint(t), false, t);
  }
  assert.equal(hints.sameStreetText("123 Main St.", "123 main st"), true);
  assert.equal(hints.sameStreetText("Apt 4", "123 Main St"), false);
  assert.equal(hints.sameStreetText("", ""), false);
  assert.match(src, /key === "addressLine1" && isAddressLineTwoControl\(el\)/);
  assert.match(src, /key === "addressLine2" && sameStreetText\(value, resolveApplicantValue\(applicantInfo, "addressLine1"\)\)/);
});

test("fillSelect never picks the prompt row and leaves a fitting choice alone", () => {
  assert.equal(hints.selectKeepsCurrentChoice({ currentEmpty: false, matchEmpty: true, sameOption: false }), true);
  assert.equal(hints.selectKeepsCurrentChoice({ currentEmpty: true, matchEmpty: true, sameOption: false }), true);
  assert.equal(hints.selectKeepsCurrentChoice({ currentEmpty: false, matchEmpty: false, sameOption: true }), true);
  assert.equal(hints.selectKeepsCurrentChoice({ currentEmpty: true, matchEmpty: false, sameOption: false }), false);
  assert.equal(hints.selectKeepsCurrentChoice({ currentEmpty: false, matchEmpty: false, sameOption: false }), false);
  const fillSelect = src.slice(src.indexOf("function fillSelect(select, value, key = null)"));
  assert.ok(
    fillSelect.indexOf("selectKeepsCurrentChoice(") < fillSelect.indexOf("select.value = match.value"),
    "guard must run before the value is set"
  );
});

test("upload kind: a wrapper around several file inputs uses the heading right before the input", () => {
  const classify = src.slice(src.indexOf("function classifyFileInput(el)"));
  assert.ok(
    classify.indexOf("sharesUploadWrapper(node)") < classify.indexOf("node.querySelector?.("),
    "shared-wrapper check must run before the first-heading lookup"
  );
  assert.match(src, /function uploadKindFromNearestHeadingBefore\(wrapper, el\)/);
});
