/** Himalayas signed in: the job page with its "ready to apply" dialog is a listing, never the form. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8").replace(/\r\n/g, "\n");
const fn = (name) => {
  const m = new RegExp(`\\n  function ${name}\\([\\s\\S]*?\\n  \\}\\n`).exec(src);
  assert.ok(m, name);
  return m[0];
};

function snapshot(href, action) {
  const url = new URL(href);
  const sb = {
    URL,
    location: { href, hostname: url.hostname, pathname: url.pathname },
    probeApplicationForm: () => ({ isApplicationForm: true, fillableCount: 2 }),
    detectApplySuccess: () => ({}),
    detectAlreadyApplied: () => "",
    detectGreenhouseEmailVerification: () => null,
    isWorkdayPage: () => false,
    findActionButton: () => action,
    isJobgetherPage: () => false,
    findIndeedSmartApplyAnchor: () => null,
    himalayasSignInApplyControl: () => null,
    listingApplyUrl: () => "",
    isBoardSignInControl: () => false,
    elActionText: () => "",
    EASY_ENTRY_RE: /apply/i,
    stepSignature: () => "",
    applyPageSite: () => ""
  };
  const opener = /\/\/ @pure-begin form-opener[^\n]*\n([\s\S]*?)\/\/ @pure-end form-opener/.exec(src)[1];
  const body = fn("getApplyActionSnapshot").replace(/\n {4}return \{[\s\S]*$/, "\n    return { form: probe.isApplicationForm, type: action?.type };\n  }\n");
  vm.runInNewContext(`${opener}\n${body}\nthis.out = getApplyActionSnapshot();`, sb);
  return JSON.parse(JSON.stringify(sb.out));
}

test("the signed-in job page is an entry step, so the apply link is followed", () => {
  const page = "https://himalayas.app/companies/acme/jobs/ml-engineer?utm_source=api";
  for (const type of ["submit", "next", "entry"]) assert.deepEqual(snapshot(page, { type }), { form: false, type: "entry" });
  assert.deepEqual(snapshot("https://jobs.example.test/apply/1", { type: "submit" }), { form: true, type: "submit" });
});

test("a Next.js skill tag is not a Next button", () => {
  const consts = [...src.matchAll(/\n {2}const (?:EASY_NEXT_RE|EASY_REVIEW_RE|EASY_SUBMIT_RE|ACTION_LEAD_RE) =[\s\S]*?;\n/g)].map((m) => m[0]).join("");
  const sb = {};
  vm.runInNewContext(`${consts}${fn("looksLikeActionLabel")}${fn("isSocialSignInLabel")}${fn("classifyActionButton")}\nthis.c = classifyActionButton;`, sb);
  for (const t of ["Next.js", "NextJS", "Next js"]) assert.equal(sb.c(t), null, t);
  for (const t of ["Next", "Next step", "Next →", "Continue"]) assert.equal(sb.c(t), "next", t);
});
