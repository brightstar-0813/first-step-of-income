// 12-06 fix pass: short company names, hybrid / federal wording, Indeed SmartApply preflight,
// Codex cover-letter retry → ChatGPT fallback.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";
import { companyNamesMatch } from "../job-dedupe.js";
import { detectFederalProject, detectHybridOrOnsite } from "../job-prefilter.js";
import { coverAttemptAction } from "../codex-fallback.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8").replace(/\r\n/g, "\n");
const bgSrc = readFileSync(join(root, "background.js"), "utf8").replace(/\r\n/g, "\n");

test("3a: short company name matches the same name + generic suffix", () => {
  assert.equal(companyNamesMatch("BHG", "BHG Financial"), true);
  assert.equal(companyNamesMatch("BHG Financial", "BHG"), true);
  assert.equal(companyNamesMatch("BHG", "BHG Financial Group"), true);
  assert.equal(companyNamesMatch("ACME", "ACME Holdings"), true);
});

test("3a: short names stay apart on real extra words, generic words, digits, staffing tails", () => {
  assert.equal(companyNamesMatch("IES", "IES Abroad"), false);
  assert.equal(companyNamesMatch("Delta", "Delta Dental"), false);
  assert.equal(companyNamesMatch("AB", "AB Financial"), false);
  assert.equal(companyNamesMatch("Bank", "Bank Financial"), false);
  assert.equal(companyNamesMatch("Peak", "Peak Technologies"), false);
  assert.equal(companyNamesMatch("Bhg", "BHG Financial"), false);
  assert.equal(companyNamesMatch("A1B", "A1B Technologies"), false);
  assert.equal(companyNamesMatch("BHG", "BHG Staffing"), false);
});

const hybrid = (jdText) => detectHybridOrOnsite({ title: "Software Engineer", jdText });

test("3b: in-office N days a week counts as hybrid", () => {
  for (const jd of [
    "This is a remote-friendly role with one day per week in the office in Chicago.",
    "You will work 2 days per week in the office.",
    "Expect 3 days per week onsite at our Austin campus.",
    "The team is in-office one day a week."
  ]) {
    assert.ok(hybrid(jd), jd);
  }
});

test("3b: fully remote wording is not hybrid", () => {
  for (const jd of ["This role is fully remote within the US.", "Work remotely from anywhere in the United States."]) {
    assert.equal(Boolean(hybrid(jd)), false, jd);
  }
});

const fed = (jdText) => detectFederalProject({ title: "Developer", company: "Acme", jdText });

test("3c: government contractor / federal customers / U.S. Government clients / Public Trust", () => {
  for (const jd of [
    "As a government contractor, Acme builds secure platforms for agencies.",
    "You will be supporting federal customers across the DoD.",
    "Our U.S. Government clients rely on this platform.",
    "Candidates must be able to obtain a Public Trust clearance."
  ]) {
    assert.ok(fed(jd), jd);
  }
});

test("3c: EEO boilerplate is not a federal project", () => {
  for (const jd of [
    "We comply with all government regulations regarding equal employment.",
    "As a government contractor, we are an equal opportunity employer."
  ]) {
    assert.equal(Boolean(fed(jd)), false, jd);
  }
});

const m = /\/\/ @pure-begin form-opener[^\n]*\n([\s\S]*?)\/\/ @pure-end form-opener/.exec(src);
const sandbox = { URL };
vm.runInNewContext(
  `${m[1]}\nthis.knownFormOpener = knownFormOpener;\nthis.isIndeedPreflightContinueText = isIndeedPreflightContinueText;`,
  sandbox
);

test("2: Indeed SmartApply preflight page gets the preflight opener; question modules do not", () => {
  const { knownFormOpener } = sandbox;
  assert.equal(knownFormOpener("https://smartapply.indeed.com/beta/indeedapply/form/preflight-check")?.kind, "indeed-preflight");
  assert.equal(knownFormOpener("https://smartapply.indeed.com/beta/indeedapply/form/preflight")?.kind, "indeed-preflight");
  assert.equal(knownFormOpener("https://smartapply.indeed.com/beta/indeedapply/form/questions-module/questions/1"), null);
  assert.equal(knownFormOpener("https://smartapply.indeed.com/beta/indeedapply/form/demographic-questions-module"), null);
});

test("2: preflight continue button text", () => {
  const { isIndeedPreflightContinueText: ok } = sandbox;
  assert.equal(ok("Continue to employer questions"), true);
  assert.equal(ok("Continue to the employer's questions"), true);
  assert.equal(ok("Continue"), true);
  assert.equal(ok("Continue to application"), true);
  assert.equal(ok("Continue with Google"), false);
  assert.equal(ok("Exit"), false);
});

test("2: clickEasyApplyEntry runs the preflight opener", () => {
  const start = src.indexOf("async function clickEasyApplyEntry");
  assert.ok(start > 0);
  const body = src.slice(start, start + 4000);
  assert.ok(body.includes(`kind === "indeed-preflight"`) && body.includes("openKnownApplicationForm()"));
});

test("4: Codex cover letter retries once, then goes to the ChatGPT fallback", () => {
  const timeout = new Error("Codex timed out after 180s");
  assert.equal(coverAttemptAction(timeout, { attempt: 1, hasFallback: true }), "retry");
  assert.equal(coverAttemptAction(timeout, { attempt: 2, hasFallback: true }), "fallback");
  assert.equal(coverAttemptAction(null, { attempt: 1, hasFallback: true }), "retry");
  assert.equal(coverAttemptAction(null, { attempt: 2, hasFallback: true }), "fallback");
  const cut = Object.assign(new Error("Codex cover letter incomplete after a retry"), { coverIncomplete: true });
  assert.equal(coverAttemptAction(cut, { attempt: 1, hasFallback: true }), "fallback");
});

test("4: message limit and control errors end the letter; no fallback keeps 3 attempts", () => {
  const limit = Object.assign(new Error("Codex: message limit"), { messageLimit: true });
  assert.equal(coverAttemptAction(limit, { attempt: 1, hasFallback: true }), "rethrow");
  assert.equal(coverAttemptAction(new Error("__SKIP__"), { attempt: 1, hasFallback: true }), "rethrow");
  const err = new Error("OpenAI request failed (500)");
  assert.equal(coverAttemptAction(err, { attempt: 2, hasFallback: false }), "retry");
  assert.equal(coverAttemptAction(err, { attempt: 3, hasFallback: false }), "rethrow");
  assert.equal(coverAttemptAction(null, { attempt: 3, hasFallback: false }), "stop");
});

test("4: background cover loop uses coverAttemptAction (no rethrow before the fallback)", () => {
  const start = bgSrc.indexOf("const useOpenAiCover");
  const loop = bgSrc.slice(start, bgSrc.indexOf("fallbackCoverLetter(coverPrompt)", start));
  assert.ok(loop.includes("coverAttemptAction(attemptErr"));
  assert.ok(!loop.includes("if (attempt === 3) throw attemptErr"));
});
