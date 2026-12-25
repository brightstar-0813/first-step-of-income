/** Board pages whose Apply is a link to the employer (Remote Rocketship, Jobspresso). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8").replace(/\r\n/g, "\n");
const m = /\/\/ @pure-begin listing-apply-link[^\n]*\n([\s\S]*?)\/\/ @pure-end listing-apply-link/.exec(src);
assert.ok(m);
const sb = { URL };
vm.runInNewContext(`${m[1]}\nthis.pick = pickListingApplyUrl;`, sb);
const BOARD = "https://www.remoterocketship.com/us/company/acme/jobs/engineer/";
const ASHBY = "https://jobs.ashbyhq.com/acme/1";
const a = (text, href) => ({ text, href });

test("the Apply link of a board leads to the employer", () => {
  assert.equal(sb.pick(BOARD, [a("Apply Now", ASHBY), a("Apply Now", ASHBY), a("Sign Up", "https://www.remoterocketship.com/us/onboard/")]), ASHBY);
  const own = "https://careers.acme.test/en/job/3?utm_source=jobspresso";
  for (const t of ["Apply for job", "Apply for this position", "Apply on company website", "Apply on the employer's site", "Apply now →"])
    assert.equal(sb.pick("https://jobspresso.co/job/engineer/", [a(t, own)]), own, t);
});

test("nothing is followed when the target is not clearly this job's employer", () => {
  for (const links of [
    [a("Apply", "https://www.remoterocketship.com/apply/1")],
    [a("Apply now", "https://www.linkedin.com/jobs/view/1")],
    [a("Apply with AI", "https://tool.example.test/")],
    [a("How to apply", ASHBY)],
    [a("Apply", "javascript:void(0)")],
    [a("Apply", "https://one.example.test/1"), a("Apply", "https://two.example.org/2")],
    []
  ]) assert.equal(sb.pick(BOARD, links), "", JSON.stringify(links));
  assert.equal(sb.pick(BOARD, [a("Apply", "https://one.example.test/1"), a("Apply", ASHBY)]), ASHBY);
});

test("sites with their own flow and employer forms are left alone", () => {
  for (const page of ["https://www.indeed.com/viewjob?jk=1", "https://jobgether.com/offer/1", "https://himalayas.app/companies/a/jobs/b",
    "https://www.linkedin.com/jobs/view/1", "https://job-boards.greenhouse.io/acme/jobs/1", "not a url"])
    assert.equal(sb.pick(page, [a("Apply", ASHBY)]), "", page);
});

test("a page with name and email fields is a form, whatever it links to", () => {
  assert.match(src, /if \(Number\(probe\.identityFields \|\| 0\) < 2 && listingApplyUrl\(\)\) \{/);
  assert.match(src, /const listingUrl = Number\(probeApplicationForm\(\)\.identityFields \|\| 0\) < 2 \? listingApplyUrl\(\) : "";/);
});
