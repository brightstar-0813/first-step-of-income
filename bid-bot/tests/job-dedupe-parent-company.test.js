import assert from "node:assert/strict";
import test from "node:test";
import {
  addAppliedCompanies,
  companyHistoryKey,
  companyNamesMatch,
  findAppliedCompanyInHistory,
  findAppliedSameCompany
} from "../job-dedupe.js";

test("subsidiaries share the parent's history key", () => {
  const cvs = companyHistoryKey("CVS Health");
  assert.equal(cvs, "cvshealth");
  for (const name of ["Omnicare", "Omnicare, Inc.", "Aetna", "Aetna Better Health of Texas", "CVS Caremark", "CVS Pharmacy", "CVS"]) {
    assert.equal(companyHistoryKey(name), cvs, name);
  }
  assert.equal(companyHistoryKey("Optum"), companyHistoryKey("UnitedHealth Group"));
  assert.equal(companyHistoryKey("Anthem, Inc."), companyHistoryKey("Elevance Health"));
  assert.equal(companyHistoryKey("Express Scripts"), companyHistoryKey("The Cigna Group"));
});

test("COMPANY_ALIAS_GROUPS: CVS family, Koniag variants, Veeam (user list 2026-12-04)", () => {
  assert.equal(companyNamesMatch("CVS Health", "Omnicare"), true);
  assert.equal(companyNamesMatch("Oak Street Health", "CVS Pharmacy"), true);
  assert.equal(companyNamesMatch("Signify Health, Inc.", "Aetna"), true);
  assert.equal(companyNamesMatch("Caremark", "CVS Caremark"), true);
  // Koniag subsidiaries match each other, not only the bare parent name.
  assert.equal(companyNamesMatch("Koniag Professional Services, LLC", "Koniag Government Services"), true);
  assert.equal(companyNamesMatch("Koniag Management Solutions", "Koniag Government Services"), true);
  assert.equal(companyHistoryKey("Koniag Government Services"), companyHistoryKey("Koniag"));
  assert.equal(companyNamesMatch("Veeam Software", "Veeam"), true);
  const { map } = addAppliedCompanies({}, [{ company: "Koniag Professional Services, LLC", link: "https://k.example/1" }]);
  assert.ok(findAppliedCompanyInHistory({ company: "Koniag Government Services" }, map, { linkKey: "https://k.example/2" }));
  // Unrelated employers stay apart.
  assert.equal(companyNamesMatch("CVS Health", "Walgreens"), false);
  assert.equal(companyNamesMatch("Omnicare", "Omnicell"), false);
  assert.equal(companyNamesMatch("Veeam", "Veeam Talent Partners"), false);
  assert.equal(findAppliedCompanyInHistory({ company: "Walgreens Boots Alliance" }, map), null);
});

test("unrelated names are not pulled into a parent", () => {
  assert.notEqual(companyHistoryKey("Omnicell"), "cvshealth");
  assert.notEqual(companyHistoryKey("Anthemis"), companyHistoryKey("Elevance Health"));
  assert.equal(companyNamesMatch("Optimum Healthcare IT", "Optum"), false);
});

test("Omnicare row is skipped against applied CVS Health history", () => {
  const { map } = addAppliedCompanies({}, [{ company: "CVS Health", link: "https://cvs.example/job/1" }]);
  const hit = findAppliedCompanyInHistory({ company: "Omnicare" }, map, { linkKey: "https://dayforce.example/637" });
  assert.equal(hit?.name, "CVS Health");
});

test("queue check: Aetna pending vs applied CVS Health row", () => {
  const queue = [
    { csvRow: 1, company: "CVS Health", title: "Salesforce Developer", applied: true },
    { csvRow: 2, company: "Aetna", title: "Salesforce Architect", status: "pending" }
  ];
  assert.equal(findAppliedSameCompany(queue[1], queue, { excludeCsvRow: 2 })?.row.csvRow, 1);
});
