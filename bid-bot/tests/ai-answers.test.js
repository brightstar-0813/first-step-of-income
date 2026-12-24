import test from "node:test";
import assert from "node:assert/strict";

import {
  aiMessageLimitError,
  answerCertificationQuestion,
  bankAnswerFitsQuestion,
  buildCustomQaAgentPrompt,
  buildCustomQaFollowUpPrompt,
  buildCustomQaJobKey,
  certificationsFromText,
  cleanCustomQaAnswer,
  compactApplicantContext,
  buildCustomQaPayload,
  enforceMasterCertifications,
  extractAiMessageLimitNotice,
  extractAiServiceNotice,
  extractFreshCustomQaAnswer,
  isCertificationQuestion,
  normalizeSkillList,
  normalizeRecentRoles
} from "../ai-answers.js";
import { shouldFallbackCodexToChatgpt } from "../codex-fallback.js";
import { builtinPeople, needAnyPerson } from "./helpers/local-people.js";
import { extractMasterCertifications } from "../resume-text.js";

const SYNTHETIC_SF_MASTER = `Jordan Avery
Senior Salesforce Developer

Certifications
- Salesforce Certified Data Architect
- Salesforce Certified AI Specialist
- Salesforce Certified Platform Developer I
- Salesforce Certified Administrator
- Salesforce Certified Nonprofit Cloud Consultant
`;

const CERTS = [
  "Salesforce Certified Administrator",
  "Salesforce Certified Application Architect",
  "Salesforce Certified Platform App Builder"
];

test("certificationsFromText reads every master credential including AI Specialist", () => {
  const certs = certificationsFromText(SYNTHETIC_SF_MASTER);
  assert.equal(certs.length, 5);
  assert.match(certs[0], /Data Architect/i);
  assert.match(certs[1], /AI Specialist/i);
  assert.match(certs[2], /Platform Developer I/i);
  assert.match(certs[3], /Administrator/i);
  assert.match(certs[4], /Nonprofit Cloud Consultant/i);
});

test("enforceMasterCertifications replaces a truncated AI cert list", () => {
  const out = enforceMasterCertifications(
    {
      name: "Jordan Avery",
      certifications: ["Salesforce Certified Data Architect", "Salesforce Certified AI Specialist"]
    },
    SYNTHETIC_SF_MASTER
  );
  assert.equal(out.certifications.length, 5);
  assert.match(out.certifications[4], /Nonprofit Cloud Consultant/i);
});

test("certificationsFromText matches the master Certifications section for every built-in", needAnyPerson((p) => p.masterResume), () => {
  for (const person of builtinPeople((p) => p.masterResume)) {
    const fromText = certificationsFromText(person.masterResume);
    const extracted = extractMasterCertifications(person.masterResume);
    if (extracted.hasSection) assert.deepEqual(fromText, extracted.certifications, person.id);
  }
});

test("enforceMasterCertifications restores every built-in's full list over a truncated AI list", needAnyPerson((p) => certificationsFromText(p.masterResume).length >= 2, "person with 2+ master certs"), () => {
  for (const person of builtinPeople((p) => certificationsFromText(p.masterResume).length >= 2)) {
    const full = certificationsFromText(person.masterResume);
    const out = enforceMasterCertifications({ name: "Test", certifications: full.slice(0, 2) }, person.masterResume);
    assert.equal(out.certifications.length, full.length, person.id);
  }
});

test("enforceMasterCertifications clears AI inventions when master Certifications is None", () => {
  const out = enforceMasterCertifications(
    { name: "Nobody", certifications: ["Made Up Cert"] },
    "CERTIFICATIONS\nNone."
  );
  assert.deepEqual(out.certifications, []);
});

test("enforceMasterCertifications leaves AI certs alone when master has no Certifications section", () => {
  const original = ["Made Up Cert"];
  const out = enforceMasterCertifications(
    { name: "Nobody", certifications: original },
    "SUMMARY\nBuilds things.\nEXPERIENCE\nAcme — Engineer"
  );
  assert.deepEqual(out.certifications, original);
});

test("custom markdown Certifications heading survives finalize", () => {
  const master = `Pat Custom
## Certifications
- CompTIA Security+ Certification
- AWS Cloud Practitioner
`;
  const out = enforceMasterCertifications(
    { name: "Pat", certifications: ["AWS Cloud Practitioner"] },
    master
  );
  assert.equal(out.certifications.length, 2);
  assert.ok(out.certifications.some((c) => /CompTIA Security\+/.test(c)));
});

test("Professional Certifications heading locks the full custom list", () => {
  const master = `Custom Person
Professional Certifications
- SnowPro Core Certification — Snowflake
- Domo Certified Consultant — Domo
`;
  const out = enforceMasterCertifications(
    { name: "Custom", certifications: [] },
    master
  );
  assert.equal(out.certifications.length, 2);
});

const DE_STYLE_MASTER = `Morgan Blake Quinn Ellison
Senior Salesforce Developer

Certifications
- AWS Data Analytics Specialty — Amazon Web Services (AWS)
- SnowPro Core Certification — Snowflake
- Astronomer Certified Airflow Fundamentals — Astronomer
- AWS Cloud Practitioner — Amazon Web Services (AWS)
- Datorama Certified Consultant — Datorama, a Salesforce company
- Data Science Foundations: Fundamentals — Coursera
- Domo Certified Consultant — Domo
`;

test("certificationsFromText keeps every DE-style section credential without keyword filter", () => {
  const certs = certificationsFromText(DE_STYLE_MASTER);
  assert.equal(certs.length, 7);
  assert.match(certs[0], /AWS Data Analytics Specialty/);
  assert.match(certs[1], /SnowPro Core Certification/);
  assert.match(certs[3], /AWS Cloud Practitioner/);
  assert.match(certs[5], /Data Science Foundations/);
  assert.match(certs[6], /Domo Certified Consultant/);
});

test("enforceMasterCertifications restores full DE-style master list over truncated AI certs", () => {
  const out = enforceMasterCertifications(
    {
      name: "Morgan Blake Quinn Ellison",
      certifications: ["Datorama Certified Consultant", "Domo Certified Consultant"]
    },
    DE_STYLE_MASTER
  );
  assert.equal(out.certifications.length, 7);
  assert.ok(out.certifications.some((c) => /SnowPro Core Certification/.test(c)));
  assert.ok(out.certifications.some((c) => /AWS Data Analytics Specialty/.test(c)));
  assert.ok(out.certifications.some((c) => /Cloud Practitioner/.test(c)));
});

test("answerCertificationQuestion returns Yes/No from profile certs", () => {
  assert.equal(
    answerCertificationQuestion(
      "Do you hold any current Salesforce Platform Developer certifications?",
      CERTS
    ),
    "No"
  );
  assert.equal(
    answerCertificationQuestion(
      "Do you hold any current Salesforce Platform App Builder certifications?",
      CERTS
    ),
    "Yes"
  );
  assert.equal(
    answerCertificationQuestion("Do you hold any Salesforce certifications?", CERTS),
    "Yes"
  );
  assert.equal(
    answerCertificationQuestion("Do you hold any Salesforce certifications?", []),
    "No"
  );
});

test("qualifications essays are not treated as cert yes/no", () => {
  const essay =
    "Please describe your qualifications for this position, including any relevant skills, training, certifications, and experience. Be specific in explaining how your background relates to the requirements in the job.";
  assert.equal(isCertificationQuestion(essay), false);
  assert.equal(answerCertificationQuestion(essay, CERTS), "");
  assert.equal(bankAnswerFitsQuestion(essay, "Yes"), false);
});

test("bankAnswerFitsQuestion accepts Yes/No for hold-cert prompts", () => {
  assert.equal(
    bankAnswerFitsQuestion("Do you hold any current Salesforce Platform Developer certifications?", "No"),
    true
  );
  assert.equal(
    bankAnswerFitsQuestion("Do you hold any current Salesforce Platform Developer certifications?", "Yes"),
    true
  );
});

test("bankAnswerFitsQuestion rejects bare Yes/No on non-question labels", () => {
  assert.equal(bankAnswerFitsQuestion("English US (English US)", "Yes"), false);
  assert.equal(bankAnswerFitsQuestion("Preferred language", "No"), false);
  assert.equal(bankAnswerFitsQuestion("Are you authorized to work in the US?", "Yes"), true);
  assert.equal(bankAnswerFitsQuestion("Choose Password:", "secret"), false);
});

test("compactApplicantContext includes role, skills, and certs", () => {
  const ctx = compactApplicantContext({
    firstName: "Edrwin",
    currentEmployer: "Accenture",
    currentJobTitle: "Salesforce Developer",
    workAuthorized: "yes",
    needsSponsorship: "no",
    certifications: CERTS,
    skills: ["Apex", "LWC", "Flow"],
    recentRoles: [{ company: "Accenture", title: "SF Dev", current: true }]
  });
  assert.equal(ctx.currentEmployer, "Accenture");
  assert.equal(ctx.currentJobTitle, "Salesforce Developer");
  assert.deepEqual(ctx.certifications, CERTS);
  assert.ok(ctx.skills.includes("Apex"));
  assert.equal(ctx.recentRoles[0].company, "Accenture");
});

test("buildCustomQaPayload exposes knownFacts for grounding", () => {
  const payload = buildCustomQaPayload({
    question: "Do you require sponsorship?",
    applicantInfo: {
      firstName: "Edrwin",
      needsSponsorship: "no",
      workAuthorized: "yes",
      certifications: CERTS,
      currentJobTitle: "Developer",
      currentEmployer: "Accenture"
    },
    resumeText: "Resume body with Apex experience"
  });
  assert.equal(payload.knownFacts.needsSponsorship, "no");
  assert.ok(payload.knownFacts.certifications.length >= 3);
  assert.match(payload.knownFacts.currentRole, /Accenture/);
  assert.equal(payload.candidateProfile.firstName, "Edrwin");
  assert.ok(String(payload.resumeExcerpt || "").includes("Apex"));
});

test("buildCustomQaJobKey is stable per profile + job link", () => {
  const a = buildCustomQaJobKey("p1", {
    jdLink: "https://boards.greenhouse.io/acme/jobs/1/",
    jobTitle: "Dev",
    companyName: "Acme"
  });
  const b = buildCustomQaJobKey("p1", {
    jdLink: "https://boards.greenhouse.io/acme/jobs/1",
    jobTitle: "Other"
  });
  const c = buildCustomQaJobKey("p2", { jdLink: "https://boards.greenhouse.io/acme/jobs/1" });
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test("buildCustomQaFollowUpPrompt includes job JD excerpt", () => {
  const prompt = buildCustomQaFollowUpPrompt("Are you authorized to work in the US?", {
    jobTitle: "Salesforce Developer",
    companyName: "Acme",
    jdLink: "https://boards.greenhouse.io/acme/jobs/1",
    jdText: "Build Apex and LWC for enterprise CRM. Must be authorized to work in the US."
  });
  assert.match(prompt, /same conversation/i);
  assert.match(prompt, /Are you authorized to work in the US\?/);
  assert.match(prompt, /Salesforce Developer/);
  assert.match(prompt, /Acme/);
  assert.match(prompt, /JOB DESCRIPTION/i);
  assert.match(prompt, /Build Apex and LWC/);
  assert.doesNotMatch(prompt, /CONTEXT \(JSON\)/);
});

test("a provider limit notice in the chat is not a Custom Q&A answer", () => {
  const prompt = buildCustomQaFollowUpPrompt("Is there anything else you would like us to know about you?", {
    jobTitle: "Sr. Salesforce Administrator",
    companyName: "Acme",
    jdText: "Salesforce administration, Flow, reports"
  });
  const notice = "You've reached our limit of messages per 24 hours. Please try again later.";
  const page = `${prompt}\n\nShow more\n\n${notice}\nChatGPT can make mistakes. Check important info.`;
  assert.equal(cleanCustomQaAnswer(notice), "");
  assert.equal(cleanCustomQaAnswer(`ChatGPT said:\n${notice}`), "");
  assert.equal(extractFreshCustomQaAnswer(notice, { prompt }), "");
  assert.equal(extractFreshCustomQaAnswer(page, { prompt }), "");
  assert.equal(extractAiServiceNotice(notice, { prompt }), notice);
  assert.equal(extractAiServiceNotice(page, { prompt }), notice);
  assert.equal(extractAiServiceNotice(`ChatGPT said:\n${notice}`), notice);

  const answer =
    "I have nine years of Salesforce administration across Sales and Service Cloud and I am available to start immediately.";
  assert.equal(extractAiServiceNotice(answer, { prompt }), "");
  assert.equal(extractAiServiceNotice(`${prompt}\n\n${answer}`, { prompt }), "");
  assert.equal(extractAiServiceNotice("", { prompt }), "");
  assert.equal(extractAiServiceNotice(prompt, { prompt }), "");
  assert.equal(cleanCustomQaAnswer(answer), answer);
});

test("extractFreshCustomQaAnswer keeps the finished paragraph after the ask prompt", () => {
  const prompt = buildCustomQaFollowUpPrompt("Name 5 requirements from the job description that align to your background", {
    jobTitle: "Senior Salesforce Developer",
    companyName: "LanceSoft",
    jdText: "Apex, LWC, Flow, REST/SOAP, CI/CD"
  });
  const answer =
    "Apex development, Lightning Web Components, Salesforce Flow and declarative automation, REST/SOAP API and middleware integrations, and CI/CD with automated testing and deployment validation.";
  const mixed = `${prompt}\n\nShow more\n\n${answer}\nChatGPT can make mistakes. Check important info.`;
  assert.equal(extractFreshCustomQaAnswer(mixed, { prompt }), answer);
  assert.equal(extractFreshCustomQaAnswer(answer, { prompt }), answer);
  assert.equal(extractFreshCustomQaAnswer(prompt, { prompt }), "");
  assert.equal(cleanCustomQaAnswer(`"${answer}"`), answer);
  assert.equal(
    extractFreshCustomQaAnswer(`ChatGPT said: ${answer}`, { prompt }),
    answer
  );
  assert.equal(cleanCustomQaAnswer(`Claude said:\n${answer}`), answer);
  assert.equal(cleanCustomQaAnswer(`ChatGPT said\n${answer}`), answer);
  assert.equal(cleanCustomQaAnswer(`ChatGPT\u200B said:\n${answer}`), answer);
  assert.equal(cleanCustomQaAnswer(`\u200BChatGPT said\n${answer}`), answer);
  assert.equal(extractFreshCustomQaAnswer(`ChatGPT\u200B said\n${answer}`, { prompt }), answer);
  assert.equal(cleanCustomQaAnswer(`...Show more\n${answer}`), answer);
  assert.equal(cleanCustomQaAnswer(`…Show more ${answer}`), answer);
  assert.equal(extractFreshCustomQaAnswer(`...Show more ${answer}`, { prompt }), answer);
  assert.equal(
    cleanCustomQaAnswer(
      `just nowDrafting a Salesforce solution example grounded in resume skills.${answer}`
    ),
    answer
  );
  assert.equal(
    extractFreshCustomQaAnswer(
      `just now\nDrafting a Salesforce solution example grounded in resume skills.\n${answer}`,
      { prompt }
    ),
    answer
  );
});

test("extractFreshCustomQaAnswer keeps a reply that repeats a resume sentence from the prompt", () => {
  const answer =
    "I bring 11+ years of Salesforce engineering and architecture experience, including MuleSoft Integration Cloud, REST and SOAP APIs, integration patterns, data modeling, and security. I've designed and delivered scalable solutions across consumer services, education, manufacturing, and nonprofit environments, translating business needs into maintainable systems and collaborating with stakeholders through delivery and support.";
  const prompt = buildCustomQaAgentPrompt({
    question: "What about your background makes you a good fit for this role?",
    resumeText: answer,
    jobMeta: {
      jobTitle: "Salesforce Integration",
      companyName: "Acme",
      jdText: "Salesforce integration, MuleSoft, REST and SOAP."
    }
  });
  const previous = JSON.stringify({ profile: answer, name: "Candidate" });
  assert.ok(prompt.includes(answer.slice(0, 80)));
  assert.ok(previous.includes(answer.slice(0, 80)));
  assert.equal(extractFreshCustomQaAnswer(answer, { prompt, previous }), answer);
  assert.equal(
    extractFreshCustomQaAnswer(`${prompt}\n\nShow more\n\n${answer}`, { prompt, previous }),
    answer
  );
  assert.equal(
    extractFreshCustomQaAnswer(
      "This chat is for ONE job application. Keep using this same conversation … Show more",
      { prompt }
    ),
    ""
  );
  assert.equal(extractFreshCustomQaAnswer(answer, { prompt, previous: answer }), "");
});

test("extractFreshCustomQaAnswer ignores an ATS scorecard already in the chat", () => {
  const scorecard =
    "ATS Score ATS Match Score — StemWave Target Role: Salesforce Systems Administrator / Salesforce Application Systems Analyst Overall Estimated ATS Score: 94/100 The resume is highly aligned with this JD.";
  const answer =
    "A Household Account in Salesforce Nonprofit Success Pack (NPSP) represents a group of people who live together and are connected as a household, such as a family or shared residence. It helps fundraisers see the complete relationship with that household by organizing individual contacts, donations, interactions, and engagement history in one place.";
  const prompt = buildCustomQaFollowUpPrompt(
    "In 2-3 sentences, explain what a Household Account is in NPSP, written as you would for a new fundraiser who has never used Salesforce.",
    {
      jobTitle: "Salesforce Systems Administrator",
      companyName: "StemWave",
      jdText: "Nonprofit Success Pack household accounts and donor history."
    }
  );
  const earlierThread = `Resume JSON was saved.\n\n${scorecard}`;
  assert.equal(extractFreshCustomQaAnswer(scorecard, { prompt, previous: scorecard }), "");
  assert.equal(extractFreshCustomQaAnswer(scorecard, { prompt, previous: earlierThread }), "");
  assert.equal(
    extractFreshCustomQaAnswer(`${scorecard}\n\n${prompt}\n\n${answer}`, { prompt, previous: scorecard }),
    answer
  );
  assert.equal(
    extractFreshCustomQaAnswer(`${earlierThread}\n\n${prompt}\n\n${answer}`, {
      prompt,
      previous: earlierThread
    }),
    answer
  );
});

test("extractFreshCustomQaAnswer keeps a reply under a collapsed ask", () => {
  const answer =
    "I delivered Salesforce automation solutions using Flow, Apex, and integrated platform capabilities to reduce manual business processes, improve data accuracy, and streamline user workflows. I built automated processes around record updates, approvals, validations, and integrations, helping teams work more efficiently and improving operational visibility.";
  const prompt = buildCustomQaFollowUpPrompt("Briefly describe an automation solution you personally delivered", {
    jobTitle: "Salesforce Developer",
    companyName: "Acme",
    jdText: "Flow, Apex, and business process automation."
  });
  const collapsed = `OUTPUT RULES Prefer real roles. This chat is for ONE job application. Keep using this same conversation Show more\n${answer}`;
  const previous = `${"Prior resume experience with Flow and Apex across several employers. ".repeat(12)}${answer}`;
  assert.equal(extractFreshCustomQaAnswer(collapsed, { prompt, previous }), answer);
  assert.equal(extractFreshCustomQaAnswer(answer, { prompt, previous }), answer);
});

test("normalizeSkillList and normalizeRecentRoles flatten resume shapes", () => {
  assert.deepEqual(normalizeSkillList(["Apex", "Apex", "LWC"]).slice(0, 2), ["Apex", "LWC"]);
  assert.deepEqual(
    normalizeSkillList([{ category: "Core", items: ["Flow", "SOQL"] }]),
    ["Flow", "SOQL"]
  );
  assert.equal(
    normalizeRecentRoles([{ company: "Capgemini", title: "Consultant", bullets: ["a", "b"] }])[0]
      .company,
    "Capgemini"
  );
});

const BUILD_LIMIT_NOTICE = "You've reached our limit of messages per 24 hours. Please try again later.";
const BUILD_COVER_PROMPT =
  "Write a cover letter for the job below. Return PLAIN TEXT only. Start with: Dear Hiring Manager,\n\nJD\nSalesforce administration, Flow, reports and dashboards for a remote team.";
const BUILD_SAMPLE_LETTER = [
  "Dear Hiring Manager,",
  "I am applying for the administrator role because the work described in the posting matches the platform work I do every day.",
  "In my current role I keep the usage of every integration under its daily request limit and I document each change for the support team.",
  "Thank you for your consideration."
].join("\n\n");
const BUILD_SAMPLE_JSON = JSON.stringify({
  name: "Sample Person",
  profile: "Administrator who has reached every delivery target.",
  experience: [{ company: "Acme", title: "Administrator", bullets: ["Kept API usage under the daily limit."] }]
});

test("build path: the message-limit notice is found where the resume / cover reply should be", () => {
  const prompt = BUILD_COVER_PROMPT;
  const notice = BUILD_LIMIT_NOTICE;
  const page = `${prompt}\n\nShow more\n\n${notice}\nChatGPT can make mistakes. Check important info.`;
  assert.equal(extractAiMessageLimitNotice(notice, { prompt }), notice);
  assert.equal(extractAiMessageLimitNotice(page, { prompt }), notice);
  assert.equal(extractAiMessageLimitNotice(`ChatGPT said:\n${notice}`), notice);
  const usage = "You have reached your usage limit. Try again after 4:15 PM.";
  assert.equal(extractAiMessageLimitNotice(usage, { prompt }), usage);
});

test("build path: a real reply, an outage notice and a short-term slow-down are not the message limit", () => {
  const prompt = BUILD_COVER_PROMPT;
  // Real replies, also right after the prompt echo.
  assert.equal(extractAiMessageLimitNotice(BUILD_SAMPLE_LETTER, { prompt }), "");
  assert.equal(extractAiMessageLimitNotice(`${prompt}\n\n${BUILD_SAMPLE_LETTER}`, { prompt }), "");
  assert.equal(extractAiMessageLimitNotice(BUILD_SAMPLE_JSON, { prompt }), "");
  assert.equal(
    extractAiMessageLimitNotice("I kept every integration under its daily request limit.", { prompt }),
    ""
  );
  // Nothing after the prompt yet.
  assert.equal(extractAiMessageLimitNotice("", { prompt }), "");
  assert.equal(extractAiMessageLimitNotice(prompt, { prompt }), "");
  // An outage notice is a notice, but not this limit.
  const outage = "Something went wrong. Please try again.";
  assert.equal(extractAiServiceNotice(outage, { prompt }), outage);
  assert.equal(extractAiMessageLimitNotice(outage, { prompt }), "");
  // Short-term limits stay with the existing rate-limit wait.
  assert.equal(
    extractAiMessageLimitNotice("Too many requests. Please wait a few minutes before trying again.", { prompt }),
    ""
  );
  assert.equal(extractAiMessageLimitNotice("You're sending messages too quickly. Please slow down.", { prompt }), "");
});

test("build path: a message limit becomes a rate-limit error for the batch", () => {
  // Same test the batch loop and the Codex fallback use to recognise a rate limit.
  const batchRateLimit = /rate limit|too many requests|requests too quickly|temporarily limited/i;
  const err = aiMessageLimitError("ChatGPT", BUILD_LIMIT_NOTICE);
  assert.ok(err instanceof Error);
  assert.equal(err.messageLimit, true);
  assert.equal(err.code, "ai_service_notice");
  assert.equal(err.message, `ChatGPT message limit (rate limit): "${BUILD_LIMIT_NOTICE}"`);
  assert.match(err.message, batchRateLimit);

  // Codex: the limit as the HTTP error text, and as the whole reply.
  const codexText = `Codex message limit (rate limit): "${BUILD_LIMIT_NOTICE}"`;
  assert.equal(aiMessageLimitError("Codex", `Codex error (HTTP 403): ${BUILD_LIMIT_NOTICE}`).message, codexText);
  assert.equal(
    aiMessageLimitError("Codex", `Codex error (HTTP 429): rate limit: ${BUILD_LIMIT_NOTICE}`).message,
    codexText
  );
  assert.equal(aiMessageLimitError("Codex", `  ${BUILD_LIMIT_NOTICE}\n`).message, codexText);

  // At the limit the row is not rebuilt in the ChatGPT tab (same account).
  const codex = { aiProvider: "codex", label: "Codex", session: true };
  const idle = { stop: false, skipCurrent: false };
  assert.equal(shouldFallbackCodexToChatgpt(aiMessageLimitError("Codex", BUILD_LIMIT_NOTICE), codex, idle), false);
});

test("build path: other errors and real replies are not turned into a message-limit error", () => {
  for (const text of [
    "",
    "Codex returned an empty answer. Try again.",
    "Codex returned no stream.",
    "Codex error (HTTP 500): upstream error",
    "Codex error (HTTP 429): rate limit: ChatGPT asked us to slow down.",
    "Codex request failed: Too many requests",
    "Too many requests. Please wait a few minutes before trying again.",
    "You're sending messages too quickly. Please slow down.",
    "Something went wrong. Please try again.",
    "Codex cover letter incomplete after a retry (only 84 words, 84 words)",
    BUILD_SAMPLE_LETTER,
    BUILD_SAMPLE_JSON
  ]) {
    assert.equal(aiMessageLimitError("Codex", text), null, text.slice(0, 60));
  }
});
