/**
 * Fix pass 2026-12-03 (b): Paylocity "Yes*" options, Himalayas signed-out Apply now,
 * same-company name variants in the applied-company history.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

import {
  companyHistoryKey,
  companyNamesMatch,
  findAppliedCompanyInHistory,
  findAppliedSameCompany
} from "../job-dedupe.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8").replace(/\r\n/g, "\n");
const runnerSrc = readFileSync(join(root, "autofill-runner.js"), "utf8").replace(/\r\n/g, "\n");

function block(name) {
  const re = new RegExp(`// @pure-begin ${name}[^\\n]*\\n([\\s\\S]*?)// @pure-end ${name}`);
  const m = re.exec(src);
  assert.ok(m, `${name} block not found in content/autofill.js`);
  return m[1];
}

const sb = { URL };
vm.runInNewContext(
  `${block("required-marker")}\n${block("us-country-option")}\n${block("form-opener")}\n` +
    "this.strip = stripRequiredMarker; this.exact = exactOptionIndex;" +
    "this.signIn = isHimalayasSignInHref; this.reason = HIMALAYAS_SIGNIN_REASON;" +
    "this.opener = knownFormOpener; this.applyHref = pickHimalayasApplyHref;",
  sb
);

/* ---------- 1. required markers on option texts ---------- */

test("trailing required markers are not part of an option", () => {
  for (const t of ["Yes*", "Yes *", "Yes  * ", "Yes**", "Yes (required)", "Yes (Required)", "Yes [required]", "Yes (*)", "Yes ( required )"]) {
    assert.equal(sb.strip(t), "Yes", t);
  }
  assert.equal(sb.strip("No"), "No");
  assert.equal(sb.strip("I agree to receive text messages*"), "I agree to receive text messages");
  // Only a marker, or a marker inside the text: unchanged.
  assert.equal(sb.strip("*"), "*");
  assert.equal(sb.strip("(required)"), "(required)");
  assert.equal(sb.strip("C++ developer"), "C++ developer");
  assert.equal(sb.strip("Required documents attached"), "Required documents attached");
  assert.equal(sb.strip(""), "");
  assert.equal(sb.strip(null), "");
});

test("an exact Yes / No answer finds the Paylocity Yes* option", () => {
  const options = ["Select...", "Yes*", "No"];
  const pick = (want) => sb.exact(options.map(sb.strip), [want].map(sb.strip));
  assert.equal(pick("Yes"), 1);
  assert.equal(pick("No"), 2);
  // Other exact matches are unchanged.
  const states = ["West Virginia", "Virginia *"].map(sb.strip);
  assert.equal(sb.exact(states, ["Virginia"]), 1);
  assert.equal(sb.exact(["United States Minor Outlying Islands", "United States (required)"].map(sb.strip), ["United States"]), 1);
  assert.equal(sb.exact(["Yes, I agree", "No"].map(sb.strip), ["Yes"]), -1);
});

test("option matching, radio and chip Yes/No checks strip the marker", () => {
  const om = /function optionMatches\(optionText, desired\) \{\n([^\n]*\n){3}/.exec(src);
  assert.ok(om && /stripRequiredMarker\(optionText\)/.test(om[0]) && /stripRequiredMarker\(desired\)/.test(om[0]));
  assert.match(src, /exactOptionIndex\(optionTexts\.map\(stripRequiredMarker\), candidates\.map\(stripRequiredMarker\)\)/);
  assert.match(src, /const bareLabel = stripRequiredMarker\(optionLabel\);/);
  assert.match(src, /\/\^\(yes\|y\)\$\/i\.test\(stripRequiredMarker\(label\)\)/);
  assert.match(src, /return stripRequiredMarker\(raw\);/);
});

/* ---------- 2. Himalayas signed-out Apply now ---------- */

test("Himalayas sign-up / login links are recognised", () => {
  assert.equal(sb.signIn("https://himalayas.app/signup/talent?redirect=%2Fcompanies%2Facme%2Fjobs%2Fdev&showModal=true"), true);
  assert.equal(sb.signIn("https://himalayas.app/login?next=/jobs"), true);
  assert.equal(sb.signIn("https://himalayas.app/sign-in"), true);
  assert.equal(sb.signIn("https://www.himalayas.app/register"), true);
  // The real apply link and listing pages are not sign-in links.
  assert.equal(sb.signIn("https://himalayas.app/apply/abc123"), false);
  assert.equal(sb.signIn("https://himalayas.app/companies/acme/jobs/dev"), false);
  assert.equal(sb.signIn("https://himalayas.app/companies/signup-co/jobs/x"), false);
  // Other hosts never count.
  assert.equal(sb.signIn("https://example.com/signup"), false);
  assert.equal(sb.signIn("https://himalayas.app.evil.io/signup"), false);
  assert.equal(sb.signIn(""), false);
  assert.equal(sb.applyHref(["https://himalayas.app/signup/talent?redirect=x"]), "");
  assert.equal(sb.opener("https://himalayas.app/companies/acme/jobs/dev")?.kind, "himalayas-apply");
});

test("the pause message names the sign-in and the company-page route", () => {
  assert.equal(
    sb.reason,
    "Himalayas Apply now needs a Himalayas sign-in — open the employer's site from the company page"
  );
});

test("a sign-in Apply now is never a Submit, an entry or an opener click", () => {
  assert.match(src, /if \(isBoardSignInControl\(btn\)\) continue;\n\s*const cls = autoCls \|\| classifyActionButton\(text\);/);
  assert.match(src, /!isOtherJobControl\(el\) && !isBoardSignInControl\(el\)/);
  assert.match(src, /if \(!href && himalayasSignInApplyControl\(\)\) \{\n\s*return \{ ok: false, opened: false, blockedReason: HIMALAYAS_SIGNIN_REASON \};/);
  assert.match(src, /probe\.blockedReason = probe\.blockedReason \|\| HIMALAYAS_SIGNIN_REASON;/);
  assert.match(runnerSrc, /else if \(opened\?\.blockedReason\) \{[\s\S]{0,160}blockedReason: String\(opened\.blockedReason\)/);
});

/* ---------- 3. same-company name variants ---------- */

test("leading-words name variants are the same employer", () => {
  assert.equal(companyNamesMatch("Koniag Professional Services, LLC", "Koniag"), true);
  assert.equal(companyNamesMatch("Koniag Management Solutions", "Koniag"), true);
  assert.equal(companyNamesMatch("Koniag", "Koniag Management Solutions"), true);
  assert.equal(companyNamesMatch("Veeam Software", "Veeam"), true);
  assert.equal(companyNamesMatch("The Cigna Group", "Cigna"), true);
  assert.equal(companyNamesMatch("Saltbox Mgmt", "Saltbox Management Solutions"), true);
  assert.equal(companyNamesMatch("Acme, Inc.", "ACME"), true);
});

test("short, generic, different or staffing names stay different", () => {
  assert.equal(companyNamesMatch("IES Abroad", "IES"), false); // < 5 letters
  assert.equal(companyNamesMatch("American Express", "American Airlines"), false);
  assert.equal(companyNamesMatch("American", "American Express"), false); // generic word
  assert.equal(companyNamesMatch("Health First", "Health Catalyst"), false);
  assert.equal(companyNamesMatch("Health", "Health First"), false);
  assert.equal(companyNamesMatch("Delta", "Delta Dental"), false);
  assert.equal(companyNamesMatch("Texas", "Texas Instruments"), false);
  assert.equal(companyNamesMatch("Global Solutions", "Global Solutions Partners"), false);
  // Decided: a staffing / recruiting tail is another business (a staffing-firm prefix
  // collision is worse than a missed repeat).
  assert.equal(companyNamesMatch("Salesforce", "Salesforce Talent Partners"), false);
  assert.equal(companyNamesMatch("Infosys", "Infosys Staffing"), false);
  assert.equal(companyNamesMatch("Peraton", "Peraton Recruiting"), false);
  // Not a whole-word prefix.
  assert.equal(companyNamesMatch("Veeam", "Veeamly"), false);
  // Placeholders never match.
  assert.equal(companyNamesMatch("Company", "Company"), false);
  assert.equal(companyNamesMatch("Company", "Company Inc"), false);
  assert.equal(companyNamesMatch("Confidential", "Confidential Company"), false);
  assert.equal(companyNamesMatch("", "Veeam"), false);
});

test("history keys are unchanged (equal-key storage)", () => {
  assert.equal(companyHistoryKey("The Cigna Group"), "cigna");
  assert.equal(companyHistoryKey("Info Origin Inc"), "infoorigin");
  assert.equal(companyHistoryKey("Gaggle.Net"), "gaggle");
  // Alias group (2026-12-04): every Koniag company is one employer.
  assert.equal(companyHistoryKey("Koniag Management Solutions"), "koniag");
  assert.equal(companyHistoryKey("Salesforce Talent Partners"), "salesforcetalentpartners");
  assert.equal(companyHistoryKey("Company"), "");
});

test("history lookup finds a name variant of a recorded employer", () => {
  const map = {
    koniag: { name: "Koniag", at: "2026-12-01", src: "queue", link: "https://x.test/koniag/1" },
    veeamsoftware: { name: "Veeam Software", at: "2026-12-01", src: "manual", link: "" }
  };
  const hit = findAppliedCompanyInHistory({ company: "Koniag Management Solutions, LLC" }, map, {
    linkKey: "https://x.test/koniag/2"
  });
  assert.equal(hit?.name, "Koniag");
  assert.match(hit.reason, /already applied Koniag \(applied history, other title\)/);
  assert.equal(findAppliedCompanyInHistory({ company: "Veeam" }, map)?.name, "Veeam Software");
  // The recorded application itself is not "another title".
  assert.equal(
    findAppliedCompanyInHistory({ company: "Koniag Professional Services" }, map, {
      linkKey: "https://x.test/koniag/1"
    }),
    null
  );
  assert.equal(findAppliedCompanyInHistory({ company: "Salesforce Talent Partners" }, { salesforce: { name: "Salesforce" } }), null);
  assert.equal(findAppliedCompanyInHistory({ company: "IES Abroad" }, { ies: { name: "IES" } }), null);
});

test("queue same-company check uses the same rule", () => {
  const queue = [
    { csvRow: 5, company: "Koniag", applied: true },
    { csvRow: 6, company: "American Airlines", applied: true },
    { csvRow: 7, company: "Salesforce", applied: true }
  ];
  assert.equal(findAppliedSameCompany({ company: "Koniag Professional Services, LLC" }, queue)?.row.csvRow, 5);
  assert.equal(findAppliedSameCompany({ company: "American Express" }, queue), null);
  assert.equal(findAppliedSameCompany({ company: "Salesforce Talent Partners" }, queue), null);
  assert.equal(findAppliedSameCompany({ company: "Koniag Management Solutions" }, queue, { excludeCsvRow: 5 }), null);
});
