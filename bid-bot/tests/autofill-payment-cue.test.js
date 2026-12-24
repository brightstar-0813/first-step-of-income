/**
 * Submit probe: "Pay Now" / "Make a payment" count as a form step only inside the application
 * form or the iCIMS content iframe (Q76, user 12-05). A firm's page-wide bill-pay nav link gave
 * "Reached Submit (Pay Now)" on an iCIMS careers page (2026-12-03).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8").replace(/\r\n/g, "\n");
const m = /\/\/ @pure-begin payment-cue[^\n]*\n([\s\S]*?)\/\/ @pure-end payment-cue/.exec(src);
assert.ok(m, "payment-cue block not found");
const pc = {};
vm.runInNewContext(
  `${m[1]}\nObject.assign(out, { isPaymentCueLabel, paymentCueCounts, isIcimsContentFrameInfo });`,
  { out: pc, URL }
);

test("payment cue labels", () => {
  for (const t of ["Pay Now", "Make a payment", "Make Payment", "Pay my bill", "Pay Online", "Pay Your Invoice"]) {
    assert.equal(pc.isPaymentCueLabel(t), true, t);
  }
  for (const t of ["Submit", "Submit application", "Apply now", "Next", "Pay transparency notice"]) {
    assert.equal(pc.isPaymentCueLabel(t), false, t);
  }
});

test("a page-wide nav / header / footer Pay Now link never counts", () => {
  assert.equal(pc.paymentCueCounts({ inChrome: true }), false);
  assert.equal(pc.paymentCueCounts({ inChrome: true, inForm: true }), false);
  assert.equal(pc.paymentCueCounts({ inChrome: true, inIcimsFrame: true }), false);
  assert.equal(pc.paymentCueCounts({}), false);
});

test("a payment step inside the application form or the iCIMS content frame still counts (blocks)", () => {
  assert.equal(pc.paymentCueCounts({ inForm: true }), true);
  assert.equal(pc.paymentCueCounts({ inIcimsFrame: true }), true);
  assert.equal(pc.isIcimsContentFrameInfo({ frameId: "icims_content_iframe" }), true);
  assert.equal(pc.isIcimsContentFrameInfo({ frameName: "icims_content_iframe" }), true);
  assert.equal(
    pc.isIcimsContentFrameInfo({ href: "https://careers-firm.icims.com/jobs/1234/job?in_iframe=1" }),
    true
  );
  assert.equal(pc.isIcimsContentFrameInfo({ href: "https://careers-firm.icims.com/jobs/1234/job" }), false);
  assert.equal(pc.isIcimsContentFrameInfo({ href: "https://www.firm.com/careers" }), false);
});

test("wiring: findActionButton drops payment cues outside the form; nothing else loosened", () => {
  assert.match(src, /if \(!autoCls && isPaymentCueOutsideForm\(btn, text\)\) continue;/);
  assert.match(src, /return !paymentCueCounts\(\{ inChrome, inForm, inIcimsFrame \}\);/);
  // Non-payment labels are never filtered by this check.
  assert.match(src, /function isPaymentCueOutsideForm\(btn, text\) \{\n\s+if \(!isPaymentCueLabel\(text\)\) return false;/);
});
