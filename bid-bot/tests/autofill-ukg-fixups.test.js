import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");
const m = /\/\/ @pure-begin ukg-fixups[^\n]*\n([\s\S]*?)\/\/ @pure-end ukg-fixups/.exec(src);
assert.ok(m, "ukg-fixups block not found in content/autofill.js");
const sandbox = {};
vm.runInNewContext(
  `${m[1]}\nObject.assign(this, { isUkgHost, ukgNameParts, nameFieldKind, ukgNameFixValue, truncateAtBoundary, ukgFieldLimit });`,
  sandbox
);
const { isUkgHost, ukgNameParts, nameFieldKind, ukgNameFixValue, truncateAtBoundary, ukgFieldLimit } = sandbox;
const plain = (v) => JSON.parse(JSON.stringify(v));

test("UKG hosts", () => {
  assert.equal(isUkgHost("recruiting.ultipro.com"), true);
  assert.equal(isUkgHost("signin-us.ultipro.com"), true);
  assert.equal(isUkgHost("recruiting2.ukg.com"), true);
  assert.equal(isUkgHost("ultipro.com.evil.io"), false);
  assert.equal(isUkgHost("job-boards.greenhouse.io"), false);
});

test("name parts come from the profile, full name split only as fallback", () => {
  assert.deepEqual(plain(ukgNameParts({ firstName: "Jordan", lastName: "Avery" })), {
    first: "Jordan",
    last: "Avery"
  });
  assert.deepEqual(plain(ukgNameParts({ fullName: "Hollis M Smith" })), { first: "Hollis", last: "M Smith" });
  assert.deepEqual(plain(ukgNameParts({})), { first: "", last: "" });
});

test("First / Last field detection", () => {
  assert.equal(nameFieldKind("FirstName  First Name"), "first");
  assert.equal(nameFieldKind("given-name"), "first");
  assert.equal(nameFieldKind("txtFName"), "first");
  assert.equal(nameFieldKind("LastName Last Name"), "last");
  assert.equal(nameFieldKind("family-name"), "last");
  assert.equal(nameFieldKind("First and last name"), "");
  assert.equal(nameFieldKind("Preferred first name"), "");
  assert.equal(nameFieldKind("Middle name"), "");
  assert.equal(nameFieldKind("Company name"), "");
  assert.equal(nameFieldKind("email Email address"), "");
  assert.equal(nameFieldKind("first day available"), "");
});

test("full name in a split field is replaced; other values stay", () => {
  const parts = { first: "Jordan", last: "Avery" };
  assert.equal(ukgNameFixValue("first", "Jordan Avery", parts), "Jordan");
  assert.equal(ukgNameFixValue("last", " jordan  avery ", parts), "Avery");
  assert.equal(ukgNameFixValue("first", "", parts), "Jordan");
  assert.equal(ukgNameFixValue("first", "Jordan", parts), null);
  assert.equal(ukgNameFixValue("last", "Someone", parts), null);
  assert.equal(ukgNameFixValue("last", "Jordan Avery", { first: "Jordan", last: "" }), null);
});

test("truncateAtBoundary keeps a sentence or word boundary", () => {
  assert.equal(truncateAtBoundary("McLean, VA", 20), "McLean, VA");
  assert.equal(truncateAtBoundary("McLean, Virginia, United States", 20), "McLean, Virginia");
  const summary = `${"Salesforce developer with ten years of delivery. ".repeat(12)}Tail words here`;
  const out = truncateAtBoundary(summary, 500);
  assert.ok(out.length <= 500);
  assert.ok(out.endsWith("."));
  const words = "word ".repeat(200);
  const w = truncateAtBoundary(words, 500);
  assert.ok(w.length <= 500);
  assert.ok(w.endsWith("word"));
});

test("UltiPro limits: Application Summary 500, work-experience Location 20", () => {
  assert.equal(ukgFieldLimit("Application Summary"), 500);
  assert.equal(ukgFieldLimit("Location", () => "Work Experience Company Job Title Location"), 20);
  assert.equal(ukgFieldLimit("Location", () => "Your address City State"), 0);
  assert.equal(ukgFieldLimit("City"), 0);
});
