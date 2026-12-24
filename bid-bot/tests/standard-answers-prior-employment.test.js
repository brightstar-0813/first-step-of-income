import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";
import { isPriorEmploymentQuestion, PRIOR_EMPLOYMENT_ANSWER } from "../standard-answers.js";
import { shouldExcludeFromAi } from "../autofill-junk.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8").replace(/\r\n/g, "\n");
const block = (text) => /\/\/ @pure-begin prior-employment[^\n]*\n([\s\S]*?)\/\/ @pure-end prior-employment/.exec(text);
const m = block(src);
assert.ok(m, "prior-employment block not found in content/autofill.js");
const sandbox = {};
vm.runInNewContext(`${m[1]}\nthis.isPrior = priorEmploymentQuestion;`, sandbox);

const PRIOR = [
  // Indeed SmartApply Siemens #20 (2026-12-02): the bot answered Yes.
  ["Have you previously worked with Varian / Siemens Healthineers / Siemens AG?", ""],
  ["Have you previously worked at Siemens or any of its affiliates or subsidiaries?", ""],
  ["Have you ever worked for this company?", ""],
  ["Have you ever been employed by us?", ""],
  ["Have you worked here before?", ""],
  ["Are you a current or former employee of Siemens Healthineers?", ""],
  ["Have you ever worked for KeyBank before?", "KeyBank"],
  ["Have you previously been employed by Humana Inc.?", ""],
  ["Have you worked at Siemens Healthineers in the past?", "Siemens Healthineers"]
];
const NOT_PRIOR = [
  ["Have you worked with Apex before?", ""],
  ["Have you previously worked with Salesforce CPQ?", "Salesforce"],
  ["Have you previously worked for a startup?", ""],
  ["Have you worked at a company that uses Salesforce?", ""],
  ["Are any of your relatives employed by us?", ""],
  ["Are you a current or former government employee?", ""],
  ["Which companies have you worked for before?", ""],
  ["Are you willing to work for a client in a different time zone?", ""],
  ["Have you previously applied to this position?", ""]
];

test("previously worked for / with <company> or its affiliates → standard No", () => {
  assert.equal(PRIOR_EMPLOYMENT_ANSWER, "No");
  for (const [q, co] of PRIOR) assert.equal(isPriorEmploymentQuestion(q, co), true, q);
});

test("skill / experience-type / relative / list questions are not prior employment", () => {
  for (const [q, co] of NOT_PRIOR) assert.equal(isPriorEmploymentQuestion(q, co), false, q);
});

test("models never answer prior-employment questions", () => {
  assert.equal(shouldExcludeFromAi("Have you previously worked with Varian / Siemens Healthineers / Siemens AG?"), true);
  assert.equal(shouldExcludeFromAi("Have you worked with Apex before?"), false);
});

test("content/autofill.js uses the same rule (and routes it to workedForCompanyBefore)", () => {
  for (const [q, co] of PRIOR) assert.equal(sandbox.isPrior(q, co), true, q);
  for (const [q, co] of NOT_PRIOR) assert.equal(sandbox.isPrior(q, co), false, q);
  const sa = readFileSync(join(root, "standard-answers.js"), "utf8").replace(/\r\n/g, "\n");
  const squash = (t) => t.replace(/\s+/g, " ").trim();
  assert.equal(squash(m[1]), squash(block(sa)[1]));
  assert.match(src, /if \(priorEmploymentQuestion\(primary\)\) \{\s*return workdayPolicyAllowsKey\("workedForCompanyBefore"\)/);
});
