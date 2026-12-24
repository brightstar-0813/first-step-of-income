/**
 * Capture rule, shared by every track.
 *
 * The track (../tracks/<id>.js, picked by --track / FSOI_TRACK) decides what
 * a relevant title / job description is and which employers are blocked.
 * Location (US), remote-only, LinkedIn exclusion and posting dates are the
 * same for all tracks and live here.
 */
import { track } from "./track.js";

/** Cheap listing-title check used to skip irrelevant detail scrapes. */
export function looksTrackTitle(title) {
  return track.looksTrackTitle(title);
}

/** True when title / JD fit the active track. */
export function matchesTrackTitle(title, description) {
  return track.matchesTrackTitle(title, description);
}

export function blockedEmployerReason(organization) {
  return track.blockedEmployerReason(organization) || null;
}

export function isBlockedEmployer(organization) {
  return blockedEmployerReason(organization) != null;
}

const US_RE = /\b(united states|usa|u\.s\.a\.?|u\.s\.|us)\b/i;
const CANADA_RE =
  /\b(canada|canadian|ontario|quebec|british columbia|alberta|manitoba|saskatchewan|nova scotia|new brunswick|newfoundland|prince edward|toronto|vancouver|montreal|ottawa|calgary|edmonton|winnipeg|halifax|victoria\s*bc)\b/;
const OTHER_REGION_RE = new RegExp(
  [
    "\\buk\\b",
    "united kingdom",
    "england",
    "scotland",
    "wales",
    "london",
    "germany",
    "berlin",
    "munich",
    "france",
    "paris",
    "\\bindia\\b",
    "bangalore",
    "bengaluru",
    "hyderabad",
    "\\bpune\\b",
    "chennai",
    "mumbai",
    "delhi",
    "noida",
    "gurgaon",
    "gurugram",
    "emea",
    "\\beu\\b",
    "\\beurope\\b",
    "apac",
    "australia",
    "sydney",
    "melbourne",
    "netherlands",
    "amsterdam",
    "spain",
    "madrid",
    "barcelona",
    "brazil",
    "mexico",
    "latam",
    "latin america",
    "poland",
    "warsaw",
    "ireland",
    "dublin",
    "philippines",
    "manila",
    "singapore",
    "\\buae\\b",
    "dubai",
    "portugal",
    "lisbon",
    "romania",
    "bucharest",
    "sweden",
    "stockholm",
    "switzerland",
    "zurich",
    "new zealand",
    "pakistan",
    "nigeria",
    "lagos",
    "argentina",
    "colombia",
    "chile",
    "peru",
    "south africa",
    "israel",
    "tel aviv",
    "japan",
    "tokyo",
    "korea",
    "seoul",
  ].join("|"),
  "i"
);

/** Explicit non-US residency / eligibility phrases in a JD. */
const NON_US_RESIDENCY_RE =
  /\b(must|should|need to|required to|candidates? (must |should )?(be|live|reside|based)|based|located|living|residing|work(?:ing)? from|eligible (only )?in|open (only )?to)\b[^\n.]{0,80}\b(uk|united kingdom|canada|india|europe|emea|apac|latam|eu\b|germany|france|australia|philippines|singapore|uae|dubai|pakistan|nigeria|brazil|mexico|poland|ireland|netherlands|spain|portugal|romania)\b/i;

/**
 * Built In-style "Remote, &lt;place&gt;" where place is a foreign country/city
 * without a US marker. Multi-location / anywhere stay eligible.
 */
export function isNonUsRemotePlace(location) {
  const m = String(location || "").match(/^Remote,\s*(.+)$/i);
  if (!m) return false;
  const place = m[1];
  if (US_RE.test(place.toLowerCase())) return false;
  if (/\blocations?\b|anywhere|worldwide|north america|americas/i.test(place)) {
    return false;
  }
  return true;
}

/**
 * US remote only. Drop Canada-only and other-region-only postings.
 * "US or Canada" still counts as US-eligible. Empty / bare Remote /
 * Worldwide kept when no non-US restriction appears in location, title, or JD
 * (policy A). Dice/JobRight searches are already US-scoped.
 * @param {string} [location]
 * @param {string} [title]
 * @param {string} [description]
 */
export function isUsFriendlyLocation(location, title = "", description = "") {
  if (isNonUsRemotePlace(location)) return false;

  const locTitle = `${location || ""} ${title || ""}`.toLowerCase().trim();
  const desc = String(description || "")
    .slice(0, 4000)
    .toLowerCase();
  if (!locTitle && !desc) return true;

  // Structured location/title wins first for clear US / non-US labels.
  if (locTitle) {
    const locHasUs = US_RE.test(locTitle);
    if (CANADA_RE.test(locTitle) && !locHasUs) return false;
    if (OTHER_REGION_RE.test(locTitle) && !locHasUs) return false;
    if (locHasUs) return true;
  }

  // JD residency restrictions (e.g. "must be based in Canada") without US.
  // Runs before bare Remote / Worldwide keep so JD geo bans still apply.
  if (desc) {
    if (
      NON_US_RESIDENCY_RE.test(desc) &&
      !US_RE.test(desc) &&
      !US_RE.test(locTitle)
    ) {
      return false;
    }
  }

  if (locTitle) {
    if (
      /\b(worldwide|anywhere|global|north america|americas)\b/.test(locTitle) &&
      !/\b(emea|europe|india|uk[- ]only|latam|apac)\b/.test(locTitle)
    ) {
      return true;
    }
    if (
      /^remote\b/.test(locTitle) &&
      !OTHER_REGION_RE.test(locTitle) &&
      !CANADA_RE.test(locTitle)
    ) {
      return true;
    }
  }

  return true;
}

export function stripHtml(html) {
  return String(html || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<\/li>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Remote-only: keep fully remote roles, drop hybrid and on-site.
 * An empty value is treated as remote only because Dice search is already
 * restricted to Remote (detail pages often omit workplace type). Any explicit
 * hybrid / on-site / in-office label is rejected; otherwise the value must
 * mention "remote".
 */
export function isRemoteArrangement(workArrangement) {
  const w = String(workArrangement || "").toLowerCase().trim();
  if (!w) return true;
  if (/\bhybrid\b|remote[\s-]?hybrid|hybrid[\s-]?remote/.test(w)) return false;
  if (/on[-\s]?site|onsite|in[-\s]?office|in[-\s]?person/.test(w)) return false;
  return /\bremote\b|\btelecommute\b|\bwfh\b|\bwork from home\b/.test(w);
}

/**
 * Infer Remote / Hybrid / Onsite from free text (title, location, JD snippet).
 * Prefer this over defaulting to "Remote" when workplace metadata is missing.
 */
export function inferArrangementFromText(...parts) {
  const blob = parts.map((p) => String(p || "")).join(" ").toLowerCase();
  if (!blob.trim()) return "";
  if (/\bhybrid\b|remote[\s-]?hybrid|hybrid[\s-]?remote/.test(blob)) return "Hybrid";
  if (/on[-\s]?site|onsite|in[-\s]?office|in[-\s]?person/.test(blob)) return "Onsite";
  if (/\bremote\b|\btelecommute\b|\bwfh\b|\bwork from home\b/.test(blob)) {
    return "Remote";
  }
  return "";
}

/**
 * True when title / arrangement / JD clearly describe hybrid or on-site work.
 * Closes the leak when adapters leave work_arrangement blank or default Remote.
 */
export function hasHybridOrOnsiteSignal(job) {
  const blob = `${job?.title || ""} ${job?.work_arrangement || ""} ${String(
    job?.description || ""
  ).slice(0, 4000)}`.toLowerCase();
  if (!blob.trim()) return false;
  if (/\bhybrid\b|remote[\s-]?hybrid|hybrid[\s-]?remote/.test(blob)) return true;
  if (/\b\d+\s*days?\s*(per|a|each)?\s*(week|in)\s*(in[\s-]?)?(the\s+)?(office|person)/.test(blob)) {
    return true;
  }
  if (
    /\b(must|required to|expect(?:ed)? to)\s+(be\s+)?(in[\s-]?office|on[\s-]?site|come\s+into\s+(the\s+)?office)/.test(
      blob
    )
  ) {
    return true;
  }
  if (
    /\b(office[\s-]?based|on[\s-]?site\s+only|in[\s-]?person\s+only|not\s+remote)\b/.test(
      blob
    )
  ) {
    return true;
  }
  return false;
}

/** True when a listing page says the job is closed, filled, or gone. */
export function isExpiredPosting(text) {
  return /this job is no longer available|no longer accepting applications|this (job|position|posting) (has expired|is expired|has been filled|is closed)|job (posting )?(has )?expired|position has been filled|no longer posted|this posting is no longer/i.test(
    String(text || "")
  );
}

/**
 * Why a job is rejected, or null if it should be kept.
 * @param {{ title?: string, description?: string, organization?: string, work_arrangement?: string, location?: string }} job
 */
export function captureRuleReason(job) {
  if (!job) return "empty";
  const employerReason = blockedEmployerReason(job.organization);
  if (employerReason) return employerReason;
  if (!isRemoteArrangement(job.work_arrangement)) return "not remote";
  if (hasHybridOrOnsiteSignal(job)) return "not remote";
  if (!isUsFriendlyLocation(job.location, job.title, job.description)) {
    return "location not US";
  }
  if (!matchesTrackTitle(job.title, job.description)) {
    return `low ${track.label} relevance`;
  }
  // Never keep LinkedIn job links (any source).
  if (isLinkedinLink(job.url)) {
    return "LinkedIn URL excluded";
  }
  return null;
}

/**
 * Keep remote US roles that fit the active track (track employer blocks, no
 * hybrid / on-site).
 * @param {{ title?: string, description?: string, organization?: string, work_arrangement?: string, location?: string }} job
 */
export function matchesCaptureRule(job) {
  return captureRuleReason(job) == null;
}

export function filterTrackJobs(jobs) {
  return (jobs || []).filter((j) => matchesCaptureRule(j));
}

export function isLinkedinLink(...links) {
  return links.some((l) => /linkedin\.com/i.test(String(l || "")));
}

/**
 * Parse a job's posted date into an absolute Date. Handles:
 * - epoch ms (13 digits) / epoch seconds (10 digits)
 * - ISO / RFC date strings (Date.parse)
 * - relative English ("today", "just posted", "yesterday",
 *   "3 days ago", "2 weeks ago", "1 month ago", "5 hours ago")
 * Relative strings are resolved against `now` (the scrape time), so callers
 * should normalize to an absolute value at capture time.
 * @returns {Date|null} null when the value can't be understood.
 */
export function parsePostedDate(value, now = new Date()) {
  if (value == null || value === "") return null;

  if (typeof value === "number" || /^\d+$/.test(String(value).trim())) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return null;
    const ms = String(Math.trunc(n)).length <= 10 ? n * 1000 : n;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  const s = String(value).trim().toLowerCase();

  if (/(^|\b)(just posted|today|moments? ago|minutes? ago|hours? ago|<\s*1\s*day)/.test(s)) {
    return now;
  }
  if (/\byesterday\b/.test(s)) {
    return new Date(now.getTime() - 24 * 60 * 60 * 1000);
  }
  const rel = s.match(/(\d+)\+?\s*(hour|day|week|month|year)s?\s*ago/);
  if (rel) {
    const qty = Number(rel[1]);
    const unitMs = {
      hour: 60 * 60 * 1000,
      day: 24 * 60 * 60 * 1000,
      week: 7 * 24 * 60 * 60 * 1000,
      month: 30 * 24 * 60 * 60 * 1000,
      year: 365 * 24 * 60 * 60 * 1000,
    }[rel[2]];
    return new Date(now.getTime() - qty * unitMs);
  }

  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : new Date(parsed);
}

/**
 * True when `value` resolves to within the last `days` days; false when older;
 * null when the date can't be parsed (caller decides how to treat unknowns).
 */
export function isWithinRecentDays(value, days, now = new Date()) {
  const d = parsePostedDate(value, now);
  if (!d) return null;
  const ageMs = now.getTime() - d.getTime();
  if (ageMs < 0) return true; // future-dated (clock skew) — treat as fresh
  return ageMs <= days * 24 * 60 * 60 * 1000;
}

/**
 * Recency decision for a stored/scraped job. Uses date_posted; when that is
 * missing/unparseable, falls back to first_seen_at so legacy rows still age
 * out. Jobs with no usable date at all are kept (lenient).
 */
export function isRecentJob(job, days, now = new Date()) {
  if (!job) return false;
  const byPosted = isWithinRecentDays(job.date_posted, days, now);
  if (byPosted !== null) return byPosted;
  const bySeen = isWithinRecentDays(job.first_seen_at, days, now);
  if (bySeen !== null) return bySeen;
  return true;
}
