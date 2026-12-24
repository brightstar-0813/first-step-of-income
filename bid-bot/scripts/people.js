#!/usr/bin/env node
/**
 * Person folders → people/index.js, plus import / export. See scripts/people-lib.js for the layout.
 *
 *   npm run people                         build people/index.js from people/<id>/ folders
 *   npm run people -- migrate              one-time: old people/<id>.js files → folders (old files kept in people/.legacy-js/)
 *   npm run people:import -- <file.json> [--as <id>]
 *                                          popup Export file → people/<id>/ (updates the built-in person)
 *   npm run people:export -- <id> [out]    people/<id>/ → JSON the popup can Import (no password)
 *   npm run people -- check [--summary]    list people with empty contact / authorization / EEO fields
 *   npm run people -- backup [dir]         all people → one dated JSON in dir (default: env
 *                                          BIDBOT_PEOPLE_BACKUP_DIR, else ~/Documents/BrightStar people backups;
 *                                          keeps the newest 30)
 *   npm run people:import -- <backup.json> restores every built-in person in a backup (popup "Export all"
 *                                          or `backup`); custom popup copies in it are listed, not written
 *
 * After build / import, reload the extension so it picks up the change.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import {
  addToOrder,
  buildIndex,
  loadSharedCoverLetters,
  makeExport,
  listPersonIds,
  readPersonFolder,
  slugifyId,
  writePersonFolder
} from "./people-lib.js";
import { parseAny, makeBundle, bundleFileName, missingFields } from "../person-export.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const peopleDir = path.join(root, "people");
const [cmd = "build", ...args] = process.argv.slice(2);

function flag(name) {
  const i = args.indexOf(name);
  if (i < 0) return "";
  const v = args[i + 1] || "";
  args.splice(i, 2);
  return v;
}

async function build() {
  const { count, missing, extra } = await buildIndex(root);
  if (missing.length) console.warn(`people: order.json lists missing folders: ${missing.join(", ")}`);
  if (extra.length) console.warn(`people: not in order.json (added at the end): ${extra.join(", ")}`);
  console.log(`people: index.js built for ${count} person(s)`);
}

/** Loaded profile with the cover letter as its text, for comparisons. */
function resolved(p, shared) {
  const c = p.coverLetterPrompt;
  return { ...p, coverLetterPrompt: typeof c === "object" && c?.ref ? shared[c.ref] : c };
}
const norm = (p) => {
  const o = { ...p };
  for (const k of ["password", "builtin", "kind"]) delete o[k];
  for (const k of ["masterResume", "promptTemplate", "coverLetterPrompt"]) o[k] = String(o[k] || "").replace(/\r\n/g, "\n").trimEnd();
  return o;
};

async function migrate() {
  if (fs.existsSync(path.join(peopleDir, "order.json"))) throw new Error("people/order.json exists — already migrated");
  const legacyIndex = path.join(peopleDir, "index.js");
  if (!fs.existsSync(legacyIndex)) throw new Error("no people/index.js to migrate");
  const { default: old } = await import(pathToFileURL(legacyIndex).href);
  const shared = await loadSharedCoverLetters(root);
  for (const p of old) {
    if (String(p.password || "").trim()) console.warn(`people: ${p.id} had a password in its file — not copied`);
    writePersonFolder(peopleDir, p, shared);
  }
  fs.writeFileSync(path.join(peopleDir, "order.json"), `${JSON.stringify(old.map((p) => p.id), null, 2)}\n`);
  for (const p of old) {
    const back = norm(resolved(readPersonFolder(path.join(peopleDir, p.id), shared), shared));
    if (!isDeepStrictEqual(back, norm(p))) throw new Error(`people: ${p.id} does not round-trip — old files left in place`);
  }
  const legacyDir = path.join(peopleDir, ".legacy-js");
  fs.mkdirSync(legacyDir, { recursive: true });
  for (const name of fs.readdirSync(peopleDir).filter((n) => n.endsWith(".js"))) {
    fs.renameSync(path.join(peopleDir, name), path.join(legacyDir, name));
  }
  await build();
  console.log(`people: migrated ${old.length} person(s); old files in people/.legacy-js/ (delete once you're happy)`);
}

const existing = (id) => id && fs.existsSync(path.join(peopleDir, id, "person.json"));

function writeImported(person, id, shared) {
  const had = existing(id);
  const prev = had ? readPersonFolder(path.join(peopleDir, id), shared) : {};
  writePersonFolder(peopleDir, { ...prev, ...person, id }, shared);
  addToOrder(peopleDir, id);
  console.log(`people: ${had ? "updated" : "created"} people/${id}/`);
}

async function importPerson() {
  const as = flag("--as");
  const file = args[0];
  if (!file) throw new Error("usage: npm run people:import -- <file.json> [--as <id>]");
  const data = parseAny(fs.readFileSync(path.resolve(file), "utf8"));
  const shared = await loadSharedCoverLetters(root);
  if (data.kind === "bundle") {
    if (as) throw new Error("--as works with a single-person export, not a backup");
    const skipped = [];
    for (const { person, basedOn } of data.people) {
      // Built-in people carry their own folder id; popup custom copies (custom_…) are not folders.
      if (person.id && person.id === basedOn && /^[a-z0-9][a-z0-9-]*$/.test(person.id)) writeImported(person, person.id, shared);
      else skipped.push(person.label || person.name);
    }
    if (skipped.length) {
      console.log(`people: skipped ${skipped.length} custom popup cop${skipped.length === 1 ? "y" : "ies"} (load them with the popup's Import): ${skipped.join(", ")}`);
    }
  } else {
    const { person, basedOn } = data;
    const id = as || (existing(basedOn) ? basedOn : existing(person.id) ? person.id : slugifyId(person.label || person.name));
    writeImported(person, id, shared);
  }
  await build();
}

function check() {
  const summary = args.includes("--summary");
  let people;
  try {
    people = loadAll();
  } catch (err) {
    console.warn(`people check: ${err.message}`);
    return;
  }
  const gaps = people.map((p) => ({ id: p.id, missing: missingFields(p) })).filter((g) => g.missing.length);
  if (summary) {
    if (gaps.length) console.warn(`people check: ${gaps.length} of ${people.length} people have empty contact / authorization / EEO fields (npm run people -- check)`);
    return;
  }
  for (const g of gaps) console.log(`${g.id}: ${g.missing.join(", ")}`);
  console.log(gaps.length ? `people check: ${gaps.length} of ${people.length} people have gaps` : `people check: all ${people.length} people complete`);
}

let sharedCache = null;
function loadAll() {
  const { ids } = listPersonIds(peopleDir);
  return ids.map((id) => resolved(readPersonFolder(path.join(peopleDir, id), sharedCache || {}), sharedCache || {}));
}

async function backup() {
  sharedCache = await loadSharedCoverLetters(root);
  const dir = path.resolve(args[0] || process.env.BIDBOT_PEOPLE_BACKUP_DIR || path.join(os.homedir(), "Documents", "BrightStar people backups"));
  const rel = path.relative(root, dir);
  if (!rel.startsWith("..") && !path.isAbsolute(rel)) throw new Error("back up outside the bot repo (it is pushed to GitHub)");
  const people = loadAll();
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, bundleFileName());
  fs.writeFileSync(out, `${JSON.stringify(makeBundle(people.map((p) => ({ person: p, basedOn: p.id }))), null, 2)}\n`);
  const old = fs.readdirSync(dir).filter((n) => /^brightstar-people-\d{4}-\d{2}-\d{2}-\d{4}\.json$/.test(n)).sort().slice(0, -30);
  for (const n of old) fs.rmSync(path.join(dir, n));
  console.log(`people: backed up ${people.length} person(s) to ${out}${old.length ? ` (removed ${old.length} older)` : ""}`);
}

async function exportPerson() {
  const id = args[0];
  if (!id) throw new Error("usage: npm run people:export -- <id> [out.json]");
  const shared = await loadSharedCoverLetters(root);
  const person = resolved(readPersonFolder(path.join(peopleDir, id), shared), shared);
  const out = path.resolve(args[1] || `${id}.person.json`);
  fs.writeFileSync(out, `${JSON.stringify(makeExport(person, { basedOn: id }), null, 2)}\n`);
  console.log(`people: wrote ${out}`);
}

async function checkCmd() {
  sharedCache = await loadSharedCoverLetters(root);
  check();
}

const commands = { build, migrate, import: importPerson, export: exportPerson, check: checkCmd, backup };
if (!commands[cmd]) {
  console.error(`people: unknown command "${cmd}" (build | migrate | import | export | check | backup)`);
  process.exit(2);
}
commands[cmd]().catch((err) => {
  console.error(`people: ${err.message}`);
  process.exit(1);
});
