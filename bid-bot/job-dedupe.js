/**
 * Same job reached through different listing sites (Himalayas, Jobgether, SkipTheDrive, direct ATS)
 * has different jdLinks, so link dedupe misses it. FormativGroup 2026-11-16: one Greenhouse job came in
 * as rows 75 (applied), 132, 137 and 145; the bot started a second application from row 132.
 *
 * Pure helpers — no chrome.* — so tests can import them.
 */

const COMPANY_SUFFIX_RE =
  /\b(inc|incorporated|llc|l\.l\.c|ltd|limited|corp|corporation|co|company|group|plc|gmbh|lp|llp)\b\.?/g;

export function normalizeCompanyName(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(COMPANY_SUFFIX_RE, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeJobTitle(title) {
  return String(title || "")
    .toLowerCase()
    .replace(/\((remote|contract|ongoing|full[- ]time|part[- ]time|hybrid|us|usa)[^)]*\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * True when two titles name the same role: equal after normalizing, or the shorter (>= 4 words)
 * is the leading part of the longer ("senior salesforce certified developer" vs
 * "senior salesforce certified developer government cloud").
 */
export function titlesMatch(a, b) {
  const x = normalizeJobTitle(a);
  const y = normalizeJobTitle(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.split(" ").length < 4) return false;
  return long.startsWith(`${short} `);
}

/** Same employer + matching title → treat as the same job. */
export function isSameJobByCompanyTitle(a = {}, b = {}) {
  const ca = normalizeCompanyName(a.company ?? a.companyName);
  const cb = normalizeCompanyName(b.company ?? b.companyName);
  if (!ca || !cb || ca !== cb) return false;
  // Placeholder employers ("Company", "Confidential") never identify a job.
  if (isPlaceholderCompany(a.company ?? a.companyName)) return false;
  return titlesMatch(a.title ?? a.jobTitle, b.title ?? b.jobTitle);
}

/**
 * Requisition ids named by the link or the JD ("…/Salesforce-Business-Analyst_R2618936",
 * "Req ID: 398253", "job requisition id JR11186"). Upper-case, no dashes.
 * Ids that are only digits need 5+ digits so years / zip codes never count.
 */
export function extractRequisitionIds({ jdLink = "", jdText = "" } = {}) {
  const out = new Set();
  const add = (raw) => {
    const id = String(raw || "").toUpperCase().replace(/[-\s]/g, "");
    if (!id) return;
    if (/^\d+$/.test(id) ? id.length < 5 : !/^[A-Z]{1,4}\d{4,}$/.test(id)) return;
    out.add(id);
  };
  let path = "";
  try {
    path = decodeURIComponent(new URL(String(jdLink || "").trim()).pathname);
  } catch {
    path = "";
  }
  // Workday-style slug suffix: …/Job-Title_R2618936 (optionally -1 for reposts).
  const wd = path.match(/_([A-Z]{1,4}-?\d{4,})(?:-\d+)?\/?$/i);
  if (wd) add(wd[1]);
  const text = String(jdText || "");
  const re = /\b(?:job\s+)?req(?:uisition)?(?:\s*(?:id|#|no\.?|number))?\s*[:#]?\s*([A-Z]{0,4}-?\d{4,})\b/gi;
  let m;
  while ((m = re.exec(text))) add(m[1]);
  return [...out];
}

function companyNamedInText(company, text) {
  const c = normalizeCompanyName(company);
  if (!c || c.length < 4 || isPlaceholderCompany(company)) return false;
  const hay = ` ${String(text || "")
    .toLowerCase()
    .replace(/<[^>]+>/g, " ")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")} `;
  return hay.includes(` ${c} `);
}

/**
 * Same employer, allowing an old / parent name: equal normalized names, or one row's company
 * named in the other row's JD ("Allscripts" listing whose JD says "Veradigm").
 */
export function isSameEmployer(a = {}, b = {}) {
  const ca = normalizeCompanyName(a.company ?? a.companyName);
  const cb = normalizeCompanyName(b.company ?? b.companyName);
  // Placeholder names ("Company", "Confidential") never match each other; a real employer named
  // in a placeholder row's JD still does (companyNamedInText skips placeholder names itself).
  if (ca && cb && ca === cb && !isPlaceholderCompany(a.company ?? a.companyName)) return true;
  return (
    companyNamedInText(a.company ?? a.companyName, b.jdText) ||
    companyNamedInText(b.company ?? b.companyName, a.jdText)
  );
}

/**
 * Row (other than excludeCsvRow) that already covers `job`, for the pre-generate check:
 * - same requisition id at the same employer, or
 * - same employer (incl. old/parent name) + matching title,
 * where the other row is Applied, or (when includeBuilt) already built (status done).
 * @returns {{ row: object, reason: string } | null}
 */
export function findCoveringJob(job, queue, { excludeCsvRow, belongs, includeBuilt = false } = {}) {
  const ids = extractRequisitionIds(job);
  for (const j of Array.isArray(queue) ? queue : []) {
    if (!j) continue;
    if (excludeCsvRow != null && Number(j.csvRow) === Number(excludeCsvRow)) continue;
    const built = includeBuilt && String(j.status || "") === "done";
    if (!j.applied && !built) continue;
    if (belongs && !belongs(j)) continue;
    const state = j.applied ? "applied" : "built";
    if (ids.length && isSameEmployer(job, j)) {
      const other = extractRequisitionIds(j);
      const hit = ids.find((id) => other.includes(id));
      if (hit) return { row: j, reason: `same requisition ${hit} as ${state} row ${j.csvRow}` };
    }
    if (titlesMatch(job.title ?? job.jobTitle, j.title ?? j.jobTitle) && isSameEmployer(job, j)) {
      return { row: j, reason: `same employer and title as ${state} row ${j.csvRow}` };
    }
  }
  return null;
}

/**
 * First already-applied row (other than excludeCsvRow) that is the same job as `job`.
 * @param {{company?:string,companyName?:string,title?:string,jobTitle?:string}} job
 * @param {Array<object>} queue
 * @param {{ excludeCsvRow?: number|string, belongs?: (j:object)=>boolean }} [opts]
 */
export function findAppliedSameJob(job, queue, { excludeCsvRow, belongs } = {}) {
  for (const j of Array.isArray(queue) ? queue : []) {
    if (!j || !j.applied) continue;
    if (excludeCsvRow != null && Number(j.csvRow) === Number(excludeCsvRow)) continue;
    if (belongs && !belongs(j)) continue;
    if (isSameJobByCompanyTitle(job, j)) return j;
  }
  return null;
}

/**
 * Blank / placeholder employer names that do not identify one company (many queue rows say
 * "Company" or "Confidential" for unrelated employers). Never used for company-level matching.
 */
const PLACEHOLDER_COMPANY_RE =
  /^(?:company|the company|employer|client|our client|a client|confidential|confidential company|confidential employer|undisclosed|undisclosed company|unknown|unknown company|n a|na|none|null|undefined|not specified|not available|tbd|hiring company|stealth|stealth startup|stealth mode|private|anonymous|various|multiple|[0-9 ]*)$/;

export function isPlaceholderCompany(name) {
  const c = normalizeCompanyName(name);
  if (!c || c.length < 2) return true;
  return PLACEHOLDER_COMPANY_RE.test(c);
}

/**
 * Opt-in "Skip other titles at companies already applied to" (`skip_same_company_any_title`):
 * first Applied row (other than excludeCsvRow) at the same employer as `job` (companyNamesMatch),
 * any title. Placeholder / blank employers never match.
 * @returns {{ row: object, reason: string } | null}
 */
export function findAppliedSameCompany(job = {}, queue, { excludeCsvRow, belongs } = {}) {
  const name = job.company ?? job.companyName;
  if (isPlaceholderCompany(name)) return null;
  for (const j of Array.isArray(queue) ? queue : []) {
    if (!j || !j.applied) continue;
    if (excludeCsvRow != null && Number(j.csvRow) === Number(excludeCsvRow)) continue;
    if (belongs && !belongs(j)) continue;
    const other = j.company ?? j.companyName;
    if (!companyNamesMatch(name, other)) continue;
    const label = String(other || name).trim();
    return { row: j, reason: `already applied ${label} (row ${j.csvRow}, other title)` };
  }
  return null;
}

/* ------------------------------------------------------------------------------------------
 * Applied-company history (2026-12-01). A fresh Load from sheet replaces the queue, so Applied
 * rows that are no longer on the capture sheet drop out and the same-company skip above forgot
 * them (TechniPros, Saltbox Mgmt, Peraton, DaVita, Veeam, Codeforce 360, Growth Acceleration
 * Partners came back as new rows). background.js keeps a per-person map in storage
 * (`applied_companies`: { [profileId]: { [companyHistoryKey]: { name, at, src, link, links? } } })
 * that no queue load or clear touches; these helpers build and read one person's map.
 * ---------------------------------------------------------------------------------------- */

/** Abbreviations that are the same word in a company name. */
const HISTORY_WORD_ALIASES = new Map([
  ["mgmt", "management"],
  ["intl", "international"],
  ["svcs", "services"]
]);

/**
 * "Gaggle Net, Inc." / "Gaggle.Net" / "Kiva.org" → "gaggle" / "kiva": a trailing domain word is
 * not part of the name. Written as a word ("Blue Net") at least 5 characters must be left;
 * written with its dot ("Kiva.org") 4 are enough ("Box.com" keeps its word).
 */
const HISTORY_DOMAIN_TAIL_RE = / (?:net|com|io|org)$/;
const HISTORY_DOTTED_DOMAIN_RE = /[a-z0-9]\.(?:net|com|io|org)(?![a-z0-9.])/i;

/**
 * Parent / subsidiary / brand groups = one employer for the "already applied to this company"
 * checks (user OK 2026-12-04, Q70): an applied CVS Health row, then an Omnicare (a CVS Health
 * company) row came in and the same-company skip missed it.
 *
 * To extend: add a group, or a name to a group. The FIRST name is the canonical employer; every
 * name is written in companyHistoryWords form (lower case, & → and, suffixes such as Inc / LLC /
 * Group / Corp already cut, Mgmt / Intl / Svcs spelled out). A name matches the whole employer
 * name or its leading words ("Aetna Better Health of Texas" → Aetna → CVS Health). Only
 * distinctive names: a generic word here would merge unrelated employers.
 */
export const COMPANY_ALIAS_GROUPS = [
  [
    "cvs health",
    "cvs",
    "cvs pharmacy",
    "cvs caremark",
    "caremark",
    "omnicare",
    "aetna",
    "oak street health",
    "signify health"
  ],
  ["koniag", "koniag professional services", "koniag management solutions", "koniag government services"],
  ["veeam", "veeam software"],
  ["unitedhealth", "optum", "unitedhealthcare", "united healthcare"],
  ["elevance health", "anthem", "carelon"],
  ["cigna", "evernorth", "express scripts"]
];

/** Alias → canonical employer, built from COMPANY_ALIAS_GROUPS. */
const PARENT_COMPANY_ALIASES = new Map(
  COMPANY_ALIAS_GROUPS.flatMap(([parent, ...aliases]) => [parent, ...aliases].map((a) => [a, parent]))
);

/** Parent employer words for a companyHistoryWords key, else the key itself. */
function parentCompanyWords(key) {
  if (!key) return key;
  if (PARENT_COMPANY_ALIASES.has(key)) return PARENT_COMPANY_ALIASES.get(key);
  for (const [alias, parent] of PARENT_COMPANY_ALIASES) {
    // Leading-words variant ("koniag data solutions"), unless the extra words make a staffing
    // business ("veeam talent partners" stays its own name).
    if (key.startsWith(`${alias} `) && !STAFFING_TAIL_RE.test(key.slice(alias.length + 1))) return parent;
  }
  return key;
}

/**
 * Word form of the history key: normalizeCompanyName plus a few safe equivalences (leading
 * "The", Mgmt / Intl / Svcs, a trailing Net / Com / io / Org) and the parent-company map above.
 * "" for blank / placeholder.
 */
function companyHistoryWords(name) {
  if (isPlaceholderCompany(name)) return "";
  let key = normalizeCompanyName(name)
    .split(" ")
    .map((w) => HISTORY_WORD_ALIASES.get(w) || w)
    .join(" ")
    .replace(/^the (?=..)/, "");
  const cut = key.replace(HISTORY_DOMAIN_TAIL_RE, "");
  const minLeft = HISTORY_DOTTED_DOMAIN_RE.test(String(name || "")) ? 4 : 5;
  if (cut !== key && cut.length >= minLeft) key = cut;
  if (key.length < 2 || key === "the" || isPlaceholderCompany(key)) return "";
  return parentCompanyWords(key);
}

/**
 * Key for the applied-company history: companyHistoryWords with spaces removed so
 * "Info Origin Inc" = "Infoorigin Inc". Stored keys stay equal-key only; the wider "same
 * employer" rule (a leading-words name variant) is companyNamesMatch. "" for blank /
 * placeholder employers.
 */
export function companyHistoryKey(name) {
  return companyHistoryWords(name).replace(/ /g, "");
}

/**
 * Words that do not identify one employer on their own: a shorter name made only of these
 * never matches a longer one by its leading words ("American" ≠ "American Express", "Delta" ≠
 * "Delta Dental", "Texas" ≠ "Texas Instruments").
 */
const GENERIC_COMPANY_WORDS = new Set(
  (
    "the global american america national united first digital health solutions services " +
    "service group systems system technologies technology tech consulting consultants company " +
    "international general advanced applied integrated strategic professional premier prime " +
    "core capital pacific atlantic summit apex alliance liberty delta pinnacle frontier guardian " +
    "horizon phoenix eagle legacy insight vista sterling keystone central southern northern " +
    "western eastern north south east west new metro city state federal regional community " +
    "partners partner associates data software cloud network networks labs media energy " +
    "financial bank insurance medical care healthcare enterprise enterprises industries " +
    "holdings management resources marketing security defense research science sciences " +
    "alabama alaska arizona arkansas california colorado connecticut delaware florida georgia " +
    "hawaii idaho illinois indiana iowa kansas kentucky louisiana maine maryland massachusetts " +
    "michigan minnesota mississippi missouri montana nebraska nevada ohio oklahoma oregon " +
    "pennsylvania tennessee texas utah vermont virginia washington wisconsin wyoming carolina " +
    "dakota jersey york mexico boston chicago dallas houston atlanta denver seattle"
  ).split(" ")
);

/**
 * Extra words that make a different (usually staffing / recruiting) business:
 * "Salesforce" ≠ "Salesforce Talent Partners". Skipping a real employer because of a
 * staffing-firm prefix collision is worse than a missed repeat, so these never match by
 * leading words.
 */
const STAFFING_TAIL_RE =
  /\b(?:talent|staffing|recruit\w*|placements?|search|workforce|personnel|resources|partners|hiring|careers|jobs|agency)\b/;

/**
 * Same employer by name (2026-12-03): equal history keys, or one name's leading whole words are
 * the entire other name ("Koniag" = "Koniag Professional Services, LLC" / "Koniag Management
 * Solutions", "Veeam" = "Veeam Software"). The shorter name needs 5+ letters ("IES" ≠ "IES
 * Abroad"), must not be only generic words, and the longer name's extra words must not be a
 * staffing tail. Placeholders ("Company", "Confidential") never match.
 */
export function companyNamesMatch(a, b) {
  const x = companyHistoryWords(a);
  const y = companyHistoryWords(b);
  if (!x || !y) return false;
  if (x.replace(/ /g, "") === y.replace(/ /g, "")) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (!long.startsWith(`${short} `)) return false;
  if (short.split(" ").every((w) => GENERIC_COMPANY_WORDS.has(w))) return false;
  const tail = long.slice(short.length + 1);
  if (STAFFING_TAIL_RE.test(tail)) return false;
  const letters = (short.match(/[a-z]/g) || []).length;
  if (letters >= 5) return true;
  // Short names (2026-12-06, "BHG" = "BHG Financial"): 3–4 letters match only when the short
  // name is written as an acronym (all capitals: "BHG", not the word "Peak") and every extra word
  // is a generic corporate suffix ("IES" ≠ "IES Abroad", "BHG" = "BHG Financial Group").
  const shortRaw = String(x.length <= y.length ? a : b);
  const rawLetters = shortRaw.replace(/[^A-Za-z]/g, "");
  const acronym = rawLetters.length >= 3 && rawLetters === rawLetters.toUpperCase();
  return (
    letters >= 3 &&
    acronym &&
    !/\d/.test(short) &&
    tail.split(" ").every((w) => SHORT_NAME_SUFFIX_WORDS.has(w))
  );
}

/**
 * Generic corporate suffix words that may follow a 3–4 letter name and still be the same
 * employer ("BHG Financial", "ACME Holdings", "XYZ Technologies"). Inc / LLC / Corp / Group are
 * already cut by normalizeCompanyName.
 */
const SHORT_NAME_SUFFIX_WORDS = new Set(
  (
    "financial holdings holding solutions technologies technology tech systems services " +
    "global international usa us america americas enterprises enterprise industries " +
    "consulting software digital labs"
  ).split(" ")
);

/**
 * Current key → stored key of one history map. Maps saved before 2026-12-01 evening have keys
 * with spaces ("growth acceleration partners") and an uncut ".org"; they are found through the
 * entry's name. Cached per map object (the maps are never changed in place).
 */
const historyIndexCache = new WeakMap();
function historyKeyIndex(map) {
  if (!map || typeof map !== "object" || Array.isArray(map)) return new Map();
  const keys = Object.keys(map);
  const cached = historyIndexCache.get(map);
  if (cached && cached.size === keys.length) return cached.index;
  const index = new Map();
  for (const stored of keys) {
    for (const key of [companyHistoryKey(map[stored]?.name), stored.replace(/ /g, "")]) {
      if (key && !index.has(key)) index.set(key, stored);
    }
  }
  historyIndexCache.set(map, { size: keys.length, index });
  return index;
}

/** Links are compared without case and without a trailing slash. */
function historyLinkKey(link) {
  return String(link || "")
    .trim()
    .replace(/\/+$/, "")
    .toLowerCase();
}

/** Every job link recorded for one employer: the first (`link`) and the later ones (`links`). */
function historyEntryLinks(entry) {
  const out = [];
  for (const link of [entry?.link, ...(Array.isArray(entry?.links) ? entry.links : [])]) {
    const key = historyLinkKey(link);
    if (key && !out.includes(key)) out.push(key);
  }
  return out;
}

/** Later links kept per employer (a staffing firm can have many applied jobs). */
const HISTORY_MAX_LINKS = 200;

/**
 * Add employers to one person's history map. The first entry for a key keeps its name / date /
 * source; the job link of a later application at the same employer is added to its `links`
 * (so every applied job link stays known). Placeholders are never stored.
 * @param {object} map
 * @param {Array<string | { company?: string, companyName?: string, link?: string }>} rows
 * @returns {{ map: object, added: number, links: number }} a new map — the input is not
 *   changed; `added` = new employers, `links` = links added to known employers
 */
export function addAppliedCompanies(map, rows, { at = "", src = "" } = {}) {
  const base = map && typeof map === "object" && !Array.isArray(map) ? map : {};
  const out = { ...base };
  const index = new Map(historyKeyIndex(base));
  let added = 0;
  let links = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    const isText = typeof row === "string";
    const name = String((isText ? row : row?.company ?? row?.companyName) || "").trim();
    const key = companyHistoryKey(name);
    if (!key) continue;
    const link = String((isText ? "" : row?.link) || "").trim();
    if (!index.has(key)) {
      out[key] = { name, at, src, link };
      index.set(key, key);
      added += 1;
      continue;
    }
    const stored = index.get(key);
    const entry = out[stored] && typeof out[stored] === "object" ? out[stored] : {};
    const known = historyEntryLinks(entry);
    if (!link || known.includes(historyLinkKey(link)) || known.length > HISTORY_MAX_LINKS) continue;
    out[stored] = { ...entry, links: [...(Array.isArray(entry.links) ? entry.links : []), link] };
    links += 1;
  }
  return { map: out, added, links };
}

/** One person's map out of the stored `applied_companies` value ({} when none). */
export function appliedHistoryOfPerson(all, profileId) {
  const bucket = String(profileId || "").trim() || "_";
  if (!all || typeof all !== "object" || Array.isArray(all) || !Object.hasOwn(all, bucket)) return {};
  const map = all[bucket];
  return map && typeof map === "object" && !Array.isArray(map) ? map : {};
}

/**
 * Same-company check against the history map (same opt-in toggle as findAppliedSameCompany):
 * the entry with an equal history key, else (2026-12-03) a recorded employer whose name is a
 * leading-words variant of this one (companyNamesMatch: "Koniag" vs "Koniag Management Solutions").
 * `linkKey` = this job's normalized link: when a recorded application IS this job it is not
 * "another title" and nothing is returned — that case belongs to sameJobAppliedVerdict below.
 * @returns {{ name: string, reason: string } | null}
 */
export function findAppliedCompanyInHistory(job = {}, map, { linkKey = "" } = {}) {
  if (!map || typeof map !== "object") return null;
  const company = job.company ?? job.companyName;
  const key = companyHistoryKey(company);
  if (!key) return null;
  const own = historyLinkKey(linkKey);
  let stored = historyKeyIndex(map).get(key);
  if (stored === undefined) {
    stored = Object.keys(map).find(
      (k) =>
        companyNamesMatch(company, map[k]?.name || k) &&
        !(own && historyEntryLinks(map[k]).includes(own))
    );
  }
  if (stored === undefined) return null;
  const entry = map[stored] || {};
  if (own && historyEntryLinks(entry).includes(own)) return null;
  const name = String(entry.name || job.company || job.companyName || "").trim();
  return { name, reason: `already applied ${name} (applied history, other title)` };
}

/* ------------------------------------------------------------------------------------------
 * Manual import (2026-12-02, popup "Add to applied companies"). Applications confirmed only by
 * an Outlook receipt (no Applied row, not on the sheet) never reached the history, so the
 * same-company skip missed their reposts. The user pastes employer names; they are stored in
 * the same per-person map with `src: "manual"` and an ISO `at`, no link. Readers are unchanged.
 * ---------------------------------------------------------------------------------------- */

export const MANUAL_HISTORY_SRC = "manual";

/** "Acme, Inc." must stay one name when the list is comma separated. */
const LEGAL_SUFFIX_ONLY_RE =
  /^(?:inc|incorporated|llc|l\.l\.c|ltd|limited|corp|corporation|co|company|plc|gmbh|lp|llp|pllc|pc|sa|ag|bv|nv)\.?$/i;

/**
 * Company names out of pasted text: one per line, or separated by commas / semicolons.
 * Bullets and "1." numbering are dropped; a lone legal suffix after a comma ("Acme, Inc.")
 * stays with the name before it; the same employer twice (same history key) is kept once.
 * Entries that are not a company name (placeholders, "Inc") are kept so the caller can count
 * them as skipped.
 * @returns {string[]}
 */
export function parseCompanyList(text) {
  const raw = Array.isArray(text) ? text.join("\n") : String(text || "");
  const out = [];
  const seen = new Set();
  for (const line of raw.split(/\r?\n|;/)) {
    const parts = [];
    for (const piece of line.split(",")) {
      const p = piece
        .replace(/^\s*(?:[-*•·]+|\d+[.)])\s*/, "")
        .replace(/\s+/g, " ")
        .trim();
      if (!p) continue;
      if (parts.length && LEGAL_SUFFIX_ONLY_RE.test(p)) {
        parts[parts.length - 1] = `${parts[parts.length - 1]}, ${p}`;
      } else {
        parts.push(p);
      }
    }
    for (const name of parts) {
      const key = companyHistoryKey(name) || `\u0000${name.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(name);
    }
  }
  return out;
}

/**
 * Add pasted employer names to one person's history map as manual entries
 * ({ name, at, src: "manual", link: "" }). Employers already in the map (any source, also an
 * old-style key) are left as they are.
 * @param {object} map one person's map
 * @param {string | string[]} input pasted text or names
 * @returns {{ map: object, added: string[], already: string[], invalid: string[] }} a new map —
 *   the input is not changed
 */
export function importManualCompanies(map, input, { at = "" } = {}) {
  const base = map && typeof map === "object" && !Array.isArray(map) ? map : {};
  const index = historyKeyIndex(base);
  const added = [];
  const already = [];
  const invalid = [];
  for (const name of parseCompanyList(input)) {
    const key = companyHistoryKey(name);
    if (!key) invalid.push(name);
    else if (index.has(key)) already.push(name);
    else added.push(name);
  }
  if (!added.length) return { map: base, added, already, invalid };
  const res = addAppliedCompanies(base, added, { at, src: MANUAL_HISTORY_SRC });
  return { map: res.map, added, already, invalid };
}

/**
 * Remove one manual entry (by stored key, current key or name). Entries from Applied rows or
 * the sheet are never removed here.
 * @returns {{ map: object, removed: string }} removed = the entry's name, "" when nothing changed
 */
export function removeManualCompany(map, keyOrName) {
  const base = map && typeof map === "object" && !Array.isArray(map) ? map : {};
  const want = String(keyOrName || "").trim();
  if (!want) return { map: base, removed: "" };
  const stored = Object.hasOwn(base, want)
    ? want
    : historyKeyIndex(base).get(companyHistoryKey(want));
  const entry = stored !== undefined ? base[stored] : null;
  if (!entry || entry.src !== MANUAL_HISTORY_SRC) return { map: base, removed: "" };
  const out = { ...base };
  delete out[stored];
  return { map: out, removed: String(entry.name || stored) };
}

/**
 * Popup view of one person's map: employer count and the manual entries (newest first).
 * @returns {{ total: number, manual: Array<{ key: string, name: string, at: string }> }}
 */
export function appliedHistorySummary(map) {
  const base = map && typeof map === "object" && !Array.isArray(map) ? map : {};
  const manual = [];
  for (const [key, entry] of Object.entries(base)) {
    if (entry?.src !== MANUAL_HISTORY_SRC) continue;
    manual.push({ key, name: String(entry.name || key), at: String(entry.at || "") });
  }
  manual.sort((a, b) => b.at.localeCompare(a.at) || a.name.localeCompare(b.name));
  return { total: Object.keys(base).length, manual };
}

/* ------------------------------------------------------------------------------------------
 * Same job, earlier run (2026-12-01). A fresh Load from sheet brought 28 jobs back as pending
 * whose link was in the applied history: their Applied mark lived only in the old queue (the
 * link was not on the person's bid tab, so the sheet duplicate check could not know them), and
 * the same-company check exempts the job's own link. This check is not a toggle: a row that is
 * not Applied and carries the link of a recorded application is never built or applied again.
 * Rows the user put back (pre-check restore, forced rebuild) are exempt.
 * ---------------------------------------------------------------------------------------- */

export const SAME_JOB_APPLIED_CODE = "same_job_applied";
export const SAME_JOB_APPLIED_REASON = "already applied (same job, earlier run)";

/**
 * History entry that recorded `link` (normalized job link; case does not matter) as applied.
 * @returns {{ name: string, at: string, reason: string } | null}
 */
export function findAppliedSameJobInHistory(map, link) {
  const want = historyLinkKey(link);
  if (!want || !map || typeof map !== "object" || Array.isArray(map)) return null;
  for (const stored of Object.keys(map)) {
    const entry = map[stored];
    if (!entry || typeof entry !== "object" || !historyEntryLinks(entry).includes(want)) continue;
    return {
      name: String(entry.name || "").trim(),
      at: String(entry.at || ""),
      reason: SAME_JOB_APPLIED_REASON
    };
  }
  return null;
}

/**
 * Pre-check verdict (same shape as the other row checks) for one queue row against the
 * person's history map. Never for Applied, restored (`precheckOverride`) or forced rows.
 * @param {{ linkKey?: string }} [opts] the row's normalized job link (default: job.jdLink)
 */
export function sameJobAppliedVerdict(job, map, { linkKey = "" } = {}) {
  const none = { skip: false, code: "", reason: "" };
  if (!job || job.applied || job.forceRebuild || job.precheckOverride) return none;
  const hit = findAppliedSameJobInHistory(map, linkKey || job.jdLink || "");
  return hit ? { skip: true, code: SAME_JOB_APPLIED_CODE, reason: hit.reason } : none;
}
