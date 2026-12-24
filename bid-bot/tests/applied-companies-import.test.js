/* Manual import into the applied-company history (2026-12-02): applications confirmed only by an
 * Outlook receipt (Intermountain Health via jcl@imail.org, Humana via myworkday.com) never had an
 * Applied row, so the same-company skip did not catch their reposts. */
import test from "node:test";
import assert from "node:assert/strict";
import {
  parseCompanyList,
  importManualCompanies,
  removeManualCompany,
  appliedHistorySummary,
  addAppliedCompanies,
  findAppliedCompanyInHistory,
  MANUAL_HISTORY_SRC
} from "../job-dedupe.js";

test("parseCompanyList: lines, commas, semicolons, bullets; legal suffix stays with its name", () => {
  assert.deepEqual(parseCompanyList("Intermountain Health\nHumana, Acme, Inc.; Globex LLC"), [
    "Intermountain Health",
    "Humana",
    "Acme, Inc.",
    "Globex LLC"
  ]);
  assert.deepEqual(parseCompanyList("- Humana\n* Peraton\n1. DaVita\n2) Veeam\n• Kiva.org\n\n  ,  "), [
    "Humana",
    "Peraton",
    "DaVita",
    "Veeam",
    "Kiva.org"
  ]);
});

test("parseCompanyList: the same employer twice is kept once (same history key)", () => {
  assert.deepEqual(parseCompanyList("Humana\nHUMANA Inc.\nhumana.com\nSaltbox Mgmt\nSaltbox Management"), [
    "Humana",
    "Saltbox Mgmt"
  ]);
  assert.deepEqual(parseCompanyList(""), []);
  assert.deepEqual(parseCompanyList(null), []);
});

test("importManualCompanies: new names added with src manual + date, existing kept, no duplicates", () => {
  const at = "2026-12-02T10:00:00.000Z";
  const existing = addAppliedCompanies({}, [{ company: "Peraton", link: "careers.peraton.com/jobs/1" }], {
    at: "2026-12-01T12:00:00Z",
    src: "sheet"
  }).map;
  const res = importManualCompanies(existing, "Intermountain Health\nHumana Inc.\nPERATON, Inc.\nCompany\nConfidential", { at });
  assert.deepEqual(res.added, ["Intermountain Health", "Humana Inc."]);
  assert.deepEqual(res.already, ["PERATON, Inc."]);
  assert.deepEqual(res.invalid, ["Company", "Confidential"]);
  assert.deepEqual(res.map.peraton, existing.peraton, "existing entry untouched");
  assert.deepEqual(res.map.intermountainhealth, { name: "Intermountain Health", at, src: MANUAL_HISTORY_SRC, link: "" });
  assert.equal(res.map.humana.src, "manual");
  assert.equal(Object.keys(res.map).length, 3);
  assert.equal(Object.keys(existing).length, 1, "input map not changed");

  const again = importManualCompanies(res.map, "humana\nIntermountain Health", { at });
  assert.deepEqual(again.added, []);
  assert.deepEqual(again.already, ["humana", "Intermountain Health"]);
  assert.equal(again.map, res.map, "nothing new → same map object (no write)");
});

test("importManualCompanies: old-style stored keys (with spaces) count as already listed", () => {
  const stored = { "growth acceleration partners": { name: "Growth Acceleration Partners", at: "", src: "queue", link: "" } };
  const res = importManualCompanies(stored, "Growth Acceleration Partners, LLC");
  assert.deepEqual(res.added, []);
  assert.equal(res.already.length, 1);
});

test("manual entries are found by the same-company check like any other entry", () => {
  const { map } = importManualCompanies({}, "Intermountain Health, Humana", { at: "2026-12-02T10:00:00Z" });
  assert.ok(findAppliedCompanyInHistory({ company: "Intermountain Health" }, map));
  assert.ok(findAppliedCompanyInHistory({ company: "Humana Inc." }, map));
  // Leading-words variant of a recorded employer = same employer (2026-12-03).
  assert.ok(findAppliedCompanyInHistory({ company: "Humana Military" }, map));
  assert.equal(findAppliedCompanyInHistory({ company: "Humana Staffing" }, map), null);
  // A later Applied row at a manual employer just adds its link; the entry stays manual.
  const later = addAppliedCompanies(map, [{ company: "Humana", link: "humana.wd5.myworkdayjobs.com/x" }], { src: "mark" });
  assert.equal(later.added, 0);
  assert.equal(later.map.humana.src, "manual");
  assert.deepEqual(later.map.humana.links, ["humana.wd5.myworkdayjobs.com/x"]);
});

test("removeManualCompany: removes manual entries only", () => {
  const base = addAppliedCompanies({}, ["Peraton"], { src: "sheet" }).map;
  const { map } = importManualCompanies(base, "Humana", { at: "2026-12-02T10:00:00Z" });
  const gone = removeManualCompany(map, "humana");
  assert.equal(gone.removed, "Humana");
  assert.equal(Object.hasOwn(gone.map, "humana"), false);
  assert.ok(gone.map.peraton);
  assert.ok(map.humana, "input map not changed");
  const byName = removeManualCompany(map, "Humana Inc.");
  assert.equal(byName.removed, "Humana");
  const keep = removeManualCompany(map, "peraton");
  assert.equal(keep.removed, "");
  assert.equal(keep.map, map);
  assert.equal(removeManualCompany(map, "").removed, "");
});

test("appliedHistorySummary: total count and manual entries newest first", () => {
  let map = addAppliedCompanies({}, ["Peraton", "DaVita"], { src: "sheet" }).map;
  map = importManualCompanies(map, "Humana", { at: "2026-12-01T09:00:00Z" }).map;
  map = importManualCompanies(map, "Intermountain Health", { at: "2026-12-02T09:00:00Z" }).map;
  const s = appliedHistorySummary(map);
  assert.equal(s.total, 4);
  assert.deepEqual(
    s.manual.map((m) => m.name),
    ["Intermountain Health", "Humana"]
  );
  assert.deepEqual(appliedHistorySummary(null), { total: 0, manual: [] });
});
