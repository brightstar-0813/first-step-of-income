import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");
const m = /\/\/ @pure-begin city-state[^\n]*\n([\s\S]*?)\/\/ @pure-end city-state/.exec(src);
assert.ok(m, "city-state block not found in content/autofill.js");
const sandbox = {};
vm.runInNewContext(`${m[1]}\nthis.cityStateValue = cityStateValue;`, sandbox);
const { cityStateValue } = sandbox;
const LABELS = { MI: "Michigan", TX: "Texas" };

// Breezy "Current City, State" got only the state (2026-11-29).
test("city + state code → 'City, ST'", () => {
  assert.equal(cityStateValue("Muskegon", "MI", LABELS), "Muskegon, MI");
  assert.equal(cityStateValue(" Austin ", "tx", LABELS), "Austin, TX");
});

test("full state name becomes its USPS code", () => {
  assert.equal(cityStateValue("Muskegon", "Michigan", LABELS), "Muskegon, MI");
});

test("missing parts fall back to what is known", () => {
  assert.equal(cityStateValue("Muskegon", "", LABELS), "Muskegon");
  assert.equal(cityStateValue("", "MI", LABELS), "MI");
  assert.equal(cityStateValue("", "", LABELS), "");
  assert.equal(cityStateValue("Toronto", "Ontario", LABELS), "Toronto, Ontario");
});

test("'Current City, State' maps to the combined key, plain City / State do not", () => {
  assert.match(src, /cityState: \["city state", "city and state"/);
  assert.match(src, /key === "cityState" && onPrimary\) score \+= 400/);
});
