/** Pre-check: Workday "Remote - <State>" for another state is skipped (Q76, user 12-05). */
import assert from "node:assert/strict";
import test from "node:test";

import { detectWorkdayRemoteStates, prefilterJob } from "../job-prefilter.js";

const WD = "https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote---Texas/Engineer_R123";
const va = { candidateState: "VA" };

function job(locLine, extra = {}) {
  return {
    title: "Software Engineer",
    jdLink: WD,
    jdText: `Software Engineer\nlocations\n${locLine}\ntime type\nFull time\nposted on\nPosted Today\nWe build things.`,
    ...extra
  };
}

test("Remote - <other state> on Workday is a state-residency skip", () => {
  for (const line of ["Remote - Texas", "Texas - Remote", "Remote, Texas", "Remote - TX", "TX - Remote"]) {
    const v = prefilterJob(job(line), va);
    assert.equal(v.skip, true, line);
    assert.equal(v.code, "state_residency", line);
    assert.match(v.reason, /^requires TX residency \(Workday location "Remote - TX", candidate in VA\)$/, line);
  }
});

test("Remote - <the person's state> is kept", () => {
  assert.equal(prefilterJob(job("Remote - Virginia"), va).skip, false);
  assert.equal(prefilterJob(job("VA - Remote"), va).skip, false);
});

test("Remote - United States / US is never skipped", () => {
  for (const line of ["Remote - United States", "Remote - US", "Remote, USA", "United States - Remote", "Remote - U.S."]) {
    assert.equal(prefilterJob(job(line), va).skip, false, line);
  }
  // A US-wide line next to a state-locked one keeps the row.
  assert.equal(prefilterJob(job("Remote - Texas\nRemote - United States"), va).skip, false);
});

test("several state-locked lines: skip only when none is the person's state", () => {
  assert.equal(prefilterJob(job("Remote - Texas\nRemote - Virginia"), va).skip, false);
  const v = prefilterJob(job("Remote - Texas\nRemote - Ohio"), va);
  assert.equal(v.skip, true);
  assert.match(v.reason, /requires TX\/OH residency/);
});

test("only Workday links, only with a known person state, lower-case codes ignored", () => {
  assert.equal(prefilterJob(job("Remote - Texas", { jdLink: "https://boards.greenhouse.io/acme/jobs/1" }), va).skip, false);
  assert.equal(prefilterJob(job("Remote - Texas"), { candidateState: "" }).skip, false);
  assert.deepEqual(detectWorkdayRemoteStates({ jdLink: WD, jdText: "remote - in" }), []);
  assert.deepEqual(detectWorkdayRemoteStates({ jdLink: WD, location: "Remote - New York" }), ["NY"]);
  assert.deepEqual(detectWorkdayRemoteStates({ jdLink: WD, jdText: "Hybrid - Remote\nRemote" }), []);
});
