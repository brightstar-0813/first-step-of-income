/** Set-aside rows, one-time answers and required data-consent boxes (2026-12-24). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { holdsAfterStart } from "../apply-tab-hold.js";
import { builtRowHasApplyAttemptsLeft, handSkipPatch } from "../hand-skip.js";
import {
  CLEAR_SET_ASIDE, isOnByDefault, normalizeRelocate, openSetAsideCount, releaseLostSetAside,
  setAsidePatch, withStandingAnswers
} from "../set-aside.js";

const row = (csvRow, extra = {}) => ({ csvRow, status: "done", hasFiles: true, jdLink: "https://x.test/j", applyAttempts: 1, ...extra });

test("a set-aside row is not re-opened, on Start or by the running batch, until it is released", () => {
  assert.equal(builtRowHasApplyAttemptsLeft(row(1)), true);
  const aside = row(1, setAsidePatch(["Relocate?", ""], 5));
  assert.deepEqual(aside.setAsideLabels, ["Relocate?"]);
  assert.equal(builtRowHasApplyAttemptsLeft(aside), false);
  assert.deepEqual(Object.keys(holdsAfterStart({ 9: { csvRow: 1 }, 8: { csvRow: 2 } }, [aside, row(2)])), ["9"]);
  assert.equal(builtRowHasApplyAttemptsLeft({ ...aside, ...CLEAR_SET_ASIDE }), true);
});

test("only open, unfinished set-aside rows count towards the limit", () => {
  const queue = [row(1, { setAside: true }), row(2, { setAside: true }), row(3, { setAside: true, applied: true }), row(4)];
  const holds = { 11: { csvRow: 1 }, 13: { csvRow: 3 }, 14: { csvRow: 4 } };
  assert.equal(openSetAsideCount(queue, holds), 1);
  assert.equal(openSetAsideCount(queue, {}), 0);
  assert.equal({ ...queue[0], ...handSkipPatch(queue[0], "Skipped — x") }.setAside, false);
});

test("Start releases a set-aside row whose tab is gone, and nothing else", () => {
  const queue = [row(1, { setAside: true }), row(2, { setAside: true }), row(3, { setAside: true, skippedByHand: true }), row(4)];
  const next = releaseLostSetAside(queue, ["1"]);
  assert.deepEqual(next.map((j) => Boolean(j.setAside)), [true, false, true, false]);
  assert.equal(next[0], queue[0]);
});

test("one-time answers: relocation is never assumed, consent is on unless turned off", () => {
  assert.equal(normalizeRelocate("maybe"), "");
  const base = { willingToRelocate: "" };
  assert.deepEqual(withStandingAnswers(base, { relocateMap: { a: "yes" }, personId: "b" }), { willingToRelocate: "", requiredDataConsent: "yes" });
  assert.equal(withStandingAnswers(base, { relocateMap: { a: "yes" }, personId: "a" }).willingToRelocate, "yes");
  assert.equal(withStandingAnswers({ willingToRelocate: "yes" }, { relocateMap: { a: "no" }, personId: "a" }).willingToRelocate, "no");
  assert.equal(withStandingAnswers(base, { dataConsent: false }).requiredDataConsent, "no");
  assert.equal(isOnByDefault(undefined), true);
});

test("data consent: only boxes about processing or keeping the application data", () => {
  const src = readFileSync(new URL("../content/autofill.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const block = /\/\/ @pure-begin data-consent[^\n]*\n([\s\S]*?)\/\/ @pure-end data-consent/.exec(src)[1];
  const box = {};
  vm.runInNewContext(`${block}\nthis.f = isDataConsentText;`, box);
  for (const t of [
    "gdpr_demographic_data_consent_given_1",
    "By checking this box, I consent to Acme collecting, processing, and storing the demographic data provided in the survey",
    "I agree that Acme may retain my personal data for up to 2 years"
  ]) assert.equal(box.f(t), true, t);
  for (const t of [
    "I consent to receive SMS messages about my personal data being processed",
    "I agree to marketing emails using my personal information",
    "I authorize a background check using my personal information",
    "I certify that my personal information is correct and agree to its use",
    "I agree to the arbitration agreement",
    "Do you use Python to process data?"
  ]) assert.equal(box.f(t), false, t);
});

test("each batch pause site tries to set the row aside first", () => {
  const src = readFileSync(new URL("../background.js", import.meta.url), "utf8");
  assert.equal((src.match(/needsPause && !\(await setAsideFailedApply\(applyRes, \w+\.csvRow\)\)/g) || []).length, 3);
  assert.equal(/if \(applyRes\?\.needsPause\) \{/.test(src), false);
});
