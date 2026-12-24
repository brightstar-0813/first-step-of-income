import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";
import { isSmsConsentQuestion, smsConsentAnswer } from "../standard-answers.js";
import { shouldExcludeFromAi } from "../autofill-junk.js";
import {
  BUILTIN_PROFILES,
  normalizeSmsConsent,
  personToApplicantInfo,
  resolveSmsConsent
} from "../profiles.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");
const BLOCK_RE = /\/\/ @pure-begin sms-consent[^\n]*\n([\s\S]*?)\/\/ @pure-end sms-consent/;
const m = BLOCK_RE.exec(src);
assert.ok(m, "sms-consent block not found in content/autofill.js");
const sandbox = {};
vm.runInNewContext(`${m[1]}\nthis.isSms = smsConsentQuestion;`, sandbox);

const SMS = [
  "I agree to receive text messages about my application",
  "Do you consent to be contacted via SMS?",
  "Opt in to text alerts",
  "Would you like to receive SMS updates about your application status?",
  "By checking this box you consent to receive text messages from the recruiting team",
  "May we contact you by text message?",
  "SMS consent"
];
const NOT_SMS = [
  "Mobile phone number",
  "Phone",
  "Text",
  "Cover letter text",
  "Do you consent to a background check?",
  "We will send you text messages",
  "Describe the contexts in which you have worked"
];

const builtinIdWith = (value) => BUILTIN_PROFILES.find((p) => normalizeSmsConsent(p.smsConsent) === value)?.id;
const builtinIdWithout = () => BUILTIN_PROFILES.find((p) => !normalizeSmsConsent(p.smsConsent))?.id;
// Needs one local person with SMS consent Yes and one without (people/; absent on a fresh clone).
const needSmsPeople = () => (builtinIdWith("Yes") && builtinIdWithout() ? {} : { skip: "local person data missing: a person with and one without SMS consent" });

test("SMS / text opt-in questions are detected; phone labels and other consents are not", () => {
  for (const q of SMS) assert.equal(isSmsConsentQuestion(q), true, q);
  for (const q of NOT_SMS) assert.equal(isSmsConsentQuestion(q), false, q);
});

test("content/autofill.js uses the same rule (verbatim copy)", () => {
  for (const q of SMS) assert.equal(sandbox.isSms(q), true, q);
  for (const q of NOT_SMS) assert.equal(sandbox.isSms(q), false, q);
  const sa = readFileSync(join(root, "standard-answers.js"), "utf8");
  const sm = BLOCK_RE.exec(sa);
  const squash = (t) => t.replace(/\s+/g, " ").trim();
  assert.equal(squash(m[1]), squash(sm[1]));
});

test("SMS questions never go to AI", () => {
  for (const q of SMS) assert.equal(shouldExcludeFromAi(q, ["Yes", "No"]), true, q);
});

test("resolveSmsConsent: own field → built-in with the same id → No", needSmsPeople(), () => {
  const yesId = builtinIdWith("Yes");
  const otherId = builtinIdWithout();
  assert.ok(yesId, "one built-in profile carries smsConsent Yes");
  assert.ok(otherId, "some built-in profile has no smsConsent");
  // Saved custom copy without the field inherits the built-in value.
  assert.equal(resolveSmsConsent({ id: yesId, name: "Copy" }), "Yes");
  // The person's own field wins over the built-in.
  assert.equal(resolveSmsConsent({ id: yesId, smsConsent: "No" }), "No");
  assert.equal(resolveSmsConsent({ id: otherId, smsConsent: "Yes" }), "Yes");
  // No value anywhere → No.
  assert.equal(resolveSmsConsent({ id: otherId }), "No");
  assert.equal(resolveSmsConsent({ id: "custom-unknown-123" }), "No");
  assert.equal(resolveSmsConsent({}), "No");
  assert.equal(resolveSmsConsent({ id: otherId, smsConsent: "maybe" }), "No");
});

test("applicant info: smsConsent yes only when the resolved value is Yes", needSmsPeople(), () => {
  const yesId = builtinIdWith("Yes");
  const otherId = builtinIdWithout();
  assert.equal(personToApplicantInfo({ id: yesId, name: "A B" }).smsConsent, "yes");
  assert.equal(personToApplicantInfo({ id: otherId, name: "C D" }).smsConsent, "no");
  assert.equal(personToApplicantInfo({ name: "E F" }).smsConsent, "no");
  assert.equal(personToApplicantInfo({ id: yesId, name: "A B", smsConsent: "No" }).smsConsent, "no");
  assert.equal(smsConsentAnswer({ smsConsent: "yes" }), "Yes");
  assert.equal(smsConsentAnswer({ smsConsent: "no" }), "No");
  assert.equal(smsConsentAnswer({}), "No");
});

test("no person id is hard-coded for SMS consent outside profiles.js data", () => {
  const ids = BUILTIN_PROFILES.map((p) => p.id).filter(Boolean);
  const files = [
    "standard-answers.js",
    "autofill-runner.js",
    "autofill-junk.js",
    "content/autofill.js",
    "person-profile-form.js"
  ];
  for (const f of files) {
    const text = readFileSync(join(root, f), "utf8");
    for (const line of text.split("\n")) {
      if (!/sms/i.test(line)) continue;
      for (const id of ids) assert.equal(line.includes(id), false, `${f}: ${line.trim()}`);
    }
  }
});
