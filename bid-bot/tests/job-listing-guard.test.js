import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";
import {
  jobListingKey,
  isOtherJobListingHref,
  landedOnOtherJobListing
} from "../job-board-apply.js";

// Row #83 (2026-11-29): on a SimplyHired listing the runner clicked a "similar jobs" card titled
// "Forward Deployed Engineer" (another employer) as the wizard's Next and ended up on that job.

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");
const m = /\/\/ @pure-begin other-job-link[^\n]*\n([\s\S]*?)\/\/ @pure-end other-job-link/.exec(src);
assert.ok(m, "other-job-link block not found in content/autofill.js");

const ROW_URL = "https://www.simplyhired.com/job/nJqEEXYbE8D-abc?q=salesforce";
const sandbox = { URL, location: { href: ROW_URL } };
vm.runInNewContext(
  `${m[1]}
this.jobListingKey = jobListingKey;
this.isOtherJobListingHref = isOtherJobListingHref;
this.landedOnOtherJobListing = landedOnOtherJobListing;
this.isInOtherJobsSection = isInOtherJobsSection;
this.isOtherJobControl = isOtherJobControl;`,
  sandbox
);
const content = sandbox;
const plain = (v) => JSON.parse(JSON.stringify(v));

const nextRe = /const EASY_NEXT_RE =\s*(\/.*\/i);/.exec(src);
assert.ok(nextRe, "EASY_NEXT_RE not found");
const EASY_NEXT_RE = vm.runInNewContext(nextRe[1]);

// --- minimal DOM ----------------------------------------------------------------------------
function node(tagName, attrs = {}, children = [], text = "") {
  const el = {
    tagName: tagName.toUpperCase(),
    attrs,
    children: [],
    parentElement: null,
    previousElementSibling: null,
    href: attrs.href ? new URL(attrs.href, ROW_URL).toString() : undefined,
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    },
    get textContent() {
      return [text, ...this.children.map((c) => c.textContent)].join(" ");
    },
    matches(sel) {
      if (sel.includes("h1") && /^H[1-5]$/.test(this.tagName)) return true;
      return sel.includes('[role="heading"]') && this.attrs.role === "heading";
    },
    closest(sel) {
      if (sel !== "a[href]") return null;
      for (let n = this; n; n = n.parentElement) if (n.tagName === "A" && n.href) return n;
      return null;
    }
  };
  let prev = null;
  for (const c of children) {
    c.parentElement = el;
    c.previousElementSibling = prev;
    prev = c;
    el.children.push(c);
  }
  return el;
}

/** SimplyHired listing: real Quick Apply (/out?r=) + a similar-jobs list with the same title. */
function simplyHiredPage() {
  const quickApply = node("a", { href: "https://www.simplyhired.com/out?r=AbC123&b=1", class: "chakra-button" }, [], "Quick Apply");
  const similarCard = node(
    "a",
    { href: "/job/fqSnfB9E-xyz", class: "chakra-link" },
    [],
    "Forward Deployed Engineer"
  );
  const unlabelledCard = node("a", { href: "/job/ZZ99-jps", class: "chakra-link" }, [], "Forward Deployed Engineer");
  const body = node("body", {}, [
    node("main", {}, [
      node("div", { "data-testid": "viewJobBody" }, [
        node("h1", {}, [], "Salesforce Forward Deployed Engineer"),
        node("div", { class: "css-apply" }, [quickApply])
      ]),
      node("section", { class: "css-1x2y3z" }, [
        node("h2", {}, [], "Similar Jobs"),
        node("ul", {}, [node("li", {}, [node("div", { class: "card" }, [similarCard])])])
      ]),
      node("div", { "data-testid": "searchSerpJob" }, [unlabelledCard])
    ])
  ]);
  return { body, quickApply, similarCard, unlabelledCard };
}

// --- tests ----------------------------------------------------------------------------------
test("job title text is not a Next label ('Forward Deployed Engineer')", () => {
  assert.equal(EASY_NEXT_RE.test("Forward Deployed Engineer"), false);
  assert.equal(EASY_NEXT_RE.test("Salesforce Forward Deployed Engineer"), false);
  assert.equal(EASY_NEXT_RE.test("Forward"), true);
  assert.equal(EASY_NEXT_RE.test("Move forward"), true);
  assert.equal(EASY_NEXT_RE.test("Next"), true);
  assert.equal(EASY_NEXT_RE.test("Save and Continue"), true);
});

test("similar-job card with the same title text is never a click target", () => {
  const { similarCard, unlabelledCard, quickApply } = simplyHiredPage();
  assert.equal(content.isInOtherJobsSection(similarCard), true);
  assert.equal(content.isOtherJobControl(similarCard), true);
  // No "similar" heading/class at all: still rejected by its href (another /job/<id>).
  assert.equal(content.isInOtherJobsSection(unlabelledCard), false);
  assert.equal(content.isOtherJobControl(unlabelledCard), true);
  // The real SimplyHired Quick Apply (/out?r=) stays clickable.
  assert.equal(content.isInOtherJobsSection(quickApply), false);
  assert.equal(content.isOtherJobControl(quickApply), false);
});

test("other-jobs sections by class / test id / aria-label / heading", () => {
  const a = () => node("a", { href: "https://acme.example/apply" }, [], "Apply");
  const viaClass = a();
  node("div", { class: "similar-jobs-carousel" }, [node("div", {}, [viaClass])]);
  assert.equal(content.isInOtherJobsSection(viaClass), true);
  const viaAria = a();
  node("aside", { "aria-label": "Recommended jobs" }, [viaAria]);
  assert.equal(content.isInOtherJobsSection(viaAria), true);
  for (const heading of ["People also viewed", "Jobs you may like", "More jobs at Acme", "Related roles"]) {
    const btn = a();
    node("div", {}, [node("h3", {}, [], heading), node("div", {}, [btn])]);
    assert.equal(content.isInOtherJobsSection(btn), true, heading);
  }
  // A plain application form is not an other-jobs section.
  const next = node("button", { type: "button" }, [], "Next");
  node("form", { id: "application" }, [node("h2", {}, [], "Your information"), node("div", {}, [next])]);
  assert.equal(content.isInOtherJobsSection(next), false);
  assert.equal(content.isOtherJobControl(next), false);
});

const SH = "https://www.simplyhired.com/job/nJqEEXYbE8D-abc";
const INDEED = "https://www.indeed.com/viewjob?jk=1a2b3c4d5e6f7a8b&from=serp";
const BUILTIN = "https://builtin.com/job/salesforce-developer/4012345";

test("listing keys per board", () => {
  const cases = [
    [SH, { board: "simplyhired", id: "njqeexybe8d-abc" }],
    ["https://www.simplyhired.com/out?r=AbC123", null],
    [INDEED, { board: "indeed", id: "1a2b3c4d5e6f7a8b" }],
    ["https://www.indeed.com/jobs?q=salesforce&vjk=99ff", { board: "indeed", id: "99ff" }],
    ["https://www.indeed.com/applystart?jk=1a2b3c4d5e6f7a8b", null],
    ["https://smartapply.indeed.com/beta/indeedapply/form/resume?jk=1a2b", null],
    [BUILTIN, { board: "builtin", id: "4012345" }],
    [`${BUILTIN}?handler=ApplyRedirect`, { board: "builtin", id: "4012345" }],
    ["https://builtin.com/jobs/remote/dev-engineering", null],
    ["https://www.skipthedrive.com/job/salesforce-developer-everway/", { board: "skipthedrive", id: "salesforce-developer-everway" }],
    ["https://himalayas.app/companies/acme/jobs/sf-dev", { board: "himalayas", id: "acme/sf-dev" }],
    ["https://himalayas.app/apply/abc", null],
    ["https://jobgether.com/offer/66aa11-salesforce-dev", { board: "jobgether", id: "66aa11-salesforce-dev" }],
    ["https://jobright.ai/jobs/info/65f0abc", { board: "jobright", id: "65f0abc" }],
    ["https://www.dice.com/job-detail/0b1c2d3e-aaaa-bbbb-cccc-1234567890ab", { board: "dice", id: "0b1c2d3e-aaaa-bbbb-cccc-1234567890ab" }],
    ["https://www.dice.com/job-applications/0b1c2d3e-aaaa/wizard", null],
    ["https://www.ziprecruiter.com/c/Acme/Job/Salesforce-Dev/-in-Remote?jid=abc123", { board: "ziprecruiter", id: "abc123" }],
    ["https://www.glassdoor.com/job-listing/sf-dev-acme-JV_KO0,6.htm?jl=1009876", { board: "glassdoor", id: "1009876" }],
    ["https://job-boards.greenhouse.io/acme/jobs/123", null],
    ["not a url", null]
  ];
  for (const [url, want] of cases) {
    assert.deepEqual(jobListingKey(url), want, url);
    assert.deepEqual(plain(content.jobListingKey(url)), want, `content: ${url}`);
  }
});

test("links to a different listing on the same board are rejected; apply hops allowed", () => {
  const cases = [
    // [href, pageUrl, rejected]
    ["https://www.simplyhired.com/job/fqSnfB9E-xyz", SH, true],
    ["/job/fqSnfB9E-xyz", SH, true],
    ["https://www.simplyhired.com/job/nJqEEXYbE8D-abc?utm=1", SH, false],
    ["https://www.simplyhired.com/out?r=AbC123&b=2", SH, false],
    ["https://www.indeed.com/viewjob?jk=ffff000011112222", INDEED, true],
    ["https://www.indeed.com/rc/clk?jk=1a2b3c4d5e6f7a8b", INDEED, false],
    ["https://www.indeed.com/applystart?jk=1a2b3c4d5e6f7a8b", INDEED, false],
    ["https://builtin.com/job/forward-deployed-engineer/4099999", BUILTIN, true],
    [`${BUILTIN}?handler=ApplyRedirect`, BUILTIN, false],
    ["https://job-boards.greenhouse.io/acme/jobs/123", SH, false],
    // From an employer page, a board listing link is never a form step either.
    ["https://www.simplyhired.com/job/fqSnfB9E-xyz", "https://acme.example/careers/apply", true]
  ];
  for (const [href, page, rejected] of cases) {
    assert.equal(isOtherJobListingHref(href, page), rejected, `${href} on ${page}`);
    assert.equal(content.isOtherJobListingHref(href, page), rejected, `content: ${href} on ${page}`);
  }
});

test("guard: tab moved from the row's listing to another listing of the same board", () => {
  const cases = [
    // [jdLink, current tab URL, tripped]
    [SH, "https://www.simplyhired.com/job/fqSnfB9E-nitka", true],
    [SH, "https://www.simplyhired.com/job/nJqEEXYbE8D-abc#apply", false],
    [SH, "https://www.simplyhired.com/out?r=AbC123", false],
    [SH, "https://job-boards.greenhouse.io/newedge/jobs/555", false],
    [INDEED, "https://www.indeed.com/viewjob?jk=ffff000011112222", true],
    [INDEED, "https://smartapply.indeed.com/beta/indeedapply/form/resume", false],
    [INDEED, "https://www.indeed.com/viewjob?jk=1A2B3C4D5E6F7A8B", false],
    [BUILTIN, "https://builtin.com/job/forward-deployed-engineer/4099999", true],
    [BUILTIN, `${BUILTIN}?handler=ApplyRedirect`, false],
    [BUILTIN, "https://www.builtinnyc.com/job/salesforce-developer/4012345", false],
    // jdLink not a listing (or not a board) → never trips.
    ["https://job-boards.greenhouse.io/acme/jobs/123", "https://www.simplyhired.com/job/fqSnfB9E", false],
    ["", "https://www.simplyhired.com/job/fqSnfB9E", false]
  ];
  for (const [want, now, tripped] of cases) {
    assert.equal(landedOnOtherJobListing(want, now), tripped, `${want} → ${now}`);
    assert.equal(content.landedOnOtherJobListing(want, now), tripped, `content: ${want} → ${now}`);
  }
});

test("runner checks the guard before probing, after the board hop and after each advance", () => {
  const runner = readFileSync(join(root, "autofill-runner.js"), "utf8");
  assert.match(runner, /landedOnOtherJobListing\(expectedJobUrl, url\)/);
  assert.match(runner, /left the job page — landed on another listing/i);
  const calls = runner.match(/await stopIfOnOtherListing\(/g) || [];
  assert.ok(calls.length >= 3, `expected ≥3 guard calls, got ${calls.length}`);
});
