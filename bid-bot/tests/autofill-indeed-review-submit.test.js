import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");
const m = /\/\/ @pure-begin indeed-review-submit[^\n]*\n([\s\S]*?)\/\/ @pure-end indeed-review-submit/.exec(src);
assert.ok(m, "indeed-review-submit block not found in content/autofill.js");
const sb = {};
vm.runInNewContext(`${m[1]}\nthis.page = isIndeedSmartApplyReviewPage; this.text = isSubmitApplicationText;`, sb);

test("SmartApply review-module is recognised", () => {
  assert.equal(sb.page("smartapply.indeed.com", "/beta/indeedapply/form/review-module"), true);
  assert.equal(sb.page("smartapply.indeed.com", "/beta/indeedapply/form/review-module/"), true);
  assert.equal(sb.page("smartapply.indeed.com", "/beta/indeedapply/form/questions-module/1"), false);
  assert.equal(sb.page("www.indeed.com", "/review-module"), false);
});

test("final submit wording matches exactly", () => {
  assert.equal(sb.text("Submit your application"), true);
  assert.equal(sb.text("  Submit   application "), true);
  assert.equal(sb.text("Submit my application"), true);
  assert.equal(sb.text("Submit"), false);
  assert.equal(sb.text("Review your application before you submit your application"), false);
});
