import test from "node:test";
import assert from "node:assert/strict";

import {
  isAiMessageLimitText,
  isAiServiceNoticeAnswer,
  isJunkAutofillAnswer,
  isPageScriptAnswer,
  isJunkQuestionLabel,
  isJunkQaRecord,
  isSensitiveProfileQuestion,
  shouldExcludeFromAiAndBank,
  normalizeChoiceAnswerValue,
  cleanAutofillLabelText,
  isBareChoiceOptionLabel,
  isTrackingNoiseLabel,
  isInstructionalFieldLabel,
  isPlaceholderFieldLabel,
  isDomChromeQuestionLabel
} from "../autofill-junk.js";

test("isJunkAutofillAnswer rejects polluted answers", () => {
  assert.equal(isJunkAutofillAnswer(""), true);
  assert.equal(
    isPageScriptAnswer('() => { const key = "oai-epic-native-launch"; sessionStorage.getItem(key); }'),
    true
  );
  assert.equal(
    isJunkAutofillAnswer('() => { const key = "oai-epic-native-launch"; sessionStorage.setItem(key, "1"); }'),
    true
  );
  assert.equal(isJunkAutofillAnswer("Format Paragraph"), true);
  assert.equal(isJunkAutofillAnswer("Choose file"), true);
  assert.equal(isJunkAutofillAnswer("5550100380", { questionLabel: "Why are you interested?" }), true);
  assert.equal(isJunkAutofillAnswer("Yes", { questionLabel: "Are you authorized to work in the US?" }), false);
  assert.equal(
    isJunkAutofillAnswer("a".repeat(600), { questionLabel: "Are you willing to relocate?" }),
    true
  );
});

test("an AI provider's limit or error notice is never an answer", () => {
  const limit = "You've reached our limit of messages per 24 hours. Please try again later.";
  assert.equal(isAiServiceNoticeAnswer(limit), true);
  assert.equal(isAiServiceNoticeAnswer(limit.replace("'", "’")), true);
  assert.equal(
    isAiServiceNoticeAnswer(
      "You’ve hit the Free plan limit for GPT-5. Responses will use another model until your limit resets after 9:14 PM."
    ),
    true
  );
  assert.equal(isAiServiceNoticeAnswer("Too many requests in 1 hour. Try again later."), true);
  assert.equal(
    isAiServiceNoticeAnswer(
      "Something went wrong. If this issue persists please contact us through our help center at help.openai.com."
    ),
    true
  );
  assert.equal(isAiServiceNoticeAnswer("There was an error generating a response"), true);
  assert.equal(
    isAiServiceNoticeAnswer("Our systems are a bit busy at the moment, please try again later."),
    true
  );
  assert.equal(
    isJunkAutofillAnswer(limit, {
      questionLabel: "Is there anything else you would like us to know about you?"
    }),
    true
  );
  assert.equal(isJunkQaRecord({ question: "Apt, Suite, Etc. (If Applicable)", answer: limit }), true);

  assert.equal(isAiMessageLimitText(limit), true);
  assert.equal(isAiMessageLimitText(`Codex error (HTTP 429): ${limit}`), true);
  assert.equal(isAiMessageLimitText("Codex request failed: Too many requests"), true);
  assert.equal(isAiMessageLimitText("Codex request failed: Failed to fetch"), false);
  assert.equal(isAiMessageLimitText("Codex returned an empty answer."), false);

  // Real answers that talk about limits or errors stay answers.
  for (const answer of [
    "Yes",
    "I have reached the Salesforce governor limits topic on most projects and bulkify Apex, cache SOQL results and move heavy work to Queueable jobs to stay under them.",
    "I hit the daily API limit at a client and moved the integration to Platform Events with a retry queue.",
    "Something went wrong in a release once: a Flow looped on update. I rolled it back, added an entry condition and a regression test.",
    "When the callout failed I showed the user a clear message asking them to please try again later."
  ]) {
    assert.equal(isAiServiceNoticeAnswer(answer), false, answer);
    assert.equal(isAiMessageLimitText(answer), false, answer);
  }
});

test("isJunkQuestionLabel rejects upload chrome and profile duplicates", () => {
  assert.equal(isJunkQuestionLabel("First Name*"), true);
  assert.equal(isJunkQuestionLabel("Autofill from resumeUpload your resume here"), true);
  assert.equal(isJunkQuestionLabel("Are you legally authorized to work in the United States?"), false);
  assert.equal(isJunkQuestionLabel("Yes"), true);
  assert.equal(isJunkQuestionLabel("No"), true);
  assert.equal(isJunkQuestionLabel("udff em"), true);
  assert.equal(isJunkQuestionLabel("cd buttonfeatures"), true);
  assert.equal(isJunkQuestionLabel("Search"), true);
  assert.equal(isJunkQuestionLabel("i select a conversation"), true);
  assert.equal(isJunkQuestionLabel('")+"bO=2":o.assign("/mail/olkerror.html?'), true);
  assert.equal(isJunkQuestionLabel("FocusedFocusedOtherOther"), true);
  assert.equal(isJunkQuestionLabel("Why do you want to join CrossCountry Consulting?"), false);
  assert.equal(
    isJunkQuestionLabel(
      "If you require sponsorship or visa-related assistance, please specify your current visa type and any future sponsorship needs."
    ),
    false
  );
  assert.equal(
    isJunkQuestionLabel(
      "We invite applicants to share their demographic background. If you choose to complete this survey, your responses may be used to identify areas of improvement in our hiring process."
    ),
    true
  );
});

test("isInstructionalFieldLabel and isPlaceholderFieldLabel", () => {
  assert.equal(
    isInstructionalFieldLabel(
      "We invite applicants to share their demographic background. If you choose to complete this survey, your responses may be used to identify areas of improvement in our hiring process."
    ),
    true
  );
  assert.equal(isInstructionalFieldLabel("Gender Identity"), false);
  assert.equal(isPlaceholderFieldLabel("Search"), true);
  assert.equal(isPlaceholderFieldLabel("Preferred First Name"), false);
  assert.equal(isPlaceholderFieldLabel("type your response"), true);
  assert.equal(
    isPlaceholderFieldLabel(
      "type your response cards bc082198 a9ec 4793 8a9f bd338042f3d field0"
    ),
    true
  );
  assert.equal(isPlaceholderFieldLabel("Choose your start date"), false);
});

test("isDomChromeQuestionLabel rejects widget ids scraped as questions", () => {
  assert.equal(
    isDomChromeQuestionLabel(
      "type your response cards bc082198 a9ec 4793 8a9f bd338042f3d field0"
    ),
    true
  );
  assert.equal(isDomChromeQuestionLabel("cards bc082198 a9ec 4793 8a9f bd338042f3d field0"), true);
  assert.equal(
    isJunkQuestionLabel(
      "type your response cards bc082198 a9ec 4793 8a9f bd338042f3d field0"
    ),
    true
  );
  assert.equal(
    isJunkQuestionLabel("Have you developed integrations between Salesforce and REST APIs?"),
    false
  );
});

test("cleanAutofillLabelText strips char counters", () => {
  assert.equal(
    cleanAutofillLabelText("* 2/1000 How many years of experience do you have with Apex?"),
    "How many years of experience do you have with Apex?"
  );
  assert.equal(cleanAutofillLabelText("1/1000 years"), "years");
});

test("isBareChoiceOptionLabel and isTrackingNoiseLabel", () => {
  assert.equal(isBareChoiceOptionLabel("Yes"), true);
  assert.equal(isBareChoiceOptionLabel("Are you authorized?"), false);
  assert.equal(isTrackingNoiseLabel("fbp"), true);
  assert.equal(isTrackingNoiseLabel("audff zp"), true);
  assert.equal(isTrackingNoiseLabel("zip"), false);
  assert.equal(isTrackingNoiseLabel("How many years of Apex experience?"), false);
});

test("isJunkQaRecord combines question and answer checks", () => {
  assert.equal(
    isJunkQaRecord({
      question: "Upload your resume here",
      answer: "5550100380"
    }),
    true
  );
  assert.equal(
    isJunkQaRecord({
      question: "Desired Salary",
      answer: "150000"
    }),
    false
  );
});

test("isSensitiveProfileQuestion flags identity fields", () => {
  assert.equal(isSensitiveProfileQuestion("Email Address"), true);
  assert.equal(isSensitiveProfileQuestion("Why do you want this role?"), false);
});

test("shouldExcludeFromAiAndBank blocks identity from AI/bank fiction", () => {
  assert.equal(shouldExcludeFromAiAndBank("First Name"), true);
  assert.equal(shouldExcludeFromAiAndBank("Phone Number"), true);
  assert.equal(shouldExcludeFromAiAndBank("Mobile"), true);
  assert.equal(shouldExcludeFromAiAndBank("How many years of Apex experience?"), false);
});

test("normalizeChoiceAnswerValue canonicalizes yes/no", () => {
  assert.equal(normalizeChoiceAnswerValue("y"), "Yes");
  assert.equal(normalizeChoiceAnswerValue("false"), "No");
  assert.equal(normalizeChoiceAnswerValue("Maybe"), "Maybe");
});

test("EEO choice options keep a question off AI / bank even when the label lost its keyword (Breezy 2026-11-29)", () => {
  assert.equal(shouldExcludeFromAiAndBank("How do you identify?", ["Male", "Female", "I don't wish to answer"]), true);
  assert.equal(
    shouldExcludeFromAiAndBank("Which best describes you?", [
      "Asian",
      "Black or African American",
      "Two or More Races",
      "I don't wish to answer"
    ]),
    true
  );
  assert.equal(shouldExcludeFromAiAndBank("Status", ["I am not a protected veteran", "I identify as a protected veteran"]), true);
  // Ordinary screening choices stay eligible.
  assert.equal(shouldExcludeFromAiAndBank("Are you comfortable with on-call?", ["Yes", "No"]), false);
  assert.equal(shouldExcludeFromAiAndBank("Preferred shift", ["Morning", "Evening", "Prefer not to say"]), false);
  assert.equal(shouldExcludeFromAiAndBank("Why this role?"), false);
});
