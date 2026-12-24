import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");

function pull(re, name) {
  const r = re.exec(src);
  assert.ok(r, `${name} not found in content/autofill.js`);
  return r[0];
}

// resolveApplicantValue: standard answers for blank profile keys.
const resolveSrc = pull(/\r?\n  function resolveApplicantValue\(applicantInfo, key\) \{[\s\S]*?\r?\n  \}\r?\n/, "resolveApplicantValue");
const rs = { US_STATE_LABELS: {} };
// resolveApplicantValue skips stand-in profile values via the fill-value-sanity block.
const sanitySrc = pull(/\/\/ @pure-begin fill-value-sanity[\s\S]*?\/\/ @pure-end fill-value-sanity/, "fill-value-sanity");
vm.runInNewContext(`${sanitySrc}\n${resolveSrc}\nthis.resolve = resolveApplicantValue;`, rs);

test("applied / worked before = No, salary type = yearly, start date = today", () => {
  assert.equal(rs.resolve({}, "workedForCompanyBefore"), "no");
  assert.equal(rs.resolve({ workedForCompanyBefore: "yes" }, "workedForCompanyBefore"), "yes");
  assert.equal(rs.resolve({}, "salaryType"), "yearly");
  const d = new Date();
  const today = `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}/${d.getFullYear()}`;
  assert.equal(rs.resolve({}, "earliestStartDate"), today);
  assert.equal(rs.resolve({ earliestStartDate: "01/05/2027" }, "earliestStartDate"), "01/05/2027");
});

test("no default is invented for EEO or SMS-like keys", () => {
  for (const k of ["gender", "raceEthnicity", "veteranStatus", "disabilityStatus", "smsConsent", "gpa"]) {
    assert.equal(rs.resolve({}, k), "", k);
  }
});

// Breezy cName: a placeholder that names an identity field beats the short-token tracker rule.
const pure = /\/\/ @pure-begin placeholder-identity[^\n]*\n([\s\S]*?)\/\/ @pure-end placeholder-identity/.exec(src);
assert.ok(pure, "placeholder-identity block not found");
const noiseLabel = pull(/\r?\n  function isTrackingNoiseLabel\(text\) \{[\s\S]*?\r?\n  \}\r?\n/, "isTrackingNoiseLabel");
const noiseControl = pull(/\r?\n  function isTrackingNoiseControl\(el, label = ""\) \{[\s\S]*?\r?\n  \}\r?\n/, "isTrackingNoiseControl");
const tn = {
  cleanLabelText: (t) => String(t || "").replace(/\s+/g, " ").trim(),
  isReactSelectInput: () => false,
  looksLikeCombobox: () => false,
  window: {
    innerHeight: 900,
    getComputedStyle: () => ({ opacity: "1", position: "static" })
  }
};
vm.runInNewContext(`${pure[1]}\nfunction isPhoneWidgetSearchInput() { return false; }\n${noiseLabel}\n${noiseControl}\nthis.noise = isTrackingNoiseControl;`, tn);

function fakeInput(attrs) {
  return {
    name: attrs.name || "",
    id: attrs.id || "",
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    closest: () => null,
    getBoundingClientRect: () => ({ width: 200, height: 30, top: 10, bottom: 40, left: 0, right: 200 })
  };
}

test("Breezy cName with a Full Name placeholder is a real field", () => {
  assert.equal(tn.noise(fakeInput({ name: "cName", placeholder: "Full Name" }), ""), false);
});

test("a short tracker token without an identity placeholder stays noise", () => {
  assert.equal(tn.noise(fakeInput({ name: "cid" }), ""), true);
});
