import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { jobBoardFromUrl, pickBoardApplyUrl, isLinkedInUrl, boardHopHandoff } from "../job-board-apply.js";

// Fixture HTML → the anchor list content/autofill.js `listApplyAnchors` hands the runner
// (apply-labelled <a href> only; href-less buttons never become anchors).
function anchorsFromHtml(html, pageUrl) {
  const out = [];
  const re = /<(a|button)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = re.exec(html))) {
    if (m[1].toLowerCase() !== "a") continue;
    const href = /\bhref="([^"]*)"/i.exec(m[2])?.[1];
    if (href == null) continue;
    const text = m[3].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    if (!/apply/i.test(text)) continue;
    out.push({ text, href: new URL(href, pageUrl).toString(), visible: true });
  }
  return out;
}

const STD = "https://www.skipthedrive.com/job/salesforce-developer-everway/";

test("job boards are recognised by host", () => {
  assert.equal(jobBoardFromUrl(STD)?.id, "skipthedrive");
  assert.equal(jobBoardFromUrl("https://www.simplyhired.com/job/abc123")?.id, "simplyhired");
  assert.equal(jobBoardFromUrl("https://builtin.com/job/sf-dev/123")?.id, "builtin");
  assert.equal(jobBoardFromUrl("https://www.builtinnyc.com/job/x")?.id, undefined);
  assert.equal(jobBoardFromUrl("https://jobicy.com/my-profile#general")?.id, "jobicy");
  assert.equal(jobBoardFromUrl("https://job-boards.greenhouse.io/everway/jobs/1"), null);
  assert.equal(jobBoardFromUrl("not a url"), null);
});

test("Jobicy: its own pages are never followed or filled as an application", () => {
  const page = "https://jobicy.com/jobs/12-dev";
  const html = `<a href="/my-profile">Apply with your profile</a><button>Apply Now</button>`;
  assert.equal(pickBoardApplyUrl(page, anchorsFromHtml(html, page)), null);
  const runner = readFileSync(new URL("../autofill-runner.js", import.meta.url), "utf8");
  const stop = runner.indexOf('board.id === "jobicy"');
  assert.ok(stop > 0 && stop < runner.indexOf("let probe = await getApplyActionFromTab(currentTabId)", stop));
});

test("SkipTheDrive: Apply for this position → employer Greenhouse URL", () => {
  const html = `
    <button class="apply-btn">Apply</button>
    <a class="share" href="https://twitter.com/share?u=x">Share</a>
    <a target="_blank" href="https://job-boards.greenhouse.io/everway/jobs/4719864006">Apply for this position</a>
    <button>Apply</button>`;
  assert.deepEqual(pickBoardApplyUrl(STD, anchorsFromHtml(html, STD)), {
    url: "https://job-boards.greenhouse.io/everway/jobs/4719864006",
    via: "external"
  });
});

test("only href-less Apply buttons → null", () => {
  const html = `<button>Apply</button><div role="button">Apply now</div><a>Apply</a>`;
  assert.equal(pickBoardApplyUrl(STD, anchorsFromHtml(html, STD)), null);
  // An <a> with an empty href is treated the same.
  assert.equal(pickBoardApplyUrl(STD, [{ text: "Apply", href: "" }]), null);
});

test("LinkedIn target is rejected (blocked, never followed)", () => {
  const anchors = [{ text: "Apply for this position", href: "https://www.linkedin.com/jobs/view/123456" }];
  assert.deepEqual(pickBoardApplyUrl(STD, anchors), {
    blocked: "linkedin",
    url: "https://www.linkedin.com/jobs/view/123456"
  });
  assert.equal(isLinkedInUrl("https://lnkd.in/abc"), true);
  // A real employer link wins over a LinkedIn one on the same page.
  assert.equal(
    pickBoardApplyUrl(STD, [...anchors, { text: "Apply", href: "https://jobs.lever.co/acme/1" }])?.url,
    "https://jobs.lever.co/acme/1"
  );
});

test("same-host and Indeed links are rejected", () => {
  assert.equal(
    pickBoardApplyUrl(STD, [
      { text: "Apply", href: "https://www.skipthedrive.com/login?apply=1" },
      { text: "Apply", href: "/apply/123" }
    ]),
    null
  );
  const sh = "https://www.simplyhired.com/job/abc123";
  assert.equal(
    pickBoardApplyUrl(sh, [
      { text: "Apply Now", href: "https://www.simplyhired.com/out?r=abc" },
      { text: "Apply on company site", href: "https://www.indeed.com/viewjob?jk=1" }
    ]),
    null
  );
  assert.equal(
    pickBoardApplyUrl(sh, [{ text: "Apply on company site", href: "https://acme.bamboohr.com/careers/12" }])?.url,
    "https://acme.bamboohr.com/careers/12"
  );
});

test("Built In: external link first, else the ApplyRedirect hop", () => {
  const bi = "https://builtin.com/job/salesforce-developer/4100001";
  assert.deepEqual(
    pickBoardApplyUrl(bi, [{ text: "Apply", href: "https://builtin.com/job/salesforce-developer/4100001?handler=ApplyRedirect" }]),
    { url: "https://builtin.com/job/salesforce-developer/4100001?handler=ApplyRedirect", via: "redirect" }
  );
  assert.equal(
    pickBoardApplyUrl(bi, [
      { text: "Apply", href: "https://builtin.com/job/x/1?handler=ApplyRedirect" },
      { text: "Apply", href: "https://acme.wd5.myworkdayjobs.com/en-US/careers/job/X_R1" }
    ])?.via,
    "external"
  );
  // Other same-host Built In links are never followed.
  assert.equal(pickBoardApplyUrl(bi, [{ text: "Apply", href: "https://builtin.com/auth/login" }]), null);
});

test("non-apply labels, non-http and non-board pages are ignored", () => {
  assert.equal(
    pickBoardApplyUrl(STD, [
      { text: "Easy Apply", href: "https://acme.com/a" },
      { text: "Save job", href: "https://acme.com/b" },
      { text: "Sign in to apply", href: "https://acme.com/c" },
      { text: "Apply", href: "mailto:jobs@acme.com" },
      { text: "Apply", href: "javascript:void(0)" }
    ]),
    null
  );
  assert.equal(pickBoardApplyUrl("https://jobs.lever.co/acme/1", [{ text: "Apply", href: "https://x.io/a" }]), null);
  // Visible anchors win over hidden ones.
  assert.equal(
    pickBoardApplyUrl(STD, [
      { text: "Apply", href: "https://hidden.example/a", visible: false },
      { text: "Apply", href: "https://shown.example/a", visible: true }
    ])?.url,
    "https://shown.example/a"
  );
});

test("board hop hand-off: landed URL → the adapter flow that takes over (#89)", () => {
  // Built In → Workday job POSTING (Apply / Sign In / Introduce Yourself, no form yet):
  // the normal Workday flow (Apply entry → Start Your Application) runs, not a generic fill.
  assert.deepEqual(
    boardHopHandoff(
      "https://vibrant.wd5.myworkdayjobs.com/VEH_EXTERNAL_CAREER_SITE/job/Remote-USA/Salesforce-Architect_JR100309-1"
    ),
    { site: "workday", label: "Workday" }
  );
  assert.equal(
    boardHopHandoff("https://acme.wd1.myworkdayjobs.com/en-US/Careers/job/Remote/Dev_R123/apply")?.site,
    "workday"
  );
  assert.deepEqual(boardHopHandoff("https://job-boards.greenhouse.io/everway/jobs/4719864006"), {
    site: "greenhouse",
    label: "Greenhouse"
  });
  assert.equal(boardHopHandoff("https://boards.greenhouse.io/acme/jobs/123?gh_jid=123")?.site, "greenhouse");
  assert.equal(boardHopHandoff("https://jobs.lever.co/acme/0a1b2c3d-1111-2222-3333-444455556666")?.site, "lever");
  assert.equal(boardHopHandoff("https://jobs.ashbyhq.com/acme/0a1b2c3d-1111-2222-3333-444455556666")?.site, "ashby");
});

test("board hop hand-off: no adapter / aggregator / LinkedIn / board → generic flow as today", () => {
  assert.equal(boardHopHandoff("https://careers.everway.com/jobs/123/apply"), null);
  assert.equal(boardHopHandoff("https://recruiting.paylocity.com/Recruiting/Jobs/Details/123"), null);
  assert.equal(boardHopHandoff("https://jobgether.com/offer/abc-salesforce-architect"), null);
  assert.equal(boardHopHandoff("https://www.linkedin.com/jobs/view/123"), null);
  assert.equal(boardHopHandoff("https://builtin.com/job/sf-architect/123?handler=ApplyRedirect"), null);
  assert.equal(boardHopHandoff("https://www.dice.com/job-detail/0a1b2c3d-1111-2222-3333-444455556666"), null);
  assert.equal(boardHopHandoff("not a url"), null);
  assert.equal(boardHopHandoff(""), null);
});
