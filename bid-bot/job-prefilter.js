/**
 * Queue pre-check: cheap, text-only rules that run BEFORE the AI tab builds a resume.
 * Each rule reads the row's title + JD text (+ link) and the candidate's state / relocation
 * answer; nothing here opens a tab or calls the network. Rows that fail are marked skipped
 * (with the reason) by the batch, never deleted.
 *
 * Calibrated on an SF queue (2026-11-22): Wisconsin-resident Dice rows, "(m/f/d)" and
 * "(all genders)" German postings, Jobgether "Remote from:" lists. Known false positives it must
 * NOT trip on: California privacy notices ("California residents should read…"), salary notes
 * ("for residents of the United States only"), "US or Canada", "not eligible for relocation
 * assistance", Tripoint "located in, or willing to relocate to, one of the states supported".
 *
 * Pure helpers — no chrome.* — so tests can import them.
 */

export const US_STATES = Object.freeze({
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California",
  CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "District of Columbia",
  FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana",
  IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland",
  MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri",
  MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey",
  NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio",
  OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina",
  SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont",
  VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming"
});

const NAME_TO_ABBR = new Map(
  Object.entries(US_STATES).map(([abbr, name]) => [name.toLowerCase(), abbr])
);

/** "Michigan" / "MI" / "mi" → "MI"; anything else → "". */
export function normalizeUsState(value) {
  const s = String(value || "").trim().replace(/\./g, "");
  if (!s) return "";
  const up = s.toUpperCase();
  if (US_STATES[up]) return up;
  return NAME_TO_ABBR.get(s.toLowerCase()) || "";
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Longest names first so "West Virginia" wins over "Virginia".
const STATE_NAME_ALT = Object.values(US_STATES)
  .sort((a, b) => b.length - a.length)
  .map(escapeRe)
  .join("|");
const STATE_ABBR_ALT = Object.keys(US_STATES).join("|");
/**
 * State as a full name (any case) or as an UPPERCASE two-letter code: patterns are built with
 * the `i` flag and the codes sit in a case-sensitive `(?-i:…)` group, so "in" / "or" / "me" in
 * running text never read as Indiana / Oregon / Maine.
 */
const STATE_TOKEN = `(?:${STATE_NAME_ALT}|(?-i:${STATE_ABBR_ALT}))`;

function stateFromToken(token) {
  return normalizeUsState(token);
}

/** `(?-i:…)` needs a modern V8 (Chrome 125+, Node 23+); older engines drop the modifier. */
function buildRe(source, flags = "gi") {
  try {
    return new RegExp(source, flags);
  } catch {
    // Older engines: codes then also match lowercase; the requirement-word guards below
    // still keep false positives out.
    return new RegExp(source.replace(/\(\?-i:/g, "(?:"), flags);
  }
}

const REQUIREMENT_BEFORE_RE =
  /\b(must|has to|have to|need to|needs to|required|requires|requirement|only|mandatory|applicant|candidates?)\b[^.;\n]{0,40}$/i;

const RESIDENT_AFTER_RE = buildRe(`\\b(${STATE_TOKEN})\\s+residen(?:ts?|cy)\\b`);
const RESIDENT_OF_RE = buildRe(
  `\\bresiden(?:ts?|cy)\\s+(?:of|in)\\s+(?:the\\s+state\\s+of\\s+)?(${STATE_TOKEN})\\b`
);
const LIVE_IN_RE = buildRe(
  `\\b(?:must|has to|have to|need to|required to)\\s+(?:currently\\s+)?(?:live|reside|be\\s+located|be\\s+based)\\s+in\\s+(?:the\\s+state\\s+of\\s+)?(${STATE_TOKEN})\\b`
);
const ONLY_AFTER_RE = /^[^.;\n]{0,25}\bonly\b/i;

/**
 * States the posting requires the candidate to live in (e.g. ["WI"]). Empty when none.
 * A state only counts when a requirement word sits right before it ("must be a current WI
 * resident", "candidates must be WI residents", "must live in Wisconsin") or "only" right
 * after ("Texas residents only"), or when it is in the job title.
 */
export function detectRequiredResidencyStates({ title = "", jdText = "" } = {}) {
  const found = new Set();
  const scan = (text, inTitle) => {
    const src = String(text || "");
    if (!src) return;
    for (const re of [RESIDENT_AFTER_RE, RESIDENT_OF_RE, LIVE_IN_RE]) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(src))) {
        const st = stateFromToken(m[1]);
        if (!st) continue;
        if (re === LIVE_IN_RE || inTitle) {
          found.add(st);
          continue;
        }
        const before = src.slice(Math.max(0, m.index - 60), m.index);
        const after = src.slice(m.index + m[0].length, m.index + m[0].length + 30);
        if (REQUIREMENT_BEFORE_RE.test(before) || ONLY_AFTER_RE.test(after)) found.add(st);
      }
    }
  };
  scan(title, true);
  scan(jdText, false);
  return [...found];
}

/* ------------------------------------------------------------------------------------------
 * State lists in the posting body (2026-12-02): remote jobs that hire only in listed states
 * ("we can only hire in the following states: AZ, CO, FL", "open to residents of Colorado,
 * Utah or Texas") or that exclude listed states ("we are unable to hire in the following
 * states: …", "Restricted states: AK, AL, …", "Remote (US) excluding CA and NY"). Seen:
 * Intermountain Health (VA excluded), Penn State (MI in the restricted-state list).
 * A list is read only right after its trigger (state names / UPPERCASE codes, separated by
 * commas, "and" / "or", bullets, line breaks). Ambiguous wording keeps the row: lists given as
 * examples ("such as", "including", "e.g.", "etc."), preferences, office lists ("offices in the
 * following states") with no hiring / residency word, and any unknown candidate state.
 * ---------------------------------------------------------------------------------------- */
const LIST_STATE_TOKEN = `(?:${STATE_NAME_ALT}|Washington,?\\s+D\\.?C\\.?|D\\.C\\.|(?-i:${STATE_ABBR_ALT}))`;
const LIST_ITEM_RE = buildRe(`^(${LIST_STATE_TOKEN})(?![A-Za-z])`, "i");
const LIST_SEP_RE = /^(?:[\s,;/&•·*▪●◦|()–—-]|\b(?:and|or|plus|the\s+state\s+of|state\s+of)\b)+/i;
const LIST_TRIGGER_RES = [
  // "the following states:", "these U.S. states -", "one of our approved states:"
  /\b(?:following|these|select|approved|eligible|permitted|supported|qualifying|listed|registered|restricted|excluded|ineligible|prohibited)\s+(?:U\.?S\.?\s+)?states?\b\s*(?:\([^)\n]{0,40}\)\s*)?(?:(?:for|in|of|where|that|which|we|to)\b[^:\n.]{0,60}:|(?:only\s*)?[:\-–—]?)/gi,
  // label "Eligible states:", "Hiring states -", "States we hire in:"
  /\b(?:eligible|approved|hiring|permitted|supported|restricted|excluded|ineligible|non-?eligible)\s+(?:work\s+)?(?:locations?\s*\/\s*)?states?\s*[:\-–—]/gi,
  /\bstates?\s+(?:we\s+(?:currently\s+)?(?:hire|employ)\s+in|where\s+we\s+(?:can\s+|currently\s+)?(?:hire|employ))\s*[:\-–—]?/gi,
  // direct: "residents of CO, UT or TX", "hire in AZ, CO", "excluding CA and NY"
  /\b(?:residents?\s+of|resid(?:e|ing)\s+in|liv(?:e|ing)\s+in|located\s+in|based\s+in|hire\s+in|hiring\s+in|employ(?:ees)?\s+in|work\s+from|excluding|except(?:\s+for)?|other\s+than|with\s+the\s+exception\s+of)\s*:?\s*(?:the\s+states?\s+of\s+)?/gi
];
const LIST_DIRECT_RE = /^(?:residents?|resid|liv|located|based|hire|hiring|employ|work)/i;
const LIST_NEGATIVE_RE =
  /\b(?:not|unable|cannot|can['’]t|no\s+longer|exclud\w*|except\w*|other\s+than|restricted|ineligible|non-?eligible|prohibited|outside\s+of)\b/i;
const LIST_INCLUDE_CONTEXT_RE =
  /\b(?:hire|hires|hiring|employ\w*|eligib\w+|open\s+to|available\s+to|reside|residing|residen(?:ts?|cy)|candidates?|applicants?|(?:you|individuals|employees)\s+(?:must\s+)?(?:live|be\s+located|be\s+based|reside|work))\b/i;
const LIST_EXCLUDE_CONTEXT_RE =
  /\b(?:hire|hiring|employ\w*|eligib\w+|resid\w+|candidates?|applicants?|remote(?:ly)?|work\s+from|located|based|live|states?|U\.?S\.?|USA|United\s+States|nationwide|anywhere|locations?)\b/i;
const LIST_VAGUE_RE =
  /\b(?:such\s+as|including|includes|e\.g\.|for\s+example|for\s+instance|etc\.?|and\s+more|among\s+others|and\s+others|prefer\w*|ideally|a\s+plus|expanding|soon|may\s+(?:also\s+)?(?:be\s+)?consider\w*)\b/i;
/** Pay-transparency / privacy notices ("For candidates located in CA, CO, NY, the salary range is …"). */
const LIST_BOILERPLATE_RE =
  /\b(?:salary|salaries|pay|compensation|wages?|ranges?|disclos\w*|notices?|privacy|laws?|benefits?|tax(?:es)?|if|for\s+(?:candidates|applicants|residents|employees|those|individuals))\b/i;

/** States listed right after `from` (stops at the first word that is not a state / separator). */
function readStateList(text, from) {
  const out = [];
  let rest = text.slice(from, from + 900);
  let tail = "";
  for (let i = 0; i < 60; i += 1) {
    const sep = rest.match(LIST_SEP_RE);
    const m = (sep ? rest.slice(sep[0].length) : rest).match(LIST_ITEM_RE);
    if (!m) {
      // Keep the separator so a line break / sentence end still ends the tail.
      tail = rest.slice(0, 80);
      break;
    }
    if (sep) rest = rest.slice(sep[0].length);
    const st = /^(?:Washington,?\s+D\.?C|D\.C)/i.test(m[1]) ? "DC" : stateFromToken(m[1]);
    if (!st) break;
    if (!out.includes(st)) out.push(st);
    rest = rest.slice(m[0].length);
  }
  return { states: out, tail };
}

/** The sentence before `index` on its line (polarity / context of a list trigger). */
function sentenceBefore(text, index) {
  const lineStart = text.lastIndexOf("\n", index - 1) + 1;
  let s = text.slice(lineStart, index);
  const cut = [...s.matchAll(SENTENCE_END_RE)].pop();
  if (cut) s = s.slice(cut.index + cut[0].length);
  return s.slice(-200);
}

/**
 * State lists the posting hires in (`include`) or will not hire in (`exclude`), each with its
 * evidence. Lists given as examples / preferences are not returned.
 * @returns {{ include: Array<{states: string[], evidence: string}>, exclude: Array<{states: string[], evidence: string}> }}
 */
export function detectStateLists({ title = "", jdText = "" } = {}) {
  const text = `${String(title || "")}\n${String(jdText || "")}`;
  const include = [];
  const exclude = [];
  const seen = new Set();
  for (const re of LIST_TRIGGER_RES) {
    for (const m of text.matchAll(re)) {
      const end = m.index + m[0].length;
      if (seen.has(end)) continue;
      const { states, tail } = readStateList(text, end);
      // A direct "residents of CO" with one state is the single-state rule's job.
      if (!states.length || (LIST_DIRECT_RE.test(m[0]) && states.length < 2)) continue;
      seen.add(end);
      const before = sentenceBefore(text, m.index);
      const around = `${before} ${m[0]} ${tail.split(/(?<=[.;!?])\s|\n/)[0]}`;
      if (LIST_VAGUE_RE.test(around) || LIST_BOILERPLATE_RE.test(around)) continue;
      const negative = LIST_NEGATIVE_RE.test(`${before} ${m[0]}`);
      const evidence = quoteEvidence(`${m[0].trim()} ${states.join(", ")}`, 90);
      if (negative) {
        if (LIST_EXCLUDE_CONTEXT_RE.test(around)) exclude.push({ states, evidence });
      } else if (LIST_INCLUDE_CONTEXT_RE.test(`${before} ${m[0]}`)) {
        include.push({ states, evidence });
      }
    }
  }
  return { include, exclude };
}

/**
 * Verdict of the state lists for a candidate in `home` (a code): skip only when the posting
 * clearly rules that state out. Unknown state, conflicting lists → keep.
 * @returns {{ skip: boolean, reason: string, allowed: boolean }} allowed = an include list names `home`
 */
export function stateListVerdict(lists, home) {
  const st = normalizeUsState(home);
  const inc = lists?.include || [];
  const exc = lists?.exclude || [];
  const allowed = Boolean(st) && inc.some((l) => l.states.includes(st));
  if (!st) return { skip: false, reason: "", allowed: false };
  const excluded = exc.find((l) => l.states.includes(st));
  if (excluded && !allowed) {
    return { skip: true, reason: `cannot hire in ${st} (${excluded.evidence})`, allowed };
  }
  if (inc.length && !allowed && !excluded) {
    return { skip: true, reason: `hires only in listed states, not ${st} (${inc[0].evidence})`, allowed };
  }
  return { skip: false, reason: "", allowed };
}

const RELOCATION_REQUIRED_RES = [
  /\bmust\s+(?:be\s+(?:willing|able)\s+to\s+)?relocate\b/i,
  /\brelocation\s+(?:is\s+)?(?:required|mandatory|a\s+must)\b/i,
  /\brequired\s+to\s+relocate\b/i,
  /\b(?:has|have|need|needs)\s+to\s+relocate\b/i,
  /\brelocate\s+to\s+[A-Za-z][\w ,.]{1,40}?\s+(?:before|prior\s+to)\s+(?:joining|starting|the\s+start|day\s+one)\b/i
];

/** Posting says the candidate must relocate (not "relocation assistance", not "or be willing to"). */
export function detectRelocationRequired({ title = "", jdText = "" } = {}) {
  const text = `${title}\n${jdText}`;
  return RELOCATION_REQUIRED_RES.some((re) => re.test(text));
}

// "US" stays case-sensitive ("join us" is not a country); the words match in any case.
const US_SIGNAL_RE =
  /\b(?:(?-i:US|USA|U\.S\.A?\.?)|united states|america|north america|anywhere|worldwide|global(?:ly)?)\b/i;
const GENDER_TAG_RE = /\((?:m\/[fwd]\/[dfwx]|[fw]\/m\/[dx]|m\/w\/d|w\/m\/d|all genders|m\/f\/x)\)/i;
const REMOTE_FROM_RE = /\bremote\s+from\s*:?\s*([^\n]{2,140})/i;
const ARBEITNOW_COUNTRY_RE =
  /\bjobs\s+in\s+(Germany|Austria|Switzerland|United Kingdom|UK|London|Netherlands|France|Spain|Poland|Ireland|Portugal|Italy|Sweden|Denmark|India|Canada)\b[^.\n]{0,20}\bon\s+Arbeitnow\b/i;
const STATE_NAME_RE = new RegExp(`\\b(${STATE_NAME_ALT})\\b`, "i");

/**
 * Reason text when the listing is clearly not open to a US-based candidate, else "".
 * Conservative: "US or Canada", "US, LATAM, or India" and global boilerplate stay in.
 */
export function detectNonUsListing({ title = "", jdText = "" } = {}) {
  const t = String(title || "");
  const jd = String(jdText || "");
  const tag = t.match(GENDER_TAG_RE);
  if (tag) return `non-US posting (title marker ${tag[0]})`;
  const rf = `${t}\n${jd}`.match(REMOTE_FROM_RE);
  if (rf) {
    const list = rf[1].split(/[.;]|\s{3,}/)[0];
    if (!US_SIGNAL_RE.test(list) && !STATE_NAME_RE.test(list)) {
      return `non-US remote (Remote from: ${list.trim().slice(0, 60)})`;
    }
  }
  const an = jd.match(ARBEITNOW_COUNTRY_RE);
  if (an) return `non-US posting (Arbeitnow: jobs in ${an[1]})`;
  return "";
}

/* ------------------------------------------------------------------------------------------
 * Employer-page location check (2026-11-29, rows #82 Everway, #128 Instacart): job boards label
 * jobs "Remote", but the employer page after the board hop / Jobgether redirect shows the real
 * location ("Remote- UK", "Canada - Remote (ON, AB, BC, or NS Only)") and the form asks for UK /
 * Canada work rights. The runner reads the page (location line under the title, header, visible
 * text incl. frames) before the first fill and stops the row on a clear non-US verdict.
 * Conservative: any US signal in a location line ("US or Canada", "Remote, US", a state) or a
 * US work-eligibility sentence on the page keeps the row.
 * ---------------------------------------------------------------------------------------- */

const LOC_US_RE = buildRe(
  String.raw`(?:\b(?:united\s+states|america|americas|north\s+america|anywhere|worldwide|global(?:ly)?)\b|(?-i:\bUSA?\b|\bU\.S\.(?:A\.)?)|\b(?:${STATE_NAME_ALT})\b|(?:,|\(|\s[-–|]|^)\s*(?-i:${STATE_ABBR_ALT})\b)`,
  "i"
);

const NON_US_PLACE_RE = buildRe(
  String.raw`\b(?:United\s+Kingdom|(?-i:UK)|U\.K\.|Great\s+Britain|Britain|England|Scotland|Wales|Northern\s+Ireland|Ireland|London|Edinburgh|Glasgow|Birmingham,\s*UK|` +
    String.raw`Canada|Canadian|Ontario|Quebec|Québec|British\s+Columbia|Alberta|Nova\s+Scotia|Manitoba|Saskatchewan|New\s+Brunswick|Toronto|Vancouver|Montreal|Montréal|Calgary|Ottawa|Edmonton|Winnipeg|` +
    String.raw`EMEA|Europe|European\s+Union|(?-i:EU)|Germany|Deutschland|Munich|France|Paris,\s*France|Spain|Madrid|Barcelona|Portugal|Netherlands|Amsterdam|Poland|Krak[oó]w|Romania|Bucharest|Italy|Sweden|Stockholm|Denmark|Copenhagen|Finland|Norway|Switzerland|Zurich|Austria|Belgium|Brussels|Czech|Prague|Ukraine|Greece|Hungary|Bulgaria|Serbia|Croatia|Estonia|Lithuania|Latvia|` +
    String.raw`India|Bangalore|Bengaluru|Hyderabad|Pune|Chennai|Mumbai|New\s+Delhi|Noida|Gurgaon|Gurugram|` +
    String.raw`LATAM|LatAm|Latin\s+America|South\s+America|Mexico|México|Brazil|Brasil|Argentina|Colombia|Chile|Uruguay|Costa\s+Rica|` +
    String.raw`Philippines|Manila|Cebu|APAC|Asia|Singapore|Australia|Sydney|Melbourne|New\s+Zealand|Japan|Tokyo|Israel|Tel\s+Aviv|South\s+Africa|Nigeria|Kenya|Egypt|Pakistan|Vietnam|Indonesia|Malaysia|Thailand)\b`,
  "i"
);

/** US work-eligibility wording anywhere on the page → keep (mixed US + other-country forms). */
const US_ELIGIBILITY_RE =
  /\b(?:authori[sz]ed|eligible|entitled|legally\s+able|permitted|right)\s+to\s+(?:work|be\s+employed)\s+(?:in|for)\s+(?:the\s+)?(?:U\.?S\.?A?\b|United\s+States|America\b)/i;

const NON_US_COUNTRY_ALT =
  String.raw`UK|U\.K\.|United\s+Kingdom|Great\s+Britain|Britain|England|Ireland|Canada|EU|European\s+Union|the\s+EEA|India|(?:the\s+)?Philippines|Mexico|Brazil|Australia|Germany|Netherlands|Spain|Poland|Portugal`;

const NON_US_TEXT_RES = [
  new RegExp(String.raw`\bright\s+to\s+work\s+in\s+(?:the\s+)?(?:${NON_US_COUNTRY_ALT})\b`, "i"),
  new RegExp(
    String.raw`\b(?:legally\s+)?(?:entitled|eligible|authori[sz]ed|permitted)\s+to\s+work\s+in\s+(?:the\s+)?(?:${NON_US_COUNTRY_ALT})\b`,
    "i"
  ),
  /\bself[-\s]?id(?:entification)?\b[^\n]{0,40}\((?:Canada|UK|United\s+Kingdom)\)/i
];

const CURRENCY_RE = /\b(GBP|CAD|EUR|INR)\b|[£€₹]/;
const PAY_WORD_RE = /\b(?:salary|compensation|pay|remuneration|base)\b/i;
const USD_RE = /\bUSD\b|US\$|U\.S\.\s*dollars?/i;

/** One location line → "us" | "non_us" | "" (neutral, e.g. "Remote", "Hybrid"). */
export function classifyLocationLine(line = "") {
  const s = String(line || "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  if (LOC_US_RE.test(s)) return "us";
  if (NON_US_PLACE_RE.test(s)) return "non_us";
  return "";
}

function quoteEvidence(s, max = 70) {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  return `"${t.length > max ? `${t.slice(0, max - 1)}…` : t}"`;
}

/**
 * Evidence text when the employer page is clearly not open to a US-based candidate, else "".
 * @param {{ locations?: string[], title?: string, text?: string }} page
 *   locations: short location lines read under the title / in the header (all frames);
 *   text: the page's visible text (all frames), used for work-rights / currency wording.
 */
export function detectNonUsEmployerPage({ locations = [], title = "", text = "" } = {}) {
  const lines = (Array.isArray(locations) ? locations : [])
    .map((l) => String(l || "").replace(/\s+/g, " ").trim())
    .filter((l) => l && l.length <= 160);
  const verdicts = lines.map((l) => ({ line: l, kind: classifyLocationLine(l) }));
  if (verdicts.some((v) => v.kind === "us")) return "";
  const body = `${String(title || "")}\n${String(text || "")}`;
  if (US_ELIGIBILITY_RE.test(body)) return "";
  const nonUsLine = verdicts.find((v) => v.kind === "non_us");
  if (nonUsLine) return `location ${quoteEvidence(nonUsLine.line)}`;
  for (const re of NON_US_TEXT_RES) {
    const m = body.match(re);
    if (m) return quoteEvidence(m[0]);
  }
  // Salary / pay in GBP / CAD / EUR / INR — only when the page shows no USD pay at all (US
  // postings with a second, Canadian pay range keep going).
  const usdOnPage = USD_RE.test(body) || /\$\s?\d/.test(body);
  for (const raw of usdOnPage ? [] : body.split(/\n/)) {
    const line = raw.trim();
    if (!line || line.length > 200) continue;
    const cur = line.match(CURRENCY_RE);
    if (cur && PAY_WORD_RE.test(line) && !USD_RE.test(line)) {
      return `salary in ${cur[1] || cur[0]} (${quoteEvidence(line, 60)})`;
    }
  }
  const listing = detectNonUsListing({ title, jdText: text });
  return listing || "";
}

/**
 * Job boards / aggregators (their listing pages carry "Remote" badges and similar-job cards
 * with other locations): the location check runs on the employer page they lead to, not here.
 */
const LOCATION_CHECK_SKIP_HOST_RE =
  /(^|\.)(linkedin\.com|indeed\.com|dice\.com|jobgether\.com|himalayas\.app|jobright\.ai|simplyhired\.[a-z.]+|builtin\.com|skipthedrive\.com|glassdoor\.[a-z.]+|ziprecruiter\.com)$/i;

/** True when the employer-page location check should run on this URL. */
export function shouldCheckEmployerLocation(url = "") {
  let host = "";
  try {
    host = new URL(String(url || "")).hostname;
  } catch {
    return false;
  }
  return Boolean(host) && !LOCATION_CHECK_SKIP_HOST_RE.test(host);
}

/** Merge per-frame `read_job_location` answers into one page record. */
export function mergeJobLocationFrames(frames = []) {
  const out = { locations: [], title: "", text: "" };
  for (const f of Array.isArray(frames) ? frames : []) {
    if (!f || f.ok === false) continue;
    for (const l of Array.isArray(f.locations) ? f.locations : []) {
      const s = String(l || "").trim();
      if (s && !out.locations.includes(s) && out.locations.length < 16) out.locations.push(s);
    }
    if (!out.title && f.title) out.title = String(f.title);
    if (f.text) out.text = `${out.text}\n${String(f.text)}`.slice(0, 80000);
  }
  return out;
}

/** Skip reason for a non-US employer page ("non-US: location \"Remote- UK\""), else "". */
export function nonUsEmployerPageReason(page = {}) {
  const evidence = detectNonUsEmployerPage(page);
  if (!evidence) return "";
  return /^non-US\b/i.test(evidence) ? evidence : `non-US: ${evidence}`;
}


const CLOSED_RES = [
  /\bno\s+longer\s+accepting\s+applications\b/i,
  /\bthis\s+(?:job|position|posting|role)\s+(?:is\s+no\s+longer\s+available|has\s+been\s+filled|has\s+expired|is\s+closed)\b/i,
  /\b(?:job|posting)\s+has\s+expired\b/i,
  /\bapplications?\s+(?:are|is)\s+(?:now\s+)?closed\b/i,
  // JazzHR (2026-12-01): "Hiring for this position has been put on hold at this time."
  /\bhiring\s+for\s+this\s+(?:position|job|role)\s+has\s+been\s+put\s+on\s+hold\b/i
];

/** Listing text says it is closed / expired, else "". */
export function detectClosedListing({ jdText = "" } = {}) {
  const jd = String(jdText || "");
  for (const re of CLOSED_RES) {
    const m = jd.match(re);
    if (m) return `closed listing ("${m[0]}")`;
  }
  return "";
}

/* ------------------------------------------------------------------------------------------
 * Non-US by pay currency / location wording (2026-12-01: "Location - Pan India"; a Spanish JD
 * with the salary in EUR; Himalayas "<Country> only"). Queue pre-check only — the employer-page
 * check above keeps its own currency rule. Conservative: any USD figure, or any mention of the
 * United States / US / USA, keeps the row for the currency rule; "US, Canada only" stays in.
 * ---------------------------------------------------------------------------------------- */
const US_MENTION_RE = buildRe(String.raw`\bunited\s+states\b|(?-i:\bUSA?\b|\bU\.S\.(?:A\.)?)`, "i");
const PAN_INDIA_RE = /\bpan[\s-]?india\b/i;
const PAN_INDIA_LOCATION_RE =
  /\b(?:locations?|based|work\s+location|job\s+location)\b[\s:\-–—]{0,6}(?:remote\b[\s,\-–—(/]{0,4})?pan[\s-]?india\b/i;
// A line that is only the location: "Pan India", "Remote - Pan India", "Pan India (Remote)".
const PAN_INDIA_LINE_RE =
  /^[^A-Za-z\n]*(?:(?:remote|locations?|hybrid|wfh|india|anywhere)[^A-Za-z\n]*)*pan[\s-]?india(?:[^A-Za-z\n]*(?:remote|hybrid|wfh|india|anywhere))*[^A-Za-z\n]*$/im;
const COUNTRY_ONLY_SRC =
  "India|Canada|United Kingdom|UK|Ireland|Germany|France|Spain|Portugal|Italy|Netherlands|Belgium|Poland|Romania|Bulgaria|Ukraine|Sweden|Denmark|Norway|Finland|Switzerland|Austria|Mexico|Brazil|Argentina|Colombia|Chile|Philippines|Australia|New Zealand|Singapore|Japan|Israel|South Africa|Nigeria|Kenya|Egypt|Pakistan|Vietnam|Indonesia|Malaysia|Thailand|Europe|EMEA|LATAM|Latin America|APAC"
    .replace(/ /g, "\\s+");
// Himalayas header / location pill on its own line: "India only", "Remote (Germany only)".
// A parenthetical inside a sentence ("RRSP matching (Canada only)") is not a location line.
const COUNTRY_ONLY_LINE_RE = new RegExp(
  String.raw`^[^A-Za-z\n(]*(?:(${COUNTRY_ONLY_SRC})\s+only|remote\b[^A-Za-z\n]*(${COUNTRY_ONLY_SRC})\s+only\s*\)?)\s*$`,
  "im"
);
// "Location requirements: Canada only", "Hiring in: Germany only", "Open to candidates in India only".
const COUNTRY_ONLY_LABEL_RE = new RegExp(
  String.raw`\b(?:locations?(?:\s+(?:requirements?|restrictions?))?|hiring\s+(?:in|from)|open\s+to|countr(?:y|ies)|regions?|eligibility)\b\s*[:\-–—]?\s*(?:remote\b[^A-Za-z\n]*)?(?:candidates\s+(?:in|from)\s+|in\s+)?(${COUNTRY_ONLY_SRC})\s+only\b`,
  "i"
);
// Canadian / Australian … dollar figures are not USD ("CAD $90,000 - $110,000", "C$90k", "$90,000 CAD").
const FOREIGN_DOLLAR_RE =
  /\$\s?\d[\d,.]*\s?k?(?:\s*(?:-|–|—|to)\s*\$?\s?\d[\d,.]*\s?k?)?\s?(?:CAD|AUD|NZD|SGD)\b|\b(?:CAD|AUD|NZD|SGD)\s?\$\s?\d[\d,.]*\s?k?(?:\s*(?:-|–|—|to)\s*\$?\s?\d[\d,.]*\s?k?)?|\b(?:CA|AU|NZ|C|A|S)\$\s?\d[\d,.]*\s?k?/g;
const NON_USD_FIGURE_RE =
  /[£€₹]\s?\d[\d.,]*|\b(?:GBP|EUR|INR|CAD|AUD)\s?\$?\s?\d[\d.,]{2,}|\bRs\.?\s?\d[\d.,]{2,}|\d[\d.,]*\s?k?\s?[€£]|\d[\d.,]+\s?k?\s?(?:GBP|EUR|INR|CAD|AUD|[Ee]uros?|[Rr]upees)(?![A-Za-z])|\d+(?:\.\d+)?\s?(?:LPA|lpa|[Ll]akhs?|[Ll]acs?)\b|\b(?:CA|AU|C|A)\$\s?\d[\d,.]*/g;
const NON_USD_UNIT_RE = /[£€₹]|GBP|EUR|INR|CAD|AUD|Rs|LPA|lakhs?|lacs?|euros?|rupees|(?:CA|AU|C|A)\$/i;
const PAY_UNIT_RE = /LPA|lakhs?|lacs?/i;
const PAY_WORD_NEAR_RE =
  /\b(?:salary|salaries|compensation|pay|remuneration|ctc|package|wages?|stipend|ote|salario|salarial|sueldo|retribuci[oó]n|gehalt|jahresgehalt|salaire|r[ée]mun[ée]ration)\b/i;
const PAY_RATE_AFTER_RE =
  /^[^.\n]{0,24}?(?:\bper\s+(?:year|annum|month|hour|day)\b|\ba\s+year\b|\bannually\b|\byearly\b|\bp\.a\.|\/\s?(?:yr|year|mo|month|hr|hour|h|day)\b|\bbrut[oa]s?\b|\banual(?:es)?\b|\bal\s+a[nñ]o\b|\bgross\b)/i;
const BIG_MONEY_AFTER_RE = /^\s?(?:m|mm|mn|bn|b|mio|millions?|billions?|millones)\b/i;

/** Pay figure in a non-USD currency when the text shows no USD figure at all, else "". */
function nonUsdPayEvidence(text) {
  const src = String(text || "");
  if (!src) return "";
  const rest = src.replace(FOREIGN_DOLLAR_RE, " ");
  if (USD_RE.test(rest) || /\$\s?\d/.test(rest)) return "";
  for (const m of src.matchAll(NON_USD_FIGURE_RE)) {
    const end = m.index + m[0].length;
    // Funding / revenue ("raised €50M"), not pay.
    if (BIG_MONEY_AFTER_RE.test(src.slice(end, end + 12))) continue;
    const unit = (m[0].match(NON_USD_UNIT_RE) || [""])[0];
    const isPay =
      PAY_UNIT_RE.test(unit) ||
      PAY_WORD_NEAR_RE.test(src.slice(Math.max(0, m.index - 60), end + 40)) ||
      PAY_RATE_AFTER_RE.test(src.slice(end, end + 40));
    if (!isPay) continue;
    return `pay in ${unit || "a non-USD currency"}, no USD figure: ${quoteEvidence(m[0], 40)}`;
  }
  return "";
}

function lineAt(text, index) {
  const start = text.lastIndexOf("\n", index - 1) + 1;
  const end = text.indexOf("\n", index);
  return text.slice(start, end < 0 ? text.length : end);
}

const SENTENCE_END_RE = /(?:[;!?]|(?<!\b[A-Za-z])\.)(?=\s|$)/g;

/**
 * The sentence around `index`: cut at line breaks and at "." / ";" / "!" / "?" before a space
 * (not inside "U.S. Government"), and never more than `span` characters either side.
 */
function sentenceAt(text, index, span = 220) {
  const lineStart = text.lastIndexOf("\n", index - 1) + 1;
  const line = lineAt(text, index);
  const at = index - lineStart;
  let start = 0;
  let end = line.length;
  for (const m of line.matchAll(SENTENCE_END_RE)) {
    const stop = m.index + m[0].length;
    if (stop <= at) start = stop;
    else {
      end = stop;
      break;
    }
  }
  return line.slice(Math.max(start, at - span), Math.min(end, at + span)).trim();
}

/**
 * Reason text when pay currency / location wording says the listing is not for a US-based
 * candidate, else "". Runs after `detectNonUsListing` in the queue pre-check.
 */
export function detectNonUsPayOrLocation({ title = "", jdText = "" } = {}) {
  const t = String(title || "");
  const jd = String(jdText || "");
  const text = `${t}\n${jd}`;

  if (PAN_INDIA_RE.test(t) && !LOC_US_RE.test(t)) return "non-US posting (title: Pan India)";
  const panLabel = jd.match(PAN_INDIA_LOCATION_RE);
  if (panLabel) return `non-US posting (${quoteEvidence(panLabel[0], 50)})`;
  const panLine = jd.match(PAN_INDIA_LINE_RE);
  if (panLine) return `non-US posting (location ${quoteEvidence(panLine[0], 50)})`;

  const onlyLine = text.match(COUNTRY_ONLY_LINE_RE);
  if (onlyLine) return `non-US posting (${(onlyLine[1] || onlyLine[2]).replace(/\s+/g, " ")} only)`;
  const onlyLabel = text.match(COUNTRY_ONLY_LABEL_RE);
  if (onlyLabel) {
    const line = lineAt(text, onlyLabel.index);
    if (!LOC_US_RE.test(line) && !US_MENTION_RE.test(line)) {
      return `non-US posting (${quoteEvidence(onlyLabel[0], 60)})`;
    }
  }

  if (!US_MENTION_RE.test(text)) {
    const pay = nonUsdPayEvidence(text);
    if (pay) return `non-US posting (${pay})`;
  }
  return "";
}

/* ------------------------------------------------------------------------------------------
 * Posting written in German (2026-12-02: title "… 100% remote, Vollzeit/Teilzeit, langfristiges
 * Projekt", JD "Fließende Deutschkenntnisse und Wohnsitz in Deutschland", no location on the
 * row, so no other non-US rule saw it). Fires on
 *  - an explicit residence-in-Germany requirement ("Wohnsitz in Deutschland"; English "must
 *    reside / be based in Germany" in a sentence with a requirement word and no US mention), or
 *  - text that reads as German: 4+ different German function words AND 2+ different German
 *    job-ad words, and more German than English function words.
 * One German word, a German company name ("Müller und Söhne GmbH"), a Munich office or a
 * "German is a plus" line in an English posting never trip it.
 * ---------------------------------------------------------------------------------------- */
const DE_RESIDENCE_RE =
  /\bWohnsitz\s+in\s+(?:Deutschland|der\s+Bundesrepublik|der\s+DACH[-\s]Region)/i;
const EN_DE_RESIDENCE_RE =
  /\b(?:residen(?:ce|cy|t)|resid(?:e|ing)|(?:be|are|is)\s+(?:based|located|domiciled)|live|living)\s+in\s+Germany\b/i;
const EN_DE_REQUIRED_RE = /\b(?:must|required|requirement|mandatory|only|have\s+to|has\s+to|needs?\s+to)\b/i;
const EN_DE_SOFT_RE = /\b(?:prefer\w*|ideally|a\s+plus|anywhere|worldwide|global(?:ly)?|america\w*)\b/i;
const wordListRe = (words) =>
  new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${words})(?![\p{L}\p{N}])`, "giu");
const DE_FUNCTION_RE = wordListRe(
  "und|oder|für|wir|sind|nicht|eine|einer|eines|einem|einen|sowie|auch|werden|wird|unser|unsere|unserer|unserem|dein|deine|deinen|deiner|ihre|ihren|haben|zum|zur|möglich|auf|sich|dich|nach|wie|durch|wenn|dass|bzw|bist|kannst|hast"
);
const DE_JOB_AD_RE = wordListRe(
  "Vollzeit|Teilzeit|Deutschkenntnisse|Anforderungen|Aufgaben|Aufgabengebiet|Erfahrung|Erfahrungen|Berufserfahrung|Kenntnisse|Bewerbung|Unternehmen|Festanstellung|Freiberuflich|Wohnsitz|Sprache|Standort|Arbeitsort|Einsatzort|Gehalt|Studium|Ausbildung|Arbeitszeit|Verlängerung|Dauer|Projektdauer|Kapazität|Geschäftszeiten|Stellenbeschreibung|Voraussetzungen|Tätigkeiten|Zusammenarbeit|Mitarbeiter|Homeoffice|freuen"
);
const EN_FUNCTION_RE = wordListRe("the|and|of|with|for|you|your|our|are|this|that|we|to");

function distinctMatches(text, re) {
  const all = text.match(re) || [];
  return { count: all.length, distinct: [...new Set(all.map((w) => w.toLowerCase()))] };
}

/** Reason text when the posting is written in German or requires residence in Germany, else "". */
export function detectGermanPosting({ title = "", jdText = "" } = {}) {
  const text = `${String(title || "")}\n${String(jdText || "")}`.normalize("NFC");
  const home = text.match(DE_RESIDENCE_RE);
  if (home) return `non-US posting (residence in Germany required: ${quoteEvidence(home[0], 50)})`;
  for (const m of text.matchAll(new RegExp(EN_DE_RESIDENCE_RE.source, "gi"))) {
    const sentence = sentenceAt(text, m.index);
    if (!EN_DE_REQUIRED_RE.test(sentence)) continue;
    if (EN_DE_SOFT_RE.test(sentence) || US_MENTION_RE.test(sentence)) continue;
    return `non-US posting (residence in Germany required: ${quoteEvidence(sentence, 70)})`;
  }
  const fn = distinctMatches(text, DE_FUNCTION_RE);
  if (fn.distinct.length < 4) return "";
  const ad = distinctMatches(text, DE_JOB_AD_RE);
  if (ad.distinct.length < 2) return "";
  if (fn.count <= (text.match(EN_FUNCTION_RE) || []).length) return "";
  const shown = [...new Set((text.match(DE_JOB_AD_RE) || []))].slice(0, 3).join(", ");
  return `non-US posting (written in German: ${shown})`;
}

/* ------------------------------------------------------------------------------------------
 * Non-US "Remote" (2026-12-02): the title says Remote, but Built In's header reads "Hiring
 * Remotely in <Country>" (Ciklum: Slovakia, Avid: India, BeyondMenu: "Cairo, EGY"), the hours
 * are set in a non-US time zone ("Remote (1-10 pm IST)"), or the body requires residence in a
 * non-US country ("must be based in India"). Kept: "Hiring Remotely in USA / <US city, ST>",
 * "Remote (US)", and anything that names the US next to the other country.
 *  - "Hiring Remotely in": only the FIRST such line counts (later ones are similar-job cards).
 *  - time zone: a non-US zone with an hour range or "shift / hours / time zone" next to it, in a
 *    sentence with no US zone and no "overlap / collaborate" wording; never when the posting is
 *    clearly US remote (title / "Remote (US)" / US work-authorization sentence).
 *  - residence: residence / based / located in + a non-US country or region, a requirement word
 *    in the same sentence, nothing soft (prefer, ideally, a plus) and no US mention there.
 * ---------------------------------------------------------------------------------------- */
const HIRING_REMOTELY_RE = /\bHiring\s+Remotely\s+in\s+([^\n]{2,80})/i;
const NON_US_EXTRA_PLACE_RE = buildRe(
  String.raw`\b(?:Slovakia|Slovak\s+Republic|Bratislava|Slovenia|Egypt|Cairo|Turkey|T[üu]rkiye|Istanbul|Morocco|Tunisia|Ghana|Jordan|Lebanon|UAE|United\s+Arab\s+Emirates|Dubai|Saudi\s+Arabia|Qatar|Bangladesh|Sri\s+Lanka|Nepal|China|Hong\s+Kong|Taiwan|Korea|Peru|Ecuador|Venezuela|Guatemala|Panama|Dominican\s+Republic|Jamaica|Armenia|Moldova|Belarus|Kazakhstan|Uzbekistan|Russia|Luxembourg|Cyprus|Malta|Iceland|Albania|Bosnia|Macedonia|Montenegro|Kosovo)\b|,\s*(?-i:(?!USA\b)[A-Z]{3})\s*$`,
  "i"
);
const NON_US_TZ_RE = buildRe(
  String.raw`(?-i:\b(?:IST|CET|CEST|EET|EEST|BST|AEST|AEDT|ACST|AWST|NZST|NZDT|SGT|PHT|PKT|JST|KST|HKT|WIB|BRT)\b)|\b(?:India|Indian|Central\s+European|Eastern\s+European|British\s+Summer|Philippine|Singapore|Australian\s+Eastern|Japan|Brasilia)\s+(?:Standard\s+)?Time\b|\b(?:GMT|UTC)\s*\+\s*(?:[1-9]|1[0-4])(?::?[0-5]\d)?\b`,
  "i"
);
const US_TZ_RE = buildRe(
  String.raw`(?-i:\b(?:EST|EDT|CST|CDT|MST|MDT|PST|PDT|AKST|HST|ET|CT|MT|PT)\b)|\b(?:Eastern|Central|Mountain|Pacific|Alaska|Hawaii)\s+(?:Standard\s+|Daylight\s+)?(?:time|hours|zone)\b|\bU\.?S\.?\s+(?:time\s*zones?|hours|business\s+hours|shift)\b|\b(?:GMT|UTC)\s*-\s*(?:[4-9]|10)\b`,
  "i"
);
const TZ_WORK_RE =
  /\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?\s*(?:-|–|—|to)\s*\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?|\b(?:shifts?|hours|time\s*zones?|timezones?|working\s+day|business\s+day)\b/i;
const TZ_COLLAB_RE =
  /\b(?:overlap\w*|collaborat\w*|coordinat\w*|partner\w*|teams?\s+(?:in|across|based)|offshore|onshore|stakeholders?|clients?\s+in|flexib\w+|some\s+early|occasional\w*|across\s+time\s*zones|multiple\s+time\s*zones)\b/i;
const US_REMOTE_CLEAR_RE = buildRe(
  String.raw`\bremote\s*[-–—,:/]?\s*\(?\s*(?:(?-i:US|USA|U\.S\.A?\.?)|United\s+States)\b|\b(?:(?-i:US|USA|U\.S\.)|United\s+States)[\s-]*(?:based\s+)?remote\b|\bHiring\s+Remotely\s+in\s+(?:the\s+)?(?:(?-i:US|USA|U\.S\.A?\.?)|United\s+States)\b|\b(?:anywhere|nationwide)\s+in\s+the\s+(?:(?-i:US|U\.S\.)|United\s+States)\b`,
  "i"
);
const NON_US_RESIDENCE_PLACE_SRC =
  String.raw`(?:the\s+)?(?:India|Canada|United\s+Kingdom|UK|U\.K\.|Ireland|Germany|France|Spain|Portugal|Italy|Netherlands|Belgium|Poland|Romania|Bulgaria|Ukraine|Slovakia|Czech\s+Republic|Czechia|Hungary|Serbia|Croatia|Greece|Sweden|Denmark|Norway|Finland|Switzerland|Austria|Mexico|Brazil|Argentina|Colombia|Chile|Peru|Costa\s+Rica|Philippines|Australia|New\s+Zealand|Singapore|Japan|Israel|Egypt|South\s+Africa|Nigeria|Kenya|Pakistan|Vietnam|Indonesia|Malaysia|Thailand|Europe|the\s+EU|EU|EMEA|LATAM|Latin\s+America|APAC|Asia)\b`;
const NON_US_RESIDENCE_RE = buildRe(
  String.raw`\b(?:residen(?:ce|cy|ts?)|resid(?:e|ing)|(?:be|are|is)\s+(?:currently\s+)?(?:based|located|domiciled)|live|living|work\s+from)\s+(?:of\s+|in\s+|within\s+)${NON_US_RESIDENCE_PLACE_SRC}`,
  "gi"
);
const RESIDENCE_REQUIRED_RE = /\b(?:must|required|requirement|mandatory|only|have\s+to|has\s+to|needs?\s+to|should)\b/i;
const RESIDENCE_SOFT_RE =
  /\b(?:prefer\w*|ideally|a\s+plus|bonus|anywhere|worldwide|global(?:ly)?|america\w*|or\s+(?:the\s+)?(?:US|USA|United\s+States))\b/i;

/** Reason text when a "Remote" posting is for a non-US location / time zone / residence, else "". */
export function detectNonUsRemote({ title = "", jdText = "" } = {}) {
  const t = String(title || "");
  const jd = String(jdText || "");
  const text = `${t}\n${jd}`;

  const hr = text.match(HIRING_REMOTELY_RE);
  if (hr) {
    const place = hr[1].replace(/\s+/g, " ").trim();
    const kind = classifyLocationLine(place);
    if (kind === "non_us" || (kind !== "us" && NON_US_EXTRA_PLACE_RE.test(place)) || (kind !== "us" && PAN_INDIA_RE.test(place))) {
      return `non-US remote ("Hiring Remotely in ${place.slice(0, 50)}")`;
    }
    if (kind === "us") return "";
  }

  const usClear =
    LOC_US_RE.test(t) || US_REMOTE_CLEAR_RE.test(text) || US_ELIGIBILITY_RE.test(text);
  if (usClear) return "";

  for (const m of text.matchAll(new RegExp(NON_US_TZ_RE.source, "gi"))) {
    const sentence = sentenceAt(text, m.index, 120);
    if (US_TZ_RE.test(sentence) || US_MENTION_RE.test(sentence) || TZ_COLLAB_RE.test(sentence)) continue;
    if (!TZ_WORK_RE.test(sentence)) continue;
    return `non-US remote (time zone ${quoteEvidence(sentence, 60)})`;
  }

  for (const m of text.matchAll(NON_US_RESIDENCE_RE)) {
    const sentence = sentenceAt(text, m.index);
    if (!RESIDENCE_REQUIRED_RE.test(sentence)) continue;
    if (RESIDENCE_SOFT_RE.test(sentence) || US_MENTION_RE.test(sentence)) continue;
    return `non-US remote (residence required: ${quoteEvidence(sentence, 70)})`;
  }
  return "";
}

/* ------------------------------------------------------------------------------------------
 * Hybrid / on-site postings (2026-12-01) — opt-in "remote only" rule (`skip_hybrid_onsite`,
 * popup "Skip hybrid / on-site postings"). Seen: a workplace-type label "Hybrid", "N days per
 * week in the office", "this role is hybrid", "will become hybrid" (office opening later),
 * "must work on-site in <city>", an office city list in a posting that never says remote.
 * Conservative — a false skip loses a job, a miss only costs a pause. Three tiers:
 *  1. always: a workplace-type label ("Location Type: Hybrid"), "will become hybrid", "not a
 *     remote role" — unless the same line offers remote next to it ("Hybrid / Remote");
 *  2. wording about this role (N office days a week, "this role is hybrid", "must work
 *     on-site") — only when the posting does not call itself remote ("Remote" in the title,
 *     "fully remote", "Remote (US)", "Location: Remote") and the sentence does not make it
 *     optional / local-only / occasional; same for a title tag "… (Hybrid)";
 *  3. looser wording and an office city list — only when the posting never mentions remote
 *     work at all.
 * "hybrid cloud", "a hybrid of admin and developer", "on-site at the client occasionally" and
 * "Remote (US)" never trip it.
 * ---------------------------------------------------------------------------------------- */
// "on site" with a space only where it reads as a place ("work on site in Austin"), never
// "work on site performance" / "on Site Reliability".
const ONSITE = String.raw`(?:on-?site|on\s+site(?=\s*(?:$|[.,;:)\n]|(?:in|at)\b|\d|full[-\s]?time\b|daily\b|every\b|each\b|(?:one|two|three|four|five)\b)))`;
const WP_WORD = String.raw`(?:hybrid|${ONSITE}|in[-\s]office|in[-\s]person)`;
const WP_NUM = String.raw`(?:\d|one|two|three|four|five)(?:\s*(?:-|–|to|or)\s*(?:\d|two|three|four|five))?\+?`;
const WP_PER_WEEK = String.raw`(?:(?:per|a|each|every)\s+week|\/\s?w(?:ee)?k|weekly)`;
// "per week", "/wk", "weekly" and the bare "week" of a title tag ("Onsite 4x week").
const WP_WEEK = String.raw`(?:${WP_PER_WEEK}|w(?:ee)?k\b)`;
const WP_OFFICE = String.raw`(?:the\s+|our\s+|an?\s+)?(?:[\w.&'-]+\s+){0,3}?(?:office|${ONSITE}|in[-\s]person|campus|headquarters|hq)\b`;
const WP_GO = String.raw`(?:work|be|report|commute|come)`;
const WP_AT_OFFICE = String.raw`(?:${ONSITE}|in[-\s]office|in[-\s]person|(?:in|to|at|into|from)\s+(?:the|our)\s+(?:[\w.&'-]+\s+){0,3}?office\b)`;

const HYBRID_ALWAYS_RES = [
  // "Location Type: Hybrid", "Workplace type: On-site", "Work model - Hybrid"
  new RegExp(
    String.raw`\b(?:location\s*type|workplace(?:\s*type)?|work\s*place\s*type|work\s*(?:type|model|mode|arrangement|setting|style)|remote\s*(?:status|policy|type))\s*[:\-–—]\s*${WP_WORD}`,
    "gi"
  ),
  // "will become hybrid", "is expected to transition to a hybrid schedule once the office opens"
  /\b(?:will|expected\s+to|plans?\s+to|planned\s+to|going\s+to)\s+(?:become|be\s+(?:moving|transitioning|shifting)\s+to|transition\s+to|move\s+to|shift\s+to|convert\s+to)\s+(?:an?\s+)?hybrid\b(?=\s*(?:$|[.,;:)(\n]|role\b|position\b|schedule\b|work\b|working\b|arrangement\b|model\b|in\b|once\b|when\b|after\b|starting\b|by\b|as\b))/gi,
  // "this is not a remote position", "no remote option", "remote work is not available"
  /\bnot\s+an?\s+remote\s+(?:role|position|job|opportunity)\b/gi,
  /\bno\s+remote\s+(?:work|option)\b/gi,
  /\bremote\s+work\s+is\s+not\s+(?:available|an\s+option|offered|permitted)\b/gi,
  // Indeed-style badge "Hybrid remote in Austin, TX"
  /\b[Hh]ybrid\s+[Rr]emote\s+in\s+[A-Z][a-z]/g
];

const HYBRID_ROLE_RES = [
  // "3 days per week in the office", "2-3 days a week in our Austin office", "2 days/week onsite"
  new RegExp(String.raw`\b${WP_NUM}\s+days?\s+${WP_PER_WEEK}\s+(?:(?:in|at|from|of)\s+)?${WP_OFFICE}`, "gi"),
  // "in the office 3 days per week"
  new RegExp(
    String.raw`\b(?:in|at|from|into|to)\s+(?:the|our|an?)\s+(?:[\w.&'-]+\s+){0,3}?office\s+(?:at\s+least\s+|a\s+minimum\s+of\s+)?${WP_NUM}\s+(?:days?|x|times)\s+${WP_PER_WEEK}`,
    "gi"
  ),
  // "on-site 3 days per week"
  new RegExp(
    String.raw`\b(?:on[-\s]?site|in[-\s]office|in[-\s]person)\s+(?:at\s+least\s+|a\s+minimum\s+of\s+|for\s+)?${WP_NUM}\s+days?\s+${WP_PER_WEEK}`,
    "gi"
  ),
  // "Onsite 4x week", "on-site 3x a week", "in-office 4 times per week", "onsite 3 days/week"
  new RegExp(
    String.raw`\b(?:on[-\s]?site|in[-\s]office|in[-\s]person)\s+(?:at\s+least\s+|a\s+minimum\s+of\s+|for\s+)?${WP_NUM}\s*(?:x|times?|days?)\s*${WP_WEEK}`,
    "gi"
  ),
  // "4x a week onsite", "3 times per week in the office"
  new RegExp(String.raw`\b${WP_NUM}\s*(?:x|times?)\s*${WP_WEEK}\s+(?:(?:in|at|from)\s+)?${WP_OFFICE}`, "gi"),
  // "a minimum of three coordinated days in the office per week"
  new RegExp(
    String.raw`\b${WP_NUM}\s+(?:[\w-]+\s+)?days?\s+(?:in|at)\s+(?:the|our)\s+(?:[\w.&'-]+\s+){0,3}?office\s+${WP_PER_WEEK}`,
    "gi"
  ),
  // "This role will be based in our New York office"
  /\b(?:role|position|job)\s+(?:is|will\s+be)\s+based\s+(?:in|at|out\s+of)\s+(?:our|the)\s+(?:[\w.&'-]+\s+){0,3}?(?:office|headquarters|hq)\b/gi,
  // "a hybrid schedule", "hybrid position" (not "hybrid cloud", not "a hybrid role combining …").
  // A company-wide "hybrid work model with hubs in …" is tier 3: single roles may still be remote.
  /\bhybrid\s+(?:role|position|(?:work(?:ing)?\s+)?schedule)\b/gi,
  // "This role is hybrid", "the position is 100% on-site"
  new RegExp(
    String.raw`\b(?:this|the)\s+(?:role|position|job|opportunity)\s+(?:is|will\s+be)\s+(?:an?\s+)?(?:currently\s+|fully\s+|100\s?%\s+)?${WP_WORD}`,
    "gi"
  ),
  new RegExp(
    String.raw`\bthis\s+is\s+an?\s+(?:fully\s+|100\s?%\s+)?${WP_WORD}\s+(?:role|position|job|opportunity)\b`,
    "gi"
  ),
  // "must work on-site in Austin", "required to report to our Dallas office"
  new RegExp(String.raw`\bmust\s+(?:be\s+able\s+to\s+)?${WP_GO}\s+${WP_AT_OFFICE}`, "gi"),
  new RegExp(String.raw`\b(?:required|expected|needs?|needed)\s+to\s+${WP_GO}\s+${WP_AT_OFFICE}`, "gi")
];

/** "hybrid" as tech / duties, not a workplace: "hybrid cloud", "a hybrid of admin and dev". */
const HYBRID_NOT_WORKPLACE_RE =
  /^\s*(?:role\s+|position\s+)?[-–—:,(]?\s*(?:of\b|between\b|cloud\b|multi[-\s]?cloud\b|infrastructure\b|architectures?\b|environments?\b|deployments?\b|on-?prem|(?:that\s+|which\s+)?(?:combin|blend|mix|span|bridg))/i;
/** Same sentence makes it optional, local-only, or occasional. */
const WP_OPTIONAL_RE =
  /\b(?:optional(?:ly)?|option\s+to|welcome\s+to|encouraged|invited\s+to|(?:may|can)\s+choose|voluntar\w+|if\s+you(?:'d|\s+would)?\s+(?:like|prefer|wish|choose)|if\s+(?:you(?:['’]re)?\s+)?(?:live|reside|(?:are\s+)?(?:located|based|local|near|within))|(?:for|of)\s+(?:those|employees|candidates|team\s+members)\s+(?:who|that|living|located|based|within|near|local)|within\s+\d+\s+miles|commuting\s+distance|not\s+required|no\s+requirement|occasional(?:ly)?|as\s+needed|when\s+needed|periodic(?:ally)?|quarterly|from\s+time\s+to\s+time|a\s+few\s+times|(?:once|twice)\s+(?:a|per)\s+(?:month|quarter|year)|(?:times?|days?)\s+(?:a|per)\s+(?:month|quarter|year)|for\s+(?:the\s+|an?\s+|our\s+|your\s+)?(?:\w+\s+)?(?:onboarding|training|orientation|meetings?|interviews?|events?|off-?sites?|workshops?|kick-?offs?|summits?|retreats?))\b/i;
const REMOTE_ANY_RE =
  /\bremote(?:ly)?\b|\bwork(?:ing)?\s+from\s+(?:home|anywhere)\b|\bWFH\b|\btelecommut|\btelework|\bdistributed\s+team\b|\bvirtual\s+(?:role|position|office)\b/i;
/** The posting calls itself remote. */
const REMOTE_CLEAR_RE =
  /(?<!\b(?:weeks?|days?|months?)\s+(?:(?:per|a|each)\s+year\s+)?of\s+)\b(?:fully|100\s?%|completely|entirely|permanently)[\s-]+remote\b|\bremote[\s-]first\b|\bremote\s*[-–—,]?\s*\(?\s*(?:USA?\b|U\.S\.|United\s+States|anywhere|nationwide)|\b(?:role|position|job|opportunity)\s+is\s+(?:an?\s+)?(?:fully\s+|100\s?%\s+)?remote\b(?![-\s]friendly)|\bthis\s+is\s+an?\s+(?:fully\s+|100\s?%\s+)?remote\s+(?:role|position|job|opportunity)\b|\bwork\s+from\s+anywhere\b|\b(?:location|workplace)(?:\s*type)?\s*[:\-–—]\s*remote\b/i;
const HYBRID_TITLE_TAG_RE =
  /(?:^|[([\-–—|,:/]\s*)(hybrid|on-?site|in[-\s]office)\s*(?:$|[)\]\-–—|,:/])/i;
// A title that states the office rhythm: "… - NYC (Onsite 4x week)", "(4 days onsite)",
// "3 days/week in office", "In-office 3 days".
const HYBRID_TITLE_RHYTHM_RE = new RegExp(
  String.raw`\b${WP_NUM}\s*(?:days?|x)\s*(?:${WP_WEEK}\s*)?(?:on[-\s]?site|in[-\s](?:the\s+)?office|in[-\s]person)\b|\b(?:on[-\s]?site|in[-\s]office|in[-\s]person)\s+${WP_NUM}\s*(?:days?|x)\b`,
  "i"
);
const HYBRID_WEAK_RES = [
  // "Location: New York, NY (Hybrid)"
  /\b(?:locations?|job\s+location|work\s+location|office\s+location)\s*[:\-–—]\s*[^\n]{0,80}?\b(?:hybrid|on-?site)\b/gi,
  /\bhybrid\s+(?:work(?:ing)?\s+(?:model|arrangement|environment|policy)|in[-\s]office)\b/gi,
  /\b(?:on-?site|in[-\s]office|in[-\s]person)\s+(?:role|position|only|required|presence\s+(?:is\s+)?required)\b/gi
];
const LOCATION_LIST_RE =
  /\b(?:locations?|job\s+locations?|office\s+locations?|work\s+locations?)\s*[:\-–—]\s*([^\n]{5,160})/i;
const CITY_STATE_RE = new RegExp(
  String.raw`[A-Z][A-Za-z.'’-]+(?:\s+[A-Z][A-Za-z.'’-]+){0,2},\s*(?:${STATE_ABBR_ALT})\b`,
  "g"
);

const REMOTE_ALTERNATIVE_AFTER_RE =
  /^\s*remote\b|(?:\bor\b|\/|\()\s*(?:fully\s+|100\s?%\s+)?remote\b|\bremote\s+(?:for|option|if|is\s+(?:available|possible|an\s+option)|roles?|positions?|openings?)\b/i;
// "may be performed remotely within the United States -OR- as a hybrid position"
const REMOTE_ALTERNATIVE_BEFORE_RE =
  // "remote-friendly" (2026-12-06) is not a remote alternative: "remote-friendly, one day per week in the office".
  /\bremote(?:ly)?\b(?![-\s]friendly)[^.;]{0,30}$|\bremote(?:ly)?\b(?![-\s]friendly)[^.;]{0,70}(?:\bor\b|\/)[^.;]{0,25}$/i;

/** False when the wording around a match makes it tech ("hybrid cloud"), optional or mixed with remote. */
function hybridMatchCounts(text, m, { remoteBeforeOk = false } = {}) {
  const end = m.index + m[0].length;
  const afterLine = text.slice(end, end + 70).split("\n")[0];
  const h = m[0].toLowerCase().lastIndexOf("hybrid");
  if (h >= 0) {
    const from = m.index + h + 6;
    if (HYBRID_NOT_WORKPLACE_RE.test(text.slice(from, from + 70).split("\n")[0])) return false;
  }
  const saysNoRemote = /^(?:not?\b|remote\s+work\s+is\s+not|hybrid\s+remote\s+in)/i.test(m[0]);
  // "hybrid or remote", "Hybrid / Remote", "on-site (remote for candidates outside NYC)" — but
  // not "a hybrid position, a mix of in-office and remote work".
  if (!saysNoRemote && REMOTE_ALTERNATIVE_AFTER_RE.test(afterLine.slice(0, 60))) return false;
  const beforeLine = text.slice(Math.max(0, m.index - 110), m.index).split("\n").pop();
  // "remote or in the office 3 days per week".
  if (!remoteBeforeOk && !saysNoRemote && REMOTE_ALTERNATIVE_BEFORE_RE.test(beforeLine)) return false;
  return !WP_OPTIONAL_RE.test(`${beforeLine} ${m[0]} ${afterLine}`);
}

function firstHybridEvidence(text, list, opts) {
  for (const re of list) {
    for (const m of text.matchAll(re)) {
      if (hybridMatchCounts(text, m, opts)) return quoteEvidence(m[0], 70);
    }
  }
  return "";
}

/**
 * Remote now, hybrid / on-site later (2026-12-02): "The position will start as a remote role,
 * but is seeking people who must be able to work hybrid from our Austin, Texas facility in the
 * future." — deep in a JD whose header only names the city. One sentence must hold a "starts
 * remote" phrase, a turn (but / then / until / before / and will …) and a workplace word that
 * is not negated. "may / might / could become hybrid", "no on-site requirement" and "on-site
 * onboarding" stay in; so does everything `hybridMatchCounts` drops (optional, occasional).
 */
const REMOTE_FIRST = String.raw`(?:(?:start(?:s|ing)?|begins?|beginning)\s+(?:out\s+|off\s+)?(?:as\s+)?(?:an?\s+)?(?:fully\s+)?remote\b|(?:initially|temporarily)\s+(?:be\s+)?(?:an?\s+)?(?:fully\s+)?remote\b|remote\s+(?:initially|at\s+first|to\s+(?:start|begin)|for\s+now|for\s+the\s+(?:first|initial)\b))`;
const HYBRID_LATER_RES = [
  new RegExp(
    String.raw`\b${REMOTE_FIRST}[^.\n]{0,140}?\b(?:but|then|until|before|after\s+which|followed\s+by|and\s+(?:will|then|later|eventually))\b[^.\n]{0,110}?(?<!\b(?:no|not|never|without)\s+(?:[\w-]+\s+){0,2})\b(?:hybrid|${ONSITE}|in[-\s]office)(?!\s+(?:onboarding|training|orientation|meetings?|events?|visits?|travel|workshops?|kick-?offs?|interviews?)\b)`,
    "gi"
  )
];
const HYBRID_LATER_UNSURE_RE = /\b(?:may|might|could|possibl[ey]|potential(?:ly)?|optional(?:ly)?)\b/i;

function hybridLaterEvidence(text) {
  for (const re of HYBRID_LATER_RES) {
    for (const m of text.matchAll(re)) {
      if (HYBRID_LATER_UNSURE_RE.test(m[0])) continue;
      if (hybridMatchCounts(text, m, { remoteBeforeOk: true })) return quoteEvidence(m[0], 110);
    }
  }
  return "";
}

/**
 * Evidence text when the posting is clearly hybrid or on-site (not a remote job), else "".
 * @param {{ title?: string, jdText?: string }} job
 */
export function detectHybridOrOnsite({ title = "", jdText = "" } = {}) {
  const t = String(title || "");
  const jd = String(jdText || "");
  const text = `${t}\n${jd}`;
  const always = firstHybridEvidence(text, HYBRID_ALWAYS_RES, { remoteBeforeOk: true });
  if (always) return always;
  // "Starts remote, hybrid from our <city> office later" — the remote part is temporary.
  const later = hybridLaterEvidence(text);
  if (later) return later;
  // A posting that calls itself remote stays.
  if (REMOTE_ANY_RE.test(t)) return "";
  // A title that states the office rhythm ("… (Onsite 4x week)") and never says remote is an
  // on-site job, whatever boilerplate the body carries.
  if (HYBRID_TITLE_RHYTHM_RE.test(t)) return `title ${quoteEvidence(t, 70)}`;
  if (REMOTE_CLEAR_RE.test(jd)) return "";
  const role = firstHybridEvidence(text, HYBRID_ROLE_RES);
  if (role) return role;
  if (HYBRID_TITLE_TAG_RE.test(t)) return `title ${quoteEvidence(t, 70)}`;
  if (REMOTE_ANY_RE.test(jd)) return "";
  const weak = firstHybridEvidence(text, HYBRID_WEAK_RES);
  if (weak) return weak;
  const list = jd.match(LOCATION_LIST_RE);
  if (list && (list[1].match(CITY_STATE_RE) || []).length >= 2) {
    return `office locations ${quoteEvidence(list[1], 60)}, no remote option in the posting`;
  }
  return "";
}

/** Pre-check verdict for the opt-in remote-only rule (code `hybrid_onsite`). */
export function hybridOnsiteVerdict(job = {}) {
  const evidence = detectHybridOrOnsite({
    title: job.title ?? job.jobTitle ?? "",
    jdText: job.jdText || ""
  });
  if (!evidence) return { skip: false, code: "", reason: "" };
  return { skip: true, code: "hybrid_onsite", reason: `hybrid / on-site posting (${evidence})` };
}

/* ------------------------------------------------------------------------------------------
 * Federal / government-contractor projects (user, 2026-12-04: "skip always these kind of
 * federal projects" — Trilogy Federal, Koniag, Powerhouse, Anduril all stalled on clearance,
 * NACI, ANC-shareholder or Java-years questions). Always on, for every person.
 * Signals: a title naming federal / clearance / public trust; a company with "Federal" in its
 * name or on the gov-contractor list; a JD sentence naming a security clearance or public trust
 * (any wording, also "able to obtain"), a federal background investigation (NACI, MBI, Tier 2/4),
 * Alaska Native / ANC shareholder / tribal or 8(a) preference, a federal agency client.
 * Not: EEO / VEVRAA / E-Verify boilerplate ("federal, state and local laws", "as a federal
 * contractor"), a clearance sentence that only says none is needed, "fingerprint clearance",
 * banks / credit unions named "Federal", "Federal University".
 * ---------------------------------------------------------------------------------------- */
const FED_TITLE_RE =
  /\b(?:federal|fed\s+civ|public\s+trust|(?:security|secret|ts\s?\/\s?sci)\s+clearance|clearance\s+required|cleared|ts\s?\/\s?sci|top\s+secret|dod|govcon)\b/i;
const FED_COMPANY_RE = /\bfederal\b/i;
const FED_COMPANY_NOT_RE =
  /\bfederal\s+(?:credit\s+union|savings|home\s+loan|reserve|express|signal|mogul|realty|agricultural\s+mortgage|university)\b|\bfederated\b/i;
const GOV_CONTRACTORS = [
  "koniag", "anduril", "booz allen", "leidos", "saic", "science applications international",
  "caci", "mantech", "general dynamics", "gdit", "peraton", "lockheed martin",
  "northrop grumman", "raytheon", "rtx", "bae systems", "l3harris", "maximus", "icf",
  "perspecta", "unisys federal", "accenture federal", "deloitte government", "guidehouse",
  "nana", "chugach", "arctic slope", "asrc", "bristol bay", "ahtna", "doyon", "calista",
  "sealaska", "cook inlet region", "ciri", "trilogy federal"
].map((s) => s.toLowerCase());
const FED_JD_RES = [
  /\b(?:security|secret|government|federal|dod|doe|dhs|ts\s?\/\s?sci|top\s+secret|interim)\s+clearances?\b/i,
  /\b(?:active|current|obtain|maintain|eligib\w*|hold)\b[^.\n]{0,40}\bclearances?\b/i,
  /\bts\s?\/\s?sci\b|\bpublic\s+trust\b/i,
  /\bNACI\b|\bMBI\b|\bmoderate\s+background\s+investigation\b|\btier\s+[1-5]\s+(?:background\s+)?investigation\b|\bsuitability\s+determination\b/i,
  /\balaska\s+native\b|\bANC\s+(?:shareholder|descendant)|\bshareholders?\s+(?:of|in)\s+[A-Z][\w\s,.]{0,40}\b(?:corporation|inc)\b|\btribal(?:ly)?\s+owned\b|\b8\s?\(a\)/i,
  // "government agencies" alone is a customer list in company blurbs (Cynet, Better Impact, 12-04) → federal only.
  /\bfederal\s+(?:(?:and|&)\s+(?:state|defense|commercial|civilian)\s+|civilian\s+|defense\s+)?(?:client|customer|agenc(?:y|ies)|program|project|contract|sector|civilian|health\s+agency)s?\b|\bgovernment\s+(?:client|customer|program|project|contract)s?\b|\bfederal\s+government\b/i,
  // 2026-12-06: "As a government contractor, …" (EEO sentences are dropped by FED_BOILERPLATE_RE),
  // "U.S. Government agencies / missions".
  /\bgovernment[-\s]contract(?:or|ing)s?\b|\b(?:U\.?S\.?|united\s+states)\s+(?:federal\s+)?government\s+(?:client|customer|agenc(?:y|ies)|partner|mission|program|project|contract|sector)s?\b/i,
  /\bdepartment\s+of\s+(?:defense|veterans\s+affairs|homeland\s+security|state|energy|justice|the\s+(?:army|navy|air\s+force|treasury|interior))\b|\b(?:DoD|USCIS|CBP|FEMA|FAA|NIH|CDC)\b/,
  /\bcenters\s+for\s+medicare\b|\bveterans\s+affairs\b|\b(?:U\.?S\.?|united\s+states)\s+(?:army|navy|air\s+force|marine\s+corps|coast\s+guard|space\s+force)\b/i
];
const FED_BOILERPLATE_RE =
  /\bequal\s+(?:employment\s+)?opportunity\b|\be-?verify\b|\bvevraa\b|\baffirmative\s+action\b|\bprotected\s+veteran|\bofccp\b|\bdiscriminat\w*|\bpay\s+transparency\b|\bfederal,\s+state(?:,)?\s+(?:and|or)\s+local\b|\bas\s+a\s+federal\s+contractor\b|\bapplicable\s+(?:federal|law)|\bsocial\s+security\s+administration\b/i;
const FED_NOT_CLEARANCE_RE = /\bfingerprint\w*[-\s]+(?:based\s+)?(?:background\s+)?clearance\b|\bclearance\s+from\s+HR\b|\bmedical\s+clearance\b|\bcredit\s+clearance\b/i;

/** Evidence text when the row looks like a federal / government-contractor project, else "". */
export function detectFederalProject({ title = "", company = "", jdText = "" } = {}) {
  const t = String(title || "");
  if (FED_TITLE_RE.test(t) && !/\bfederal\s+university\b/i.test(t)) return `title ${quoteEvidence(t, 90)}`;
  const c = String(company || "").trim();
  const cl = c.toLowerCase().replace(/[.,]/g, "").replace(/\s+/g, " ");
  if (c && FED_COMPANY_RE.test(c) && !FED_COMPANY_NOT_RE.test(c)) return `company ${quoteEvidence(c, 60)}`;
  if (cl && GOV_CONTRACTORS.some((n) => cl === n || cl.startsWith(`${n} `))) {
    return `company ${quoteEvidence(c, 60)} (government contractor)`;
  }
  const jd = String(jdText || "");
  for (const re of FED_JD_RES) {
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
    for (const m of jd.matchAll(g)) {
      const sentence = sentenceAt(jd, m.index);
      if (FED_BOILERPLATE_RE.test(sentence) || FED_NOT_CLEARANCE_RE.test(sentence)) continue;
      return quoteEvidence(sentence, 90);
    }
  }
  return "";
}

/** Pre-check verdict for the federal-project rule (code `federal_project`, always on). */
export function federalProjectVerdict(job = {}) {
  const evidence = detectFederalProject({
    title: job.title ?? job.jobTitle ?? "",
    company: job.company ?? job.companyName ?? "",
    jdText: job.jdText || ""
  });
  if (!evidence) return { skip: false, code: "", reason: "" };
  return { skip: true, code: "federal_project", reason: `federal / government project (${evidence})` };
}

/* ------------------------------------------------------------------------------------------
 * Faith / belief attestation (user, 2026-12-04: always skip, every person). Prison Fellowship
 * asked for a signed Statement of Faith (full legal name). Fires on a statement / confession /
 * affirmation of faith or belief, a pastor / church reference, or a personal-faith essay —
 * not on "faith-based" mission blurbs, "good faith", EEO religion clauses or "Faith" as a name.
 */
const FAITH_JD_RES = [
  /\b(?:statement|confession|affirmation|declaration)\s+of\s+(?:faith|belief)\b/i,
  /\b(?:sign|agree\s+(?:to|with)|affirm|adhere\s+to|attest\s+to|subscribe\s+to)\s+(?:our|the|its)\s+(?:statement\s+of\s+faith|doctrinal\s+statement|beliefs?\s+statement|lifestyle\s+(?:statement|covenant)|community\s+covenant)\b/i,
  /\bdoctrinal\s+statement\b|\blifestyle\s+covenant\b/i,
  /\b(?:pastor(?:al)?|church|ministry|spiritual)\s+reference\b/i,
  /\b(?:personal\s+)?(?:relationship\s+with\s+(?:jesus|christ|god)|testimony\s+of\s+(?:your\s+)?faith|describe\s+your\s+(?:christian\s+)?faith|(?:committed|born[-\s]again|practicing)\s+(?:christian|believer)s?\b)/i
];
const FAITH_NOT_RE = /\bgood[-\s]faith\b|\bregardless\s+of\b|\bwithout\s+regard\s+to\b|\bdiscriminat\w*|\bequal\s+(?:employment\s+)?opportunity\b/i;

/** Evidence text when the posting asks for a faith / belief attestation, else "". */
export function detectFaithAttestation({ title = "", jdText = "" } = {}) {
  const text = `${String(title || "")}. ${String(jdText || "")}`;
  for (const re of FAITH_JD_RES) {
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
    for (const m of text.matchAll(g)) {
      const sentence = sentenceAt(text, m.index);
      if (FAITH_NOT_RE.test(sentence)) continue;
      return quoteEvidence(sentence, 90);
    }
  }
  return "";
}

/** Pre-check verdict for the faith-attestation rule (code `faith_attestation`, always on). */
export function faithAttestationVerdict(job = {}) {
  const evidence = detectFaithAttestation({ title: job.title ?? job.jobTitle ?? "", jdText: job.jdText || "" });
  if (!evidence) return { skip: false, code: "", reason: "" };
  return { skip: true, code: "faith_attestation", reason: `faith attestation (${evidence})` };
}

/* ------------------------------------------------------------------------------------------
 * Clearance the candidate must hold today (2026-12-02): "Looking for candidates with
 * active/past Security Clearance only" was built and sent to apply for a person without one.
 * Fires only when ONE sentence names a clearance as active / current / existing / past /
 * previous / prior (or "currently hold …") AND carries a requirement word (required, requires,
 * must, only, mandatory), and nothing in it softens that; in the title the wording alone counts.
 * Deliberately not: "ability / able / eligible / willing to obtain (and maintain)", "preferred",
 * "a plus", "desired", "not required", "N/A", "None"; a bare "Secret Clearance Required" (job
 * boards carry it on similar-job cards); a list bullet with no requirement word; a "clearance"
 * that is not a security clearance ("fingerprint clearance", "current employees need clearance
 * from HR"). The rule runs only for a candidate who lists no clearance
 * (`holdsClearance === false`; see `profileListsClearance` / `qaBankListsClearance`).
 * ---------------------------------------------------------------------------------------- */
const CL_HELD = String.raw`(?:active|current|existing|past|previous|prior)`;
// Only level / agency words may sit between the qualifier and "clearance".
const CL_LEVEL = String.raw`(?:U\.S\.|\b(?:US|DoD|DOE|DHS|CBP|FBI|NATO|government|federal|national|secret|top|TS|SCI|public|trust|security|level|interim|final|confidential|polygraph|poly|full[-\s]scope|CI|FS|Q|L|or|and|with|higher|above)\b)`;
const CLEARANCE_HELD_SRC = String.raw`\b(?:${CL_HELD}(?:\s*(?:\/|,|or|and)\s*${CL_HELD})*\s+|currently\s+(?:hold|holds|holding|have|has|possess|possesses|maintain|maintains)\s+(?:an?\s+)?(?:${CL_HELD}\s+)?)(?:${CL_LEVEL}[\s,/()-]*){0,6}?(?:clearances?\b|public\s+trust\b)(?!\s+(?:denials?|investigations?|revocations?|process|paperwork|forms?|applications?|requirements?|polic(?:y|ies)|guidelines|standards|procedures)\b)`;
const CLEARANCE_REQUIRED_RE = /\b(?:required|requires?|must|only|mandatory|is\s+a\s+must|needed|necessary)\b/i;
const CLEARANCE_SOFT_RE =
  /\b(?:prefer\w*|desir(?:ed|able)|a\s+(?:\w+\s+)?plus|nice[-\s]to[-\s]have|bonus|advantage\w*|beneficial|helpful|ideal(?:ly)?|optional|obtain\w*|eligib\w+|(?:able|ability|willing|willingness)\s+to\s+(?:get|acquire|secure|receive|attain|undergo|qualify|apply|be\s+cleared)|not\s+(?:be\s+)?(?:required|needed|necessary|mandatory|a\s+requirement)|no\s+(?:[\w/-]+\s+){0,3}clearances?|n\/a|none|if\s+(?:applicable|required|needed))\b/i;
const CLEARANCE_NO_VALUE_RE = /^\W*(?:n\/?a|none|no|not\s+(?:required|applicable|needed))\b/i;
const CLEARANCE_NO_VALUE_LINE_RE = /^\W*(?:n\/?a|none|no|not\s+(?:required|applicable|needed))\W*$/i;

/** Evidence text when the posting requires a clearance the candidate must already hold, else "". */
export function detectActiveClearanceRequired({ title = "", jdText = "" } = {}) {
  const t = String(title || "");
  if (new RegExp(CLEARANCE_HELD_SRC, "i").test(t) && !CLEARANCE_SOFT_RE.test(t)) {
    return `title ${quoteEvidence(t, 90)}`;
  }
  const jd = String(jdText || "");
  for (const m of jd.matchAll(new RegExp(CLEARANCE_HELD_SRC, "gi"))) {
    const sentence = sentenceAt(jd, m.index);
    if (!CLEARANCE_REQUIRED_RE.test(sentence) || CLEARANCE_SOFT_RE.test(sentence)) continue;
    // A label ("Active clearance required:", "…?") or a bare header: the value follows it.
    const from = jd.indexOf(sentence, Math.max(0, m.index - 230));
    const rest =
      from < 0 ? "" : jd.slice(from + sentence.length, from + sentence.length + 120).trimStart().split("\n")[0];
    if (/[:?]$/.test(sentence)) {
      if (CLEARANCE_NO_VALUE_RE.test(rest) || CLEARANCE_SOFT_RE.test(rest)) continue;
    } else if (!/[.!;]$/.test(sentence) && CLEARANCE_NO_VALUE_LINE_RE.test(rest)) {
      continue;
    }
    return quoteEvidence(sentence, 90);
  }
  return "";
}

const CLEARANCE_TERM_RE = /\bclearances?\b|\bpublic\s+trust\b|\btop\s+secret\b|\bTS\s?\/\s?SCI\b/i;
const CLEARANCE_ANSWER_NO_RE =
  /^\W*(?:no|none|n\/?a|not|never|false|0)\b|\b(?:do(?:es)?\s+not|don['’]?t|never\s+(?:held|had)|no\s+(?:[\w/-]+\s+){0,3}clearances?|not\s+(?:currently\s+)?(?:hold|have|possess)|without\s+(?:an?\s+)?(?:[\w/-]+\s+){0,2}clearances?)\b/i;
const CLEARANCE_OBTAIN_RE = /\b(?:obtain\w*|eligib\w+|willing\w*|able\s+to|ability|undergo|apply\s+for|comfortable)\b/i;

/** One label → value pair (profile extra, Q&A bank record) says the person holds a clearance. */
function pairStatesClearance(label, value) {
  const k = String(label || "");
  const v = String(value ?? "").trim();
  if (!v) return false;
  if (CLEARANCE_TERM_RE.test(k)) {
    // "Are you able / willing to obtain a clearance?" → "Yes" is not a clearance held.
    if (CLEARANCE_OBTAIN_RE.test(k)) return false;
    return !CLEARANCE_ANSWER_NO_RE.test(v);
  }
  return CLEARANCE_TERM_RE.test(v) && !CLEARANCE_ANSWER_NO_RE.test(v) && !CLEARANCE_OBTAIN_RE.test(v);
}

/**
 * True when the person record lists a clearance: a field named "…clearance…", an autofill extra
 * whose label or value names one, or the master resume text. "None" / "No" / "N/A" values and
 * "able / willing to obtain" questions do not count. The bot profile has no clearance field of
 * its own, so "lists none" is read as "holds none" — any mention keeps every row.
 */
export function profileListsClearance(person = {}) {
  const p = person && typeof person === "object" ? person : {};
  for (const [key, value] of Object.entries(p)) {
    if (!/clearance/i.test(key) || (value && typeof value === "object")) continue;
    // camelCase / snake_case key → words ("securityClearance" → "security Clearance").
    if (pairStatesClearance(key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " "), value)) return true;
  }
  const extras =
    p.autofillExtras && typeof p.autofillExtras === "object" && !Array.isArray(p.autofillExtras)
      ? p.autofillExtras
      : {};
  for (const [label, value] of Object.entries(extras)) {
    if (pairStatesClearance(label, value)) return true;
  }
  return CLEARANCE_TERM_RE.test(String(p.masterResume || ""));
}

/** True when a Q&A bank record (`{ question, answer }`) says the person holds a clearance. */
export function qaBankListsClearance(records = []) {
  return (Array.isArray(records) ? records : []).some(
    (r) => r && pairStatesClearance(r.question, r.answer)
  );
}

/** "Yes"/"true" → true, "No"/"false" → false, blank → null. */
export function parseYesNo(value) {
  const s = String(value ?? "").trim().toLowerCase();
  if (!s) return null;
  if (/^(y|yes|true|1|willing)/.test(s)) return true;
  if (/^(n|no|false|0|not)/.test(s)) return false;
  return null;
}

/**
 * Workday postings whose locations field reads "Remote - Texas" / "Texas - Remote" /
 * "Remote, TX" are remote for that state only (Q76, user 12-05). Returns the states named by
 * such lines, or [] when the posting is not on Workday, names no state-locked remote line, or
 * has a US-wide remote line ("Remote - United States", "Remote - US", "Remote, USA").
 */
const WORKDAY_HOST_RE = /(^|\.)(myworkdayjobs\.com|myworkdaysite\.com|workday\.com|wd\d+\.myworkday\.com)$/i;
const REMOTE_PLACE_LINE_RE =
  /^(?:locations?\s*:?\s*)?(?:remote\s*[-–—,:|]\s*([A-Za-z][A-Za-z .]{1,30}?)|([A-Za-z][A-Za-z .]{1,30}?)\s*[-–—,|]\s*remote)\s*$/i;
const US_WIDE_PLACE_RE = /^(?:u\.?s\.?a?\.?|united\s+states(?:\s+of\s+america)?|nationwide|anywhere(?:\s+in\s+the\s+u\.?s\.?)?)$/i;

function isWorkdayJobLink(link) {
  try {
    return WORKDAY_HOST_RE.test(new URL(String(link || "")).hostname);
  } catch {
    return false;
  }
}

export function detectWorkdayRemoteStates({ jdLink = "", jdText = "", location = "" } = {}) {
  if (!isWorkdayJobLink(jdLink)) return [];
  const lines = [String(location || ""), ...String(jdText || "").split(/\n/)]
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l && l.length <= 60);
  const states = [];
  for (const line of lines) {
    const m = REMOTE_PLACE_LINE_RE.exec(line);
    if (!m) continue;
    const place = String(m[1] || m[2] || "").trim();
    if (US_WIDE_PLACE_RE.test(place)) return [];
    // Two-letter codes only in capitals ("Remote - TX"), so "Remote - in" never reads as Indiana.
    if (place.replace(/\./g, "").length === 2 && place !== place.toUpperCase()) continue;
    const st = normalizeUsState(place);
    if (st && !states.includes(st)) states.push(st);
  }
  return states;
}

/**
 * Run every text rule for one queue row.
 * @param {{title?:string,jdText?:string,jdLink?:string}} job
 * @param {{ candidateState?: string, willingToRelocate?: boolean|null, holdsClearance?: boolean|null }} candidate
 *   willingToRelocate null/undefined = not permitted (standard answer "willing to relocate → No").
 *   holdsClearance: false = the profile and Q&A bank list no clearance (the clearance rule runs);
 *   true / null (unknown) = the clearance rule never skips.
 * @returns {{ skip: boolean, code: string, reason: string }}
 */
export function prefilterJob(
  job = {},
  { candidateState = "", willingToRelocate = null, holdsClearance = null } = {}
) {
  const title = String(job.title ?? job.jobTitle ?? "");
  const jdText = String(job.jdText || "");
  const keep = { skip: false, code: "", reason: "" };

  const closed = detectClosedListing({ jdText });
  if (closed) return { skip: true, code: "closed", reason: closed };

  const nonUs =
    detectNonUsListing({ title, jdText }) ||
    detectNonUsPayOrLocation({ title, jdText }) ||
    detectGermanPosting({ title, jdText }) ||
    detectNonUsRemote({ title, jdText });
  if (nonUs) return { skip: true, code: "non_us", reason: nonUs };

  const home = normalizeUsState(candidateState);
  // State lists ("we can only hire in: AZ, CO, TX", "unable to hire in: … VA …").
  const listVerdict = stateListVerdict(detectStateLists({ title, jdText }), home);
  if (listVerdict.skip) {
    return { skip: true, code: "state_residency", reason: `state residency: ${listVerdict.reason}` };
  }
  const states = detectRequiredResidencyStates({ title, jdText });
  // A list that names the candidate's state wins over one state picked out of it
  // ("must be residents of Colorado, Utah or Virginia" for a VA candidate).
  if (states.length && !listVerdict.allowed && !(home && states.includes(home))) {
    return {
      skip: true,
      code: "state_residency",
      reason: `requires ${states.join("/")} residency (candidate ${home ? `in ${home}` : "state unknown"})`
    };
  }
  // Workday "Remote - <State>" for another state (only when the person's state is known).
  const wdRemote = detectWorkdayRemoteStates({
    jdLink: job.jdLink || job.link || job.url || "",
    jdText,
    location: job.location || ""
  });
  if (home && wdRemote.length && !wdRemote.includes(home) && !listVerdict.allowed) {
    return {
      skip: true,
      code: "state_residency",
      reason: `requires ${wdRemote.join("/")} residency (Workday location "Remote - ${wdRemote.join("/")}", candidate in ${home})`
    };
  }

  if (willingToRelocate !== true && detectRelocationRequired({ title, jdText })) {
    // Living in the required state already means no move — only skip when the posting names
    // a state the candidate is not in, or names none at all.
    if (!listVerdict.allowed && !(home && states.includes(home))) {
      return {
        skip: true,
        code: "relocation_required",
        reason: "requires relocation (candidate not willing to relocate)"
      };
    }
  }

  if (holdsClearance === false) {
    const clearance = detectActiveClearanceRequired({ title, jdText });
    if (clearance) {
      return {
        skip: true,
        code: "clearance_required",
        reason: `requires an active security clearance (${clearance})`
      };
    }
  }
  return keep;
}
