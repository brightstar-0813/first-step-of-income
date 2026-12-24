import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");
const m = /\/\/ @pure-begin placeholder-identity[^\n]*\n([\s\S]*?)\/\/ @pure-end placeholder-identity/.exec(src);
assert.ok(m, "placeholder-identity block not found in content/autofill.js");
const sandbox = {};
vm.runInNewContext(`${m[1]}\nthis.fn = placeholderIdentityKey;`, sandbox);
const fn = sandbox.fn;

// resolveApplicantValue is not a pure block; pull the function body out by its signature.
const r = /\r?\n  function resolveApplicantValue\(applicantInfo, key\) \{[\s\S]*?\r?\n  \}\r?\n/.exec(src);
assert.ok(r, "resolveApplicantValue not found in content/autofill.js");
const rs = { US_STATE_LABELS: {} };
vm.runInNewContext(`${r[0]}\nthis.resolve = resolveApplicantValue;`, rs);

test("Breezy placeholder-only Full Name maps to fullName (name='cName' is ignored)", () => {
  assert.equal(fn("Full Name"), "fullName");
  assert.equal(fn("Your full name"), "fullName");
  assert.equal(fn("First and Last Name"), "fullName");
  assert.equal(fn("First Name"), "firstName");
  assert.equal(fn("Last Name"), "lastName");
  assert.equal(fn("Email Address"), "email");
  assert.equal(fn("Phone Number"), "phone");
});

test("other placeholders do not map", () => {
  for (const ph of ["", "Type here...", "Referrer's full name", "Company name", "e.g. John Smith", "Search"]) {
    assert.equal(fn(ph), null, ph);
  }
});

test("fullName falls back to the profile's name when first/last are empty", () => {
  assert.equal(rs.resolve({ name: "Jordan Avery" }, "fullName"), "Jordan Avery");
  assert.equal(rs.resolve({ firstName: "Jordan", lastName: "Avery", name: "X" }, "fullName"), "Jordan Avery");
});
