import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

import { personToApplicantInfo } from "../profiles.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// LF on read: a Windows checkout (core.autocrlf) has CRLF and the wiring checks below match on LF.
const src = readFileSync(join(root, "content/autofill.js"), "utf8").replace(/\r\n/g, "\n");
const m = /\/\/ @pure-begin option-group-pick[^\n]*\n([\s\S]*?)\/\/ @pure-end option-group-pick/.exec(src);
assert.ok(m, "option-group-pick block not found in content/autofill.js");
const sandbox = {};
vm.runInNewContext(
  `${m[1]}\nthis.api = { GROUP_PICK_KEYS, pickSubgroupOption, usTimeZoneOf, usTimeZoneLabel, usTimeZoneFromText, timeZoneOptionRank, pickTimeZoneOption, asksOwnTimeZone };`,
  sandbox
);
const {
  GROUP_PICK_KEYS,
  pickSubgroupOption,
  usTimeZoneOf,
  usTimeZoneLabel,
  usTimeZoneFromText,
  timeZoneOptionRank,
  pickTimeZoneOption,
  asksOwnTimeZone
} = sandbox.api;

/** What the plain matcher does for a long value: substring hit. */
const matchedOf = (options, word) =>
  options.map((t, i) => (t.toLowerCase().includes(word) ? i : -1)).filter((i) => i >= 0);

const ASIAN = ["asian", "Asian"];
const SPLIT_LIST = [
  "Select...",
  "Black or African American",
  "East Asian (e.g. Chinese, Japanese, Korean)",
  "South Asian (e.g. Bangladeshi, Indian, Pakistani, Sri Lankan)",
  "Southeast Asian (e.g. Filipino, Thai, Vietnamese)",
  "White or Caucasian",
  "I don't wish to answer"
];
const pickSplit = (detail) => pickSubgroupOption(SPLIT_LIST, matchedOf(SPLIT_LIST, "asian"), ASIAN, detail);

test("group-pick keys: race / ethnicity and time zone", () => {
  assert.equal(GROUP_PICK_KEYS.has("raceEthnicity"), true);
  assert.equal(GROUP_PICK_KEYS.has("timeZone"), true);
  assert.equal(GROUP_PICK_KEYS.has("gender"), false);
});

test("split category: no profile detail leaves the question unanswered, never the first match", () => {
  assert.equal(pickSplit(""), -1);
  assert.equal(pickSplit("Asian"), -1);
  assert.equal(pickSplit(undefined), -1);
});

test("split category: the profile's own wording names the sub-option", () => {
  assert.equal(pickSplit("East Asian"), 2);
  assert.equal(pickSplit("South Asian"), 3);
  assert.equal(pickSplit("Southeast Asian"), 4);
  assert.equal(pickSplit("South-East Asian"), 4);
  assert.equal(pickSplit("south east asian"), 4);
});

test("split category: an origin / nationality in the profile picks the option that lists it", () => {
  assert.equal(pickSplit("Asian; Korea"), 2);
  assert.equal(pickSplit("Asian (Korean)"), 2);
  assert.equal(pickSplit("Asian; Vietnam"), 4);
  assert.equal(pickSplit("Asian; Bangladesh"), 3);
  // Two sub-options supported, or an origin no option lists: unanswered.
  assert.equal(pickSplit("Asian (Korean and Vietnamese)"), -1);
  assert.equal(pickSplit("Asian; Mongolia"), -1);
});

test("split category: a hit inside another word is no match ('asian' in 'Caucasian')", () => {
  const a = ["White or Caucasian", "Asian", "Black or African American"];
  assert.equal(pickSubgroupOption(a, matchedOf(a, "asian"), ASIAN, ""), 1);
  const b = ["Caucasian", "Black or African American"];
  assert.equal(pickSubgroupOption(b, matchedOf(b, "asian"), ASIAN, ""), -1);
});

test("plain lists keep working: one option, repeated nodes, the plain category next to sub-options", () => {
  const eeo = [
    "Asian (Not Hispanic or Latino)",
    "Native Hawaiian or Other Pacific Islander (Not Hispanic or Latino)",
    "White (Not Hispanic or Latino)"
  ];
  assert.equal(pickSubgroupOption(eeo, [0], ASIAN, ""), 0);
  assert.equal(pickSubgroupOption(["Asian", "Asian"], [0, 1], ASIAN, ""), 0);
  assert.equal(pickSubgroupOption(["Asian", "Asian (Not Hispanic or Latino)"], [0, 1], ASIAN, ""), 0);
  const mixed = ["South Asian", "Asian", "East Asian"];
  assert.equal(pickSubgroupOption(mixed, [0, 1, 2], ASIAN, ""), 1);
  assert.equal(pickSubgroupOption(mixed, [0, 1, 2], ASIAN, "East Asian"), 2);
  assert.equal(pickSubgroupOption(["Black", "White"], [], ASIAN, "East Asian"), -1);
  // Other categories.
  const white = ["Middle Eastern or North African", "White", "White (Not Hispanic or Latino)"];
  assert.equal(pickSubgroupOption(white, [1, 2], ["white", "White", "Caucasian"], ""), 1);
  const hisp = ["White (Not Hispanic or Latino)", "Hispanic or Latino"];
  assert.equal(pickSubgroupOption(hisp, [0, 1], ["hispanic", "Hispanic or Latino"], ""), 1);
});

test("profile: the wider ethnicity wording travels with the applicant info", () => {
  const info = personToApplicantInfo({
    name: "Pat Example",
    ethnicity: "East Asian",
    autofillExtras: { "Country of origin": "Korea", "Favorite tool": "Flow Builder" }
  });
  assert.equal(info.raceEthnicity, "asian");
  assert.equal(info.raceEthnicityDetail, "East Asian; Korea");
  assert.equal(personToApplicantInfo({ name: "Pat Example" }).raceEthnicityDetail, "");
  assert.equal(personToApplicantInfo({ name: "Pat Example", ethnicity: "Asian" }).raceEthnicityDetail, "Asian");
});

const STATES = { NY: "New York", TX: "Texas", TN: "Tennessee", CA: "California", DC: "District of Columbia" };

test("time zone: US state (code or name) gives the zone, a city decides split states", () => {
  assert.equal(usTimeZoneOf("NY", "", STATES), "eastern");
  assert.equal(usTimeZoneOf("New York", "Buffalo", STATES), "eastern");
  assert.equal(usTimeZoneOf("tx", "Austin", STATES), "central");
  assert.equal(usTimeZoneOf("Texas", "El Paso", STATES), "mountain");
  assert.equal(usTimeZoneOf("CO", "Denver"), "mountain");
  assert.equal(usTimeZoneOf("California", "", STATES), "pacific");
  assert.equal(usTimeZoneOf("AK", ""), "alaska");
  assert.equal(usTimeZoneOf("HI", ""), "hawaii");
  assert.equal(usTimeZoneOf("D.C.", "Washington"), "eastern");
  assert.equal(usTimeZoneOf("District of Columbia", ""), "eastern");
  assert.equal(usTimeZoneOf("FL", "Miami"), "eastern");
  assert.equal(usTimeZoneOf("FL", "Pensacola"), "central");
  assert.equal(usTimeZoneOf("IN", "Gary"), "central");
  assert.equal(usTimeZoneOf("ID", "Coeur d'Alene"), "pacific");
  assert.equal(usTimeZoneOf("TN", "Nashville"), "central");
  assert.equal(usTimeZoneOf("Tennessee", "Knoxville", STATES), "eastern");
  assert.equal(usTimeZoneOf("KY", "Louisville"), "eastern");
  assert.equal(usTimeZoneLabel("NY", "", STATES), "Eastern Time (ET)");
  assert.equal(usTimeZoneLabel("TX", "Austin", STATES), "Central Time (CT)");
});

test("time zone: unknown state, split state without a known city, other countries → unanswered", () => {
  assert.equal(usTimeZoneOf("", "Chicago", STATES), "");
  assert.equal(usTimeZoneOf("TN", "", STATES), "");
  assert.equal(usTimeZoneOf("KY", "Smalltown", STATES), "");
  assert.equal(usTimeZoneOf("Ontario", "Toronto", STATES), "");
  assert.equal(usTimeZoneOf("ZZ", ""), "");
  assert.equal(usTimeZoneOf("PR", "San Juan"), "");
  assert.equal(usTimeZoneLabel("", "", STATES), "");
  assert.equal(usTimeZoneLabel("Bavaria", "Munich", STATES), "");
});

test("time zone: option label variants of one zone", () => {
  for (const label of [
    "EST",
    "EDT",
    "ET",
    "Eastern",
    "Eastern Time (US & Canada)",
    "Eastern Standard Time",
    "(UTC-05:00) Eastern Time (US & Canada)",
    "(GMT-05:00) Eastern Time",
    "US/Eastern",
    "America/New_York",
    "UTC-5",
    "UTC -5",
    "UTC-05:00",
    "GMT-05:00",
    "UTC−5"
  ]) {
    assert.ok(timeZoneOptionRank(label, "eastern") > 0, label);
  }
  for (const label of [
    "(UTC-05:00) Bogota, Lima, Quito, Rio Branco",
    "Eastern European Time (EET)",
    "Australian Eastern Standard Time (AEST)",
    "Eastern Standard Time (Mexico)",
    "Atlantic Time (Canada)",
    "India Standard Time (IST)",
    "Central Time (US & Canada)",
    "UTC+5",
    "UTC-5:30",
    "UTC-6",
    "Pacific/Honolulu",
    "Select...",
    ""
  ]) {
    assert.equal(timeZoneOptionRank(label, "eastern"), 0, label);
  }
  assert.equal(timeZoneOptionRank("Central European Time (CET)", "central"), 0);
  assert.equal(timeZoneOptionRank("Central America", "central"), 0);
  assert.equal(timeZoneOptionRank("Canada Central Standard Time", "central"), 0);
  assert.equal(timeZoneOptionRank("Central Standard Time", "central"), 3);
  assert.equal(timeZoneOptionRank("Pacific/Honolulu", "pacific"), 0);
  assert.equal(timeZoneOptionRank("Pacific/Honolulu", "hawaii"), 3);
  assert.equal(timeZoneOptionRank("America/Los_Angeles", "pacific"), 3);
  assert.equal(timeZoneOptionRank("West Pacific Standard Time", "pacific"), 0);
  assert.equal(timeZoneOptionRank("Hawaiian Standard Time", "hawaii"), 3);
  assert.equal(timeZoneOptionRank("Alaskan Standard Time", "alaska"), 3);
  assert.equal(timeZoneOptionRank("MST", "mountain"), 2);
});

test("time zone: the pick takes the best kind of label, none → -1", () => {
  const value = "Eastern Time (ET)";
  assert.equal(pickTimeZoneOption(["Select", "PST", "MST", "CST", "EST"], value), 4);
  assert.equal(pickTimeZoneOption(["PT", "MT", "CT", "ET"], value), 3);
  assert.equal(pickTimeZoneOption(["Pacific Daylight Time (PDT)", "Eastern Daylight Time (EDT)"], value), 1);
  assert.equal(pickTimeZoneOption(["UTC-8", "UTC-7", "UTC-6", "UTC-5"], value), 3);
  assert.equal(pickTimeZoneOption(["EST", "Eastern Time (US & Canada)"], value), 1);
  assert.equal(pickTimeZoneOption(["Eastern Standard Time", "Eastern Daylight Time"], value), 0);
  assert.equal(
    pickTimeZoneOption(
      [
        "(UTC-08:00) Pacific Time (US & Canada)",
        "(UTC-06:00) Central Time (US & Canada)",
        "(UTC-05:00) Bogota, Lima, Quito, Rio Branco",
        "(UTC-05:00) Eastern Time (US & Canada)",
        "(UTC-05:00) Indiana (East)"
      ],
      value
    ),
    3
  );
  assert.equal(
    pickTimeZoneOption(["America/Los_Angeles", "America/Chicago", "America/New_York", "Pacific/Honolulu"], value),
    2
  );
  assert.equal(pickTimeZoneOption(["PST", "MST", "CST", "EST"], "Central Time (CT)"), 2);
  assert.equal(pickTimeZoneOption(["GMT", "CET", "IST"], value), -1);
  assert.equal(pickTimeZoneOption(["PST", "EST"], ""), -1);
  assert.equal(pickTimeZoneOption(["PST", "EST"], "somewhere"), -1);
  assert.equal(usTimeZoneFromText("EST"), "eastern");
  assert.equal(usTimeZoneFromText("Pacific Time (PT)"), "pacific");
});

test("time zone: only 'which zone are you in' labels, not 'can you work these hours'", () => {
  for (const label of [
    "Time zone",
    "Timezone",
    "Time Zone *",
    "Current time-zone",
    "Your time zone",
    "What time zone are you located in?",
    "Which time zone do you currently reside in?"
  ]) {
    assert.equal(asksOwnTimeZone(label), true, label);
  }
  for (const label of [
    "Are you able to work in the Eastern time zone?",
    "Can you work Pacific time zone hours?",
    "Are you willing to work outside your time zone?",
    "Do you live in the Eastern time zone?",
    "This role needs overlap with the Central European time zone. Is that OK?",
    "Preferred working hours and time zone",
    "Country",
    "Start time",
    ""
  ]) {
    assert.equal(asksOwnTimeZone(label), false, label);
  }
});

test("wiring: selects, custom menus and choice groups use the whole-list pick", () => {
  assert.ok(src.includes('timeZone: ["time zone", "timezone"]'));
  assert.ok(src.includes('if (key === "timeZone" && !asksOwnTimeZone(primary || labelNorm)) continue;'));
  assert.ok(src.includes("return usTimeZoneLabel(applicantInfo?.state, applicantInfo?.city, US_STATE_LABELS);"));
  assert.ok(
    src.includes(
      'if (key === "raceEthnicity") raceEthnicityDetailText = String(applicantInfo?.raceEthnicityDetail || "");'
    )
  );
  assert.ok(src.includes("return pickSubgroupOption(optionTexts, matched, candidates, raceEthnicityDetailText);"));
  assert.ok(src.includes('if (key === "timeZone") return pickTimeZoneOption(optionTexts, candidates[0]);'));
  // No "first matching node" pick is left in the custom dropdown.
  assert.ok(!src.includes("options.find((n) => optionMatchesAny(n.textContent, candidates, key))"));
  assert.equal(src.split("pickOptionNode(options, candidates, key)").length - 1, 4);
  assert.ok(src.includes("if (!focusedOpt || GROUP_PICK_KEYS.has(key) ||"));
  assert.ok(src.includes("const picked = group[pickOptionIndex(texts, candidates, key)];"));
  assert.ok(src.includes("if (!picked) return false;"));
  // A failed menu pick never falls through to typing the value.
  assert.ok(src.includes("(SELECT_LIKE_KEYS.has(key) || GROUP_PICK_KEYS.has(key) || isYesNoValue(fillValue))"));
});
