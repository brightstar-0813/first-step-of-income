import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";
import { simplyHiredHopState } from "../job-board-apply.js";

// Row #83 (2026-11-29): SimplyHired "Quick Apply" (<a href=".../out?r=…">) → sign-in modal
// "Sign In or Sign Up" (silent Indeed-session sign-in) → Quick Apply → smartapply.indeed.com.

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");
const m = /\/\/ @pure-begin simplyhired-quick-apply[^\n]*\n([\s\S]*?)\/\/ @pure-end simplyhired-quick-apply/.exec(src);
assert.ok(m, "simplyhired-quick-apply block not found in content/autofill.js");
const sandbox = { URL };
vm.runInNewContext(
  `${m[1]}
this.isSimplyHiredSignInPrompt = isSimplyHiredSignInPrompt;
this.isSimplyHiredSignInButton = isSimplyHiredSignInButton;
this.isSimplyHiredOutHref = isSimplyHiredOutHref;
this.pickSimplyHiredQuickApply = pickSimplyHiredQuickApply;`,
  sandbox
);
const { isSimplyHiredSignInPrompt, isSimplyHiredSignInButton, isSimplyHiredOutHref, pickSimplyHiredQuickApply } =
  sandbox;

const OUT = "https://www.simplyhired.com/out?r=Zm9vYmFy&b=1";

test("sign-in modal is detected from its text; its button by label", () => {
  const modal = `Ready to take the next step?
    Create account or sign in before applying.
    We are partnering with Indeed to bring you a better experience.
    Sign In or Sign Up`;
  assert.equal(isSimplyHiredSignInPrompt(modal), true);
  assert.equal(isSimplyHiredSignInPrompt("Salesforce Forward Deployed Engineer — NewEdge Capital Group"), false);
  assert.equal(isSimplyHiredSignInButton("Sign In or Sign Up"), true);
  assert.equal(isSimplyHiredSignInButton("  sign in  or sign up "), true);
  assert.equal(isSimplyHiredSignInButton("Sign In"), false);
  assert.equal(isSimplyHiredSignInButton("Continue with Google"), false);
});

test("/out?r= hop is SimplyHired's apply link; listings and other hosts are not", () => {
  assert.equal(isSimplyHiredOutHref(OUT), true);
  assert.equal(isSimplyHiredOutHref("https://www.simplyhired.com/job/fqSnfB9E"), false);
  assert.equal(isSimplyHiredOutHref("https://www.simplyhired.com/"), false);
  assert.equal(isSimplyHiredOutHref("https://evil.example/out?r=x"), false);
  assert.equal(isSimplyHiredOutHref(""), false);
});

test("Quick Apply selection: the listing's own /out link, never a similar-job card", () => {
  const cands = [
    { text: "Forward Deployed Engineer", href: "https://www.simplyhired.com/job/fqSnfB9E", visible: true, otherJob: true },
    { text: "Quick Apply", href: OUT, visible: true, otherJob: true }, // in "Similar jobs"
    { text: "Apply Now", href: OUT, visible: true, otherJob: false },
    { text: "Quick Apply", href: OUT, visible: false, otherJob: false },
    { text: "Quick Apply", href: OUT, visible: true, otherJob: false }
  ];
  assert.equal(pickSimplyHiredQuickApply(cands), 4); // Quick Apply preferred over Apply Now
  assert.equal(pickSimplyHiredQuickApply(cands.slice(0, 4)), 2); // then Apply Now
  assert.equal(pickSimplyHiredQuickApply(cands.slice(0, 2)), -1);
  // Quick Apply without the /out hop (e.g. a job-detail link) is not followed.
  assert.equal(
    pickSimplyHiredQuickApply([{ text: "Quick Apply", href: "https://www.simplyhired.com/job/abc", visible: true }]),
    -1
  );
  assert.equal(pickSimplyHiredQuickApply([{ text: "Save job", href: OUT, visible: true }]), -1);
  assert.equal(pickSimplyHiredQuickApply(null), -1);
});

test("hop state: smartapply hands over, Indeed login stops, LinkedIn skips", () => {
  assert.equal(
    simplyHiredHopState("https://smartapply.indeed.com/beta/indeedapply/applybyapplyablejobid?jk=1"),
    "smartapply"
  );
  assert.equal(simplyHiredHopState("https://smartapply.indeed.com/beta/indeedapply/form/review-module"), "smartapply");
  assert.equal(simplyHiredHopState("https://secure.indeed.com/auth?continue=x"), "indeed_login");
  assert.equal(simplyHiredHopState("https://www.indeed.com/account/login"), "indeed_login");
  assert.equal(simplyHiredHopState("https://www.indeed.com/viewjob?jk=1"), "indeed");
  assert.equal(simplyHiredHopState("https://www.linkedin.com/jobs/view/1"), "linkedin");
  assert.equal(simplyHiredHopState("https://www.simplyhired.com/job/nJqEEXYbE8D"), "simplyhired");
  assert.equal(simplyHiredHopState("https://job-boards.greenhouse.io/acme/jobs/1"), "other");
  assert.equal(simplyHiredHopState("nope"), "");
});

test("runner clicks the live link (no stored /out navigation) and hands over at smartapply", () => {
  const runner = readFileSync(join(root, "autofill-runner.js"), "utf8");
  const fn = /async function runSimplyHiredQuickApply[\s\S]*?\n  function syncLiveSiteFromUrl/.exec(runner)?.[0] || "";
  assert.ok(fn, "runSimplyHiredQuickApply not found");
  assert.doesNotMatch(fn, /chrome\.tabs\.update/);
  assert.match(fn, /type: "simplyhired_quick_apply"/);
  assert.match(fn, /landedOnOtherJobListing\(expectedJobUrl, url\)/);
  assert.match(runner, /if \(hop\.handoff\)[\s\S]{0,200}startMultiStepApplyOnTab\(currentTabId/);
});
