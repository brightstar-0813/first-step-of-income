import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// LF on read: a Windows checkout (core.autocrlf) has CRLF and the wiring checks below match on LF.
const src = readFileSync(join(root, "content/autofill.js"), "utf8").replace(/\r\n/g, "\n");
const m = /\/\/ @pure-begin choice-label-for[^\n]*\n([\s\S]*?)\/\/ @pure-end choice-label-for/.exec(src);
assert.ok(m, "choice-label-for block not found in content/autofill.js");

const sandbox = {
  CSS: { escape: (s) => String(s).replace(/([^\w-])/g, "\\$1") },
  cleanLabelText: (t) => String(t || "").replace(/\s+/g, " ").trim(),
  document: { querySelector: () => null }
};
vm.runInNewContext(`${m[1]}\nthis.choiceLabelByFor = choiceLabelByFor;`, sandbox);
const { choiceLabelByFor } = sandbox;

/** A page that holds one <label for="forId">text</label>. */
function pageWithLabel(forId, text, nested = []) {
  const asked = [];
  const label = { cloneNode: () => ({ textContent: text, querySelectorAll: () => nested }) };
  const expected = `label[for="${sandbox.CSS.escape(forId)}"]`;
  return {
    asked,
    querySelector(selector) {
      asked.push(selector);
      return selector === expected ? label : null;
    }
  };
}

test("Greenhouse checkbox group: the option text is the sibling label of question_<id>[]_<n>", () => {
  const page = pageWithLabel("question_101[]_7", "  Acme Cloud\n  Platform ");
  const box = { id: "question_101[]_7", name: "question_101[]", value: "7", getRootNode: () => page };
  assert.equal(choiceLabelByFor(box), "Acme Cloud Platform");
  // The brackets of the id are escaped in the selector.
  assert.equal(page.asked[0], 'label[for="question_101\\[\\]_7"]');
  // Another box of the same group has its own label.
  assert.equal(choiceLabelByFor({ id: "question_101[]_8", getRootNode: () => page }), "");
});

test("controls nested in the label are dropped; missing id / label / broken selector give no text", () => {
  let removed = 0;
  const nested = [{ remove: () => { removed += 1; } }];
  const page = pageWithLabel("opt_2", "Option B", nested);
  assert.equal(choiceLabelByFor({ id: "opt_2", getRootNode: () => page }), "Option B");
  assert.equal(removed, 1);
  assert.equal(choiceLabelByFor({ id: "", getRootNode: () => page }), "");
  assert.equal(choiceLabelByFor(null), "");
  // No getRootNode: falls back to the document (holds no such label here).
  assert.equal(choiceLabelByFor({ id: "opt_2" }), "");
  const broken = { querySelector: () => { throw new Error("bad selector"); } };
  assert.equal(choiceLabelByFor({ id: "opt_2", getRootNode: () => broken }), "");
});

test("wiring: grouped choices only, and Yes / No answers keep the old checkbox rule", () => {
  const optionFn = /function optionLabelFromChoice\(el\) \{([\s\S]*?)\n  \}\n/.exec(src);
  assert.ok(optionFn, "optionLabelFromChoice not found");
  // A lone checkbox keeps its old reading: the sibling label is used inside a group only.
  assert.ok(/if \(el && choiceGroupOf\(el\)\.length > 1\) \{\s*const own = choiceLabelByFor\(el\);/.test(optionFn[1]));
  const fillFn = /function fillCheckboxOrRadio\(el, value, key = null\) \{([\s\S]*?)\n  \}\n/.exec(src);
  assert.ok(fillFn, "fillCheckboxOrRadio not found");
  assert.ok(fillFn[1].includes('const ownLabel = isYesNoValue(value) ? "" : choiceLabelByFor(el);'));
  assert.ok(fillFn[1].includes("Boolean(ownLabel && optionMatchesAny(ownLabel, candidates, key))"));
  // The decline guard still runs before any tick.
  assert.ok(fillFn[1].indexOf("isEeoDeclineText(ownChoiceText)") < fillFn[1].indexOf("choiceLabelByFor(el)"));
});
