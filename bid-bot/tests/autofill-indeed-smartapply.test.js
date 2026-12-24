import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");
const m = /\/\/ @pure-begin indeed-smartapply[^\n]*\n([\s\S]*?)\/\/ @pure-end indeed-smartapply/.exec(src);
assert.ok(m, "indeed-smartapply block not found in content/autofill.js");
const sandbox = { URL };
vm.runInNewContext(
  `${m[1]}\nthis.isIndeedViewJobUrl = isIndeedViewJobUrl;\nthis.pickIndeedSmartApplyHref = pickIndeedSmartApplyHref;`,
  sandbox
);
const { isIndeedViewJobUrl, pickIndeedSmartApplyHref } = sandbox;

test("Indeed viewjob pages are recognised, smartapply and search are not", () => {
  assert.equal(isIndeedViewJobUrl("https://www.indeed.com/viewjob?jk=abc123"), true);
  assert.equal(isIndeedViewJobUrl("https://www.indeed.com/m/viewjob?jk=abc123"), true);
  assert.equal(isIndeedViewJobUrl("https://ca.indeed.com/viewjob?jk=abc123&from=serp"), true);
  assert.equal(isIndeedViewJobUrl("https://smartapply.indeed.com/beta/indeedapply/form/resume"), false);
  assert.equal(isIndeedViewJobUrl("https://www.indeed.com/jobs?q=salesforce&vjk=abc"), false);
  assert.equal(isIndeedViewJobUrl("https://www.notindeed.com/viewjob?jk=1"), false);
  assert.equal(isIndeedViewJobUrl(""), false);
});

test("pickIndeedSmartApplyHref returns the hosted smartapply link only", () => {
  const hosted =
    "https://smartapply.indeed.com/beta/indeedapply/form/profile-location?jk=abc123&from=viewjob";
  assert.equal(
    pickIndeedSmartApplyHref(["https://www.indeed.com/cmp/acme", hosted]),
    new URL(hosted).toString()
  );
  assert.equal(pickIndeedSmartApplyHref(["https://acme.wd5.myworkdayjobs.com/job/1"]), "");
  assert.equal(pickIndeedSmartApplyHref(["http://smartapply.indeed.com/x"]), "");
  assert.equal(pickIndeedSmartApplyHref(["https://smartapply.indeed.com.evil.io/x"]), "");
  assert.equal(pickIndeedSmartApplyHref(["not a url", ""]), "");
  assert.equal(pickIndeedSmartApplyHref(undefined), "");
});

// "Apply with Indeed" on an Indeed job page: <a href="https://smartapply.indeed.com/beta/
// indeedapply/applybyapplyablejobid…"> with no button role (2026-12-01, #150).
const HOSTED_ENTRY = "https://smartapply.indeed.com/beta/indeedapply/applybyapplyablejobid?jk=0123456789abcdef&from=vj";

test("Indeed /job/<slug> pages count as the job page", () => {
  assert.equal(isIndeedViewJobUrl("https://www.indeed.com/job/salesforce-architect-0123456789abcdef"), true);
  assert.equal(isIndeedViewJobUrl("https://www.indeed.com/job/salesforce-architect-0123456789abcdef/"), true);
  assert.equal(isIndeedViewJobUrl("https://www.indeed.com/job/salesforce-architect-0123456789abcdef?from=sh"), true);
  assert.equal(isIndeedViewJobUrl("http://ca.indeed.com/job/crm-administrator-0123456789abcdef"), true);
});

test("search, company, account, apply-host and look-alike pages are not the job page", () => {
  for (const url of [
    "https://www.indeed.com/",
    "https://www.indeed.com/job/",
    "https://www.indeed.com/job",
    "https://www.indeed.com/job/a/b",
    "https://www.indeed.com/jobs?q=salesforce+architect&l=Remote",
    "https://www.indeed.com/q-salesforce-jobs.html",
    "https://www.indeed.com/cmp/Acme/jobs?jk=0123456789abcdef",
    "https://www.indeed.com/companies",
    "https://www.indeed.com/account/login",
    "https://www.indeed.com/applystart?jk=0123456789abcdef",
    "https://secure.indeed.com/auth?continue=x",
    "https://secure.indeed.com/job/x",
    "https://employers.indeed.com/job/x",
    "https://smartapply.indeed.com/job/x",
    "https://apply.indeed.com/job/x",
    "https://myjobs.indeed.com/applied",
    "https://www.simplyhired.com/job/nJqEEXYbE8D",
    "https://www.linkedin.com/jobs/view/1",
    "https://www.indeed.com.evil.io/job/x",
    "https://indeed.com.evil.io/viewjob?jk=1",
    "ftp://www.indeed.com/job/x",
    "indeed.com/job/x",
    null
  ]) {
    assert.equal(isIndeedViewJobUrl(url), false, String(url));
  }
});

test("only the hosted smartapply href is the entry: no employer, LinkedIn or other Indeed link", () => {
  assert.equal(pickIndeedSmartApplyHref([HOSTED_ENTRY]), HOSTED_ENTRY);
  assert.equal(
    pickIndeedSmartApplyHref([
      "https://careers.acme.example/jobs/123/apply",
      "https://www.linkedin.com/jobs/view/1",
      "https://www.indeed.com/applystart?jk=0123456789abcdef",
      "https://www.indeed.com/viewjob?jk=fedcba9876543210",
      "https://www.indeed.com/rc/clk?jk=fedcba9876543210",
      "https://evil.example/?next=https://smartapply.indeed.com/beta/indeedapply/applybyapplyablejobid",
      "//smartapply.indeed.com/beta/indeedapply/applybyapplyablejobid"
    ]),
    ""
  );
});

/** Runs the entry block (find + open) on a stubbed page; anchors = [{ href, text, visible }]. */
function entryPage(pageUrl, anchors) {
  const entry = /\/\/ @pure-begin indeed-apply-entry[^\n]*\n([\s\S]*?)\/\/ @pure-end indeed-apply-entry/.exec(src);
  assert.ok(entry, "indeed-apply-entry block not found in content/autofill.js");
  const assigned = [];
  const page = {
    URL,
    location: { href: pageUrl, assign: (url) => assigned.push(url) },
    // Same reach as the real selector a[href*="smartapply.indeed.com"].
    queryAllDeep: (sel) => {
      assert.equal(sel, 'a[href*="smartapply.indeed.com"]');
      return anchors
        .filter((a) => String(a.href).includes("smartapply.indeed.com"))
        .map((a) => ({ ...a, getAttribute: () => a.href }));
    },
    isElVisible: (el) => el.visible !== false,
    elActionText: (el) => el.text || "",
    setTimeout: (fn) => fn()
  };
  vm.runInNewContext(
    `${m[1]}\n${entry[1]}\nthis.find = findIndeedSmartApplyAnchor;\nthis.open = openIndeedSmartApply;`,
    page
  );
  return { find: page.find, open: page.open, assigned };
}

test("job page with the 'Apply with Indeed' anchor: its href is opened in the same tab", () => {
  for (const pageUrl of [
    "https://www.indeed.com/job/salesforce-architect-0123456789abcdef",
    "https://www.indeed.com/viewjob?jk=0123456789abcdef"
  ]) {
    const page = entryPage(pageUrl, [
      { href: "https://www.indeed.com/cmp/Acme", text: "Acme" },
      { href: HOSTED_ENTRY, text: "Apply with Indeed" }
    ]);
    assert.equal(page.find().href, HOSTED_ENTRY, pageUrl);
    const out = page.open();
    assert.equal(out.clicked, true, pageUrl);
    assert.equal(out.navigateUrl, HOSTED_ENTRY);
    assert.equal(out.text, "Apply with Indeed");
    assert.deepEqual(page.assigned, [HOSTED_ENTRY]);
  }
  // No label on the anchor: still the hosted entry.
  const bare = entryPage("https://www.indeed.com/job/crm-administrator-0123456789abcdef", [{ href: HOSTED_ENTRY }]);
  assert.equal(bare.open().text, "Apply with Indeed");
});

test("nothing is opened without a hosted anchor, off the job page, or for a hidden / look-alike link", () => {
  const jobPage = "https://www.indeed.com/job/salesforce-architect-0123456789abcdef";
  const hosted = { href: HOSTED_ENTRY, text: "Apply with Indeed" };
  const cases = [
    // External job: "Apply on company site" only.
    [jobPage, [{ href: "https://careers.acme.example/jobs/123/apply", text: "Apply on company site" }]],
    [jobPage, [{ href: "https://www.linkedin.com/jobs/view/1", text: "Apply" }]],
    [jobPage, []],
    [jobPage, [{ ...hosted, visible: false }]],
    [jobPage, [{ href: "https://smartapply.indeed.com.evil.io/beta/indeedapply/x", text: "Apply with Indeed" }]],
    [jobPage, [{ href: "http://smartapply.indeed.com/beta/indeedapply/x", text: "Apply with Indeed" }]],
    // The anchor on a page that shows other jobs, or on the form / another site, is not followed.
    ["https://www.indeed.com/jobs?q=salesforce&vjk=0123456789abcdef", [hosted]],
    ["https://www.indeed.com/cmp/Acme/jobs?jk=0123456789abcdef", [hosted]],
    ["https://smartapply.indeed.com/beta/indeedapply/form/review-module", [hosted]],
    ["https://secure.indeed.com/auth?continue=x", [hosted]],
    ["https://www.simplyhired.com/job/nJqEEXYbE8D", [hosted]],
    ["https://careers.acme.example/jobs/123", [hosted]]
  ];
  for (const [pageUrl, anchors] of cases) {
    const page = entryPage(pageUrl, anchors);
    assert.equal(page.find(), null, pageUrl);
    const out = page.open();
    assert.equal(out.clicked, false, pageUrl);
    assert.deepEqual(page.assigned, [], pageUrl);
  }
});

test("wiring: the entry click and the SimplyHired hop both use the hosted anchor only", () => {
  // Content: clickEasyApplyEntry starts with it; the runner message opens nothing else.
  assert.match(src, /async function clickEasyApplyEntry\(\) \{[\s\S]{0,400}?const smartApply = openIndeedSmartApply\(\);\s+if \(smartApply\.clicked\) return smartApply;/);
  assert.match(src, /message\?\.type === "open_indeed_smartapply"\) \{\s+try \{\s+sendResponse\(openIndeedSmartApply\(\)\);/);
  // Runner: on the Indeed job page the hop asks for that anchor; without it the pause stays.
  const runner = readFileSync(join(root, "autofill-runner.js"), "utf8");
  const fn = /async function runSimplyHiredQuickApply[\s\S]*?\n  function syncLiveSiteFromUrl/.exec(runner)?.[0] || "";
  assert.ok(fn, "runSimplyHiredQuickApply not found");
  const onIndeed = /if \(where === "indeed"\) \{[\s\S]*?\n      if \(where === "other"\)/.exec(fn)?.[0] || "";
  assert.ok(onIndeed, "Indeed branch not found");
  assert.match(onIndeed, /type: "open_indeed_smartapply"/);
  assert.match(onIndeed, /if \(!opened\?\.clicked\) \{\s+return \{\s+status: "needs_review",\s+detail: "SimplyHired Quick Apply opened an Indeed page that is not Indeed Apply/);
  assert.match(onIndeed, /if \(!indeedEntryOpened\)/);
  assert.doesNotMatch(fn, /click_easy_apply_entry|click_apply_action|chrome\.tabs\.update/);
});
