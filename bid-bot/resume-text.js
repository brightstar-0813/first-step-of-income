/**
 * Convert pasted plain-text / Markdown resumes into the JSON shape templates expect.
 * Also accepts paste that is already resume JSON.
 */
import { extractProfileFromResumeText } from "./resume-profile.js";
import {
  extractResumeJson,
  extractResumeJsonRaw,
  isMinimallySaveableResume,
  isUsableResumeJson,
  sanitizeResumeData
} from "./resume-json.js";

const SECTION_ALIASES = [
  { key: "profile", re: /^(profile|summary|professional\s+summary|objective|about(\s+me)?)$/i },
  {
    key: "technicalSummary",
    re: /^(technical\s+summary|highlights|key\s+highlights|accomplishments|achievements)$/i
  },
  {
    key: "skills",
    re: /^(?:(?:core\s+)?(?:technical\s+)?skills|technical\s+expertise|core\s+competencies|technologies|tech\s+stack)$/i
  },
  {
    key: "experience",
    re: /^(experience|work\s+experience|professional\s+experience|employment(\s+history)?|work\s+history|career\s+history)$/i
  },
  { key: "education", re: /^(education|academic|academics)$/i },
  // Exact "Certification(s)"/"Licenses"/"Licences"/"Credentials", or prefixed plural headings
  // (Salesforce Certifications, Professional Certifications, Licenses & Certifications).
  // Prefixed form requires plural "Certifications" so "CompTIA Security+ Certification"
  // stays a credential line, not a section title.
  {
    key: "certifications",
    re: /^(?:certifications?|licen[cs]es?(?:\s*(?:&|and)\s*certifications)?|credentials?|(?:[\w.&'/+\-]+\s+){1,3}certifications)$/i
  },
  // "Projects", "Technical Projects", "Selected Projects", "Project Experience", …
  {
    key: "projects",
    re: /^(?:(?:technical|personal|key|selected|notable|relevant|academic|major|side|featured|recent|independent)\s+)?projects?(?:\s+experience)?$|^project\s+(?:experience|highlights|work|portfolio)$/i
  }
];

const DATE_RANGE_RE =
  /(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+)?(?:19|20)\d{2}\s*[-–—to]+\s*(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+)?(?:(?:19|20)\d{2}|present|current|now)/i;

/** Strip Markdown wrappers so section/role detection sees clean labels. */
function stripMarkdownDecor(line) {
  let t = String(line || "").trim();
  // ATX headings: ## Title / ### Role
  t = t.replace(/^#{1,6}\s+/, "");
  // Bold/italic wrappers around a whole line
  t = t.replace(/^\*\*(.+)\*\*$/, "$1").replace(/^__(.+)__$/, "$1");
  t = t.replace(/^\*(.+)\*$/, "$1").replace(/^_(.+)_$/, "$1");
  // Markdown links: [label](url) → label (or url for mailto/http if label empty)
  t = t.replace(/\[([^\]]*)\]\(([^)]+)\)/g, (_, label, url) => {
    const lab = String(label || "").trim();
    const u = String(url || "").trim();
    if (lab) return lab;
    return u.replace(/^mailto:/i, "");
  });
  // Bare markdown emphasis leftovers
  t = t.replace(/\*\*/g, "").replace(/__/g, "");
  return t.trim();
}

function normalizeContactLine(line) {
  return stripMarkdownDecor(line)
    .replace(/\|\s*LinkedIn:\s*/i, " | ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Lines shaped like a document title, never a person ("# Resume", "Curriculum Vitae"). */
const DOC_TITLE_LINE_RE = /^(r[eé]sum[eé]|curriculum\s+vitae|cv)$/i;

/** Heading / bold wrappers off the first lines only; the body keeps its Markdown. */
function stripHeaderMarkdown(text, maxLines = 15) {
  const lines = String(text || "").split("\n");
  return lines.map((l, i) => (i < maxLines ? stripMarkdownDecor(l) : l)).join("\n");
}

/**
 * Last-resort name for a paste whose header the strict detector rejected
 * (lowercase, Markdown-wrapped, unusual casing). Only a short, letters-only
 * line near the top qualifies; titles, section headers, and contact lines never do.
 */
function firstLineNameCandidate(text) {
  const lines = String(text || "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .slice(0, 12);
  for (const line of lines) {
    const t = stripMarkdownDecor(line).replace(/\s+/g, " ").trim();
    if (!t || DOC_TITLE_LINE_RE.test(t)) continue;
    if (looksLikeSectionHeader(line)) return "";
    if (t.length < 4 || t.length > 60) return "";
    const words = t.split(" ");
    if (words.length < 2 || words.length > 5) return "";
    if (!words.every((w) => /^[\p{L}][\p{L}'’.\-]*$/u.test(w))) return "";
    if (looksLikeJobTitle(t) || isCorporateSuffixLine(t)) return "";
    return t;
  }
  return "";
}

/** True for a bare section title ("EDUCATION", "## Skills"); never content. */
export function isKnownSectionHeader(line, opts = {}) {
  return looksLikeSectionHeader(line, opts);
}

function linesOf(text) {
  return String(text || "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((l) => l.replace(/\s+$/g, ""));
}

function compactBlankLines(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const t = lines[i];
    if (!String(t).trim()) {
      if (out.length && String(out[out.length - 1]).trim()) out.push("");
      continue;
    }
    out.push(t);
  }
  while (out.length && !String(out[out.length - 1]).trim()) out.pop();
  return out;
}

function headerLabel(line) {
  return stripMarkdownDecor(line)
    .replace(/[:：]\s*$/, "")
    .replace(/^\*+|\*+$/g, "")
    .trim();
}

/**
 * Sections the resume model has no field for. Only recognised when the caller opts in
 * (`keepExtraSections`); otherwise they keep leaking into the previous section as before.
 */
const EXTRA_SECTION_RE =
  /^(?:awards?(?:\s*(?:&|and)\s*honou?rs?)?|honou?rs?(?:\s*(?:&|and)\s*awards?)?|languages?|volunteer(?:ing)?(?:\s+(?:work|experience))?|publications?|interests?|hobbies|(?:professional\s+)?training|courses|affiliations?|memberships?|patents?|references?|leadership|activities|extracurricular(?:\s+activities)?|speaking(?:\s+engagements)?|presentations?|additional(?:\s+information)?|other|personal(?:\s+information)?|clearances?(?:\s*(?:&|and)\s*investigations?)?|security\s+clearance|(?:open[\s-]?source|opensource)(?:\s+contributions?)?|contributions?|conferences?|workshops?|research(?:\s+(?:experience|projects|interests))?|portfolio|hackathons?|community(?:\s+service)?|boards?(?:\s+(?:and|&)\s+committees?)?|professional\s+development)$/i;

/**
 * Hint words for ALL-CAPS / Markdown labels that are not in EXTRA_SECTION_RE exactly
 * (e.g. "OPEN SOURCE WORK", "INDUSTRY LICENCES"). Kept tight so company names stay content.
 */
const EXTRA_SECTION_HINT_RE =
  /\b(?:projects?|licen[cs]es?|awards?|honou?rs?|languages?|volunteer(?:ing)?|publications?|interests?|hobbies|training|courses|affiliations?|memberships?|patents?|references?|leadership|activities|clearances?|conferences?|workshops?|research|opensource|open[\s-]?source|contributions?|speaking|presentations?|portfolio|hackathons?|community|committees?|credentials?)\b/i;

/**
 * Unknown titled block when extras are opted in: Markdown ## headings, or short ALL-CAPS
 * labels that contain a section-like hint word. Never used for core aliases.
 */
function looksLikeUnknownExtraHeader(line, label) {
  const t = label || headerLabel(line);
  if (!t || t.length > 48) return false;
  if (/[.?!]$/.test(t)) return false;
  if (t.split(/\s+/).length > 5) return false;
  if (DOC_TITLE_LINE_RE.test(t)) return false;
  const raw = String(line || "").trim();
  // ## / # only — ### is often a role/company line inside Experience.
  if (/^#{1,2}\s+\S/.test(raw) && EXTRA_SECTION_HINT_RE.test(t)) return true;
  const letters = t.replace(/[^A-Za-z\s]/g, "");
  const isAllCaps = letters.length >= 4 && letters === letters.toUpperCase() && !/[a-z]/.test(t);
  return isAllCaps && EXTRA_SECTION_HINT_RE.test(t);
}

function looksLikeSectionHeader(line, { extras = false } = {}) {
  const t = headerLabel(line);
  if (!t || t.length > 64) return false;
  if (/[.?!]$/.test(t)) return false;
  if (t.split(/\s+/).length > 6) return false;
  // Markdown heading markers strongly suggest a section/role title
  const raw = String(line || "").trim();
  if (/^#{1,2}\s+\S/.test(raw) && SECTION_ALIASES.some((s) => s.re.test(t))) return true;
  if (SECTION_ALIASES.some((s) => s.re.test(t))) return true;
  if (!extras) return false;
  if (EXTRA_SECTION_RE.test(t)) return true;
  return looksLikeUnknownExtraHeader(line, t);
}

function sectionKeyFor(line, { extras = false } = {}) {
  const t = headerLabel(line);
  const hit = SECTION_ALIASES.find((s) => s.re.test(t));
  if (hit) {
    // Projects have no first-class template field — keep the source title as an extra block.
    if (extras && hit.key === "projects") return `extra:${t}`;
    return hit.key;
  }
  if (!extras) return "";
  if (EXTRA_SECTION_RE.test(t) || looksLikeUnknownExtraHeader(line, t)) return `extra:${t}`;
  return "";
}

function stripBullet(line) {
  return stripMarkdownDecor(line)
    .replace(/^[-–—*•●○▪▸►➤]\s+/, "")
    .replace(/^\d+[.)]\s+/, "")
    .trim();
}

function isBulletLine(line) {
  const t = String(line || "").trim();
  return /^[-–—*•●○▪▸►➤]\s+\S/.test(t) || /^\d+[.)]\s+\S/.test(t);
}

function isMarkdownTableSep(line) {
  const t = String(line || "").trim();
  return /^\|?[\s|:.-]+\|[\s|:.-]+/.test(t) && !/[A-Za-z0-9]/.test(t.replace(/\|/g, ""));
}

function isMarkdownTableRow(line) {
  const t = String(line || "").trim();
  if (!t.includes("|")) return false;
  if (isMarkdownTableSep(t)) return false;
  // Real MD tables almost always start/end with a pipe. Avoid "| location" meta lines.
  if (!/^\|/.test(t) && !/\|$/.test(t)) return false;
  const cells = splitTableCells(t);
  return cells.length >= 2 && cells.some((c) => c.length > 0);
}

function splitTableCells(line) {
  return String(line || "")
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => stripMarkdownDecor(c).trim());
}

function splitSections(text, opts = {}) {
  const lines = compactBlankLines(linesOf(text));
  const sections = { preamble: [] };
  let current = "preamble";
  for (const line of lines) {
    if (looksLikeSectionHeader(line, opts)) {
      current = sectionKeyFor(line, opts) || current;
      if (!sections[current]) sections[current] = [];
      continue; // never keep the section title as content
    }
    if (!sections[current]) sections[current] = [];
    sections[current].push(line);
  }
  return sections;
}

function paragraphsFrom(lines) {
  const blocks = [];
  let buf = [];
  const flush = () => {
    const t = buf.join(" ").replace(/\s+/g, " ").trim();
    if (t) blocks.push(t);
    buf = [];
  };
  for (const line of lines || []) {
    const raw = String(line);
    if (!raw.trim()) {
      flush();
      continue;
    }
    if (isMarkdownTableRow(raw) || isMarkdownTableSep(raw)) {
      flush();
      continue;
    }
    if (isBulletLine(raw)) {
      flush();
      const b = stripBullet(raw);
      if (b) blocks.push(b);
      continue;
    }
    buf.push(stripMarkdownDecor(raw));
  }
  flush();
  return blocks;
}

function splitTsvCells(line) {
  const raw = String(line || "");
  if (/\t/.test(raw)) {
    return raw
      .split(/\t+/)
      .map((c) => stripMarkdownDecor(c).trim())
      .filter(Boolean);
  }
  // Two-or-more spaces as a soft column break (Word/Docs paste).
  const spaced = raw.match(/^(.{2,60}?)\s{2,}(.+)$/);
  if (spaced) {
    return [stripMarkdownDecor(spaced[1]).trim(), stripMarkdownDecor(spaced[2]).trim()].filter(Boolean);
  }
  return [];
}

function isSkillsHeaderRow(category, items) {
  return (
    /^category$/i.test(category) ||
    (/^technologies?/i.test(category) && /skills?/i.test(items)) ||
    (/^category$/i.test(category) && /technologies?|skills?/i.test(items)) ||
    (/^technologies?\s*\/?\s*skills?$/i.test(items) && /^category$/i.test(category))
  );
}

/** A lone header cell from a two-column skills table ("Category", "Technologies / Skills"). */
function isSkillsHeaderCell(text) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  return (
    /^category$/i.test(t) ||
    /^technolog(?:y|ies)\s*(?:\/|&|and|\|)?\s*skills?$/i.test(t) ||
    /^skills?\s*(?:\/|&|and|\|)\s*technolog(?:y|ies)$/i.test(t)
  );
}

const MAX_SKILL_ITEMS_LEN = 4000;
const MAX_SKILL_CATEGORY_LEN = 96;
const MAX_CATEGORY_CHARS = 56;
const MAX_CATEGORY_WORDS = 7;
// "Salesforce Clouds – Sales Cloud, Service Cloud" — spaced dash as a column break.
const SKILL_DASH_RE = /^(.{2,72}?)\s+[-–—]\s+(.+)$/;

/**
 * A bare line shaped like a category cell ("Salesforce Clouds", "DevOps & CI/CD")
 * rather than a list of technologies.
 */
function looksLikeSkillCategoryCell(text) {
  const t = String(text || "").trim();
  if (!t || t.length > MAX_CATEGORY_CHARS) return false;
  if (/[,;:]/.test(t)) return false; // item lists carry separators; category labels do not
  if (/[.!?]$/.test(t)) return false; // a sentence, not a label
  if (!/^[A-Z0-9]/.test(t)) return false; // cells are Title Case or acronyms
  return t.split(/\s+/).length <= MAX_CATEGORY_WORDS;
}

/** A bare line shaped like the technologies cell that belongs to a category. */
function looksLikeSkillItemsCell(text) {
  const t = String(text || "").trim();
  if (!t) return false;
  if (/[,;]/.test(t)) return true;
  return t.length > MAX_CATEGORY_CHARS || t.split(/\s+/).length > MAX_CATEGORY_WORDS;
}

/**
 * Classify one skills line: a resolved {category, items} pair, a bare table cell
 * awaiting its partner, or null for separators and header cells.
 */
function skillLineToToken(line) {
  const t = String(line).trim();
  if (!t || isMarkdownTableSep(t)) return null;

  if (isMarkdownTableRow(t)) {
    const cells = splitTableCells(t);
    if (cells.length < 2) return null;
    return { kind: "pair", category: cells[0], items: cells.slice(1).join(", ") };
  }

  const tsv = splitTsvCells(t);
  // Reject rows where "category" looks like a duty sentence.
  if (tsv.length >= 2 && tsv[0].length <= 72 && !/[.]$/.test(tsv[0])) {
    return { kind: "pair", category: tsv[0], items: tsv.slice(1).join(", ") };
  }

  const cleaned = stripBullet(t);
  if (!cleaned) return null;

  const colon = cleaned.match(/^([^:]{2,72}):\s*(.+)$/);
  if (colon) return { kind: "pair", category: colon[1].trim(), items: colon[2].trim() };

  const pipe = cleaned.match(/^([^|]{2,72})\|\s*(.+)$/);
  if (pipe) return { kind: "pair", category: pipe[1].trim(), items: pipe[2].trim() };

  const dash = cleaned.match(SKILL_DASH_RE);
  if (dash && looksLikeSkillCategoryCell(dash[1]) && looksLikeSkillItemsCell(dash[2])) {
    return { kind: "pair", category: dash[1].trim(), items: dash[2].trim() };
  }

  if (isSkillsHeaderCell(cleaned)) return null;
  return { kind: "cell", text: cleaned };
}

/**
 * Skills accept every shape a resume paste arrives in: Markdown or TSV table rows,
 * "Category: items" lines, pipe/dash separators, a plain comma list — and tables
 * copied out of a PDF, which land one cell per line and must be re-paired here.
 */
function parseSkills(lines) {
  const tokens = [];
  for (const line of lines || []) {
    const token = skillLineToToken(line);
    if (token) tokens.push(token);
  }

  const out = [];
  const pushSkillRow = (category, items, { anon = false } = {}) => {
    const cat = String(category || "").trim().slice(0, MAX_SKILL_CATEGORY_LEN);
    const rowItems = String(items || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_SKILL_ITEMS_LEN);
    if (!cat && !rowItems) return;
    if (isSkillsHeaderRow(cat, rowItems)) return;
    out.push({ category: cat || "Skills", items: rowItems, anon });
  };

  // Once one bare pair resolves, the paste is a cell-per-line table: pair the rest freely.
  let cellPairing = false;

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.kind === "pair") {
      pushSkillRow(token.category, token.items);
      continue;
    }

    const next = tokens[i + 1];
    const nextIsPartner =
      next?.kind === "cell" &&
      (cellPairing
        ? !looksLikeSkillCategoryCell(next.text) || looksLikeSkillItemsCell(next.text)
        : looksLikeSkillItemsCell(next.text) && !looksLikeSkillCategoryCell(next.text));

    if (looksLikeSkillCategoryCell(token.text) && nextIsPartner) {
      pushSkillRow(token.text, next.text);
      cellPairing = true;
      i += 1;
      continue;
    }

    // A wrapped items cell continues the row above — join with a space so a list
    // broken mid-item ("… Named" / "Credentials, OAuth") knits back together.
    const prev = out[out.length - 1];
    if (prev && !prev.anon && !looksLikeSkillCategoryCell(token.text)) {
      prev.items = `${prev.items} ${token.text}`.replace(/\s+/g, " ").trim().slice(0, MAX_SKILL_ITEMS_LEN);
      continue;
    }

    pushSkillRow("", token.text, { anon: true });
  }

  // Merge only anonymous single-line leftovers — never collapse real category rows.
  const rows =
    out.length > 1 && out.every((r) => r.anon)
      ? [{ category: "Skills", items: out.map((r) => r.items).join(", ").slice(0, MAX_SKILL_ITEMS_LEN) }]
      : out;

  return rows
    .filter((r) => r.category || r.items)
    .map((r) => ({ category: r.category, items: r.items }));
}

const EDU_LOCATION_RE =
  /,\s*[A-Z]{2}\b|united states|\busa\b|brazil|philippines|hong kong|michigan|california|texas|illinois|pernambuco|recife|colorado|new york|cavite/i;
const EDU_PLACE_LINE_RE = /^[A-Z][A-Za-z .'-]+(?:,\s*[A-Z][A-Za-z .'-]+)+$/;
const EDU_YEAR_RANGE_RE =
  /(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+)?(?:19|20)\d{2}\s*[-–—]\s*(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+)?(?:(?:19|20)\d{2}|present)/i;

function isSchoolLine(p) {
  return /university|college|school|institute|academy/i.test(p);
}

function isDegreeLine(p) {
  const t = String(p || "").trim();
  if (!t) return false;
  // "Cambridge, MA" / "Jackson, MS" are city-state lines, not M.A. / M.S. degrees.
  if (/,\s*[A-Z]{2}\b/.test(t) && !/\b(bachelor|master|diploma|mba|ph\.?d\.?)\b/i.test(t)) return false;
  return /\b(b\.?s\.?|b\.?a\.?|m\.?s\.?|m\.?a\.?|ph\.?d\.?|mba|bachelor|master|diploma)\b/i.test(t);
}

function isEduCityLine(p) {
  const t = String(p || "").trim();
  if (!t || isSchoolLine(t) || isDegreeLine(t)) return false;
  return EDU_LOCATION_RE.test(t) || (EDU_PLACE_LINE_RE.test(t) && t.length < 60);
}

function isEduDateLine(p) {
  const t = String(p || "").trim();
  if (!t) return false;
  return DATE_RANGE_RE.test(t) || EDU_YEAR_RANGE_RE.test(t) || /^(?:19|20)\d{2}$/.test(t);
}

function parseEducation(lines) {
  const blocks = [];
  let buf = [];
  for (const line of lines || []) {
    if (!String(line).trim()) {
      if (buf.length) {
        blocks.push(buf);
        buf = [];
      }
      continue;
    }
    buf.push(stripMarkdownDecor(line));
  }
  if (buf.length) blocks.push(buf);
  if (!blocks.length) return [];

  // Merge split school / degree blocks separated by blank lines.
  const merged = [];
  for (let i = 0; i < blocks.length; i++) {
    const cur = blocks[i];
    const next = blocks[i + 1];
    const schoolOnly = cur.length === 1 && isSchoolLine(cur[0]) && !isDegreeLine(cur[0]);
    const degreeOnly = cur.length >= 1 && isDegreeLine(cur[0]) && !cur.some(isSchoolLine);
    if (schoolOnly && next) {
      merged.push([cur[0], ...next]);
      i++;
      continue;
    }
    if (degreeOnly && next && next.some(isSchoolLine)) {
      merged.push([...cur, ...next]);
      i++;
      continue;
    }
    merged.push(cur);
  }

  // Word/PDF pastes often blank-line school, city, and dates into separate blocks.
  // Fold location/date-only leftovers into the preceding school/degree entry.
  const folded = [];
  for (const cur of merged) {
    const hasIdentity = cur.some((p) => isSchoolLine(p) || isDegreeLine(p));
    const metaOnly = cur.length > 0 && !hasIdentity && cur.every((p) => isEduCityLine(p) || isEduDateLine(p));
    if (metaOnly && folded.length) {
      folded[folded.length - 1].push(...cur);
      continue;
    }
    folded.push([...cur]);
  }

  return folded
    .map((rawParts) => {
      // Expand "School | Degree | City | Dates" pastes into discrete fields so the
      // whole line is not treated as one degree (and dates are not left in details).
      const parts = [];
      for (const part of rawParts) {
        if (/\s*\|\s*/.test(part)) {
          parts.push(
            ...String(part)
              .split(/\s*\|\s*/)
              .map((b) => b.trim())
              .filter(Boolean)
          );
        } else {
          parts.push(part);
        }
      }
      const joined = parts.join(" | ");
      const year = (joined.match(EDU_YEAR_RANGE_RE) || joined.match(/\b((?:19|20)\d{2})\b/) || [])[0] || "";
      const degree = parts.find((p) => isDegreeLine(p)) || "";
      let school =
        parts.find((p) => isSchoolLine(p) && p !== degree) ||
        // Degree-first blocks: school is usually the next non-degree, non-date, non-city line
        parts.find(
          (p) =>
            p !== degree &&
            p !== year &&
            !isEduDateLine(p) &&
            !isEduCityLine(p) &&
            !/^(remote|hybrid|on-?site)$/i.test(p) &&
            p.length < 80 &&
            !/[.]$/.test(p) &&
            !/\b(bachelor|master|diploma|computer science|honou?rs?|upper division|lower division)\b/i.test(p)
        ) ||
        "";
      // Never mirror the degree into school (causes duplicate bold/regular lines on PDF).
      if (school && degree && school.toLowerCase() === degree.toLowerCase()) school = "";
      if (
        !school &&
        parts[0] &&
        parts[0] !== degree &&
        !isEduDateLine(parts[0]) &&
        !isEduCityLine(parts[0]) &&
        !isDegreeLine(parts[0])
      ) {
        school = parts[0];
      }
      const honours =
        parts.find(
          (p) =>
            p !== school &&
            p !== degree &&
            p !== year &&
            /\b(honou?rs?|cum laude|distinction|upper division|lower division)\b/i.test(p)
        ) || "";
      let details =
        parts.find(
          (p) => p !== school && p !== degree && p !== year && p !== honours && isEduCityLine(p)
        ) ||
        honours ||
        "";
      // Location must not retain the date range (templates also render edu.year).
      details = stripEducationDateFromPlace(details);
      return {
        school: String(school).slice(0, 120),
        degree: String(degree).slice(0, 120),
        year: String(year).slice(0, 40),
        details: String(details).slice(0, 80)
      };
    })
    .filter((edu) => edu.school || edu.degree);
}

/** Drop date-range segments from an education place string (avoids duplicate years on PDF). */
function stripEducationDateFromPlace(text) {
  const raw = String(text || "").trim();
  if (!raw) return "";
  return raw
    .split(/\s*\|\s*/)
    .map((b) => b.trim())
    .filter(Boolean)
    .filter((b) => !isEduDateLine(b))
    .map((b) =>
      b
        .replace(EDU_YEAR_RANGE_RE, "")
        .replace(/\s*[|–—,-]\s*$/g, "")
        .replace(/^\s*[|–—,-]\s*/g, "")
        .trim()
    )
    .filter(Boolean)
    .join(", ");
}

/** True for "None.", "N/A", or disclaimer prose that must not become a cert bullet. */
function isCertNonCredentialLine(label) {
  const t = String(label || "").replace(/\s+/g, " ").trim();
  if (!t) return true;
  if (/^(none|n\/?a|no|nil|not\s+applicable)\.?$/i.test(t)) return true;
  if (/^no\b.{0,120}\bcertifications?\b/i.test(t)) return true;
  if (/linkedin\.com/i.test(t)) return true;
  return false;
}

/**
 * One credential per non-empty line. Never join disclaimer prose onto the prior bullet,
 * and never keep "None." / "N/A" as a certification.
 */
function parseCerts(lines) {
  const out = [];
  for (const line of lines || []) {
    const label = stripBullet(line).replace(/\s+/g, " ").trim();
    if (!label || isCertNonCredentialLine(label)) continue;
    out.push(label);
  }
  const hasSf = out.some((c) => /salesforce\s+certified/i.test(c));
  return hasSf ? out.filter((c) => !/linkedin/i.test(c)) : out;
}

/**
 * Authoritative master-resume certifications.
 * `explicitEmpty` is true when a Certifications section exists but lists None / N/A / disclaimer only —
 * callers must clear AI-invented certs in that case.
 */
export function extractMasterCertifications(text) {
  const raw = String(text || "").trim();
  if (!raw) return { certifications: [], explicitEmpty: false, hasSection: false };
  const sections = splitSections(raw, { extras: true });
  const hasSection = Object.prototype.hasOwnProperty.call(sections, "certifications");
  if (!hasSection) return { certifications: [], explicitEmpty: false, hasSection: false };
  const lines = sections.certifications || [];
  const certifications = parseCerts(lines);
  if (certifications.length) return { certifications, explicitEmpty: false, hasSection: true };
  const body = lines.map((l) => stripBullet(l).replace(/\s+/g, " ").trim()).filter(Boolean);
  const onlyPlaceholders = !body.length || body.every(isCertNonCredentialLine);
  return { certifications: [], explicitEmpty: onlyPlaceholders, hasSection: true };
}

/** Certification labels from the source resume text (same parser as pasted resumes). */
export function certificationsFromSourceText(text) {
  return extractMasterCertifications(text).certifications;
}

/** Count non-empty certification entries on a resume object. */
export function countCertifications(resumeData) {
  return Array.isArray(resumeData?.certifications)
    ? resumeData.certifications.filter(Boolean).length
    : 0;
}

/**
 * Certifications that get printed.
 * Generated resumes lock to the master list (same result as enforceMasterCertifications
 * for a master-resume string). A pasted style export sets `preserveCertifications`
 * so the preview lines, including issuers, are not replaced.
 */
export function certificationsForOutput(
  resumeData,
  { masterText = "", preserveCertifications = false } = {}
) {
  if (!resumeData || typeof resumeData !== "object" || Array.isArray(resumeData)) return resumeData;
  if (preserveCertifications) return resumeData;
  const extracted = extractMasterCertifications(masterText);
  if (extracted.explicitEmpty) return { ...resumeData, certifications: [] };
  if (extracted.certifications.length) {
    return { ...resumeData, certifications: extracted.certifications };
  }
  return resumeData;
}

/**
 * Lock (or preserve) certifications and return a short status note for the UI.
 * @returns {{ data: object, note: string, before: number, after: number, masterCount: number }}
 */
export function applyCertificationsForOutput(
  resumeData,
  { masterText = "", preserveCertifications = false } = {}
) {
  const before = countCertifications(resumeData);
  const masterCount = extractMasterCertifications(masterText).certifications.length;
  const data = certificationsForOutput(resumeData, { masterText, preserveCertifications });
  const after = countCertifications(data);
  let note = `${after} certification${after === 1 ? "" : "s"}`;
  if (preserveCertifications) {
    note = `${after} certification${after === 1 ? "" : "s"} kept from preview`;
  } else if (masterCount > 0 && after < masterCount) {
    note = `warning: master has ${masterCount} certifications, output has ${after}`;
  } else if (masterCount > 0 && before !== after) {
    note = `locked ${after} certifications from master (was ${before})`;
  } else if (masterCount > 0) {
    note = `${after} certification${after === 1 ? "" : "s"} from master`;
  }
  return { data, note, before, after, masterCount };
}

/** Comparable name of a certification: the part before the issuer, lowercased, letters and digits only. */
function certNameKey(value) {
  const label = typeof value === "string" || typeof value === "number"
    ? String(value)
    : String(
        value?.name ||
          value?.title ||
          value?.certification ||
          value?.label ||
          value?.credential ||
          value?.text ||
          ""
      );
  return label
    .split(/\s+[—–|-]\s+/)[0]
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** True when keys match without treating "developer i" as covering "developer ii". */
function certKeysMatch(have, key) {
  if (!have || !key) return false;
  if (have === key) return true;
  if (Math.min(key.length, have.length) < 8) return false;
  const [shorter, longer] = have.length <= key.length ? [have, key] : [key, have];
  if (!longer.includes(shorter)) return false;
  if (longer.startsWith(shorter)) {
    const rest = longer.slice(shorter.length).trim();
    // Prefix + Roman/Arabic numeral → different credentials (PD I vs PD II).
    if (/^(i{1,3}|iv|v|vi{0,3}|ix|x|\d+)\b/i.test(rest)) return false;
  }
  return true;
}

/**
 * Append source certifications the draft left out. Matching is by name, so an AI
 * reply that shortens "X — Issuer" to "X" still counts as present.
 * Returns the (new) resume data plus the labels that were added.
 */
export function mergeMissingCertifications(resumeData, sourceCerts) {
  const source = (Array.isArray(sourceCerts) ? sourceCerts : []).filter(Boolean);
  const current = Array.isArray(resumeData?.certifications) ? resumeData.certifications : [];
  if (!source.length) return { data: resumeData, added: [] };
  const haveKeys = current.map(certNameKey).filter(Boolean);
  const added = [];
  for (const label of source) {
    const key = certNameKey(label);
    if (!key) continue;
    const present = haveKeys.some((have) => certKeysMatch(have, key));
    if (present) continue;
    added.push(String(label).trim());
    haveKeys.push(key);
  }
  if (!added.length) return { data: resumeData, added };
  return {
    data: { ...resumeData, certifications: [...current, ...added] },
    added
  };
}

const TITLE_WORD_RE =
  /\b(engineer|developer|architect|specialist|administrator|consultant|manager|analyst|lead|director|intern|principal|staff|owner|scientist|designer|coordinator|associate|founder|head|officer|president|vp|svp|evp|avp|chief|ceo|cfo|cto|coo|cio|controller|comptroller|accountant|treasurer|auditor|partner|banker|advisor|adviser|executive|supervisor|representative|strategist|planner|underwriter|trader|broker|assistant|clerk|technician|recruiter|generalist|economist|actuary|attorney|counsel|paralegal)\b/i;

/** True when a pipe/meta segment is only a date range (e.g. "September 2024 – Present"). */
function isDateRangeSegment(seg) {
  const t = String(seg || "").trim();
  if (!t || !DATE_RANGE_RE.test(t)) return false;
  return new RegExp(`^${DATE_RANGE_RE.source}$`, "i").test(t);
}

/**
 * Peel a trailing date-range segment from pipe bits.
 * "A | B | Sep 2024 – Present" → { bits: ["A","B"], dates: "Sep 2024 – Present" }
 */
function peelTrailingDateBits(bits) {
  const parts = Array.isArray(bits) ? bits.slice() : [];
  if (!parts.length) return { bits: parts, dates: "" };
  const last = parts[parts.length - 1];
  if (!isDateRangeSegment(last)) return { bits: parts, dates: "" };
  const dateMatch = last.match(DATE_RANGE_RE);
  return {
    bits: parts.slice(0, -1),
    dates: dateMatch ? dateMatch[0].trim() : last.trim()
  };
}

function looksLikeJobTitle(line) {
  const t = stripMarkdownDecor(line);
  if (!t || t.length > 120 || t.length < 4) return false;
  if (DATE_RANGE_RE.test(t)) return false;
  if (/[.]$/.test(t) && t.length > 40) return false;
  if (isCorporateSuffixLine(t)) return false;
  // Require a role keyword — bare company names like "Intrado" must not count as titles.
  if (!TITLE_WORD_RE.test(t)) return false;
  const words = t.split(/\s+/);
  return words.length <= 14;
}

function isCorporateSuffixLine(line) {
  const t = stripMarkdownDecor(line);
  return /\b(inc|llc|corp|corporation|ltd|limited|co|company|plc|gmbh|s\.?a\.?)\.?\s*$/i.test(t);
}

function looksLikeCompanyLine(line) {
  const t = stripMarkdownDecor(line);
  if (!t || t.length > 80 || t.length < 2) return false;
  if (DATE_RANGE_RE.test(t)) return false;
  if (looksLikeJobTitle(t)) return false;
  // Allow "Smart Park Inc." / "Intrado Life & Safety Inc." — reject other sentence-ending periods.
  if (/[.]$/.test(t) && !isCorporateSuffixLine(t)) return false;
  if (/^(remote|hybrid|on-?site)$/i.test(t)) return false;
  if (isLocationLine(t)) return false;
  return t.split(/\s+/).length <= 10;
}

const GEO_LOCATION_ANCHOR_RE =
  /\b(remote|hybrid|on-?site|usa|u\.?s\.?a\.?|united states|united kingdom|brazil|canada|india|germany|australia|philippines|hong kong|pennsylvania|colorado|cavite|california|texas|illinois|pernambuco|recife|new york|longmont|philadelphia|imus|sheung wan)\b/i;

const WORK_MODE_RE = /^(remote|hybrid|on-?site)$/i;

function isWorkModeSegment(seg) {
  return WORK_MODE_RE.test(String(seg || "").trim());
}

/** Place or work-mode fragment inside a pipe-separated role meta line. */
function isPlaceOrModeSegment(seg) {
  const t = String(seg || "").trim();
  if (!t || t.length > 80) return false;
  if (isWorkModeSegment(t)) return true;
  if (DATE_RANGE_RE.test(t) || looksLikeJobTitle(t)) return false;
  if (GEO_LOCATION_ANCHOR_RE.test(t)) return true;
  return /^[A-Za-z .'-]+,\s*[A-Za-z .'-]+/.test(t) && t.length < 80;
}

/**
 * "Deliveroo | London, United Kingdom | Remote" → company + location.
 * Also accepts a trailing date: "Venatus | London | Remote | September 2024 – Present".
 * Pure place lines ("London, United Kingdom | Remote") return null.
 */
function splitCompanyLocationPipeLine(line) {
  const t = stripMarkdownDecor(line);
  if (!t || !/\s*\|\s*/.test(t) || t.length > 160) return null;
  const rawBits = t
    .split(/\s*\|\s*/)
    .map((b) => b.trim())
    .filter(Boolean);
  if (rawBits.length < 2) return null;
  const { bits, dates } = peelTrailingDateBits(rawBits);
  if (bits.length < 2) return null;
  const first = bits[0];
  const rest = bits.slice(1);
  if (!first || looksLikeJobTitle(first) || DATE_RANGE_RE.test(first)) return null;
  if (isPlaceOrModeSegment(first) || isBareLocationLine(first)) return null;
  if (!rest.every(isPlaceOrModeSegment)) return null;
  if (first.split(/\s+/).length > 10) return null;
  return {
    company: first.slice(0, 120),
    location: rest.join(" | ").slice(0, 120),
    dates: dates.slice(0, 60)
  };
}

/**
 * "Minneapolis, Minnesota, United States | Remote | October 2021 – July 2024"
 * → location + optional dates (no company).
 */
function splitLocationDatePipeLine(line) {
  const t = stripMarkdownDecor(line);
  if (!t || !/\s*\|\s*/.test(t) || t.length > 160) return null;
  const rawBits = t
    .split(/\s*\|\s*/)
    .map((b) => b.trim())
    .filter(Boolean);
  if (rawBits.length < 2) return null;
  const { bits, dates } = peelTrailingDateBits(rawBits);
  if (!bits.length) return null;
  if (!bits.every(isPlaceOrModeSegment)) return null;
  if (bits.some((b) => looksLikeJobTitle(b))) return null;
  return {
    location: bits.join(" | ").slice(0, 120),
    dates: dates.slice(0, 60)
  };
}

/** Location heuristics without consulting company-pipe (avoids recursion). */
function isBareLocationLine(line) {
  const t = stripMarkdownDecor(line);
  if (!t || t.length > 120) return false;
  if (DATE_RANGE_RE.test(t) && !/\|/.test(t)) return false;
  if (WORK_MODE_RE.test(t)) return true;
  if (/\b(remote|hybrid|on-?site)\b/i.test(t) && (/\|/.test(t) || /,/.test(t))) return true;
  if (GEO_LOCATION_ANCHOR_RE.test(t) && t.length < 100) return true;
  if (
    /^[A-Za-z .'-]+,\s*[A-Za-z .'-]+/.test(t) &&
    t.length < 90 &&
    !TITLE_WORD_RE.test(t) &&
    GEO_LOCATION_ANCHOR_RE.test(t)
  ) {
    return true;
  }
  return false;
}

function isLocationLine(line) {
  const t = stripMarkdownDecor(line);
  if (!t || t.length > 160) return false;
  // Company | City | Remote (| dates) is employer meta, not a bare location line.
  if (splitCompanyLocationPipeLine(t)) return false;
  if (splitLocationDatePipeLine(t)) return true;
  return isBareLocationLine(t);
}

function looksLikeProjectLine(line) {
  const t = stripMarkdownDecor(line);
  if (!t || t.length < 8) return false;
  // Explicit project labels stay project even when long.
  if (/^project\s+focus\s*:/i.test(t)) return true;
  if (t.length > 90) return false;
  if (DATE_RANGE_RE.test(t) || isLocationLine(t) || TITLE_WORD_RE.test(t)) return false;
  if (/[.]$/.test(t)) return false;
  if (t.split(/\s+/).length > 12) return false;
  // Title Case / Capitalized phrase
  return /^[A-Z]/.test(t) && !/^(and|the|with|for)\b/i.test(t);
}

function looksLikeDateMetaLine(line) {
  const plain = stripMarkdownDecor(line);
  const datePrefix = plain.match(DATE_RANGE_RE);
  if (!datePrefix || plain.length > 120) return false;
  return (
    new RegExp(`^${DATE_RANGE_RE.source}\\s*$`, "i").test(plain) ||
    new RegExp(`^${DATE_RANGE_RE.source}\\s*[|·•,]`, "i").test(plain) ||
    new RegExp(`^${DATE_RANGE_RE.source}$`, "i").test(plain)
  );
}

function looksLikeCombinedRoleHeader(line) {
  const raw = String(line || "").trim();
  if (!raw || isBulletLine(raw) || isMarkdownTableRow(raw)) return false;
  if (/^#{1,3}\s+\S/.test(raw)) return true;
  const t = stripMarkdownDecor(raw);
  if (t.length > 140 || /[.!?]$/.test(t)) return false;
  // Pipe meta (company|loc|dates or loc|mode|dates) is not "Company — Title".
  if (splitCompanyLocationPipeLine(t) || splitLocationDatePipeLine(t)) return false;

  // Spaced dash: only when it remains after stripping date ranges (real Company — Title).
  if (/\s[-–—]\s/.test(t) && t.length < 120) {
    const withoutDates = t.replace(DATE_RANGE_RE, " ").replace(/\s+/g, " ").trim();
    if (!withoutDates || !/\s[-–—]\s/.test(withoutDates)) return false;
    const em = withoutDates.match(/^(.+?)\s+[—–-]\s+(.+)$/);
    if (!em) return false;
    const left = em[1].trim();
    const right = em[2].trim();
    if (!left || !right) return false;
    // Pure place — place (or mode) is location meta, not a role header.
    if (isPlaceOrModeSegment(left) && isPlaceOrModeSegment(right)) return false;
    return true;
  }

  if (/[|·•]/.test(t) && TITLE_WORD_RE.test(t) && t.length < 100) return true;
  return false;
}

function collectingDuties(job) {
  return Boolean(job && (job.bullets || []).length > 0);
}

function isDutyProse(line) {
  const t = stripMarkdownDecor(line);
  if (!t || t.length < 50) return false;
  if (isBulletLine(line)) return true;
  if (/[.!?]$/.test(t) && t.split(/\s+/).length >= 8) return true;
  return false;
}

function isContinuationLine(line, prevBullet) {
  const t = stripMarkdownDecor(line);
  if (!t || !prevBullet) return false;
  if (
    looksLikeCompanyLine(t) ||
    looksLikeJobTitle(t) ||
    looksLikeDateMetaLine(t) ||
    isLocationLine(t) ||
    looksLikeProjectLine(t)
  ) {
    return false;
  }
  if (/^[a-z('"(\[]/.test(t)) return true;
  if (t.length < 48 && !/[.!?]$/.test(t)) return true;
  return false;
}

function emptyJob() {
  return { company: "", title: "", dates: "", location: "", project: "", bullets: [] };
}

/**
 * Split an experience section into role blocks.
 * Supports stacked plain text (Company / Title / Dates / Location / Project / prose)
 * and Markdown `### Company — Title` headers.
 */
function parseExperience(lines) {
  const jobs = [];
  let cur = null;

  const push = () => {
    if (!cur) return;
    if (!cur.company && !cur.title && !(cur.bullets || []).length) {
      cur = null;
      return;
    }
    // Demote only non-title stubs (e.g. a company name mis-captured as title).
    // Real job titles waiting for a company line must stay as title.
    if (!cur.company && cur.title && !looksLikeJobTitle(cur.title)) {
      cur.company = cur.title;
      cur.title = "";
    }
    if (!cur.company) cur.company = "Experience";
    // Strip metadata that accidentally landed in bullets; recover into fields when empty
    const kept = [];
    for (const b of cur.bullets || []) {
      const t = String(b || "").trim();
      if (!t) continue;
      if (t === cur.company || t === cur.title || t === cur.dates || t === cur.location || t === cur.project) {
        continue;
      }
      if (!cur.dates && looksLikeDateMetaLine(t)) {
        const datePrefix = t.match(DATE_RANGE_RE);
        if (datePrefix) cur.dates = datePrefix[0].trim().slice(0, 60);
        continue;
      }
      if (!cur.company || !cur.location || !cur.dates) {
        const fromPipe = splitCompanyLocationPipeLine(t);
        if (fromPipe) {
          if (!cur.company) cur.company = fromPipe.company;
          if (!cur.location) cur.location = fromPipe.location;
          if (!cur.dates && fromPipe.dates) cur.dates = fromPipe.dates;
          continue;
        }
        const fromLoc = splitLocationDatePipeLine(t);
        if (fromLoc) {
          if (!cur.location) cur.location = fromLoc.location;
          if (!cur.dates && fromLoc.dates) cur.dates = fromLoc.dates;
          continue;
        }
      }
      if (!cur.location && isLocationLine(t)) {
        const fromLoc = splitLocationDatePipeLine(t);
        if (fromLoc) {
          cur.location = fromLoc.location;
          if (!cur.dates && fromLoc.dates) cur.dates = fromLoc.dates;
        } else {
          cur.location = t.slice(0, 80);
        }
        continue;
      }
      if (!cur.company && looksLikeCompanyLine(t)) {
        cur.company = t.slice(0, 120);
        continue;
      }
      if (!cur.title && looksLikeJobTitle(t)) {
        cur.title = t.slice(0, 120);
        continue;
      }
      if (!cur.project && looksLikeProjectLine(t) && kept.length === 0) {
        cur.project = t.slice(0, 200);
        continue;
      }
      if (looksLikeDateMetaLine(t) || isLocationLine(t) || splitCompanyLocationPipeLine(t)) continue;
      kept.push(t);
    }
    cur.bullets = kept;
    jobs.push(cur);
    cur = null;
  };

  const ensureJob = () => {
    if (!cur) cur = emptyJob();
    return cur;
  };

  const roleCompleteEnoughToClose = (job) =>
    Boolean(job && (job.bullets || []).length > 0 && (job.company || job.title));

  const startFromCombinedHeader = (rawLine) => {
    const trimmed = stripMarkdownDecor(rawLine);
    const dateMatch = trimmed.match(DATE_RANGE_RE);
    const dates = dateMatch ? dateMatch[0].trim() : "";
    let rest = dates ? trimmed.replace(dateMatch[0], " ").replace(/\s{2,}/g, " ").trim() : trimmed;
    rest = rest.replace(/^[\s|·•,–—-]+|[\s|·•,–—-]+$/g, "").trim();

    const em = rest.match(/^(.+?)\s+[—–-]\s+(.+)$/);
    let company = "";
    let title = "";
    let location = "";
    if (em) {
      company = em[1].trim();
      title = em[2].trim();
    } else {
      const bits = rest
        .split(/\s+[|·•]\s+|\s{2,}/)
        .map((b) => b.trim())
        .filter(Boolean);
      company = bits[0] || rest || "Experience";
      title = bits[1] || "";
      location = bits[2] || "";
      const at = rest.match(/^(.+?)\s+at\s+(.+)$/i);
      if (at) {
        title = at[1].trim();
        company = at[2].trim();
      } else if (bits.length >= 2 && TITLE_WORD_RE.test(bits[0])) {
        title = bits[0];
        company = bits[1];
        location = bits[2] || "";
      }
    }

    cur = {
      company: company.slice(0, 120),
      title: title.slice(0, 120),
      dates: dates.slice(0, 60),
      location: location.slice(0, 80),
      project: "",
      bullets: []
    };
  };

  for (const raw of lines || []) {
    const trimmed = String(raw || "").trim();
    if (!trimmed) continue;
    if (isMarkdownTableRow(trimmed) || isMarkdownTableSep(trimmed)) continue;

    if (isBulletLine(trimmed)) {
      const b = stripBullet(trimmed);
      if (!b) continue;
      ensureJob().bullets.push(b);
      continue;
    }

    const plain = stripMarkdownDecor(trimmed);

    if (cur && collectingDuties(cur) && isContinuationLine(plain, cur.bullets[cur.bullets.length - 1])) {
      cur.bullets[cur.bullets.length - 1] = `${cur.bullets[cur.bullets.length - 1]} ${plain}`.replace(
        /\s+/g,
        " "
      );
      continue;
    }

    // Combined Markdown / "Company — Title" header
    if (
      looksLikeCombinedRoleHeader(trimmed) &&
      !looksLikeDateMetaLine(trimmed) &&
      !(collectingDuties(cur) && isDutyProse(trimmed))
    ) {
      if (cur && (cur.company || cur.title || (cur.bullets || []).length)) push();
      startFromCombinedHeader(trimmed);
      continue;
    }

    // Dates
    if (looksLikeDateMetaLine(trimmed) && !(collectingDuties(cur) && isDutyProse(trimmed))) {
      const job = ensureJob();
      if (!(job.bullets || []).length || !job.dates) {
        const datePrefix = plain.match(DATE_RANGE_RE);
        job.dates = datePrefix[0].trim().slice(0, 80);
        const rest = plain
          .replace(datePrefix[0], "")
          .replace(/^[\s|·•,]+/, "")
          .trim();
        if (rest && !job.location) job.location = rest.slice(0, 120);
        continue;
      }
    }

    // "Company | City | Remote" (| dates) — keep employer separate from place/mode
    const companyLoc = splitCompanyLocationPipeLine(plain);
    if (companyLoc && !(collectingDuties(cur) && isDutyProse(trimmed))) {
      if (
        roleCompleteEnoughToClose(cur) ||
        (cur && cur.company && cur.title && (cur.dates || cur.location || cur.project))
      ) {
        push();
      }
      const job = ensureJob();
      if (!job.company || (!(job.bullets || []).length && !job.dates && !job.project)) {
        job.company = companyLoc.company;
        if (companyLoc.location && !job.location) job.location = companyLoc.location;
        if (companyLoc.dates && !job.dates) job.dates = companyLoc.dates;
      } else {
        push();
        cur = emptyJob();
        cur.company = companyLoc.company;
        cur.location = companyLoc.location;
        cur.dates = companyLoc.dates || "";
      }
      continue;
    }

    // "City | Remote | Mon YYYY – Mon YYYY" — attach to open job; never start a fake role
    const locDates = splitLocationDatePipeLine(plain);
    if (locDates && cur && !(cur.bullets || []).length && !(collectingDuties(cur) && isDutyProse(trimmed))) {
      if (!cur.location) cur.location = locDates.location;
      else if (locDates.location && !cur.location.includes(locDates.location)) {
        cur.location = `${cur.location} | ${locDates.location}`.slice(0, 120);
      }
      if (locDates.dates && !cur.dates) cur.dates = locDates.dates;
      continue;
    }

    // Location (before duties)
    if (isLocationLine(plain) && cur && !(cur.bullets || []).length) {
      const peeled = splitLocationDatePipeLine(plain);
      const loc = peeled ? peeled.location : plain.slice(0, 120);
      if (!cur.location) cur.location = loc;
      else if (!cur.location.includes(loc) && WORK_MODE_RE.test(plain)) {
        cur.location = `${cur.location} | ${plain}`.slice(0, 120);
      }
      if (peeled?.dates && !cur.dates) cur.dates = peeled.dates;
      continue;
    }

    // Project line before duties (or Project Focus: after meta)
    if (
      looksLikeProjectLine(plain) &&
      cur &&
      (cur.company || cur.title) &&
      !cur.project &&
      !(cur.bullets || []).length &&
      (cur.dates || cur.location || cur.title || cur.company)
    ) {
      cur.project = plain.slice(0, 200);
      continue;
    }

    // New company line — close previous role when it already has duties or a full header
    if (looksLikeCompanyLine(plain) && !looksLikeJobTitle(plain)) {
      if (roleCompleteEnoughToClose(cur) || (cur && cur.company && cur.title && cur.dates)) {
        push();
      }
      if (cur && cur.company && !cur.title && !(cur.bullets || []).length && !cur.dates) {
        // Replace incomplete company-only stub
        cur.company = plain.slice(0, 120);
      } else if (!cur) {
        cur = emptyJob();
        cur.company = plain.slice(0, 120);
      } else if (cur.company && !cur.title && looksLikeJobTitle(plain)) {
        cur.title = plain.slice(0, 120);
      } else if (!cur.company) {
        cur.company = plain.slice(0, 120);
      } else if ((cur.bullets || []).length || cur.dates) {
        push();
        cur = emptyJob();
        cur.company = plain.slice(0, 120);
      } else {
        // Open job with company only — if this looks like another company, replace
        cur.company = plain.slice(0, 120);
      }
      continue;
    }

    // Title: fill open company-first job, start a new role, or open title-first job
    if (looksLikeJobTitle(plain)) {
      if (cur && cur.company && !cur.title && !(cur.bullets || []).length) {
        cur.title = plain.slice(0, 160);
        continue;
      }
      if (
        cur &&
        cur.title &&
        (cur.company || cur.dates || cur.location || cur.project || (cur.bullets || []).length)
      ) {
        push();
        cur = emptyJob();
        cur.title = plain.slice(0, 120);
        continue;
      }
      if (!(cur && (cur.bullets || []).length)) {
        const job = ensureJob();
        if (!job.title) {
          job.title = plain.slice(0, 120);
          continue;
        }
      }
    }

    // Duty / prose
    ensureJob().bullets.push(plain);
  }
  push();

  if (!jobs.length) {
    const bullets = paragraphsFrom(lines).filter((p) => p.length > 8);
    if (bullets.length) {
      jobs.push({
        company: "Professional Experience",
        title: "",
        dates: "",
        location: "",
        project: "",
        bullets
      });
    }
  }

  return jobs.map((j) => ({
    company: j.company || "",
    title: j.title || "",
    dates: j.dates || "",
    location: j.location || "",
    project: j.project || "",
    bullets: (j.bullets || []).filter(Boolean)
  }));
}

/**
 * One output line per source line, in order: nothing is merged, reflowed, or dropped.
 * Bullets / numbering are stripped for display; table rows become "a — b".
 */
function linesForExtraSection(lines) {
  const kept = [];
  for (const line of lines || []) {
    if (!String(line).trim() || isMarkdownTableSep(line)) continue;
    const text = isMarkdownTableRow(line)
      ? splitTableCells(line).filter(Boolean).join(" — ")
      : stripBullet(line);
    if (text) kept.push(text);
  }
  return kept;
}

/**
 * Sections with no model field (Awards, Languages, Projects, …) → { title, lines }.
 */
function extraSectionsFrom(sections) {
  const out = [];
  for (const [key, lines] of Object.entries(sections || {})) {
    if (!key.startsWith("extra:")) continue;
    const kept = linesForExtraSection(lines);
    if (kept.length) out.push({ title: key.slice("extra:".length), lines: kept });
  }
  return out;
}

function nonEmptyBody(data) {
  if (String(data?.profile || "").trim().length >= 20) return true;
  if (Array.isArray(data?.technicalSummary) && data.technicalSummary.some((x) => String(x || "").trim())) {
    return true;
  }
  if (Array.isArray(data?.skills) && data.skills.some((r) => String(r?.items || "").trim())) return true;
  if (Array.isArray(data?.education) && data.education.some((e) => e?.school || e?.degree)) return true;
  if (Array.isArray(data?.experience) && data.experience.some((j) => (j?.bullets || []).length)) return true;
  return false;
}

/** True when the object is good enough to render a styled PDF from paste. */
export function isStyledExportResume(data) {
  if (!data || typeof data !== "object") return false;
  if (!String(data.name || "").trim()) return false;
  return nonEmptyBody(data);
}

/**
 * Build resume JSON from plain text / Markdown. Falls back to active person contact when missing.
 * @param {string} text
 * @param {{ person?: object }} [opts]
 */
export function plainTextToResumeData(
  text,
  { person = null, keepExtraSections = false, verbatim = false } = {}
) {
  const raw = String(text || "").trim();
  if (!raw) return null;

  // Normalize contact markdown before profile extraction. The header zone also loses
  // heading/bold wrappers so "# Alan Jeong" / "**Alan Jeong**" still read as a name.
  const rawForExtract = stripHeaderMarkdown(raw.replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1"));
  const extracted = extractProfileFromResumeText(rawForExtract);
  const sections = splitSections(raw, { extras: keepExtraSections });
  const resolvedName =
    extracted.name ||
    String(person?.name || person?.label || "").trim() ||
    firstLineNameCandidate(raw);

  const preambleLines = (sections.preamble || []).map(normalizeContactLine);
  const preambleBody = preambleLines.filter((line) => {
    const t = line.trim();
    if (!t) return false;
    if (resolvedName && t === resolvedName) return false;
    if (extracted.headline && t === extracted.headline) return false;
    if (/@/.test(t) || /linkedin\.com/i.test(t)) return false;
    if (/\+?\d[\d\s().-]{8,}\d/.test(t) && t.length < 80) return false;
    if (/united states|\b[A-Z]{2}\b/.test(t) && t.length < 60 && /\|/.test(t)) return false;
    return true;
  });

  const profileParts = paragraphsFrom(sections.profile || []);
  // Only use preamble prose as profile when no Summary section exists.
  if (!profileParts.length && preambleBody.length) {
    profileParts.push(...paragraphsFrom(preambleBody).slice(0, 2));
  }

  let experience = parseExperience(sections.experience || []);
  const projectLines = sections.projects?.length ? linesForExtraSection(sections.projects) : [];
  // Only fold Projects into Experience when there is no experience block at all.
  let projectsFoldedIntoExperience = false;
  if (!experience.length && sections.projects?.length) {
    experience = parseExperience(sections.projects);
    projectsFoldedIntoExperience = experience.length > 0;
  }

  const name = resolvedName || "Resume";

  const emailFromText = (rawForExtract.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i) || [])[0] || "";
  const phoneFromText =
    (rawForExtract.match(/(?:\+?1[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)\d{3}[-.\s]?\d{4}/) || [])[0] || "";
  const linkedinFromText =
    (raw.match(/https?:\/\/(?:www\.)?linkedin\.com\/in\/[A-Za-z0-9_/%-]+/i) || [])[0] || "";

  const data = {
    name,
    headline: extracted.headline || String(person?.signatureTitle || "").trim(),
    location: extracted.location || String(person?.location || "").trim(),
    phone: extracted.phone || phoneFromText || String(person?.phone || "").trim(),
    email: extracted.email || emailFromText || String(person?.email || "").trim(),
    linkedin: extracted.linkedin || linkedinFromText || String(person?.linkedin || "").trim(),
    profile: profileParts.join("\n\n").trim(),
    technicalSummary: paragraphsFrom(sections.technicalSummary || []),
    skills: parseSkills(sections.skills || []),
    experience,
    education: parseEducation(sections.education || []),
    certifications: parseCerts(sections.certifications || [])
  };

  const extra = keepExtraSections ? extraSectionsFrom(sections) : [];
  // Projects is not a template field. When it was kept as `sections.projects` (extras off)
  // and not folded into Experience, surface it as its own titled block instead of dropping it.
  if (!keepExtraSections && !projectsFoldedIntoExperience && projectLines.length) {
    extra.push({ title: "Projects", lines: projectLines });
  }
  if (extra.length) data.additionalSections = extra;

  // Last resort: entire text as profile + one role so templates still render.
  if (!nonEmptyBody(data)) {
    const all = paragraphsFrom(linesOf(raw)).filter((p) => p !== name && p !== data.headline);
    data.profile = all.slice(0, 2).join("\n\n");
    data.experience = [
      {
        company: "Professional Experience",
        title: data.headline || "",
        dates: "",
        location: "",
        bullets: all.slice(2, 42)
      }
    ];
  }

  if (verbatim) return markVerbatim(data);
  return sanitizeResumeData(data) || data;
}

/**
 * Flag a resume as the user's own text: sanitizers and template filters leave it untouched.
 * Skill rows carry the flag too because templates filter row by row.
 */
export function markVerbatim(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  return {
    ...data,
    verbatim: true,
    skills: Array.isArray(data.skills)
      ? data.skills.map((row) => (row && typeof row === "object" ? { ...row, verbatim: true } : row))
      : data.skills
  };
}

/**
 * Resolve paste into resume JSON: prefer real JSON, else plain-text / Markdown conversion.
 */
export function resolvePastedResume(
  rawText,
  { person = null, keepExtraSections = false, verbatim = false } = {}
) {
  const raw = String(rawText || "").trim();
  if (!raw) return null;

  // Prefer structured JSON when the paste clearly is JSON.
  if (/^\s*[{[]/.test(raw) || /```(?:json)?/i.test(raw)) {
    const fromJson = verbatim ? extractResumeJsonRaw(raw) : extractResumeJson(raw);
    if (isUsableResumeJson(fromJson) || isMinimallySaveableResume(fromJson) || isStyledExportResume(fromJson)) {
      return verbatim ? markVerbatim(fromJson) : fromJson;
    }
  }

  const fromText = plainTextToResumeData(raw, { person, keepExtraSections, verbatim });
  if (isStyledExportResume(fromText)) return fromText;

  const soft = verbatim ? extractResumeJsonRaw(raw) : extractResumeJson(raw);
  if (isStyledExportResume(soft)) return verbatim ? markVerbatim(soft) : soft;

  return fromText;
}
