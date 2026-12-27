/** Bot-check sites: one tab per site, its jobs wait, other sites continue. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  isCheckDetail, isCheckTitle, isOnBlockedSite, refreshBlockedSites, releaseCheckRows, forgetClosedSites,
  siteHost, waitingBySite, withBlockedSite, PHONE_CHECK_DETAIL
} from "../site-check.js";

const WALL = 'CAPTCHA / bot protection: the site shows a bot-check page ("Just a moment..."). Solve it in this tab, then retry.';
const job = (csvRow, host, extra = {}) => ({ csvRow, status: "pending", jdLink: `https://www.${host}/job/${csvRow}`, ...extra });

function fakeChrome(tabs, sites) {
  const store = { blocked_sites: sites };
  globalThis.chrome = {
    tabs: { get: async (id) => { if (!tabs[id]) throw new Error("No tab"); return tabs[id]; } },
    storage: { local: { get: async (k) => ({ [k]: store[k] }), set: async (o) => { Object.assign(store, o); } } }
  };
  return store;
}

test("only a real check page counts", () => {
  assert.equal(isCheckTitle("Just a moment..."), true);
  assert.equal(isCheckTitle("Attention Required! | Cloudflare"), true);
  assert.equal(isCheckTitle("Security Engineer at Acme"), false);
  assert.equal(isCheckDetail(WALL), true);
  assert.equal(isCheckDetail(`10 unfinished forms are already waiting for you. ${WALL}`), true);
  assert.equal(isCheckDetail("A CAPTCHA is on the page. Solve it, then retry."), false);
});

test("a site that wants the phone verified is parked until its tab no longer asks", async () => {
  assert.equal(isCheckDetail(PHONE_CHECK_DETAIL), true);
  const store = fakeChrome({ 1: { status: "complete", title: "Staff Engineer - Acme | Built In", url: "https://builtin.test/job/1" } }, { "builtin.test": { tabId: 1, csvRow: 1, at: 1 } });
  let asks = true;
  globalThis.chrome.scripting = { executeScript: async () => [{ result: asks }] };
  assert.deepEqual((await refreshBlockedSites()).passed, []);
  assert.deepEqual(Object.keys(store.blocked_sites), ["builtin.test"]);
  asks = false;
  assert.deepEqual((await refreshBlockedSites()).passed, ["builtin.test"]);
  delete globalThis.chrome;
});

test("jobs of a parked site wait, others do not, and the first tab stays the site's tab", () => {
  let sites = withBlockedSite({}, "jobs.test", { tabId: 7, csvRow: 1 }, 5);
  sites = withBlockedSite(sites, "jobs.test", { tabId: 8, csvRow: 2 }, 6);
  assert.deepEqual(sites, { "jobs.test": { tabId: 7, csvRow: 1, at: 5 } });
  assert.equal(siteHost("https://www.Jobs.test/x"), "jobs.test");
  assert.equal(isOnBlockedSite(sites, job(1, "jobs.test")), true);
  assert.equal(isOnBlockedSite(sites, job(2, "other.test")), false);
  const queue = [job(1, "jobs.test"), job(2, "jobs.test", { status: "done", applied: true }), job(3, "jobs.test"), job(4, "other.test")];
  assert.deepEqual(waitingBySite(queue, sites), { "jobs.test": 2 });
});

test("rows an older version set aside for a check are untried again; other set-aside rows are kept", () => {
  const old = job(1, "jobs.test", { status: "done", setAside: true, applyAttempts: 3, applyAttempted: true, error: WALL });
  const form = job(2, "x.test", { status: "done", setAside: true, applyAttempts: 1, error: "A required answer is missing" });
  const done = job(3, "x.test", { status: "done", applied: true, error: WALL });
  const [a, b, c] = releaseCheckRows([old, form, done]);
  assert.deepEqual([a.setAside, a.applyAttempts, a.applyAttempted, a.error], [false, 0, false, ""]);
  assert.equal(b, form);
  assert.equal(c, done);
});

test("a site opens again only when its tab got past the check", async () => {
  const sites = { "a.test": { tabId: 1 }, "b.test": { tabId: 2 }, "c.test": { tabId: 3 }, "d.test": { tabId: 4 } };
  const store = fakeChrome({
    1: { status: "complete", title: "Engineer at Acme", url: "https://www.a.test/job" },
    2: { status: "complete", title: "Just a moment...", url: "https://b.test/job" },
    3: { status: "complete", title: "New page", url: "https://elsewhere.test/" }
  }, sites);
  const out = await refreshBlockedSites();
  assert.deepEqual(out.passed, ["a.test"]);
  assert.deepEqual(out.tabs, [1]);
  assert.deepEqual(Object.keys(store.blocked_sites), ["b.test", "c.test", "d.test"]);
  await forgetClosedSites();
  assert.deepEqual(Object.keys(store.blocked_sites), ["b.test", "c.test"]);
  delete globalThis.chrome;
});

test("wiring: checked before any document is written, and never counted as a waiting form", () => {
  const bg = readFileSync(new URL("../background.js", import.meta.url), "utf8");
  assert.equal(bg.match(/if \(inactiveProbe\?\.siteBlocked\) throw siteBlockedError/g).length, 2);
  assert.ok(bg.indexOf("if (isCheckDetail(applyResult?.detail))") < bg.indexOf("const waiting = openSetAsideCount("));
  const fill = readFileSync(new URL("../content/autofill.js", import.meta.url), "utf8");
  assert.match(fill, /mapped === "smsConsent" && String\(el\?\.type \|\| ""\)\.toLowerCase\(\) === "tel"/);
});
