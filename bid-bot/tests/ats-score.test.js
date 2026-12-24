import test from "node:test";
import assert from "node:assert/strict";

import {
  evaluateAtsScore,
  boostResumeForAts,
  buildAtsScoreRetryPrompt,
  selectProjectBankExcerpts,
  describeAtsGaps,
  buildMustProveBlock,
  buildProjectAssignmentBlock,
  projectBankPatternTitles,
  recentRolesDepthGaps,
  enforceAtsTerms,
  restoreLockedResumeFields,
  isKeywordDumpSkillsCategory
} from "../ats-score.js";
import { extractJdTerms } from "../ats-keywords.js";
import { stripClearanceFromTitle } from "../resume-json.js";
import { SF_ENTERPRISE_PROJECT_BANK } from "../prompts/sf-enterprise-projects.js";

const jd = `
Salesforce Technical Architect
Design Service Cloud solutions using Apex, Lightning Web Components, SOQL, and MuleSoft.
Lead integrations, data migration, security, and enterprise architecture.
`;

const strongResume = {
  name: "Candidate",
  email: "candidate@example.com",
  headline: "Salesforce Technical Architect",
  profile:
    "Salesforce architect delivering enterprise Service Cloud integrations, security, and data migration with Apex and MuleSoft.",
  technicalSummary: [
    "Architected Service Cloud case routing with Omni-Channel and Apex services.",
    "Shipped Lightning Web Components for agent desktops backed by SOQL-tuned queries.",
    "Integrated Salesforce with MuleSoft APIs for data migration and security controls."
  ],
  skills: [
    { category: "Salesforce Clouds", items: "Service Cloud" },
    { category: "Development", items: "Apex, Lightning Web Components, SOQL, MuleSoft" }
  ],
  experience: [
    {
      company: "Acme",
      title: "Salesforce Technical Architect",
      bullets: [
        "Led Service Cloud architecture for case management and Omni-Channel routing.",
        "Built Apex services and Lightning Web Components for agent productivity.",
        "Delivered MuleSoft integrations and SOQL-backed data migration with security reviews."
      ]
    },
    {
      company: "Beta",
      title: "Senior Salesforce Developer",
      bullets: [
        "Extended Service Cloud with Apex triggers and Lightning Web Components.",
        "Tuned SOQL and sharing rules for enterprise security requirements.",
        "Connected MuleSoft APIs to Salesforce for integrations and data sync."
      ]
    }
  ],
  education: [{ school: "University" }]
};

test("ATS score rewards JD keyword and Salesforce product coverage", () => {
  const strong = evaluateAtsScore(strongResume, {
    jdText: jd,
    jobTitle: "Salesforce Technical Architect",
    roleTrack: "sf"
  });
  const weak = evaluateAtsScore(
    {
      name: "Candidate",
      email: "candidate@example.com",
      profile: "Experienced technology professional.",
      skills: [{ category: "General", items: "Communication" }],
      experience: [{ company: "Acme", bullets: ["Worked with business teams."] }]
    },
    { jdText: jd, jobTitle: "Salesforce Technical Architect", roleTrack: "sf" }
  );

  assert.ok(strong.score >= 80, `expected strong baseline score, received ${strong.score}`);
  assert.ok(strong.score > weak.score);
  assert.equal(strong.missingProducts.length, 0);
  assert.ok(weak.missingProducts.includes("Service Cloud"));
  assert.ok(strong.components.productBulletProof?.score > 0);
  assert.ok(strong.components.experienceEvidence?.score > 0);
});

test("bold markup does not hide a catalog product from the ATS score", () => {
  const rich = structuredClone(strongResume);
  rich.skills = rich.skills.map((row) => ({
    ...row,
    items: `<b>${row.items}</b>`
  }));
  rich.experience = rich.experience.map((job) => ({
    ...job,
    bullets: job.bullets.map((bullet) => `<b>${bullet}</b>`)
  }));
  const scored = evaluateAtsScore(rich, {
    jdText: jd,
    jobTitle: "Salesforce Technical Architect",
    roleTrack: "sf"
  });
  assert.equal(scored.missingProducts.length, 0);
});

test("skills-only products score lower than skills-plus-bullet proof", () => {
  const skillsOnly = {
    name: "Candidate",
    email: "candidate@example.com",
    headline: "Salesforce Technical Architect",
    profile: "Salesforce architect focused on enterprise delivery.",
    skills: [
      { category: "Salesforce Clouds", items: "Service Cloud" },
      { category: "Development", items: "Apex, Lightning Web Components, SOQL, MuleSoft" }
    ],
    experience: [
      {
        company: "Acme",
        title: "Architect",
        bullets: ["Led delivery for business stakeholders.", "Improved release quality."]
      },
      {
        company: "Beta",
        title: "Developer",
        bullets: ["Supported releases.", "Worked with admins."]
      }
    ],
    education: [{ school: "University" }]
  };
  const withProof = evaluateAtsScore(strongResume, {
    jdText: jd,
    jobTitle: "Salesforce Technical Architect",
    roleTrack: "sf"
  });
  const withoutProof = evaluateAtsScore(skillsOnly, {
    jdText: jd,
    jobTitle: "Salesforce Technical Architect",
    roleTrack: "sf"
  });
  assert.ok(withoutProof.skillsOnlyProducts.length >= 1);
  assert.ok(
    withProof.components.productBulletProof.score > withoutProof.components.productBulletProof.score
  );
  assert.ok(withProof.score > withoutProof.score);
  const gaps = describeAtsGaps(withoutProof);
  assert.ok(gaps.tips.some((t) => /prove|bullets|skills but not enough/i.test(t)));
  assert.ok(!gaps.tips.some((t) => /add keyword row|JD Keywords row/i.test(t)));
});

test("ATS scoring is deterministic for identical inputs", () => {
  const first = evaluateAtsScore(strongResume, {
    jdText: jd,
    jobTitle: "Salesforce Technical Architect"
  });
  const second = evaluateAtsScore(strongResume, {
    jdText: jd,
    jobTitle: "Salesforce Technical Architect"
  });
  assert.equal(first.score, second.score);
  assert.deepEqual(first.components, second.components);
  assert.deepEqual(first.missingKeywords, second.missingKeywords);
});

test("boostResumeForAts cleans JD Keywords and aligns headline without token dumps", () => {
  const weak = {
    name: "Candidate",
    email: "candidate@example.com",
    headline: "Engineer",
    profile: "Experienced technology professional.",
    skills: [
      { category: "JD Keywords", items: "herndon, sponsorship, candidates" },
      { category: "Development", items: "Apex" }
    ],
    experience: [{ company: "Acme", title: "Engineer", bullets: ["Worked with business teams."] }],
    education: [{ school: "University" }]
  };
  const { data, changed } = boostResumeForAts(weak, {
    jdText: jd,
    jobTitle: "Salesforce Technical Architect"
  });
  assert.equal(changed, true);
  assert.equal(data.headline, "Engineer", "must not paste the JD title into headline");
  assert.ok(!(data.skills || []).some((r) => /keyword/i.test(String(r.category || ""))));
  assert.ok((data.skills || []).some((r) => r.category === "Development"));
  assert.ok(!/Hands-on with/i.test(String(data.profile || "")), "must not append product dump to profile");
});

test("stripClearanceFromTitle removes Public Trust and Secret notes", () => {
  assert.equal(
    stripClearanceFromTitle("Senior Salesforce Developer (Public Trust Clearance)"),
    "Senior Salesforce Developer"
  );
  assert.equal(
    stripClearanceFromTitle("Salesforce Architect - Secret Clearance Required"),
    "Salesforce Architect"
  );
  assert.equal(stripClearanceFromTitle("Senior Salesforce Engineer | TS/SCI"), "Senior Salesforce Engineer");
});

test("boostResumeForAts never copies clearance wording or exact JD title into headline", () => {
  const weak = {
    name: "Candidate",
    email: "candidate@example.com",
    headline: "Senior Salesforce Engineer (Public Trust Clearance)",
    profile: "Experienced technology professional.",
    skills: [{ category: "Development", items: "Apex" }],
    experience: [{ company: "Acme", title: "Engineer", bullets: ["Built Salesforce flows."] }],
    education: [{ school: "University" }]
  };
  const jdTitle = "Senior Salesforce Developer (Public Trust Clearance)";
  const { data } = boostResumeForAts(weak, {
    jdText: `${jdTitle} required.`,
    jobTitle: jdTitle
  });
  assert.equal(data.headline, "Senior Salesforce Engineer");
  assert.ok(!/clearance|public trust/i.test(String(data.headline || "")));
  assert.notEqual(String(data.headline || "").toLowerCase(), "senior salesforce developer");
});

test("selectProjectBankExcerpts prefers JD-aligned SF projects", () => {
  const excerpt = selectProjectBankExcerpts({
    jdText: "Health Cloud Epic FHIR MuleSoft patient integration",
    missingProducts: ["Health Cloud", "MuleSoft"],
    bank: SF_ENTERPRISE_PROJECT_BANK,
    maxProjects: 2
  });
  assert.ok(/Health Cloud|FHIR|Epic/i.test(excerpt));
  assert.ok(excerpt.length > 200);
});

test("buildAtsScoreRetryPrompt uses project bank and forbids JD Keywords", () => {
  const evaluation = evaluateAtsScore(
    {
      name: "Candidate",
      email: "c@x.com",
      skills: [{ category: "General", items: "Communication" }],
      experience: [{ company: "Acme", bullets: ["Did work."] }]
    },
    { jdText: jd, jobTitle: "Salesforce Technical Architect", roleTrack: "sf" }
  );
  const prompt = buildAtsScoreRetryPrompt(
    { experience: [{ company: "Acme" }, { company: "Beta" }] },
    evaluation,
    { jdText: jd, jobTitle: "Salesforce Technical Architect", roleTrack: "sf" }
  );
  assert.ok(/PROJECT BANK/i.test(prompt));
  assert.ok(/HARD FORBIDDEN/i.test(prompt));
  assert.ok(/JD Keywords/i.test(prompt));
  assert.ok(!/MISSING JD KEYWORD TOKENS/i.test(prompt));
  assert.ok(/Target is 90\+/.test(prompt));
  assert.match(prompt, /THREE most recent roles/);
  assert.match(prompt, /10–12 bullets/);
  assert.match(prompt, /numerical metric/);
});

test("JD Keywords dump does not prop up ATS after boost", () => {
  const base = {
    name: "Candidate",
    email: "candidate@example.com",
    headline: "Engineer",
    profile: "Experienced technology professional.",
    skills: [{ category: "Development", items: "Apex" }],
    experience: [{ company: "Acme", title: "Engineer", bullets: ["Worked with business teams."] }],
    education: [{ school: "University" }]
  };
  const withDump = {
    ...base,
    skills: [
      ...base.skills,
      {
        category: "JD Keywords",
        items:
          "salesforce, technical, architect, service, cloud, apex, lightning, components, soql, mulesoft, integrations, data, migration, security, enterprise, architecture, design, solutions"
      }
    ]
  };
  const beforeStrip = evaluateAtsScore(withDump, {
    jdText: jd,
    jobTitle: "Salesforce Technical Architect",
    roleTrack: "sf"
  });
  const { data, evaluation } = boostResumeForAts(withDump, {
    jdText: jd,
    jobTitle: "Salesforce Technical Architect",
    roleTrack: "sf"
  });
  assert.ok(!(data.skills || []).some((r) => /keyword/i.test(String(r.category || ""))));
  assert.ok(
    evaluation.score < beforeStrip.score,
    `expected dump strip to lower score (${beforeStrip.score} → ${evaluation.score})`
  );
  assert.ok(evaluation.score < 80, `dump-only coverage must not clear 80 after strip, got ${evaluation.score}`);
});

test("DE and FS ATS retry prompts forbid JD Keywords; DE repeats the project bank", () => {
  const deEval = evaluateAtsScore(
    {
      name: "Candidate",
      email: "c@x.com",
      skills: [{ category: "General", items: "SQL" }],
      experience: [{ company: "Acme", bullets: ["Pipelines."] }]
    },
    {
      jdText: "Snowflake dbt Airflow Kafka Senior Data Engineer",
      jobTitle: "Senior Data Engineer",
      roleTrack: "de"
    }
  );
  const dePrompt = buildAtsScoreRetryPrompt(
    { experience: [{ company: "Acme" }, { company: "Beta" }] },
    deEval,
    { jdText: "Snowflake dbt Airflow", jobTitle: "Senior Data Engineer", roleTrack: "de" }
  );
  assert.ok(/HARD FORBIDDEN/i.test(dePrompt));
  assert.ok(/JD Keywords/i.test(dePrompt));
  assert.ok(/PROJECT BANK/i.test(dePrompt));
  assert.ok(/hands-on work that matches this JD/i.test(dePrompt));
  assert.ok(/Snowflake|dbt|Airflow/i.test(dePrompt));
  assert.ok(/data-platform|pipeline workstream|data stack/i.test(dePrompt));

  const fsPrompt = buildAtsScoreRetryPrompt(
    { experience: [{ company: "Acme" }] },
    {
      score: 40,
      missingProducts: ["React"],
      missingKeywords: ["typescript", "kubernetes"]
    },
    { jdText: "React TypeScript Node.js", jobTitle: "Senior Full Stack Engineer", roleTrack: "fs" }
  );
  assert.ok(/HARD FORBIDDEN/i.test(fsPrompt));
  assert.ok(/JD Keywords/i.test(fsPrompt));
  assert.ok(!/PROJECT BANK EXCERPTS/i.test(fsPrompt));
  assert.ok(/hands-on work that matches this JD/i.test(fsPrompt));
  assert.ok(/product \/ platform workstream|application stack/i.test(fsPrompt));
});

test("DE track scores Snowflake and dbt from JD", () => {
  const deJd = `
Senior Data Engineer
Snowflake warehouse, dbt transformations, Apache Airflow orchestration, Kafka streaming.
`;
  const deResume = {
    name: "Candidate",
    email: "candidate@example.com",
    headline: "Senior Data Engineer",
    profile: "Data engineer building Snowflake warehouses with dbt and Airflow pipelines.",
    skills: [
      { category: "ETL & Data Pipeline Development", items: "Snowflake, dbt, Apache Airflow, Kafka" },
      { category: "Programming Languages", items: "Python, SQL" }
    ],
    experience: [
      {
        company: "Acme",
        title: "Senior Data Engineer",
        bullets: [
          "Built Snowflake marts and dbt incremental models fed by Airflow DAGs.",
          "Implemented Kafka consumers for streaming ingestion into the warehouse.",
          "Tuned Snowflake warehouses and dbt tests for pipeline reliability."
        ]
      },
      {
        company: "Beta",
        title: "Data Engineer",
        bullets: [
          "Owned Snowflake stages and dbt snapshots for analytics marts.",
          "Orchestrated Airflow backfills across Kafka-fed topics.",
          "Partnered with analysts on warehouse SLAs and data quality checks."
        ]
      }
    ],
    education: [{ school: "University" }]
  };
  const result = evaluateAtsScore(deResume, {
    jdText: deJd,
    jobTitle: "Senior Data Engineer",
    roleTrack: "de"
  });
  assert.ok(result.score >= 75, `expected strong DE score, received ${result.score}`);
  assert.equal(result.missingProducts.length, 0);
  assert.ok(result.components.domainProducts.matched >= 2);
});

test("FS track scores React and Node from JD", () => {
  const fsJd = `
Senior Full Stack Engineer
React, TypeScript, Node.js, AWS, Docker, Kubernetes, PostgreSQL.
`;
  const fsResume = {
    name: "Candidate",
    email: "candidate@example.com",
    headline: "Senior Full Stack Engineer",
    profile: "Full stack engineer shipping React and Node.js services on AWS with Docker and Kubernetes.",
    skills: [
      { category: "Programming Languages", items: "TypeScript, JavaScript" },
      { category: "Frontend", items: "React" },
      { category: "Backend & APIs", items: "Node.js, REST APIs" },
      { category: "Cloud & DevOps", items: "AWS, Docker, Kubernetes" }
    ],
    experience: [
      {
        company: "Acme",
        title: "Senior Full Stack Engineer",
        bullets: [
          "Delivered React TypeScript UI backed by Node.js APIs on AWS.",
          "Containerized services with Docker and deployed via Kubernetes.",
          "Hardened PostgreSQL schemas supporting the Node.js API layer."
        ]
      },
      {
        company: "Beta",
        title: "Software Engineer",
        bullets: [
          "Shipped React features with TypeScript for customer portals.",
          "Built Node.js services on AWS with Docker images.",
          "Operated Kubernetes deployments for the application stack."
        ]
      }
    ],
    education: [{ school: "University" }]
  };
  const result = evaluateAtsScore(fsResume, {
    jdText: fsJd,
    jobTitle: "Senior Full Stack Engineer",
    roleTrack: "fs"
  });
  assert.ok(result.score >= 70, `expected strong FS score, received ${result.score}`);
  assert.ok(result.components.domainProducts.matched >= 3);
});

test("describeAtsGaps lists missing items and how-to-improve tips", () => {
  const weak = evaluateAtsScore(
    {
      name: "Candidate",
      email: "c@x.com",
      headline: "Engineer",
      profile: "Technology professional.",
      skills: [{ category: "General", items: "Communication" }],
      experience: [{ company: "Acme", bullets: ["Supported teams."] }]
    },
    { jdText: jd, jobTitle: "Salesforce Technical Architect", roleTrack: "sf" }
  );
  const detail = describeAtsGaps(weak);
  assert.ok(detail.breakdown.length >= 3);
  assert.ok(detail.breakdown.some((b) => b.key === "productBulletProof"));
  assert.ok(detail.missingProducts.includes("Service Cloud"));
  assert.ok(detail.tips.some((t) => /Skills & tech to add|Service Cloud/i.test(t)));
  assert.ok(Array.isArray(detail.upgradeSkills) && detail.upgradeSkills.includes("Service Cloud"));
  assert.ok(Array.isArray(detail.findings) && detail.findings.length >= 1);
  assert.ok(detail.findings.some((f) => f.kind === "missing-products" && Array.isArray(f.items) && f.items.length));
  assert.ok(detail.summary);
  assert.match(detail.rebuildPrompt || "", /Skills & tech to ADD/i);
  if (detail.weaveTech?.length) {
    assert.ok(detail.tips.some((t) => /JD tech language to weave/i.test(t)));
  }

  const strongDetail = describeAtsGaps(
    evaluateAtsScore(strongResume, {
      jdText: jd,
      jobTitle: "Salesforce Technical Architect",
      roleTrack: "sf"
    })
  );
  assert.equal(strongDetail.missingProducts.length, 0);
  assert.ok(strongDetail.tips.length >= 1);
  assert.ok(
    strongDetail.tips.every((t) => !/add a "JD Keywords"|keyword-dump row to pad/i.test(t)),
    `unexpected tips: ${strongDetail.tips.join(" | ")}`
  );
});

test("MUST PROVE block lists every JD term the scorer counts, plus title words and per-role proof", () => {
  const jdLong = `Senior Salesforce Developer. Build Apex triggers, Lightning Web Components, SOQL, Flow,
Experience Cloud portals, MuleSoft integrations, CI/CD with Copado, Data Cloud, Agentforce, CPQ,
Service Cloud case routing, Omni-Channel, Sales Cloud forecasting, Marketing Cloud journeys,
Tableau CRM dashboards, Shield encryption, sharing rules, governor limits, unit testing, code review.`;
  const block = buildMustProveBlock(jdLong, "sf", { jobTitle: "Senior Salesforce Developer" });
  const scored = extractJdTerms(jdLong, { roleTrack: "sf", jobTitle: "Senior Salesforce Developer" });
  assert.ok(scored.length > 10, "fixture should have more than 10 scored terms");
  for (const term of scored) assert.ok(block.includes(term), `missing scored term: ${term}`);
  assert.match(block, /TWO most recent roles names ≥3/);
  assert.match(block, /THREE most recent roles has 10–12 bullets/);
  assert.match(block, /Target-title words/);
});

test("ATS project-bank retry runs for scores below ATS_RETRY_BELOW (90)", async () => {
  const { shouldRetryAtsScore, ATS_RETRY_BELOW, ATS_TARGET_SCORE } = await import("../ats-score.js");
  assert.equal(ATS_TARGET_SCORE, 90);
  assert.equal(ATS_RETRY_BELOW, 90);
  assert.equal(shouldRetryAtsScore(17), true);
  assert.equal(shouldRetryAtsScore(55), true);
  assert.equal(shouldRetryAtsScore(59.9), true);
  assert.equal(shouldRetryAtsScore(81), true);
  assert.equal(shouldRetryAtsScore(89.9), true);
  assert.equal(shouldRetryAtsScore(90), false);
  assert.equal(shouldRetryAtsScore("42"), true);
  assert.equal(shouldRetryAtsScore(undefined), false);
  assert.equal(shouldRetryAtsScore(null), false);
  assert.equal(shouldRetryAtsScore(NaN), false);
});

test("extra resume rewrites: 0, 1 or 2, unset keeps two, and the batch loop obeys it", async () => {
  const { normalizeAtsRewriteMax } = await import("../ats-score.js");
  assert.deepEqual([0, "0", 1, 2].map(normalizeAtsRewriteMax), [0, 0, 1, 2]);
  for (const v of [undefined, null, "", " ", 9, -1, 1.5, "x"]) assert.equal(normalizeAtsRewriteMax(v), 2);
  const { readFileSync } = await import("node:fs");
  const bg = readFileSync(new URL("../background.js", import.meta.url), "utf8");
  assert.match(bg, /const maxRewrites = await getAtsRewriteMax\(\);/);
  assert.match(bg, /attempt <= maxRewrites && needsRewrite\(\)/);
  const html = readFileSync(new URL("../popup.html", import.meta.url), "utf8");
  assert.deepEqual([...html.matchAll(/data-ats-rewrites="(\d)"/g)].map((m) => m[1]), ["0", "1", "2"]);
});

test("recentRolesDepthGaps flags a short third role and thin metrics", () => {
  const plain = (n) => Array.from({ length: n }, () => "Built the integration for the platform team.");
  const withMetrics = (n) =>
    Array.from({ length: n }, (_, i) =>
      i < 2 ? `Cut cycle time by ${12 + i} percent.` : "Built the integration for the platform team."
    );
  const gaps = recentRolesDepthGaps({
    experience: [
      { company: "Alpha", bullets: withMetrics(11) },
      { company: "Beta", bullets: withMetrics(10) },
      { company: "Gamma", bullets: plain(4) }
    ]
  });
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].company, "Gamma");
  assert.equal(gaps[0].short, true);
  assert.equal(gaps[0].thinMetrics, true);

  const metricGap = recentRolesDepthGaps({
    experience: [{ company: "Alpha", bullets: ["Cut cycle time by 12 percent.", ...plain(9)] }]
  });
  assert.equal(metricGap.length, 1);
  assert.equal(metricGap[0].short, false);
  assert.equal(metricGap[0].thinMetrics, true);
});

test("buildProjectAssignmentBlock maps bank projects onto three employers", () => {
  const block = buildProjectAssignmentBlock("Health Cloud FHIR MuleSoft patient integration", "sf", {
    jobTitle: "Senior Salesforce Developer"
  });
  assert.match(block, /three most recent/i);
  assert.match(block, /10–12/);
  assert.match(block, /person prompt sets per-employer bullet counts/i);
  assert.match(block, /Health Cloud|FHIR|MuleSoft|Patient 360|Siemens|JetBlue|Assign these bank patterns/i);
  assert.match(block, /opening project-bank library/i);
  // Titles/order only — do not re-paste full case-study bodies (multi-JD look).
  assert.ok(block.length < 2500, `assignment block too large (${block.length})`);
  assert.doesNotMatch(block, /Reported outcomes:/i);
  const fs = buildProjectAssignmentBlock("React TypeScript Node.js", "fs");
  assert.match(fs, /10–12/);
  assert.doesNotMatch(fs, /Assign these bank patterns/i);
});

test("buildProjectAssignmentBlock DE prefers absolute metrics and title-only patterns", () => {
  const block = buildProjectAssignmentBlock(
    "Senior Data Engineer Snowflake dbt Apache Airflow AWS Glue",
    "de",
    { jobTitle: "Senior Data Engineer", companyName: "Acme" }
  );
  assert.match(block, /absolute metrics/i);
  assert.match(block, /Never use percentage/i);
  assert.match(block, /Assign these bank patterns/i);
  assert.doesNotMatch(block, /Reported outcomes:/i);
  assert.ok(block.length < 2500, `DE assignment block too large (${block.length})`);
});

test("projectBankPatternTitles keeps first lines only", () => {
  const titles = projectBankPatternTitles(
    "1. Siemens — Enterprise Data Cloud\nProblem and architecture: long body\n\n2. Symend — Modern Analytics\nMore body",
    2
  );
  assert.deepEqual(titles, [
    "1. Siemens — Enterprise Data Cloud",
    "2. Symend — Modern Analytics"
  ]);
});

test("enforceAtsTerms adds missing title words and products without renaming employers", () => {
  const resume = {
    name: "Casey Nguyen",
    email: "casey@example.com",
    phone: "555-0100",
    headline: "Platform Engineer",
    profile: "Builds enterprise systems.",
    skills: [{ category: "Development", items: "Apex" }],
    experience: [
      {
        company: "Northwind",
        title: "Engineer",
        dates: "2020-2024",
        location: "Austin, TX",
        bullets: ["Built internal tools for the support team."]
      }
    ],
    education: [{ school: "State University", degree: "BS" }],
    certifications: ["Admin"]
  };
  const jdText = "Senior Salesforce Developer with Apex, Lightning Web Components, and Service Cloud.";
  const jobTitle = "Senior Salesforce Developer";
  const before = evaluateAtsScore(resume, { jdText, jobTitle, roleTrack: "sf" });
  const { data, evaluation, changed } = enforceAtsTerms(resume, {
    jdText,
    jobTitle,
    roleTrack: "sf"
  });
  assert.equal(changed, true);
  assert.equal(data.name, "Casey Nguyen");
  assert.equal(data.experience[0].company, "Northwind");
  assert.equal(data.experience[0].title, "Engineer");
  assert.equal(data.experience[0].dates, "2020-2024");
  assert.equal(data.experience[0].location, "Austin, TX");
  const blob = [data.headline, data.profile, ...(data.technicalSummary || [])].join(" ");
  assert.match(blob, /Senior/);
  assert.match(blob, /Salesforce/);
  assert.match(blob, /Developer/);
  assert.notEqual(String(data.headline).trim().toLowerCase(), jobTitle.toLowerCase());
  assert.match(data.experience[0].bullets.join(" "), /Service Cloud/);
  assert.match(data.experience[0].bullets.join(" "), /Lightning Web Components/);
  assert.ok(!(data.skills || []).some((row) => isKeywordDumpSkillsCategory(row.category)));
  assert.ok(evaluation.score > before.score, `${before.score} → ${evaluation.score}`);
});

test("restoreLockedResumeFields keeps identity and employers and keeps rewritten bullets", () => {
  const locked = {
    name: "Casey Nguyen",
    email: "casey@example.com",
    phone: "555-0100",
    linkedin: "https://linkedin.com/in/bsjbe",
    location: "Austin, TX",
    education: [{ school: "State University" }],
    certifications: ["Admin"],
    experience: [
      {
        company: "Northwind",
        title: "Engineer",
        dates: "2020-2024",
        location: "Austin, TX",
        bullets: ["Old bullet."]
      }
    ]
  };
  const rewritten = {
    name: "Someone Else",
    email: "x@y.com",
    education: [{ school: "Fake School" }],
    certifications: ["Invented Cert"],
    experience: [
      {
        company: "Invented Co",
        title: "CTO",
        dates: "1999",
        location: "Nowhere",
        bullets: ["Delivered Apex services for the support platform."]
      }
    ]
  };
  const out = restoreLockedResumeFields(rewritten, locked);
  assert.equal(out.name, "Casey Nguyen");
  assert.equal(out.email, "casey@example.com");
  assert.equal(out.phone, "555-0100");
  assert.equal(out.experience[0].company, "Northwind");
  assert.equal(out.experience[0].title, "Engineer");
  assert.equal(out.experience[0].dates, "2020-2024");
  assert.equal(out.experience[0].location, "Austin, TX");
  assert.match(out.experience[0].bullets[0], /Apex/);
  assert.equal(out.education[0].school, "State University");
  assert.deepEqual(out.certifications, ["Admin"]);
});
