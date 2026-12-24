import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");
const m = /\/\/ @pure-begin phone-dial[^\n]*\n([\s\S]*?)\/\/ @pure-end phone-dial/.exec(src);
assert.ok(m, "phone-dial block not found in content/autofill.js");
const sandbox = {};
vm.runInNewContext(
  `${m[1]}\nthis.looksLikeMaskedPhone = looksLikeMaskedPhone; this.phoneReadBackMatches = phoneReadBackMatches; this.usNationalPhone = usNationalPhone;`,
  sandbox
);
const { looksLikeMaskedPhone, phoneReadBackMatches, usNationalPhone } = sandbox;

// Fixtures = facts maskedPhoneFacts() reads from real inputs.
const gravityTurnberry = { inGravityPhone: true, placeholder: "", maxLength: 0, className: "large" };
const placeholderMask = { placeholder: "(___) ___-____" };
const nineMask = { placeholder: "(999) 999-9999" };
const inputmaskAttr = { hasMaskAttr: true };
const max14 = { maxLength: 14 };
const cleaveClass = { className: "form-control cleave-phone cleave" };
const plainTel = { placeholder: "Phone number", maxLength: 0, className: "input" };
const examplePh = { placeholder: "e.g. 555-123-4567" };

test("masked phone inputs are recognised", () => {
  for (const f of [gravityTurnberry, placeholderMask, nineMask, inputmaskAttr, max14, cleaveClass]) {
    assert.equal(looksLikeMaskedPhone(f), true, JSON.stringify(f));
  }
});

test("plain phone inputs are not treated as masked", () => {
  assert.equal(looksLikeMaskedPhone(plainTel), false);
  assert.equal(looksLikeMaskedPhone(examplePh), false);
  assert.equal(looksLikeMaskedPhone({}), false);
});

test("read-back must hold the same 10 US digits", () => {
  const want = usNationalPhone("+1 (555) 013-0280");
  assert.equal(want, "5550130280");
  assert.equal(phoneReadBackMatches(want, "(555) 013-0280"), true);
  assert.equal(phoneReadBackMatches(want, "+1 (555) 013-0280"), true);
  assert.equal(phoneReadBackMatches(want, "5550130280"), true);
  // Turnberry #140: the mask ate the country code.
  assert.equal(phoneReadBackMatches(want, "(170) 370-5218"), false);
  assert.equal(phoneReadBackMatches(want, "(703) 705-218"), false);
  assert.equal(phoneReadBackMatches("", "anything"), true);
});
