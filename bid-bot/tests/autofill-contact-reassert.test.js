import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");
const m = /\/\/ @pure-begin contact-reassert[^\n]*\n([\s\S]*?)\/\/ @pure-end contact-reassert/.exec(src);
assert.ok(m, "contact-reassert block not found in content/autofill.js");
const sb = {};
vm.runInNewContext(`${m[1]}\nthis.fn = contactNeedsReassert;`, sb);
const fn = sb.fn;

test("a resume parse that split the email is refilled", () => {
  assert.equal(fn("email", "jane.do e@exam ple.com", "jane.doe@example.com"), true);
  assert.equal(fn("email", "Jane.Doe@Example.com", "jane.doe@example.com"), false);
  assert.equal(fn("email", "other@example.com", "jane.doe@example.com"), true);
});

test("names: split words are refilled, the same name is left alone", () => {
  assert.equal(fn("fullName", "Jane Do e", "Jane Doe"), true);
  assert.equal(fn("fullName", "Jane Doe", "Jane Doe"), false);
  assert.equal(fn("firstName", "Ja ne", "Jane"), true);
});

test("phone compares digits; a +1 on one side is fine", () => {
  assert.equal(fn("phone", "(555) 010-0199", "5550100199"), false);
  assert.equal(fn("phone", "+1 555 010 0199", "555-010-0199"), false);
  assert.equal(fn("phone", "555 010 01 99 extra 7", "5550100199"), true);
});

test("empty field is filled; empty profile value never overwrites", () => {
  assert.equal(fn("email", "", "jane.doe@example.com"), true);
  assert.equal(fn("email", "x@y.z", ""), false);
});
