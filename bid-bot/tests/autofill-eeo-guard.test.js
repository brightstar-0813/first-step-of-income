import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";
import { isEeoDeclineAnswer, shouldExcludeFromAiAndBank } from "../autofill-junk.js";
import { personToApplicantInfo } from "../profiles.js";

// content/autofill.js is one IIFE (also injected alone), so the pure blocks are cut out and run here.
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");
function block(name) {
  const m = new RegExp(`// @pure-begin ${name}[^\\n]*\\n([\\s\\S]*?)// @pure-end ${name}`).exec(src);
  assert.ok(m, `${name} block not found in content/autofill.js`);
  return m[1];
}
const sandbox = {};
vm.runInNewContext(
  `${block("option-polarity")}\n${block("eeo-guard")}\n` +
    "this.api = { EEO_FILL_KEYS, isEeoDeclineText, isEeoDeclineToken, isEeoContextText, stripEeoQualifier, isEeoPlaceholderText, eeoSelfIdVerdict, optionPolarityConflict };",
  sandbox
);
const g = sandbox.api;
const loose = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// ADP Workforce Now Voluntary Self-ID (#130, 2026-11-29) — option texts as the page shows them.
const ADP = {
  gender: ["--Select One--", "Man/Male", "Woman/Female", "I do not wish to self-identify"],
  race: [
    "--Select One--",
    "American Indian or Alaska Native (Not Hispanic or Latino)",
    "Asian (Not Hispanic or Latino)",
    "Black or African American (Not Hispanic or Latino)",
    "White (Not Hispanic or Latino)",
    "Two or More Races (Not Hispanic or Latino)",
    "I do not wish to self-identify"
  ],
  veteran: [
    "--Select One--",
    "I identify as one or more of the classifications of protected veterans",
    "I am not a protected veteran.",
    "I choose not to self-identify"
  ],
  disability: [
    "--Select One--",
    "Yes, I Have A Disability, or Have a History/Record of Having a Disability",
    "No, I Don't Have a Disability, or a History/Record of Having a Disability",
    "I Don't Wish To Answer"
  ],
  declineBox: "I decline to self-identify for gender, race and ethnicity"
};

test("decline wording is recognised on every ADP / Greenhouse / Workday variant", () => {
  for (const t of [
    ADP.gender[3],
    ADP.race[6],
    ADP.veteran[3],
    ADP.disability[3],
    ADP.declineBox,
    "Decline to self identify",
    "Prefer not to say",
    "I don't wish to answer",
    "Choose not to disclose",
    "I do not want to answer",
    "Not Specified (United States of America)"
  ]) {
    assert.equal(g.isEeoDeclineText(t), true, t);
  }
});

test("real answers are never mistaken for a decline", () => {
  for (const t of [
    "Man/Male",
    "Asian (Not Hispanic or Latino)",
    "Not Hispanic or Latino",
    "I am not a protected veteran.",
    "No, I Don't Have a Disability, or a History/Record of Having a Disability",
    "No, I do not have a disability and have not had one in the past",
    "Yes, I Have A Disability, or Have a History/Record of Having a Disability",
    "I identify as one or more of the classifications of protected veterans"
  ]) {
    assert.equal(g.isEeoDeclineText(t), false, t);
  }
});

test("decline profile tokens are no answer (never filled)", () => {
  for (const v of ["decline", "not_specified", "prefer_not", "Prefer not to say"]) {
    assert.equal(g.isEeoDeclineToken(v), true, v);
  }
  for (const v of ["male", "asian", "no", "not_veteran", ""]) {
    assert.equal(g.isEeoDeclineToken(v), false, v);
  }
});

test("ADP race qualifier '(Not Hispanic or Latino)' no longer reads as a negated answer", () => {
  // Before: polarity conflict (want "asian" vs option with "not") → Asian never matched on ADP.
  assert.equal(g.optionPolarityConflict(loose(ADP.race[2]), "asian"), true);
  const stripped = g.stripEeoQualifier(ADP.race[2]);
  assert.equal(stripped, "Asian");
  assert.equal(g.optionPolarityConflict(loose(stripped), "asian"), false);
  // The Hispanic question's own "Not Hispanic or Latino" option is left alone.
  assert.equal(g.stripEeoQualifier("Not Hispanic or Latino"), "Not Hispanic or Latino");
});

test("'--Select One--' and friends are placeholders; real picks are not", () => {
  for (const t of ["--Select One--", "", "Select...", "Please select", "Choose one", "Select an option"]) {
    assert.equal(g.isEeoPlaceholderText(t), true, t);
  }
  for (const t of ["Man/Male", "Asian", "I am not a protected veteran."]) {
    assert.equal(g.isEeoPlaceholderText(t), false, t);
  }
});

// A sample profile's values as the bot maps them (male / asian / not_veteran / no).
const jordan = personToApplicantInfo({
  name: "Jordan Avery",
  gender: "Male",
  ethnicity: "Asian",
  disability: "No, I do not have a disability",
  veteran: "I am not a protected veteran",
  hispanicLatino: "No"
});

test("Jordan profile maps to real EEO tokens (no decline)", () => {
  assert.equal(jordan.gender, "male");
  assert.equal(jordan.raceEthnicity, "asian");
  assert.equal(jordan.veteranStatus, "not_veteran");
  assert.equal(jordan.disabilityStatus, "no");
  assert.equal(jordan.hispanicLatino, "no");
});

function adpFields(current = {}) {
  return [
    { key: "gender", label: "Gender", required: false, current: current.gender ?? "Man/Male", profileValue: jordan.gender },
    { key: "raceEthnicity", label: "Race/Ethnicity", required: false, current: current.race ?? "Asian (Not Hispanic or Latino)", profileValue: jordan.raceEthnicity },
    { key: "veteranStatus", label: "Veteran Status", required: false, current: current.veteran ?? "I am not a protected veteran.", profileValue: jordan.veteranStatus },
    { key: "disabilityStatus", label: "Disability", required: false, current: current.disability ?? ADP.disability[2], profileValue: jordan.disabilityStatus }
  ];
}

test("ADP Self-ID filled with the real values → Next allowed", () => {
  assert.equal(g.eeoSelfIdVerdict({ fields: adpFields(), checked: [] }), "");
});

test("ADP decline CHECKBOX ticked → stop before Next", () => {
  const reason = g.eeoSelfIdVerdict({
    fields: adpFields(),
    checked: [{ label: ADP.declineBox, context: "Voluntary Self-ID" }]
  });
  assert.match(reason, /ticked/);
  // A bare "I do not wish to answer" box counts only inside a self-ID section.
  assert.match(
    g.eeoSelfIdVerdict({ checked: [{ label: "I do not wish to answer", context: "Voluntary Self-Identification of Disability" }] }),
    /ticked/
  );
  assert.equal(g.eeoSelfIdVerdict({ checked: [{ label: "I do not want to receive SMS", context: "Text messages" }] }), "");
});

test("EEO select left on '--Select One--' with a profile value → stop (never advance)", () => {
  const reason = g.eeoSelfIdVerdict({ fields: adpFields({ race: "--Select One--" }), checked: [] });
  assert.match(reason, /Race\/Ethnicity/);
  assert.match(reason, /could not be matched/);
});

test("required EEO select unanswered and no profile value → stop; optional + no value → fine", () => {
  assert.match(
    g.eeoSelfIdVerdict({ fields: [{ key: "gender", label: "Gender *", required: true, current: "--Select One--", profileValue: "" }] }),
    /Gender/
  );
  assert.equal(
    g.eeoSelfIdVerdict({ fields: [{ key: "gender", label: "Gender", required: false, current: "--Select One--", profileValue: "" }] }),
    ""
  );
});

test("a decline option already chosen (page prefill) → stop", () => {
  const reason = g.eeoSelfIdVerdict({ fields: adpFields({ veteran: "I choose not to self-identify" }) });
  assert.match(reason, /Veteran Status/);
  assert.match(reason, /real value/);
});

test("EEO context words", () => {
  assert.equal(g.isEeoContextText("Voluntary Self-ID"), true);
  assert.equal(g.isEeoContextText("Disability Status"), true);
  assert.equal(g.isEeoContextText("SMS consent"), false);
  for (const k of ["gender", "hispanicLatino", "raceEthnicity", "veteranStatus", "disabilityStatus"]) {
    assert.equal(g.EEO_FILL_KEYS.has(k), true, k);
  }
});

test("AI / bank decline answers on self-ID questions are dropped", () => {
  assert.equal(isEeoDeclineAnswer("Gender", [], "Prefer not to say"), true);
  assert.equal(isEeoDeclineAnswer("Please select", ["Man/Male", "Woman/Female", "I do not wish to self-identify"], "I do not wish to self-identify"), true);
  assert.equal(isEeoDeclineAnswer("Veteran Status", [], "I am not a protected veteran"), false);
  assert.equal(isEeoDeclineAnswer("Would you like SMS updates?", ["Yes", "No, I decline"], "No, I decline"), false);
  // Pronouns: no "Prefer not to say" from AI / bank — the field stays empty when unknown.
  assert.equal(isEeoDeclineAnswer("Pronouns", ["He/him", "She/her", "Prefer not to say"], "Prefer not to say"), true);
  assert.equal(isEeoDeclineAnswer("What are your pronouns?", [], "Prefer not to say"), true);
  // ADP "Man/Male" options keep the question off AI / bank even without a "Gender" label.
  assert.equal(shouldExcludeFromAiAndBank("Please select", ["Man/Male", "Woman/Female"]), true);
});

// ---- Option picking on ADP-like selects (the real matcher, cut out of content/autofill.js) ----
function cutDecl(name) {
  const fnAt = src.indexOf("\n  function " + name + "(");
  const constAt = src.indexOf("\n  const " + name + " = ");
  const isFn = fnAt >= 0;
  const m = { index: isFn ? fnAt : constAt };
  assert.ok(m.index >= 0, `${name} not found`);
  // Function body starts at the first "{" after the parameter list's ")".
  let i = isFn ? src.indexOf("{", src.indexOf(")", m.index)) : src.indexOf("=", m.index) + 1;
  if (!isFn) {
    // const X = { … }; / new Set([...]);
    let depth = 0;
    for (let j = i; j < src.length; j += 1) {
      const c = src[j];
      if (c === "{" || c === "(" || c === "[") depth += 1;
      else if (c === "}" || c === ")" || c === "]") depth -= 1;
      else if (c === ";" && depth === 0) return src.slice(m.index, j + 1);
    }
  }
  let depth = 0;
  for (let j = i; j < src.length; j += 1) {
    if (src[j] === "{") depth += 1;
    else if (src[j] === "}") {
      depth -= 1;
      if (depth === 0) return src.slice(m.index, j + 1);
    }
  }
  throw new Error(`unbalanced ${name}`);
}
const matcher = {};
vm.runInNewContext(
  [
    "const US_STATE_LABELS = {};",
    cutDecl("VALUE_LABELS"),
    cutDecl("YES_VALUES"),
    cutDecl("NO_VALUES"),
    cutDecl("normalize"),
    cutDecl("normalizeLoose"),
    cutDecl("citizenshipToken"),
    cutDecl("isYesNoValue"),
    block("eeo-guard"),
    block("option-polarity"),
    block("phone-dial"),
    block("us-country-option"),
    block("required-marker"),
    cutDecl("expandValueCandidates"),
    cutDecl("expandValueCandidatesRaw"),
    cutDecl("optionMatches"),
    cutDecl("optionMatchesAny"),
    "this.pick = (key, value, options) => { const c = expandValueCandidates(key, value); return options.find((o) => optionMatchesAny(o, c, key)) || null; };",
    "this.candidates = expandValueCandidates;"
  ].join("\n"),
  matcher
);

test("ADP selects: Jordan's real values are picked, never a decline option", () => {
  assert.equal(matcher.pick("gender", jordan.gender, ADP.gender), "Man/Male");
  assert.equal(matcher.pick("raceEthnicity", jordan.raceEthnicity, ADP.race), "Asian (Not Hispanic or Latino)");
  assert.equal(matcher.pick("veteranStatus", jordan.veteranStatus, ADP.veteran), "I am not a protected veteran.");
  assert.equal(matcher.pick("disabilityStatus", jordan.disabilityStatus, ADP.disability), ADP.disability[2]);
});

test("a decline profile value picks nothing (field left for the gate / user)", () => {
  assert.deepEqual([...matcher.candidates("veteranStatus", "decline")], []);
  assert.deepEqual([...matcher.candidates("raceEthnicity", "not_specified")], []);
  assert.equal(matcher.pick("disabilityStatus", "decline", ADP.disability), null);
  // Candidate lists for real values carry no decline wording.
  for (const [k, v] of [["veteranStatus", "not_veteran"], ["raceEthnicity", "asian"], ["disabilityStatus", "no"]]) {
    assert.equal([...matcher.candidates(k, v)].some((c) => /decline|prefer not|wish to/i.test(c)), false, k);
  }
});

test("country 'US' never picks 'United States Minor Outlying Islands' (Indeed #20, 2026-12-02)", () => {
  const opts = ["United Kingdom", "United States Minor Outlying Islands", "United States", "Uruguay"];
  for (const v of ["United States", "United States of America"]) {
    assert.equal(matcher.pick("country", v, opts), "United States", v);
  }
  assert.equal(
    matcher.pick("country", "United States", ["United States Minor Outlying Islands", "United States of America"]),
    "United States of America"
  );
});

test("EEO keys skip decline options even when a 'No' candidate would match them", () => {
  const opts = ["--Select One--", "No, I prefer not to answer", "No, I am not Hispanic or Latino"];
  assert.equal(matcher.pick("hispanicLatino", "no", opts), "No, I am not Hispanic or Latino");
});

test("the one allowed decline (sexual orientation) is not blocked", () => {
  assert.equal(
    g.eeoSelfIdVerdict({ checked: [{ label: "I prefer not to answer", question: "Sexual orientation", context: "Voluntary Self-Identification" }] }),
    ""
  );
  assert.equal(isEeoDeclineAnswer("What is your sexual orientation?", [], "Prefer not to say"), false);
});
