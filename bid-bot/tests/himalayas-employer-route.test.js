import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  HIMALAYAS_SIGNIN_REASON,
  MAX_ROUTE_HOPS,
  atsHostId,
  himalayasCompanyPageUrl,
  isHimalayasSignInBlock,
  isLinkedInHost,
  isSocialHost,
  isStrongTitleMatch,
  pickCareersUrl,
  pickEmployerWebsiteUrl,
  pickPostingUrl,
  routeFailureDetail,
  routeHopAllowed,
  siteDomain,
  titleMatchScore
} from "../himalayas-employer-route.js";

const COMPANY = "https://himalayas.app/companies/powerhouse-institute";
const a = (text, href, visible = true) => ({ text, href, visible });

test("sign-in block text matches the content script reason", () => {
  const src = readFileSync(new URL("../content/autofill.js", import.meta.url), "utf8");
  assert.ok(src.includes(JSON.stringify(HIMALAYAS_SIGNIN_REASON)));
  assert.equal(isHimalayasSignInBlock(HIMALAYAS_SIGNIN_REASON), true);
  assert.equal(isHimalayasSignInBlock("No application form found on this page."), false);
});

test("company page URL from a Himalayas job URL", () => {
  assert.equal(
    himalayasCompanyPageUrl("https://himalayas.app/companies/powerhouse-institute/jobs/data-analyst?ref=x"),
    COMPANY
  );
  assert.equal(himalayasCompanyPageUrl("https://himalayas.app/jobs/data-analyst"), "");
  assert.equal(himalayasCompanyPageUrl("https://example.com/companies/x/jobs/y"), "");
});

test("website link: social, job boards, himalayas and LinkedIn are never picked", () => {
  const anchors = [
    a("Jobs", "https://himalayas.app/companies/powerhouse-institute/jobs"),
    a("LinkedIn", "https://www.linkedin.com/company/powerhouse"),
    a("", "https://twitter.com/powerhouse"),
    a("", "https://x.com/powerhouse"),
    a("", "https://www.facebook.com/powerhouse"),
    a("", "https://instagram.com/powerhouse"),
    a("", "https://www.youtube.com/@powerhouse"),
    a("", "https://github.com/powerhouse"),
    a("Reviews", "https://www.glassdoor.com/Overview/powerhouse"),
    a("Website", "https://www.powerhouseinstitute.org/")
  ];
  assert.equal(pickEmployerWebsiteUrl(COMPANY, anchors), "https://www.powerhouseinstitute.org/");
  assert.equal(pickEmployerWebsiteUrl(COMPANY, anchors.slice(0, 9)), "");
  for (const href of ["https://linkedin.com/x", "https://x.com/y", "https://github.com/z"]) {
    assert.equal(isSocialHost(href), true, href);
  }
});

test("website link: text equal to the host counts as labelled; unlabelled needs one domain", () => {
  assert.equal(
    pickEmployerWebsiteUrl(COMPANY, [
      a("Partner", "https://partner.example.net/"),
      a("acme.com", "https://www.acme.com/")
    ]),
    "https://www.acme.com/"
  );
  assert.equal(pickEmployerWebsiteUrl(COMPANY, [a("", "https://acme.com/"), a("Home", "https://www.acme.com/about")]), "https://acme.com/");
  assert.equal(pickEmployerWebsiteUrl(COMPANY, [a("", "https://acme.com/"), a("", "https://other.io/")]), "");
});

test("ATS host recognition", () => {
  const cases = {
    "https://boards.greenhouse.io/acme/jobs/1": "greenhouse",
    "https://job-boards.greenhouse.io/acme": "greenhouse",
    "https://jobs.lever.co/acme": "lever",
    "https://jobs.ashbyhq.com/acme": "ashby",
    "https://acme.wd5.myworkdayjobs.com/en-US/careers": "workday",
    "https://recruiting.paylocity.com/Recruiting/Jobs/All/123": "paylocity",
    "https://careers-acme.icims.com/jobs": "icims",
    "https://jobs.smartrecruiters.com/Acme": "smartrecruiters",
    "https://acme.bamboohr.com/careers": "bamboohr",
    "https://jobs.jobvite.com/acme": "jobvite",
    "https://apply.workable.com/acme/": "workable",
    "https://acme.recruitee.com/": "recruitee",
    "https://ats.rippling.com/acme/jobs": "rippling",
    "https://jobs.dayforcehcm.com/acme": "dayforce",
    "https://recruiting.ultipro.com/ACM1000/JobBoard/x": "ukg",
    "https://acme.com/careers": "",
    "https://www.linkedin.com/jobs": ""
  };
  for (const [url, id] of Object.entries(cases)) assert.equal(atsHostId(url), id, url);
});

test("careers link: ATS host first, then same-site careers text, then path; off-site / LinkedIn never", () => {
  const home = "https://www.acme.com/";
  assert.deepEqual(
    pickCareersUrl(home, [
      a("About", "https://www.acme.com/about"),
      a("Careers", "https://www.acme.com/careers"),
      a("Open roles", "https://jobs.lever.co/acme")
    ]),
    { url: "https://jobs.lever.co/acme", via: "ats" }
  );
  assert.deepEqual(
    pickCareersUrl(home, [a("Blog", "https://www.acme.com/blog"), a("Join Our Team", "https://careers.acme.com/")]),
    { url: "https://careers.acme.com/", via: "text" }
  );
  assert.deepEqual(pickCareersUrl(home, [a("Team", "https://www.acme.com/about/work-with-us/")]), {
    url: "https://www.acme.com/about/work-with-us/",
    via: "href"
  });
  assert.equal(pickCareersUrl(home, [a("Careers", "https://www.linkedin.com/company/acme/jobs")]), null);
  assert.equal(pickCareersUrl(home, [a("Careers", "https://www.indeed.com/cmp/acme/jobs")]), null);
  assert.equal(pickCareersUrl(home, [a("Careers", "https://other-site.com/careers")]), null);
  assert.equal(
    pickCareersUrl(home, [a("Careers", "https://www.acme.com/careers")], { visited: ["https://acme.com/careers/"] }),
    null
  );
  assert.equal(siteDomain("https://careers.acme.co.uk/x"), "acme.co.uk");
});

test("title matching threshold", () => {
  assert.equal(titleMatchScore("Data Analyst", "Data Analyst"), 1);
  assert.equal(titleMatchScore("Data Analyst", "Data Analyst - Remote, US (Full-time)"), 1);
  assert.equal(isStrongTitleMatch("Senior Software Engineer", "Senior Software Engineer II"), true);
  assert.equal(isStrongTitleMatch("Senior Software Engineer", "Software Engineer"), false);
  assert.equal(isStrongTitleMatch("Data Analyst", "Senior Data Analyst Lead Boston"), false);
  assert.equal(isStrongTitleMatch("Data Analyst", "Data Engineer"), false);
  assert.equal(isStrongTitleMatch("Data Analyst", ""), false);
});

test("posting pick: best strong match; ties ambiguous; LinkedIn never", () => {
  const careers = "https://www.powerhouseinstitute.org/careers";
  const anchors = [
    a("Careers", careers),
    a("Program Coordinator", "https://recruiting.paylocity.com/Recruiting/Jobs/Details/111"),
    a("Data Analyst", "https://recruiting.paylocity.com/Recruiting/Jobs/Details/222"),
    a("Data Analyst", "https://www.linkedin.com/jobs/view/333")
  ];
  assert.deepEqual(pickPostingUrl(careers, anchors, "Data Analyst"), {
    url: "https://recruiting.paylocity.com/Recruiting/Jobs/Details/222",
    text: "Data Analyst",
    score: 1
  });
  assert.equal(pickPostingUrl(careers, anchors, "Grant Writer"), null);
  assert.equal(pickPostingUrl(careers, [a("Data Analyst", "https://www.linkedin.com/jobs/view/333")], "Data Analyst"), null);
  const tie = pickPostingUrl(
    careers,
    [a("Data Analyst", "https://acme.com/jobs/1"), a("Data Analyst", "https://acme.com/jobs/2")],
    "Data Analyst"
  );
  assert.equal(tie?.ambiguous, true);
});

test("LinkedIn refusal and hop budget", () => {
  assert.equal(isLinkedInHost("https://www.linkedin.com/company/acme"), true);
  assert.equal(isLinkedInHost("https://lnkd.in/abc"), true);
  assert.deepEqual(routeHopAllowed("https://www.linkedin.com/jobs/view/1", 0), { ok: false, why: "linkedin" });
  assert.deepEqual(routeHopAllowed("https://acme.com/careers", MAX_ROUTE_HOPS), { ok: false, why: "hops" });
  assert.deepEqual(routeHopAllowed("mailto:jobs@acme.com", 0), { ok: false, why: "url" });
  assert.deepEqual(routeHopAllowed("https://acme.com/careers", 1), { ok: true });
});

test("failure messages name the step", () => {
  assert.match(routeFailureDetail("website"), /company page reached, no employer website link/);
  assert.match(routeFailureDetail("careers", { host: "acme.com" }), /employer site reached \(acme\.com\), no careers/);
  assert.equal(
    routeFailureDetail("posting", { title: "Data Analyst" }),
    "Himalayas: employer careers page reached, no posting matching 'Data Analyst' — pick it by hand"
  );
  assert.match(routeFailureDetail("linkedin"), /LinkedIn/);
  assert.match(routeFailureDetail("hops", { title: "X" }), new RegExp(`more than ${MAX_ROUTE_HOPS} hops`));
});
