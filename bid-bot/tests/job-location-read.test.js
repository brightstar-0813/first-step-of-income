import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";
import {
  classifyLocationLine,
  detectNonUsEmployerPage,
  mergeJobLocationFrames,
  nonUsEmployerPageReason,
  shouldCheckEmployerLocation
} from "../job-prefilter.js";

// 2026-11-29: boards labelled these "Remote"; the employer page after the hop said otherwise and
// the bot filled both up to Submit. #82 Everway (Greenhouse) "Remote- UK"; #128 Instacart
// (Greenhouse embedded on instacart.careers) "Canada - Remote (ON, AB, BC, or NS Only)".

const INSTACART_TEXT = [
  "Senior Software Engineer, Fintech",
  "Canada - Remote (ON, AB, BC, or NS Only)",
  "Apply for this job",
  "Are you legally entitled to work in Canada?",
  "Voluntary Self ID Questionnaire (Canada)"
].join("\n");

test("Everway Greenhouse 'Remote- UK' → non-US", () => {
  const page = { locations: ["Remote- UK"], title: "Senior Engineer", text: "Do you have the right to work in the UK?" };
  assert.equal(detectNonUsEmployerPage(page), 'location "Remote- UK"');
  assert.equal(nonUsEmployerPageReason(page), 'non-US: location "Remote- UK"');
});

test("Instacart Canada provinces → non-US (location line and form text alone)", () => {
  assert.match(
    detectNonUsEmployerPage({ locations: ["Canada - Remote (ON, AB, BC, or NS Only)"], text: INSTACART_TEXT }),
    /^location "Canada - Remote/
  );
  // No location line read (iframe late): the form wording still decides.
  assert.equal(
    detectNonUsEmployerPage({ locations: [], text: "Are you legally entitled to work in Canada?" }),
    '"legally entitled to work in Canada"'
  );
  assert.match(
    detectNonUsEmployerPage({ text: "Voluntary Self ID Questionnaire (Canada)" }),
    /Self ID Questionnaire \(Canada\)/
  );
});

test("US locations keep the row", () => {
  for (const loc of [
    "Remote - United States",
    "Remote, US",
    "US or Canada",
    "Remote (USA)",
    "Reston, VA",
    "Virginia",
    "New Mexico",
    "Indianapolis, IN",
    "US-VA-Vienna",
    "Remote - North America",
    "Anywhere"
  ]) {
    assert.equal(classifyLocationLine(loc), "us", loc);
    assert.equal(detectNonUsEmployerPage({ locations: [loc], text: INSTACART_TEXT }), "", loc);
  }
});

test("mixed / unclear text keeps the row", () => {
  assert.equal(detectNonUsEmployerPage({ locations: ["Remote"] }), "");
  assert.equal(detectNonUsEmployerPage({ locations: ["Hybrid"], text: "Join us. Pay: $150,000" }), "");
  // One location US, another Canada → keep.
  assert.equal(detectNonUsEmployerPage({ locations: ["Toronto, Canada", "New York, NY"] }), "");
  // Form asks both US and Canada work rights → keep.
  assert.equal(
    detectNonUsEmployerPage({
      locations: ["Remote"],
      text: "Are you authorized to work in the United States?\nAre you legally entitled to work in Canada?"
    }),
    ""
  );
  // Second (Canadian) pay range next to a USD one → keep.
  assert.equal(
    detectNonUsEmployerPage({
      locations: ["Remote"],
      text: "US base salary range: $150,000 - $180,000 USD\nCanada base salary range: CAD 140,000 - 170,000"
    }),
    ""
  );
  assert.equal(detectNonUsEmployerPage({}), "");
});

test("other non-US regions and currency fields", () => {
  for (const loc of ["Bengaluru, India", "Remote - LATAM", "Remote (Philippines)", "London", "Remote - EMEA", "Mexico City"]) {
    assert.equal(classifyLocationLine(loc), "non_us", loc);
  }
  assert.match(detectNonUsEmployerPage({ locations: ["Remote"], text: "Expected salary (GBP)" }), /^salary in GBP/);
  assert.match(detectNonUsEmployerPage({ locations: [], text: "Salary: €60,000 - €70,000" }), /^salary in €/);
});

test("check runs on employer pages, not on boards / aggregators", () => {
  assert.equal(shouldCheckEmployerLocation("https://job-boards.greenhouse.io/everway/jobs/123"), true);
  assert.equal(shouldCheckEmployerLocation("https://instacart.careers/job/?gh_jid=7"), true);
  assert.equal(shouldCheckEmployerLocation("https://acme.wd5.myworkdayjobs.com/en-US/x/job/1"), true);
  for (const u of [
    "https://builtin.com/job/x/1",
    "https://www.simplyhired.com/job/abc",
    "https://himalayas.app/companies/x/jobs/y",
    "https://jobgether.com/offer/1",
    "https://www.linkedin.com/jobs/view/1",
    "https://www.dice.com/job-detail/1",
    "https://smartapply.indeed.com/beta/indeedapply/form",
    "not a url"
  ]) {
    assert.equal(shouldCheckEmployerLocation(u), false, u);
  }
});

test("frame answers merge (embedded Greenhouse iframe + careers page)", () => {
  const page = mergeJobLocationFrames([
    { frameId: 0, ok: true, locations: [], title: "Instacart Careers", text: "Instacart careers" },
    { frameId: 3, ok: true, locations: ["Canada - Remote (ON, AB, BC, or NS Only)"], title: "", text: INSTACART_TEXT },
    { frameId: 4, ok: false }
  ]);
  assert.deepEqual(page.locations, ["Canada - Remote (ON, AB, BC, or NS Only)"]);
  assert.equal(page.title, "Instacart Careers");
  assert.match(nonUsEmployerPageReason(page), /^non-US: location "Canada - Remote/);
});

// ---- content/autofill.js readJobLocation on a tiny fake DOM ------------------------------

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");
const m = /\/\/ @pure-begin job-location-read[^\n]*\n([\s\S]*?)\/\/ @pure-end job-location-read/.exec(src);
assert.ok(m, "job-location-read block not found in content/autofill.js");
const sandbox = {};
vm.runInNewContext(`${m[1]}\nthis.readJobLocation = readJobLocation;`, sandbox);
const { readJobLocation } = sandbox;

function el(text, { inForm = false, hasInput = false, next = null } = {}) {
  return {
    textContent: text,
    innerText: text,
    nextElementSibling: next,
    closest: (sel) => (inForm && /form/.test(sel) ? {} : null),
    querySelector: () => (hasInput ? {} : null)
  };
}

function fakeDoc({ bySelector = {}, h1 = "", title = "", body = "", iframes = [] } = {}) {
  return {
    title,
    body: { innerText: body },
    querySelector: (sel) => (sel === "h1" && h1 ? el(h1) : null),
    querySelectorAll: (sel) => (sel === "iframe" ? iframes : bySelector[sel] || [])
  };
}

test("readJobLocation: Greenhouse header location, skips form fields", () => {
  const doc = fakeDoc({
    bySelector: {
      ".location": [el("Remote- UK")],
      "[class*='location' i]": [el("Location (City)", { inForm: true }), el("Where?", { hasInput: true })]
    },
    h1: "Senior Software Engineer",
    title: "Job Application for Senior Software Engineer at Everway",
    body: "Senior Software Engineer\nRemote- UK\nApply"
  });
  const out = readJobLocation(doc);
  assert.deepEqual(Array.from(out.locations), ["Remote- UK"]);
  assert.match(out.title, /Senior Software Engineer \| Job Application/);
  assert.equal(nonUsEmployerPageReason(out), 'non-US: location "Remote- UK"');
});

test("readJobLocation: same-origin Greenhouse embed iframe, cross-origin frame ignored", () => {
  const inner = fakeDoc({
    bySelector: { ".job__location": [el("Canada - Remote (ON, AB, BC, or NS Only)")] },
    body: INSTACART_TEXT
  });
  const crossOrigin = {
    get contentDocument() {
      throw new Error("SecurityError");
    }
  };
  const top = fakeDoc({ title: "Instacart Careers", body: "Careers at Instacart", iframes: [{ contentDocument: inner }, crossOrigin] });
  const out = readJobLocation(top);
  assert.deepEqual(Array.from(out.locations), ["Canada - Remote (ON, AB, BC, or NS Only)"]);
  assert.match(out.text, /entitled to work in Canada/);
  assert.match(nonUsEmployerPageReason(out), /^non-US: location "Canada - Remote/);
});

test("readJobLocation: Workday locations + Ashby 'Location' heading, 'Location:' prefix stripped", () => {
  const value = el("Remote - United States");
  const doc = fakeDoc({
    bySelector: {
      "[data-automation-id='locations']": [el("locations\nUS-VA-Reston")],
      "h2, h3, h4, h5, dt, strong, b": [el("Location", { next: value })]
    }
  });
  const out = readJobLocation(doc);
  assert.deepEqual(Array.from(out.locations), ["US-VA-Reston", "Remote - United States"]);
  assert.equal(nonUsEmployerPageReason(out), "");
});
