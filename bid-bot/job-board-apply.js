/**
 * Job boards whose listing links out to the employer's application (SkipTheDrive,
 * SimplyHired, Built In). In batch "Generate + Apply" these rows paused on the listing
 * ("Filled the form. No Next/Submit button detected"); the runner now reads the listing's
 * apply-labelled anchors, picks the employer URL here and opens it directly — like the
 * Jobgether flow — so an adapter ATS (Greenhouse, Lever, Ashby, Workday, …) is handled by
 * its own adapter and the unchanged submit policy (ats/adapters.js). Other employer pages
 * fill and pause as before.
 *
 * Never followed: LinkedIn (rows are never batch-applied), the board's own host (its
 * sign-in / sign-up walls), Indeed (SimplyHired's "Apply Now" opens an Indeed sign-in).
 * The one same-host exception is Built In's `?handler=ApplyRedirect`, which redirects a
 * signed-in user straight to the employer ATS; the runner stops if it lands back on
 * builtin.com (signed-out "applyRequired" sign-up bar) instead of filling it.
 */

import { applySiteFromUrl, applySiteLabel, isEmployerAtsSite } from "./ats/adapters.js";

const BOARDS = [
  { id: "skipthedrive", label: "SkipTheDrive", host: /(^|\.)skipthedrive\.com$/i },
  { id: "simplyhired", label: "SimplyHired", host: /(^|\.)simplyhired\.(com|ca|co\.uk|com\.au)$/i },
  { id: "builtin", label: "Built In", host: /(^|\.)builtin\.com$/i },
  { id: "jobicy", label: "Jobicy", host: /(^|\.)jobicy\.com$/i }
];

/**
 * Jobicy draws its "Apply Now" as a button without an address in a closed part of the page; it answers only to a
 * person's click. Nothing on Jobicy itself is an application: its My Profile page was filled as one (Cresta, 2026-12-26).
 */
export const JOBICY_CLICK_DETAIL =
  "Jobicy opens the employer's form only through its Apply Now button — press it on the job page, then continue there.";

/** Hosts a board apply link must never lead to. */
const NEVER_FOLLOW_HOSTS = [/(^|\.)linkedin\.com$/i, /(^|\.)indeed\.com$/i, /(^|\.)lnkd\.in$/i];

const APPLY_TEXT_RE = /\bapply\b/i;
const NOT_APPLY_TEXT_RE =
  /auto[-\s]?apply|easy apply|1-?click|quick apply|save|share|alert|similar|sign\s*(in|up)|log\s*in|how to apply|applied\b/i;

function parseHttpUrl(raw, base) {
  try {
    const u = base ? new URL(String(raw || ""), base) : new URL(String(raw || ""));
    return /^https?:$/i.test(u.protocol) ? u : null;
  } catch {
    return null;
  }
}

/** @returns {{id: string, label: string} | null} */
export function jobBoardFromUrl(url) {
  const u = parseHttpUrl(url);
  if (!u) return null;
  const board = BOARDS.find((b) => b.host.test(u.hostname));
  return board ? { id: board.id, label: board.label } : null;
}

export function isLinkedInUrl(url) {
  const u = parseHttpUrl(url);
  return Boolean(u && /(^|\.)(linkedin\.com|lnkd\.in)$/i.test(u.hostname));
}

function isApplyLabel(text) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (!t || t.length > 60) return false;
  return APPLY_TEXT_RE.test(t) && !NOT_APPLY_TEXT_RE.test(t);
}

/**
 * Pick the employer application URL from a board listing's anchors.
 * @param {string} pageUrl listing URL (must be a known board)
 * @param {{text?: string, href?: string, visible?: boolean}[]} anchors
 * @returns {{url: string, via: "external" | "redirect"} | {blocked: "linkedin", url: string} | null}
 */
export function pickBoardApplyUrl(pageUrl, anchors) {
  const page = parseHttpUrl(pageUrl);
  const board = page ? BOARDS.find((b) => b.host.test(page.hostname)) : null;
  if (!board) return null;

  const external = [];
  const redirects = [];
  let linkedIn = "";
  for (const a of anchors || []) {
    if (!a || !isApplyLabel(a.text)) continue;
    const rawHref = String(a.href || "").trim();
    if (!rawHref) continue; // href-less "Apply" buttons — JS handlers, never followed
    const u = parseHttpUrl(rawHref, page.href);
    if (!u) continue;
    const entry = { url: u.toString(), visible: a.visible !== false };
    if (board.host.test(u.hostname)) {
      if (board.id === "builtin" && /[?&]handler=ApplyRedirect\b/i.test(u.search)) redirects.push(entry);
      continue;
    }
    if (isLinkedInUrl(u.toString())) {
      linkedIn = linkedIn || entry.url;
      continue;
    }
    if (NEVER_FOLLOW_HOSTS.some((re) => re.test(u.hostname))) continue;
    external.push(entry);
  }
  const first = (list) => (list.find((e) => e.visible) || list[0])?.url || "";
  const ext = first(external);
  if (ext) return { url: ext, via: "external" };
  const red = first(redirects);
  if (red) return { url: red, via: "redirect" };
  if (linkedIn) return { blocked: "linkedin", url: linkedIn };
  return null;
}

/**
 * Job-detail ("listing") URL → {board, id}. A link to a DIFFERENT listing on the same board is
 * never a form step: SimplyHired's "similar jobs" card "Forward Deployed Engineer" (another
 * employer) was clicked as Next and the run applied on that job's page (#83, 2026-11-29).
 * Apply hops (SimplyHired /out?r=, Indeed /applystart, Built In ?handler=ApplyRedirect on the
 * same /job/…/<id>) are not listings, or carry the same id.
 * Same code as the content/autofill.js other-job-link block (tests/job-listing-guard.test.js checks both).
 */
const JOB_LISTING_BOARDS = [
  {
    board: "simplyhired",
    host: /(^|\.)simplyhired\.(com|ca|co\.uk|com\.au)$/i,
    id: (u) => /^\/job\/([A-Za-z0-9_-]+)/i.exec(u.pathname)?.[1] || ""
  },
  {
    board: "indeed",
    host: /(^|\.)indeed\.(com|ca|co\.uk|com\.au|co\.in|de|fr|ie|nl)$/i,
    id: (u) =>
      /^(smartapply|apply|employers|secure)\./i.test(u.hostname) || /\/applystart\b/i.test(u.pathname)
        ? ""
        : u.searchParams.get("jk") || u.searchParams.get("vjk") || ""
  },
  {
    board: "builtin",
    host: /(^|\.)builtin[a-z]*\.com$/i,
    id: (u) => /^\/job\/(?:[^/]+\/)*(\d+)\/?$/i.exec(u.pathname)?.[1] || ""
  },
  {
    board: "skipthedrive",
    host: /(^|\.)skipthedrive\.com$/i,
    id: (u) => /^\/job\/([^/]+)/i.exec(u.pathname)?.[1] || ""
  },
  {
    board: "himalayas",
    host: /(^|\.)himalayas\.app$/i,
    id: (u) => {
      const m = /^\/companies\/([^/]+)\/jobs\/([^/]+)/i.exec(u.pathname);
      return m ? `${m[1]}/${m[2]}` : "";
    }
  },
  {
    board: "jobgether",
    host: /(^|\.)jobgether\.com$/i,
    id: (u) => /^\/(?:[a-z]{2}\/)?offer\/([^/]+)/i.exec(u.pathname)?.[1] || ""
  },
  {
    board: "jobright",
    host: /(^|\.)jobright\.ai$/i,
    id: (u) => /^\/jobs\/info\/([^/]+)/i.exec(u.pathname)?.[1] || ""
  },
  {
    board: "dice",
    host: /(^|\.)dice\.com$/i,
    id: (u) => /^\/job-detail\/([^/]+)/i.exec(u.pathname)?.[1] || ""
  },
  {
    board: "ziprecruiter",
    host: /(^|\.)ziprecruiter\.(com|ca|co\.uk)$/i,
    id: (u) =>
      u.searchParams.get("jid") ||
      u.searchParams.get("lvk") ||
      /^\/c\/[^/]+\/job\/(.+?)\/?$/i.exec(u.pathname)?.[1] ||
      /^\/jobs\/[^/]+\/([^/]+)/i.exec(u.pathname)?.[1] ||
      ""
  },
  {
    board: "glassdoor",
    host: /(^|\.)glassdoor\.(com|ca|co\.uk|com\.au|co\.in|de|fr|ie)$/i,
    id: (u) =>
      u.searchParams.get("jl") ||
      u.searchParams.get("jobListingId") ||
      /^\/job-listing\/([^/?#]+)/i.exec(u.pathname)?.[1] ||
      ""
  }
];

export function jobListingKey(url, base) {
  let u;
  try {
    u = base ? new URL(String(url || ""), base) : new URL(String(url || ""));
  } catch {
    return null;
  }
  if (!/^https?:$/i.test(u.protocol)) return null;
  const entry = JOB_LISTING_BOARDS.find((b) => b.host.test(u.hostname));
  if (!entry) return null;
  const id = String(entry.id(u) || "").trim();
  return id ? { board: entry.board, id: id.toLowerCase() } : null;
}

/** href opens a job listing other than the one on pageUrl (any board listing when pageUrl is none). */
export function isOtherJobListingHref(href, pageUrl) {
  const target = jobListingKey(href, pageUrl || undefined);
  if (!target) return false;
  const page = jobListingKey(pageUrl);
  return !(page && page.board === target.board && page.id === target.id);
}

/** Tab moved from the row's listing to a different listing on the same board. */
export function landedOnOtherJobListing(expectedUrl, currentUrl) {
  const want = jobListingKey(expectedUrl);
  const now = jobListingKey(currentUrl);
  return Boolean(want && now && want.board === now.board && want.id !== now.id);
}

/**
 * Where a SimplyHired Quick Apply hop is (row #83, 2026-11-29): "smartapply" = hosted Indeed
 * Apply (hand over to the Indeed flow), "indeed_login" = a real Indeed login / auth page (stop,
 * never type credentials), "indeed" (other Indeed page — not the hosted form), "linkedin",
 * "simplyhired" (still on the board), "other" (employer
 * site), "" for a non-URL.
 */
export function simplyHiredHopState(url) {
  const u = parseHttpUrl(url);
  if (!u) return "";
  const host = u.hostname.toLowerCase();
  if (/(^|\.)(linkedin\.com|lnkd\.in)$/.test(host)) return "linkedin";
  if (/^smartapply\.indeed\.com$/.test(host)) return "smartapply";
  if (/(^|\.)indeed\.com$/.test(host)) {
    if (/^(secure|login|auth|account)\./.test(host) || /\/(account\/login|auth|login|signin)\b/i.test(u.pathname)) {
      return "indeed_login";
    }
    return "indeed";
  }
  if (/(^|\.)simplyhired\.(com|ca|co\.uk|com\.au)$/.test(host)) return "simplyhired";
  return "other";
}

/**
 * After a board hop (SkipTheDrive / SimplyHired / Built In → employer link), which adapter
 * takes over the landed page (row #89, 2026-11-29: Built In → Workday job posting paused
 * "No application form found on this page", no panel). An employer-ATS adapter host
 * (Workday, Greenhouse, Lever, Ashby) → `{site, label}`: the runner restarts its normal
 * multi-step flow on that tab, exactly as if the row's link were that URL (panel, settle,
 * the site's own Apply entry — Workday posting → Apply → Start Your Application — and the
 * unchanged submit policy `resolveEffectiveAutoSubmit`). Anything else (no adapter, Jobgether,
 * LinkedIn, the board itself) → null: generic fill / existing rules as before.
 * @param {string} landedUrl
 * @returns {{site: string, label: string} | null}
 */
export function boardHopHandoff(landedUrl) {
  const u = parseHttpUrl(landedUrl);
  if (!u || isLinkedInUrl(u.toString()) || jobBoardFromUrl(u.toString())) return null;
  const site = applySiteFromUrl(u.toString());
  if (!site || site === "generic" || !isEmployerAtsSite(site)) return null;
  return { site, label: applySiteLabel(site) };
}
