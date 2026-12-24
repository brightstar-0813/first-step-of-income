import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");
const m = /\/\/ @pure-begin form-opener[^\n]*\n([\s\S]*?)\/\/ @pure-end form-opener/.exec(src);
assert.ok(m, "form-opener block not found in content/autofill.js");
const sandbox = { URL };
vm.runInNewContext(
  `${m[1]}\nthis.knownFormOpener = knownFormOpener;\nthis.isZohoInterestedText = isZohoInterestedText;\nthis.pickHimalayasApplyHref = pickHimalayasApplyHref;`,
  sandbox
);
const { knownFormOpener, isZohoInterestedText, pickHimalayasApplyHref } = sandbox;
const plain = (v) => JSON.parse(JSON.stringify(v));

test("Workable job page opens <job url>/apply/", () => {
  assert.deepEqual(plain(knownFormOpener("https://apply.workable.com/acme/j/AB12CD34EF/")), {
    kind: "navigate",
    url: "https://apply.workable.com/acme/j/AB12CD34EF/apply/"
  });
  assert.deepEqual(plain(knownFormOpener("https://apply.workable.com/acme/j/AB12CD34EF?utm_source=x")), {
    kind: "navigate",
    url: "https://apply.workable.com/acme/j/AB12CD34EF/apply/"
  });
  // Already on the form, the board, or a closed-job redirect: no rule.
  assert.equal(knownFormOpener("https://apply.workable.com/acme/j/AB12CD34EF/apply/"), null);
  assert.equal(knownFormOpener("https://apply.workable.com/acme/"), null);
  assert.equal(knownFormOpener("https://apply.workable.com/acme/?not_found=true"), null);
});

test("Zoho Recruit hosts click I'm interested", () => {
  assert.equal(knownFormOpener("https://acme.zohorecruit.com/jobs/Careers/123/Dev")?.kind, "zoho-interested");
  assert.equal(knownFormOpener("https://acme.zohorecruit.eu/jobs/Careers/1")?.kind, "zoho-interested");
  assert.equal(knownFormOpener("https://zohorecruit.com.evil.io/x"), null);
  assert.equal(isZohoInterestedText("I'm interested"), true);
  assert.equal(isZohoInterestedText("I’m Interested"), true);
  assert.equal(isZohoInterestedText("I am interested"), true);
  assert.equal(isZohoInterestedText("Not interested"), false);
  assert.equal(isZohoInterestedText("Apply"), false);
});

test("Himalayas listing reads the I'm ready to apply link", () => {
  assert.equal(
    knownFormOpener("https://himalayas.app/companies/acme/jobs/salesforce-developer")?.kind,
    "himalayas-apply"
  );
  assert.equal(knownFormOpener("https://himalayas.app/jobs"), null);
  assert.equal(knownFormOpener("https://himalayas.app/jobs/salesforce-developer"), null);
  assert.equal(
    pickHimalayasApplyHref([
      "https://himalayas.app/companies/acme",
      "https://himalayas.app/apply/abc123"
    ]),
    "https://himalayas.app/apply/abc123"
  );
  assert.equal(pickHimalayasApplyHref(["https://evil.io/apply/abc"]), "");
  assert.equal(pickHimalayasApplyHref(["https://himalayas.app/apply/"]), "");
  assert.equal(pickHimalayasApplyHref([]), "");
});

test("other hosts and junk have no form opener", () => {
  assert.equal(knownFormOpener("https://job-boards.greenhouse.io/acme/jobs/1"), null);
  assert.equal(knownFormOpener("not a url"), null);
  assert.equal(knownFormOpener(""), null);
});
