import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  EXPORT_FORMAT,
  makeExport,
  parseExport,
  guessBasedOn,
  exportFileName
} from "../person-export.js";
import {
  readPersonFolder,
  writePersonFolder,
  renderIndex,
  buildIndex,
  slugifyId
} from "../scripts/people-lib.js";

const person = {
  id: "jane-doe",
  label: "Jane Doe (SF)",
  name: "Jane Doe",
  email: "jane@example.com",
  roleTrack: "sf",
  password: "secret-should-not-leak",
  builtin: true,
  kind: "resume",
  masterResume: "Jane Doe\nSalesforce Engineer\n",
  promptTemplate: "",
  coverLetterPrompt: "COVER {JD}"
};

test("makeExport strips password / builtin / kind", () => {
  const data = makeExport(person, { basedOn: "jane-doe", now: new Date("2026-01-01T00:00:00Z") });
  assert.equal(data.format, EXPORT_FORMAT);
  assert.equal(data.basedOn, "jane-doe");
  assert.equal(data.person.password, undefined);
  assert.equal(data.person.builtin, undefined);
  assert.equal(data.person.kind, undefined);
  assert.ok(!JSON.stringify(data).includes("secret-should-not-leak"));
});

test("parseExport round-trips and rejects bad input", () => {
  const { person: p, basedOn } = parseExport(JSON.stringify(makeExport(person, { basedOn: "x" })));
  assert.equal(p.name, "Jane Doe");
  assert.equal(basedOn, "x");
  assert.equal(parseExport({ ...person }).person.password, undefined);
  assert.throws(() => parseExport("[]"), /Not a person/);
  assert.throws(() => parseExport({ format: EXPORT_FORMAT, version: 99, person }), /newer/);
  assert.throws(() => parseExport({ format: EXPORT_FORMAT, version: 1, person: { email: "a" } }), /no name/);
});

test("guessBasedOn finds the built-in for a custom copy", () => {
  const builtins = [
    { id: "jane-doe", name: "Jane Doe", roleTrack: "sf", builtin: true },
    { id: "jane-doe-de", name: "Jane Doe", roleTrack: "de", builtin: true }
  ];
  assert.equal(guessBasedOn(builtins[1], builtins), "jane-doe-de");
  assert.equal(guessBasedOn({ id: "custom_1", name: "jane doe", roleTrack: "de" }, builtins), "jane-doe-de");
  assert.equal(guessBasedOn({ id: "custom_2", name: "Someone Else" }, builtins), "");
  assert.equal(exportFileName({ label: "Jane Doe (SF)" }), "jane-doe-sf.person.json");
});

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bb-people-"));
}

test("person folder round-trip: shared cover ref vs own cover file, no password", () => {
  const dir = tmpDir();
  const shared = { "cover-letter": "COVER {JD}" };
  writePersonFolder(dir, person, shared);
  const json = JSON.parse(fs.readFileSync(path.join(dir, "jane-doe", "person.json"), "utf8"));
  assert.equal(json.coverLetter, "cover-letter");
  assert.equal(json.password, undefined);
  assert.equal(json.masterResume, undefined);
  assert.ok(!fs.existsSync(path.join(dir, "jane-doe", "cover-letter.md")));
  const back = readPersonFolder(path.join(dir, "jane-doe"), shared);
  assert.deepEqual(back.coverLetterPrompt, { ref: "cover-letter" });
  assert.equal(back.masterResume.trim(), person.masterResume.trim());

  writePersonFolder(dir, { ...person, coverLetterPrompt: "MY OWN {JD}", promptTemplate: "MINE {JD}" }, shared);
  const own = readPersonFolder(path.join(dir, "jane-doe"), shared);
  assert.equal(own.coverLetterPrompt, "MY OWN {JD}");
  assert.equal(own.promptTemplate, "MINE {JD}");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("prompt.md without {JD} and mismatched id are rejected", () => {
  const dir = tmpDir();
  writePersonFolder(dir, person, {});
  fs.writeFileSync(path.join(dir, "jane-doe", "prompt.md"), "no placeholder\n");
  assert.throws(() => readPersonFolder(path.join(dir, "jane-doe"), {}), /\{JD\}/);
  fs.rmSync(path.join(dir, "jane-doe", "prompt.md"));
  fs.writeFileSync(path.join(dir, "jane-doe", "person.json"), JSON.stringify({ id: "other" }));
  assert.throws(() => readPersonFolder(path.join(dir, "jane-doe"), {}), /must match/);
  assert.throws(() => writePersonFolder(dir, { ...person, id: "Bad Id" }, {}), /invalid person id/);
  assert.equal(slugifyId("Jane Doe (SF)"), "jane-doe-sf");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("buildIndex writes an importable people/index.js using shared prompts", async () => {
  const root = tmpDir();
  fs.mkdirSync(path.join(root, "prompts"));
  fs.writeFileSync(path.join(root, "prompts", "cover-letter.js"), 'export const PROMPT = "COVER {JD}";\n');
  const peopleDir = path.join(root, "people");
  fs.mkdirSync(peopleDir);
  writePersonFolder(peopleDir, person, { "cover-letter": "COVER {JD}" });
  fs.writeFileSync(path.join(peopleDir, "order.json"), '["jane-doe"]\n');
  const { count } = await buildIndex(root);
  assert.equal(count, 1);
  const src = fs.readFileSync(path.join(peopleDir, "index.js"), "utf8");
  assert.match(src, /GENERATED/);
  assert.ok(!src.includes("secret-should-not-leak"));
  const mod = await import(pathToFileURL(path.join(peopleDir, "index.js")).href);
  assert.equal(mod.default.length, 1);
  assert.equal(mod.default[0].coverLetterPrompt, "COVER {JD}");
  assert.equal(renderIndex([]).includes("export default ["), true);
  fs.rmSync(root, { recursive: true, force: true });
});

import {
  diffPersons,
  personHash,
  makeBundle,
  parseAny,
  missingFields,
  fieldList,
  bundleFileName
} from "../person-export.js";

test("diffPersons / personHash ignore CRLF, whitespace and empty containers", () => {
  const a = { ...person, masterResume: "Line\r\nTwo  ", requiredExperience: [], autofillExtras: {} };
  const b = { ...person, masterResume: "Line\nTwo", requiredExperience: undefined, autofillExtras: undefined };
  assert.deepEqual(diffPersons(a, b), []);
  assert.equal(personHash(a), personHash(b));
  const c = { ...b, phone: "555", autofillExtras: { x: 1 } };
  assert.deepEqual(diffPersons(b, c), ["phone", "autofillExtras"]);
  assert.notEqual(personHash(b), personHash(c));
  assert.match(personHash(c), /^[0-9a-f]{8}$/);
  assert.equal(fieldList(["masterResume", "hispanicLatino", "phone"]), "resume, Hispanic/Latino, phone");
  assert.equal(fieldList(["a", "b", "c"], { max: 2 }), "a, b +1 more");
});

test("bundle round-trip strips passwords; parseAny tells person from bundle", () => {
  const bundle = makeBundle([{ person, basedOn: "jane-doe" }, { person: { ...person, id: "custom_1" }, basedOn: "jane-doe" }]);
  assert.ok(!JSON.stringify(bundle).includes("secret-should-not-leak"));
  const back = parseAny(JSON.stringify(bundle));
  assert.equal(back.kind, "bundle");
  assert.equal(back.people.length, 2);
  assert.equal(back.people[1].person.id, "custom_1");
  assert.equal(back.people[1].basedOn, "jane-doe");
  assert.equal(parseAny(makeExport(person)).kind, "person");
  assert.throws(() => parseAny({ format: "brightstar-people", version: 1, people: [] }), /no people/);
  assert.match(bundleFileName(new Date(2026, 0, 2, 3, 4)), /^brightstar-people-2026-01-02-0304\.json$/);
});

test("missingFields lists empty contact / authorization / EEO fields", () => {
  assert.deepEqual(missingFields({ name: "A", email: "a@b", phone: "1", location: "X", masterResume: "r" }), [
    "citizenship", "workAuthorized", "sponsorship", "gender", "ethnicity", "hispanicLatino", "veteran", "disability"
  ]);
});

test("sortProfilesByLabel sorts A-Z by label, case/accent-insensitive, built-in first on ties", async () => {
  const { sortProfilesByLabel } = await import("../profiles.js");
  const out = sortProfilesByLabel([
    { id: "c", label: "zeta", builtin: true },
    { id: "x", label: "Alpha", builtin: false },
    { id: "a", label: "alpha", builtin: true },
    { id: "e", label: "Émile", builtin: true },
    { id: "n", name: "Bob" }
  ]);
  assert.deepEqual(out.map((p) => p.id), ["a", "x", "n", "e", "c"]);
});
