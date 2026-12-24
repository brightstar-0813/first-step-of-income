import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");
const m = /\/\/ @pure-begin non-form-action[^\n]*\n([\s\S]*?)\/\/ @pure-end non-form-action/.exec(src);
assert.ok(m, "non-form-action block not found in content/autofill.js");
const sandbox = {};
vm.runInNewContext(`${m[1]}\nthis.isNonFormActionLabel = isNonFormActionLabel;`, sandbox);
const isNonForm = sandbox.isNonFormActionLabel;

test("notification items and referral links are not Submit", () => {
  for (const t of [
    "Your profile is complete! 3 months ago",
    "Application viewed 2 days ago",
    "Profile complete an hour ago",
    "Submit a Referral",
    "Refer a friend",
    "Submit referral"
  ]) {
    assert.equal(isNonForm(t), true, t);
  }
});

test("real form actions stay", () => {
  for (const t of ["Submit", "Submit application", "Complete application", "Next", "Apply now", "Continue", "Review", ""]) {
    assert.equal(isNonForm(t), false, t);
  }
});
