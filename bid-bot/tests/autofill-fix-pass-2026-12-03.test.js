import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";
import { contactScreenerAnswer, contactScreenerKey } from "../standard-answers.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");

function block(name, exportsList) {
  const m = new RegExp(`// @pure-begin ${name}[^\\n]*\\n([\\s\\S]*?)// @pure-end ${name}`).exec(src);
  assert.ok(m, `${name} block not found in content/autofill.js`);
  const sandbox = {};
  vm.runInNewContext(`${m[1]}\n${exportsList.map((fn) => `this.${fn} = ${fn};`).join("\n")}`, sandbox);
  return sandbox;
}

const { isPhoneWidgetSearchAttrs, isPhoneWidgetOptionAttrs } = block("phone-widget-search", [
  "isPhoneWidgetSearchAttrs",
  "isPhoneWidgetOptionAttrs"
]);
const { atWillAcknowledgementQuestion, pickAffirmativeAckIndex } = block("at-will-ack", [
  "atWillAcknowledgementQuestion",
  "pickAffirmativeAckIndex"
]);
const { isBareSendLabel, shareWidgetHint } = block("share-send", ["isBareSendLabel", "shareWidgetHint"]);

test("intl-tel-input search box is never a form field (Greenhouse #181)", () => {
  assert.equal(isPhoneWidgetSearchAttrs({ id: "iti-0__search-input" }), true);
  assert.equal(isPhoneWidgetSearchAttrs({ id: "iti-12__search-input" }), true);
  assert.equal(isPhoneWidgetSearchAttrs({ className: "iti__search-input" }), true);
  assert.equal(isPhoneWidgetSearchAttrs({ ariaControls: "iti-0__country-listbox" }), true);
  assert.equal(isPhoneWidgetSearchAttrs({ id: "phone", className: "iti__tel-input" }), false);
  assert.equal(isPhoneWidgetSearchAttrs({ id: "country", ariaControls: "react-select-country-listbox" }), false);
  assert.equal(isPhoneWidgetSearchAttrs({}), false);
});

test("intl-tel-input country options are recognised", () => {
  assert.equal(isPhoneWidgetOptionAttrs({ id: "iti-0__item-us" }), true);
  assert.equal(isPhoneWidgetOptionAttrs({ className: "iti__country iti__highlight" }), true);
  assert.equal(isPhoneWidgetOptionAttrs({ id: "react-select-country-option-3", className: "select__option" }), false);
});

test("at-will acknowledgement questions", () => {
  assert.equal(atWillAcknowledgementQuestion("I acknowledge that employment with Strata is at-will."), true);
  assert.equal(atWillAcknowledgementQuestion("Do you understand this is an at will position?"), true);
  assert.equal(atWillAcknowledgementQuestion("Employment at will acknowledgement *"), true);
  assert.equal(atWillAcknowledgementQuestion("Are you willing to relocate?"), false);
  assert.equal(atWillAcknowledgementQuestion("Where will you work?"), false);
  assert.equal(atWillAcknowledgementQuestion(""), false);
});

test("at-will pick is the affirmative option, never the negative one", () => {
  assert.equal(pickAffirmativeAckIndex(["Select...", "Yes", "No"]), 1);
  assert.equal(pickAffirmativeAckIndex(["I do not acknowledge", "I acknowledge"]), 1);
  assert.equal(pickAffirmativeAckIndex(["No, I don't understand", "Yes, I understand"]), 1);
  assert.equal(pickAffirmativeAckIndex(["I understand and agree"]), 0);
  assert.equal(pickAffirmativeAckIndex(["Decline", "No"]), -1);
  assert.equal(pickAffirmativeAckIndex([]), -1);
});

test("bare Send labels and share / alert widgets (Phenom false Submit)", () => {
  assert.equal(isBareSendLabel("Send"), true);
  assert.equal(isBareSendLabel(" send email "), true);
  assert.equal(isBareSendLabel("Send to a friend"), true);
  assert.equal(isBareSendLabel("Send application"), false);
  assert.equal(isBareSendLabel("Submit"), false);
  assert.equal(shareWidgetHint("phw-share-widget"), true);
  assert.equal(shareWidgetHint("job-alert-form"), true);
  assert.equal(shareWidgetHint("emailJobModal"), true);
  assert.equal(shareWidgetHint("talent-community-signup"), true);
  assert.equal(shareWidgetHint("application-form step-3"), false);
});

test("contact screener labels (Indeed SmartApply questions/1)", () => {
  assert.equal(contactScreenerKey("Phone"), "phone");
  assert.equal(contactScreenerKey("Mobile phone number *"), "phone");
  assert.equal(contactScreenerKey("What is your phone number?"), "phone");
  assert.equal(contactScreenerKey("State"), "state");
  assert.equal(contactScreenerKey("State/Province (required)"), "state");
  assert.equal(contactScreenerKey("City"), "city");
  assert.equal(contactScreenerKey("Postal code"), "zipCode");
  assert.equal(contactScreenerKey("ZIP / Postal code"), "zipCode");
  assert.equal(contactScreenerKey("What is your zip code?"), "zipCode");
  assert.equal(contactScreenerKey("Which state are you willing to relocate to?"), "");
  assert.equal(contactScreenerKey("Do you have a phone?"), "");
  assert.equal(contactScreenerKey("City you would like to work in"), "");
});

test("contact screener answers come only from the exact profile", () => {
  const info = { phone: "+1 555 0100", state: "VA", city: "Richmond", zipCode: "23220" };
  assert.equal(contactScreenerAnswer("phone", info), "+1 555 0100");
  assert.equal(contactScreenerAnswer("city", info), "Richmond");
  assert.equal(contactScreenerAnswer("zipCode", info), "23220");
  assert.equal(contactScreenerAnswer("zipCode", { zip: "23221" }), "23221");
  assert.equal(contactScreenerAnswer("state", info), "VA");
  assert.equal(contactScreenerAnswer("state", info, ["Virginia", "West Virginia"]), "Virginia");
  assert.equal(contactScreenerAnswer("state", { state: "Virginia" }, ["VA", "WV"]), "VA");
  assert.equal(contactScreenerAnswer("state", info, ["Texas"]), "");
  assert.equal(contactScreenerAnswer("phone", {}), "");
});
