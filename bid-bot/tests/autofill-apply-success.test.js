import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");
const m = /\/\/ @pure-begin apply-success-cues[^\n]*\n([\s\S]*?)\/\/ @pure-end apply-success-cues/.exec(src);
assert.ok(m, "apply-success-cues block not found in content/autofill.js");
const sandbox = {};
vm.runInNewContext(
  `${m[1]}\nthis.ASHBY_APPLY_SUCCESS_RE = ASHBY_APPLY_SUCCESS_RE; this.isDiceSuccessUrl = isDiceSuccessUrl;`,
  sandbox
);
const { ASHBY_APPLY_SUCCESS_RE, isDiceSuccessUrl } = sandbox;

test("Ashby 'Your application was successfully submitted' counts as success", () => {
  assert.match("Your application was successfully submitted. We'll be in touch.", ASHBY_APPLY_SUCCESS_RE);
  assert.match("Thanks for applying!", ASHBY_APPLY_SUCCESS_RE);
  assert.match("Application submitted", ASHBY_APPLY_SUCCESS_RE);
  assert.doesNotMatch("Submit application", ASHBY_APPLY_SUCCESS_RE);
});

test("Dice /wizard/success URL is a confirmation", () => {
  assert.equal(isDiceSuccessUrl("https://www.dice.com/job-detail/abc-123/wizard/success"), true);
  assert.equal(isDiceSuccessUrl("https://www.dice.com/job-detail/abc-123/wizard/success?x=1"), true);
  assert.equal(isDiceSuccessUrl("https://www.dice.com/job-detail/abc-123/wizard"), false);
  assert.equal(isDiceSuccessUrl("https://www.dice.com/job-detail/abc-123/wizard/successor"), false);
  assert.equal(isDiceSuccessUrl(""), false);
});
