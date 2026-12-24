/**
 * Person export / import format, shared by the popup (Export / Import buttons) and
 * scripts/people.js (`npm run people:import` / `people:export`). Pure — no chrome.* or fs.
 *
 * { format: "brightstar-person", version: 1, exportedAt, basedOn: "<built-in id or ''>", person: {…} }
 * Passwords are never exported; empty = the bot's DEFAULT_ATS_PASSWORD.
 */

export const EXPORT_FORMAT = "brightstar-person";
export const EXPORT_VERSION = 1;

/** Never written to an export or a person folder. */
export const NON_EXPORT_FIELDS = ["password", "builtin", "kind"];

function stripped(person) {
  const out = { ...(person || {}) };
  for (const k of NON_EXPORT_FIELDS) delete out[k];
  return out;
}

export function makeExport(person, { basedOn = "", now = new Date() } = {}) {
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: now.toISOString(),
    basedOn: String(basedOn || ""),
    person: stripped(person)
  };
}

/** Accepts an export object/JSON (or a bare person object). Returns { person, basedOn }. */
export function parseExport(json) {
  const data = typeof json === "string" ? JSON.parse(json) : json;
  const person = data?.format === EXPORT_FORMAT ? data.person : data;
  if (!person || typeof person !== "object" || Array.isArray(person)) throw new Error("Not a person export file.");
  if (data?.format === EXPORT_FORMAT && Number(data.version) > EXPORT_VERSION) {
    throw new Error(`Person export version ${data.version} is newer than this bot supports.`);
  }
  if (!String(person.label || person.name || "").trim()) throw new Error("Person export has no name.");
  return { person: stripped(person), basedOn: String(data?.basedOn || "").trim() };
}

/**
 * Built-in person a profile belongs to: itself when built-in, else the built-in with the
 * same legal name and track (custom copies saved from a built-in), else "".
 */
export function guessBasedOn(person, builtins = []) {
  if (!person) return "";
  if (person.builtin && person.id) return person.id;
  const name = String(person.name || "").trim().toLowerCase();
  if (!name) return "";
  const same = builtins.filter((b) => String(b.name || "").trim().toLowerCase() === name);
  const track = String(person.roleTrack || "");
  return (same.find((b) => String(b.roleTrack || "") === track) || (same.length === 1 ? same[0] : null))?.id || "";
}

/** File name for a download: "<id or label>.person.json". */
export function exportFileName(person) {
  const base = String(person?.id || person?.label || person?.name || "person")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${base || "person"}.person.json`;
}

/** Fields that make up "the person" — compared for Import diffs and built-in change notices. */
export const COMPARE_FIELDS = [
  "name", "email", "phone", "linkedin", "portfolio", "location", "address", "zip",
  "gender", "ethnicity", "hispanicLatino", "veteran", "disability",
  "citizenship", "workAuthorized", "sponsorship", "smsConsent",
  "roleTrack", "templateId", "resumeFilePrefix", "signatureTitle",
  "masterResume", "promptTemplate", "coverLetterPrompt", "requiredExperience", "autofillExtras"
];

/** Fields a person needs so applications don't stop to ask (contact, authorization, EEO). */
export const REQUIRED_FIELDS = [
  "name", "email", "phone", "location", "masterResume",
  "citizenship", "workAuthorized", "sponsorship",
  "gender", "ethnicity", "hispanicLatino", "veteran", "disability"
];

function stableJson(v) {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
}

/** Comparable form of one field: trimmed LF text; empty arrays / objects / null = "". */
export function normField(value) {
  if (value == null) return "";
  if (typeof value === "string") return value.replace(/\r\n/g, "\n").trim();
  if (Array.isArray(value)) return value.length ? stableJson(value) : "";
  if (typeof value === "object") return Object.keys(value).length ? stableJson(value) : "";
  return String(value);
}

/** Names of COMPARE_FIELDS (or `fields`) whose values differ between a and b. */
export function diffPersons(a, b, fields = COMPARE_FIELDS) {
  return fields.filter((k) => normField(a?.[k]) !== normField(b?.[k]));
}

/** Short fingerprint of a person's COMPARE_FIELDS (FNV-1a, 8 hex chars). */
export function personHash(person) {
  const s = COMPARE_FIELDS.map((k) => `${k}=${normField(person?.[k])}`).join("\u0001");
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** REQUIRED_FIELDS that are empty for this person. */
export function missingFields(person) {
  return REQUIRED_FIELDS.filter((k) => !normField(person?.[k]));
}

export const BUNDLE_FORMAT = "brightstar-people";

/** Backup of several people: { format: "brightstar-people", version, exportedAt, people: [{ basedOn, person }] }. */
export function makeBundle(entries, { now = new Date() } = {}) {
  return {
    format: BUNDLE_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: now.toISOString(),
    people: entries.map(({ person, basedOn = "" }) => ({ basedOn: String(basedOn || ""), person: stripped(person) }))
  };
}

/** One person export or a bundle → { kind: "person", person, basedOn } | { kind: "bundle", people: [{ person, basedOn }] }. */
export function parseAny(json) {
  const data = typeof json === "string" ? JSON.parse(json) : json;
  if (data?.format === BUNDLE_FORMAT) {
    if (Number(data.version) > EXPORT_VERSION) throw new Error(`Backup version ${data.version} is newer than this bot supports.`);
    if (!Array.isArray(data.people) || !data.people.length) throw new Error("Backup file has no people.");
    return { kind: "bundle", exportedAt: data.exportedAt || "", people: data.people.map((e) => parseExport({ format: EXPORT_FORMAT, version: EXPORT_VERSION, ...e })) };
  }
  return { kind: "person", ...parseExport(data) };
}

/** "brightstar-people-2026-12-22-1405.json" */
export function bundleFileName(now = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `brightstar-people-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.json`;
}

const FIELD_LABELS = {
  masterResume: "resume",
  promptTemplate: "resume prompt",
  coverLetterPrompt: "cover letter prompt",
  hispanicLatino: "Hispanic/Latino",
  workAuthorized: "work authorization",
  requiredExperience: "required experience",
  autofillExtras: "autofill answers",
  resumeFilePrefix: "file prefix",
  signatureTitle: "signature title",
  templateId: "resume style",
  roleTrack: "track",
  smsConsent: "SMS consent",
  linkedin: "LinkedIn"
};

/** "resume, phone, Hispanic/Latino" — readable list of field names (first `max`, then "+N more"). */
export function fieldList(names, { max = 8 } = {}) {
  const shown = names.slice(0, max).map((k) => FIELD_LABELS[k] || k);
  return names.length > max ? `${shown.join(", ")} +${names.length - max} more` : shown.join(", ");
}
