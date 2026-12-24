// content/autofill.js is a classic content script and cannot import ES modules, so some helpers
// exist twice: once in the content script and once in a module the service worker / tests use.
// This test fails when one copy is edited and the other is not.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import * as espree from "espree";
import { isTrackingNoiseLabel } from "../autofill-junk.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function functionsIn(file, sourceType) {
  const src = readFileSync(join(root, file), "utf8");
  const ast = espree.parse(src, { ecmaVersion: "latest", sourceType, range: true });
  const out = new Map();
  const walk = (node) => {
    if (!node || typeof node.type !== "string") return;
    if (node.type === "FunctionDeclaration" && node.id && !out.has(node.id.name)) {
      out.set(node.id.name, src.slice(...node.range));
    }
    for (const key of Object.keys(node)) {
      const v = node[key];
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v.type === "string") walk(v);
    }
  };
  walk(ast);
  return out;
}

const normalize = (s) =>
  s.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ").trim();

/** Copies that must stay identical: function name → module file. */
const MIRRORED = {
  aliasMatchesLabel: "autofill-classify.js",
  classifyEmptyProfileKey: "autofill-classify.js",
  isPasswordFieldLabel: "autofill-classify.js",
  isPasswordLikeControl: "autofill-classify.js",
  detectCompensationStyle: "compensation-format.js",
  formatPhoneForWorkday: "autofill-workday-format.js",
  formatZipForWorkday: "autofill-workday-format.js",
  isCertificationQuestion: "ai-answers.js",
  isOtherJobListingHref: "job-board-apply.js",
  jobListingKey: "job-board-apply.js",
  landedOnOtherJobListing: "job-board-apply.js",
  pickIndeedJobTitle: "indeed.js",
  priorEmploymentQuestion: "standard-answers.js",
  screeningConsentKind: "standard-answers.js",
  smsConsentQuestion: "standard-answers.js",
  isZipHiringBanner: "zip-title.js",
  zipBestCompanyCandidate: "zip-title.js",
  zipCleanDocumentTitle: "zip-title.js",
  zipCompanyCandidatesFromText: "zip-title.js",
  zipCompanyFromCueText: "zip-title.js",
  zipJunkTitle: "zip-title.js",
  zipLooksLikeCompanyName: "zip-title.js",
  zipLooksLikeJobTitle: "zip-title.js",
  zipSplitDetailText: "zip-title.js",
  zipTitleFromJd: "zip-title.js",
  zipTitleScore: "zip-title.js",
  citizenshipToken: "autofill-citizenship.js",
  isInstructionalFieldLabel: "autofill-junk.js"
};

/** Helpers named differently in the two copies (bodies equivalent): content name → module name. */
const HELPER_RENAMES = {
  normalizeLoose: "normalizeCitizenshipLabel",
  cleanLabelText: "cleanAutofillLabelText"
};
const renameHelpers = (s) =>
  Object.entries(HELPER_RENAMES).reduce((t, [from, to]) => t.replace(new RegExp(`\\b${from}\\b`, "g"), to), s);

/**
 * Same name, different job (2026-12-22): content/autofill.js isKnownAtsLinkHost ranks apply
 * links (also iCIMS, SmartRecruiters); ats/adapters.js isEmployerAtsHost is submit policy.
 * Not mirrored on purpose. Also different by design: fillSelect, sleep, matchSourceRank.
 */

const content = functionsIn("content/autofill.js", "script");
const modules = new Map();

for (const [name, file] of Object.entries(MIRRORED)) {
  test(`${name}: content/autofill.js matches ${file}`, () => {
    if (!modules.has(file)) modules.set(file, functionsIn(file, "module"));
    const a = content.get(name);
    const b = modules.get(file).get(name);
    assert.ok(a, `${name} missing in content/autofill.js`);
    assert.ok(b, `${name} missing in ${file}`);
    assert.equal(normalize(renameHelpers(a)), normalize(b), `${name} drifted — edit both copies`);
  });
}

test("INSTRUCTIONAL_FIELD_LABEL_RE is the same in both copies", () => {
  const re = /const INSTRUCTIONAL_FIELD_LABEL_RE =\s*(\/.+\/[a-z]*);/;
  const a = re.exec(readFileSync(join(root, "content/autofill.js"), "utf8"))?.[1];
  const b = re.exec(readFileSync(join(root, "autofill-junk.js"), "utf8"))?.[1];
  assert.ok(a && b);
  assert.equal(a, b);
});

test("module isTrackingNoiseLabel keeps real multi-word field labels (content parity)", () => {
  for (const label of ["First Name", "Last Name", "Full Name", "Zip Code", "City", "Email"]) {
    assert.equal(isTrackingNoiseLabel(label), false, label);
  }
  for (const label of ["ev", "dl", "audff zp", "fbclid", "cd abc", "id"]) {
    assert.equal(isTrackingNoiseLabel(label), true, label);
  }
});
