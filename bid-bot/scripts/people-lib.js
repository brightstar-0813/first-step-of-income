/**
 * Person data on disk — one folder per person, easy to read and edit:
 *
 *   people/order.json            ["id-a", "id-b", …]  profile-menu order (first = default)
 *   people/<id>/person.json      contact, EEO, extras, settings (everything except long text)
 *   people/<id>/resume.md        master resume (required)
 *   people/<id>/prompt.md        own resume prompt (optional; must contain {JD}; absent = track default)
 *   people/<id>/cover-letter.md  own cover-letter prompt (optional; else person.json "coverLetter")
 *
 * people/index.js is GENERATED from these files (`npm run people`); the extension loads it.
 * Passwords are never stored here (empty = the bot's DEFAULT_ATS_PASSWORD from .env).
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { NON_EXPORT_FIELDS } from "../person-export.js";

export { makeExport, parseExport } from "../person-export.js";

/** Fields that live in their own files or are never written to disk. */
const TEXT_FIELDS = ["masterResume", "promptTemplate", "coverLetterPrompt"];
const DROP_FIELDS = NON_EXPORT_FIELDS;
const ID_RE = /^[a-z0-9][a-z0-9-]*$/;

const readText = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n").trimEnd() : "");
const writeText = (file, text) => fs.writeFileSync(file, `${String(text).replace(/\r\n/g, "\n").trimEnd()}\n`);
const writeJson = (file, data) => fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);

export function slugifyId(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Shared cover-letter prompts: { "cover-letter-ai": text, … } from prompts/cover-letter*.js. */
export async function loadSharedCoverLetters(root) {
  const dir = path.join(root, "prompts");
  const out = {};
  for (const name of fs.readdirSync(dir).filter((n) => /^cover-letter[\w-]*\.js$/.test(n)).sort()) {
    const mod = await import(pathToFileURL(path.join(dir, name)).href);
    if (typeof mod.PROMPT === "string") out[name.replace(/\.js$/, "")] = mod.PROMPT;
  }
  return out;
}

export function readOrder(peopleDir) {
  const file = path.join(peopleDir, "order.json");
  if (!fs.existsSync(file)) return null;
  const list = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!Array.isArray(list)) throw new Error("people/order.json must be a JSON array of person ids");
  return list.map(String);
}

/** Folder ids in menu order: order.json first, then any other person folders (sorted). */
export function listPersonIds(peopleDir) {
  const folders = fs
    .readdirSync(peopleDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith(".") && fs.existsSync(path.join(peopleDir, d.name, "person.json")))
    .map((d) => d.name);
  const order = readOrder(peopleDir) || [];
  const missing = order.filter((id) => !folders.includes(id));
  const extra = folders.filter((id) => !order.includes(id)).sort();
  return { ids: [...order.filter((id) => folders.includes(id)), ...extra], missing, extra };
}

/** Read one person folder into a profile object (cover letter as text or { ref }). */
export function readPersonFolder(dir, shared = {}) {
  const person = JSON.parse(fs.readFileSync(path.join(dir, "person.json"), "utf8"));
  const id = path.basename(dir);
  if (person.id && person.id !== id) throw new Error(`${id}/person.json: id "${person.id}" must match the folder name`);
  const masterResume = readText(path.join(dir, "resume.md"));
  if (!masterResume) throw new Error(`${id}: resume.md is missing or empty`);
  const promptTemplate = readText(path.join(dir, "prompt.md"));
  if (promptTemplate && !promptTemplate.includes("{JD}")) throw new Error(`${id}: prompt.md must contain {JD}`);
  const ownCover = readText(path.join(dir, "cover-letter.md"));
  const { coverLetter, ...rest } = person;
  let cover;
  if (ownCover) cover = ownCover;
  else if (coverLetter) {
    if (!(coverLetter in shared)) throw new Error(`${id}: unknown coverLetter "${coverLetter}" (have: ${Object.keys(shared).join(", ")})`);
    cover = { ref: coverLetter };
  } else cover = "";
  for (const k of DROP_FIELDS) delete rest[k];
  return { ...rest, id, promptTemplate, masterResume, coverLetterPrompt: cover };
}

/** Write a profile object as a person folder. Returns the folder path. */
export function writePersonFolder(peopleDir, person, shared = {}) {
  const id = String(person?.id || "").trim();
  if (!ID_RE.test(id)) throw new Error(`invalid person id "${id}" (lowercase letters, digits and dashes)`);
  if (!String(person.masterResume || "").trim()) throw new Error(`${id}: masterResume is empty`);
  const dir = path.join(peopleDir, id);
  fs.mkdirSync(dir, { recursive: true });
  const data = { ...person };
  for (const k of [...TEXT_FIELDS, ...DROP_FIELDS]) delete data[k];
  data.id = id;

  const cover = person.coverLetterPrompt;
  const coverText = typeof cover === "object" && cover?.ref ? shared[cover.ref] : String(cover || "");
  const ref =
    typeof cover === "object" && cover?.ref
      ? cover.ref
      : Object.keys(shared).find((k) => shared[k].trim() === coverText.trim() && coverText.trim());
  const coverFile = path.join(dir, "cover-letter.md");
  if (ref) {
    data.coverLetter = ref;
    if (fs.existsSync(coverFile)) fs.rmSync(coverFile);
  } else if (coverText.trim()) writeText(coverFile, coverText);
  else if (fs.existsSync(coverFile)) fs.rmSync(coverFile);

  writeJson(path.join(dir, "person.json"), data);
  writeText(path.join(dir, "resume.md"), person.masterResume);
  const promptFile = path.join(dir, "prompt.md");
  if (String(person.promptTemplate || "").trim()) writeText(promptFile, person.promptTemplate);
  else if (fs.existsSync(promptFile)) fs.rmSync(promptFile);
  return dir;
}

export function addToOrder(peopleDir, id) {
  const order = readOrder(peopleDir) || [];
  if (!order.includes(id)) {
    order.push(id);
    writeJson(path.join(peopleDir, "order.json"), order);
  }
  return order;
}

/** Source of people/index.js for the given people (cover refs become prompt imports). */
export function renderIndex(people) {
  const refs = [...new Set(people.map((p) => p.coverLetterPrompt?.ref).filter(Boolean))].sort();
  const ident = (ref) => `shared_${ref.replace(/[^a-z0-9]/gi, "_")}`;
  const lines = [
    "// GENERATED by `npm run people` from people/<id>/ folders and people/order.json.",
    "// Do not edit — edit person.json / resume.md / prompt.md in the person's folder, then run `npm run people`.",
    ...refs.map((r) => `import { PROMPT as ${ident(r)} } from "../prompts/${r}.js";`),
    "",
    "export default ["
  ];
  people.forEach((p, i) => {
    const ref = p.coverLetterPrompt?.ref;
    const obj = ref ? { ...p, coverLetterPrompt: "__COVER_REF__" } : p;
    let json = JSON.stringify(obj, null, 2).replace(/\n/g, "\n  ");
    if (ref) json = json.replace('"__COVER_REF__"', ident(ref));
    lines.push(`  ${json}${i < people.length - 1 ? "," : ""}`);
  });
  lines.push("];", "");
  return lines.join("\n");
}

/** Build people/index.js from the folders. Returns { count, missing, extra }. */
export async function buildIndex(root) {
  const peopleDir = path.join(root, "people");
  const shared = await loadSharedCoverLetters(root);
  const { ids, missing, extra } = listPersonIds(peopleDir);
  if (!ids.length) throw new Error("no person folders in people/ (expected people/<id>/person.json)");
  const people = ids.map((id) => readPersonFolder(path.join(peopleDir, id), shared));
  const seen = new Set();
  for (const p of people) {
    if (seen.has(p.id)) throw new Error(`duplicate person id ${p.id}`);
    seen.add(p.id);
  }
  const out = path.join(peopleDir, "index.js");
  const src = renderIndex(people);
  if (!fs.existsSync(out) || fs.readFileSync(out, "utf8") !== src) fs.writeFileSync(out, src);
  return { count: people.length, missing, extra };
}
