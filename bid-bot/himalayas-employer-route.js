/**
 * Himalayas signed out (2026-12-03, Q63): the listing's "Apply now" is only a link to
 * Himalayas' own sign-up / login page (content/autofill.js `HIMALAYAS_SIGNIN_REASON`). The
 * route that works by hand (row #187): Himalayas job page → its company page
 * (himalayas.app/companies/<slug>) → the company's external website → the employer's
 * careers / jobs page → the posting with the row's title → the employer ATS. The runner
 * (`autofill-runner.js` `followHimalayasEmployerRoute`) walks it with these pure pickers and
 * then hands the posting to the normal flow (adapter + unchanged submit policy).
 *
 * Conservative: never LinkedIn (hard rule — a LinkedIn link is never picked, a LinkedIn landing
 * is a failure), never social media or job boards, at most MAX_ROUTE_HOPS navigations after the
 * company page, a posting only on a strong title match. Any miss → the runner pauses with
 * `routeFailureDetail(step, …)`.
 *
 * Pure helpers — no chrome.* — so tests can import them.
 */

import { normalizeJobTitle, titlesMatch } from "./job-dedupe.js";

/** Same text as content/autofill.js HIMALAYAS_SIGNIN_REASON. */
export const HIMALAYAS_SIGNIN_REASON =
  "Himalayas Apply now needs a Himalayas sign-in — open the employer's site from the company page";

/** Navigations after the Himalayas company page: website, careers, one more listing, posting. */
export const MAX_ROUTE_HOPS = 4;

/** Minimum `titleMatchScore` for a posting link. */
export const TITLE_MATCH_THRESHOLD = 0.75;

function parseHttpUrl(raw, base) {
  try {
    const u = base ? new URL(String(raw || ""), base) : new URL(String(raw || ""));
    return /^https?:$/i.test(u.protocol) ? u : null;
  } catch {
    return null;
  }
}

function cleanText(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

export function isHimalayasSignInBlock(reason) {
  return /himalayas apply now needs a himalayas sign-in/i.test(String(reason || ""));
}

export function isHimalayasHost(url) {
  const u = parseHttpUrl(url);
  return Boolean(u && /(^|\.)himalayas\.app$/i.test(u.hostname));
}

export function isLinkedInHost(url) {
  const u = parseHttpUrl(url);
  return Boolean(u && /(^|\.)(linkedin\.com|lnkd\.in)$/i.test(u.hostname));
}

/** Himalayas job URL (…/companies/<slug>/jobs/<id>) → its company page, else "". */
export function himalayasCompanyPageUrl(jobUrl) {
  const u = parseHttpUrl(jobUrl);
  if (!u || !/(^|\.)himalayas\.app$/i.test(u.hostname)) return "";
  const m = /^\/companies\/([^/?#]+)\/jobs\//i.exec(u.pathname);
  return m ? `https://himalayas.app/companies/${m[1]}` : "";
}

/** Social media / profile sites — never the employer's website. */
const SOCIAL_HOST_RE =
  /(^|\.)(linkedin\.com|lnkd\.in|x\.com|twitter\.com|t\.co|facebook\.com|fb\.com|fb\.me|instagram\.com|youtube\.com|youtu\.be|github\.com|glassdoor\.[a-z.]+|tiktok\.com|pinterest\.com|medium\.com|threads\.net|reddit\.com|discord\.(gg|com)|crunchbase\.com|wikipedia\.org|bsky\.app|angel\.co|wellfound\.com)$/i;

/** Job boards / aggregators — never the employer's own site or posting. */
const JOB_BOARD_HOST_RE =
  /(^|\.)(himalayas\.app|indeed\.[a-z.]+|ziprecruiter\.[a-z.]+|simplyhired\.[a-z.]+|builtin[a-z]*\.com|skipthedrive\.com|jobgether\.com|jobright\.ai|dice\.com|monster\.[a-z.]+|careerbuilder\.com|remoteok\.(com|io)|weworkremotely\.com|remotive\.com|flexjobs\.com|otta\.com|welcometothejungle\.com)$/i;

/** Hosts that are never an employer page (app stores, link shorteners, Google services). */
const NEVER_EMPLOYER_HOST_RE =
  /(^|\.)(apps\.apple\.com|play\.google\.com|google\.com|goo\.gl|bit\.ly|gravatar\.com|cloudfront\.net|amazonaws\.com)$/i;

export function isSocialHost(url) {
  const u = parseHttpUrl(url);
  return Boolean(u && SOCIAL_HOST_RE.test(u.hostname));
}

/** Employer ATS hosts a careers page may link to (or embed). */
const ATS_HOSTS = [
  { id: "greenhouse", re: /(^|\.)greenhouse\.io$/i },
  { id: "lever", re: /(^|\.)lever\.co$/i },
  { id: "ashby", re: /(^|\.)ashbyhq\.com$/i },
  { id: "workday", re: /(^|\.)(myworkdayjobs\.com|myworkdaysite\.com|workday\.com)$/i },
  { id: "paylocity", re: /(^|\.)paylocity\.com$/i },
  { id: "icims", re: /(^|\.)icims\.com$/i },
  { id: "smartrecruiters", re: /(^|\.)smartrecruiters\.com$/i },
  { id: "bamboohr", re: /(^|\.)bamboohr\.com$/i },
  { id: "jobvite", re: /(^|\.)jobvite\.com$/i },
  { id: "workable", re: /(^|\.)workable\.com$/i },
  { id: "recruitee", re: /(^|\.)recruitee\.com$/i },
  { id: "rippling", re: /(^|\.)rippling(-ats)?\.com$/i },
  { id: "dayforce", re: /(^|\.)(dayforcehcm\.com|dayforce\.com)$/i },
  { id: "ukg", re: /(^|\.)(ultipro\.com|ukg\.com|ukg\.net)$/i }
];

/** Known ATS host → its id ("greenhouse", "paylocity", …), else "". */
export function atsHostId(url) {
  const u = parseHttpUrl(url);
  if (!u) return "";
  return ATS_HOSTS.find((h) => h.re.test(u.hostname))?.id || "";
}

const TWO_PART_SLDS = new Set(["co", "com", "org", "net", "ac", "gov", "edu", "ltd", "plc"]);

/** Registrable domain, roughly: "careers.acme.co.uk" → "acme.co.uk", "www.acme.com" → "acme.com". */
export function siteDomain(url) {
  const u = parseHttpUrl(url);
  if (!u) return "";
  const parts = u.hostname.toLowerCase().replace(/\.$/, "").split(".");
  if (parts.length <= 2) return parts.join(".");
  const sld = parts[parts.length - 2];
  const tld = parts[parts.length - 1];
  const take = tld.length === 2 && TWO_PART_SLDS.has(sld) ? 3 : 2;
  return parts.slice(-take).join(".");
}

function isNeverEmployerHost(u) {
  return (
    SOCIAL_HOST_RE.test(u.hostname) ||
    JOB_BOARD_HOST_RE.test(u.hostname) ||
    NEVER_EMPLOYER_HOST_RE.test(u.hostname)
  );
}

const WEBSITE_TEXT_RE = /\b(website|web\s*site|visit|homepage|home\s*page|company\s*site)\b/i;

/**
 * Employer website from the Himalayas company page's anchors: an off-site http(s) link, not
 * himalayas.app, social media, job boards or LinkedIn. A link labelled website / visit (or whose
 * text is its own host) wins; otherwise only when all candidates share one domain.
 * @param {string} companyPageUrl
 * @param {{text?: string, href?: string, visible?: boolean}[]} anchors
 * @returns {string} URL or ""
 */
export function pickEmployerWebsiteUrl(companyPageUrl, anchors) {
  const page = parseHttpUrl(companyPageUrl);
  if (!page) return "";
  const cands = [];
  for (const a of anchors || []) {
    const u = parseHttpUrl(a?.href, page.href);
    if (!u || u.hostname === page.hostname || isNeverEmployerHost(u)) continue;
    const text = cleanText(a.text);
    const host = u.hostname.replace(/^www\./i, "").toLowerCase();
    const textIsHost = text && text.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/$/, "") === host;
    cands.push({
      url: u.toString(),
      domain: siteDomain(u.toString()),
      labelled: WEBSITE_TEXT_RE.test(text) || Boolean(textIsHost),
      visible: a.visible !== false
    });
  }
  if (!cands.length) return "";
  const order = (list) => list.find((c) => c.visible) || list[0];
  const labelled = cands.filter((c) => c.labelled);
  if (labelled.length) return order(labelled).url;
  const domains = new Set(cands.map((c) => c.domain));
  return domains.size === 1 ? order(cands).url : "";
}

const CAREERS_TEXT_RE =
  /\b(careers?|jobs|job\s+openings|open\s+(positions|roles|jobs)|current\s+openings|join\s+(us|our\s+team|the\s+team)|work\s+(with|for)\s+us|we['’]?re\s+hiring|opportunities|view\s+(all\s+)?(jobs|openings|positions))\b/i;
const CAREERS_HREF_RE = /(^|[/._-])(careers?|jobs|join-?us|work-?with-?us|openings|opportunities|vacancies)([/._?#-]|$)/i;
const NOT_CAREERS_TEXT_RE = /\b(blog|news|press|sign\s*(in|up)|log\s*in|alert|newsletter)\b/i;

/**
 * Careers / jobs link on an employer page: a known ATS host link first, then a same-site link
 * whose text says careers / jobs / join us / work with us, then one whose path says so.
 * LinkedIn, social media, job boards and links already visited are never picked.
 * @param {string} pageUrl
 * @param {{text?: string, href?: string, visible?: boolean}[]} anchors
 * @param {{visited?: string[]}} [opts]
 * @returns {{url: string, via: "ats" | "text" | "href"} | null}
 */
export function pickCareersUrl(pageUrl, anchors, { visited = [] } = {}) {
  const page = parseHttpUrl(pageUrl);
  if (!page) return null;
  const pageDomain = siteDomain(page.href);
  const seen = new Set([page.href, ...visited].map(urlKey).filter(Boolean));
  const ats = [];
  const byText = [];
  const byHref = [];
  for (const a of anchors || []) {
    const u = parseHttpUrl(a?.href, page.href);
    if (!u || isNeverEmployerHost(u)) continue;
    if (seen.has(urlKey(u.toString()))) continue;
    const text = cleanText(a.text);
    if (text.length > 80 || NOT_CAREERS_TEXT_RE.test(text)) continue;
    const entry = { url: u.toString(), visible: a.visible !== false };
    if (atsHostId(u.toString())) {
      ats.push(entry);
      continue;
    }
    if (siteDomain(u.toString()) !== pageDomain) continue;
    if (CAREERS_TEXT_RE.test(text)) byText.push(entry);
    else if (CAREERS_HREF_RE.test(u.pathname)) byHref.push(entry);
  }
  const first = (list) => (list.find((e) => e.visible) || list[0])?.url || "";
  if (ats.length) return { url: first(ats), via: "ats" };
  if (byText.length) return { url: first(byText), via: "text" };
  if (byHref.length) return { url: first(byHref), via: "href" };
  return null;
}

function urlKey(url) {
  const u = parseHttpUrl(url);
  if (!u) return "";
  return `${u.hostname.replace(/^www\./i, "").toLowerCase()}${u.pathname.replace(/\/+$/, "")}${u.search}`;
}

/** Words that say where / how, not which role — dropped before title matching. */
const TITLE_NOISE = new Set(
  "remote hybrid onsite on site in office us usa united states america anywhere full part time fulltime parttime contract contractor permanent temporary temp apply now new job opening position role location locations based".split(
    " "
  )
);

function titleTokens(title) {
  const words = normalizeJobTitle(title).split(" ").filter(Boolean);
  return words.filter((w) => !TITLE_NOISE.has(w));
}

/**
 * How well a posting link text names the row's title, 0..1. 1 = `titlesMatch` (same title or the
 * row title is its leading 4+ words); else 0 unless every role word of the row title is in the
 * link text, then the share of the link's role words that are the row's (extra words such as
 * "II", "Lead" or a city lower it).
 */
export function titleMatchScore(rowTitle, linkText) {
  const text = cleanText(linkText);
  if (!text || text.length > 160) return 0;
  if (titlesMatch(rowTitle, text)) return 1;
  const want = titleTokens(rowTitle);
  const have = titleTokens(text);
  if (want.length < 1 || !have.length) return 0;
  const haveSet = new Set(have);
  if (!want.every((w) => haveSet.has(w))) return 0;
  const wantSet = new Set(want);
  const shared = have.filter((w) => wantSet.has(w)).length;
  return shared / have.length;
}

export function isStrongTitleMatch(rowTitle, linkText, threshold = TITLE_MATCH_THRESHOLD) {
  return titleMatchScore(rowTitle, linkText) >= threshold;
}

/**
 * Posting link on a careers page whose text best matches the row's title (strong match only).
 * Two different URLs with the same best score → ambiguous, none picked. LinkedIn, social media
 * and job boards never.
 * @param {string} pageUrl
 * @param {{text?: string, href?: string, visible?: boolean}[]} anchors
 * @param {string} rowTitle
 * @returns {{url: string, text: string, score: number} | {ambiguous: true, score: number} | null}
 */
export function pickPostingUrl(pageUrl, anchors, rowTitle, { threshold = TITLE_MATCH_THRESHOLD } = {}) {
  const page = parseHttpUrl(pageUrl);
  if (!page || !cleanText(rowTitle)) return null;
  const pageKey = urlKey(page.href);
  const best = new Map();
  for (const a of anchors || []) {
    const u = parseHttpUrl(a?.href, page.href);
    if (!u || isNeverEmployerHost(u)) continue;
    const key = urlKey(u.toString());
    if (!key || key === pageKey) continue;
    const score = titleMatchScore(rowTitle, a.text);
    if (score < threshold) continue;
    const prev = best.get(key);
    if (!prev || score > prev.score) best.set(key, { url: u.toString(), text: cleanText(a.text), score });
  }
  if (!best.size) return null;
  const ranked = [...best.values()].sort((x, y) => y.score - x.score);
  if (ranked.length > 1 && ranked[1].score === ranked[0].score) return { ambiguous: true, score: ranked[0].score };
  return ranked[0];
}

/**
 * The next route target is allowed: http(s), not LinkedIn, within the hop budget.
 * @returns {{ok: true} | {ok: false, why: "linkedin" | "hops" | "url"}}
 */
export function routeHopAllowed(url, hopsSoFar) {
  if (!parseHttpUrl(url)) return { ok: false, why: "url" };
  if (isLinkedInHost(url)) return { ok: false, why: "linkedin" };
  if (hopsSoFar >= MAX_ROUTE_HOPS) return { ok: false, why: "hops" };
  return { ok: true };
}

/**
 * Pause text for a failed step.
 * @param {"company"|"website"|"careers"|"posting"|"ambiguous"|"linkedin"|"hops"|"load"} step
 * @param {{title?: string, host?: string}} [ctx]
 */
export function routeFailureDetail(step, { title = "", host = "" } = {}) {
  const t = cleanText(title) || "the row title";
  const at = host ? ` (${host})` : "";
  switch (step) {
    case "company":
      return "Himalayas: signed out and no company page link on the listing — open the employer's site by hand";
    case "website":
      return "Himalayas: company page reached, no employer website link — open the employer's site by hand";
    case "careers":
      return `Himalayas: employer site reached${at}, no careers / jobs link — open the careers page by hand`;
    case "posting":
      return `Himalayas: employer careers page reached${at}, no posting matching '${t}' — pick it by hand`;
    case "ambiguous":
      return `Himalayas: employer careers page reached${at}, several postings match '${t}' — pick it by hand`;
    case "linkedin":
      return "Himalayas: the employer route leads to LinkedIn — stopped (LinkedIn is never used); open the employer's site by hand";
    case "hops":
      return `Himalayas: employer route took more than ${MAX_ROUTE_HOPS} hops${at} without a posting matching '${t}' — pick it by hand`;
    case "load":
    default:
      return `Himalayas: employer route stopped${at} — page did not load; open the employer's application by hand`;
  }
}
