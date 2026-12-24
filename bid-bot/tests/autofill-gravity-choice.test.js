import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");
const m = /\/\/ @pure-begin gravity-choice[^\n]*\n([\s\S]*?)\/\/ @pure-end gravity-choice/.exec(src);
assert.ok(m, "gravity-choice block not found in content/autofill.js");
const sandbox = {};
vm.runInNewContext(`${m[1]}\nthis.gravityChoiceQuestion = gravityChoiceQuestion;`, sandbox);
const { gravityChoiceQuestion } = sandbox;

// Gravity Forms radios: <div class="gfield"><label class="gfield_label">Gender<span>*</span></label>
// … <input type="radio" name="input_6"><label>Male</label> — the question is the gfield label.
test("gfield label → question without required markers", () => {
  assert.equal(gravityChoiceQuestion("Gender*"), "Gender");
  assert.equal(gravityChoiceQuestion("Race (Required)"), "Race");
  assert.equal(gravityChoiceQuestion("  Veteran   Status ✱ "), "Veteran Status");
});

test("empty / junk labels give no question", () => {
  assert.equal(gravityChoiceQuestion(""), "");
  assert.equal(gravityChoiceQuestion("*"), "");
  assert.equal(gravityChoiceQuestion("x".repeat(300)), "");
});

test("radio question lookup checks the Gravity field label first", () => {
  assert.match(src, /el\.closest\?\.\("\.gfield"\)[\s\S]{0,120}querySelector\?\.\("\.gfield_label"\)/);
});
