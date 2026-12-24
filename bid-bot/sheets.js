import { normalizeRoleTrackId } from "./role-tracks.js";

export function extractSpreadsheetId(urlOrId) {
  const raw = String(urlOrId || "").trim();
  if (!raw) return "";

  const fromUrl = raw.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (fromUrl) return fromUrl[1];

  if (/^[a-zA-Z0-9-_]+$/.test(raw)) return raw;
  return "";
}

/**
 * Tab gid from a Google Sheets edit URL (?gid= / #gid=).
 * @param {string} url
 * @returns {string} digits only, or ""
 */
export function extractSpreadsheetGid(url) {
  const raw = String(url || "").trim();
  if (!raw) return "";
  const hash = raw.match(/[#&?]gid=(\d+)/i);
  if (hash) return hash[1];
  try {
    const u = new URL(raw);
    const q = u.searchParams.get("gid");
    if (q != null && /^\d+$/.test(String(q))) return String(q);
  } catch {
    /* not a URL */
  }
  return "";
}

/**
 * Google Sheets tab names cannot include \ / ? * [ ] and max out at 100 chars.
 */
export function sanitizeSheetTabName(name) {
  let s = String(name || "")
    .trim()
    .replace(/[:\\/?*[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length > 100) s = s.slice(0, 100).trim();
  return s;
}

/** First name token for Firstname-SF style sheet tabs / save folders. */
export function personSheetFirstNameToken(person = {}) {
  const source = String(person?.name || person?.label || "").trim();
  const first = source.split(/\s+/).filter(Boolean)[0] || "";
  const token = first.replace(/[^A-Za-z0-9]+/g, "");
  return token || "Profile";
}

/**
 * Default tab / Downloads folder: [Firstname]-[TRACK] (e.g. Jordan-SF, Alex-DE).
 */
export function defaultSheetTabNameForPerson(person = {}) {
  const track = normalizeRoleTrackId(person?.roleTrack).toUpperCase();
  const first = personSheetFirstNameToken(person);
  return sanitizeSheetTabName(`${first}-${track}`) || `Profile-${track}`;
}

/**
 * Prefer an explicit custom tab; regenerate when empty or still set to the full display name.
 */
export function resolveSheetTabNameForPerson(person = {}) {
  const existing = sanitizeSheetTabName(person?.sheetTabName || "");
  const label = String(person?.label || "").trim();
  const name = String(person?.name || "").trim();
  if (existing && existing !== label && existing !== name) return existing;
  return defaultSheetTabNameForPerson(person);
}

export function formatApplicationDate(date = new Date()) {
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const year = date.getFullYear();
  return `${month}/${day}/${year}`;
}

/** Local apply timestamp for Status, e.g. 8/16/2026 2:32 AM */
export function formatApplicationDateTime(date = new Date()) {
  const hours24 = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const ampm = hours24 >= 12 ? "PM" : "AM";
  const hours12 = hours24 % 12 || 12;
  return `${formatApplicationDate(date)} ${hours12}:${minutes} ${ampm}`;
}

/** Status cell after Apply: Applied plus local date and time. */
export function formatAppliedStatus(date = new Date()) {
  return `Applied ${formatApplicationDateTime(date)}`;
}

/**
 * Status cell for a built row that was deliberately not applied, so it does not sit at "Ready".
 * Never starts with "Applied" (Apps Script statusLooksApplied_ must stay false).
 * e.g. "Skipped — same company and title as applied row 75"
 */
export function formatSkipStatus(reason = "") {
  const r = String(reason || "")
    .replace(/^\s*(skipped|not applied)\s*[—:-]\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  const text = r ? `Skipped — ${r}` : "Skipped";
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}

/**
 * Short sheet reason from a long row error ("Apply needs review (login, CAPTCHA…)" → "needs review").
 * Unknown text is kept, cut to 40 chars. User decision 2026-11-16: short reasons on the sheet.
 */
export function shortSkipReason(text = "") {
  const raw = String(text || "")
    .replace(/^\s*(skipped|not applied)\s*[—:-]\s*/i, "")
    .replace(/^\s*not applied\s*\((.*)\)\s*$/i, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (!raw) return "";
  const s = raw.toLowerCase();
  const row = /applied row (\d+)/.exec(s);
  if (row) return `duplicate of applied row ${row[1]}`;
  if (/duplicate|same job link|already in google sheet/.test(s)) return "duplicate";
  if (/linkedin/.test(s)) return "LinkedIn";
  if (/inactive|closed|no longer|unavailable|not found|expired|position (has been )?filled/.test(s)) return "closed";
  if (/hybrid|on-?site|in[- ]office/.test(s)) return "hybrid/on-site";
  if (/\b(uk|united kingdom|canada|india|latam|europe|emea|non-us|outside (the )?us)\b/.test(s)) return "non-US";
  if (/empty (jd|job description)|no job description/.test(s)) return "no job description";
  if (/needs review|form blocker/.test(s)) return "needs review";
  if (/captcha/.test(s)) return "CAPTCHA";
  if (/log ?in|sign[- ]?in|account/.test(s)) return "login wall";
  return raw.length > 40 ? `${raw.slice(0, 37)}...` : raw;
}

/** Sheet "Bid mode" labels (column H, next to Status). */
export const BID_MODE_AUTO = "Auto bid";
export const BID_MODE_MANUAL = "Manual bid";
export const BID_MODE_EMAIL = "Email bid";
export const BID_MODE_PROFILE = "Profile apply";

/**
 * Map bidSource / explicit mode → sheet Bid mode label.
 * Batch / CSV / Indeed grab → Auto bid; one-off → Manual bid; email-bid → Email bid;
 * profile-apply → Profile apply.
 * @param {string} [bidSourceOrMode]
 */
export function resolveBidModeLabel(bidSourceOrMode = "") {
  const raw = String(bidSourceOrMode || "").trim();
  if (!raw) return BID_MODE_AUTO;
  if (/^auto\s*bid$/i.test(raw)) return BID_MODE_AUTO;
  if (/^manual\s*bid$/i.test(raw)) return BID_MODE_MANUAL;
  if (/^email\s*bid$/i.test(raw)) return BID_MODE_EMAIL;
  if (/^profile\s*apply$/i.test(raw)) return BID_MODE_PROFILE;
  const src = raw.toLowerCase().replace(/_/g, "-");
  if (src === "email-bid" || src === "email") return BID_MODE_EMAIL;
  if (
    src === "profile-apply" ||
    src === "profile" ||
    src === "one-click" ||
    src === "1-click"
  ) {
    return BID_MODE_PROFILE;
  }
  if (src === "one-off" || src === "manual" || src === "manual-bid" || src === "oneoff") {
    return BID_MODE_MANUAL;
  }
  // batch, csv, indeed-grab, queue, etc.
  return BID_MODE_AUTO;
}

/**
 * Normalize employer names so "Google LLC" and "Google, Inc." match.
 */
export function normalizeCompanyName(name) {
  return String(name || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(
      /\b(incorporated|inc|llc|corp|corporation|company|co|ltd|limited|plc|gmbh|ag|pvt|private)\b/g,
      " "
    )
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Normalize job URLs so sheet vs CSV links still match when tracking
 * params / trailing slashes differ.
 */
export function normalizeJobLink(url) {
  const raw = String(url || "").trim();
  if (!raw) return "";
  try {
    const u = new URL(raw);
    u.hash = "";
    for (const key of [...u.searchParams.keys()]) {
      const k = key.toLowerCase();
      if (
        k.startsWith("utm_") ||
        k === "fbclid" ||
        k === "gclid" ||
        k === "ref" ||
        k === "source"
      ) {
        u.searchParams.delete(key);
      }
    }
    u.hostname = u.hostname.toLowerCase();
    let path = u.pathname.replace(/\/+$/, "");
    if (!path) path = "/";
    const search = u.searchParams.toString();
    return `${u.protocol}//${u.hostname}${path}${search ? `?${search}` : ""}`.toLowerCase();
  } catch {
    return raw.replace(/\/+$/, "").toLowerCase();
  }
}

/**
 * Tab-separated row matching sheet columns A–H:
 * No | Date | Title | Company | Link | Salary | Status | Bid mode
 * Paste into the first cell of an empty row in Google Sheets.
 */
export function buildSheetRowTsv({
  jobNo = "",
  jobTitle,
  companyName,
  jdLink,
  salary = "",
  status = "",
  bidMode = "",
  includeDate = true
}) {
  const cells = [
    jobNo !== "" && jobNo != null ? String(jobNo) : "",
    includeDate ? formatApplicationDate() : "",
    jobTitle || "",
    companyName || "",
    jdLink || "",
    salary || "",
    status || "",
    bidMode || ""
  ];
  return cells.join("\t");
}

function isTransientSheetFetchError(err) {
  const msg = String(err?.message || err || "");
  return /failed to fetch|networkerror|network request failed|load failed/i.test(msg);
}

const SHEET_FETCH_TIMEOUT_MS = 90_000;

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function postSheetWebApp(webAppUrl, payload) {
  const endpoint = String(webAppUrl || "").trim();
  if (!endpoint || !/^https:\/\/script\.google\.com\//i.test(endpoint)) {
    throw new Error(
      "Paste the Apps Script Web App URL (Deploy → Web app). Spreadsheet share link alone cannot be written to from Chrome."
    );
  }

  const body = JSON.stringify(payload);
  const maxAttempts = 3;
  let lastFetchErr = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let response;
    let text = "";
    // The web app runs "as me, anyone can access": no Google cookies needed. Sending them made the
    // Apps Script redirect hang forever in a profile with several Google logins (2026-12-03),
    // and the load sat on "Checking Google Sheet…" with no timeout.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SHEET_FETCH_TIMEOUT_MS);
    try {
      response = await fetch(endpoint, {
        method: "POST",
        redirect: "follow",
        credentials: "omit",
        headers: {
          "Content-Type": "text/plain;charset=utf-8"
        },
        body,
        signal: controller.signal
      });
      text = await response.text();
    } catch (fetchErr) {
      const err = controller.signal.aborted
        ? new Error(`Sheet request timed out after ${Math.round(SHEET_FETCH_TIMEOUT_MS / 1000)} s.`)
        : fetchErr;
      lastFetchErr = err;
      if (!(controller.signal.aborted || isTransientSheetFetchError(fetchErr)) || attempt === maxAttempts) {
        throw err;
      }
      await sleepMs(400 * attempt);
      continue;
    } finally {
      clearTimeout(timer);
    }

    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }

    if (!response.ok) {
      throw new Error(parsed?.error || `Sheet request failed (HTTP ${response.status}).`);
    }
    if (parsed && parsed.ok === false) {
      throw new Error(parsed.error || "Sheet request failed.");
    }

    return parsed || { ok: true };
  }

  throw lastFetchErr || new Error("Sheet request failed.");
}

/**
 * Appends one row via the deployed Apps Script web app.
 * Uses text/plain body to avoid CORS preflight issues with Google Apps Script.
 * Returns { duplicate: true } if the job link is already on the sheet.
 */
export async function appendJobToSpreadsheet({
  spreadsheetUrl,
  webAppUrl,
  sheetName = "",
  jobNo,
  jobTitle,
  companyName,
  jdLink,
  salary,
  status = "Ready",
  bidMode = "",
  bidSource = ""
}) {
  const spreadsheetId = extractSpreadsheetId(spreadsheetUrl);
  if (!spreadsheetId) {
    throw new Error("Invalid Google Spreadsheet link.");
  }

  const payload = {
    action: "append",
    spreadsheetId,
    sheetName: sanitizeSheetTabName(sheetName),
    jobNo: jobNo !== "" && jobNo != null ? String(jobNo) : "",
    applicationDate: formatApplicationDate(),
    jobTitle: jobTitle || "",
    companyName: companyName || "",
    jobLink: jdLink || "",
    salary: salary || "",
    status: status || "Ready",
    bidMode: resolveBidModeLabel(bidMode || bidSource)
  };

  const parsed = await postSheetWebApp(webAppUrl, payload);
  const responseJobNo =
    parsed?.jobNo != null && String(parsed.jobNo).trim() !== ""
      ? String(parsed.jobNo).trim()
      : payload.jobNo;
  return {
    spreadsheetId,
    duplicate: Boolean(parsed?.duplicate),
    ...payload,
    jobNo: responseJobNo,
    row: Number(parsed?.row) || 0
  };
}

/**
 * Fields a Reply / Email Bid row can send. A link is optional.
 * Title, company, or link is enough; date, Applied time, and bid mode are always set.
 * @param {object} [jobMeta]
 */
export function emailBidSheetFields(jobMeta = {}) {
  const jobTitle = String(jobMeta?.title || jobMeta?.jobTitle || "").trim();
  const companyName = String(jobMeta?.company || jobMeta?.companyName || "").trim();
  const jdLink = String(jobMeta?.jdLink || jobMeta?.jobLink || "").trim();
  return {
    jobTitle,
    companyName,
    jdLink,
    salary: String(jobMeta?.salary || "").trim(),
    jobNo: jobMeta?.csvRow != null ? jobMeta.csvRow : jobMeta?.jobNo || "",
    bidSource: jobMeta?.bidSource || "email-bid",
    canRecord: Boolean(jobTitle || companyName || jdLink)
  };
}

/**
 * Set Status to "Applied M/D/YYYY h:mm AM/PM" on the existing row (matched by job link).
 * Column B stays the resume-build date. If the job is not on the sheet yet, appends a row.
 */
export async function markJobAppliedOnSpreadsheet({
  spreadsheetUrl,
  webAppUrl,
  sheetName = "",
  jobNo,
  jobTitle,
  companyName,
  jdLink,
  salary,
  status,
  bidMode = "",
  bidSource = ""
}) {
  const spreadsheetId = extractSpreadsheetId(spreadsheetUrl);
  if (!spreadsheetId) {
    throw new Error("Invalid Google Spreadsheet link.");
  }

  const appliedDate = formatApplicationDateTime();
  const statusValue = String(status || "").trim() || formatAppliedStatus();
  const payload = {
    action: "markApplied",
    spreadsheetId,
    sheetName: sanitizeSheetTabName(sheetName),
    jobNo: jobNo !== "" && jobNo != null ? String(jobNo) : "",
    applicationDate: formatApplicationDate(),
    jobTitle: jobTitle || "",
    companyName: companyName || "",
    jobLink: jdLink || "",
    salary: salary || "",
    status: statusValue,
    bidMode: resolveBidModeLabel(bidMode || bidSource)
  };

  const parsed = await postSheetWebApp(webAppUrl, payload);
  const responseJobNo =
    parsed?.jobNo != null && String(parsed.jobNo).trim() !== ""
      ? String(parsed.jobNo).trim()
      : payload.jobNo;
  return {
    spreadsheetId,
    updated: Boolean(parsed?.updated),
    appended: Boolean(parsed?.appended),
    appliedDate,
    ...payload,
    jobNo: responseJobNo,
    row: Number(parsed?.row) || 0
  };
}

/**
 * Fetch job links already on the sheet (duplicate check is by job URL).
 * @returns {Promise<{ links: string[], companies: string[] }>}
 */
export async function fetchExistingSheetDedupKeys({ spreadsheetUrl, webAppUrl, sheetName = "" }) {
  const spreadsheetId = extractSpreadsheetId(spreadsheetUrl);
  if (!spreadsheetId) {
    throw new Error("Invalid Google Spreadsheet link.");
  }

  const parsed = await postSheetWebApp(webAppUrl, {
    action: "listLinks",
    spreadsheetId,
    sheetName: sanitizeSheetTabName(sheetName)
  });

  const links = Array.isArray(parsed?.links) ? parsed.links : [];
  const companies = Array.isArray(parsed?.companies) ? parsed.companies : [];
  const companyRows = Array.isArray(parsed?.companyRows) ? parsed.companyRows : [];
  const linkStatuses = Array.isArray(parsed?.linkStatuses) ? parsed.linkStatuses : [];
  const appliedLinks = Array.isArray(parsed?.appliedLinks)
    ? parsed.appliedLinks
    : linkStatuses
        .filter((row) => /^\s*applied\b/i.test(String(row?.status || "")))
        .map((row) => row?.link)
        .filter(Boolean);
  return {
    links: links.map((l) => String(l || "").trim()).filter(Boolean),
    companies: companies.map((c) => String(c || "").trim()).filter(Boolean),
    companyRows: companyRows
      .map((row) => ({
        company: String(row?.company || "").trim(),
        link: String(row?.link || "").trim()
      }))
      .filter((row) => row.company),
    linkStatuses: linkStatuses
      .map((row) => ({
        link: String(row?.link || "").trim(),
        status: String(row?.status || "").trim()
      }))
      .filter((row) => row.link),
    appliedLinks: appliedLinks.map((l) => String(l || "").trim()).filter(Boolean),
    sheetName: String(parsed?.sheetName || sheetName || "").trim()
  };
}

/**
 * Fetch all job links already recorded on the sheet (column Link / E).
 * @returns {Promise<string[]>}
 */
export async function fetchExistingJobLinks({ spreadsheetUrl, webAppUrl, sheetName = "" }) {
  const { links } = await fetchExistingSheetDedupKeys({ spreadsheetUrl, webAppUrl, sheetName });
  return links;
}

const LIST_ROWS_REDEPLOY_HINT =
  "Apps Script is missing listRows. Open apps-script/Code.gs, Save, then Deploy → Manage deployments → Edit → Version: New.";

const LIST_CAPTURE_JOBS_REDEPLOY_HINT =
  "Apps Script is missing listCaptureJobs. Open apps-script/Code.gs, Save, then Deploy → Manage deployments → Edit → Version: New.";

/**
 * Capture / jobs-source tab rows (Role, Company, Link, JD, Salary).
 * Read-only — does not run bid-tracking layout mutation. Requires listCaptureJobs.
 * @param {{ spreadsheetUrl: string, webAppUrl: string, sheetName?: string, sheetGid?: string|number }} opts
 */
export async function fetchCaptureSheetJobs({
  spreadsheetUrl,
  webAppUrl,
  sheetName = "",
  sheetGid = ""
} = {}) {
  const spreadsheetId = extractSpreadsheetId(spreadsheetUrl);
  if (!spreadsheetId) {
    throw new Error("Invalid Google Spreadsheet link.");
  }

  const gid =
    sheetGid !== "" && sheetGid != null
      ? String(sheetGid).trim()
      : extractSpreadsheetGid(spreadsheetUrl);
  const tabName = sanitizeSheetTabName(sheetName);

  if (!gid && !tabName) {
    throw new Error(
      "Jobs sheet URL needs a tab gid (?gid=… in the link) or an explicit sheet tab name."
    );
  }

  let parsed;
  try {
    parsed = await postSheetWebApp(webAppUrl, {
      action: "listCaptureJobs",
      spreadsheetId,
      sheetGid: gid || undefined,
      sheetName: tabName || undefined
    });
  } catch (err) {
    const msg = String(err?.message || err);
    if (/unknown action/i.test(msg) && /listcapturejobs/i.test(msg)) {
      throw new Error(LIST_CAPTURE_JOBS_REDEPLOY_HINT);
    }
    throw err;
  }

  if (!Array.isArray(parsed?.rows)) {
    throw new Error(LIST_CAPTURE_JOBS_REDEPLOY_HINT);
  }

  return {
    rows: parsed.rows.map((row) => ({
      row: Number(row?.row) || 0,
      title: String(row?.title || "").trim(),
      company: String(row?.company || "").trim(),
      link: String(row?.link || "").trim(),
      jdText: String(row?.jdText || "").trim(),
      salary: String(row?.salary || "").trim()
    })),
    sheetName: String(parsed?.sheetName || tabName || "").trim(),
    sheetGid: String(parsed?.sheetGid ?? gid ?? "").trim(),
    count: Number(parsed?.count) || (parsed.rows || []).length
  };
}

/**
 * Full sheet rows (No, Date, Title, Company, Link, Salary, Status, Bid mode).
 * Requires a web app deployment that supports action "listRows".
 */
export async function fetchSheetRows({ spreadsheetUrl, webAppUrl, sheetName = "" }) {
  const spreadsheetId = extractSpreadsheetId(spreadsheetUrl);
  if (!spreadsheetId) {
    throw new Error("Invalid Google Spreadsheet link.");
  }

  let parsed;
  try {
    parsed = await postSheetWebApp(webAppUrl, {
      action: "listRows",
      spreadsheetId,
      sheetName: sanitizeSheetTabName(sheetName)
    });
  } catch (err) {
    const msg = String(err?.message || err);
    if (/unknown action/i.test(msg) && /listrows/i.test(msg)) {
      throw new Error(LIST_ROWS_REDEPLOY_HINT);
    }
    throw err;
  }

  if (!Array.isArray(parsed?.rows)) {
    throw new Error(LIST_ROWS_REDEPLOY_HINT);
  }

  return {
    rows: parsed.rows.map((row) => ({
      row: Number(row?.row) || 0,
      jobNo: String(row?.jobNo || "").trim(),
      date: String(row?.date || "").trim(),
      title: String(row?.title || "").trim(),
      company: String(row?.company || "").trim(),
      link: String(row?.link || "").trim(),
      salary: String(row?.salary || "").trim(),
      status: String(row?.status || "").trim(),
      bidMode: String(row?.bidMode || "").trim()
    })),
    sheetName: String(parsed?.sheetName || sheetName || "").trim(),
    count: Number(parsed?.count) || (parsed.rows || []).length
  };
}

/**
 * @param {string[]} links
 * @returns {Set<string>}
 */
export function buildKnownLinkSet(links) {
  const set = new Set();
  for (const link of links || []) {
    const n = normalizeJobLink(link);
    if (n) set.add(n);
  }
  return set;
}

/**
 * @param {string[]} companies
 * @returns {Set<string>}
 */
export function buildKnownCompanySet(companies) {
  const set = new Set();
  for (const name of companies || []) {
    const n = normalizeCompanyName(name);
    if (n) set.add(n);
  }
  return set;
}

/** Blank names never match. "Google LLC" matches a set that already holds "Google". */
export function isKnownCompany(name, knownCompanySet) {
  const key = normalizeCompanyName(name);
  if (!key) return false;
  const known =
    knownCompanySet instanceof Set ? knownCompanySet : buildKnownCompanySet(knownCompanySet);
  return known.has(key);
}

/**
 * Walk jobs in order. The first row for a company stays; a later row with the
 * same normalized company is a duplicate. A blank company stays fresh.
 */
export function skipLaterCompanyRows(jobs, knownCompanies) {
  const known =
    knownCompanies instanceof Set
      ? new Set(knownCompanies)
      : buildKnownCompanySet(knownCompanies);
  const fresh = [];
  const duplicates = [];
  for (const job of jobs || []) {
    const key = normalizeCompanyName(job?.companyName || job?.company || "");
    if (key && known.has(key)) duplicates.push(job);
    else {
      if (key) known.add(key);
      fresh.push(job);
    }
  }
  return { fresh, duplicates };
}

/**
 * Split jobs into fresh vs already-on-sheet (by normalized JD link).
 * Jobs without a link are treated as fresh (cannot match).
 */
export function partitionJobsBySheetLinks(jobs, knownLinkSet) {
  const list = Array.isArray(jobs) ? jobs : [];
  const known = knownLinkSet instanceof Set ? knownLinkSet : buildKnownLinkSet(knownLinkSet);
  const fresh = [];
  const duplicates = [];
  for (const job of list) {
    const n = normalizeJobLink(job?.jdLink || job?.url || "");
    if (n && known.has(n)) duplicates.push(job);
    else fresh.push(job);
  }
  return { fresh, duplicates };
}
