import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");
const m = /\/\/ @pure-begin gravity-name[^\n]*\n([\s\S]*?)\/\/ @pure-end gravity-name/.exec(src);
assert.ok(m, "gravity-name block not found in content/autofill.js");
const sandbox = {};
vm.runInNewContext(`${m[1]}\nthis.gravityNameSubKey = gravityNameSubKey;`, sandbox);
const { gravityNameSubKey } = sandbox;

// Turnberry #140 markup: <span id="input_3_1_3_container" class="name_first"><input name="input_1.3"><label>First</label></span>
test("Gravity Forms name sub-inputs map to first / middle / last", () => {
  assert.equal(gravityNameSubKey({ name: "input_1.3", containerClass: "name_first" }), "firstName");
  assert.equal(gravityNameSubKey({ name: "input_1.4", containerClass: "name_middle" }), "middleName");
  assert.equal(gravityNameSubKey({ name: "input_1.6", containerClass: "name_last" }), "lastName");
});

test("input name alone is enough when the wrapper class is missing", () => {
  assert.equal(gravityNameSubKey({ name: "input_7.3" }), "firstName");
  assert.equal(gravityNameSubKey({ name: "input_7.6" }), "lastName");
});

test("prefix / suffix / unrelated inputs get no key", () => {
  assert.equal(gravityNameSubKey({ name: "input_1.2", containerClass: "name_prefix_select" }), null);
  assert.equal(gravityNameSubKey({ name: "input_1.8", containerClass: "name_suffix" }), null);
  assert.equal(gravityNameSubKey({ name: "input_2" }), null);
  assert.equal(gravityNameSubKey({}), null);
});
