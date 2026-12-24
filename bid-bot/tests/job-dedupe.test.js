import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeCompanyName,
  titlesMatch,
  isSameJobByCompanyTitle,
  findAppliedSameJob
} from "../job-dedupe.js";

test("company names ignore legal suffixes and punctuation", () => {
  assert.equal(normalizeCompanyName("FormativGroup, LLC."), normalizeCompanyName("FormativGroup"));
  assert.equal(normalizeCompanyName("Xoriant Corporation"), normalizeCompanyName("Xoriant"));
});

test("FormativGroup: short title is the start of the long one (rows 75 vs 132)", () => {
  assert.equal(
    titlesMatch("Senior Salesforce Certified Developer", "Senior Salesforce Certified Developer - Government Cloud"),
    true
  );
  assert.equal(
    titlesMatch("Senior Salesforce Certified Developer – Government Cloud", "Senior Salesforce Certified Developer - Government Cloud"),
    true
  );
});

test("short or different titles do not match", () => {
  assert.equal(titlesMatch("Senior Salesforce Developer", "Senior Salesforce Developer - Marketing Cloud"), false);
  assert.equal(titlesMatch("Salesforce Business Analyst", "Salesforce Product Owner/Strategist"), false);
  assert.equal(titlesMatch("", "Anything"), false);
});

test("different companies with the same title are different jobs", () => {
  assert.equal(
    isSameJobByCompanyTitle(
      { company: "FormativGroup", title: "Senior Salesforce Certified Developer" },
      { company: "NeuraFlash", title: "Senior Salesforce Certified Developer" }
    ),
    false
  );
});

test("findAppliedSameJob only matches applied rows and skips the row itself", () => {
  const queue = [
    { csvRow: 75, applied: true, company: "FormativGroup", title: "Senior Salesforce Certified Developer - Government Cloud" },
    { csvRow: 132, applied: false, company: "FormativGroup", title: "Senior Salesforce Certified Developer" },
    { csvRow: 99, applied: false, company: "FormativGroup", title: "Senior Salesforce Solution Architect – Presales" }
  ];
  const hit = findAppliedSameJob(queue[1], queue, { excludeCsvRow: 132 });
  assert.equal(hit?.csvRow, 75);
  assert.equal(findAppliedSameJob(queue[2], queue, { excludeCsvRow: 99 }), null);
  assert.equal(findAppliedSameJob(queue[0], queue, { excludeCsvRow: 75 }), null);
});

import { extractRequisitionIds, isSameEmployer, findCoveringJob } from "../job-dedupe.js";

test("requisition ids from Workday links and JD text", () => {
  assert.deepEqual(
    extractRequisitionIds({
      jdLink: "https://myhrabc.wd5.myworkdayjobs.com/Global/job/Remote-Pennsylvania/Salesforce-Business-Analyst_R2618936?source=jobgether"
    }),
    ["R2618936"]
  );
  assert.deepEqual(
    extractRequisitionIds({ jdLink: "https://veradigm.wd12.myworkdayjobs.com/VR/job/Remote---US/Expert-Business-Analyst--Salesforce_JR11186" }),
    ["JR11186"]
  );
  assert.deepEqual(extractRequisitionIds({ jdText: "Req ID: 398253 · Plano, TX" }), ["398253"]);
  assert.deepEqual(extractRequisitionIds({ jdText: "job requisition id JR11186" }), ["JR11186"]);
  // Short numbers (years, zips) are not requisitions.
  assert.deepEqual(extractRequisitionIds({ jdText: "Req 2026 hiring plan" }), []);
});

test("same employer: equal names, or the old/parent name appears in the other JD", () => {
  assert.equal(isSameEmployer({ company: "Veradigm" }, { company: "Veradigm, Inc." }), true);
  assert.equal(
    isSameEmployer({ company: "Allscripts", jdText: "Veradigm is a healthcare technology company…" }, { company: "Veradigm" }),
    true
  );
  assert.equal(isSameEmployer({ company: "Allscripts", jdText: "Healthcare IT." }, { company: "Veradigm" }), false);
});

test("findCoveringJob: Allscripts row 96 is covered by applied Veradigm row 44 (same title)", () => {
  const queue = [
    { csvRow: 44, company: "Veradigm", title: "Expert Business Analyst, Salesforce", applied: true, status: "done" },
    { csvRow: 96, company: "Allscripts", title: "Expert Business Analyst, Salesforce", status: "pending" }
  ];
  const job = { ...queue[1], jdText: "At Veradigm, we believe…" };
  const hit = findCoveringJob(job, queue, { excludeCsvRow: 96 });
  assert.equal(hit?.row?.csvRow, 44);
  assert.match(hit.reason, /applied row 44/);
});

test("findCoveringJob: same requisition id at the same employer", () => {
  const queue = [
    {
      csvRow: 92,
      company: "AmerisourceBergen",
      title: "Salesforce Business Analyst",
      applied: true,
      jdLink: "https://myhrabc.wd5.myworkdayjobs.com/Global/job/X/Salesforce-Business-Analyst_R2618936"
    }
  ];
  const job = {
    csvRow: 300,
    company: "Cencora",
    title: "Business Analyst - Salesforce (USPAH)",
    jdText: "AmerisourceBergen is now Cencora. job requisition id R2618936"
  };
  const hit = findCoveringJob(job, queue, { excludeCsvRow: 300 });
  assert.match(hit?.reason || "", /requisition R2618936/);
});

test("findCoveringJob: built rows only count when includeBuilt (pre-generate)", () => {
  const queue = [{ csvRow: 47, company: "EverCommerce", title: "EverHealth - Sr Salesforce Administrator / Architect (Remote, US)", status: "done" }];
  const job = { csvRow: 218, company: "EverCommerce", title: "EverHealth - Sr Salesforce Administrator / Architect (Remote, US)" };
  assert.equal(findCoveringJob(job, queue, { excludeCsvRow: 218 }), null);
  assert.equal(findCoveringJob(job, queue, { excludeCsvRow: 218, includeBuilt: true })?.row?.csvRow, 47);
});

/* Applied-company history (2026-12-01): a fresh Load from sheet dropped Applied rows that were no
 * longer on the capture sheet (queue applied count 56 → 52), so these employers came back as new
 * pending rows and the same-company skip did not know them. */
import { companyHistoryKey, addAppliedCompanies, findAppliedCompanyInHistory } from "../job-dedupe.js";

const PAST_APPLIED = [
  { company: "TechniPros, LLC", link: "dice.com/job-detail/technipros-1" },
  { company: "Saltbox Mgmt", link: "saltbox.com/jobs/1" },
  { company: "Peraton", link: "careers.peraton.com/jobs/1" },
  { company: "DaVita", link: "careers.davita.com/job/123" },
  { company: "Veeam", link: "careers.veeam.com/vacancies/1" },
  { company: "Codeforce 360", link: "dice.com/job-detail/codeforce-1" },
  { company: "Growth Acceleration Partners", link: "jobs.lever.co/wearegap/1" },
  { company: "Gaggle Net, Inc.", link: "gaggle.bamboohr.com/careers/1" }
];

test("applied history: employers of past runs are found again after a fresh sheet load", () => {
  const { map, added } = addAppliedCompanies({}, PAST_APPLIED, { at: "2026-12-01T12:00:00Z", src: "sheet" });
  assert.equal(added, 8);
  for (const company of [
    "TechniPros",
    "technipros llc",
    "Saltbox Management",
    "Saltbox Mgmt.",
    "PERATON",
    "Peraton Inc.",
    "DaVita, Inc.",
    "Veeam",
    "Codeforce 360",
    "CodeForce 360 LLC",
    "Growth Acceleration Partners",
    "Growth Acceleration Partners, LLC"
  ]) {
    const hit = findAppliedCompanyInHistory({ csvRow: 300, company, title: "Salesforce Developer" }, map);
    assert.ok(hit, `${company} should match the applied history`);
    assert.match(hit.reason, /^already applied .+ \(applied history, other title\)$/);
  }
  assert.equal(
    findAppliedCompanyInHistory({ company: "TechniPros" }, map).reason,
    "already applied TechniPros, LLC (applied history, other title)"
  );
  assert.equal(map.technipros.src, "sheet");
  assert.equal(map.technipros.at, "2026-12-01T12:00:00Z");
});

test("applied history: Gaggle matches Gaggle Net, Inc. (trailing domain word), both ways", () => {
  assert.equal(companyHistoryKey("Gaggle Net, Inc."), "gaggle");
  assert.equal(companyHistoryKey("Gaggle.Net"), "gaggle");
  assert.equal(companyHistoryKey("Gaggle"), "gaggle");
  const { map } = addAppliedCompanies({}, PAST_APPLIED);
  assert.ok(findAppliedCompanyInHistory({ company: "Gaggle" }, map));
  const other = addAppliedCompanies({}, ["Gaggle"]).map;
  assert.ok(findAppliedCompanyInHistory({ company: "Gaggle Net, Inc." }, other));
  // Short names keep the word: "Blue Net" is not "Blue", "Box.com" is not "Box".
  assert.equal(companyHistoryKey("Blue Net"), "bluenet");
  assert.equal(companyHistoryKey("Box.com"), "boxcom");
});

test("applied history: spaces inside the name do not matter, a trailing .org is cut", () => {
  assert.equal(companyHistoryKey("Infoorigin Inc"), "infoorigin");
  assert.equal(companyHistoryKey("INFO ORIGIN INC"), "infoorigin");
  assert.equal(companyHistoryKey("Kiva.org"), "kiva");
  assert.equal(companyHistoryKey("Kiva"), "kiva");
  assert.equal(companyHistoryKey("Kiva.org, Inc."), "kiva");
  assert.equal(companyHistoryKey("Acme Health Org"), "acmehealth");
  // Written as a word, a short name keeps it: "Kiva Org" is not cut, "Blue Org" is not "Blue".
  assert.equal(companyHistoryKey("Blue Org"), "blueorg");
  const { map } = addAppliedCompanies({}, ["Infoorigin Inc", "Kiva.org"]);
  assert.ok(findAppliedCompanyInHistory({ company: "INFO ORIGIN INC" }, map));
  assert.ok(findAppliedCompanyInHistory({ company: "Kiva" }, map));
  // Whole leading words of a 5+ letter name match (2026-12-03); partial words never do.
  const katmai = addAppliedCompanies({}, ["Katmai"]).map;
  assert.ok(findAppliedCompanyInHistory({ company: "Katmai Government Services" }, katmai));
  assert.equal(findAppliedCompanyInHistory({ company: "Info Origin Labs" }, map), null);
});

test("applied history: maps saved with the earlier key form (spaces, uncut .org) still match", () => {
  const stored = {
    "growth acceleration partners": { name: "Growth Acceleration Partners", at: "t0", src: "queue", link: "jobs.example.com/gap/1" },
    "kiva org": { name: "Kiva.org", at: "t0", src: "sheet", link: "jobs.example.com/kiva/1" },
    acme: { name: "Acme Corp", at: "t0", src: "mark", link: "jobs.example.com/acme/1" }
  };
  assert.ok(findAppliedCompanyInHistory({ company: "Growth Acceleration Partners, LLC" }, stored));
  assert.ok(findAppliedCompanyInHistory({ company: "Kiva" }, stored));
  assert.ok(findAppliedCompanyInHistory({ company: "ACME" }, stored));
  const res = addAppliedCompanies(stored, ["Growth Acceleration Partners", "Kiva", "Acme Corp", "Peraton"]);
  assert.equal(res.added, 1);
  assert.deepEqual(Object.keys(res.map).sort(), ["acme", "growth acceleration partners", "kiva org", "peraton"]);
});

test("applied history: a different company with a similar name never matches", () => {
  const { map } = addAppliedCompanies({}, [
    ...PAST_APPLIED,
    "Delta",
    "Sky Solutions",
    "Blue",
    "Acme Health",
    "Peak Technologies"
  ]);
  for (const company of [
    "Delta Dental",
    "Delta Air Lines",
    "Sky Systems",
    "Blue Net",
    "Blue Cross",
    "Codeforce 365",
    "Growth Partners",
    "TechniPro",
    "Techni Pros Staffing",
    "Acme",
    "Peak"
  ]) {
    assert.equal(
      findAppliedCompanyInHistory({ company, title: "Salesforce Developer" }, map),
      null,
      `${company} must not match`
    );
  }
  // Since 2026-12-03 one name's whole leading words (5+ letters, not generic, no staffing
  // tail) are the same employer: Veeam Software = Veeam, Peraton Labs = Peraton, ...
  for (const [company, name] of [
    ["Veeam Software", "Veeam"],
    ["Peraton Labs", "Peraton"],
    ["DaVita Kidney Care", "DaVita"],
    ["Codeforce", "Codeforce 360"],
    ["Saltbox", "Saltbox Mgmt"]
  ]) {
    assert.equal(findAppliedCompanyInHistory({ company, title: "Salesforce Developer" }, map)?.name, name, company);
  }
});

test("applied history: placeholder employers are never stored or matched", () => {
  const { map, added } = addAppliedCompanies({}, ["Company", "", "Confidential", "The Company", "Co.", null, { company: "Client" }]);
  assert.equal(added, 0);
  assert.deepEqual(map, {});
  assert.equal(companyHistoryKey("Company"), "");
  assert.equal(companyHistoryKey("The Company"), "");
  const real = addAppliedCompanies({}, ["Peraton"]).map;
  assert.equal(findAppliedCompanyInHistory({ company: "Company" }, real), null);
  assert.equal(findAppliedCompanyInHistory({ company: "" }, real), null);
  assert.equal(findAppliedCompanyInHistory({ company: "Peraton" }, null), null);
  assert.equal(findAppliedCompanyInHistory({ company: "Peraton" }, {}), null);
  // Object keys of the map prototype are not employers.
  assert.equal(findAppliedCompanyInHistory({ company: "Constructor" }, real), null);
});

test("applied history: case, punctuation, legal suffixes and a leading The do not matter", () => {
  assert.equal(companyHistoryKey("ACME, Inc."), "acme");
  assert.equal(companyHistoryKey("Acme Corp"), "acme");
  assert.equal(companyHistoryKey("acme GmbH"), "acme");
  assert.equal(companyHistoryKey("Acme Ltd."), "acme");
  assert.equal(companyHistoryKey("Acme L.L.C."), "acme");
  assert.equal(companyHistoryKey("The Hartford"), "hartford");
  assert.equal(companyHistoryKey("Johnson & Johnson"), companyHistoryKey("Johnson and Johnson"));
  assert.equal(companyHistoryKey("Northwind Intl Svcs"), "northwindinternationalservices");
});

test("applied history: first entry wins, the input map is not changed, the row's own link is exempt", () => {
  const first = addAppliedCompanies({}, [{ company: "Veeam", link: "careers.veeam.com/vacancies/1" }], { at: "t1", src: "mark" });
  const second = addAppliedCompanies(first.map, [{ companyName: "VEEAM Inc.", link: "other.link/2" }, "Peraton"], {
    at: "t2",
    src: "queue"
  });
  assert.equal(second.added, 1);
  // Name / date / source of the first entry stay; the later application's link is kept too.
  assert.equal(second.links, 1);
  assert.deepEqual(second.map.veeam, {
    name: "Veeam",
    at: "t1",
    src: "mark",
    link: "careers.veeam.com/vacancies/1",
    links: ["other.link/2"]
  });
  assert.deepEqual(first.map.veeam, { name: "Veeam", at: "t1", src: "mark", link: "careers.veeam.com/vacancies/1" });
  assert.equal(second.map.peraton.src, "queue");
  assert.equal(first.map.peraton, undefined);
  // A link that is already recorded is not added twice.
  const third = addAppliedCompanies(second.map, [{ company: "Veeam", link: "OTHER.link/2/" }, { company: "Veeam" }]);
  assert.equal(third.added + third.links, 0);
  // A recorded application is this very job → not "another title" (sameJobAppliedVerdict has it).
  const job = { company: "Veeam", title: "Salesforce Developer" };
  assert.equal(findAppliedCompanyInHistory(job, second.map, { linkKey: "careers.veeam.com/vacancies/1" }), null);
  assert.equal(findAppliedCompanyInHistory(job, second.map, { linkKey: "other.link/2" }), null);
  assert.ok(findAppliedCompanyInHistory(job, second.map, { linkKey: "careers.veeam.com/vacancies/9" }));
  assert.ok(findAppliedCompanyInHistory(job, second.map));
});

/* Same job, earlier run (2026-12-01): 28 pending rows carried the link of an applied-history
 * entry after a fresh Load from sheet; the same-company check exempts the job's own link and no
 * other check looked at history links, so the dry-run pre-check reported 0. */
import {
  sameJobAppliedVerdict,
  findAppliedSameJobInHistory,
  appliedHistoryOfPerson,
  SAME_JOB_APPLIED_CODE
} from "../job-dedupe.js";
import { normalizeJobLink } from "../sheets.js";
import { readFileSync } from "node:fs";

const ACME_LINK = "https://jobs.example.com/Acme/JobBoard/Opportunity/OpportunityDetail?opportunityId=AB12-cd34";
const STORED_HISTORY = {
  p1: addAppliedCompanies(
    {},
    [
      { company: "Acme Corp", link: normalizeJobLink(ACME_LINK) },
      { company: "Acme Corp", link: normalizeJobLink("https://jobs.example.com/acme/2") },
      { company: "Northwind", link: normalizeJobLink("https://boards.example.com/northwind/jobs/77") }
    ],
    { at: "2026-12-01T10:00:00Z", src: "queue" }
  ).map,
  p2: addAppliedCompanies({}, [{ company: "Globex", link: normalizeJobLink("https://globex.example.com/jobs/5") }]).map
};
const verdictFor = (job, profileId = "p1") =>
  sameJobAppliedVerdict(job, appliedHistoryOfPerson(STORED_HISTORY, profileId), {
    linkKey: normalizeJobLink(job.jdLink || "")
  });

test("same job: a pending row with the link of a recorded application is skipped with its own code", () => {
  const verdict = verdictFor({ csvRow: 12, status: "pending", company: "Acme Corp", title: "Salesforce Developer", jdLink: ACME_LINK });
  assert.deepEqual(verdict, {
    skip: true,
    code: "same_job_applied",
    reason: "already applied (same job, earlier run)"
  });
  assert.equal(SAME_JOB_APPLIED_CODE, "same_job_applied");
  // Second applied job at the same employer (kept in `links`), and a company name that changed.
  assert.equal(verdictFor({ company: "Acme", jdLink: "https://jobs.example.com/acme/2?utm_source=x" }).skip, true);
  assert.equal(verdictFor({ company: "Acme Holdings (new name)", jdLink: ACME_LINK }).skip, true);
  // Another job at that employer, no link, no history → nothing from this check.
  assert.equal(verdictFor({ company: "Acme Corp", jdLink: "https://jobs.example.com/acme/3" }).skip, false);
  assert.equal(verdictFor({ company: "Acme Corp", jdLink: "" }).skip, false);
  assert.equal(sameJobAppliedVerdict({ jdLink: ACME_LINK }, null).skip, false);
  assert.equal(sameJobAppliedVerdict(null, STORED_HISTORY.p1).skip, false);
});

test("same job: an Applied row, a restored row and a forced rebuild are not flagged", () => {
  const row = { csvRow: 12, company: "Acme Corp", jdLink: ACME_LINK };
  assert.equal(verdictFor({ ...row, status: "done", applied: true }).skip, false);
  assert.equal(verdictFor({ ...row, status: "pending", precheckOverride: true }).skip, false);
  assert.equal(verdictFor({ ...row, status: "pending", forceRebuild: true }).skip, false);
  assert.equal(verdictFor({ ...row, status: "pending" }).skip, true);
});

test("same job: links are compared without case", () => {
  const upper = ACME_LINK.replace("/Acme/JobBoard/", "/ACME/JOBBOARD/").replace("AB12-cd34", "ab12-CD34");
  assert.equal(verdictFor({ company: "Acme Corp", jdLink: upper }).skip, true);
  // Also when the caller hands over links that were not lower-cased, or a trailing slash.
  const map = { acme: { name: "Acme Corp", at: "t", src: "mark", link: "https://Jobs.Example.com/Acme/Job/9" } };
  assert.ok(findAppliedSameJobInHistory(map, "https://jobs.example.com/acme/job/9/"));
  assert.equal(sameJobAppliedVerdict({ jdLink: "HTTPS://JOBS.EXAMPLE.COM/ACME/JOB/9" }, map).skip, true);
  assert.equal(findAppliedSameJobInHistory(map, "https://jobs.example.com/acme/job/90"), null);
});

test("same job: another person's history bucket never flags the row", () => {
  const row = { csvRow: 12, status: "pending", company: "Acme Corp", jdLink: ACME_LINK };
  assert.equal(verdictFor(row, "p1").skip, true);
  assert.equal(verdictFor(row, "p2").skip, false);
  assert.equal(verdictFor(row, "p3").skip, false);
  assert.equal(verdictFor(row, "").skip, false);
  assert.deepEqual(appliedHistoryOfPerson(STORED_HISTORY, "constructor"), {});
  assert.deepEqual(appliedHistoryOfPerson(null, "p1"), {});
  assert.equal(appliedHistoryOfPerson({ _: STORED_HISTORY.p1 }, "").acme.name, "Acme Corp");
});

test("same job: the check has no toggle — it runs with the same-company skip off", () => {
  // The verdict takes no setting at all …
  const row = { csvRow: 12, status: "pending", company: "Acme Corp", jdLink: ACME_LINK };
  assert.equal(verdictFor(row).code, "same_job_applied");
  // … and the same-company helper (the opt-in one) stays silent for the job's own link.
  assert.equal(
    findAppliedCompanyInHistory(row, STORED_HISTORY.p1, { linkKey: normalizeJobLink(ACME_LINK) }),
    null
  );
  // background.js: the history is always loaded and the same-job verdict is taken before, and
  // outside of, the toggle-gated checks in all three places.
  const src = readFileSync(new URL("../background.js", import.meta.url), "utf8");
  const precheck = src.slice(src.indexOf("async function precheckPendingQueue("), src.indexOf("async function getBatchPriorityOrder("));
  assert.match(precheck, /const history = await getAppliedCompanyHistory\(person\);/);
  assert.match(precheck, /let verdict = sameJobVerdictForJob\(j, history\);\s+if \(!verdict\.skip && runRules\)/);
  assert.equal((src.match(/let verdict = sameJobVerdictForJob\(/g) || []).length, 3);
  assert.doesNotMatch(src, /if \(precheckRulesOn \|\| sameCompanyOn \|\| hybridOn\) \{/);
  assert.match(src, /same_job_applied: "same job already applied"/);
});
