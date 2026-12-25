import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../content/autofill.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const start = src.indexOf("  function isCustomSelectShowingChoice(el) {");
const body = src.slice(start, src.indexOf("\n  }\n", start) + 5);
const showsChoice = new Function(
  "customSelectChoiceText", "document", "selectedOptionIsEmpty",
  `${body}; return isCustomSelectShowingChoice;`
)((t) => String(t).trim(), { body: null }, () => true);

/** Greenhouse: the input is itself role=combobox; the picked city is a sibling of its container. */
function greenhouseInput(choice) {
  const control = {
    querySelectorAll: () => (choice == null ? [] : [{ textContent: choice }])
  };
  const input = {
    tagName: "INPUT", type: "text", value: "",
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: (css) => (css.includes("select__control") ? control : input)
  };
  return input;
}

test("a picked city in a Greenhouse dropdown is not a missing answer", () => {
  assert.equal(showsChoice(greenhouseInput("Springfield, United States")), true);
});

test("an empty Greenhouse dropdown is still a missing answer", () => {
  assert.equal(showsChoice(greenhouseInput(null)), false);
  assert.equal(showsChoice(greenhouseInput("  ")), false);
});
