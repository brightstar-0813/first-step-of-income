import assert from "node:assert/strict";
import test from "node:test";
import { companyFromJdText, pickEmployerName } from "../jd-from-page.js";
import { isSameEmployer, isSameJobByCompanyTitle, isPlaceholderCompany } from "../job-dedupe.js";

test("employer picker: Indeed header 'Name - City, ST' keeps the name", () => {
  assert.equal(pickEmployerName(["Pennant Solutions Group - Richmond, VA"]), "Pennant Solutions Group");
});

test("employer picker: strips rating / review suffixes", () => {
  assert.equal(pickEmployerName(["Acme Health 4.1 out of 5 stars"]), "Acme Health");
  assert.equal(pickEmployerName(["Acme Health 1,234 reviews"]), "Acme Health");
});

test("employer picker: skips placeholders and job-board names, first usable wins", () => {
  assert.equal(pickEmployerName(["", "Company", "Indeed", "Confidential", "Real Corp", "Other Inc"]), "Real Corp");
  assert.equal(pickEmployerName(["Company", "LinkedIn"]), "");
  assert.equal(pickEmployerName([]), "");
  assert.equal(pickEmployerName(["x".repeat(120)]), "");
});

test("employer from JD text: explicit Company / Employer line only", () => {
  assert.equal(companyFromJdText("Senior Analyst\nCompany: Northwind Traders\nLocation: Remote"), "Northwind Traders");
  assert.equal(companyFromJdText("Employer: Confidential\nRemote"), "");
  assert.equal(companyFromJdText("We are a company that builds things."), "");
});

test("placeholder employers never match each other", () => {
  assert.equal(isPlaceholderCompany("Company"), true);
  const a = { company: "Confidential", title: "Salesforce Admin" };
  const b = { company: "Confidential", title: "Salesforce Admin" };
  assert.equal(isSameJobByCompanyTitle(a, b), false);
  assert.equal(isSameEmployer(a, b), false);
  // A real employer named in a placeholder row's JD still matches.
  assert.equal(
    isSameEmployer({ company: "Company", jdText: "Join Northwind Traders as an admin." }, { company: "Northwind Traders" }),
    true
  );
  assert.equal(isSameJobByCompanyTitle({ company: "Acme", title: "Dev" }, { company: "Acme", title: "Dev" }), true);
});
