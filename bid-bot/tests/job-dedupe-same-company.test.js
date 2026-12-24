import assert from "node:assert/strict";
import test from "node:test";
import { findAppliedSameCompany, findCoveringJob, isPlaceholderCompany } from "../job-dedupe.js";

const queue = [
  { csvRow: 10, company: "Acme Corp.", title: "Salesforce Developer", applied: true },
  { csvRow: 11, company: "ACME, Inc", title: "Salesforce Architect", status: "pending" },
  { csvRow: 12, company: "Company", title: "Data Engineer", applied: true },
  { csvRow: 13, company: "Company", title: "Platform Engineer", status: "pending" },
  { csvRow: 14, company: "Confidential", title: "Data Engineer", applied: true },
  { csvRow: 15, company: "N/A", title: "QA Engineer", applied: true },
  { csvRow: 16, company: "Globex", title: "Salesforce Admin", status: "pending" },
  { csvRow: 17, company: "Globex LLC", title: "Salesforce Consultant", status: "pending" }
];

test("same company, other title: skipped against the Applied row", () => {
  const hit = findAppliedSameCompany(queue[1], queue, { excludeCsvRow: 11 });
  assert.equal(hit?.row.csvRow, 10);
  assert.equal(hit.reason, "already applied Acme Corp. (row 10, other title)");
});

test("placeholder / blank employers never match", () => {
  for (const name of ["", "Company", "Confidential", "Unknown", "N/A", "Company, Inc.", "  "]) {
    assert.equal(isPlaceholderCompany(name), true, name);
  }
  assert.equal(isPlaceholderCompany("Acme"), false);
  assert.equal(findAppliedSameCompany(queue[3], queue, { excludeCsvRow: 13 }), null);
  assert.equal(
    findAppliedSameCompany({ csvRow: 99, company: "Confidential", title: "X" }, queue, { excludeCsvRow: 99 }),
    null
  );
  assert.equal(findAppliedSameCompany({ csvRow: 99, company: "", title: "X" }, queue), null);
});

test("pending rows at one company: none skipped until one is Applied, then the others are", () => {
  assert.equal(findAppliedSameCompany(queue[6], queue, { excludeCsvRow: 16 }), null);
  const after = queue.map((j) => (j.csvRow === 16 ? { ...j, applied: true } : j));
  const hit = findAppliedSameCompany(after[7], after, { excludeCsvRow: 17 });
  assert.equal(hit?.row.csvRow, 16);
  assert.match(hit.reason, /already applied Globex \(row 16, other title\)/);
  // The applied row itself is never covered by itself.
  assert.equal(findAppliedSameCompany(after[6], after, { excludeCsvRow: 16 }), null);
});

test("belongs filter limits matches (other person's / inactive rows)", () => {
  assert.equal(
    findAppliedSameCompany(queue[1], queue, { excludeCsvRow: 11, belongs: (j) => j.csvRow !== 10 }),
    null
  );
});

test("setting off = old behaviour: findCoveringJob still needs a matching title", () => {
  // Without the opt-in the batch only uses findCoveringJob: other title at the same employer is not covered.
  assert.equal(findCoveringJob(queue[1], queue, { excludeCsvRow: 11 }), null);
  const repost = { csvRow: 20, company: "Acme", title: "Salesforce Developer" };
  assert.match(findCoveringJob(repost, queue, { excludeCsvRow: 20 }).reason, /same employer and title as applied row 10/);
});
