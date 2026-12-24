import test from "node:test";
import assert from "node:assert/strict";

import { plainTextToResumeData } from "../resume-text.js";
import {
  getAllTemplates,
  getTemplateById,
  resumeJsonToHtml,
  TEMPLATE_ACCENTS
} from "../templates/index.js";
import { contactLine, linkedInDisplay } from "../templates/shared.js";

function resumeWithEducation(eduBody) {
  return `DREW ELLIOTT DE SANTANA
SENIOR SALESFORCE SPECIALIST
Paulista, Pernambuco, Brazil | jztrertvnghnr1757v@gmail.com

SUMMARY
Senior Salesforce Specialist with 9 years of experience.

EXPERIENCE
Intrado
Senior Salesforce Engineer
Jun 2024 – Present
Colorado, United States | Remote
Did Salesforce work.

EDUCATION
${eduBody}

SKILLS
Salesforce Clouds: Sales Cloud, Service Cloud
`;
}

test("title-first pipe meta roles keep company, location, project, and five jobs", () => {
  const dash = "\u2013";
  const text = `Casey de Rivera
Senior Data Engineer | Azure Databricks Engineer | Cloud Data Platforms
Paulista, Pernambuco, Brazil | +55 81 95550199 | casey.example201@gmail.com | LinkedIn
Professional Summary
Senior Data Engineer with nearly 10 years of experience in backend development and data engineering.
Technical Skills
Programming Languages: Python, PySpark, SQL, Scala, Java
Visualization & Reporting: Power BI, SSRS, BI Data Models, Analytical Reporting
Professional Experience
Senior Data Engineer
Deliveroo | London, United Kingdom | Remote
November 2024 ${dash} Present
Project Focus: Delivery Marketplace Data Lakehouse and Operational Analytics
- Engineered PySpark and SQL pipelines using Azure Databricks.
Senior Analytics Engineer / AI Consultant
Toptal | New York, United States | Remote
September 2022 ${dash} September 2024
Project Focus: Enterprise Analytics Modernization and Financial Data Reconciliation
- Developed enterprise analytics pipelines using Azure Databricks.
Data Engineer
Zup Innovation | Sao Paulo, Brazil | Hybrid
September 2019 ${dash} August 2022
Project Focus: Enterprise Application Data Integration and Cloud Analytics Platform
- Engineered ETL/ELT pipelines using Python, SQL, and PySpark.
Backend Engineer / Data Engineer
Neurotech | Recife, Pernambuco, Brazil | On-site
March 2018 ${dash} July 2019
Project Focus: Credit and Risk Decision-Support Data Processing
- Developed Python and SQL-based data processing workflows.
Software Engineer Intern / Backend Developer
CESAR | Recife, Pernambuco, Brazil | On-site
June 2016 ${dash} February 2018
Project Focus: Enterprise Backend Services and Application Data Integration
- Developed Java-based backend application functionality.
Education
Bachelor of Science in Computer Science
Federal University of Pernambuco (UFPE) | Recife, Pernambuco, Brazil
March 2014 ${dash} December 2017
`;
  const data = plainTextToResumeData(text);
  assert.equal(data.name, "Casey de Rivera");
  assert.match(data.headline, /Senior Data Engineer/i);
  assert.match(data.location, /Paulista,\s*Pernambuco,\s*Brazil/i);
  assert.match(data.phone, /\+55/);
  assert.equal(data.email, "casey.example201@gmail.com");
  assert.equal(data.experience.length, 5);

  const expected = [
    {
      company: /Deliveroo/i,
      title: /^Senior Data Engineer$/i,
      dates: /November 2024/,
      location: /London,\s*United Kingdom\s*\|\s*Remote/i,
      project: /Delivery Marketplace/i,
      bullet: /PySpark/
    },
    {
      company: /Toptal/i,
      title: /Senior Analytics Engineer/i,
      dates: /September 2022/,
      location: /New York,\s*United States\s*\|\s*Remote/i,
      project: /Enterprise Analytics Modernization/i,
      bullet: /enterprise analytics/i
    },
    {
      company: /Zup Innovation/i,
      title: /^Data Engineer$/i,
      dates: /September 2019/,
      location: /Sao Paulo,\s*Brazil\s*\|\s*Hybrid/i,
      project: /Enterprise Application Data Integration/i,
      bullet: /ETL/
    },
    {
      company: /Neurotech/i,
      title: /Backend Engineer/i,
      dates: /March 2018/,
      location: /Recife,\s*Pernambuco,\s*Brazil\s*\|\s*On-site/i,
      project: /Credit and Risk/i,
      bullet: /Python/
    },
    {
      company: /CESAR/i,
      title: /Software Engineer Intern/i,
      dates: /June 2016/,
      location: /Recife,\s*Pernambuco,\s*Brazil\s*\|\s*On-site/i,
      project: /Enterprise Backend Services/i,
      bullet: /Java/
    }
  ];
  expected.forEach((want, i) => {
    const job = data.experience[i];
    assert.match(job.company, want.company, `company[${i}]`);
    assert.match(job.title, want.title, `title[${i}]`);
    assert.match(job.dates, want.dates, `dates[${i}]`);
    assert.match(job.location, want.location, `location[${i}]`);
    assert.match(job.project, want.project, `project[${i}]`);
    assert.equal(job.bullets.length, 1, `bullets[${i}]`);
    assert.match(job.bullets[0], want.bullet, `bullet[${i}]`);
  });

  assert.equal(data.education.length, 1);
  const edu = data.education[0];
  assert.match(edu.school, /Federal University of Pernambuco \(UFPE\)/i);
  assert.doesNotMatch(edu.school, /Recife/);
  assert.match(edu.details, /Recife,\s*Pernambuco,\s*Brazil/i);
  assert.match(edu.year, /March 2014/);
  assert.match(edu.year, /2017/);
});

test("title-first company pipe with trailing dates keeps slash title and role fields", () => {
  const dash = "\u2013";
  const text = `Alex Rivera
Senior Data Engineer
alex@example.com

PROFESSIONAL EXPERIENCE
Senior Data Engineer / Analytics Engineer
Venatus | London, England, United Kingdom | Remote | September 2024 ${dash} Present
- Built ETL/ELT pipelines and analytical datasets for product analytics.
- Wrote Python and SQL with joins, window functions, and incremental transformations.
North Labs
Data Engineer
Minneapolis, Minnesota, United States | Remote | October 2021 ${dash} July 2024
- Developed cloud data pipelines on AWS.
`;
  const data = plainTextToResumeData(text);
  assert.equal(data.experience.length, 2);

  const venatus = data.experience[0];
  assert.match(venatus.company, /^Venatus$/i);
  assert.match(venatus.title, /Senior Data Engineer\s*\/\s*Analytics Engineer/i);
  assert.match(venatus.dates, /September 2024/);
  assert.match(venatus.location, /London,\s*England,\s*United Kingdom\s*\|\s*Remote/i);
  assert.doesNotMatch(venatus.title, /Remote|London|Venatus/i);
  assert.equal(venatus.bullets.length, 2);

  const north = data.experience[1];
  assert.match(north.company, /^North Labs$/i);
  assert.match(north.title, /^Data Engineer$/i);
  assert.match(north.dates, /October 2021/);
  assert.match(north.location, /Minneapolis,\s*Minnesota,\s*United States\s*\|\s*Remote/i);
  assert.doesNotMatch(north.title, /Remote|Minneapolis|Labs/i);
  assert.equal(north.bullets.length, 1);
});

test("location pipe with dates alone does not invent a junk role title", () => {
  const dash = "\u2013";
  const text = `Alex Rivera
Data Engineer
alex@example.com

EXPERIENCE
Acme Corp
Senior Data Engineer
Austin, Texas, United States | Remote | January 2022 ${dash} Present
- Built pipelines.
`;
  const data = plainTextToResumeData(text);
  assert.equal(data.experience.length, 1);
  const job = data.experience[0];
  assert.match(job.company, /^Acme Corp$/i);
  assert.match(job.title, /^Senior Data Engineer$/i);
  assert.match(job.dates, /January 2022/);
  assert.match(job.location, /Austin,\s*Texas,\s*United States\s*\|\s*Remote/i);
  assert.doesNotMatch(job.title, /Remote|Austin|Texas/i);
  assert.doesNotMatch(job.company, /Remote|Austin/i);
});

test("blank-line education paste keeps school, degree, city, and dates together", () => {
  const data = plainTextToResumeData(
    resumeWithEducation(`Bachelor of Science in Computer Science

Federal University of Pernambuco

Recife, Brazil

Mar 2013 – Aug 2017`)
  );
  assert.equal(data.education.length, 1);
  const edu = data.education[0];
  assert.match(edu.school, /Pernambuco/i);
  assert.match(edu.degree, /Bachelor of Science in Computer Science/i);
  assert.match(edu.details, /Recife,\s*Brazil/i);
  assert.match(edu.year, /2013/);
  assert.match(edu.year, /2017/);
});

test("consecutive education lines still parse school, city, and year", () => {
  const data = plainTextToResumeData(
    resumeWithEducation(`Bachelor of Science in Computer Science
Federal University of Pernambuco
Recife, Brazil
Mar 2013 – Aug 2017`)
  );
  assert.equal(data.education.length, 1);
  const edu = data.education[0];
  assert.match(edu.school, /Pernambuco/i);
  assert.match(edu.degree, /Bachelor/i);
  assert.equal(edu.details, "Recife, Brazil");
  assert.match(edu.year, /Mar 2013/);
});

test("pipe-delimited education splits school, degree, city, and year", () => {
  const data = plainTextToResumeData(
    resumeWithEducation(
      "Federal University of Pernambuco | Bachelor of Science in Computer Science | Recife, Brazil | Mar 2013 - Aug 2017"
    )
  );
  assert.equal(data.education.length, 1);
  const edu = data.education[0];
  assert.match(edu.school, /^Federal University of Pernambuco$/i);
  assert.match(edu.degree, /^Bachelor of Science in Computer Science$/i);
  assert.equal(edu.details, "Recife, Brazil");
  assert.match(edu.year, /Mar 2013/);
  assert.doesNotMatch(edu.details, /2013|2017/);
});

test("city and dates on one pipe line do not leave the year in details", () => {
  const data = plainTextToResumeData(
    resumeWithEducation(`Federal University of Pernambuco
Bachelor of Science in Computer Science
Recife, Brazil | Mar 2013 - Aug 2017`)
  );
  const edu = data.education[0];
  assert.equal(edu.details, "Recife, Brazil");
  assert.match(edu.year, /Mar 2013/);
  const html = resumeJsonToHtml(data, "orange-banner");
  assert.equal((html.match(/Mar 2013/gi) || []).length, 1);
  assert.match(html, /Recife,\s*Brazil/);
});

test("two schools separated by blank lines stay two entries", () => {
  const data = plainTextToResumeData(
    resumeWithEducation(`Massachusetts Institute of Technology

Bachelor of Science

Cambridge, MA

2010 - 2014

Stanford University

Master of Science

Stanford, CA

2014 - 2016`)
  );
  assert.equal(data.education.length, 2);
  assert.match(data.education[0].school, /Massachusetts/i);
  assert.match(data.education[0].details, /Cambridge/i);
  assert.match(data.education[1].school, /Stanford/i);
  assert.match(data.education[0].year, /2010/);
  assert.match(data.education[1].year, /2014/);
});

test("Harvard Rule HTML includes education location and year from blank-line paste", () => {
  const data = plainTextToResumeData(
    resumeWithEducation(`Bachelor of Science in Computer Science

Federal University of Pernambuco

Recife, Brazil

Mar 2013 – Aug 2017`)
  );
  const html = resumeJsonToHtml(data, "harvard-rule");
  assert.match(html, /edu-degree/);
  assert.match(html, /Federal University of Pernambuco/);
  assert.match(html, /Recife, Brazil/);
  assert.match(html, /edu-year/);
  assert.match(html, /2013/);
  assert.match(html, /2017/);
});

function resumeWithSkills(skillsBody) {
  return `STEVEN AVON
SENIOR SALESFORCE ARCHITECT
New York, NY | steven@example.com

SUMMARY
Salesforce architect with 12 years across Service Cloud and Genesys CTI.

EXPERIENCE
Acme Corp
Salesforce Architect
Jan 2020 – Present
New York, NY | Remote
Led the Genesys integration.

TECHNICAL SKILLS
${skillsBody}
`;
}

function skillsOf(skillsBody) {
  return plainTextToResumeData(resumeWithSkills(skillsBody)).skills;
}

const TWO_ROWS = [
  ["Salesforce Clouds", "Service Cloud, Sales Cloud"],
  ["Automation", "Record-Triggered Flows, Screen Flows"]
];

function assertTwoRows(skills) {
  assert.deepEqual(
    skills.map((r) => [r.category, r.items]),
    TWO_ROWS
  );
}

test("skills table copied out of a PDF re-pairs one-cell-per-line into categories", () => {
  const skills = skillsOf(`Category
Technologies / Skills
Salesforce Clouds
Service Cloud, Sales Cloud, Experience Cloud, Data Cloud
Genesys & Contact Center
Genesys Cloud CX, Open CTI, IVR, ACD, Skill-Based Routing
DevOps & CI/CD
Git, Salesforce CLI/SFDX, Change Sets`);

  assert.deepEqual(
    skills.map((r) => r.category),
    ["Salesforce Clouds", "Genesys & Contact Center", "DevOps & CI/CD"]
  );
  // The "Category" / "Technologies / Skills" header cells never become data.
  for (const row of skills) {
    assert.doesNotMatch(row.items, /Technologies \/ Skills/i);
    assert.doesNotMatch(row.items, /^Category,/i);
  }
  assert.match(skills[0].items, /^Service Cloud, Sales Cloud/);
  assert.equal(skills[2].items, "Git, Salesforce CLI/SFDX, Change Sets");
});

test("cell-per-line skills separated by blank lines still pair up", () => {
  assertTwoRows(
    skillsOf(`Salesforce Clouds

Service Cloud, Sales Cloud

Automation

Record-Triggered Flows, Screen Flows`)
  );
});

test("skills parse the same from tab, markdown, colon, pipe, dash, and spaced columns", () => {
  assertTwoRows(
    skillsOf("Category\tTechnologies / Skills\nSalesforce Clouds\tService Cloud, Sales Cloud\nAutomation\tRecord-Triggered Flows, Screen Flows")
  );
  assertTwoRows(
    skillsOf(`| Category | Technologies / Skills |
| --- | --- |
| Salesforce Clouds | Service Cloud, Sales Cloud |
| Automation | Record-Triggered Flows, Screen Flows |`)
  );
  assertTwoRows(
    skillsOf(`Salesforce Clouds: Service Cloud, Sales Cloud
Automation: Record-Triggered Flows, Screen Flows`)
  );
  assertTwoRows(
    skillsOf(`Salesforce Clouds | Service Cloud, Sales Cloud
Automation | Record-Triggered Flows, Screen Flows`)
  );
  assertTwoRows(
    skillsOf(`Salesforce Clouds – Service Cloud, Sales Cloud
Automation - Record-Triggered Flows, Screen Flows`)
  );
  assertTwoRows(
    skillsOf(`Salesforce Clouds    Service Cloud, Sales Cloud
Automation          Record-Triggered Flows, Screen Flows`)
  );
  assertTwoRows(
    skillsOf(`• Salesforce Clouds: Service Cloud, Sales Cloud
- Automation: Record-Triggered Flows, Screen Flows`)
  );
});

test("an items cell wrapped across lines knits back into one row", () => {
  const skills = skillsOf(`Integration Technologies: REST/SOAP APIs, Apex Callouts, JSON/XML, Named
Credentials, OAuth, Platform Events
Security & Data: OWD, Role Hierarchies`);

  assert.equal(skills.length, 2);
  assert.equal(
    skills[0].items,
    "REST/SOAP APIs, Apex Callouts, JSON/XML, Named Credentials, OAuth, Platform Events"
  );
  assert.equal(skills[1].category, "Security & Data");
});

test("an uncategorized comma list stays one Skills row", () => {
  const skills = skillsOf(`Apex, Lightning Web Components, SOQL, Flow Builder
Genesys Cloud CX, Open CTI, IVR, ACD`);

  assert.equal(skills.length, 1);
  assert.equal(skills[0].category, "Skills");
  assert.equal(
    skills[0].items,
    "Apex, Lightning Web Components, SOQL, Flow Builder, Genesys Cloud CX, Open CTI, IVR, ACD"
  );
});

test("cell-per-line skills render as separate labelled rows, not one keyword dump", () => {
  const data = plainTextToResumeData(
    resumeWithSkills(`Salesforce Clouds
Service Cloud, Sales Cloud
Automation
Record-Triggered Flows, Screen Flows`)
  );
  // The default template keeps each category on its own single-column line.
  const modern = resumeJsonToHtml(data, "ats-modern");
  assert.match(modern, /<span class="skill-cat"[^>]*>Salesforce Clouds:<\/span>/);
  assert.match(modern, /data-bs-path="skills\.0\.items"[^>]*>Service Cloud, Sales Cloud/);
  assert.match(modern, /<span class="skill-cat"[^>]*>Automation:<\/span>/);
  // No table markup — Workday and Taleo cannot rebuild table rows.
  assert.doesNotMatch(modern, /<table/);

  // ...and inline templates get the same two labelled lines.
  const inline = resumeJsonToHtml(data, "harvard-rule");
  assert.match(inline, /<span class="skill-cat"[^>]*>Salesforce Clouds:<\/span>/);
  assert.match(inline, /<span class="skill-cat"[^>]*>Automation:<\/span>/);
});

test("preview HTML annotates editable paths and applyPathEdits round-trips", async () => {
  const { applyPathEdits } = await import("../templates/shared.js");
  const { sampleResumeForPerson } = await import("../templates/preview-sample.js");
  const data = sampleResumeForPerson({ name: "D'Andre Hollis" });
  const html = resumeJsonToHtml(data, "ats-modern");
  assert.match(html, /data-bs-path="name"/);
  assert.match(html, /data-bs-path="profile"/);
  assert.match(html, /data-bs-path="experience\.0\.bullets\.0"/);
  assert.match(html, /data-bs-path="skills\.0\.category"/);
  assert.match(html, /data-bs-path="technicalSummary\.0"/);

  const edited = applyPathEdits(data, {
    profile: "Edited professional summary for ATS.",
    "experience.0.bullets.0": "Edited first bullet with Capgemini keywords.",
    "skills.0.items": "Apex, LWC, Capgemini"
  });
  assert.equal(edited.profile, "Edited professional summary for ATS.");
  assert.equal(edited.experience[0].bullets[0], "Edited first bullet with Capgemini keywords.");
  assert.equal(edited.skills[0].items, "Apex, LWC, Capgemini");
  assert.equal(edited.name, data.name);
  assert.equal(edited.experience[0].company, data.experience[0].company);

  const again = resumeJsonToHtml(edited, "ats-modern");
  assert.match(again, /Edited professional summary for ATS\./);
  assert.match(again, /Edited first bullet with Capgemini keywords\./);
});

test("Orange Banner puts company above the title and uses orange section bars", () => {
  const html = resumeJsonToHtml(
    {
      name: "Jordan Taylor",
      headline: "Software Engineer | Enterprise Integration",
      phone: "555-0100",
      email: "jose@example.com",
      linkedin: "https://linkedin.com/in/example",
      location: "Boston, MA",
      profile: "Software specialist with experience designing reliable applications.",
      technicalSummary: ["Builds maintainable services."],
      experience: [
        {
          company: "Example Partners",
          title: "Senior Software Specialist",
          location: "Boston, MA",
          dates: "2021 – Present",
          bullets: ["Designed and delivered applications."]
        }
      ],
      skills: [{ category: "Languages", items: "JavaScript, Python, APIs" }],
      education: [
        {
          school: "Example University",
          degree: "Bachelor of Science, Computer Science",
          location: "Boston, MA",
          year: "2014 – 2018",
          details: "Concentration in software engineering and accessible systems."
        }
      ]
    },
    "orange-banner"
  );
  assert.match(html, /class="page-bar"/);
  assert.match(html, /class="bar"><span>Experience<\/span>/);
  assert.match(html, /class="bar"><span>Education<\/span>/);
  assert.match(html, /About me/);
  assert.match(html, /Areas of expertise/);
  assert.match(html, /class="skills-table"/);
  assert.match(html, /Languages/);
  assert.match(html, /JavaScript, Python, APIs/);
  assert.match(html, /P:<\/span>/);
  assert.match(html, /LI:<\/span>/);
  assert.match(html, /white-space:\s*nowrap/);
  assert.match(html, /Example Partners/);
  assert.match(html, /Senior Software Specialist/);
  assert.match(html, /Concentration in software engineering/);
  const companyAt = html.indexOf("Example Partners");
  const titleAt = html.indexOf("Senior Software Specialist");
  assert.ok(companyAt > -1 && titleAt > companyAt);
});

test("contact line: phone, email, location, and LinkedIn on one row", () => {
  assert.equal(
    linkedInDisplay("https://www.linkedin.com/in/example/"),
    "linkedin.com/in/example"
  );
  assert.equal(
    linkedInDisplay("https://www.linkedin.com/in/jordan-avery-example-0abc1234/"),
    "linkedin.com/in/jordan-avery-example-0abc1234"
  );
  const line = contactLine({
    phone: "+63 555 010 0199",
    email: "jordanaveryexample@gmail.com",
    linkedin: "https://www.linkedin.com/in/jordan-avery-example-0abc1234/",
    location: "Trece Martires, Calabarzon"
  });
  const rows = [...line.matchAll(/<span class="contact-row"[^>]*>([\s\S]*?)<\/span>(?=<span class="contact-row"|$)/g)].map((m) => m[1]);
  assert.equal(rows.length, 1);
  assert.match(rows[0], /\+63 555 010 0199[\s\S]*jordanaveryexample@gmail\.com[\s\S]*Trece Martires/);
  assert.match(rows[0], />linkedin\.com\/in\/jordan-avery-example-0abc1234</);
  assert.match(rows[0], /href="https:\/\/www\.linkedin\.com\/in\/jordan-avery-example-0abc1234"/);
  assert.match(line, /white-space:nowrap/);
  const orange = resumeJsonToHtml(
    {
      name: "Morgan Blake Quinn Ellison",
      headline: "Senior Salesforce Developer",
      phone: "5550100199",
      email: "jordanaveryexample@gmail.com",
      linkedin: "https://www.linkedin.com/in/jordan-avery-example-0abc1234/",
      location: "Trece Martires, Calabarzon",
      profile: "Summary.",
      experience: []
    },
    "orange-banner"
  );
  // Orange Banner keeps LinkedIn on the same contact row, shown in full.
  assert.match(
    orange,
    /<p class="contact [^"]*">[\s\S]*5550100199[\s\S]*<span class="tag">LI:<\/span> <a[^>]*>linkedin\.com\/in\/jordan-avery-example-0abc1234<\/a>/
  );
  assert.doesNotMatch(orange, /<p class="contact contact-li">/);
  assert.match(orange, /white-space:\s*nowrap/);
});

test("concise professional templates keep skill categories and role content", () => {
  const data = {
    name: "Jordan Taylor",
    headline: "Software Engineer",
    phone: "555-0100",
    email: "jordan@example.com",
    location: "Boston, MA",
    profile: "Software specialist with experience designing reliable applications.",
    experience: [
      {
        company: "Example Partners",
        title: "Senior Software Specialist",
        location: "Boston, MA",
        dates: "2021 – Present",
        bullets: ["Designed and delivered applications."]
      }
    ],
    skills: [{ category: "Languages", items: "JavaScript, Python" }],
    education: [
      {
        school: "Example University",
        degree: "Bachelor of Science, Computer Science",
        year: "2014 – 2018"
      }
    ]
  };
  const ids = ["date-rail", "skills-first", "ats-modern"];
  const labels = getAllTemplates().map((template) => template.id);
  for (const id of ids) {
    assert.ok(labels.includes(id), id);
    const html = resumeJsonToHtml(data, id);
    assert.match(html, /Jordan Taylor/);
    assert.match(html, /Languages/);
    assert.match(html, /JavaScript, Python/);
    assert.match(html, /Example Partners/);
    assert.match(html, /Senior Software Specialist/);
    assert.doesNotMatch(html, /JavaScript • Python/);
  }
  assert.match(resumeJsonToHtml(data, "date-rail"), /class="job-dates"/);
  assert.match(resumeJsonToHtml(data, "skills-first"), /class="skills-table"/);
  assert.match(resumeJsonToHtml(data, "ats-modern"), /class="skill-inline"/);
});

test("accent color tints template rules without replacing body text", () => {
  const data = { name: "Ada Lovelace", profile: "Engineer." };
  const plain = resumeJsonToHtml(data, "ats-modern");
  const burgundy = resumeJsonToHtml(data, "ats-modern", { accentId: "burgundy" });
  assert.equal(plain.includes("#8b2332"), false);
  assert.match(burgundy, /#8b2332/i);
  assert.match(burgundy, /h1, h2/);
  const classic = resumeJsonToHtml(data, "times-classic", { accentId: "burgundy" });
  assert.match(classic, /h2 \{ color: #8b2332/i);
  assert.match(classic, /color: #000/);
});

test("resume style ships twelve enterprise accent colors", () => {
  assert.equal(TEMPLATE_ACCENTS.length, 12);
  const hexes = TEMPLATE_ACCENTS.map((row) => row.hex.toLowerCase());
  assert.deepEqual(hexes, [
    "#1f4e79",
    "#0a2540",
    "#5b6770",
    "#0d7377",
    "#1e7a46",
    "#8b2332",
    "#5b2c6f",
    "#8a5a2b",
    "#3f6212",
    "#9f1239",
    "#312e81",
    "#27272a"
  ]);
  assert.equal(new Set(hexes).size, 12);
});

test("retired template ids resolve to a kept layout", () => {
  assert.equal(getTemplateById("compact-slate").id, "ats-modern");
  assert.equal(getTemplateById("split-contact").id, "ats-modern");
  assert.equal(getTemplateById("cambria-corporate").id, "ats-modern");
  assert.equal(getTemplateById("consulting-classic").id, "times-classic");
  assert.equal(getTemplateById("brief-grid").id, "skills-first");
});

test("Salesforce Certifications heading parses all cert bullets (not into Education)", () => {
  const text = `# CASEY MARSH DE RIVERA
**Senior Salesforce UI Developer | LWC | Apex | Visualforce**

## EDUCATION

**Federal University of Pernambuco**
Bachelor of Science in Computer Science
Apr 2014 – Mar 2018

## SALESFORCE CERTIFICATIONS

- Salesforce Certified Platform Data Architect | Oct 2025
- Salesforce Certified Agentforce Specialist | May 2025
- Salesforce Certified Data 360 Consultant | Sep 2024
- Salesforce Certified Platform Developer | Jul 2023
- Salesforce Certified Platform Administrator | Apr 2023
- Salesforce Certified Platform Foundations | Apr 2023
`;
  const data = plainTextToResumeData(text);
  assert.equal(data.education.length, 1);
  assert.match(data.education[0].school, /Federal University of Pernambuco/i);
  assert.equal(data.certifications.length, 6);
  assert.match(data.certifications[0], /Platform Data Architect/i);
  assert.match(data.certifications[5], /Platform Foundations/i);
  assert.ok(!data.education.some((e) => /certification/i.test(e.school || "")));
});

test("TECHNICAL PROJECTS stays out of certifications and becomes an additional section", () => {
  const text = `Alan Jeong
New York | a@b.com

SUMMARY
Senior engineer with lots of experience building Salesforce platforms.

EXPERIENCE
Acme Corp
Engineer
2020 – Present
- Built things.

CERTIFICATIONS
Salesforce Certified Admin

TECHNICAL PROJECTS
1. Enterprise Salesforce Architecture & Apex Engineering
Technologies: Apex, LWC, Visualforce
• Architected enterprise Salesforce solutions.
`;
  const data = plainTextToResumeData(text, { person: null });
  assert.deepEqual(data.certifications, ["Salesforce Certified Admin"]);
  assert.equal(data.additionalSections?.length, 1);
  assert.equal(data.additionalSections[0].title, "Projects");
  assert.ok(data.additionalSections[0].lines.some((l) => /Enterprise Salesforce Architecture/i.test(l)));
  assert.ok(data.additionalSections[0].lines.some((l) => /^Technologies:/i.test(l)));

  const kept = plainTextToResumeData(text, { person: null, keepExtraSections: true });
  assert.equal(kept.additionalSections[0].title, "TECHNICAL PROJECTS");
});

test("projects-only paste still folds into experience when there is no experience section", () => {
  const text = `Pat Lee
pat@example.com

SUMMARY
Builder of tools with several years of hands-on delivery.

PROJECTS
Acme Tools
Lead Developer
2021 – 2023
- Shipped the CLI.
`;
  const data = plainTextToResumeData(text, { person: null });
  assert.ok(data.experience.length >= 1);
  assert.match(data.experience[0].company, /Acme Tools/i);
  assert.equal(data.additionalSections, undefined);
});

test("core technical skills stays out of the summary and keeps a wrapped category", () => {
  const text = `Riley Hartwell
Senior Salesforce Technical Architect
Round Rock, Texas, United States | bjtwpfbc225@outlook.com

SUMMARY
Senior Salesforce Technical Architect with 12+ years of experience designing CRM solutions.

CORE TECHNICAL SKILLS
Salesforce Platforms: Health Cloud, Data
Salesforce CRM, Customer 360, Financial Services Cloud
Salesforce Architecture: Solution architecture, Person Accounts

PROFESSIONAL EXPERIENCE
Acme Health
Senior Salesforce Engineer
Jan 2022 – Present
Texas, United States | Remote
- Designed Health Cloud workflows.
`;
  const data = plainTextToResumeData(text);
  assert.doesNotMatch(data.profile, /core technical skills/i);
  assert.doesNotMatch(data.profile, /Salesforce Platforms/i);
  assert.match(data.profile, /12\+ years/i);
  const platforms = data.skills.find((row) => /Salesforce Platforms/i.test(row.category));
  assert.ok(platforms);
  assert.match(platforms.items, /Health Cloud/);
  assert.match(platforms.items, /Financial Services Cloud/);
  const architecture = data.skills.find((row) => /Salesforce Architecture/i.test(row.category));
  assert.ok(architecture);
  assert.match(architecture.items, /Person Accounts/);
  assert.equal(data.experience.length, 1);
  assert.match(data.experience[0].company, /Acme Health/);
});
