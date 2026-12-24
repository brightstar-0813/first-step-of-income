// Title rules of each capture track (pure functions in tracks/<id>.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { TRACKS } from "../src/track.js";

const CASES = {
  sf: {
    keep: ["Senior Salesforce Developer", "Salesforce Administrator", "Health Cloud Consultant"],
    drop: ["Software Engineer", "Account Executive"],
  },
  fs: {
    keep: ["Full Stack Engineer", "Full Stack AI Engineer", "AI Full Stack Developer", "MERN Developer"],
    drop: ["Account Executive", "Technical Recruiter"],
  },
  de: {
    keep: ["Senior Data Engineer", "Senior Analytics Engineer", "Spark Engineer", "Lakehouse Engineer",
      "Data Engineering Manager", "Databricks Engineer"],
    drop: ["Software Engineer", "Data Scientist", "Data Analyst"],
  },
  ai: {
    keep: ["Senior Machine Learning Engineer", "AI Engineer", "LLM Engineer"],
    drop: ["Account Executive", "Payroll Specialist"],
  },
};

for (const [id, c] of Object.entries(CASES)) {
  test(`${id}: keeps on-track titles`, () => {
    const t = TRACKS[id];
    for (const title of c.keep) assert.equal(t.matchesTrackTitle(title, ""), true, title);
  });
  test(`${id}: drops off-track titles`, () => {
    const t = TRACKS[id];
    for (const title of c.drop) assert.equal(t.matchesTrackTitle(title, ""), false, title);
  });
}

test("every track has the fields the engine reads", () => {
  for (const [id, t] of Object.entries(TRACKS)) {
    assert.equal(t.id, id);
    for (const k of ["label", "filePrefix", "jobsSheetName"]) assert.ok(t[k], `${id}.${k}`);
    assert.ok(t.slugPattern instanceof RegExp, `${id}.slugPattern`);
    assert.ok(Array.isArray(t.defaults.searchQueries) && t.defaults.searchQueries.length, `${id} queries`);
  }
});

test("fs keeps generic SWE only with a full-stack JD", () => {
  const t = TRACKS.fs;
  assert.equal(t.matchesTrackTitle("Software Engineer", "Build React frontends and Node.js backend APIs."), true);
  assert.equal(t.matchesTrackTitle("Software Engineer", "Write Go microservices."), false);
});

test("sf blocks Salesforce itself as employer", () => {
  assert.ok(TRACKS.sf.blockedEmployerReason("Salesforce"));
  assert.ok(!TRACKS.sf.blockedEmployerReason("Acme Consulting"));
});
