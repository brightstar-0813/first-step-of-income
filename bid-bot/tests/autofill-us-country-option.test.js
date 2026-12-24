import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8").replace(/\r\n/g, "\n");
const m = /\/\/ @pure-begin us-country-option[^\n]*\n([\s\S]*?)\/\/ @pure-end us-country-option/.exec(src);
assert.ok(m, "us-country-option block not found in content/autofill.js");
const sb = {};
vm.runInNewContext(
  `${m[1]}\nthis.conflict = usCountryOptionConflict; this.exact = exactOptionIndex; this.isUs = isUsCountryName;`,
  sb
);

// Indeed SmartApply country picker order (Siemens #20, 2026-12-02).
const INDEED = ["United Kingdom", "United States Minor Outlying Islands", "United States", "Uruguay"];

test("a US answer never matches a US territory option", () => {
  for (const want of ["United States", "United States of America", "US", "USA"]) {
    assert.equal(sb.conflict("United States Minor Outlying Islands", want), true, want);
    assert.equal(sb.conflict("United States Virgin Islands", want), true, want);
    assert.equal(sb.conflict("United States", want), false, want);
    assert.equal(sb.conflict("United States of America", want), false, want);
    assert.equal(sb.conflict("USA", want), false, want);
  }
  // Someone who wants the islands still gets them.
  assert.equal(sb.conflict("United States Minor Outlying Islands", "United States Minor Outlying Islands"), false);
  assert.equal(sb.conflict("Guam", "Canada"), false);
});

test("the exact US option wins (native select texts and [role=option] listbox texts)", () => {
  assert.equal(sb.exact(INDEED, ["US", "United States", "United States of America"]), 2);
  assert.equal(sb.exact(["United States Minor Outlying Islands", "United States of America"], ["United States of America"]), 1);
  assert.equal(sb.exact(["Albania +355", "United States +1"], ["United States"]), 1);
  assert.equal(sb.exact(["West Virginia", "Virginia"], ["Virginia"]), 1);
  assert.equal(sb.exact(["Canada"], ["United States"]), -1);
  assert.equal(sb.isUs("The United States"), true);
  assert.equal(sb.isUs("United States Minor Outlying Islands"), false);
});

test("optionMatches and pickOptionIndex use the guard and the exact pick", () => {
  assert.match(src, /if \(usCountryOptionConflict\(optionText, desired\)\) return false;/);
  assert.match(src, /const exact = exactOptionIndex\(optionTexts\.map\(stripRequiredMarker\), candidates\.map\(stripRequiredMarker\)\);/);
  // fillSelect (native) and pickOptionNode (listbox / [role=option]) both go through pickOptionIndex.
  assert.match(src, /function pickOptionNode\(nodes, candidates, key = null\) \{\s*const i = pickOptionIndex\(/);
  assert.match(src, /selectOptions\[\s*pickOptionIndex\(/);
});
