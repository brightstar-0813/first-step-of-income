import assert from "node:assert/strict";
import test from "node:test";
import {
  isAiAnswerSource,
  isYearsOfExperienceQuestion,
  shouldExcludeFromAi,
  shouldExcludeFromAiAndBank
} from "../autofill-junk.js";

// Control rule 5: years of X come from the profile / Q&A bank or stop for review — never AI.
// #130 (ADP WFN, 2026-11-29) "Years of software/data engineering experience" got an inferred 9.
const YEARS = [
  "Years of software/data engineering experience",
  "How many years of Salesforce experience do you have?",
  "How many years of experience do you have with Apex?",
  "Total years of relevant experience",
  "Years of professional experience",
  "Number of years of experience with Marketing Cloud",
  "Experience (in years)",
  "How many years have you worked with Agentforce?"
];
const NOT_YEARS = [
  "Are you at least 18 years of age?",
  "Are you over 18 years old?",
  "Describe your experience with Salesforce CPQ",
  "Why do you want to work here?",
  "Desired salary"
];

test("years-of-experience questions are recognised", () => {
  for (const q of YEARS) assert.equal(isYearsOfExperienceQuestion(q), true, q);
  for (const q of NOT_YEARS) assert.equal(isYearsOfExperienceQuestion(q), false, q);
});

test("years questions never go to AI, but the Q&A bank may still answer them", () => {
  for (const q of YEARS) {
    assert.equal(shouldExcludeFromAi(q), true, q);
    assert.equal(shouldExcludeFromAiAndBank(q), false, q);
  }
  // Essays stay on the AI path.
  assert.equal(shouldExcludeFromAi("Describe your experience with Salesforce CPQ"), false);
  // Everything the old gate kept off AI is still kept off.
  assert.equal(shouldExcludeFromAi("Gender"), true);
  assert.equal(shouldExcludeFromAi("What is your expected hourly rate?"), true);
});

test("bank rows written by AI do not count as a profile fact for years questions", () => {
  for (const s of ["ai", "codex", "chatgpt", "openai", "anthropic"]) assert.equal(isAiAnswerSource(s), true, s);
  for (const s of ["user", "profile", "extra", "standard", "bank", "learn", ""]) assert.equal(isAiAnswerSource(s), false, s);
});
