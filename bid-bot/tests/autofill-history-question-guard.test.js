import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

import { isMotivationQuestion, motivationBankRowAllowed } from "../autofill-junk.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// LF on read: a Windows checkout (core.autocrlf) has CRLF and the wiring checks below match on LF.
const src = readFileSync(join(root, "content/autofill.js"), "utf8").replace(/\r\n/g, "\n");
const runnerSrc = readFileSync(join(root, "autofill-runner.js"), "utf8").replace(/\r\n/g, "\n");
const m = /\/\/ @pure-begin history-question-guard[^\n]*\n([\s\S]*?)\/\/ @pure-end history-question-guard/.exec(src);
assert.ok(m, "history-question-guard block not found in content/autofill.js");
const sandbox = {};
vm.runInNewContext(
  `${m[1]}\nthis.isMotivationQuestionLabel = isMotivationQuestionLabel;\nthis.isHistoryQuestionLabel = isHistoryQuestionLabel;`,
  sandbox
);
const { isMotivationQuestionLabel, isHistoryQuestionLabel } = sandbox;

const MOTIVATION = [
  "What drew you to Acme Corp and this role?",
  "What drew you to Acme Corp and this role? *",
  "Why are you interested in this position?",
  "Why are you interested in working at Acme Corp?",
  "Why do you want to work here?",
  "Why do you want this job?",
  "Why are you applying for this role?",
  "Why this company?",
  "Why Acme Corp?",
  "Why us?",
  "What interests you about this opportunity?",
  "What excites you about joining Globex?",
  "What about this role interests you most?",
  "Please describe your interest in Acme Corp.",
  "What is your motivation for applying?",
  "Tell us why you want to join the team"
];

const NOT_MOTIVATION = [
  "Description",
  "Responsibilities",
  "Company",
  "Job title",
  "Summary of your experience",
  "Describe your experience with Apex and Lightning Web Components",
  "How many years of Salesforce experience do you have?",
  "Are you interested in contract roles?",
  "Why do you want to leave your current job?",
  "Do you need sponsorship?",
  "What is your expected salary?",
  "Additional information",
  ""
];

test("motivation questions: 'what drew you / why this company / why are you interested'", () => {
  for (const label of MOTIVATION) {
    assert.equal(isMotivationQuestion(label), true, label);
  }
  for (const label of NOT_MOTIVATION) {
    assert.equal(isMotivationQuestion(label), false, label);
  }
});

test("content script and runner use the same motivation rule", () => {
  for (const label of [...MOTIVATION, ...NOT_MOTIVATION]) {
    assert.equal(isMotivationQuestionLabel(label), isMotivationQuestion(label), label);
  }
});

test("history block: an employer question in a text box is never a job summary field", () => {
  // The reported case: free-text question, the word "role" in the label.
  assert.equal(isHistoryQuestionLabel("What drew you to Acme Corp and this role?", true), true);
  assert.equal(isHistoryQuestionLabel("What drew you to this company and this role?", false), true);
  // Other open questions in a text area.
  assert.equal(isHistoryQuestionLabel("Describe a project where you led a migration.", true), true);
  assert.equal(isHistoryQuestionLabel("Tell us about your experience with integrations", true), true);
  assert.equal(isHistoryQuestionLabel("Do you have experience in this role?", true), true);
  // Real history fields stay history fields.
  assert.equal(isHistoryQuestionLabel("Description", true), false);
  assert.equal(isHistoryQuestionLabel("Summary", true), false);
  assert.equal(isHistoryQuestionLabel("Role description", true), false);
  assert.equal(isHistoryQuestionLabel("Describe your responsibilities", true), false);
  assert.equal(isHistoryQuestionLabel("What were your duties?", true), false);
  assert.equal(isHistoryQuestionLabel("", true), false);
  // Single-line inputs: only motivation questions are taken out ("Company", "Job title" stay).
  assert.equal(isHistoryQuestionLabel("Company", false), false);
  assert.equal(isHistoryQuestionLabel("Job title", false), false);
  assert.equal(isHistoryQuestionLabel("Who was your employer?", false), false);
});

test("history block: the guard runs before any history kind is returned", () => {
  // 12-03: the kind logic lives in classifyHistoryFieldKind; classifyHistoryField wraps it with
  // the screener-question guard (tests/autofill-screener-question-guard.test.js).
  const fn = /function classifyHistoryFieldKind\(el, sectionKind\) \{([\s\S]*?)\r?\n  \}\r?\n/.exec(src);
  assert.ok(fn, "classifyHistoryFieldKind not found");
  const body = fn[1];
  const guardAt = body.indexOf('isHistoryQuestionLabel(rawLabel, el.tagName === "TEXTAREA")) return null;');
  assert.ok(guardAt > 0, "guard missing");
  assert.ok(guardAt < body.indexOf("return "), "guard must be the first return");
});

test("Q&A bank: a motivation question takes only the person's own answer to that very question", () => {
  const q = "What drew you to Acme Corp and this role?";
  // Same question, written by a person.
  assert.equal(motivationBankRowAllowed(q, { question: q, source: "user-editor" }), true);
  assert.equal(motivationBankRowAllowed(q, { question: "what drew you to ACME Corp and this role", source: "" }), true);
  // Look-alike question for another employer.
  assert.equal(
    motivationBankRowAllowed(q, { question: "What drew you to Globex and this role?", source: "user-editor" }),
    false
  );
  // Unrelated stored text (resume summary row).
  assert.equal(motivationBankRowAllowed(q, { question: "Summary of your experience", source: "profile" }), false);
  // Model answers were written for one job.
  for (const source of ["ai", "codex", "chatgpt", "openai-api", "claude"]) {
    assert.equal(motivationBankRowAllowed(q, { question: q, source }), false, source);
  }
  assert.equal(motivationBankRowAllowed(q, null), false);
  assert.equal(motivationBankRowAllowed("", { question: "", source: "user-editor" }), false);
});

test("runner: bank and profile-extras answers pass the motivation gate, the AI step stays open", () => {
  assert.ok(runnerSrc.includes("const motivation = !choice && isMotivationQuestion(q.label);"));
  assert.ok(runnerSrc.includes("(!motivation || motivationBankRowAllowed(q.label, match?.record)) &&"));
  assert.ok(runnerSrc.includes("(!motivation || isMotivationQuestion(extra.key)) &&"));
  // Not excluded from the AI custom-answer step.
  const gate = /export function shouldExcludeFromAi\(label, options = \[\]\) \{([\s\S]*?)\n\}/.exec(
    readFileSync(join(root, "autofill-junk.js"), "utf8").replace(/\r\n/g, "\n")
  );
  assert.ok(gate, "shouldExcludeFromAi not found");
  assert.ok(!/isMotivationQuestion/.test(gate[1]));
});
