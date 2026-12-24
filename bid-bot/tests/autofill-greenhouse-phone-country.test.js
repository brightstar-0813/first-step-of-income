import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");
const m =
  /\/\/ @pure-begin greenhouse-phone-country[^\n]*\n([\s\S]*?)\/\/ @pure-end greenhouse-phone-country/.exec(src);
assert.ok(m, "greenhouse-phone-country block not found in content/autofill.js");
const sandbox = {};
vm.runInNewContext(
  `${m[1]}\nthis.isUsDialProfile = isUsDialProfile;\nthis.isPhoneCountrySelectId = isPhoneCountrySelectId;`,
  sandbox
);
const { isUsDialProfile, isPhoneCountrySelectId } = sandbox;

test("US profiles get the +1 phone country", () => {
  assert.equal(isUsDialProfile({ country: "United States" }), true);
  assert.equal(isUsDialProfile({ country: "USA" }), true);
  assert.equal(isUsDialProfile({ country: "US" }), true);
  assert.equal(isUsDialProfile({ country: "United States of America" }), true);
  assert.equal(isUsDialProfile({ country: "", phone: "+1 (555) 013-0280" }), true);
  assert.equal(isUsDialProfile({ country: "Canada", phone: "+1 416 555 0100" }), false);
  assert.equal(isUsDialProfile({ country: "Nepal" }), false);
  assert.equal(isUsDialProfile({ country: "", phone: "+977 98" }), false);
  assert.equal(isUsDialProfile({}), false);
});

test("phone-country react-select ids", () => {
  assert.equal(isPhoneCountrySelectId("country"), true);
  assert.equal(isPhoneCountrySelectId(" react-select-country-listbox "), true);
  assert.equal(isPhoneCountrySelectId("x react-select-country-input"), true);
  assert.equal(isPhoneCountrySelectId("phone_country_code"), true);
  assert.equal(isPhoneCountrySelectId("question_12345678"), false);
  assert.equal(isPhoneCountrySelectId("react-select-3-input"), false);
  assert.equal(isPhoneCountrySelectId("country_of_residence"), false);
  assert.equal(isPhoneCountrySelectId(""), false);
});
