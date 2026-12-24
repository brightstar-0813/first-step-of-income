import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";
import { home, settings, track, trackId } from "./track.js";

// Per-track .env in the capture home (never in the repo). Real env wins.
dotenv.config({ path: path.join(home, ".env") });

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const D = track.defaults;
const S = settings;
const SRC = (S.sources && typeof S.sources === "object") ? S.sources : {};

const dataDir = path.resolve(home, process.env.DATA_DIR || "download");

const has = (name) => process.env[name] != null && process.env[name] !== "";

/** env > settings.json > track default. */
function bool(name, key, fallback) {
  if (has(name)) return String(process.env[name]).toLowerCase() !== "false";
  if (key && typeof S[key] === "boolean") return S[key];
  return fallback;
}

function list(name, key, fallback) {
  if (has(name)) {
    return String(process.env[name]).split(",").map((s) => s.trim()).filter(Boolean);
  }
  if (key && Array.isArray(S[key])) return S[key].map((s) => String(s).trim()).filter(Boolean);
  return [...(fallback || [])];
}

function num(name, key, fallback, min = 1, max = Infinity) {
  let v = fallback;
  if (has(name)) v = Number(process.env[name]);
  else if (key && S[key] != null && S[key] !== "") v = Number(S[key]);
  if (!Number.isFinite(v)) v = fallback;
  return Math.max(min, Math.min(max, v));
}

function str(name, key, fallback = "") {
  if (has(name)) return String(process.env[name]).trim();
  if (key && S[key] != null) return String(S[key]).trim();
  return fallback;
}

/** Source on/off: env CAPTURE_X > settings.sources.x > track default (absent = off). */
function source(id, fallbackWhenUnknown = false) {
  const name = `CAPTURE_${id.toUpperCase()}`;
  if (has(name)) return String(process.env[name]).toLowerCase() !== "false";
  if (typeof SRC[id] === "boolean") return SRC[id];
  const d = D.sources?.[id];
  return typeof d === "boolean" ? d : fallbackWhenUnknown;
}

const port = num("PORT", "port", 3847, 1, 65535);
const roleTitles = list("ROLE_TITLES", "roleTitles", D.roleTitles);

export const config = {
  root,
  home,
  trackId,
  trackLabel: track.label,
  filePrefix: str("FILE_PREFIX", "filePrefix", track.filePrefix),
  slugPattern: track.slugPattern,
  dataDir,
  /** Single combined CSV with latest jobs from all sources. */
  csvLatestFile: process.env.CSV_LATEST_FILE || "jobs_latest.csv",
  csvLatestPath: path.join(dataDir, process.env.CSV_LATEST_FILE || "jobs_latest.csv"),
  storePath: path.join(dataDir, process.env.STORE_FILE || "store.json"),
  dbPath: path.join(dataDir, process.env.STORE_FILE || "store.json"),
  slackWebhookUrl: str("SLACK_WEBHOOK_URL", "slackWebhookUrl", ""),
  port,
  searchQ: str("SEARCH_Q", "searchQ", D.searchQ),
  /**
   * Keyword searches for Dice, Remotive, Himalayas and the other query feeds.
   * First query uses maxPages; the rest use searchExtraPages.
   */
  searchQueries: list("SEARCH_QUERIES", "searchQueries", D.searchQueries),
  maxPages: num("MAX_PAGES", "maxPages", D.maxPages ?? 8),
  searchExtraPages: num("SEARCH_EXTRA_PAGES", "searchExtraPages", D.searchExtraPages ?? 3),
  /** Only capture/keep jobs posted within this many days. */
  recentDays: num("RECENT_DAYS", "recentDays", D.recentDays ?? 3),
  pageSize: num("PAGE_SIZE", "pageSize", D.pageSize ?? 50, 1, 100),
  headless: bool("HEADLESS", "headless", true),
  delayMs: num("DELAY_MS", "delayMs", 800, 0),
  /** node-cron expression for `npm start` (the FSOI agent schedules runs itself). */
  cronSchedule: str("CRON_SCHEDULE", "cronSchedule", "0 5,17 * * *"),
  apiBase: `http://127.0.0.1:${port}`,
  captureDice: source("dice", true),
  /** `browser` = Playwright scrape of dice.com; `api` = Dice's keyless MCP search. */
  diceMode: str("DICE_MODE", "diceMode", "browser").toLowerCase() === "api" ? "api" : "browser",
  captureJobright: source("jobright"),
  captureBuiltin: source("builtin"),
  captureGreenhouse: source("greenhouse"),
  captureZiprecruiter: source("ziprecruiter"),
  captureMonster: source("monster"),
  captureIndeed: source("indeed"),
  /** `api` = apis.indeed.com GraphQL; `browser` = legacy Playwright scrape. */
  indeedMode: str("INDEED_MODE", "indeedMode", "api").toLowerCase() === "browser" ? "browser" : "api",
  indeedMaxPages: num("INDEED_MAX_PAGES", "indeedMaxPages", D.indeedMaxPages ?? 5),
  /** SimplyHired via scripts/simplyhired_fetch.py (curl_cffi) — needs PYTHON_BIN. */
  captureSimplyhired: source("simplyhired"),
  pythonBin: process.env.PYTHON_BIN
    ? /[\\/]/.test(process.env.PYTHON_BIN)
      ? path.resolve(root, process.env.PYTHON_BIN)
      : process.env.PYTHON_BIN
    : path.join(home, ".venv-jobspy", process.platform === "win32" ? "Scripts/python.exe" : "bin/python"),
  simplyhiredPages: num("SIMPLYHIRED_PAGES", "simplyhiredPages", D.simplyhiredPages ?? 2),
  captureCareerbuilder: source("careerbuilder"),
  captureRemotive: source("remotive"),
  captureJobicy: source("jobicy"),
  captureRemoteok: source("remoteok"),
  captureWwr: source("wwr"),
  captureHimalayas: source("himalayas"),
  captureJobgether: source("jobgether"),
  captureArbeitnow: source("arbeitnow"),
  captureThemuse: source("themuse"),
  captureWorkingnomads: source("workingnomads"),
  captureJobspresso: source("jobspresso"),
  captureSkipthedrive: source("skipthedrive"),
  captureArc: source("arc"),
  captureRemoterocketship: source("remoterocketship"),
  captureNodesk: source("nodesk"),
  captureDynamitejobs: source("dynamitejobs"),
  captureJustremote: source("justremote"),
  /** USAJOBS federal API — free key at developer.usajobs.gov. */
  captureUsajobs: source("usajobs"),
  /** Adzuna aggregator — free tier at developer.adzuna.com. */
  captureAdzuna: source("adzuna"),
  captureGooglejobs: source("googlejobs"),
  usajobsApiKey: str("USAJOBS_API_KEY", null, ""),
  usajobsUserEmail: str("USAJOBS_USER_EMAIL", null, ""),
  adzunaAppId: str("ADZUNA_APP_ID", null, ""),
  adzunaAppKey: str("ADZUNA_APP_KEY", null, ""),
  /** Jobicy API tags (public, no key). */
  jobicyTags: list("JOBICY_TAGS", "jobicyTags", D.jobicyTags),
  /** Optional. Google Jobs has no free API — SerpAPI google_jobs engine. */
  serpapiKey: str("SERPAPI_KEY", null, ""),
  captureLever: source("lever"),
  captureAshby: source("ashby"),
  /** ATS board tokens polled for this track. */
  greenhouseBoards: list("GREENHOUSE_BOARDS", "greenhouseBoards", D.greenhouseBoards),
  leverBoards: list("LEVER_BOARDS", "leverBoards", D.leverBoards),
  ashbyBoards: list("ASHBY_BOARDS", "ashbyBoards", D.ashbyBoards),
  jobrightAuthPath: path.resolve(home, process.env.JOBRIGHT_AUTH_PATH || path.join("download", "jobright-auth.json")),
  diceAuthPath: path.resolve(home, process.env.DICE_AUTH_PATH || path.join("download", "dice-auth.json")),
  indeedAuthPath: path.resolve(home, process.env.INDEED_AUTH_PATH || path.join("download", "indeed-auth.json")),
  indeedProfileDir: path.resolve(home, process.env.INDEED_PROFILE_DIR || path.join("download", "indeed-profile")),
  /** Open a visible Chrome window for Indeed (helps after Cloudflare). */
  indeedHeaded: bool("INDEED_HEADED", "indeedHeaded", false),
  /**
   * Bid tracker sheet (applied / resume-built jobs). When a URL is set, capture
   * skips listings whose Link is already there. Sheet must be link-readable.
   * No default: set it in settings.json (dashboard) or env.
   */
  bidTrackingSheetUrl: str("BID_TRACKING_SHEET_URL", "bidTrackingSheetUrl", ""),
  bidTrackingSheetId: str("BID_TRACKING_SHEET_ID", "bidTrackingSheetId", ""),
  bidTrackingSheetGid: str("BID_TRACKING_SHEET_GID", "bidTrackingSheetGid", "0"),
  excludeBidTrackingSheet: bool("EXCLUDE_BID_TRACKING_SHEET", "excludeBidTrackingSheet", true),
  /**
   * Write captured jobs to a Google Sheet tab through your own Apps Script web
   * app (apps-script/). OFF unless the user turns it on (dashboard toggle or
   * SYNC_JOBS_SHEET=true) AND sets the web-app URL.
   */
  syncJobsSheet: bool("SYNC_JOBS_SHEET", "syncJobsSheet", false),
  /** `append` = add jobs not sent before, keep existing rows; `replace` = clear the tab and refill it. */
  sheetMode: str("SHEET_MODE", "sheetMode", "append").toLowerCase() === "replace" ? "replace" : "append",
  jobsSheetWebappUrl: str("JOBS_SHEET_WEBAPP_URL", "jobsSheetWebappUrl", ""),
  jobsSheetUrl: str("JOBS_SHEET_URL", "jobsSheetUrl", ""),
  jobsSheetName: str("JOBS_SHEET_NAME", "jobsSheetName", track.jobsSheetName),
  jobrightMaxPages: num("JOBRIGHT_MAX_PAGES", "jobrightMaxPages", D.jobrightMaxPages ?? 5),
  /** Role-title fan-out for Built In, Jobspresso and JobRight. */
  roleTitles,
  rolePages: num("ROLE_PAGES", "rolePages", D.rolePages ?? 3),
  /** JobRight search seeds (the capture rule decides what is kept). */
  jobrightTitles: has("JOBRIGHT_TITLES") || Array.isArray(S.jobrightTitles)
    ? list("JOBRIGHT_TITLES", "jobrightTitles", D.jobrightTitles)
    : has("ROLE_TITLES") || Array.isArray(S.roleTitles)
      ? [...roleTitles]
      : [...(D.jobrightTitles || roleTitles)],
};

/** SimplyHired search terms — role titles unless set. */
config.simplyhiredQueries = list("SIMPLYHIRED_QUERIES", "simplyhiredQueries", config.roleTitles);

export function pagesForSearchQuery(index) {
  return Number(index) === 0 ? config.maxPages : config.searchExtraPages;
}

/** Known capture source ids (used for status counts). */
export const SOURCE_IDS = [
  "builtin",
  "himalayas",
  "greenhouse",
  "dice",
  "lever",
  "ashby",
  "remotive",
  "jobicy",
  "remoteok",
  "wwr",
  "jobgether",
  "arbeitnow",
  "themuse",
  "workingnomads",
  "jobspresso",
  "skipthedrive",
  "arc",
  "usajobs",
  "adzuna",
  "googlejobs",
  "ziprecruiter",
  "glassdoor",
  "monster",
  "indeed",
  "careerbuilder",
  "wellfound",
  "nodesk",
  "remoterocketship",
  "dynamitejobs",
  "justremote",
  "remote100k",
  "freelancer",
  "powertofly",
  "idealist",
  "higheredjobs",
  "workingsolutions",
  "crossover",
  "welcometothejungle",
  "dribbble",
  "simplyhired",
  "jobspy",
  "jobright",
];

/**
 * Preferred posting when the same role appears on several boards.
 * Hands-on apply yield: Built In → Himalayas → Greenhouse → Dice → others.
 * LinkedIn URLs are excluded (not scraped; not preferred from other boards).
 * Lower index = higher priority.
 */
export const SOURCE_PRIORITY = [
  "builtin",
  "himalayas",
  "greenhouse",
  "dice",
  "lever",
  "ashby",
  "indeed",
  "ziprecruiter",
  "glassdoor",
  "careerbuilder",
  "monster",
  "jobgether",
  "themuse",
  "remotive",
  "jobicy",
  "remoteok",
  "wwr",
  "workingnomads",
  "jobspresso",
  "skipthedrive",
  "arc",
  "wellfound",
  "nodesk",
  "remoterocketship",
  "dynamitejobs",
  "justremote",
  "remote100k",
  "freelancer",
  "powertofly",
  "idealist",
  "higheredjobs",
  "workingsolutions",
  "crossover",
  "welcometothejungle",
  "simplyhired",
  "dribbble",
  "arbeitnow",
  "usajobs",
  "adzuna",
  "googlejobs",
  "jobspy",
  "jobright",
];

/** CSV row order for older jobs — mirrors SOURCE_PRIORITY. */
export const CSV_SOURCE_ORDER = [...SOURCE_PRIORITY];

/**
 * Filename sequence for per-source CSVs (`01_builtin_…`, `02_himalayas_…`).
 * Workday is a URL-board view (not a capture source) — after Greenhouse ATS.
 */
export const CSV_EXPORT_ORDER = [
  "builtin",
  "himalayas",
  "greenhouse",
  "dice",
  "lever",
  "ashby",
  "workday",
  "jobgether",
  "themuse",
  "jobright",
  "remotive",
  "jobicy",
  "remoteok",
  "wwr",
  "workingnomads",
  "jobspresso",
  "skipthedrive",
  "arc",
  "arbeitnow",
  "usajobs",
  "adzuna",
  "googlejobs",
  "ziprecruiter",
  "glassdoor",
  "monster",
  "indeed",
  "careerbuilder",
  "wellfound",
  "nodesk",
  "remoterocketship",
  "dynamitejobs",
  "justremote",
  "remote100k",
  "freelancer",
  "powertofly",
  "idealist",
  "higheredjobs",
  "workingsolutions",
  "crossover",
  "welcometothejungle",
  "simplyhired",
  "dribbble",
  "jobspy",
];

export const CSV_HEADERS = [
  "seq",
  "id",
  "title",
  "organization",
  "location",
  "work_arrangement",
  "remote_restricted_to",
  "experience_level",
  "employment_type",
  "salary_min",
  "salary_max",
  "salary_currency",
  "salary_unit",
  "key_skills",
  "source",
  "date_posted",
  "url",
  "description",
  "first_seen_run_id",
  "last_seen_run_id",
  "first_seen_at",
  "last_seen_at",
  "status",
];
