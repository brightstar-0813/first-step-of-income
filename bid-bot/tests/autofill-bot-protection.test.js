import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8").replace(/\r\n/g, "\n");
const m = /\/\/ @pure-begin bot-protection[^\n]*\n([\s\S]*?)\/\/ @pure-end bot-protection/.exec(src);
assert.ok(m, "bot-protection block not found in content/autofill.js");
const sandbox = {};
vm.runInNewContext(`${m[1]}\nthis.botProtectionPageReason = botProtectionPageReason;`, sandbox);
const { botProtectionPageReason } = sandbox;

test("Cloudflare interstitials are a CAPTCHA / bot-protection blocker", () => {
  const cases = [
    { title: "Just a moment...", text: "www.indeed.com Verifying you are human. This may take a few seconds." },
    { title: "Just a moment...", text: "" },
    { title: "Indeed", text: "Additional Verification Required. Your Ray ID for this request is 8f1a. Need more help?" },
    { title: "Attention Required! | Cloudflare", text: "Sorry, you have been blocked" },
    { title: "", text: "Sorry, you have been blocked. You are unable to access indeed.com. Cloudflare Ray ID: 1" },
    { title: "www.example.com", text: "Checking if the site connection is secure. Performance & security by Cloudflare" }
  ];
  for (const c of cases) {
    assert.match(botProtectionPageReason(c), /^CAPTCHA \/ bot protection/, JSON.stringify(c));
  }
});

test("normal job / form pages are not bot-protection pages", () => {
  assert.equal(botProtectionPageReason({ title: "Data Engineer - Acme | Indeed.com", text: "Apply now. Full job description ..." }), "");
  // A long job description that mentions a human-verification step is not a block page.
  const jd = `${"We build fraud tooling and you will design flows that verify you are human. ".repeat(40)}`;
  assert.equal(botProtectionPageReason({ title: "Fraud Engineer", text: jd }), "");
  assert.equal(botProtectionPageReason({ title: "Moments of Truth - Careers", text: "Apply" }), "");
  assert.equal(botProtectionPageReason({}), "");
});

test("wired into detectPageBlocker before any other check, and the runner marks it a captcha pause", () => {
  const body = /function detectPageBlocker\(\) \{([\s\S]*?)if \(isWorkdayPage\(\)\)/.exec(src);
  assert.ok(body && /botProtectionPageReason\(/.test(body[1]));
  const runner = readFileSync(join(root, "autofill-runner.js"), "utf8");
  assert.ok(runner.includes(`summary.pauseKind = "captcha"`) && runner.includes("bot protection"));
});
