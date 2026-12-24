import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");
const m = /\/\/ @pure-begin select-placeholder[^\n]*\n([\s\S]*?)\/\/ @pure-end select-placeholder/.exec(src);
assert.ok(m, "select-placeholder block not found in content/autofill.js");
const sb = {};
vm.runInNewContext(
  `${m[1]}\nthis.isPh = isSelectPlaceholderText; this.optEmpty = selectOptionIsEmpty; this.choice = customSelectChoiceText;`,
  sb
);

test("Breezy 'Select an option…' and other prompt rows are placeholders", () => {
  for (const t of [
    "",
    "Select an option…",
    "Select an option...",
    "Select...",
    "Please select",
    "Choose one",
    "-- Select --",
    "---",
    "Select your answer",
    "Pick one",
    "Nothing selected"
  ]) {
    assert.equal(sb.isPh(t), true, t);
  }
});

test("real answers are not placeholders", () => {
  for (const t of ["Yes", "No", "United States", "Selected candidates only", "Choose Life Inc", "LinkedIn"]) {
    assert.equal(sb.isPh(t), false, t);
  }
});

test("selectOptionIsEmpty: placeholder text or a blank first 'Something…' row", () => {
  assert.equal(sb.optEmpty({ text: "Select an option…", value: "x", index: 0 }), true);
  assert.equal(sb.optEmpty({ text: "Your answer…", value: "", index: 0 }), true);
  assert.equal(sb.optEmpty({ text: "Your answer…", value: "a", index: 0 }), false);
  assert.equal(sb.optEmpty({ text: "Yes", value: "", index: 1 }), false);
  assert.equal(sb.optEmpty(null), true);
});

test("customSelectChoiceText: a shown value counts, prompts and errors do not", () => {
  assert.equal(sb.choice("United States"), true);
  assert.equal(sb.choice("Select..."), false);
  assert.equal(sb.choice("No Results Found"), false);
  assert.equal(sb.choice(""), false);
  assert.equal(sb.choice("x".repeat(120)), false);
});
