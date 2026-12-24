import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const src = readFileSync(new URL("../background.js", import.meta.url), "utf8");

test("auto-resume paths keep the rate-limit count (resumed: true)", () => {
  const resumes = src.match(/runBatchLoop\([^)]*(?:\([^)]*\))?[^)]*\{ resumed: true \}\)/g) || [];
  assert.equal(resumes.length, 2);
  assert.match(src, /if \(!resumed\) \{\s*rateLimitHitsThisBatch = 0;/);
});

test("every rate-limit hit goes through noteRateLimitHit (persisted to storage.session)", () => {
  const raw = src.match(/rateLimitHitsThisBatch \+= 1/g) || [];
  assert.equal(raw.length, 1, "only inside noteRateLimitHit");
  assert.match(src, /function noteRateLimitHit\(\) \{[^}]*persistRateLimitState\(\);/);
});

test("empty catches report to the swallowed-error ring buffer", () => {
  assert.match(src, /installSwallowedErrorHook\(\);/);
  assert.doesNotMatch(src, /catch\s*\{\s*(?:\/\*[^*]*\*\/|\/\/[^\n]*)\s*\}/);
});

test("content script and popup report ignored errors too", () => {
  const silent = /catch\s*\{\s*(?:\/\*[^*]*\*\/|\/\/[^\n]*)\s*\}/;
  for (const file of ["../content/autofill.js", "../popup.js", "../autofill-runner.js"]) {
    const text = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(text, silent, file);
  }
  const content = readFileSync(new URL("../content/autofill.js", import.meta.url), "utf8");
  assert.match(content, /globalThis\.__bbSwallowed = /);
  assert.match(src, /get_swallowed_errors\(message, sender, sendResponse[\s\S]{0,400}allFrames: true/);
});
