import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeUsState,
  detectRequiredResidencyStates,
  detectRelocationRequired,
  detectNonUsListing,
  detectNonUsPayOrLocation,
  detectGermanPosting,
  detectNonUsRemote,
  detectStateLists,
  stateListVerdict,
  detectActiveClearanceRequired,
  profileListsClearance,
  qaBankListsClearance,
  detectHybridOrOnsite,
  hybridOnsiteVerdict,
  detectClosedListing,
  parseYesNo,
  prefilterJob
} from "../job-prefilter.js";

const MI = { candidateState: "Michigan", willingToRelocate: null };

test("state names and codes normalize to the code", () => {
  assert.equal(normalizeUsState("Michigan"), "MI");
  assert.equal(normalizeUsState("VA"), "VA");
  assert.equal(normalizeUsState("west virginia"), "WV");
  assert.equal(normalizeUsState("Calabarzon"), "");
});

test("residency: requirement wording names the state", () => {
  assert.deepEqual(
    detectRequiredResidencyStates({ title: "Sr. Salesforce Developer | Applicant Must Be Current WI Resident | No C2C" }),
    ["WI"]
  );
  assert.deepEqual(
    detectRequiredResidencyStates({ jdText: "100% remote. Candidates must be WI residents or willing to relocate to WI." }),
    ["WI"]
  );
  assert.deepEqual(
    detectRequiredResidencyStates({ jdText: "Candidate has to be a WI resident or relocate to WI before joining the position." }),
    ["WI"]
  );
  assert.deepEqual(
    detectRequiredResidencyStates({ title: "Senior Salesforce Developer - REMOTE (WI Resident/MUST Relocate to WI)" }),
    ["WI"]
  );
  assert.deepEqual(
    detectRequiredResidencyStates({ jdText: "In-person interview required; must live in Wisconsin or be willing to relocate." }),
    ["WI"]
  );
  assert.deepEqual(detectRequiredResidencyStates({ jdText: "Open to Texas residents only." }), ["TX"]);
});

test("residency: privacy / salary boilerplate is not a requirement", () => {
  for (const jdText of [
    "California residents should read our California privacy notice.",
    "If you are a California resident, live in or plan to work from Los Angeles County…",
    "Brightspeed’s Privacy Notice for California Residents",
    "The salary range for this role is currently for residents of the United States only.",
    "Remote within the US; residents in most states welcome."
  ]) {
    assert.deepEqual(detectRequiredResidencyStates({ jdText }), [], jdText);
  }
});

test("residency: lowercase words never read as state codes", () => {
  assert.deepEqual(
    detectRequiredResidencyStates({ jdText: "Applicants must be in or near the office; residents or visitors welcome." }),
    []
  );
});

test("relocation: required vs assistance / optional", () => {
  assert.equal(detectRelocationRequired({ title: "Developer (WI Resident/MUST Relocate to WI)" }), true);
  assert.equal(detectRelocationRequired({ jdText: "Relocation is required to Austin, TX." }), true);
  assert.equal(detectRelocationRequired({ jdText: "Candidate has to relocate to WI before joining the position." }), true);
  assert.equal(detectRelocationRequired({ jdText: "This position is not eligible for relocation assistance." }), false);
  assert.equal(detectRelocationRequired({ jdText: "Relocation Not Allowed" }), false);
  assert.equal(
    detectRelocationRequired({
      jdText: "The selected candidate must be currently located in, or willing to relocate to, one of the states supported by Tripoint."
    }),
    false
  );
});

test("non-US: title markers, Jobgether Remote-from lists, Arbeitnow country footer", () => {
  assert.match(detectNonUsListing({ title: "Salesforce Consultant / Trainer (m/f/d) – Core Cloud" }), /m\/f\/d/);
  assert.match(detectNonUsListing({ title: "Senior CRM Analyst (all genders)" }), /all genders/);
  assert.match(detectNonUsListing({ jdText: "Location: 100% Remote from LATAM\nAbout us" }), /LATAM/);
  assert.match(detectNonUsListing({ jdText: "Find more English Speaking Jobs in Germany on Arbeitnow" }), /Germany/);
});

test("non-US: US-inclusive or global wording stays in", () => {
  for (const jdText of [
    "Location: Remote from US, LATAM, or India",
    "Remote from: United States, Canada",
    "Location: Remote (US or Canada)",
    "remote from Wisconsin. In-person interview required",
    "Our teams are distributed globally, with teams in the U.S., Canada, the U.K.",
    "Remote from anywhere"
  ]) {
    assert.equal(detectNonUsListing({ jdText }), "", jdText);
  }
});

test("closed listing text", () => {
  assert.match(detectClosedListing({ jdText: "We are no longer accepting applications for this role." }), /closed/);
  assert.match(detectClosedListing({ jdText: "This job has expired." }), /closed/);
  assert.equal(detectClosedListing({ jdText: "Applications reviewed on a rolling basis." }), "");
});

test("yes/no answers", () => {
  assert.equal(parseYesNo("Yes"), true);
  assert.equal(parseYesNo("No"), false);
  assert.equal(parseYesNo(""), null);
});

test("prefilterJob: WI-only row skipped for a Michigan candidate, kept for a Wisconsin one", () => {
  const job = { title: "Salesforce developer", jdText: "Candidates must be WI residents or willing to relocate to WI." };
  const mi = prefilterJob(job, MI);
  assert.equal(mi.skip, true);
  assert.equal(mi.code, "state_residency");
  assert.match(mi.reason, /WI.*MI/);
  assert.equal(prefilterJob(job, { candidateState: "Wisconsin" }).skip, false);
});

test("prefilterJob: relocation required only when the candidate is not willing", () => {
  const job = { title: "Architect", jdText: "Relocation is required to Austin, TX." };
  assert.equal(prefilterJob(job, MI).code, "relocation_required");
  assert.equal(prefilterJob(job, { candidateState: "MI", willingToRelocate: true }).skip, false);
});

test("prefilterJob: ordinary US remote row is kept", () => {
  const res = prefilterJob(
    {
      title: "Senior Salesforce Engineer",
      jdText: "Remote, United States. Authorized to work in the United States or Canada. California residents should read our notice."
    },
    MI
  );
  assert.deepEqual(res, { skip: false, code: "", reason: "" });
});

test("closed listing: JazzHR job put on hold", () => {
  assert.match(
    detectClosedListing({ jdText: "Hiring for this position has been put on hold at this time." }),
    /^closed listing \("Hiring for this position has been put on hold"\)$/
  );
  assert.equal(detectClosedListing({ jdText: "We put our customers first and hold a high bar." }), "");
});

// ---- Non-US by pay currency / "Pan India" / "<Country> only" (2026-12-01 queue rows) ----

const SF = "Salesforce Developer";

test("non-US: Pan India location, pay only in a non-USD currency, '<Country> only'", () => {
  for (const [title, jdText] of [
    [SF, "Location - Pan India\nExperience: 5+ years"],
    [`${SF} - Pan India`, "Build Apex."],
    [SF, "Pan India (Remote)\nBuild Apex."],
    [SF, "Compensation: 18-25 LPA\nNotice period: 30 days"],
    [
      "Desarrollador Salesforce",
      "Buscamos un desarrollador Salesforce con experiencia en Apex.\nSalario: 30.000 - 40.000 € brutos anuales\nTeletrabajo 100%"
    ],
    [
      "Salesforce Marketing Consultant (Data 360)",
      "Salario acorde a tu experiencia aportada (hasta 42.000 euros brutos anuales).\nModalidad de trabajo: Full Remote en España (con visita puntual 1 vez al mes a la oficina de Barcelona)."
    ],
    [SF, "Salary: €60,000 - €70,000 per year\nRemote within Europe"],
    [SF, "Salary range: £55,000 to £65,000"],
    [SF, "Compensation: CAD $90,000 - $110,000"],
    [
      "Salesforce Technical Consultant",
      "Compensation range: $3,000 AUD - $4,000 AUD / Monthly\nWe help Australian companies hire top remote talent in the Philippines."
    ],
    [SF, "CTC: INR 2500000 per annum"],
    [SF, "India only\nBuild Apex."],
    [SF, "Location requirements: Canada only"],
    [SF, "Remote (Germany only)\nBuild Apex."]
  ]) {
    assert.match(detectNonUsPayOrLocation({ title, jdText }), /^non-US posting \(/, `${title} | ${jdText}`);
  }
});

test("non-US pay / location: reason names the evidence", () => {
  assert.equal(detectNonUsPayOrLocation({ title: SF, jdText: "Location - Pan India" }), 'non-US posting ("Location - Pan India")');
  assert.equal(detectNonUsPayOrLocation({ title: SF, jdText: "India only\nBuild Apex." }), "non-US posting (India only)");
  assert.match(detectNonUsPayOrLocation({ title: SF, jdText: "Salary: €60,000 per year" }), /pay in €, no USD figure: "€60,000"/);
});

test("non-US pay / location: US postings, USD figures and non-pay wording stay in", () => {
  for (const jdText of [
    "Remote (US)\nSalary: $120,000 - $150,000 per year",
    "Salary: $120,000 - $150,000",
    "Salary: €60,000 - €70,000 (EU) or $90,000 - $110,000 (US)",
    "We raised €50M in Series B. Remote.",
    "United States only\nBuild Apex.",
    "Location: United States, Canada, India",
    "Location: US, Canada only",
    "Benefits: RRSP matching (Canada only), 401k match",
    "Experience with pan-India rollouts is a plus. Location: Remote, United States",
    "You will manage 3 CAD tools and Apex.",
    "Our offices are in the US and Europe. Salary: €60,000",
    "Customers pay in EUR and GBP across markets.",
    ""
  ]) {
    assert.equal(detectNonUsPayOrLocation({ title: SF, jdText }), "", jdText);
  }
});

test("prefilterJob: Pan India row is non_us; a remote US posting with a USD salary is kept", () => {
  assert.deepEqual(prefilterJob({ title: SF, jdText: "Location - Pan India\nExperience: 5+ years" }, MI), {
    skip: true,
    code: "non_us",
    reason: 'non-US posting ("Location - Pan India")'
  });
  assert.deepEqual(
    prefilterJob({ title: `${SF} (Remote)`, jdText: "Remote (US)\nSalary: $120,000 - $150,000 per year\nHybrid cloud a plus." }, MI),
    { skip: false, code: "", reason: "" }
  );
});

// ---- Hybrid / on-site (opt-in remote-only rule) ----

test("hybrid / on-site: workplace label, office days per week, role wording, title tag, city list", () => {
  for (const [title, jdText] of [
    [SF, "Location Type: Hybrid\nWe build things."],
    [SF, "Workplace type: On-site\nAustin, TX"],
    [SF, "Work model - Hybrid (3 days in office)"],
    ["Hybrid role Salesforce Technical Architect - NJ", "Work Mode: Hybrid\nDuration: 12 months"],
    [SF, "You will be in the office 3 days per week."],
    [SF, "We ask for 3 days per week in the office."],
    [SF, "Expect 2-3 days a week in our Austin office."],
    [SF, "Schedule: on-site 3 days per week."],
    ["Lead Salesforce Software Engineer", "The team works onsite 5 days per week in Providence."],
    [SF, "This role is hybrid."],
    [SF, "This is a hybrid role based in Indianapolis."],
    [SF, "This is a hybrid position, a mix of in-office and remote work."],
    [SF, "The position is 100% on-site."],
    [SF, "This role is currently remote but will become hybrid once our Austin, TX office opens in 2027."],
    [SF, "The team is remote today and is expected to transition to a hybrid schedule in Austin, TX."],
    [SF, "Candidates must work on-site in Austin, TX."],
    [SF, "You must work on site in Columbus, OH five days a week."],
    [SF, "You must be able to commute to our Dallas office."],
    [SF, "Employees are required to be in the office Tuesday through Thursday."],
    [SF, "Please note this is not a remote position."],
    [
      "Specialized Engineer - Senior (Salesforce)",
      "Location: Arlington, Texas (Hybrid: 3 Days Onsite / 2 Days Remote)\nThe platform operates in a hybrid multi-cloud environment.\nWork Location & Hybrid Policy: Must be able to work onsite in Arlington, Texas a minimum of 3 days per week."
    ],
    [
      "Engineering Manager, Salesforce",
      "This role will be based in our New York office. We are a hybrid environment that combines the energy of being in the office with the flexibility of working from home. We currently require a minimum of three coordinated days in the office per week. As a perk, we also have up to four weeks per year of fully remote work!"
    ],
    [`${SF} (Hybrid)`, "Build Apex and LWC."],
    [`${SF} - Onsite`, "Build Apex and LWC."],
    ["Salesforce Administrator - Hybrid - Maumee, OH", "Administer the org."],
    [SF, "Location: New York, NY (Hybrid)\nBuild Apex."],
    [SF, "Hybrid remote in Austin, TX 78701\nBuild Apex."],
    [SF, "Locations: Austin, TX; Dallas, TX\nBuild Apex and LWC for our sales team."]
  ]) {
    assert.notEqual(detectHybridOrOnsite({ title, jdText }), "", `${title} | ${jdText}`);
  }
});

test("hybrid / on-site: remote postings, 'hybrid cloud', optional or occasional office wording stay in", () => {
  for (const [title, jdText] of [
    [`${SF} (Remote)`, "Build Apex and LWC. Hybrid cloud experience a plus."],
    [SF, "This is a fully remote role. Experience with hybrid cloud (AWS + on-prem) required."],
    [SF, "Remote (US). You will support a hybrid cloud environment."],
    ["Hybrid Cloud Engineer", "Design hybrid cloud deployments. Remote."],
    ["Hybrid Cloud Engineer", "Design hybrid cloud deployments."],
    [SF, "You will help customers move to hybrid cloud."],
    [SF, "Remote. You may be on-site at the client occasionally."],
    [SF, "Remote role. Must be able to work on-site at client location as needed."],
    [SF, "This role is a hybrid of admin and developer duties. Remote."],
    [SF, "This is a hybrid role combining admin and developer work."],
    [SF, "Location: Dallas, TX\nBuild Apex and LWC."],
    [SF, "Workplace type: Hybrid / Remote"],
    [SF, "This role is hybrid or remote depending on your location."],
    [
      "Salesforce Administrator",
      "This position may be performed Remotely within the United States -OR- as a hybrid position with a requirement of 3 full days in our Omaha, Nebraska or San Francisco, CA office."
    ],
    [SF, "Location: Columbus,Ohio ,1 hybrid, 2 remote\nInterviews - In person for hybrid role, teams for remote roles"],
    [
      "Senior Software Engineer (Salesforce)",
      "Remote restrictions apply\nThe company has a hybrid work model with hubs in San Francisco, New York City, and Chicago. Roles vary — some can be performed from anywhere in the country."
    ],
    [SF, "Fully remote. Our office is open if you would like to come in 2 days per week in the office."],
    [SF, "Location: Remote\nMust be on-site for onboarding in week one."],
    [SF, "Remote (US)\nIf you live within 50 miles of our HQ you are expected in the office 2 days per week."],
    [SF, "Locations: New York, NY; Austin, TX; Remote"],
    [SF, "Fully remote, with travel to our office once per quarter."],
    [SF, "100% remote. Team members can choose remote or in the office 3 days per week."],
    ["Web Developer", "You are expected to work on site performance and SEO."],
    ["Site Reliability Engineer", "You must work on Site Reliability topics."],
    [SF, "We offer flexible work. Benefits: 401k."],
    [SF, ""]
  ]) {
    assert.equal(detectHybridOrOnsite({ title, jdText }), "", `${title} | ${jdText}`);
  }
});

test("hybrid / on-site: office rhythm 'N x a week' / 'N days onsite' in the title and the body", () => {
  for (const [title, jdText] of [
    // The reported miss: rhythm only in the title tag.
    ["Salesforce Developer - NYC (Onsite 4x week)", "Build Apex and LWC."],
    ["Salesforce Developer - NYC (Onsite 4x week)", ""],
    ["Salesforce Developer - NYC (On-site 4x a week)", "Build Apex and LWC."],
    ["Salesforce Developer (In-office 3x/week)", "Build Apex and LWC."],
    ["Salesforce Developer (4 days onsite)", "Build Apex and LWC."],
    ["Salesforce Administrator - 3 days in office", "Administer the org."],
    ["Salesforce Administrator - 3 days/week in office", "Administer the org."],
    ["Salesforce Administrator - Onsite 3 days", "Administer the org."],
    ["Salesforce Developer (2-3 days a week onsite)", "Build Apex and LWC."],
    // The title rhythm outweighs remote boilerplate in the body.
    ["Salesforce Developer - NYC (Onsite 4x week)", "We are a remote-first company."],
    // Body / location text.
    [SF, "Location: New York, NY (Onsite 4x week)\nBuild Apex."],
    [SF, "You will be on-site 4x a week with the delivery team."],
    [SF, "The team is in-office 3 times per week."],
    [SF, "Expect to be onsite 3 days/week."],
    [SF, "We meet 4x a week in the office."],
    [SF, "You will work 3 times per week onsite."]
  ]) {
    assert.notEqual(detectHybridOrOnsite({ title, jdText }), "", `${title} | ${jdText}`);
  }
  for (const [title, jdText] of [
    // Remote jobs that only mention occasional travel stay in.
    [`${SF} (Remote)`, "Travel on-site 2x a year for planning."],
    [`${SF} - Remote, onsite 2 days per quarter`, "Build Apex."],
    [SF, "This is a fully remote role. Occasional travel: on-site 1x a week during go-live only."],
    [SF, "Remote (US)\nTeam offsite: 3 days onsite once a year."],
    [SF, "Work from home. Travel to the client on-site 2x per quarter."],
    [SF, "Work from home. Onsite 2x a week is optional."],
    [SF, "Remote role. You may be asked on-site 1x a week as needed."],
    [SF, "On-site support 24x7 week coverage is handled by another team. Remote."],
    ["Salesforce Developer (4+ years)", "Remote (US). Build Apex 5 days a week."],
    ["Salesforce Developer - 5 days onboarding", "Fully remote."]
  ]) {
    assert.equal(detectHybridOrOnsite({ title, jdText }), "", `${title} | ${jdText}`);
  }
});

test("hybridOnsiteVerdict: code, reason text, title fallbacks", () => {
  assert.deepEqual(hybridOnsiteVerdict({ title: SF, jdText: "Location Type: Hybrid" }), {
    skip: true,
    code: "hybrid_onsite",
    reason: 'hybrid / on-site posting ("Location Type: Hybrid")'
  });
  assert.equal(hybridOnsiteVerdict({ jobTitle: `${SF} (Hybrid)`, jdText: "" }).code, "hybrid_onsite");
  assert.match(
    hybridOnsiteVerdict({ title: SF, jdText: "Locations: Austin, TX; Dallas, TX\nBuild Apex." }).reason,
    /office locations "Austin, TX; Dallas, TX", no remote option in the posting/
  );
  assert.deepEqual(hybridOnsiteVerdict({ title: `${SF} (Remote)`, jdText: "Remote (US). Hybrid cloud a plus." }), {
    skip: false,
    code: "",
    reason: ""
  });
  assert.deepEqual(hybridOnsiteVerdict(), { skip: false, code: "", reason: "" });
});

test("prefilterJob never applies the opt-in hybrid rule by itself", () => {
  assert.deepEqual(prefilterJob({ title: SF, jdText: "Location Type: Hybrid\nAustin, TX" }, MI), {
    skip: false,
    code: "",
    reason: ""
  });
});

// ---- 2026-12-02: clearance held today, "remote now, hybrid later", German-language posting ----

test("clearance: fires only when the posting requires a clearance that is already held", () => {
  for (const [title, jdText] of [
    // The reported miss: the JD opens with this line.
    [SF, "Looking for candidates with active/past Security Clearance only\nBuild Apex and LWC."],
    [SF, "Requirements:\nActive Secret security clearance required\n5+ years of Salesforce."],
    [SF, "An active Public Trust clearance is required."],
    [SF, "Candidates must currently hold a Top Secret clearance."],
    [SF, "Must have a current TS/SCI clearance."],
    [SF, "US Citizenship and an active DoD Secret clearance are required."],
    [SF, "Active Secret clearance required. Ability to obtain TS/SCI preferred."],
    [SF, "Active clearance required:\nSecret"],
    [`${SF} (Active Secret Clearance)`, "Build Apex."]
  ]) {
    assert.notEqual(detectActiveClearanceRequired({ title, jdText }), "", `${title} | ${jdText}`);
  }
  for (const [title, jdText] of [
    // Able / eligible / willing to obtain one after hire.
    [SF, "Clearance Required: Ability to Obtain Public Trust"],
    [SF, "Clearance Level Must Be Able to Obtain: Public Trust"],
    [SF, "Must be able to obtain and maintain a Public Trust clearance."],
    [SF, "Must be able to maintain a U.S. Government security clearance"],
    [SF, "Eligible to obtain and maintain a Government Public Trust Clearance"],
    [SF, "Security clearance: Public trust (able to obtain and maintain a Public Trust clearance.)"],
    [SF, "Ability and willingness to obtain Public Trust security clearance after hire"],
    [SF, "Candidates will need to obtain Security Clearance of Public Trust once hired."],
    [SF, "Must be eligible for a Secret clearance."],
    [SF, "Active Top Secret clearance, or the ability to obtain one, is required."],
    // Preferred / a plus.
    [SF, "Active security clearance (Secret, Top Secret, or TS/SCI), active and current clearance is strongly preferred and will accelerate onboarding"],
    [SF, "Current or previous DHS CBP Clearance is preferred"],
    [SF, "Active Secret clearance preferred."],
    [SF, "An active clearance is a plus."],
    [SF, "Government security clearance or eligibility to obtain one is a plus."],
    // Not required / no value.
    [SF, "ACTIVE CLEARANCE\n N/A\nBuild Apex."],
    [SF, "Minimum Clearance Required: None"],
    [SF, "A security clearance is not required."],
    [SF, "No active clearance required."],
    [SF, "Client: Federal (No Security Clearance needed )"],
    [SF, "Does this role require an active security clearance? No"],
    // No active / current / past wording: job boards carry this on similar-job cards.
    [SF, "Forward Deployed Engineer (Secret Clearance Required)"],
    [SF, "SECURITY CLEARANCE REQUIREMENTS:\nBuild Apex."],
    [SF, "Clearance: MBI (Must) or Public Trust or Top secret are accepted (candidate needs to take MBI later)."],
    [SF, "May be subject to a government background check or security clearance, depending on the contract"],
    [SF, "This opportunity requires U.S. Citizenship to support federal security clearance requirements."],
    [SF, "Must meet current security clearance requirements of the program."],
    // Not a security clearance.
    [SF, "Background Screening: Fingerprint-based background clearance required"],
    [SF, "Current employees must get clearance from HR before applying."],
    // A list bullet without a requirement word.
    [SF, "Nice to have:\n- Active Secret clearance\n- Copado"],
    [`${SF} (Clearance Preferred)`, "Build Apex."],
    [SF, ""]
  ]) {
    assert.equal(detectActiveClearanceRequired({ title, jdText }), "", `${title} | ${jdText}`);
  }
});

test("clearance: prefilterJob skips only for a candidate known to hold none", () => {
  const job = {
    title: SF,
    jdText: "Looking for candidates with active/past Security Clearance only\nBuild Apex and LWC."
  };
  assert.deepEqual(prefilterJob(job, { ...MI, holdsClearance: false }), {
    skip: true,
    code: "clearance_required",
    reason:
      'requires an active security clearance ("Looking for candidates with active/past Security Clearance only")'
  });
  const keep = { skip: false, code: "", reason: "" };
  assert.deepEqual(prefilterJob(job, { ...MI, holdsClearance: true }), keep);
  assert.deepEqual(prefilterJob(job, { ...MI, holdsClearance: null }), keep);
  assert.deepEqual(prefilterJob(job, MI), keep);
  assert.deepEqual(prefilterJob(job), keep);
  // "Able to obtain" stays in even for a candidate without a clearance.
  assert.deepEqual(
    prefilterJob(
      { title: SF, jdText: "Must be able to obtain and maintain a Public Trust clearance." },
      { ...MI, holdsClearance: false }
    ),
    keep
  );
});

test("clearance: what counts as a clearance listed in the profile or the Q&A bank", () => {
  for (const person of [
    { autofillExtras: { "Security clearance": "Public Trust" } },
    { autofillExtras: { "Do you hold an active security clearance?": "Yes" } },
    { autofillExtras: { "Additional information": "Active Secret clearance (DoD)" } },
    { securityClearance: "Secret" },
    { masterResume: "Salesforce Developer\nActive Public Trust clearance\nApex, LWC" }
  ]) {
    assert.equal(profileListsClearance(person), true, JSON.stringify(person));
  }
  for (const person of [
    {},
    null,
    { clearance: "" },
    { securityClearance: "None" },
    { autofillExtras: { "Security clearance": "None" } },
    { autofillExtras: { "Security clearance": "N/A" } },
    { autofillExtras: { "Do you hold an active security clearance?": "No" } },
    { autofillExtras: { "Security clearance": "I do not hold a clearance" } },
    { autofillExtras: { "Are you able to obtain a security clearance?": "Yes" } },
    { autofillExtras: { "Additional information": "Willing to obtain a clearance" } },
    { autofillExtras: { "Work authorization": "US Citizen" } },
    { masterResume: "Salesforce Developer with 8 years of Apex and LWC." }
  ]) {
    assert.equal(profileListsClearance(person), false, JSON.stringify(person));
  }
  assert.equal(
    qaBankListsClearance([{ question: "Do you currently hold a security clearance?", answer: "Yes" }]),
    true
  );
  assert.equal(qaBankListsClearance([{ question: "Clearance level", answer: "Public Trust" }]), true);
  for (const records of [
    [],
    undefined,
    [null],
    [{ question: "Do you currently hold a security clearance?", answer: "No" }],
    [{ question: "Are you willing to obtain a security clearance?", answer: "Yes" }],
    [{ question: "Security clearance", answer: "" }],
    [{ question: "Work authorization", answer: "US Citizen" }]
  ]) {
    assert.equal(qaBankListsClearance(records), false, JSON.stringify(records));
  }
});

const REMOTE_THEN_HYBRID =
  "Location: Austin, TX\nPosition is located in Austin, TX.\nThe position will start as a remote role, but is seeking people who must be able to work hybrid from our Austin, Texas facility in the future. This role may require up to 15% travel.";

test("hybrid / on-site: remote at the start, hybrid or on-site later", () => {
  for (const [title, jdText] of [
    // The reported miss: the clause sits deep in the JD.
    [SF, `Administer the org.\n${"Maintain flows and reports.\n".repeat(40)}${REMOTE_THEN_HYBRID}`],
    [SF, "This role starts remote and then moves on-site at our Dallas office after six months."],
    [SF, "Initially remote, then hybrid (3 days a week) in Chicago, IL."],
    [SF, "Remote to start, but the team will be in-office in Denver once the new site opens."]
  ]) {
    assert.notEqual(detectHybridOrOnsite({ title, jdText }), "", `${title} | ${jdText.slice(-160)}`);
  }
  for (const [title, jdText] of [
    [SF, "The role will start as remote and may become hybrid later."],
    [SF, "You start remote, and then stay remote: there is no on-site requirement."],
    [SF, "You will start remote, but on-site onboarding in Austin takes one week."],
    [SF, "Starts as a remote contract, then optional in-office days for people near Austin."],
    [SF, "Remote for the first 90 days and then remote for good."],
    [SF, "This is a fully remote role. Starting salary is $120k."]
  ]) {
    assert.equal(detectHybridOrOnsite({ title, jdText }), "", `${title} | ${jdText}`);
  }
});

test("hybrid later: only through the opt-in hybrid verdict, never through prefilterJob", () => {
  const job = { title: SF, jdText: REMOTE_THEN_HYBRID };
  const verdict = hybridOnsiteVerdict(job);
  assert.equal(verdict.code, "hybrid_onsite");
  assert.match(verdict.reason, /start as a remote role, but is seeking people who must be able to work hybrid/);
  assert.deepEqual(prefilterJob(job, { ...MI, holdsClearance: false }), { skip: false, code: "", reason: "" });
});

const GERMAN_JD = [
  "Hallo,",
  "für eines der führenden Tech-Unternehmen Europas suchen wir ab sofort mehrere Salesforce Agentforce Developer",
  "- Freiberuflich/Freelance",
  "- Dauer: langfristig, Verlängerung möglich",
  "- Kapazität: Vollzeit oder Teilzeit, beides möglich",
  "- 100% remote",
  "- Sprache: Deutsch",
  "- Deutsche Geschäftszeiten",
  "ANFORDERUNGEN:",
  "- Fließende Deutschkenntnisse und Wohnsitz in Deutschland.",
  "Wir freuen uns auf deine Antwort"
].join("\n");
const GERMAN_TITLE = "Salesforce Agentforce Developer - 100% remote, Vollzeit/Teilzeit, langfristiges Projekt";

test("German posting: residence in Germany, or a posting written in German", () => {
  assert.match(
    detectGermanPosting({ title: GERMAN_TITLE, jdText: GERMAN_JD }),
    /residence in Germany required: "Wohnsitz in Deutschland"/
  );
  // Without the residence line the language itself decides.
  assert.match(
    detectGermanPosting({ title: GERMAN_TITLE, jdText: GERMAN_JD.replace("und Wohnsitz in Deutschland", "") }),
    /^non-US posting \(written in German: /
  );
  for (const jdText of [
    "You must be resident in Germany to apply.",
    "Candidates must be based in Germany.",
    "Residence in Germany is required for this contract."
  ]) {
    assert.match(detectGermanPosting({ title: SF, jdText }), /residence in Germany required/, jdText);
  }
  // No location on the row: the non-US rules did not catch it before.
  assert.equal(prefilterJob({ title: GERMAN_TITLE, jdText: GERMAN_JD }, MI).code, "non_us");
});

test("German posting: an English JD with German words, names or offices stays in", () => {
  const english =
    "We are hiring a Salesforce Developer for our US team. You will build Apex and LWC with the product team and our customers, and you own the release process for the org.";
  for (const [title, jdText] of [
    // One German word.
    [SF, `${english}\nEmployment type: Vollzeit`],
    [`${SF} (Vollzeit)`, english],
    // German company name / parent.
    [SF, `Deutsche Systemhaus GmbH und Partner is growing in the United States.\n${english}`],
    // German as a language skill.
    [SF, `${english}\nGerman is a plus. Deutschkenntnisse are welcome but not needed.`],
    // An office in Germany.
    [SF, `${english}\nOur engineering hub is in Munich; this role is remote in the US.`],
    [SF, `${english}\nOur founders live in Germany.`],
    // Residence wording that leaves the US open, or is only a preference.
    [SF, `${english}\nCandidates must be based in Germany or the US.`],
    [SF, `${english}\nIdeally you live in Germany, but we hire worldwide.`],
    [SF, ""]
  ]) {
    assert.equal(detectGermanPosting({ title, jdText }), "", `${title} | ${jdText.slice(-90)}`);
    assert.equal(prefilterJob({ title, jdText }, MI).code, "", `${title} | ${jdText.slice(-90)}`);
  }
});

const VA = { candidateState: "Virginia", willingToRelocate: null };

test("state lists: hire-only lists skip a candidate whose state is missing", () => {
  const only = { title: "Salesforce Developer (Remote)", jdText: "We can only hire in the following states: AZ, CO, FL, TX." };
  const res = prefilterJob(only, VA);
  assert.equal(res.code, "state_residency");
  assert.match(res.reason, /not VA/);
  assert.match(res.reason, /AZ, CO, FL, TX/);
  assert.equal(prefilterJob({ ...only, jdText: "We can only hire in the following states: AZ, CO, FL, TX, VA." }, VA).skip, false);
  // Bulleted list on the lines after the trigger, full state names.
  const bullets = {
    title: "CPQ Developer",
    jdText: "This is a remote role. Candidates must reside in one of the following states:\n• Colorado\n• Utah\n• Arizona\n\nAbout us"
  };
  assert.equal(prefilterJob(bullets, VA).code, "state_residency");
  assert.equal(prefilterJob(bullets, { candidateState: "UT" }).skip, false);
  // "residents of A, B or C" — one state picked out of the list never skips a candidate in C.
  const residents = { title: "Engineer", jdText: "Candidates must be residents of Colorado, Utah or Virginia." };
  assert.equal(prefilterJob(residents, VA).skip, false);
  assert.equal(prefilterJob(residents, MI).code, "state_residency");
  assert.deepEqual(detectStateLists({ jdText: "Eligible states: CO, TX" }).include[0].states, ["CO", "TX"]);
});

test("state lists: excluded / restricted states skip only a candidate in the list", () => {
  const imh = {
    title: "Salesforce Developer - Remote",
    jdText: "Intermountain Health is unable to hire remote caregivers in the following states:\n- Alaska\n- Hawaii\n- Virginia\n- New York\nBenefits start day one."
  };
  const r = prefilterJob(imh, VA);
  assert.equal(r.code, "state_residency");
  assert.match(r.reason, /cannot hire in VA/);
  assert.equal(prefilterJob(imh, MI).skip, false);
  const psu = {
    title: "Systems Analyst",
    jdText: "Restricted states for full-time remote work: AL, AK, AR, ID, IA, KS, LA, ME, MA, MI, MS, MT, NE, NV, NM, ND, OK, OR, RI, SD, UT, VT, WY"
  };
  assert.match(prefilterJob(psu, MI).reason, /cannot hire in MI/);
  assert.equal(prefilterJob(psu, VA).skip, false);
  assert.equal(prefilterJob({ title: "Dev", jdText: "Remote (US), excluding CA and VA." }, VA).code, "state_residency");
  assert.equal(prefilterJob({ title: "Dev", jdText: "Remote (US), excluding CA and NY." }, VA).skip, false);
});

test("state lists: boilerplate, office lists, examples and unknown state keep the row", () => {
  for (const jdText of [
    "For candidates located in CA, CO, NY and WA, the salary range is $100,000 - $120,000.",
    "We have offices in the following states: CA, NY, TX.",
    "Our team hires across many states, such as the following states: CA, NY, TX.",
    "If you live in CA, CO, NY or WA, please read our privacy notice.",
    "Remote within the United States. Candidates must be located in, or willing to relocate to, one of the states supported by Tripoint.",
    "We are expanding and will soon hire in the following states: CA, NY."
  ]) {
    assert.equal(prefilterJob({ title: "Salesforce Developer", jdText }, VA).skip, false, jdText);
  }
  const lists = detectStateLists({ jdText: "We can only hire in the following states: AZ, CO." });
  assert.equal(stateListVerdict(lists, "").skip, false);
  assert.equal(prefilterJob({ title: "Dev", jdText: "We can only hire in the following states: AZ, CO." }, { candidateState: "" }).skip, false);
});

test("non-US remote: Built In 'Hiring Remotely in <Country>', non-US time zone, non-US residence", () => {
  for (const [jdText, re] of [
    ["Hiring Remotely in Bratislava, Slovakia\nAbout the role", /Slovakia/],
    ["Hiring Remotely in India", /India/],
    ["Hiring Remotely in Pan India", /India/],
    ["Hiring Remotely in Cairo, EGY", /Cairo/],
    ["Remote (1-10 pm IST)\nWe build healthcare software.", /IST/],
    ["Working hours: 9:00 AM - 6:00 PM CET, Monday to Friday.", /CET/],
    ["Candidates must be based in India.", /India/],
    ["You must reside in Canada to be considered for this remote role.", /Canada/]
  ]) {
    assert.match(detectNonUsRemote({ title: "Salesforce Developer (Remote)", jdText }), re, jdText);
    assert.equal(prefilterJob({ title: "Salesforce Developer (Remote)", jdText }, VA).code, "non_us", jdText);
  }
});

test("non-US remote: US remote rows and US-plus-other-country rows stay in", () => {
  for (const [title, jdText] of [
    ["Salesforce Developer (Remote)", "Hiring Remotely in USA"],
    ["Salesforce Developer (Remote)", "Hiring Remotely in United States"],
    ["Salesforce Developer (Remote)", "Hiring Remotely in Denver, CO\nSimilar jobs\nHiring Remotely in India"],
    ["Salesforce Developer - Remote (US)", "Our engineering hub is in Bengaluru. Hours 1-10 pm IST for the India team."],
    ["Salesforce Developer (Remote)", "Remote (US). Overlap with IST hours for our offshore team."],
    ["Salesforce Developer (Remote)", "Work hours 9-5 EST. Collaborate with teams in IST."],
    ["Salesforce Developer (Remote)", "Candidates must be based in the US or Canada."],
    ["Salesforce Developer (Remote)", "Open to candidates in the United States, India and the Philippines."],
    ["Salesforce Developer (Remote)", "Must be authorized to work in the United States. Some calls with our London team (BST)."],
    ["Salesforce Developer (Remote)", "SAST and DAST tooling experience; ICT background a plus."]
  ]) {
    assert.equal(detectNonUsRemote({ title, jdText }), "", `${title} | ${jdText}`);
    assert.equal(prefilterJob({ title, jdText }, VA).skip, false, `${title} | ${jdText}`);
  }
});
