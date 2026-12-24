import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");
const m = /\/\/ @pure-begin history-block[^\n]*\n([\s\S]*?)\/\/ @pure-end history-block/.exec(src);
assert.ok(m, "history-block block not found in content/autofill.js");
const sb = {};
vm.runInNewContext(
  `${m[1]}\nthis.blockId = isHistoryBlockId; this.fact = isHistoryFactLabel; this.dates = historyFullDateValues; this.grad = graduationFieldKind;`,
  sb
);

test("Paylocity work / education ids are history-block ids; contact ids are not", () => {
  assert.equal(sb.blockId("workHistory.companyPhone.0"), true);
  assert.equal(sb.blockId("public-candidate-work-history-address-0-city"), true);
  assert.equal(sb.blockId("educationHistory.degreeId.0"), true);
  assert.equal(sb.blockId("txt-workHistory-startDate-0"), true);
  assert.equal(sb.blockId("info.firstName"), false);
  assert.equal(sb.blockId("public-site-address-us-state"), false);
});

test("employer facts the profile lacks are history-fact labels", () => {
  for (const l of [
    "Reason for Leaving",
    "Reasons for leaving",
    "Why did you leave?",
    "GPA",
    "Supervisor Name",
    "May we contact this employer?",
    "Employer Phone",
    "Company Address"
  ]) {
    assert.equal(sb.fact(l), true, l);
  }
  for (const l of ["Why are you interested in this role?", "Phone", "Address Line 1", "Company"]) {
    assert.equal(sb.fact(l), false, l);
  }
  assert.equal(sb.fact("Graduation Date"), false);
  assert.equal(sb.fact("Graduation Date", { text: true }), true);
});

test("start / end date boxes get MM/YYYY first, never a bare month name first", () => {
  const b = {
    month: "April",
    monthShort: "Apr",
    monthNum: "04",
    year: "2021",
    candidates: ["April", "Apr", "04", "4"],
    isoMonth: "2021-04",
    isoDate: "2021-04-01",
    display: "Apr 2021"
  };
  const text = sb.dates(b);
  assert.equal(text[0], "04/2021");
  assert.ok(text.indexOf("April") > text.indexOf("2021"));
  const native = sb.dates(b, { native: true });
  assert.equal(native[0], "2021-04");
  assert.equal(sb.dates({}).length, 0);
});

test("graduation field kinds", () => {
  assert.equal(sb.grad("Graduation Date"), "date");
  assert.equal(sb.grad("Date Graduated"), "date");
  assert.equal(sb.grad("Year Graduated"), "year");
  assert.equal(sb.grad("Graduation Year"), "year");
  assert.equal(sb.grad("Expected graduation"), "date");
  assert.equal(sb.grad("Did you graduate?"), "");
  assert.equal(sb.grad("School Name"), "");
});
