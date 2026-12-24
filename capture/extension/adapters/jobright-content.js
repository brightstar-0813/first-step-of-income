/**
 * JobRight content script — extract remote jobs for the capture track via
 * POST /swan/recommend/search (skip LinkedIn / applied / non-remote / expired).
 *
 * Wrapped in a guarded IIFE: this file is both a manifest content_script AND
 * injected on demand via chrome.scripting.executeScript. Without the guard the
 * second injection redeclares the top-level consts ("Identifier already
 * declared") and adds a duplicate message listener.
 */

(function () {
  // Bump when scrape/API body changes so executeScript can replace a stale
  // injection (old code used workModel: ["Remote"] → HTTP 400).
  const CS_VERSION = 9;
  if (window.__SF_JOBRIGHT_CS_VERSION__ === CS_VERSION) return;
  if (typeof window.__SF_JOBRIGHT_CS_LISTENER__ === "function") {
    try {
      chrome.runtime.onMessage.removeListener(window.__SF_JOBRIGHT_CS_LISTENER__);
    } catch {
      /* ignore */
    }
  }
  window.__SF_JOBRIGHT_CS_VERSION__ = CS_VERSION;
  window.__SF_JOBRIGHT_CS_LOADED__ = true;

function matchesTrackTitle() {
  // Track title rules are applied by the local API (POST /api/ingest).
  return true;
}

function isBlockedEmployer() {
  // Employer blocks are per track and applied by the local API.
  return false;
}

function isRemoteArrangement(workArrangement) {
  return (
    typeof Sf !== "undefined" && Sf.isRemoteArrangement
      ? Sf.isRemoteArrangement(workArrangement)
      : (() => {
          const w = String(workArrangement || "").toLowerCase().trim();
          if (!w) return true;
          if (/\bhybrid\b|remote[\s-]?hybrid|hybrid[\s-]?remote/.test(w)) {
            return false;
          }
          if (/on[-\s]?site|onsite|in[-\s]?office|in[-\s]?person/.test(w)) {
            return false;
          }
          return /\bremote\b/.test(w);
        })()
  );
}

// Only keep jobs posted within this many days (mirror of RECENT_DAYS).
const RECENT_DAYS = 7;

function parsePostedDate(value, now) {
  now = now || new Date();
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
  if (/\byesterday\b/.test(s)) return new Date(now.getTime() - 864e5);
  const rel = s.match(/(\d+)\+?\s*(hour|day|week|month|year)s?\s*ago/);
  if (rel) {
    const unit = { hour: 36e5, day: 864e5, week: 6048e5, month: 2592e6, year: 31536e6 }[rel[2]];
    return new Date(now.getTime() - Number(rel[1]) * unit);
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : new Date(parsed);
}

function isWithinRecentDays(value, days, now) {
  now = now || new Date();
  const d = parsePostedDate(value, now);
  if (!d) return null;
  const age = now.getTime() - d.getTime();
  if (age < 0) return true;
  return age <= days * 864e5;
}

function isLinkedinJobUrl(url) {
  return /linkedin\.com/i.test(String(url || ""));
}

/** Keep Indeed jk= / Greenhouse token; Lever /apply → posting; reject shells. */
function normalizeExternalJobUrl(raw) {
  const s = String(raw || "").trim();
  if (!s || isLinkedinJobUrl(s)) return "";
  let u;
  try {
    u = new URL(s);
  } catch {
    return "";
  }
  const host = u.hostname.toLowerCase();
  const path = u.pathname || "";

  if (host.includes("jobs.lever.co") && /\/apply\/?$/i.test(path)) {
    u.pathname = path.replace(/\/apply\/?$/i, "");
    u.search = "";
    u.hash = "";
    return u.toString().replace(/\/$/, "");
  }

  if (host.includes("indeed.com")) {
    const jk = u.searchParams.get("jk");
    if (jk) {
      return `https://${host}/viewjob?jk=${encodeURIComponent(jk)}`;
    }
    if (/\/(viewjob|rc\/clk|pagead\/clk)\/[^/?]+/i.test(path)) {
      u.hash = "";
      return `${u.origin}${u.pathname}`.replace(/\/$/, "");
    }
    return "";
  }

  if (host.includes("greenhouse.io") && /\/embed\/job_app\/?$/i.test(path)) {
    const token = u.searchParams.get("token");
    const ghJid = u.searchParams.get("gh_jid");
    const board = u.searchParams.get("for");
    if (!token && !ghJid) return "";
    const out = new URL(`${u.origin}${path}`);
    if (board) out.searchParams.set("for", board);
    if (token) out.searchParams.set("token", token);
    if (ghJid) out.searchParams.set("gh_jid", ghJid);
    return out.toString();
  }

  u.hash = "";
  const tracking = new Set([
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_content",
    "utm_term",
    "ref",
    "source",
  ]);
  for (const key of [...u.searchParams.keys()]) {
    if (tracking.has(key.toLowerCase())) u.searchParams.delete(key);
  }
  const qs = u.searchParams.toString();
  return `${u.origin}${u.pathname}`.replace(/\/$/, "") + (qs ? `?${qs}` : "");
}

function pickJobrightJobUrl(jr) {
  const jobId = jr?.jobId;
  const fallback = String(
    jr?.url || (jobId ? `https://jobright.ai/jobs/info/${jobId}` : "")
  )
    .trim()
    .split("#")[0];
  const fallbackClean = fallback.includes("jobright.ai")
    ? fallback.split("?")[0]
    : normalizeExternalJobUrl(fallback) || fallback.split("?")[0];

  const candidates = [jr?.applyLink, jr?.originalUrl]
    .map((v) => String(v || "").trim())
    .filter(Boolean);

  let secondary = "";
  for (const c of candidates) {
    if (isLinkedinJobUrl(c)) continue;
    const normalized = normalizeExternalJobUrl(c);
    if (!normalized) continue;
    const prefer =
      jr?.isCompanySiteLink === true ||
      /greenhouse\.io|jobs\.lever\.co|ashbyhq\.com|indeed\.com|dice\.com|myworkdayjobs|workday\.com|smartrecruiters|jobvite|icims\.com|ultipro|workforcenow\.adp|oraclecloud|taleo|bamboohr|lever\.co/i.test(
        normalized
      );
    if (prefer) return normalized;
    if (!secondary) secondary = normalized;
  }
  return secondary || fallbackClean;
}

function bulletBlock(title, items) {
  const lines = (items || [])
    .map((x) => String(x || "").trim())
    .filter(Boolean);
  if (!lines.length) return "";
  return `${title}:\n- ${lines.join("\n- ")}`;
}

function buildDescription(jr) {
  const parts = [];
  const summary = [
    jr.jobSummary,
    jr.jdResponsibilitySummary,
    jr.summary,
    jr.description,
    jr.jobDescription,
    jr.fullDescription,
    jr.jd,
  ]
    .map((v) => String(v || "").trim())
    .find(Boolean);
  if (summary) parts.push(summary);

  const resp = bulletBlock("Responsibilities", jr.coreResponsibilities);
  if (resp) parts.push(resp);

  const quals = jr.qualifications;
  const must = bulletBlock(
    "Requirements",
    Array.isArray(quals?.mustHave)
      ? quals.mustHave
      : Array.isArray(jr.requirements)
        ? jr.requirements
        : []
  );
  if (must) parts.push(must);

  const preferred = bulletBlock(
    "Preferred",
    Array.isArray(quals?.preferredHave)
      ? quals.preferredHave
      : jr.preferredQualifications
  );
  if (preferred) parts.push(preferred);

  if (!must && Array.isArray(jr.skillSummaries) && jr.skillSummaries.length) {
    const skills = bulletBlock("Requirements", jr.skillSummaries);
    if (skills) parts.push(skills);
  }

  const benefits = bulletBlock("Benefits", jr.benefitsSummaries);
  if (benefits) parts.push(benefits);

  const why = String(jr.whyJoinUs || "").trim();
  if (why) parts.push(why);

  return parts.join("\n\n").trim();
}

function parseSalary(salaryDesc) {
  const s = String(salaryDesc || "");
  const nums = [...s.matchAll(/\$?\s*([\d.]+)\s*K/gi)].map((m) =>
    Math.round(Number(m[1]) * 1000)
  );
  if (nums.length >= 2) return { min: String(nums[0]), max: String(nums[1]), unit: "YEAR" };
  if (nums.length === 1) return { min: String(nums[0]), max: "", unit: "YEAR" };
  return { min: "", max: "", unit: "" };
}

function mapItem(item, applyLabel) {
  const jr = item?.jobResult || {};
  const company = item?.companyResult || {};
  if (!jr.jobId) return null;
  const salary = parseSalary(jr.salaryDesc);
  const applyLink = String(jr.applyLink || jr.originalUrl || "").trim();
  const originalUrl = String(jr.originalUrl || "").trim();
  const redirectsToLinkedin =
    isLinkedinJobUrl(applyLink) || isLinkedinJobUrl(originalUrl);
  const url = pickJobrightJobUrl(jr);
  const postedAbs =
    parsePostedDate(jr.publishTime) || parsePostedDate(jr.publishTimeDesc);
  const datePosted = postedAbs
    ? postedAbs.toISOString().slice(0, 10)
    : String(jr.publishTime || jr.publishTimeDesc || "");
  const workArrangement =
    jr.workModel || (jr.isRemote === true ? "Remote" : "Onsite");
  return {
    id: `jobright_${jr.jobId}`,
    title: jr.jobTitle || jr.jobNlpTitle || "",
    organization: company.companyName || "",
    location: jr.jobLocation || (jr.jobLocations || [])[0] || "",
    work_arrangement: workArrangement,
    remote_restricted_to: "",
    experience_level: jr.jobSeniority || "",
    employment_type: jr.employmentType || "",
    salary_min: salary.min || (jr.minSalary != null ? String(jr.minSalary) : ""),
    salary_max: salary.max || (jr.maxSalary != null ? String(jr.maxSalary) : ""),
    salary_currency: "USD",
    salary_unit: salary.unit || (jr.minSalary || jr.maxSalary ? "YEAR" : ""),
    key_skills: "",
    source: "jobright",
    date_posted: datePosted,
    url,
    description: buildDescription(jr),
    applyLabel,
    jobtargetEasyapply: jr.jobtargetEasyapply === true,
    _applyLink: applyLink,
    _isCompanySite: jr.isCompanySiteLink === true,
    _linkedinApply: redirectsToLinkedin,
    _expired: jr.isDeleted === true || jr.hiddenJob === true,
  };
}

function isTrackJob(mapped) {
  if (isBlockedEmployer(mapped.organization)) return false;
  return matchesTrackTitle(mapped.title, mapped.description);
}

async function fetchRecommendJobs(query, count = 50) {
  const value = query || "";
  const body = {
    searchType: "job_title",
    value,
    jobTaxonomyList: [{ taxonomyId: "00-00-00", title: value }],
    country: "US",
    jobTypes: [],
    seniority: [],
    // JobRight expects integer enums: 1=Onsite, 2=Remote, 3=Hybrid
    workModel: [2],
    locations: [],
    companies: [],
    isH1BOnly: false,
    companyCategory: null,
    annualSalaryMinimum: null,
    roleType: null,
    companyStages: null,
    skills: [],
    excludedCompanies: [],
    excludedSkills: null,
    excludeStaffingAgency: false,
    minYearsOfExperienceRange: null,
    excludeCompanyCategory: [],
    excludeSecurityClearance: false,
    excludeUsCitizen: false,
    daysAgo: RECENT_DAYS,
    refresh: true,
    position: 0,
    sortCondition: 0,
  };
  const url =
    `https://jobright.ai/swan/recommend/search?searchType=job_title` +
    `&refresh=true&count=${count}&position=0&sortCondition=0`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/plain, */*",
      "x-client-type": "web",
    },
    body: JSON.stringify(body),
    credentials: "include",
  });
  if (!res.ok) {
    throw new Error(`recommend/search HTTP ${res.status}`);
  }
  const json = await res.json();
  return {
    list: json?.result?.jobList || [],
    jobNum: json?.result?.jobNum,
    success: !!json?.success,
  };
}

async function fetchAppliedJobIds() {
  const ids = new Set();
  let cursor = null;
  for (let i = 0; i < 20; i += 1) {
    let res;
    try {
      res = await fetch("https://jobright.ai/swan/job/applied/jobs-v3", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/plain, */*",
          "x-client-type": "web",
        },
        body: JSON.stringify({ cursor, pageSize: 50, applyStatus: 0 }),
        credentials: "include",
      });
    } catch {
      break;
    }
    if (!res.ok) break;
    const json = await res.json().catch(() => null);
    const result = json?.result || {};
    const list = Array.isArray(result.list) ? result.list : [];
    for (const it of list) {
      const jobId = it?.jobResult?.jobId || it?.jobId;
      if (jobId) ids.add(`jobright_${jobId}`);
    }
    if (!result.hasMore || !result.cursor) break;
    cursor = result.cursor;
  }
  return ids;
}

async function ensureSearch(query) {
  const q = query || "";
  if (/value=/i.test(location.href)) return;
  const input = document.querySelector(
    'input[placeholder*="Search" i], input[type="search"]'
  );
  if (!input) return;
  input.focus();
  input.value = "";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.value = q;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
  );
  await new Promise((r) => setTimeout(r, 3500));
}

async function scrapeJobrightJobs(titles) {
  const listTitles =
    Array.isArray(titles) && titles.length
      ? titles
      : [];

  const byId = new Map();
  let apiCount = 0;
  let skippedApplied = 0;
  let skippedStale = 0;
  let skippedExpired = 0;
  let skippedLinkedin = 0;
  let appliedTotal = 0;
  let okQueries = 0;

  // Applied list once per run (same session cookies).
  const appliedIds = await fetchAppliedJobIds();
  appliedTotal = appliedIds.size;

  for (const query of listTitles) {
    await ensureSearch(query);
    let list = [];
    let success = false;
    try {
      const api = await fetchRecommendJobs(query, 50);
      list = api.list || [];
      success = !!api.success;
      if (success) okQueries += 1;
    } catch (err) {
      console.warn("[jobright-cs] fetch failed", query, err.message);
      continue;
    }
    apiCount += list.length;

    for (const item of list) {
      const mapped = mapItem(item, "");
      if (!mapped) continue;
      if (byId.has(mapped.id)) continue;

      if (mapped._expired) {
        skippedExpired += 1;
        continue;
      }
      if (mapped._linkedinApply) {
        skippedLinkedin += 1;
        continue;
      }
      if (appliedIds.has(mapped.id)) {
        skippedApplied += 1;
        continue;
      }
      if (!isRemoteArrangement(mapped.work_arrangement)) continue;
      if (
        typeof Sf !== "undefined" &&
        Sf.hasHybridOrOnsiteSignal &&
        Sf.hasHybridOrOnsiteSignal(mapped)
      ) {
        continue;
      }
      if (
        typeof Sf !== "undefined" &&
        Sf.isUsFriendlyLocation &&
        !Sf.isUsFriendlyLocation(
          mapped.location,
          mapped.title,
          mapped.description
        )
      ) {
        continue;
      }
      if (!isTrackJob(mapped)) continue;
      if (isWithinRecentDays(mapped.date_posted, RECENT_DAYS) === false) {
        skippedStale += 1;
        continue;
      }
      if (/linkedin\.com/i.test(mapped.url || "")) {
        skippedLinkedin += 1;
        continue;
      }

      delete mapped._applyLink;
      delete mapped._isCompanySite;
      delete mapped._linkedinApply;
      delete mapped._expired;
      byId.set(mapped.id, mapped);
    }
  }

  const kept = Array.from(byId.values());
  if (okQueries === 0 && listTitles.length > 0) {
    return {
      ok: false,
      error:
        "JobRight recommend/search failed for all titles (check login / API body)",
      jobs: [],
      stats: {
        apiCount,
        okQueries,
        titles: listTitles.length,
        kept: 0,
        csVersion: CS_VERSION,
        href: location.href,
      },
    };
  }
  return {
    ok: true,
    jobs: kept,
    stats: {
      apiCount,
      okQueries,
      titles: listTitles.length,
      kept: kept.length,
      skippedApplied,
      skippedStale,
      skippedExpired,
      skippedLinkedin,
      appliedTotal,
      csVersion: CS_VERSION,
      href: location.href,
    },
  };
}

function onScrapeMessage(msg, _sender, sendResponse) {
  if (!msg || (msg.type !== "SCRAPE_JOBRIGHT_V3" && msg.type !== "SCRAPE_JOBRIGHT")) {
    return;
  }
  const titles = Array.isArray(msg.titles)
    ? msg.titles
    : msg.query
    ? [msg.query]
    : null;
  scrapeJobrightJobs(titles)
    .then((result) => sendResponse(result))
    .catch((err) => sendResponse({ ok: false, error: err.message, jobs: [] }));
  return true;
}

window.__SF_JOBRIGHT_CS_LISTENER__ = onScrapeMessage;
chrome.runtime.onMessage.addListener(onScrapeMessage);
})();
