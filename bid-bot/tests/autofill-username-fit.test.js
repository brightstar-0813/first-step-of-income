import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");
const m = /\/\/ @pure-begin username-fit[^\n]*\n([\s\S]*?)\/\/ @pure-end username-fit/.exec(src);
assert.ok(m, "username-fit block not found in content/autofill.js");
const sandbox = {};
vm.runInNewContext(`${m[1]}\nthis.fitUsernameToField = fitUsernameToField;`, sandbox);
const { fitUsernameToField } = sandbox;

test("plain username fields keep the email", () => {
  assert.equal(fitUsernameToField("jane.doe@example.com", {}), "jane.doe@example.com");
  assert.equal(fitUsernameToField("jane.doe@example.com", { maxLength: 100 }), "jane.doe@example.com");
  assert.equal(fitUsernameToField("jane.doe@example.com", { type: "email", maxLength: 10 }), "jane.doe@example.com");
  assert.equal(fitUsernameToField("janedoe", { maxLength: 18 }), "janedoe");
});

test("maxlength too short → local part, alphanumerics only, clamped", () => {
  assert.equal(fitUsernameToField("jane.doe_1@example.com", { maxLength: 18 }), "janedoe1");
  assert.equal(fitUsernameToField("averyveryverylongname.x@example.com", { maxLength: 18 }), "averyveryverylongn");
});

test("pattern rejecting '@' → local part", () => {
  assert.equal(fitUsernameToField("jane.doe1@example.com", { pattern: "[A-Za-z0-9]{8,18}" }), "janedoe1");
  assert.equal(fitUsernameToField("jane@example.com", { pattern: "[^@]+@[^@]+" }), "jane@example.com");
});

test("AppOne hint '8-18 characters, letters and numbers' → local part, padded with the mail domain", () => {
  const hint = "Username (must be 8-18 characters, letters and numbers only)";
  assert.equal(fitUsernameToField("jane.doe1@example.com", { hint }), "janedoe1");
  assert.equal(fitUsernameToField("sam@gmail.com", { hint }), "samgmail");
});
