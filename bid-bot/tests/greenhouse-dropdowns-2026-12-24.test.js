/** Affirm (Greenhouse) 2026-12-24: three required dropdowns stayed empty and the batch paused. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { priorEmploymentOption, splitPersonLocation } from "../standard-answers.js";

const src = readFileSync(new URL("../content/autofill.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const fn = (name) => {
  const m = new RegExp(`\\n  (?:async )?function ${name}\\([\\s\\S]*?\\n  }\\n`).exec(src);
  assert.ok(m, `${name} not found`);
  return m[0];
};

test("a country is never the state; a bare state name is", () => {
  assert.deepEqual(splitPersonLocation("New York, United States"), { city: "New York", state: "New York", country: "United States" });
  assert.deepEqual(splitPersonLocation("Texas, USA"), { city: "", state: "Texas", country: "USA" });
  assert.deepEqual(splitPersonLocation("Springfield, United States"), { city: "Springfield", state: "", country: "United States" });
  assert.deepEqual(splitPersonLocation("Springfield, IL"), { city: "Springfield", state: "IL", country: "" });
  assert.deepEqual(splitPersonLocation("Springfield, Illinois, United States"), { city: "Springfield", state: "Illinois", country: "United States" });
  assert.deepEqual(splitPersonLocation(""), { city: "", state: "", country: "" });
});

test("prior employment: the one option that denies it", () => {
  const list = ["I have not previously been employed at Acme", "I have been employed at Acme as a full-time employee", "I have been employed at Acme as an intern"];
  assert.equal(priorEmploymentOption(list), list[0]);
  assert.equal(priorEmploymentOption(["Never worked here", "Worked here before"]), "Never worked here");
  assert.equal(priorEmploymentOption(["Employed as staff", "Employed as contractor", "I prefer not to say if I worked here"]), "");
  assert.equal(priorEmploymentOption(["Not employed", "Never employed"]), "");       // not one clear answer
  assert.equal(priorEmploymentOption(["Acme blog", "Job fair"]), "");
});

test("a long question in the field's own label is read, options and short labels are not", () => {
  const long = "Will you require immigration sponsorship at any point in the future to maintain authorization to work in the United States?";
  const box = { textFromLabelElement: (l) => l?.text || "", isPageChromeLabel: () => false, labelByForId: (el) => el.label };
  vm.runInNewContext(`${fn("longOwnLabelFor")}\nthis.f = longOwnLabelFor;`, box);
  assert.equal(box.f({ id: "q1", type: "text", label: { text: long } }), long);
  assert.equal(box.f({ id: "q1", type: "radio", label: { text: long } }), "");
  assert.equal(box.f({ id: "q1", type: "text", label: { text: "x".repeat(401) } }), "");
  assert.equal(box.f({ id: "q1", type: "text", label: null }), "");
  assert.match(src, /nearestOwnFieldLabel\(el\) \|\| longOwnLabelFor\(el\)/);
});

test("options of another control's open menu are not this control's", () => {
  const other = { contains: () => false }, owner = { contains: () => false };
  const box = { CSS: { escape: (s) => s }, document: { querySelectorAll: () => [other] } };
  vm.runInNewContext(`${fn("isOtherControlsOption")}\nthis.f = isOtherControlsOption;`, box);
  const option = { closest: () => ({ id: "list-1" }) };
  assert.equal(box.f(option, owner), true);
  assert.equal(box.f(option, other), false);
  assert.equal(box.f({ closest: () => null }, owner), false);
  assert.match(src, /waitForOptions\(8, 80, el\)/);
});
