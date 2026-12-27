/**
 * Application autofill orchestrator.
 * Injects content/autofill.js into all frames, fills from the active person,
 * then answers leftover questions from extras + the Q&A bank, then OpenAI/Claude API.
 * Multi-step Apply clicks Next/Continue but never auto-submits unless
 * autoSubmit is explicitly enabled for a supported in-site flow.
 */

import { getApplicantInfoForAutofill, applyLearnedApplicantField, mergeAutofillExtras, getActivePerson, personToAtsCredentials, DEFAULT_ATS_PASSWORD, loadDefaultAtsPassword } from "./profiles.js";
import { applyCompleteness } from "./person-profile-form.js";
import { outputDirFromPerson, normalizeDownloadsRelativeDir, isGenericApplicationsDir } from "./resume-profile.js";
import {
  buildWorkHistory,
  buildEducationHistory,
  hasFormHistory,
  workHistoryForAutofill,
  educationHistoryForAutofill,
  getStoredResumeJson as readScopedResumeJson
} from "./history.js";
import { findQaMatch, findQaMatches, saveQa, recordQaUsage, normalizeQuestion, questionSimilarity } from "./qa-store.js";
import {
  isJunkAutofillAnswer,
  isJunkQuestionLabel,
  isInstructionalFieldLabel,
  isSensitiveProfileQuestion,
  shouldExcludeFromAiAndBank,
  shouldExcludeFromAi,
  isYearsOfExperienceQuestion,
  isAiAnswerSource,
  isMotivationQuestion,
  motivationBankRowAllowed,
  isEeoDeclineAnswer,
  normalizeChoiceAnswerValue,
  isTrackingNoiseLabel,
  stripAiMarkup
} from "./autofill-junk.js";
import { extractGreenhouseSecurityCode } from "./greenhouse-security-code.js";
import {
  isCompensationQuestion,
  isPriorEmploymentQuestion,
  isScreeningConsentQuestion,
  isSmsConsentQuestion,
  smsConsentAnswer,
  isStartDateQuestion,
  startDateAnswer,
  stateResidenceAnswer,
  stateResidenceStates,
  workEligibilityAnswer,
  workEligibilityKind,
  PRIOR_EMPLOYMENT_ANSWER,
  priorEmploymentOption,
  SCREENING_CONSENT_ANSWER,
  contactScreenerAnswer,
  contactScreenerKey,
  standardPayAnswer
} from "./standard-answers.js";
import {
  choiceAnswerMatchesOptions,
  isPasswordFieldLabel,
  isShortGenericAnswer,
  matchSourceRank
} from "./autofill-classify.js";
import { attachedUploadNames, formatAutofillSummary } from "./autofill-summary.js";
import { activeRowContextPatch, pickAutofillJobMeta } from "./autofill-job-context.js";
import { isCoverLetterTextQuestion, pickRowCoverText } from "./cover-letter-source.js";
import { pickCitizenshipOption, normalizeCitizenshipLabel } from "./autofill-citizenship.js";
import { getEnv } from "./env.js";
import { isTabHeld, isTabHeldByOtherRow, mayAdoptNewTab, readHeldTabs } from "./apply-tab-hold.js";
import {
  DEFAULT_OPENAI_MODEL,
  QUALITY_OPENAI_MODEL,
  chatCompletion as openAiChatCompletion,
  isOpenAiQaAssistEnabled
} from "./openai.js";
import {
  DEFAULT_ANTHROPIC_MODEL,
  QUALITY_ANTHROPIC_MODEL,
  chatCompletion as anthropicChatCompletion
} from "./anthropic.js";
import {
  AI_PROVIDER_KEY,
  AI_PROVIDERS,
  aiProviderLabel,
  storedAiProvider
} from "./ai-provider.js";
import { normalizeJobLink } from "./sheets.js";
import { NATIVE_HOST_NAME } from "./csv-source.js";
import {
  jobBoardFromUrl,
  pickBoardApplyUrl,
  isLinkedInUrl,
  landedOnOtherJobListing,
  simplyHiredHopState,
  boardHopHandoff,
  JOBICY_CLICK_DETAIL
} from "./job-board-apply.js";
import {
  isHimalayasSignInBlock,
  himalayasCompanyPageUrl,
  pickEmployerWebsiteUrl,
  pickCareersUrl,
  pickPostingUrl,
  routeHopAllowed,
  routeFailureDetail,
  isLinkedInHost,
  isHimalayasHost
} from "./himalayas-employer-route.js";
import {
  indeedResumeGateDecision,
  isSmartApplyUrl,
  smartApplyResumePageKind,
  smartApplySelectionUploadNeeded
} from "./indeed-resume.js";
import { mergeJobLocationFrames, nonUsEmployerPageReason, shouldCheckEmployerLocation } from "./job-prefilter.js";
import {
  generateHumanizedApplicationAnswers,
  generateConstrainedChoiceAnswers,
  generateFormInventoryAnswers,
  generateSingleProfileAnswer,
  buildCustomQaAgentPrompt,
  buildCustomQaFollowUpPrompt,
  buildCustomQaJobKey,
  cleanCustomQaAnswer,
  shouldBankAnswer,
  isComplexQuestion,
  isCertificationQuestion,
  answerCertificationQuestion,
  parseCertificationList,
  certificationsFromText,
  bankAnswerFitsQuestion,
  normalizeSkillList,
  normalizeRecentRoles
} from "./ai-answers.js";
import {
  applySiteFromUrl,
  applySiteLabel,
  getAdapter,
  isEmployerAtsSite,
  resolveEffectiveAutoSubmit,
  stepBudgetForSite,
  hostnameFromUrl
} from "./ats/adapters.js";
import {
  docsHaveFile,
  getJobDocs,
  jobDirMatchesCsvRow,
  jobDocsId,
  putJobDocs
} from "./job-docs-db.js";
import { csvRowFromFolderName, folderFitsJob, folderSegment } from "./job-folder.js";
import { skippedCoverFields } from "./resume-only-apply.js";
import { PHONE_CHECK_DETAIL, tabStaysOnCheck, tabWantsPhone } from "./site-check.js";
import { applyStallToSummary, injectAllFrames, limitPageFill, runFillStep } from "./fill-limit.js";

const LAST_DOCS_KEY = "last_generated_docs";
const JOB_DOCS_KEY = "job_generated_docs";
const MAX_JOB_DOCS = 40;
/** Same as SCRIPT_BUILD in content/autofill.js, else every step injects the script again (tests/fill-limit.test.js). */
const AUTOFILL_SCRIPT_BUILD = "2026-12-22.wait-until";
const APPLY_SETTLE_MS = 2200;
const LAST_APPLY_TAB_KEY = "last_apply_tab_id";
/** Persisted Custom Q&A engine: openai | chatgpt | codex (batch Dice recovery reads this). */
export const CUSTOM_QA_ENGINE_KEY = "custom_qa_engine";

let lastFocusedNormalWindowId = null;
/** Optional SW hook: (questions, { choice, profileId, site, applicantInfo }) => answers[] */
let customQaEngineAsker = null;

export function setCustomQaEngineAsker(fn) {
  customQaEngineAsker = typeof fn === "function" ? fn : null;
}

export function normalizeCustomQaEngine(value) {
  const v = String(value || "")
    .trim()
    .toLowerCase();
  if (v === "chatgpt" || v === "agent" || v === "claude") return "chatgpt";
  if (v === "codex") return "codex";
  if (v === "openai" || v === "openai-api") return "openai";
  return "";
}

export async function getStoredCustomQaEngine() {
  try {
    const data = await chrome.storage.local.get([CUSTOM_QA_ENGINE_KEY]);
    return normalizeCustomQaEngine(data[CUSTOM_QA_ENGINE_KEY]) || "codex";
  } catch {
    return "codex";
  }
}

export async function setStoredCustomQaEngine(value) {
  const engine = normalizeCustomQaEngine(value) || "codex";
  await chrome.storage.local.set({ [CUSTOM_QA_ENGINE_KEY]: engine });
  return engine;
}

try {
  chrome.windows.getLastFocused({ windowTypes: ["normal"] }).then((win) => {
    if (win?.id != null) lastFocusedNormalWindowId = win.id;
  }).catch(() => {});
  chrome.windows.onFocusChanged.addListener((windowId) => {
    if (windowId === chrome.windows.WINDOW_ID_NONE) return;
    chrome.windows.get(windowId).then((win) => {
      if (win?.type === "normal") lastFocusedNormalWindowId = windowId;
    }).catch(() => {});
  });
} catch (err) {
  globalThis.__bbSwallow?.(err);
  /* windows API may be unavailable in some contexts */
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function setApplyStatus(status) {
  try {
    await chrome.storage.local.set({ generation_status: status });
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* ignore */
  }
}

export async function setLastGeneratedDocs(partial = {}) {
  const prev = await getLastGeneratedDocs();
  const next = {
    resume: partial.resume !== undefined ? partial.resume : prev?.resume || null,
    coverLetter: partial.coverLetter !== undefined ? partial.coverLetter : prev?.coverLetter || null,
    folderName: partial.folderName || partial.jobDir || prev?.folderName || "",
    csvRow: partial.csvRow != null ? partial.csvRow : prev?.csvRow,
    jdLink: partial.jdLink || prev?.jdLink || "",
    savedAt: Date.now()
  };
  try {
    await chrome.storage.local.set({ [LAST_DOCS_KEY]: next });
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* quota — skip PDF cache */
  }
  await persistJobGeneratedDocs({
    csvRow: next.csvRow,
    jobDir: next.folderName,
    folderName: next.folderName,
    jdLink: next.jdLink,
    resume: partial.resume !== undefined ? partial.resume : undefined,
    coverLetter: partial.coverLetter !== undefined ? partial.coverLetter : undefined,
    // Letter text only for the row this call names — never carried over from the previous row.
    coverText: hasCsvRow(partial.csvRow) && partial.coverText !== undefined ? partial.coverText : undefined
  }).catch(() => {});
  return next;
}

export async function getLastGeneratedDocs() {
  const data = await chrome.storage.local.get(LAST_DOCS_KEY);
  const docs = data[LAST_DOCS_KEY];
  return docs && typeof docs === "object" ? docs : null;
}

function hasCsvRow(csvRow) {
  return csvRow != null && String(csvRow).trim() !== "" && !Number.isNaN(Number(csvRow));
}

function toStoredJobDir(absPath, appsDir = "") {
  const n = String(absPath || "").replace(/\\/g, "/");
  if (!n) return "";
  const apps = String(appsDir || "").trim() || "Applications";
  const marker = `/${apps}/`;
  const lower = n.toLowerCase();
  const i = lower.lastIndexOf(marker.toLowerCase());
  if (i >= 0) return `${apps}/${n.slice(i + marker.length)}`;
  // Legacy / alternate Applications-* folders
  const m = n.match(/\/((?:Resume Applications|Applications-[^/]+))\/(.+)$/i);
  if (m) return `${m[1]}/${m[2]}`;
  const segment = folderSegment(n);
  return segment ? `${apps}/${segment}` : n;
}

async function resolveAppsOutputDir() {
  let personDir = "";
  try {
    const person = await getActivePerson();
    personDir = outputDirFromPerson(person);
  } catch {
    personDir = "";
  }
  try {
    const data = await chrome.storage.local.get(["output_dir", "batch_output_dir"]);
    const stored = normalizeDownloadsRelativeDir(
      data.output_dir || data.batch_output_dir || "",
      ""
    );
    if (stored && personDir) {
      const storedTop = stored.split("/")[0].toLowerCase();
      const personTop = personDir.split("/")[0].toLowerCase();
      if (storedTop === personTop || stored.toLowerCase().startsWith(`${personTop}/`)) {
        return stored;
      }
    }
    if (personDir) return personDir;
    if (stored && !isGenericApplicationsDir(stored)) return stored;
    if (stored) return stored;
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    // ignore
  }
  return personDir || "Applications";
}

async function listJobFoldersFromDownloads() {
  if (!chrome.downloads?.search) return [];
  const appsDir = await resolveAppsOutputDir();
  const escaped = appsDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const folderAlt = `(?:${escaped}|Resume Applications|Applications-[^\\\\/]+)`;
  let results = [];
  try {
    results = await chrome.downloads.search({
      filenameRegex: `${folderAlt}[\\\\/](?:\\d+_\\d{1,2}-\\d{1,2}_[^/]+|\\d{1,2}-\\d{1,2}_[^/]+|\\d+\\s+-\\s+[^/]+)`,
      limit: 1000,
      orderBy: ["-startTime"]
    });
  } catch {
    results = [];
  }
  const byRow = new Map();
  const pathRe = new RegExp(
    `(?:${escaped}|Resume Applications|Applications-[^/]+)\\/(?:(\\d+_\\d{1,2}-\\d{1,2}_[^/]+)|(\\d{1,2}-\\d{1,2}_[^/]+)|(\\d+)\\s+-\\s+[^/]+)`,
    "i"
  );
  for (const row of results || []) {
    const path = String(row?.filename || "").replace(/\\/g, "/");
    const match = path.match(pathRe);
    if (!match) continue;
    const csvRow = match[1]
      ? csvRowFromFolderName(match[1]) || null
      : match[3]
        ? Number(match[3])
        : null;
    const folder = match[0].replace(/\\/g, "/");
    const parts = folder.split("/");
    const name = parts.pop() || "";
    const appsName = parts.pop() || appsDir;
    const jobDir = `${appsName}/${name}`;
    const isActiveApps = appsName.toLowerCase() === appsDir.toLowerCase();
    const rowKey = csvRow != null ? String(csvRow) : jobDir.toLowerCase();
    const prev = byRow.get(rowKey);
    if (prev && !isActiveApps) {
      const prevIsActive = String(prev.jobDir || "").toLowerCase().startsWith(`${appsDir.toLowerCase()}/`);
      if (prevIsActive) continue;
    }
    const next = prev && String(prev.jobDir) === jobDir
      ? prev
      : {
          csvRow,
          jobDir,
          name,
          hasResume: false,
          hasCover: false,
          resumeName: "",
          coverName: ""
        };
    const fileName = path.split("/").pop() || "";
    if (isResumeDownload(path)) {
      next.hasResume = true;
      next.resumeName = next.resumeName || fileName;
    }
    if (isCoverLetterDownload(path)) {
      next.hasCover = true;
      next.coverName = next.coverName || fileName;
    }
    byRow.set(rowKey, next);
  }
  return [...byRow.values()];
}

export async function listJobFoldersFromDisk() {
  try {
    const appsDir = await resolveAppsOutputDir();
    const res = await sendNativeMessage({ type: "list_job_folders", outputDir: appsDir });
    if (res?.ok && Array.isArray(res.folders)) {
      return res.folders.map((f) => {
        const jobDir = toStoredJobDir(f.folder || f.name, appsDir);
        const fromHost =
          f.csvRow != null && String(f.csvRow).trim() !== "" && !Number.isNaN(Number(f.csvRow))
            ? Number(f.csvRow)
            : null;
        const fromName = csvRowFromFolderName(jobDir || f.name || f.folder || "");
        return {
          csvRow: fromHost || fromName || null,
          jobDir,
          absPath: f.folder || "",
          name: f.name || folderSegment(f.folder),
          hasResume: Boolean(f.hasResume),
          hasCover: Boolean(f.hasCover),
          resumeName: f.resumeName || "",
          coverName: f.coverName || ""
        };
      });
    }
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* native host missing — fall through */
  }
  return listJobFoldersFromDownloads();
}

export async function locateJobFolder({ csvRow, jobDir, jdLink, company, title, companyName, jobTitle } = {}) {
  const located = await lookupSavedJobFolder({ csvRow, jobDir, jdLink });
  if (located.jobDir && jobDirMatchesCsvRow(located.jobDir, csvRow)) return located;
  if (!hasCsvRow(csvRow)) return located;
  const n = Number(csvRow);
  const folders = await listJobFoldersFromDisk();
  const job = {
    csvRow: n,
    company: company || companyName || "",
    companyName: companyName || company || "",
    title: title || jobTitle || "",
    jobTitle: jobTitle || title || ""
  };
  const hit =
    folders.find((f) => Number(f.csvRow) === n && folderFitsJob(f.jobDir, job)) ||
    folders.find((f) => Number(f.csvRow) === n) ||
    folders.find((f) => folderFitsJob(f.jobDir, job));
  if (!hit) return located;
  return { ...located, csvRow: n, jobDir: hit.jobDir };
}

export async function hydrateJobsWithFolders(jobs = []) {
  const list = Array.isArray(jobs) ? jobs : [];
  if (!list.length) return list;
  const folders = await listJobFoldersFromDisk();
  if (!folders.length) return list;
  return list.map((job) => {
    const n = Number(job.csvRow);
    const existing = String(job.jobDir || "").trim();
    // Never match on row number alone: a new CSV reuses row numbers, and an old folder with
    // the same number belongs to a different job (wrong resume would be uploaded).
    const hit =
      folders.find((f) => Number(f.csvRow) === n && folderFitsJob(f.jobDir, job)) ||
      folders.find((f) => folderFitsJob(f.jobDir, job));
    if (existing && folderFitsJob(existing, job)) {
      return {
        ...job,
        hasFiles: true,
        resumeName: job.resumeName || hit?.resumeName || "",
        coverName: job.coverName || hit?.coverName || ""
      };
    }
    if (existing) {
      // Stale link from an earlier CSV with the same row number — drop it.
      job = { ...job, jobDir: "", hasFiles: false, resumeName: "", coverName: "" };
    }
    if (!hit?.jobDir) return job;
    return {
      ...job,
      jobDir: hit.jobDir,
      hasFiles: Boolean(hit.hasResume || hit.hasCover || hit.jobDir),
      resumeName: job.resumeName || hit.resumeName || "",
      coverName: job.coverName || hit.coverName || ""
    };
  });
}

function downloadPathInJobFolder(absPath, jobDir, csvRow) {
  const norm = String(absPath || "").replace(/\\/g, "/").toLowerCase();
  if (!norm) return false;
  const segment = folderSegment(jobDir).toLowerCase();
  if (segment && (norm.includes(`/${segment}/`) || norm.endsWith(`/${segment}`))) {
    return true;
  }
  if (hasCsvRow(csvRow)) {
    if (new RegExp(`/${Number(csvRow)}\\s+-\\s+[^/]+/`).test(norm)) return true;
  }
  return false;
}

async function readJobDocsMap() {
  const data = await chrome.storage.local.get(JOB_DOCS_KEY);
  return data[JOB_DOCS_KEY] && typeof data[JOB_DOCS_KEY] === "object" ? data[JOB_DOCS_KEY] : {};
}

async function persistJobGeneratedDocs(partial = {}) {
  const csvRow = hasCsvRow(partial.csvRow) ? Number(partial.csvRow) : null;
  const jobDir = String(partial.jobDir || partial.folderName || "").trim();
  const id = jobDocsId({ csvRow, jobDir });
  if (!id) return null;

  const stored = await putJobDocs(partial).catch(() => null);

  const map = await readJobDocsMap();
  const prev = map[id] || {};
  map[id] = {
    ...prev,
    csvRow: csvRow != null ? csvRow : prev.csvRow,
    jobDir: jobDir || prev.jobDir || "",
    jdLink: String(partial.jdLink || prev.jdLink || "").trim(),
    resume:
      partial.resume === null
        ? null
        : docsHaveFile(partial, "resume")
          ? partial.resume
          : prev.resume || null,
    coverLetter:
      partial.coverLetter === null
        ? null
        : docsHaveFile(partial, "coverLetter")
          ? partial.coverLetter
          : prev.coverLetter || null,
    savedAt: Date.now()
  };
  const ranked = Object.entries(map).sort((a, b) => (b[1]?.savedAt || 0) - (a[1]?.savedAt || 0));
  const pruned = Object.fromEntries(
    ranked.slice(0, MAX_JOB_DOCS).map(([key, row]) => [
      key,
      {
        csvRow: row?.csvRow,
        jobDir: row?.jobDir || "",
        jdLink: row?.jdLink || "",
        resumeName: row?.resume?.fileName || row?.resumeName || "",
        coverName: row?.coverLetter?.fileName || row?.coverName || "",
        savedAt: row?.savedAt || Date.now()
      }
    ])
  );
  try {
    await chrome.storage.local.set({ [JOB_DOCS_KEY]: pruned });
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* quota — IndexedDB still holds the PDFs */
  }
  return stored || map[id];
}

function pickJobDocsFromMap(map, { csvRow, jobDir, jdLink } = {}) {
  const rows = Object.values(map);
  if (hasCsvRow(csvRow)) {
    const n = Number(csvRow);
    const id = jobDocsId({ csvRow: n, jobDir });
    if (id && map[id] && (jobDirMatchesCsvRow(map[id].jobDir, n) || !map[id].jobDir)) {
      return map[id];
    }
    const byRow = rows.find((row) => Number(row?.csvRow) === n);
    if (byRow) return byRow;
    const byFolder = rows.find((row) => jobDirMatchesCsvRow(row?.jobDir, n));
    if (byFolder) return byFolder;
    return null;
  }
  if (jobDir) {
    const byDir = rows.find((row) => String(row?.jobDir || "") === String(jobDir));
    if (byDir) return byDir;
  }
  const want = normalizeJobLink(jdLink || "");
  if (want) {
    const byLink = rows.find((row) => normalizeJobLink(row?.jdLink || "") === want);
    if (byLink) return byLink;
  }
  return null;
}

async function lookupSavedJobFolder({ csvRow, jobDir, jdLink } = {}) {
  const data = await chrome.storage.local.get(["job_queue", "apply_history"]);
  const queue = Array.isArray(data.job_queue) ? data.job_queue : [];
  const hist = data.apply_history && typeof data.apply_history === "object" ? data.apply_history : {};

  if (hasCsvRow(csvRow)) {
    const n = Number(csvRow);
    const job = queue.find((j) => Number(j.csvRow) === n);
    const remembered = hist[String(n)];
    const fromQueue = String(job?.jobDir || "").trim();
    const fromHist = String(remembered?.jobDir || "").trim();
    const passed = String(jobDir || "").trim();
    const chosen = fromQueue || fromHist || passed || "";
    if (!chosen) {
      const folders = await listJobFoldersFromDisk();
      const jobHint = {
        csvRow: n,
        company: job?.companyName || job?.company || "",
        companyName: job?.companyName || job?.company || "",
        title: job?.jobTitle || job?.title || "",
        jobTitle: job?.jobTitle || job?.title || ""
      };
      const hit =
        folders.find((f) => Number(f.csvRow) === n) ||
        folders.find((f) => folderFitsJob(f.jobDir, jobHint));
      if (hit?.jobDir) {
        return {
          csvRow: n,
          jobDir: hit.jobDir,
          jdLink: job?.jdLink || remembered?.jdLink || jdLink
        };
      }
    }
    return {
      csvRow: n,
      jobDir: chosen,
      jdLink: job?.jdLink || remembered?.jdLink || jdLink
    };
  }

  if (jobDir) return { csvRow, jobDir, jdLink };

  const want = normalizeJobLink(jdLink || "");
  if (want) {
    const job = queue.find((j) => normalizeJobLink(j?.jdLink || "") === want);
    if (job?.jobDir) {
      return { csvRow: job.csvRow, jobDir: job.jobDir, jdLink: job.jdLink || jdLink };
    }
    const remembered = Object.values(hist).find(
      (row) => normalizeJobLink(row?.jdLink || "") === want && row?.jobDir
    );
    if (remembered?.jobDir) {
      return { csvRow: remembered.csvRow, jobDir: remembered.jobDir, jdLink: remembered.jdLink || jdLink };
    }
  }
  return { csvRow, jobDir: "", jdLink };
}

function downloadPrefixRegex(jobDir) {
  const segment = folderSegment(jobDir);
  const target = segment || String(jobDir || "");
  return `${target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\//g, "[\\\\/]")}.*`;
}

function isResumeDownload(filename) {
  const name = String(filename || "").replace(/\\/g, "/").split("/").pop() || "";
  return /resume\.pdf$/i.test(name) && !/cover/i.test(name);
}

function isCoverLetterDownload(filename) {
  const name = String(filename || "").replace(/\\/g, "/").split("/").pop() || "";
  return /cover[\s_-]*letter\.pdf$/i.test(name);
}

function sendNativeMessage(payload, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    if (!chrome.runtime?.sendNativeMessage) {
      reject(new Error("Native messaging is not available."));
      return;
    }
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error("Native host timed out."));
    }, timeoutMs);
    chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, payload, (response) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const err = chrome.runtime.lastError?.message;
      if (err) {
        reject(new Error(err));
        return;
      }
      resolve(response);
    });
  });
}

function nativeFileToDoc(res, fallbackName) {
  if (!res || res.ok === false || !res.base64) return null;
  return {
    fileName: res.fileName || fallbackName,
    mimeType: res.mimeType || "application/pdf",
    base64: res.base64
  };
}

async function readPdfViaNative(absPath, fallbackName) {
  const path = String(absPath || "").trim();
  if (!path) return null;
  try {
    const res = await sendNativeMessage({ type: "read_file", path });
    return nativeFileToDoc(res, fallbackName);
  } catch {
    return null;
  }
}

async function loadDocsFromNativeHost({ csvRow, jobDir } = {}) {
  try {
    const appsDir = await resolveAppsOutputDir();
    const found = await sendNativeMessage({
      type: "read_job_docs",
      csvRow: hasCsvRow(csvRow) ? Number(csvRow) : "",
      jobDir: String(jobDir || "").trim(),
      outputDir: appsDir
    });
    if (!found?.ok) return null;
    const resume =
      nativeFileToDoc(found.resume, found.resumeName || "Resume.pdf") ||
      (found.resumePath ? await readPdfViaNative(found.resumePath, found.resumeName || "Resume.pdf") : null);
    const coverLetter =
      nativeFileToDoc(found.coverLetter, found.coverName || "Cover_Letter.pdf") ||
      (found.coverPath ? await readPdfViaNative(found.coverPath, found.coverName || "Cover_Letter.pdf") : null);
    if (!resume && !coverLetter) return null;
    return {
      resume,
      coverLetter,
      folderName: found.folder || jobDir || "",
      jobDir: found.folder || jobDir || "",
      csvRow: hasCsvRow(csvRow) ? Number(csvRow) : found.csvRow,
      via: "native"
    };
  } catch {
    return null;
  }
}

async function findDownloadItemsForJob({ csvRow, jobDir } = {}) {
  if (!chrome.downloads?.search) return [];
  const prefix = String(jobDir || "").trim();
  let results = [];
  if (prefix) {
    try {
      results = await chrome.downloads.search({
        filenameRegex: downloadPrefixRegex(prefix),
        limit: 40,
        orderBy: ["-startTime"]
      });
    } catch {
      results = [];
    }
  }
  if (!results?.length && hasCsvRow(csvRow)) {
    try {
      results = await chrome.downloads.search({
        filenameRegex: `${Number(csvRow)}\\s+-\\s+.*`,
        limit: 40,
        orderBy: ["-startTime"]
      });
    } catch {
      results = [];
    }
  }
  return (results || []).filter((row) => {
    if (!row?.filename || row.state !== "complete") return false;
    return downloadPathInJobFolder(row.filename, prefix, csvRow);
  });
}

async function loadDocsFromDownloads({ csvRow, jobDir } = {}) {
  const items = await findDownloadItemsForJob({ csvRow, jobDir });
  const resumeItem = items.find((row) => isResumeDownload(row.filename));
  const coverItem = items.find((row) => isCoverLetterDownload(row.filename));
  const resume = resumeItem ? await readPdfViaNative(resumeItem.filename, "Resume.pdf") : null;
  const coverLetter = coverItem ? await readPdfViaNative(coverItem.filename, "Cover_Letter.pdf") : null;
  if (!resume && !coverLetter) return null;
  return {
    resume,
    coverLetter,
    folderName: jobDir || "",
    jobDir: jobDir || "",
    csvRow: hasCsvRow(csvRow) ? Number(csvRow) : undefined,
    via: "downloads"
  };
}

function lastDocsMatchJob(last, { csvRow, jobDir } = {}) {
  if (!last) return false;
  if (hasCsvRow(csvRow)) {
    if (Number(last.csvRow) === Number(csvRow)) return true;
    return jobDirMatchesCsvRow(last.folderName || last.jobDir, csvRow);
  }
  if (jobDir) {
    return String(last.folderName || last.jobDir || "") === String(jobDir);
  }
  return false;
}

/**
 * Resume + cover letter PDFs for this CSV row / job folder — never another row.
 */
export async function resolveUploadDocs({ csvRow, jobDir, jdLink } = {}) {
  const located = await lookupSavedJobFolder({ csvRow, jobDir, jdLink });
  let docs = await getJobDocs(located).catch(() => null);
  if (!docsHaveFile(docs, "resume") || !docsHaveFile(docs, "coverLetter")) {
    const map = await readJobDocsMap();
    const fromMap = pickJobDocsFromMap(map, located);
    if (fromMap) {
      docs = {
        ...(docs || {}),
        ...fromMap,
        resume: docsHaveFile(docs, "resume") ? docs.resume : fromMap.resume,
        coverLetter: docsHaveFile(docs, "coverLetter") ? docs.coverLetter : fromMap.coverLetter
      };
    }
  }

  if (!docsHaveFile(docs, "resume") || !docsHaveFile(docs, "coverLetter")) {
    const fromNative = await loadDocsFromNativeHost(located);
    const fromDisk = fromNative || (await loadDocsFromDownloads(located));
    if (fromDisk) {
      docs = {
        ...(docs || {}),
        resume: docsHaveFile(docs, "resume") ? docs.resume : fromDisk.resume,
        coverLetter: docsHaveFile(docs, "coverLetter") ? docs.coverLetter : fromDisk.coverLetter,
        jobDir: fromDisk.jobDir || located.jobDir,
        csvRow: located.csvRow,
        jdLink: located.jdLink,
        folderName: fromDisk.folderName || located.jobDir
      };
      await persistJobGeneratedDocs(docs).catch(() => {});
    }
  }

  const last = await getLastGeneratedDocs();
  if (lastDocsMatchJob(last, located)) {
    if (!docsHaveFile(docs, "resume") && docsHaveFile(last, "resume")) {
      docs = { ...(docs || {}), resume: last.resume, folderName: located.jobDir, csvRow: located.csvRow };
    }
    if (!docsHaveFile(docs, "coverLetter") && docsHaveFile(last, "coverLetter")) {
      const coverName = String(last.coverLetter?.fileName || "");
      const coverLooksLikeResume = /resume/i.test(coverName) && !/cover/i.test(coverName);
      if (!coverLooksLikeResume) {
        docs = {
          ...(docs || {}),
          coverLetter: last.coverLetter,
          folderName: located.jobDir,
          csvRow: located.csvRow
        };
      }
    }
  }

  // Never treat a resume PDF as the cover letter for upload.
  if (docsHaveFile(docs, "coverLetter")) {
    const coverName = String(docs.coverLetter?.fileName || "");
    if (/resume/i.test(coverName) && !/cover/i.test(coverName)) {
      docs = { ...docs, coverLetter: null };
    }
  }

  return docs;
}

/**
 * Plain text of the cover letter built for the row being applied (job-docs record of this
 * csvRow + jobDir), or "" — never the last built row's letter or a banked one.
 */
export async function getActiveRowCoverLetterText() {
  const d = await chrome.storage.local.get(["last_apply_csv_row", "last_apply_job_dir", "last_apply_jd_link"]);
  const csvRow = hasCsvRow(d.last_apply_csv_row) ? Number(d.last_apply_csv_row) : null;
  const passedDir = String(d.last_apply_job_dir || "").trim();
  if (csvRow == null && !passedDir) return { text: "", csvRow, jobDir: "" };
  const located = await lookupSavedJobFolder({
    csvRow,
    jobDir: passedDir,
    jdLink: String(d.last_apply_jd_link || "").trim()
  }).catch(() => ({ csvRow, jobDir: passedDir }));
  const want = { csvRow, jobDir: String(located?.jobDir || passedDir || "").trim() };
  const record = await getJobDocs(want).catch(() => null);
  return { text: pickRowCoverText(record, want), csvRow, jobDir: want.jobDir };
}

/** Posted pay ("$120,000–$130,000") of the job currently being applied to, from the queue. */
async function getActiveJobPostedPay() {
  const d = await chrome.storage.local.get(["last_apply_csv_row", "last_apply_jd_link", "job_queue"]);
  const q = Array.isArray(d.job_queue) ? d.job_queue : [];
  const row = d.last_apply_csv_row;
  const link = String(d.last_apply_jd_link || "").trim();
  const job =
    q.find((j) => row !== "" && row != null && Number(j.csvRow) === Number(row)) ||
    q.find((j) => link && String(j.jdLink || "").trim() === link);
  return String(job?.salary || "").trim();
}

export async function setActiveApplyJob({ csvRow, jobDir, jdLink } = {}) {
  await chrome.storage.local.set({
    last_apply_csv_row: csvRow != null && String(csvRow).trim() !== "" ? Number(csvRow) : "",
    last_apply_job_dir: String(jobDir || "").trim(),
    last_apply_jd_link: String(jdLink || "").trim()
  });
  // Panel title / company and AI job context follow the row being applied (#92: the panel
  // still showed another job's title on a backlog apply).
  try {
    const data = await chrome.storage.local.get([
      "job_queue",
      "last_job_title",
      "last_job_company",
      "last_company_name",
      "last_jd_link",
      "last_jd_text"
    ]);
    const patch = activeRowContextPatch(data, { csvRow, jdLink });
    if (patch) await chrome.storage.local.set(patch);
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* keep the apply going */
  }
}

export async function getStoredResumeJson(profileId = "") {
  const id = String(profileId || "").trim();
  if (id) return readScopedResumeJson(id);
  try {
    const person = await getActivePerson();
    return readScopedResumeJson(person?.id || "");
  } catch {
    return readScopedResumeJson("");
  }
}

export function waitForTabComplete(tabId, timeoutMs = 30000) {
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve();
    };
    const isReady = (tab) => {
      const url = String(tab?.url || "");
      return tab?.status === "complete" && /^https?:\/\//i.test(url);
    };
    const timer = setTimeout(done, timeoutMs);
    const onUpdated = (updatedTabId, changeInfo, tab) => {
      if (updatedTabId !== tabId) return;
      if (changeInfo.status === "complete" && isReady(tab)) done();
    };
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs
      .get(tabId)
      .then((tab) => {
        if (isReady(tab)) done();
      })
      .catch(() => {});
  });
}

export async function getCurrentApplicationTab() {
  // Prefer the tab we last opened/used for apply (side panel / popup focus steals "active").
  try {
    const stored = await chrome.storage.local.get(LAST_APPLY_TAB_KEY);
    const rememberedId = Number(stored[LAST_APPLY_TAB_KEY]);
    if (Number.isFinite(rememberedId) && rememberedId > 0) {
      const remembered = await chrome.tabs.get(rememberedId).catch(() => null);
      if (remembered?.id != null && /^https?:\/\//i.test(remembered.url || "")) {
        return remembered;
      }
    }
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* ignore */
  }

  const normalWindows = await chrome.windows.getAll({
    populate: true,
    windowTypes: ["normal"]
  });

  const tracked =
    (lastFocusedNormalWindowId != null &&
      normalWindows.find((w) => w.id === lastFocusedNormalWindowId)) ||
    null;
  const activeInTracked = tracked?.tabs?.find((t) => t.active) || null;
  if (activeInTracked?.id != null && /^https?:\/\//i.test(activeInTracked.url || "")) {
    return activeInTracked;
  }

  const focusedNormal =
    normalWindows.find((w) => w.focused) ||
    normalWindows.find((w) => w.tabs?.some((t) => t.active)) ||
    null;
  const activeInFocused = focusedNormal?.tabs?.find((t) => t.active) || null;
  if (activeInFocused?.id != null && /^https?:\/\//i.test(activeInFocused.url || "")) {
    return activeInFocused;
  }

  for (const win of normalWindows) {
    const active = win.tabs?.find((t) => t.active);
    if (active?.id != null && /^https?:\/\//i.test(active.url || "")) return active;
  }

  const httpTabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  const applyLike =
    httpTabs.find((t) => t.active && looksLikeApplicationUrl(t.url)) ||
    httpTabs.find((t) => looksLikeApplicationUrl(t.url));
  if (applyLike) return applyLike;
  return httpTabs.find((t) => t.active) || httpTabs[0] || null;
}

async function rememberApplyTab(tabId) {
  const id = Number(tabId);
  if (!Number.isFinite(id) || id <= 0) return;
  try {
    await chrome.storage.local.set({ [LAST_APPLY_TAB_KEY]: id });
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* ignore */
  }
}

async function ensureAutofillScript(tabId) {
  const ping = async () => {
    try {
      const pong = await chrome.tabs.sendMessage(tabId, { type: "autofill_ping" });
      return pong?.build === AUTOFILL_SCRIPT_BUILD;
    } catch {
      return false;
    }
  };
  if (await ping()) return;
  try {
    await injectAllFrames(tabId, ["content/ats-auth-hosts.js", "content/autofill.js"]);
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content/ats-auth-hosts.js", "content/autofill.js"]
    }).catch(() => {});
  }
  await sleep(250);
  if (await ping()) return;
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["content/ats-auth-hosts.js", "content/autofill.js"]
  }).catch(() => {});
}

async function sendMessageToTab(tabId, message, { attempts = 3, retryDelayMs = 200, frameId } = {}) {
  let lastErr = null;
  const opts = frameId != null ? { frameId } : {};
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await chrome.tabs.sendMessage(tabId, message, opts);
    } catch (err) {
      lastErr = err;
      await sleep(retryDelayMs * (i + 1));
    }
  }
  throw lastErr || new Error("Failed to send message to tab.");
}

async function listTabFrameIds(tabId) {
  try {
    // Inject the real file rather than a `func` probe: enumerating frames this
    // way also guarantees the autofill script is present in each one.
    const infos = await injectAllFrames(tabId, ["content/ats-auth-hosts.js", "content/autofill.js"]);
    const ids = (infos || [])
      .map((row) => row.frameId)
      .filter((id) => typeof id === "number");
    if (ids.length) return ids;
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* fall through */
  }
  return [0];
}

async function sendMessageToAllFrames(tabId, message, { attempts = 2 } = {}) {
  await ensureAutofillScript(tabId);
  const frameIds = await listTabFrameIds(tabId);
  const results = [];
  for (const frameId of frameIds) {
    try {
      const res = await sendMessageToTab(tabId, message, { attempts, frameId });
      if (res != null) results.push({ frameId, ...(typeof res === "object" ? res : { ok: true }) });
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* cross-origin or missing script */
    }
  }
  return results;
}

function mergeAutofillFrameResults(frameResults = []) {
  const merged = {
    ok: false,
    filledCount: 0,
    filled: [],
    fillableCount: 0,
    credentialFilledCount: 0,
    credentialFilled: [],
    uploadedCount: 0,
    uploaded: [],
    uploadSkipped: [],
    unmatchedQuestions: [],
    unmatchedChoiceQuestions: [],
    frameResults
  };

  for (const r of frameResults) {
    if (!r || r.ok === false) continue;
    merged.ok = true;
    merged.filledCount += Number(r.filledCount || 0);
    merged.fillableCount += Number(r.fillableCount || 0);
    if (Array.isArray(r.filled)) merged.filled.push(...r.filled);
    merged.credentialFilledCount += Number(r.credentialFilledCount || 0);
    if (Array.isArray(r.credentialFilled)) {
      for (const c of r.credentialFilled) {
        if (!merged.credentialFilled.includes(c)) merged.credentialFilled.push(c);
      }
    }
    merged.uploadedCount += Number(r.uploadedCount || 0);
    if (Array.isArray(r.uploaded)) merged.uploaded.push(...r.uploaded);
    if (Array.isArray(r.uploadSkipped)) merged.uploadSkipped.push(...r.uploadSkipped);
    if (Array.isArray(r.unmatchedQuestions)) {
      for (const q of r.unmatchedQuestions) {
        merged.unmatchedQuestions.push({ ...q, frameId: r.frameId });
      }
    }
    if (Array.isArray(r.unmatchedChoiceQuestions)) {
      for (const q of r.unmatchedChoiceQuestions) {
        merged.unmatchedChoiceQuestions.push({ ...q, frameId: r.frameId });
      }
    }
  }

  return merged;
}

function isUrlOnApplySite(url, site) {
  return site !== "generic" && applySiteFromUrl(url) === site;
}

function matchExtraAnswer(questionLabel, extras = {}, options = []) {
  const qNorm = normalizeQuestion(questionLabel);
  if (!qNorm) return null;
  let best = null;
  for (const [key, value] of Object.entries(extras || {})) {
    const v = String(value || "").trim();
    if (!v) continue;
    const kNorm = normalizeQuestion(key);
    if (!kNorm) continue;
    let score = questionSimilarity(qNorm, kNorm);
    if (qNorm.includes(kNorm) || kNorm.includes(qNorm)) score = Math.max(score, 0.86);
    // Profile extras key "citizenship" ↔ "Are you a U.S. citizen?"
    if (
      (kNorm === "citizenship" || kNorm === "citizen") &&
      /\bcitizen/.test(qNorm)
    ) {
      score = Math.max(score, 0.92);
    }
    if (!best || score > best.score) best = { answer: v, score, key };
  }
  if (!best || best.score < 0.78) return null;

  if (Array.isArray(options) && options.length) {
    const want = normalizeQuestion(best.answer);
    const wantLoose = normalizeCitizenshipLabel(best.answer);
    const hit = options.find((opt) => {
      const o = normalizeQuestion(opt);
      const oLoose = normalizeCitizenshipLabel(opt);
      return (
        o === want ||
        oLoose === wantLoose ||
        o.includes(want) ||
        want.includes(o) ||
        oLoose.includes(wantLoose) ||
        wantLoose.includes(oLoose)
      );
    });
    if (hit) return { ...best, answer: hit };
    if (/\bcitizen/.test(qNorm) || best.key === "citizenship") {
      const picked = pickCitizenshipOption(best.answer, options);
      if (picked) return { ...best, answer: picked };
    }
  }
  return best;
}

async function notifyAutofillToast(tabId, payload = {}) {
  const text = payload.text || formatAutofillSummary(payload);
  const variant = payload.variant || (Number(payload.unmatchedAfterSecondPass ?? payload.unmatched ?? 0) > 0 ? "warn" : "ok");
  await sendMessageToAllFrames(tabId, {
    type: "autofill_show_toast",
    text,
    variant,
    ...payload
  }).catch(() => {});
}

const panelAbortByTab = new Map();

/** Apply URL paths — panel auto-opens only on apply flows, not whole ATS homepages. */
const APPLY_PATH_RE = /\/(apply|application|job_app|careers\/apply)/i;
const ATS_HOST_HINT_RE =
  /(?:greenhouse|lever|indeed|myworkdayjobs|icims|taleo|successfactors|bamboohr|ashbyhq|smartrecruiters|jobvite|ultipro|dice|jobgether|braintrust|usebraintrust)\./i;

export function isAtsHostUrl(url = "") {
  try {
    return ATS_HOST_HINT_RE.test(new URL(String(url || "").trim()).hostname);
  } catch {
    return false;
  }
}

/** Limit background probes/injections to ATS hosts or apply URLs. */
export function mightAutoOfferAutofillPanel(url = "") {
  return looksLikeApplyUrl(url) || isAtsHostUrl(url);
}

export function looksLikeApplyUrl(url = "") {
  const href = String(url || "").trim();
  if (!href) return false;
  try {
    const u = new URL(href);
    const pathQuery = `${u.pathname}${u.search}`;
    const host = u.hostname.toLowerCase();

    if (APPLY_PATH_RE.test(u.pathname)) return true;
    if (/\/apply\//i.test(pathQuery)) return true;
    if (/[?&]apply(?:=|&|$)/i.test(u.search)) return true;

    if (/myworkdayjobs\.com$/i.test(host) && /\/apply\b/i.test(pathQuery)) return true;
    if (/greenhouse\.io$/i.test(host)) {
      if (
        /\/(embed\/)?job_app\b|\/jobs\/|\/embed\//i.test(pathQuery) ||
        /[?&](gh_jid|token|for)=/i.test(pathQuery)
      ) {
        return true;
      }
    }
    if (/lever\.co$/i.test(host) && /\/apply\b/i.test(pathQuery)) return true;
    if (/indeed\.com$/i.test(host) && /(indeedapply|viewjob.*apply|from=smartapply)/i.test(pathQuery)) {
      return true;
    }
    if (/ashbyhq\.com$/i.test(host) && /\/application\b/i.test(pathQuery)) return true;

    return false;
  } catch {
    return /\/apply\//i.test(href);
  }
}

/** Auto-show in-page panel only on apply URLs or confirmed application forms — not generic inputs. */
export function shouldOfferAutofillPanel(probe = {}, url = "") {
  if (probe?.isApplicationForm) return true;
  return looksLikeApplyUrl(url);
}

async function ensureAutofillPanelScript(tabId) {
  const ping = async () => {
    try {
      const pong = await chrome.tabs.sendMessage(tabId, { type: "autofill_panel_ping" });
      return Boolean(pong?.ok);
    } catch {
      return false;
    }
  };
  if (await ping()) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content/autofill-panel.js"]
    });
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* ignore */
  }
  await sleep(200);
}

export async function ensureAutofillPanelOnTab(tabId) {
  if (!tabId) return;
  await ensureAutofillPanelScript(tabId);
}

export async function resolveAssistTab(tabId = null) {
  if (tabId != null) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab?.id) return tab;
  }
  return getCurrentApplicationTab();
}

/** Show the Jobright-style in-page autofill sidebar on a tab. */
export async function showAutofillPanelOnTab(tabId, { expand = false } = {}) {
  if (!tabId) return false;
  await ensureAutofillScript(tabId).catch(() => {});
  for (let attempt = 0; attempt < 8; attempt += 1) {
    await ensureAutofillPanelScript(tabId);
    try {
      const pong = await chrome.tabs.sendMessage(tabId, { type: "autofill_panel_ping" });
      if (pong?.ok) {
        await chrome.tabs.sendMessage(tabId, { type: "autofill_panel_show", expand });
        return true;
      }
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* retry after inject settles */
    }
    await sleep(220 + attempt * 80);
  }
  // Last resort: force-inject and show even if ping failed once.
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content/autofill-panel.js"]
    });
    await sleep(350);
    await chrome.tabs.sendMessage(tabId, { type: "autofill_panel_show", expand });
    return true;
  } catch {
    return false;
  }
}

async function emitAutofillProgress(tabId, event = {}) {
  if (!tabId) return;
  await ensureAutofillPanelScript(tabId).catch(() => {});
  try {
    await chrome.tabs.sendMessage(tabId, { type: "autofill_progress", ...event });
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* panel not mounted */
  }
}

function reportAutofillProgress(tabId, onProgress, event = {}) {
  if (typeof onProgress === "function") {
    try {
      onProgress(event);
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
  }
  emitAutofillProgress(tabId, event).catch(() => {});
}

function reportTerminalAutofillProgress(tabId, onProgress, summary = {}) {
  const status = String(summary.status || "");
  const phase = status === "cancelled" ? "cancelled" : "done";
  const pct =
    status === "cancelled" || status === "skipped" || status === "unavailable"
      ? Number(summary.progressPct) || 0
      : 100;
  reportAutofillProgress(tabId, onProgress, {
    phase,
    status,
    site: summary.site || "",
    siteLabel: applySiteLabel(summary.site || ""),
    autoSubmit: Boolean(summary.autoSubmit),
    filledCount: summary.filledCount ?? summary.filled ?? 0,
    bankHits: summary.bankHits || 0,
    aiHits: summary.aiHits || 0,
    steps: summary.steps || 0,
    progressPct: pct,
    statusText: summary.detail || formatAutofillSummary(summary) || status || "Done."
  });
}

export async function highlightFieldOnTab(tabId, fieldId) {
  if (!tabId || !fieldId) return { ok: false, error: "Missing tab or field." };
  await ensureAutofillScript(tabId);
  const frameResults = await sendMessageToAllFrames(tabId, {
    type: "highlight_autofill_field",
    fieldId
  });
  for (const row of frameResults || []) {
    if (row?.ok) return row;
  }
  return { ok: false, error: "Field not found on this page." };
}

/**
 * Apply a user answer from the in-page panel to the matching field, then bank it.
 */
export async function applyPanelFieldAnswerOnTab(
  tabId,
  { fieldId = "", label = "", answer = "", fieldType = "", options = [] } = {}
) {
  if (!tabId) return { ok: false, error: "Missing tab." };
  const value = String(answer || "").trim();
  const id = String(fieldId || "").trim();
  const question = String(label || "").trim();
  if (!id || !value) return { ok: false, error: "Missing field or answer." };
  if (isPasswordFieldLabel(question) || String(fieldType).toLowerCase() === "password") {
    return { ok: false, error: "Password fields are not filled from the panel." };
  }

  const choiceLike = ["select", "combobox", "checkbox", "radio", "choice"].includes(
    String(fieldType || "").toLowerCase()
  );
  if (choiceLike && Array.isArray(options) && options.length) {
    if (!choiceAnswerMatchesOptions(value, options)) {
      return { ok: false, error: "Answer does not match an available option." };
    }
  }

  await ensureAutofillScript(tabId);
  const frameResults = await sendMessageToAllFrames(tabId, {
    type: "autofill_panel_field_answer",
    fieldId: id,
    label: question,
    answer: value,
    fieldType: fieldType || "text"
  });
  let filled = null;
  for (const row of frameResults || []) {
    if (row?.ok && row?.filled) {
      filled = row;
      break;
    }
  }
  if (!filled) {
    const err =
      (frameResults || []).find((r) => r?.error)?.error || "Field not found on this page.";
    return { ok: false, error: err };
  }

  if (question && !isJunkQuestionLabel(question) && !isSensitiveProfileQuestion(question)) {
    const { person } = await getApplicantInfoForAutofill();
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    await saveQa({
      profileId: person?.id || "",
      question,
      answer: value,
      fieldType: fieldType || (choiceLike ? "select" : "text"),
      source: "user",
      site: tab?.url ? hostnameFromUrl(tab.url) : ""
    }).catch(() => null);
    try {
      await chrome.storage.local.set({ qa_bank_version: Date.now() });
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
  }

  return { ok: true, ...filled };
}

function mergeScanFrameResults(frameResults = []) {
  const all = [];
  let bestMeta = {
    ok: false,
    fields: [],
    fillableCount: 0,
    stepLabel: "",
    isApplicationForm: false,
    actionButton: null,
    validationReason: ""
  };
  for (const row of frameResults) {
    if (!row) continue;
    if (row.ok || row.isApplicationForm) bestMeta.ok = true;
    bestMeta.isApplicationForm = bestMeta.isApplicationForm || Boolean(row.isApplicationForm);
    bestMeta.fillableCount = Math.max(bestMeta.fillableCount, Number(row.fillableCount || 0));
    if (row.stepLabel) bestMeta.stepLabel = row.stepLabel;
    if (row.actionButton) bestMeta.actionButton = row.actionButton;
    if (row.validationReason) bestMeta.validationReason = row.validationReason;
    for (const f of row.fields || []) {
      if (!f?.label) continue;
      if (isJunkQuestionLabel(f.label) || isTrackingNoiseLabel(f.label)) continue;
      all.push(f);
    }
  }
  return { ...bestMeta, fields: dedupeScanFieldsByLabel(all) };
}

function dedupeScanFieldsByLabel(fields = []) {
  const best = new Map();
  for (const row of fields || []) {
    const label = String(row?.label || "")
      .replace(/\*?\s*Select\.\.\.?/gi, " ")
      .replace(/\bYes\s*No\b/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!label) continue;
    const norm = normalizeQuestion(label);
    if (!norm) continue;
    const next = { ...row, label: label.slice(0, 200) };
    const prev = best.get(norm);
    if (!prev) {
      best.set(norm, next);
      continue;
    }
    const pr = matchSourceRank(prev.matchSource);
    const nr = matchSourceRank(next.matchSource);
    if (nr > pr) best.set(norm, next);
    else if (nr === pr && (next.options?.length || 0) > (prev.options?.length || 0)) {
      best.set(norm, next);
    }
  }
  return [...best.values()];
}

async function annotateScanFieldsWithBank(fields = [], profileId = "") {
  const out = [];
  for (const field of fields || []) {
    if (!field) continue;
    if (isJunkQuestionLabel(field.label) || isInstructionalFieldLabel(field.label)) {
      continue;
    }
    // Prefer live DOM answer over stale "needs AI" / "ready" classification.
    if (String(field.currentValue || "").trim() && field.matchSource !== "filled") {
      out.push({ ...field, matchSource: "filled" });
      continue;
    }
    if (field.matchSource && field.matchSource !== "unmatched") {
      out.push(field);
      continue;
    }
    if (field.profileKey || shouldExcludeFromAiAndBank(field.label, field.options)) {
      out.push(field);
      continue;
    }
    let candidates = [];
    try {
      candidates = await findQaMatches(profileId, field.label, { fieldType: field.type || "" });
    } catch {
      candidates = [];
    }
    const fits = candidates.some((m) => {
      const answer = String(m?.record?.answer || "").trim();
      return (
        answer &&
        !isJunkAutofillAnswer(answer, { questionLabel: field.label }) &&
        bankAnswerFitsQuestion(field.label, answer)
      );
    });
    if (fits) {
      out.push({ ...field, matchSource: "bank", currentValue: field.currentValue || "" });
    } else {
      out.push(field);
    }
  }
  return out;
}

function collectScanFieldsFromFrames(frameResults = []) {
  const seen = new Set();
  const out = [];
  for (const row of frameResults) {
    for (const field of row?.fields || []) {
      const key = `${field.id || ""}|${field.label || ""}|${field.type || ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(field);
    }
  }
  return out;
}

/**
 * Persist scraped question/answer pairs from a form scan into the per-person Q&A bank.
 * Banks filled screening answers (Yes/No, salary text, certs, etc.) for reuse.
 * Skips pure contact/identity profile fields that already live on the person record.
 */
export async function bankScrapedQaFromFields(fields = [], { profileId = "", site = "" } = {}) {
  const skipProfileKeys = new Set([
    "firstName",
    "lastName",
    "middleName",
    "preferredName",
    "email",
    "phone",
    "linkedinUrl",
    "portfolioUrl",
    "githubUrl",
    "addressLine1",
    "addressLine2",
    "city",
    "state",
    "zipCode",
    "country",
    "cityCountryOfResidence",
    "cityState",
    "resumeUpload",
    "signatureName",
    "signatureDate"
  ]);
  let banked = 0;
  for (const field of fields) {
    const label = String(field?.label || "").trim();
    let answer = String(field?.currentValue || "").trim();
    if (!label || !answer || answer === "checked") continue;
    if (field.type === "file") continue;
    if (isPasswordFieldLabel(label) || String(field.type || "").toLowerCase() === "password") continue;
    if (field.profileKey && skipProfileKeys.has(field.profileKey)) continue;
    if (isJunkQuestionLabel(label) || isSensitiveProfileQuestion(label)) continue;
    if (isJunkAutofillAnswer(answer, { questionLabel: label })) continue;

    const fieldType = field.type || "text";
    const choiceLike = ["select", "radio", "checkbox", "choice", "combobox"].includes(fieldType);
    if (choiceLike) answer = normalizeChoiceAnswerValue(answer) || answer;

    const q = { label, fieldType, multiline: fieldType === "textarea" };
    // Always bank short filled answers / choices; still skip long JD essays.
    if (isComplexQuestion(q) && answer.length > 160) continue;
    if (!bankAnswerFitsQuestion(label, answer)) continue;

    const saved = await saveQa({
      profileId: profileId || "",
      question: label,
      answer,
      fieldType,
      source: "scraped",
      site: site || "",
      silent: true
    }).catch(() => null);
    if (saved) banked += 1;
  }
  if (banked > 0) {
    try {
      await chrome.storage.local.set({ qa_bank_version: Date.now() });
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
  }
  return { banked };
}

export async function scanFieldsOnTab(tabId) {
  await ensureAutofillScript(tabId);
  const { applicantInfo, extras, credentials, person } = await getApplicantInfoForAutofill();
  await loadDefaultAtsPassword();

  const atsCreds = credentials || personToAtsCredentials(person);
  const hasCredentials = Boolean(
    String(atsCreds?.password || "").trim() || String(atsCreds?.username || "").trim()
  );
  const frameResults = await sendMessageToAllFrames(tabId, {
    type: "scan_application_fields",
    applicantInfo,
    extras,
    inventoryOnly: true,
    hasCredentials,
    credentials: {
      password: String(atsCreds?.password || "").trim() ? "1" : "",
      username: String(atsCreds?.username || "").trim()
    }
  });
  const scan = mergeScanFrameResults(frameResults);
  const activePerson = person || (await getActivePerson());
  const deduped = dedupeScanFieldsByLabel(scan.fields || []);
  const annotated = await annotateScanFieldsWithBank(deduped, activePerson?.id || "");
  const { complete, missing } = applyCompleteness(activePerson || {});
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const site = tab?.url ? hostnameFromUrl(tab.url) : "";
  const scrapedFields = collectScanFieldsFromFrames(frameResults);
  bankScrapedQaFromFields(scrapedFields, { profileId: activePerson?.id || "", site }).catch(() => {});
  const stored = await chrome.storage.local.get(["last_job_title", "last_job_company"]);
  const siteId = tab?.url ? applySiteFromUrl(tab.url) : "";
  return {
    ...scan,
    fields: annotated,
    profileIncomplete: !complete,
    profileMissing: missing,
    jobTitle: stored.last_job_title || "",
    jobCompany: stored.last_job_company || "",
    site: siteId,
    siteLabel: applySiteLabel(siteId),
    siteHost: site
  };
}

export async function probeApplicationFormOnTab(tabId) {
  await ensureAutofillScript(tabId);
  const frames = await sendMessageToAllFrames(tabId, { type: "probe_application_form" }, { attempts: 1 });
  const best = frames.reduce(
    (a, b) => (Number(b.fillableCount || 0) > Number(a.fillableCount || 0) ? b : a),
    { isApplicationForm: false, fillableCount: 0 }
  );
  return best;
}

export function cancelJobrightStyleAutofill(tabId) {
  const ctrl = panelAbortByTab.get(tabId);
  if (ctrl) ctrl.cancelled = true;
  emitAutofillProgress(tabId, { phase: "cancelled", statusText: "Cancelled.", progressPct: 0 }).catch(
    () => {}
  );
}

/**
 * Jobright-style autofill: scan inventory, fill all steps, auto Next + Submit when allowed.
 */
export async function startJobrightStyleAutofill(
  tabId = null,
  { autoSubmit = true, applyHint = {} } = {}
) {
  const tab = tabId
    ? await chrome.tabs.get(tabId).catch(() => null)
    : await getCurrentApplicationTab();
  if (!tab?.id) {
    throw new Error("No application tab found. Open the job application page first.");
  }
  if (!/^https?:\/\//i.test(tab.url || "")) {
    throw new Error("Cannot autofill this page. Open an http(s) application form.");
  }

  const ctrl = { cancelled: false };
  panelAbortByTab.set(tab.id, ctrl);

  try {
    await ensureAutofillPanelScript(tab.id);
    reportAutofillProgress(tab.id, null, {
      phase: "start",
      progressPct: 0,
      statusText: "Scanning page…"
    });

    const scan = await scanFieldsOnTab(tab.id);
    const totalFields = Math.max(1, scan.fields?.length || 0);
    reportAutofillProgress(tab.id, null, {
      phase: "scan",
      fields: scan.fields || [],
      stepLabel: scan.stepLabel || "",
      progressPct: 0,
      statusText: scan.fields?.length
        ? `${scan.fields.length} field${scan.fields.length === 1 ? "" : "s"} detected`
        : "Scan complete"
    });

    if (ctrl.cancelled) {
      return { ok: false, status: "cancelled", detail: "Cancelled." };
    }

    const result = await startMultiStepApplyOnTab(tab.id, {
      autoSubmit,
      assistMode: false,
      applyHint,
      shouldAbort: () => ctrl.cancelled,
      onProgress: (event) => {
        reportAutofillProgress(tab.id, null, {
          ...event,
          progressPct:
            event.progressPct ??
            (event.filledCount != null
              ? Math.min(99, Math.round((Number(event.filledCount) / totalFields) * 100))
              : undefined)
        });
      }
    });

    if (ctrl.cancelled || result.status === "cancelled") {
      reportAutofillProgress(tab.id, null, {
        phase: "cancelled",
        statusText: "Cancelled.",
        progressPct: 0
      });
      return { ...result, ok: false, status: "cancelled", detail: "Cancelled." };
    }

    await scanFieldsOnTab(tab.id).catch(() => {});

    reportAutofillProgress(tab.id, null, {
      phase: "done",
      progressPct: 100,
      statusText: result.detail || formatAutofillSummary(result)
    });
    return result;
  } finally {
    panelAbortByTab.delete(tab?.id);
  }
}

/** Shared Braintrust wrapper text should not make two client essays look like the same question. */
function clientPromptBody(label) {
  return normalizeQuestion(label)
    .replace(/please answer this question from the client/g, " ")
    .replace(/\brequired\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function essayBankMatchIsSpecific(questionLabel, recordQuestion) {
  const a = clientPromptBody(questionLabel);
  const b = clientPromptBody(recordQuestion || "");
  if (!a || !b) return false;
  if (isCertificationQuestion(a) !== isCertificationQuestion(b)) return false;
  if (a === b) return true;
  return questionSimilarity(a, b) >= (isCertificationQuestion(a) ? 0.9 : 0.78);
}

/** Short Yes/No / N/A bank hits need a closer question match than long essay answers. */
function shortAnswerBankMatchIsSpecific(questionLabel, recordQuestion, answer) {
  if (!isShortGenericAnswer(answer)) return true;
  const a = normalizeQuestion(questionLabel);
  const b = normalizeQuestion(recordQuestion || "");
  if (!a || !b) return false;
  if (a === b) return true;
  return questionSimilarity(a, b) >= 0.9;
}

async function loadAutofillCertifications(applicantInfo = {}) {
  const chunks = [applicantInfo.certifications];
  let person = null;
  try {
    person = await getActivePerson();
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* ignore */
  }
  try {
    const resume = await getStoredResumeJson(person?.id || "");
    chunks.push(resume?.certifications);
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* ignore */
  }
  try {
    chunks.push(person?.autofillExtras?.certifications);
    chunks.push(person?.masterResume);
    chunks.push(person?.promptTemplate);
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* ignore */
  }
  const seen = new Set();
  const out = [];
  for (const chunk of chunks) {
    const list =
      typeof chunk === "string" && chunk.length > 400
        ? certificationsFromText(chunk)
        : parseCertificationList(chunk);
    for (const row of list) {
      const key = row.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(row);
    }
  }
  return out;
}

async function withResumeCertifications(applicantInfo = {}) {
  const certifications = await loadAutofillCertifications(applicantInfo);
  return { ...applicantInfo, certifications };
}

async function resolveQuestionAnswers(
  questions,
  extras,
  profileId,
  site,
  { choice = false, applicantInfo = {} } = {}
) {
  const list = (questions || []).filter((q) => q?.id && q?.label);
  const resolved = [];
  let bankHits = 0;
  let extraHits = 0;
  const certs = parseCertificationList(applicantInfo.certifications);

  let postedPay = null;
  let rowCover = null;
  let rowCompany = null;
  for (const q of list) {
    if (isJunkQuestionLabel(q.label)) continue;
    // Cover-letter text box: this row's own letter, or left empty (never bank / extras / AI).
    if (!choice && isCoverLetterTextQuestion(q)) {
      if (!rowCover) rowCover = await getActiveRowCoverLetterText().catch(() => ({ text: "" }));
      if (rowCover.text) {
        resolved.push({ id: q.id, answer: rowCover.text, source: "row-cover-letter" });
        extraHits += 1;
      } else {
        const rowLabel = rowCover.csvRow != null ? `Row ${rowCover.csvRow}` : "This job";
        await setApplyStatus(
          `${rowLabel}: cover letter box "${String(q.label).slice(0, 60)}" left empty — this row's letter text is not stored (rebuild the row's cover letter, or paste it from its PDF).`
        ).catch(() => {});
      }
      continue;
    }
    // Pay / rate questions: user-approved rule (lowest posted value, else $150k/yr) —
    // never AI or Q&A-bank fiction (an AI answer once invented "$40/hour").
    if (!choice && isCompensationQuestion(q.label)) {
      if (postedPay === null) postedPay = await getActiveJobPostedPay().catch(() => "");
      const pay = standardPayAnswer({ label: q.label, postedPay });
      resolved.push({ id: q.id, answer: String(pay.amount), source: "standard" });
      extraHits += 1;
      continue;
    }
    // Background-check / drug-screen consent: standard answer Yes (Ashby #129 left
    // "willing to undergo a background check" unanswered and the submit bounced).
    if (isScreeningConsentQuestion(q.label)) {
      const opts = choice ? q.options || [] : [];
      if (!choice || !opts.length || choiceAnswerMatchesOptions(SCREENING_CONSENT_ANSWER, opts)) {
        resolved.push({
          id: q.id,
          answer: SCREENING_CONSENT_ANSWER,
          source: "standard",
          ...(choice ? { options: opts } : {})
        });
        extraHits += 1;
        continue;
      }
    }
    // "Previously worked for / with <company> or its affiliates?" → standard No, before the bank
    // or AI can say Yes (Indeed SmartApply Siemens #20, 2026-12-02). Free-text follow-ups
    // ("If yes, list the dates") are left alone.
    if (rowCompany === null) {
      rowCompany = await chrome.storage.local
        .get("last_job_company")
        .then((s) => String(s?.last_job_company || ""))
        .catch(() => "");
    }
    if (isPriorEmploymentQuestion(q.label, rowCompany)) {
      const opts = choice ? q.options || [] : [];
      const answer = !opts.length || choiceAnswerMatchesOptions(PRIOR_EMPLOYMENT_ANSWER, opts)
        ? PRIOR_EMPLOYMENT_ANSWER
        : priorEmploymentOption(opts);
      if (choice && answer) {
        resolved.push({ id: q.id, answer, source: "standard", options: opts });
        extraHits += 1;
      }
      continue;
    }
    // SMS / text-message opt-in → the person's smsConsent (Yes only when the resolved profile
    // value is Yes, else No); never the bank's or a model's answer.
    if (isSmsConsentQuestion(q.label)) {
      const opts = choice ? q.options || [] : [];
      const answer = smsConsentAnswer(applicantInfo);
      if (choice && (!opts.length || choiceAnswerMatchesOptions(answer, opts))) {
        resolved.push({ id: q.id, answer, source: "standard", options: opts });
        extraHits += 1;
      }
      continue;
    }
    // Start date / date available → standard answer "immediately": today's date in a text /
    // date field, the Immediately / ASAP option in a choice (Paylocity 12-04 got "To Be
    // Confirmed" from a model). No such option → left for the bank / user, never AI.
    if (isStartDateQuestion(q.label)) {
      const opts = choice ? q.options || [] : [];
      const answer = startDateAnswer(choice ? opts : [], new Date());
      if (answer && (!choice || !opts.length || choiceAnswerMatchesOptions(answer, opts))) {
        resolved.push({ id: q.id, answer, source: "standard", ...(choice ? { options: opts } : {}) });
        extraHits += 1;
      }
      continue;
    }
    // "Do you reside in New York?" → Yes / No from the profile's state (Lever 12-04 left the
    // NY-residence pair empty). Choice fields only; no profile state → left alone.
    if (choice && stateResidenceStates(q.label).length) {
      const opts = q.options || [];
      const answer = stateResidenceAnswer(q.label, applicantInfo);
      if (answer && (!opts.length || choiceAnswerMatchesOptions(answer, opts))) {
        resolved.push({ id: q.id, answer, source: "profile", options: opts });
        extraHits += 1;
      }
      continue;
    }
    // Work eligibility (sponsorship / authorized to work / working from within the US) → the
    // profile's value only; never the bank or a model (Gusto 2026-12-04 got sponsorship "Yes"
    // for a US citizen). Free-text boxes and unsettled values stay empty (the row pauses).
    const eligibilityKind = workEligibilityKind(q.label);
    if (eligibilityKind) {
      const opts = choice ? q.options || [] : [];
      const answer = workEligibilityAnswer(eligibilityKind, applicantInfo);
      if (choice && answer && (!opts.length || choiceAnswerMatchesOptions(answer, opts))) {
        resolved.push({ id: q.id, answer, source: "profile", options: opts });
        extraHits += 1;
      }
      continue;
    }
    // Short contact screeners ("Phone", "State", "City", "Postal code" on Indeed SmartApply
    // questions/1, Pennant #43 / Siemens #20): the exact profile value, never bank or AI.
    const contactKey = contactScreenerKey(q.label);
    if (contactKey) {
      const opts = choice ? q.options || [] : [];
      const answer = contactScreenerAnswer(contactKey, applicantInfo, opts);
      if (answer) {
        resolved.push({ id: q.id, answer, source: "profile", ...(choice ? { options: opts } : {}) });
        extraHits += 1;
      }
      continue;
    }
    // Name/phone/email/address/etc. — profile autofill only; never bank or AI fiction.
    if (shouldExcludeFromAiAndBank(q.label, q.options)) continue;

    const certAnswer =
      !choice && isCertificationQuestion(q.label)
        ? answerCertificationQuestion(q.label, certs)
        : "";
    // "How many years have you held X?" takes a count; a certification sentence is no answer.
    if (certAnswer && !isJunkAutofillAnswer(certAnswer, { questionLabel: q.label })) {
      resolved.push({ id: q.id, answer: certAnswer, source: "profile" });
      saveQa({
        profileId: profileId || "",
        question: q.label,
        answer: certAnswer,
        fieldType: q.fieldType || "textarea",
        source: "profile",
        site
      }).catch(() => {});
      extraHits += 1;
      continue;
    }

    let candidates = [];
    try {
      candidates = await findQaMatches(profileId, q.label, { fieldType: q.fieldType || "" });
    } catch {
      candidates = [];
    }
    const essayLike = Boolean(q.multiline) || q.fieldType === "textarea";
    // "Why this company / what drew you / why are you interested": only the person's own answer
    // to this very question — never a look-alike row, a model answer for another job or a
    // profile-extras key. Otherwise it stays open for the AI step (or the row pauses).
    const motivation = !choice && isMotivationQuestion(q.label);
    // Walk ranked candidates: the top row failing a fit check must not hide a good second one.
    let bankPick = null;
    for (const match of candidates) {
      let bankAnswer = String(match?.record?.answer || "").trim();
      if (choice) bankAnswer = normalizeChoiceAnswerValue(bankAnswer) || bankAnswer;
      const bankOk =
        bankAnswer &&
        (!motivation || motivationBankRowAllowed(q.label, match?.record)) &&
        !(isYearsOfExperienceQuestion(q.label) && isAiAnswerSource(match?.record?.source)) &&
        !isEeoDeclineAnswer(q.label, q.options || [], bankAnswer) &&
        !isJunkAutofillAnswer(bankAnswer, { questionLabel: q.label }) &&
        bankAnswerFitsQuestion(q.label, bankAnswer) &&
        (!essayLike || essayBankMatchIsSpecific(q.label, match.record.question)) &&
        shortAnswerBankMatchIsSpecific(q.label, match.record?.question, bankAnswer) &&
        (!choice || choiceAnswerMatchesOptions(bankAnswer, q.options || []));
      if (bankOk) {
        bankPick = { match, bankAnswer };
        break;
      }
    }
    if (bankPick) {
      const { match, bankAnswer } = bankPick;
      const answerOut = choice ? normalizeChoiceAnswerValue(bankAnswer) || bankAnswer : bankAnswer;
      resolved.push({ id: q.id, answer: answerOut, source: "bank", options: q.options || [] });
      recordQaUsage(match.record.id).catch(() => {});
      bankHits += 1;
      continue;
    }

    const extra = matchExtraAnswer(q.label, extras, choice ? q.options || [] : []);
    if (
      extra?.answer &&
      (!motivation || isMotivationQuestion(extra.key)) &&
      !isJunkAutofillAnswer(extra.answer, { questionLabel: q.label }) &&
      bankAnswerFitsQuestion(q.label, extra.answer) &&
      (!choice || choiceAnswerMatchesOptions(extra.answer, q.options || []))
    ) {
      const extraOut = choice
        ? normalizeChoiceAnswerValue(extra.answer) || extra.answer
        : extra.answer;
      resolved.push({ id: q.id, answer: extraOut, source: "extra", options: q.options || [] });
      extraHits += 1;
      saveQa({
        profileId: profileId || "",
        question: q.label,
        answer: extra.answer,
        fieldType: q.fieldType || (choice ? "select" : "text"),
        source: "extra",
        site
      }).catch(() => {});
    }
  }

  resolved.bankHits = bankHits;
  resolved.extraHits = extraHits;
  return resolved;
}

async function loadFormHistory(applicantInfo = {}, person = {}) {
  const storedWork = workHistoryForAutofill(person?.workHistory || []);
  const storedEdu = educationHistoryForAutofill(person?.educationHistory || []);
  if (storedWork.length || storedEdu.length) {
    return {
      workHistory: storedWork,
      educationHistory: storedEdu.length
        ? storedEdu
        : buildEducationHistory(
            (await getStoredResumeJson(person?.id)) || {},
            applicantInfo
          )
    };
  }
  const resume = (await getStoredResumeJson(person?.id)) || {};
  return {
    workHistory: buildWorkHistory(resume),
    educationHistory: buildEducationHistory(resume, applicantInfo)
  };
}

function pickBestApplyAction(frameResults = []) {
  const rank = { next: 1, review: 2, entry: 3, submit: 4 };
  let best = null;
  let workdayWizard = null;
  for (const f of frameResults) {
    if (f?.workdayWizard && !workdayWizard) workdayWizard = f.workdayWizard;
    if (!f?.action?.type) continue;
    const cand = {
      frameId: f.frameId,
      action: f.action,
      signature: f.signature || "",
      href: f.href || "",
      isApplicationForm: Boolean(f.isApplicationForm),
      workdayWizard: f.workdayWizard || null,
      fillableCount: Number(f.fillableCount || 0)
    };
    if (!best) {
      best = cand;
      continue;
    }
    const br = rank[best.action.type] ?? 9;
    const cr = rank[cand.action.type] ?? 9;
    // Prefer advancing (next/review) over submit, but once a form is open prefer Submit over leftover Apply.
    if (best.action.type === "entry" && cand.action.type === "submit") {
      best = cand;
      continue;
    }
    if (cand.action.type === "entry" && best.action.type === "submit") {
      continue;
    }
    // Workday Review: prefer Submit even if another frame still shows Next.
    if (
      cand.workdayWizard?.isReview &&
      cand.action.type === "submit" &&
      best.action.type !== "submit"
    ) {
      best = cand;
      continue;
    }
    if (cr < br) best = cand;
    else if (cr === br && cand.isApplicationForm && !best.isApplicationForm) best = cand;
  }
  if (best?.workdayWizard) workdayWizard = best.workdayWizard;
  return {
    best,
    anyForm: frameResults.some((f) => f?.isApplicationForm),
    blockedReason: frameResults.find((f) => f?.blockedReason)?.blockedReason || "",
    validationReason: frameResults.find((f) => f?.validationReason)?.validationReason || "",
    jobUnavailable: frameResults.find((f) => f?.jobUnavailable)?.jobUnavailable || "",
    site: best?.action?.site || frameResults.find((f) => f?.site)?.site || "",
    applySuccess: frameResults.some((f) => f?.applySuccess || f?.alreadyApplied),
    applySuccessText:
      frameResults.find((f) => (f?.applySuccess || f?.alreadyApplied) && f?.applySuccessText)
        ?.applySuccessText ||
      frameResults.find((f) => f?.alreadyApplied)?.alreadyAppliedText ||
      "",
    alreadyApplied: frameResults.some((f) => f?.alreadyApplied),
    emailVerification: frameResults.some((f) => f?.emailVerification),
    emailVerificationText:
      frameResults.find((f) => f?.emailVerification && f?.emailVerificationText)
        ?.emailVerificationText || "",
    applyUrls: [...new Set(frameResults.flatMap((f) => f?.applyUrls || []).filter(Boolean))],
    signature: best?.signature || frameResults[0]?.signature || "",
    href: best?.href || frameResults[0]?.href || "",
    workdayWizard,
    fillableCount: Number(
      best?.fillableCount ??
        frameResults.find((f) => f?.fillableCount != null)?.fillableCount ??
        0
    )
  };
}

async function getApplyActionFromTab(tabId) {
  await ensureAutofillScript(tabId);
  const frames = await sendMessageToAllFrames(tabId, { type: "get_apply_action" }, { attempts: 1 });
  return pickBestApplyAction(frames);
}

/** Probe a loaded tab for inactive / removed job postings before autofill. */
async function probeTabJobUnavailable(tabId) {
  const id = Number(tabId);
  if (!Number.isFinite(id) || id <= 0) return null;
  await ensureAutofillScript(id).catch(() => {});
  const probe = await getApplyActionFromTab(id).catch(() => null);
  if (!probe?.jobUnavailable) return null;
  return {
    status: "unavailable",
    detail: probe.jobUnavailable || "inactive job",
    tabId: id,
    filled: 0,
    uploaded: 0
  };
}

/**
 * Open a job URL in a background tab and check whether the posting is gone
 * or already applied — so we skip ChatGPT / apply work early.
 * Caller should close tabId when done.
 */
export async function probeJobLinkInactive(url) {
  const href = String(url || "").trim();
  if (!href) {
    return { unavailable: false, alreadyApplied: false, detail: "", tabId: null, created: false };
  }
  const tab = await chrome.tabs.create({ url: href, active: false });
  try {
    await waitForTabComplete(tab.id, 35000);
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* probe anyway */
  }
  await sleep(APPLY_SETTLE_MS);
  if (await tabStaysOnCheck(tab.id)) {
    return { unavailable: false, alreadyApplied: false, siteBlocked: true, detail: "", tabId: tab.id, created: true };
  }
  const probe = await getApplyActionFromTab(tab.id).catch(() => null);
  if (probe?.jobUnavailable) {
    return {
      unavailable: true,
      alreadyApplied: false,
      detail: probe.jobUnavailable || "inactive job",
      tabId: tab.id,
      created: true
    };
  }
  const alreadyText = String(probe?.applySuccessText || "").trim();
  const already =
    Boolean(probe?.alreadyApplied) ||
    (/already applied|application on file|previously applied/i.test(alreadyText) &&
      Boolean(probe?.applySuccess));
  if (already) {
    return {
      unavailable: false,
      alreadyApplied: true,
      detail: alreadyText || "already applied",
      tabId: tab.id,
      created: true
    };
  }
  return {
    unavailable: false,
    alreadyApplied: false,
    detail: "",
    tabId: tab.id,
    created: true
  };
}

/**
 * The Submit click can navigate before the content script answers (Lever duplicate →
 * /already-received), so the retry finds no button. Re-probe once: an "already applied"
 * page takes the same path as the step-start alreadyApplied check.
 */
async function markIfAlreadyAppliedAfterSubmit(tabId, summary) {
  const probe = await getApplyActionFromTab(tabId).catch(() => null);
  if (!probe?.alreadyApplied) return false;
  summary.status = "submitted";
  summary.detail = probe.applySuccessText || "You've already applied";
  summary.tabId = tabId;
  summary.alreadyApplied = true;
  return true;
}

async function waitForApplySuccess(tabId, site, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    await sleep(450);
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab?.id) return { ok: false, tabId, reason: "tab_gone" };
    if (site === "indeed" && !isUrlOnApplySite(tab.url || "", "indeed")) {
      return { ok: false, tabId, reason: "external_redirect", url: tab.url || "" };
    }
    const probe = await getApplyActionFromTab(tabId).catch(() => null);
    if (probe?.applySuccess) {
      return {
        ok: true,
        tabId,
        text:
          probe.applySuccessText ||
          (site === "indeed" ? "Application submitted" : "Your application is on its way")
      };
    }
    if (probe?.emailVerification) {
      return {
        ok: false,
        tabId,
        reason: "email_verification",
        text: probe.emailVerificationText || "Security code required"
      };
    }
  }
  return { ok: false, tabId, reason: "timeout" };
}

/**
 * Greenhouse email OTP: read code from an open Outlook web tab, fill, resubmit.
 */
async function completeGreenhouseEmailVerification(tabId, { afterEpochMs = 0 } = {}) {
  await setApplyStatus("Apply: Greenhouse — waiting for security code (Outlook tab)…");
  const mail = await scrapeOutlookGreenhouseSecurityCode({
    timeoutMs: 90_000,
    afterEpochMs
  }).catch((err) => ({
    ok: false,
    code: "",
    error: String(err?.message || err)
  }));

  if (!mail?.ok || !mail.code) {
    return {
      ok: false,
      detail:
        mail?.error ||
        "No Greenhouse security code found. Keep outlook.live.com open and signed in with the verification email visible."
    };
  }
  await setApplyStatus(`Apply: Greenhouse — entering security code ${mail.code}…`);
  await ensureAutofillScript(tabId);
  const fillRes = await sendMessageToTab(
    tabId,
    { type: "fill_greenhouse_security_code", code: mail.code },
    { attempts: 2 }
  ).catch((err) => ({ ok: false, error: String(err?.message || err) }));
  if (!fillRes?.ok) {
    return {
      ok: false,
      detail: fillRes?.error || "Could not fill the Greenhouse security code field."
    };
  }
  await sleep(600);
  const clickRes = await sendMessageToTab(
    tabId,
    { type: "click_apply_action", preferredType: "submit", autoSubmit: true },
    { attempts: 2 }
  ).catch((err) => ({ ok: false, error: String(err?.message || err) }));
  if (!(clickRes?.clicked || clickRes?.submitted || fillRes?.submitted)) {
    // fill handler may already have clicked submit
    if (!fillRes?.submitted) {
      return {
        ok: false,
        detail:
          clickRes?.error ||
          clickRes?.validationReason ||
          "Security code filled but Submit could not be clicked."
      };
    }
  }
  const confirmed = await waitForApplySuccess(tabId, "greenhouse", 25000);
  if (confirmed.ok) {
    return { ok: true, detail: confirmed.text || "Your application has been received" };
  }
  if (confirmed.reason === "email_verification") {
    return {
      ok: false,
      detail: "Security code was entered but Greenhouse still asks for verification."
    };
  }
  return {
    ok: false,
    detail: "Security code submitted but Greenhouse success screen was not detected."
  };
}

/**
 * Read Greenhouse OTP from an already-open Outlook web tab.
 * Waits until afterEpochMs (post-submit) before scraping so a prior apply's code is not reused.
 */
async function scrapeOutlookGreenhouseSecurityCode({
  timeoutMs = 60_000,
  afterEpochMs = 0
} = {}) {
  const minEpoch = Number(afterEpochMs) > 0 ? Number(afterEpochMs) : 0;
  if (minEpoch > Date.now()) {
    const waitMs = Math.min(minEpoch - Date.now(), 15_000);
    if (waitMs > 0) await sleep(waitMs);
  }
  const deadline = Date.now() + timeoutMs;
  const outlookRe = /(^|\.)outlook\.(live|office|office365)\.com$/i;

  const findOutlookTabs = async () => {
    const tabs = await chrome.tabs.query({});
    return tabs.filter((t) => {
      try {
        return outlookRe.test(new URL(t.url || "").hostname);
      } catch {
        return false;
      }
    });
  };

  const extractInTab = async (tabId) => {
    try {
      const [{ result } = {}] = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          const text = String(document.body?.innerText || document.body?.textContent || "");
          if (!/security\s*code/i.test(text) && !/greenhouse/i.test(text)) {
            return { ok: false, reason: "no_greenhouse_mail_visible", text: "" };
          }
          return { ok: true, text };
        }
      });
      const body = String(result?.text || "");
      if (!result?.ok || !body) {
        return { ok: false, reason: result?.reason || "no_greenhouse_mail_visible" };
      }
      const code = extractGreenhouseSecurityCode(body);
      if (code) return { ok: true, code };
      return { ok: false, reason: "code_not_found" };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  };

  let lastError = "Outlook web tab not found. Open outlook.live.com signed in.";
  while (Date.now() < deadline) {
    const tabs = await findOutlookTabs();
    for (const tab of tabs) {
      if (!tab?.id) continue;
      const hit = await extractInTab(tab.id);
      if (hit?.ok && hit.code) {
        return { ok: true, code: hit.code, source: "outlook_tab" };
      }
      if (hit?.error) lastError = hit.error;
      else if (hit?.reason) lastError = hit.reason;
    }
    await sleep(2500);
  }
  return { ok: false, code: "", error: lastError };
}

function looksLikeApplicationUrl(url) {
  return /\b(apply|application|job-applications|easy-apply|jobapp|gh_jid)\b/i.test(String(url || ""));
}

function isDiceJobDetailUrl(url) {
  return /dice\.com\/job-detail\//i.test(String(url || ""));
}

function isDiceWizardUrl(url) {
  return /dice\.com\/job-applications\//i.test(String(url || ""));
}

/**
 * Dice often opens a duplicate /job-detail/ tab with "Continue Application" while
 * the real wizard (/job-applications/.../wizard) is already on Review + Submit.
 * Adopting that tab looks like progress, then the batch dies with "could not advance".
 */
function shouldAdoptNewApplyTab(originUrl, newUrl, newProbe) {
  if (newProbe?.applySuccess) return true;

  const origin = String(originUrl || "");
  const next = String(newUrl || "");
  if (applySiteFromUrl(origin) === "indeed" && !isUrlOnApplySite(next, "indeed")) {
    return false;
  }

  // Jobgether APPLY opens Workday / Greenhouse (or similar) — always follow.
  if (applySiteFromUrl(origin) === "jobgether") {
    const dest = applySiteFromUrl(next);
    if (isEmployerAtsSite(dest) || dest === "generic") {
      if (isEmployerAtsSite(dest)) return true;
      // Same-origin Jobgether deep link — keep looking; off-site unknown hosts still adopt if apply UI.
      try {
        const o = new URL(origin);
        const n = new URL(next);
        if (o.hostname !== n.hostname && /^https?:$/i.test(n.protocol)) {
          return true;
        }
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* fall through */
      }
    }
  }

  // Never leave an in-progress Dice wizard for a job-detail listing.
  if (isDiceWizardUrl(origin) && isDiceJobDetailUrl(next)) return false;
  if (isDiceJobDetailUrl(next) && !newProbe?.anyForm) return false;

  const actionType = newProbe?.best?.action?.type || "";
  if (newProbe?.anyForm && actionType && actionType !== "entry") return true;
  if (isDiceWizardUrl(next)) return true;
  if (looksLikeApplicationUrl(next) && (newProbe?.anyForm || Boolean(actionType))) return true;
  // Workday / Greenhouse listing + Start Application modal (entry only).
  if (isEmployerAtsSite(applySiteFromUrl(next)) && (actionType === "entry" || newProbe?.anyForm)) {
    return true;
  }
  return false;
}

async function maybeCloseSpuriousDiceDetailTab(originUrl, tab) {
  if (!tab?.id) return;
  const originId = diceJobIdFromUrl(originUrl);
  const newId = diceJobIdFromUrl(tab.url || "");
  if (
    originId &&
    newId &&
    originId === newId &&
    isDiceWizardUrl(originUrl) &&
    isDiceJobDetailUrl(tab.url || "")
  ) {
    await chrome.tabs.remove(tab.id).catch(() => {});
  }
}

async function waitForApplyAdvance(tabId, prevSig, prevUrl, timeoutMs = 15000) {
  const start = Date.now();
  const knownTabIds = new Set((await chrome.tabs.query({})).map((t) => t.id));
  const originUrl = String(prevUrl || (await chrome.tabs.get(tabId).catch(() => null))?.url || "");

  while (Date.now() - start < timeoutMs) {
    await sleep(400);

    const successProbe = await getApplyActionFromTab(tabId).catch(() => null);
    if (successProbe?.applySuccess) {
      return {
        advanced: true,
        tabId,
        reason: "apply_success",
        applySuccess: true,
        applySuccessText: successProbe.applySuccessText || ""
      };
    }
    if (successProbe?.emailVerification) {
      return {
        advanced: true,
        tabId,
        reason: "email_verification",
        emailVerification: true,
        emailVerificationText: successProbe.emailVerificationText || ""
      };
    }

    const tabs = await chrome.tabs.query({});
    const holds = await readHeldTabs();
    for (const t of tabs) {
      if (t.id == null || knownTabIds.has(t.id) || t.id === tabId) continue;
      const url = t.url || "";
      if (url && !/^https?:\/\//i.test(url)) continue;
      // The user's / operator's own tabs (held rows, links opened from Outlook or another tab)
      // are never this apply's popup — adopted mid-run they were filled, submitted, closed (#189).
      if (!mayAdoptNewTab(holds, t, tabId)) {
        knownTabIds.add(t.id);
        continue;
      }
      try {
        await waitForTabComplete(t.id, 20000);
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* continue */
      }
      const fresh = await chrome.tabs.get(t.id).catch(() => null);
      if (!(fresh?.id && /^https?:\/\//i.test(fresh.url || ""))) continue;

      const newProbe = await getApplyActionFromTab(fresh.id).catch(() => null);
      if (!shouldAdoptNewApplyTab(originUrl, fresh.url || "", newProbe)) {
        if (
          applySiteFromUrl(originUrl) === "indeed" &&
          !isUrlOnApplySite(fresh.url || "", "indeed")
        ) {
          knownTabIds.add(fresh.id);
          await chrome.tabs.update(tabId, { active: true }).catch(() => {});
          return {
            advanced: false,
            tabId,
            reason: "external_redirect",
            externalUrl: fresh.url || ""
          };
        }
        // Mark seen so we don't keep re-probing; close same-job detail noise.
        knownTabIds.add(fresh.id);
        await maybeCloseSpuriousDiceDetailTab(originUrl, fresh);
        // Keep focus on the wizard / original apply tab.
        await chrome.tabs.update(tabId, { active: true }).catch(() => {});
        continue;
      }

      await chrome.tabs.update(fresh.id, { active: true }).catch(() => {});
      if (newProbe?.applySuccess) {
        return {
          advanced: true,
          tabId: fresh.id,
          reason: "apply_success",
          applySuccess: true,
          applySuccessText: newProbe.applySuccessText || ""
        };
      }
      return { advanced: true, tabId: fresh.id, reason: "new_tab" };
    }

    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab?.id) return { advanced: false, tabId, reason: "tab_gone" };
    if (
      applySiteFromUrl(originUrl) === "indeed" &&
      !isUrlOnApplySite(tab.url || "", "indeed")
    ) {
      return {
        advanced: false,
        tabId,
        reason: "external_redirect",
        externalUrl: tab.url || ""
      };
    }

    if (tab.url && prevUrl && tab.url !== prevUrl) {
      // Wizard → job-detail in the SAME tab is not useful progress.
      if (isDiceWizardUrl(prevUrl) && isDiceJobDetailUrl(tab.url)) {
        const wizard = diceWizardUrl(diceJobIdFromUrl(prevUrl) || diceJobIdFromUrl(tab.url));
        if (wizard) {
          await chrome.tabs.update(tabId, { url: wizard }).catch(() => {});
          await waitForTabComplete(tabId, 20000).catch(() => {});
          await sleep(500);
        }
        continue;
      }
      if (tab.status === "loading") {
        try {
          await waitForTabComplete(tabId, 20000);
        } catch (err) {
          globalThis.__bbSwallow?.(err);
          /* ignore */
        }
      }
      await sleep(500);
      const afterNav = await getApplyActionFromTab(tabId).catch(() => null);
      if (afterNav?.applySuccess) {
        return {
          advanced: true,
          tabId,
          reason: "apply_success",
          applySuccess: true,
          applySuccessText: afterNav.applySuccessText || ""
        };
      }
      return { advanced: true, tabId, reason: "url_change" };
    }

    try {
      await ensureAutofillScript(tabId);
      const all = await getApplyActionFromTab(tabId);
      if (all.applySuccess) {
        return {
          advanced: true,
          tabId,
          reason: "apply_success",
          applySuccess: true,
          applySuccessText: all.applySuccessText || ""
        };
      }
      if (all.signature && prevSig && all.signature !== prevSig) {
        await sleep(300);
        return { advanced: true, tabId, reason: "dom_change" };
      }
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* mid-navigation */
    }
  }
  return { advanced: false, tabId, reason: "timeout" };
}

async function getOpenAiSettings() {
  const apiKey = await getEnv("OPENAI_API_KEY");
  const model = (await getEnv("OPENAI_MODEL", DEFAULT_OPENAI_MODEL)) || DEFAULT_OPENAI_MODEL;
  return { apiKey, model };
}

async function getStoredAiProviderForAutofill() {
  try {
    const data = await chrome.storage.local.get(AI_PROVIDER_KEY);
    return storedAiProvider(data[AI_PROVIDER_KEY]);
  } catch {
    return AI_PROVIDERS.CHATGPT;
  }
}

/**
 * Leftover / Custom Q&A API backend follows the AI engine when Claude API or OpenAI
 * is selected; ChatGPT/Claude tab modes still use OPENAI_API_KEY for leftovers.
 */
export async function getAutofillLlmSettings({ strongModel = false } = {}) {
  const provider = await getStoredAiProviderForAutofill();
  if (provider === AI_PROVIDERS.CLAUDE_API) {
    const apiKey = await getEnv("ANTHROPIC_API_KEY");
    const envModel = (await getEnv("ANTHROPIC_MODEL", DEFAULT_ANTHROPIC_MODEL)) || DEFAULT_ANTHROPIC_MODEL;
    const model = strongModel ? QUALITY_ANTHROPIC_MODEL : envModel;
    return {
      provider: AI_PROVIDERS.CLAUDE_API,
      label: aiProviderLabel(AI_PROVIDERS.CLAUDE_API),
      envKeyName: "ANTHROPIC_API_KEY",
      apiKey,
      model,
      complete: anthropicChatCompletion,
      answerSource: "claude-api"
    };
  }
  const { apiKey, model: envModel } = await getOpenAiSettings();
  const model = strongModel ? QUALITY_OPENAI_MODEL : envModel || DEFAULT_OPENAI_MODEL;
  return {
    provider: AI_PROVIDERS.OPENAI,
    label: "OpenAI",
    envKeyName: "OPENAI_API_KEY",
    apiKey,
    model,
    complete: openAiChatCompletion,
    answerSource: "openai"
  };
}

async function getAutofillAiContext() {
  const data = await chrome.storage.local.get([
    "last_job_title",
    "last_company_name",
    "last_job_company",
    "last_jd_text",
    "last_jd_link",
    "last_apply_jd_link",
    "last_apply_csv_row",
    "job_queue",
    "active_apply_job"
  ]);
  const person = await getActivePerson();
  const resume = (await getStoredResumeJson()) || {};
  const certifications = await loadAutofillCertifications({
    certifications: resume.certifications
  });
  const skills = normalizeSkillList(resume.skills);
  const recentRoles = normalizeRecentRoles(
    resume.experience || resume.workHistory || person?.workHistory || []
  );
  // Active queue row beats stale last_* keys (batch apply doesn't refresh them).
  const { jobTitle, companyName, jdText, jdLink } = pickAutofillJobMeta(data);

  return {
    jobMeta: {
      jobTitle,
      companyName,
      jdText,
      jdLink
    },
    resumeText: String(person?.masterResume || "").trim(),
    certifications,
    skills,
    recentRoles
  };
}

const CUSTOM_QA_SESSION_KEY = "custom_qa_session";

async function loadCustomQaSession() {
  try {
    const data = await chrome.storage.local.get([CUSTOM_QA_SESSION_KEY]);
    const row = data[CUSTOM_QA_SESSION_KEY];
    return row && typeof row === "object" && !Array.isArray(row) ? row : {};
  } catch {
    return {};
  }
}

async function saveCustomQaSession(patch = {}) {
  const prev = await loadCustomQaSession();
  const next = { ...prev, ...patch, updatedAt: Date.now() };
  await chrome.storage.local.set({ [CUSTOM_QA_SESSION_KEY]: next });
  return next;
}

/**
 * Decide whether Custom Q&A should continue the existing AI chat for this job
 * or seed a new chat with JD + profile/resume context.
 */
export async function resolveCustomQaChatReuse(jobKey = "", { engine = "" } = {}) {
  const key = String(jobKey || "").trim();
  const session = await loadCustomQaSession();
  if (engine === "codex") {
    const seeded = Boolean(key && session.codexJobKey === key && session.codexSeeded);
    return {
      reuseChat: seeded,
      useFollowUp: seeded,
      jobKey: key,
      session,
      chatId: ""
    };
  }
  let chatId = "";
  try {
    const stored = await chrome.storage.local.get(["last_ai_chat_id"]);
    chatId = String(stored.last_ai_chat_id || "").trim();
  } catch {
    chatId = "";
  }
  const hasChat = Boolean(chatId);
  const sameSessionJob = Boolean(key && session.jobKey && session.jobKey === key);
  const seeded = sameSessionJob && Boolean(session.agentSeeded);

  // Confirmed: this job’s chat already has JD + resume/profile (batch or prior Custom Q&A).
  if (hasChat && seeded) {
    return {
      reuseChat: true,
      useFollowUp: true,
      jobKey: key,
      session,
      chatId
    };
  }

  // Same job bound, chat open, but not marked seeded yet — continue the tab and
  // send the full JD/profile seed into that conversation (do not open another chat).
  if (hasChat && sameSessionJob) {
    return {
      reuseChat: true,
      useFollowUp: false,
      jobKey: key,
      session,
      chatId
    };
  }

  return {
    reuseChat: false,
    useFollowUp: false,
    jobKey: key,
    session: sameSessionJob ? session : {},
    chatId
  };
}

function pushAiAnswerRow(answers, stillNeed, row, {
  choice = false,
  profileId = "",
  site = "",
  source = "ai"
} = {}) {
  if (!row?.id || !row?.answer) return false;
  row = { ...row, answer: stripAiMarkup(row.answer) };
  if (!row.answer) return false;
  const q = stillNeed.find((item) => item.id === row.id);
  // Years of X: profile / Q&A bank only, never AI (control rule 5).
  if (q?.label && shouldExcludeFromAi(q.label, q.options)) return false;
  // Never let AI decline a self-ID question for the person (EEO = real values only).
  if (isEeoDeclineAnswer(q?.label || "", q?.options || [], row.answer)) return false;
  if (q?.label && !bankAnswerFitsQuestion(q.label, row.answer)) return false;
  if (choice && !choiceAnswerMatchesOptions(row.answer, q?.options || [])) return false;
  answers.push({
    id: row.id,
    answer: row.answer,
    source: row.source || source,
    options: q?.options || []
  });
  if (
    q?.label &&
    (choice || shouldBankAnswer(q, row.answer, q.fieldType || "text")) &&
    bankAnswerFitsQuestion(q.label, row.answer)
  ) {
    saveQa({
      profileId: profileId || "",
      question: q.label,
      answer: row.answer,
      fieldType: q.fieldType || (choice ? "select" : "text"),
      source: row.source || source,
      site
    }).catch(() => {});
  }
  return true;
}

async function enrichAnswersWithAi(questions, answers, {
  choice = false,
  profileId = "",
  site = "",
  applicantInfo = {},
  jobMeta = null,
  forceAi = false
} = {}) {
  const answered = new Set(answers.map((a) => a.id));
  const stillNeed = questions.filter((q) => {
    if (!q?.id || answered.has(q.id)) return false;
    if (shouldExcludeFromAi(q.label, q.options)) return false;
    return choice ? Array.isArray(q.options) && q.options.length : true;
  });
  if (!stillNeed.length) return { aiHits: 0 };

  const engine = await getStoredCustomQaEngine();
  const useEngineAsker =
    forceAi &&
    typeof customQaEngineAsker === "function" &&
    engine !== "openai";

  if (useEngineAsker) {
    let aiHits = 0;
    try {
      await setApplyStatus(
        engine === "chatgpt"
          ? "Apply: answering required fields via AI tab…"
          : "Apply: answering required fields via Codex…"
      ).catch(() => {});
      const engineAnswers = await customQaEngineAsker(stillNeed, {
        choice,
        profileId,
        site,
        applicantInfo,
        jobMeta,
        engine
      });
      for (const row of engineAnswers || []) {
        if (pushAiAnswerRow(answers, stillNeed, row, { choice, profileId, site, source: engine })) {
          aiHits += 1;
        }
      }
    } catch (err) {
      await setApplyStatus(
        `Engine Q&A skipped (${engine}): ${String(err?.message || err)}`
      ).catch(() => {});
    }
    return { aiHits };
  }

  if (!forceAi && !(await isOpenAiQaAssistEnabled())) {
    return { aiHits: 0 };
  }
  const llm = await getAutofillLlmSettings();
  if (!llm.apiKey) return { aiHits: 0 };

  const ctx = await getAutofillAiContext();
  const meta = {
    ...ctx.jobMeta,
    ...(jobMeta && typeof jobMeta === "object" ? jobMeta : {})
  };
  const info = {
    ...applicantInfo,
    certifications: parseCertificationList(applicantInfo.certifications).length
      ? applicantInfo.certifications
      : ctx.certifications,
    skills: normalizeSkillList(applicantInfo.skills).length
      ? applicantInfo.skills
      : ctx.skills,
    recentRoles: normalizeRecentRoles(applicantInfo.recentRoles).length
      ? applicantInfo.recentRoles
      : ctx.recentRoles
  };
  let aiHits = 0;
  try {
    const aiResult = choice
      ? await generateConstrainedChoiceAnswers({
          apiKey: llm.apiKey,
          model: llm.model,
          complete: llm.complete,
          questions: stillNeed,
          applicantInfo: info,
          jobMeta: meta,
          resumeText: ctx.resumeText
        })
      : await generateHumanizedApplicationAnswers({
          apiKey: llm.apiKey,
          model: llm.model,
          complete: llm.complete,
          questions: stillNeed,
          applicantInfo: info,
          jobMeta: meta,
          resumeText: ctx.resumeText
        });
    for (const row of aiResult.answers || []) {
      if (
        pushAiAnswerRow(answers, stillNeed, row, {
          choice,
          profileId,
          site,
          source: llm.answerSource
        })
      ) {
        aiHits += 1;
      }
    }
  } catch (err) {
    await setApplyStatus(`${llm.label} answers skipped: ${String(err?.message || err)}`).catch(
      () => {}
    );
  }
  return { aiHits };
}

/**
 * Apply bank + AI answers for unmatched text/choice questions already collected on the page.
 */
async function fillUnmatchedAnswers(
  tabId,
  result,
  extras,
  profileId,
  site,
  applicantInfo = {},
  { forceAi = false } = {}
) {
  let extraFilled = 0;
  let bankHits = 0;
  let aiHits = 0;
  const info = await withResumeCertifications(applicantInfo);
  const unmatched = Array.isArray(result?.unmatchedQuestions) ? result.unmatchedQuestions : [];
  const unmatchedChoice = Array.isArray(result?.unmatchedChoiceQuestions)
    ? result.unmatchedChoiceQuestions
    : [];

  if (unmatchedChoice.length) {
    const byFrame = new Map();
    for (const q of unmatchedChoice) {
      const fid = q.frameId;
      if (!byFrame.has(fid)) byFrame.set(fid, []);
      byFrame.get(fid).push(q);
    }
    for (const [frameId, questions] of byFrame) {
      const answers = await resolveQuestionAnswers(questions, extras, profileId, site, {
        choice: true,
        applicantInfo: info
      });
      bankHits += Number(answers.bankHits || 0);
      const ai = await enrichAnswersWithAi(questions, answers, {
        choice: true,
        profileId,
        site,
        applicantInfo: info,
        forceAi
      });
      aiHits += Number(ai.aiHits || 0);
      if (!answers.length) continue;
      const cRes = await sendMessageToTab(
        tabId,
        { type: "autofill_choice_answers", answers },
        { attempts: 2, frameId }
      ).catch(() => null);
      extraFilled += Number(cRes?.filledCount || 0);
    }
  }

  if (unmatched.length) {
    const byFrame = new Map();
    for (const q of unmatched) {
      const fid = q.frameId;
      if (!byFrame.has(fid)) byFrame.set(fid, []);
      byFrame.get(fid).push(q);
    }
    for (const [frameId, questions] of byFrame) {
      const answers = await resolveQuestionAnswers(questions, extras, profileId, site, {
        choice: false,
        applicantInfo: info
      });
      bankHits += Number(answers.bankHits || 0);
      const ai = await enrichAnswersWithAi(questions, answers, {
        choice: false,
        profileId,
        site,
        applicantInfo: info,
        forceAi
      });
      aiHits += Number(ai.aiHits || 0);
      if (!answers.length) continue;
      const tRes = await sendMessageToTab(
        tabId,
        { type: "autofill_ai_answers", answers },
        { attempts: 2, frameId }
      ).catch(() => null);
      extraFilled += Number(tRes?.filledCount || 0);
    }
  }

  return { extraFilled, bankHits, aiHits };
}

/**
 * Collect leftover unmatched questions still empty on the page (second-pass inventory).
 */
async function collectRemainingUnmatchedFromTab(tabId, applicantInfo = {}) {
  const frameResults = await sendMessageToAllFrames(tabId, {
    type: "collect_unmatched_fields",
    applicantInfo
  }).catch(() => []);
  return mergeAutofillFrameResults(
    (frameResults || []).map((r) => ({
      ...r,
      filledCount: 0,
      filled: [],
      uploadedCount: 0,
      uploaded: [],
      uploadSkipped: []
    }))
  );
}

/**
 * One inventory AI pass for mixed leftovers (choices + free text) still unanswered.
 */
async function fillInventoryPlannerPass(
  tabId,
  inventory,
  extras,
  profileId,
  site,
  applicantInfo = {},
  { forceAi = false } = {}
) {
  const fields = [
    ...(Array.isArray(inventory?.unmatchedChoiceQuestions)
      ? inventory.unmatchedChoiceQuestions.map((q) => ({
          ...q,
          type: q.fieldType || "choice",
          options: q.options || []
        }))
      : []),
    ...(Array.isArray(inventory?.unmatchedQuestions)
      ? inventory.unmatchedQuestions.map((q) => ({
          ...q,
          type: q.fieldType || "text"
        }))
      : [])
  ];
  if (!fields.length) return { extraFilled: 0, bankHits: 0, aiHits: 0 };

  // Prefer bank/extras first via the normal path.
  const first = await fillUnmatchedAnswers(tabId, inventory, extras, profileId, site, applicantInfo, {
    forceAi
  });

  const still = await collectRemainingUnmatchedFromTab(tabId, applicantInfo);
  const leftoverFields = [
    ...(still.unmatchedChoiceQuestions || []).map((q) => ({
      ...q,
      type: q.fieldType || "choice",
      options: q.options || []
    })),
    ...(still.unmatchedQuestions || []).map((q) => ({
      ...q,
      type: q.fieldType || "text"
    }))
  ].filter((q) => !shouldExcludeFromAi(q.label, q.options));
  if (!leftoverFields.length) return first;

  if (!forceAi && !(await isOpenAiQaAssistEnabled())) return first;

  const llm = await getAutofillLlmSettings();
  if (!llm.apiKey) return first;

  const info = await withResumeCertifications(applicantInfo);
  const ctx = await getAutofillAiContext();
  let aiHits = 0;
  let extraFilled = 0;
  try {
    const planned = await generateFormInventoryAnswers({
      apiKey: llm.apiKey,
      model: llm.model,
      complete: llm.complete,
      fields: leftoverFields,
      applicantInfo: {
        ...info,
        certifications: parseCertificationList(info.certifications).length
          ? info.certifications
          : ctx.certifications
      },
      jobMeta: ctx.jobMeta,
      resumeText: ctx.resumeText
    });
    const byFrame = new Map();
    for (const row of planned.answers || []) {
      const field = leftoverFields.find((f) => f.id === row.id);
      if (!field) continue;
      const fid = field.frameId;
      if (!byFrame.has(fid)) byFrame.set(fid, { choice: [], text: [] });
      const bucket = byFrame.get(fid);
      if (row.kind === "choice") bucket.choice.push(row);
      else bucket.text.push(row);
      aiHits += 1;
      if (field.label && shouldBankAnswer(field, row.answer, field.fieldType || "text")) {
        saveQa({
          profileId: profileId || "",
          question: field.label,
          answer: row.answer,
          fieldType: field.fieldType || (row.kind === "choice" ? "select" : "text"),
          source: llm.answerSource,
          site
        }).catch(() => {});
      }
    }
    for (const [frameId, packs] of byFrame) {
      if (packs.choice.length) {
        const cRes = await sendMessageToTab(
          tabId,
          { type: "autofill_choice_answers", answers: packs.choice },
          { attempts: 2, frameId }
        ).catch(() => null);
        extraFilled += Number(cRes?.filledCount || 0);
      }
      if (packs.text.length) {
        const tRes = await sendMessageToTab(
          tabId,
          { type: "autofill_ai_answers", answers: packs.text },
          { attempts: 2, frameId }
        ).catch(() => null);
        extraFilled += Number(tRes?.filledCount || 0);
      }
    }
  } catch (err) {
    await setApplyStatus(`${llm.label} inventory skipped: ${String(err?.message || err)}`).catch(
      () => {}
    );
  }

  return {
    extraFilled: first.extraFilled + extraFilled,
    bankHits: first.bankHits,
    aiHits: first.aiHits + aiHits,
    aiLabel: llm.label
  };
}

/**
 * Second pass: re-collect empty unmatched / required fields and fill again.
 */
async function runSecondFillPass(tabId, extras, profileId, site, applicantInfo = {}) {
  const inventory = await collectRemainingUnmatchedFromTab(tabId, applicantInfo);
  const unmatchedCount =
    (inventory.unmatchedQuestions?.length || 0) + (inventory.unmatchedChoiceQuestions?.length || 0);
  if (!unmatchedCount) {
    return {
      extraFilled: 0,
      bankHits: 0,
      aiHits: 0,
      unmatchedAfter: 0,
      secondPass: true
    };
  }
  const leftover = await fillInventoryPlannerPass(
    tabId,
    inventory,
    extras,
    profileId,
    site,
    applicantInfo
  );
  const after = await collectRemainingUnmatchedFromTab(tabId, applicantInfo);
  return {
    ...leftover,
    unmatchedAfter:
      (after.unmatchedQuestions?.length || 0) + (after.unmatchedChoiceQuestions?.length || 0),
    secondPass: true
  };
}

/**
 * Content refused Next/Submit on a self-ID page (decline box ticked, decline option, or an EEO
 * pick left on "--Select One--"). EEO answers are the person's real values — stop for review.
 */
function stopOnEeoSelfIdBlock(summary, clickRes, tabId) {
  if (!clickRes?.eeoBlocked) return false;
  summary.status = "needs_review";
  summary.detail = clickRes.blockedReason || "Self-ID answers need review.";
  summary.pauseKind = "eeo_self_id";
  if (tabId != null) summary.tabId = tabId;
  return true;
}

async function probeValidationOnTab(tabId) {
  const frames = await sendMessageToAllFrames(tabId, { type: "probe_application_form" }).catch(
    () => []
  );
  for (const f of frames || []) {
    if (f?.validationReason) return String(f.validationReason);
    if (f?.blockedReason) return String(f.blockedReason);
  }
  return "";
}

function unmatchedLabelsFromInventory(inventory = {}) {
  const labels = [];
  for (const q of inventory.unmatchedChoiceQuestions || []) {
    const label = String(q?.label || "").trim();
    if (label) labels.push(label.slice(0, 160));
  }
  for (const q of inventory.unmatchedQuestions || []) {
    const label = String(q?.label || "").trim();
    if (label) labels.push(label.slice(0, 160));
  }
  return [...new Set(labels)].slice(0, 8);
}

/**
 * Forced bank → Codex/AI-tab (or OpenAI) pass for leftovers still blocking Next/Submit.
 */
async function runEngineRequiredFillPass(tabId, extras, profileId, site, applicantInfo = {}) {
  const inventory = await collectRemainingUnmatchedFromTab(tabId, applicantInfo);
  const unmatchedCount =
    (inventory.unmatchedQuestions?.length || 0) + (inventory.unmatchedChoiceQuestions?.length || 0);
  if (!unmatchedCount) {
    return {
      extraFilled: 0,
      bankHits: 0,
      aiHits: 0,
      unmatchedAfter: 0,
      unansweredLabels: [],
      enginePass: true
    };
  }
  const leftover = await fillUnmatchedAnswers(
    tabId,
    inventory,
    extras,
    profileId,
    site,
    applicantInfo,
    { forceAi: true }
  );
  const after = await collectRemainingUnmatchedFromTab(tabId, applicantInfo);
  return {
    ...leftover,
    unmatchedAfter:
      (after.unmatchedQuestions?.length || 0) + (after.unmatchedChoiceQuestions?.length || 0),
    unansweredLabels: unmatchedLabelsFromInventory(after),
    enginePass: true
  };
}

/**
 * Before Submit/Next: if required fields are still empty, refill (bank + engine AI); still broken → needs_review.
 */
async function ensureRequiredFieldsBeforeSubmit(
  tabId,
  extras,
  profileId,
  site,
  applicantInfo,
  metrics
) {
  let validationReason = await probeValidationOnTab(tabId);
  if (!validationReason) return { ok: true, metrics };

  const pass = await runSecondFillPass(tabId, extras, profileId, site, applicantInfo);
  metrics.extraFilled = Number(metrics.extraFilled || 0) + Number(pass.extraFilled || 0);
  metrics.bankHits = Number(metrics.bankHits || 0) + Number(pass.bankHits || 0);
  metrics.aiHits = Number(metrics.aiHits || 0) + Number(pass.aiHits || 0);
  metrics.secondPassFilled =
    Number(metrics.secondPassFilled || 0) + Number(pass.extraFilled || 0);
  metrics.unmatchedAfterSecondPass = pass.unmatchedAfter;

  validationReason = await probeValidationOnTab(tabId);
  if (!validationReason) return { ok: true, metrics };

  const enginePass = await runEngineRequiredFillPass(
    tabId,
    extras,
    profileId,
    site,
    applicantInfo
  );
  metrics.extraFilled = Number(metrics.extraFilled || 0) + Number(enginePass.extraFilled || 0);
  metrics.bankHits = Number(metrics.bankHits || 0) + Number(enginePass.bankHits || 0);
  metrics.aiHits = Number(metrics.aiHits || 0) + Number(enginePass.aiHits || 0);
  metrics.enginePassFilled = Number(enginePass.extraFilled || 0);
  metrics.unmatchedAfterEnginePass = enginePass.unmatchedAfter;
  metrics.unansweredLabels = enginePass.unansweredLabels || [];

  validationReason = await probeValidationOnTab(tabId);
  if (!validationReason) return { ok: true, metrics };
  return {
    ok: false,
    metrics,
    validationReason,
    unansweredLabels: enginePass.unansweredLabels || [],
    pauseKind: "unanswerable_required"
  };
}

/**
 * Fill the current (or given) application tab from the active person.
 */
export async function startAutofillOnTab(tabId = null, applyHint = {}) {
  return runFillStep((checkTime) => fillApplicationTab(tabId, applyHint, checkTime));
}

/** `applyHint.basicsOnly`: contact fields, history and files only (a held tab while the batch runs elsewhere). */
async function fillApplicationTab(tabId, applyHint, checkTime) {
  const basicsOnly = applyHint?.basicsOnly === true;
  const { person, applicantInfo, extras, credentials } = await getApplicantInfoForAutofill();
  const hasAnyValue = Object.values(applicantInfo).some((v) => String(v || "").trim());
  const tab = tabId
    ? await chrome.tabs.get(tabId).catch(() => null)
    : await getCurrentApplicationTab();
  const stored = await chrome.storage.local.get([
    "last_apply_csv_row",
    "last_apply_job_dir",
    "last_apply_jd_link",
    "last_jd_link"
  ]);
  const csvRow = applyHint.csvRow ?? stored.last_apply_csv_row;
  const sameRow =
    !hasCsvRow(csvRow) ||
    !hasCsvRow(stored.last_apply_csv_row) ||
    Number(stored.last_apply_csv_row) === Number(csvRow);
  const jobDir = applyHint.jobDir || (sameRow ? stored.last_apply_job_dir : "") || "";
  const jdLink =
    applyHint.jdLink ||
    (sameRow ? stored.last_apply_jd_link : "") ||
    stored.last_jd_link ||
    tab?.url ||
    "";
  const docs = await resolveUploadDocs({ csvRow, jobDir, jdLink });
  if (hasCsvRow(csvRow) && !basicsOnly) {
    await setApplyStatus(
      docsHaveFile(docs, "resume") || docsHaveFile(docs, "coverLetter")
        ? `Apply row ${Number(csvRow)}: filling — files ready: ${[docs?.resume?.fileName, docs?.coverLetter?.fileName].filter(Boolean).join(" + ")}`
        : `Apply row ${Number(csvRow)}: no matching resume/cover letter found. Generate this row first.`
    );
  }
  const hasUploadDocs = Boolean(docs?.resume?.base64 || docs?.coverLetter?.base64);
  let history = { workHistory: [], educationHistory: [] };
  try {
    history = await loadFormHistory(applicantInfo, person);
  } catch {
    history = { workHistory: [], educationHistory: [] };
  }
  const hasHistory = hasFormHistory(history.workHistory, history.educationHistory);

  if (!hasAnyValue && !hasUploadDocs && !hasHistory) {
    throw new Error(
      "Active person has no contact fields. Edit person and save name/email/phone/address."
    );
  }

  if (!tab?.id) {
    throw new Error("No active application tab. Focus the job form tab first.");
  }
  if (!/^https?:\/\//i.test(tab.url || "")) {
    throw new Error("Cannot autofill Chrome system pages. Focus the job application tab.");
  }

  await rememberApplyTab(tab.id);

  if (tab.status === "loading") {
    try {
      await waitForTabComplete(tab.id, 25000);
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* fill whatever is present */
    }
    await sleep(APPLY_SETTLE_MS);
  }

  await loadDefaultAtsPassword();


  const atsCreds = credentials || personToAtsCredentials(person);
  await ensureAutofillScript(tab.id);
  const frameResults = await limitPageFill(sendMessageToAllFrames(tab.id, {
    type: "autofill_application",
    applicantInfo,
    credentials: {
      email: atsCreds.email || applicantInfo.email || "",
      username: atsCreds.username || atsCreds.email || applicantInfo.email || "",
      password: atsCreds.password || DEFAULT_ATS_PASSWORD
    },
    workHistory: history.workHistory,
    educationHistory: history.educationHistory,
    uploadFiles: {
      resume: docs?.resume || null,
      coverLetter: docs?.coverLetter || null
    }
  }));
  checkTime();
  const result = mergeAutofillFrameResults(frameResults);
  const site = hostnameFromUrl(tab.url || "");
  const noAnswers = {
    extraFilled: 0,
    bankHits: 0,
    aiHits: 0,
    unmatchedAfter:
      (result.unmatchedQuestions?.length || 0) + (result.unmatchedChoiceQuestions?.length || 0)
  };
  const leftover = basicsOnly
    ? noAnswers
    : await fillUnmatchedAnswers(tab.id, result, extras, person.id || "", site, applicantInfo);
  const unmatchedAfterFirst =
    (result.unmatchedQuestions?.length || 0) + (result.unmatchedChoiceQuestions?.length || 0);
  checkTime();
  const second = basicsOnly
    ? noAnswers
    : await runSecondFillPass(tab.id, extras, person.id || "", site, applicantInfo);
  checkTime();
  const filledTotal = result.filledCount + leftover.extraFilled + second.extraFilled;
  const controlCount = Number(result.fillableCount || 0) || Math.max(filledTotal, 1);

  const llmForSummary = await getAutofillLlmSettings().catch(() => null);
  const attached = attachedUploadNames(result.uploaded, docs);
  const summaryPayload = {
    ok: Boolean(result.ok) || filledTotal > 0,
    tabId: tab.id,
    tabUrl: tab.url || "",
    filled: filledTotal,
    filledCount: filledTotal,
    fields: result.filled,
    uploaded: result.uploadedCount,
    uploadedCount: result.uploadedCount,
    uploadSkipped: result.uploadSkipped,
    bankHits: leftover.bankHits + second.bankHits,
    extraFilled: leftover.extraFilled + second.extraFilled,
    aiHits: (leftover.aiHits || 0) + (second.aiHits || 0),
    aiLabel: leftover.aiLabel || second.aiLabel || llmForSummary?.label || "AI",
    unmatchedQuestions: result.unmatchedQuestions,
    unmatchedChoiceQuestions: result.unmatchedChoiceQuestions,
    unmatchedAfterFirst,
    unmatchedAfterSecondPass: second.unmatchedAfter,
    unmatched: second.unmatchedAfter,
    secondPassFilled: second.extraFilled,
    fillRate:
      controlCount > 0 ? Math.round((Math.min(filledTotal, controlCount) / controlCount) * 100) : 0,
    uploadFolder: docs?.jobDir || docs?.folderName || "",
    // Only files the page actually took (Breezy has one input: never claim the cover letter).
    uploadResumeName: attached.resumeName,
    uploadCoverName: attached.coverName,
    uploadNote: attached.note,
    uploadCsvRow: hasCsvRow(csvRow) ? Number(csvRow) : ""
  };
  if (hasCsvRow(csvRow) && hasUploadDocs && !basicsOnly) {
    await setApplyStatus(
      attached.files
        ? `Apply row ${Number(csvRow)}: attached ${attached.files}${attached.note ? ` — ${attached.note}` : ""}`
        : `Apply row ${Number(csvRow)}: no file attached on this step${attached.note ? ` (${attached.note})` : ""}`
    ).catch(() => {});
  }
  summaryPayload.statusText = formatAutofillSummary(summaryPayload);
  await notifyAutofillToast(tab.id, summaryPayload);
  await scanFieldsOnTab(tab.id).catch(() => {});
  return summaryPayload;
}

/** Files this run really attached (all steps), plus a note when the cover letter had no field. */
function attachedFilesText(summary = {}, lastFill = {}) {
  const files = [summary.uploadResumeName, summary.uploadCoverName].filter(Boolean).join(" + ");
  const coverMissing = !summary.uploadCoverName && /cover letter/i.test(String(lastFill?.uploadNote || ""));
  if (!files) return "";
  return coverMissing ? `${files} (cover letter not attached — no cover-letter upload field)` : files;
}

/**
 * Multi-step apply: fill → click Next/Continue → wait → refill.
 * Stops before Submit unless autoSubmit is true on a supported in-site flow.
 * Assist mode (popup Autofill/Auto Apply / Ctrl+Shift+U) never auto-submits —
 * even on Greenhouse/Ashby/Lever — so redirects cannot flip submit on.
 */
export async function startMultiStepApplyOnTab(
  tabId = null,
  { maxSteps = 12, applyHint = {}, autoSubmit = false, assistMode = false, onProgress = null, shouldAbort = null } = {}
) {
  const tab = tabId
    ? await chrome.tabs.get(tabId).catch(() => null)
    : await getCurrentApplicationTab();
  if (!tab?.id) {
    throw new Error("No application tab found. Open the job application page first.");
  }
  if (!/^https?:\/\//i.test(tab.url || "")) {
    throw new Error("The current tab is not a web page. Open the application form, then click Apply.");
  }

  await rememberApplyTab(tab.id);
  await showAutofillPanelOnTab(tab.id, { expand: false }).catch(() => false);
  reportAutofillProgress(tab.id, onProgress, {
    phase: "start",
    progressPct: 0,
    statusText: "Starting autofill…",
    site: applySiteFromUrl(tab.url || ""),
    siteLabel: applySiteLabel(applySiteFromUrl(tab.url || "")),
    autoSubmit: Boolean(autoSubmit) && !assistMode
  });

  const unavailableAtStart = await probeTabJobUnavailable(tab.id);
  if (unavailableAtStart) {
    const early = {
      ok: true,
      steps: 0,
      filled: 0,
      filledCount: 0,
      uploaded: 0,
      uploadedCount: 0,
      bankHits: 0,
      extraFilled: 0,
      aiHits: 0,
      unmatchedAfterFirst: 0,
      unmatchedAfterSecondPass: 0,
      secondPassFilled: 0,
      fillRate: 0,
      status: unavailableAtStart.status,
      detail: unavailableAtStart.detail,
      tabId: tab.id,
      tabUrl: tab.url || "",
      autoSubmit: Boolean(autoSubmit),
      assistMode: Boolean(assistMode),
      site: applySiteFromUrl(tab.url || "")
    };
    reportTerminalAutofillProgress(tab.id, onProgress, early);
    return early;
  }

  let currentTabId = tab.id;
  const initialSite = applySiteFromUrl(tab.url || "");
  let liveSite = initialSite;
  let stepBudget = stepBudgetForSite(initialSite, maxSteps);
  // Assist mode stops before Submit unless caller passes autoSubmit with assistMode false.
  let effectiveAutoSubmit = assistMode
    ? false
    : resolveEffectiveAutoSubmit(initialSite, autoSubmit);
  let siteLabel = applySiteLabel(initialSite);
  const summary = {
    ok: true,
    steps: 0,
    filled: 0,
    filledCount: 0,
    uploaded: 0,
    uploadedCount: 0,
    bankHits: 0,
    extraFilled: 0,
    aiHits: 0,
    unmatchedAfterFirst: 0,
    unmatchedAfterSecondPass: 0,
    secondPassFilled: 0,
    fillRate: 0,
    status: "",
    detail: "",
    tabId: currentTabId,
    tabUrl: tab.url || "",
    autoSubmit: effectiveAutoSubmit,
    assistMode: Boolean(assistMode),
    site: initialSite
  };

  reportAutofillProgress(tab.id, onProgress, {
    phase: "start",
    progressPct: 0,
    statusText: effectiveAutoSubmit
      ? `Starting ${siteLabel} autofill (auto-submit on)…`
      : `Starting ${siteLabel} autofill (stops before Submit)…`,
    site: initialSite,
    siteLabel,
    autoSubmit: effectiveAutoSubmit,
    stepBudget
  });

  const { person, applicantInfo, extras } = await getApplicantInfoForAutofill();
  const metricsPersonId = person?.id || "";
  const metricsSiteHost = () => hostnameFromUrl(summary.tabUrl || "");

  let noAdvance = 0;
  let workdayStepHint = "";
  let greenhouseSubmitAt = 0;
  let triedKnownFormOpener = false;
  let triedBoardFollow = false;
  let terminalReported = false;
  // The row's own listing. On a job board, a tab that ends up on a DIFFERENT listing of that
  // board (similar-job card, redirect) must never be filled or submitted (#83, 2026-11-29).
  const expectedJobUrl = String(applyHint?.jdLink || tab.url || "").trim();

  /** True (and summary set to needs_review) when the tab left the row's listing for another one. */
  async function stopIfOnOtherListing(tabIdToCheck, knownUrl = "") {
    const url = knownUrl || (await chrome.tabs.get(tabIdToCheck).catch(() => null))?.url || "";
    if (!landedOnOtherJobListing(expectedJobUrl, url)) return false;
    summary.status = "needs_review";
    summary.detail =
      "Left the job page — landed on another listing. Nothing was filled there; open this row's job by hand.";
    summary.pauseKind = "wrong_listing";
    summary.tabId = tabIdToCheck;
    summary.tabUrl = url;
    await setApplyStatus("Apply: left the job page — landed on another listing. Stopped this row.");
    return true;
  }

  // Location reads per employer URL (at most 2: a late Greenhouse embed iframe gets a second
  // look right before the fill), only before the first fill.
  const locationReadsByUrl = new Map();
  /**
   * Job boards say "Remote", the employer page shows the real location (#82 Everway "Remote- UK",
   * #128 Instacart "Canada - Remote"; 2026-11-29). Before anything is filled on an employer page
   * (board hop, Jobgether redirect, any ATS job page): read its location line / header / text in
   * every frame; clearly non-US → row skipped like a pre-check skip (summary.precheck), nothing
   * filled. Mixed / unclear text ("US or Canada", "Remote") keeps going.
   * @returns {Promise<boolean>} true when the row was stopped
   */
  async function stopIfNonUsEmployerPage(tabIdToCheck) {
    if (assistMode) return false;
    if (summary.filled > 0 || summary.uploaded > 0) return false;
    const url = (await chrome.tabs.get(tabIdToCheck).catch(() => null))?.url || "";
    if (!url || !shouldCheckEmployerLocation(url)) return false;
    const reads = locationReadsByUrl.get(url) || 0;
    if (reads >= 2) return false;
    const frames = await sendMessageToAllFrames(tabIdToCheck, { type: "read_job_location" }).catch(() => []);
    const page = mergeJobLocationFrames(frames);
    if (!page.locations.length && !page.text.trim()) return false; // not rendered yet — retry later
    // A location line settles it; a page without one gets one more read later.
    locationReadsByUrl.set(url, page.locations.length ? 2 : reads + 1);
    const reason = nonUsEmployerPageReason(page);
    if (!reason) return false;
    const rowTag = applyHint?.csvRow != null && applyHint.csvRow !== "" ? `Row ${applyHint.csvRow}: ` : "";
    summary.status = "skipped";
    summary.detail = `${reason} — not filled`;
    summary.precheck = { code: "non_us", reason };
    summary.pauseKind = "non_us";
    summary.tabId = tabIdToCheck;
    summary.tabUrl = url;
    await setApplyStatus(`Apply: ${rowTag}non-US posting (${reason.replace(/^non-US:\s*/i, "")}) — not filled.`);
    return true;
  }

  function finishProgress() {
    if (terminalReported) return;
    if (!summary.status) return;
    terminalReported = true;
    reportTerminalAutofillProgress(currentTabId, onProgress, summary);
  }

  /**
   * SimplyHired listing (the row's own — the wrong-listing guard runs on every URL seen here):
   * click Quick Apply, pass the "Sign In or Sign Up" modal once (silent Indeed-session sign-in;
   * a real login form stops the row), click Quick Apply again. Never navigates to a stored /out
   * URL. Landing on the Indeed job page: its hosted "Apply with Indeed" link is opened once
   * (content open_indeed_smartapply); without that link the row pauses as before.
   * @returns {{handoff?: boolean, navigated?: boolean, status?: string, detail?: string,
   *   pauseKind?: string, url?: string}}
   */
  async function runSimplyHiredQuickApply(tabIdToUse) {
    let signInClicked = false;
    let indeedEntryOpened = false;
    let clicks = 0;
    for (let round = 0; round < 6; round += 1) {
      const url = (await chrome.tabs.get(tabIdToUse).catch(() => null))?.url || "";
      if (landedOnOtherJobListing(expectedJobUrl, url)) {
        return {
          status: "needs_review",
          pauseKind: "wrong_listing",
          detail:
            "Left the job page — landed on another listing. Nothing was filled there; open this row's job by hand.",
          url
        };
      }
      const where = simplyHiredHopState(url);
      if (where === "smartapply") return { handoff: true, url };
      if (where === "linkedin") {
        return {
          status: "skipped",
          detail: "SimplyHired apply link redirected to LinkedIn — LinkedIn jobs are never batch-applied.",
          url
        };
      }
      if (where === "indeed_login") {
        return {
          status: "needs_review",
          detail: "SimplyHired Quick Apply asks for an Indeed login — sign in by hand, then click Start.",
          url
        };
      }
      if (where === "indeed") {
        // Indeed job page instead of the form (#150, 2026-12-01): its hosted "Apply with Indeed"
        // link (smartapply anchor, no button role) is opened once, in this tab; the next look
        // hands over at smartapply. No such link (external apply, block page, search) → pause.
        let opened = null;
        if (!indeedEntryOpened) {
          await ensureAutofillScript(tabIdToUse);
          for (let tries = 0; tries < 3 && !opened?.clicked; tries += 1) {
            if (tries) await sleep(1500);
            opened = await sendMessageToTab(
              tabIdToUse,
              { type: "open_indeed_smartapply" },
              { attempts: 2, frameId: 0 }
            ).catch(() => null);
          }
        }
        if (!opened?.clicked) {
          return {
            status: "needs_review",
            detail: "SimplyHired Quick Apply opened an Indeed page that is not Indeed Apply — review the tab.",
            url
          };
        }
        indeedEntryOpened = true;
        await setApplyStatus("Apply: SimplyHired → Apply with Indeed…");
        const openedBy = Date.now() + 15000;
        while (Date.now() < openedBy) {
          await sleep(600);
          const live = await chrome.tabs.get(tabIdToUse).catch(() => null);
          const now = live?.pendingUrl || live?.url || "";
          if (now && now !== url) {
            await waitForTabComplete(tabIdToUse, 20000).catch(() => {});
            await sleep(1200);
            break;
          }
        }
        round -= 1; // opening the Indeed entry is not a Quick Apply round (done once)
        continue;
      }
      if (where === "other") return { navigated: true, url };
      if (where !== "simplyhired") return {};

      await ensureAutofillScript(tabIdToUse);
      const res = await sendMessageToTab(
        tabIdToUse,
        { type: "simplyhired_quick_apply", allowSignIn: !signInClicked },
        { attempts: 2, frameId: 0 }
      ).catch(() => null);
      const action = res?.action || "none";
      if (action === "login_form") {
        return {
          status: "needs_review",
          detail: "SimplyHired shows a login form — sign in by hand (credentials are never typed), then click Start.",
          url
        };
      }
      if (action === "signin_again") {
        return {
          status: "needs_review",
          detail: "SimplyHired still asks to sign in after \"Sign In or Sign Up\" — sign in by hand, then click Start.",
          url
        };
      }
      if (action === "signin") {
        signInClicked = true;
        await setApplyStatus("Apply: SimplyHired — Sign In or Sign Up (Indeed session)…");
      } else if (action === "quick_apply") {
        if (clicks >= 3) break;
        clicks += 1;
        await setApplyStatus(`Apply: SimplyHired — ${res?.text || "Quick Apply"}…`);
      } else {
        // Nothing to click (yet): the listing renders late — give it one more look.
        if (round >= 1 && !clicks && !signInClicked) return {};
        await sleep(1500);
        continue;
      }
      // Wait for the hop (same tab) or the modal to appear.
      const deadline = Date.now() + (action === "signin" ? 8000 : 12000);
      while (Date.now() < deadline) {
        await sleep(600);
        const live = await chrome.tabs.get(tabIdToUse).catch(() => null);
        const now = live?.pendingUrl || live?.url || "";
        if (now && now !== url) {
          await waitForTabComplete(tabIdToUse, 20000).catch(() => {});
          await sleep(1200);
          break;
        }
        // No navigation after ~4 s: look for the sign-in modal.
        if (action === "quick_apply" && live?.status !== "loading" && Date.now() > deadline - 8000) break;
      }
    }
    return {
      status: "needs_review",
      detail: "SimplyHired Quick Apply did not open Indeed Apply — review the tab.",
      url: (await chrome.tabs.get(tabIdToUse).catch(() => null))?.url || ""
    };
  }

  // Hosted Indeed (SmartApply): the row's resume must be the one attached before Submit.
  let indeedResumeSwapped = false;
  let indeedResumeSwapAttempted = false;
  let indeedSelectionUploadTried = false;
  let rowResumeDoc;

  async function loadRowResumeDoc() {
    if (rowResumeDoc !== undefined) return rowResumeDoc;
    const docs = await resolveUploadDocs({
      csvRow: applyHint?.csvRow,
      jobDir: applyHint?.jobDir,
      jdLink: applyHint?.jdLink || expectedJobUrl
    }).catch(() => null);
    rowResumeDoc = docs?.resume?.base64 && docs.resume.fileName ? docs.resume : null;
    return rowResumeDoc;
  }

  async function readSmartApplyResumeNames(tabIdToRead) {
    const frames = await sendMessageToAllFrames(tabIdToRead, { type: "indeed_resume_step", op: "read" });
    const names = [];
    for (const f of frames) for (const n of f?.names || []) if (!names.includes(n)) names.push(n);
    return names;
  }

  async function sendResumeStepToFrames(tabIdToUse, message) {
    const frames = await sendMessageToAllFrames(tabIdToUse, { type: "indeed_resume_step", ...message });
    return frames.find((f) => f?.clicked || f?.uploaded) || frames.find((f) => f?.kind) || null;
  }

  async function waitForTabUrlChange(tabIdToUse, fromUrl, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleep(600);
      const live = await chrome.tabs.get(tabIdToUse).catch(() => null);
      const now = live?.url || "";
      if (now && now !== fromUrl && live?.status !== "loading") {
        await sleep(1200);
        return now;
      }
    }
    return (await chrome.tabs.get(tabIdToUse).catch(() => null))?.url || fromUrl;
  }

  /**
   * Review → Edit resume → (Resume options → Upload a different file) → set the row's file →
   * Continue → Review. True only when the row's file was set on the input and the tab is back on
   * Review.
   */
  async function swapSmartApplyResume(tabIdToUse, doc) {
    let uploaded = false;
    for (let round = 0; round < 10; round += 1) {
      const url = (await chrome.tabs.get(tabIdToUse).catch(() => null))?.url || "";
      if (!isSmartApplyUrl(url)) return false;
      let kind = smartApplyResumePageKind(url);
      if (!kind) {
        const read = await sendResumeStepToFrames(tabIdToUse, { op: "read" });
        kind = read?.kind || "";
      }
      if (kind === "review") {
        if (uploaded) return true;
        await setApplyStatus("Apply: Indeed — Edit resume (attach this row's resume)…");
        const res = await sendResumeStepToFrames(tabIdToUse, { op: "open_edit" });
        if (!res?.clicked) return false;
        await waitForTabUrlChange(tabIdToUse, url);
        continue;
      }
      if (kind === "selection") {
        if (uploaded) {
          const res = await sendResumeStepToFrames(tabIdToUse, { op: "continue" });
          if (!res?.clicked) return false;
          await waitForTabUrlChange(tabIdToUse, url);
          continue;
        }
        await setApplyStatus(`Apply: Indeed — uploading ${doc.fileName}…`);
        const res = await sendResumeStepToFrames(tabIdToUse, { op: "upload", resume: doc });
        if (res?.uploaded) {
          uploaded = true;
          continue;
        }
        if (!res?.clicked) return false;
        await sleep(1200); // Resume options menu / file chooser opened
        continue;
      }
      return false;
    }
    return false;
  }

  /**
   * SmartApply resume-selection page (12-03): choose upload (Resume options → Upload a different
   * file) and set the row's resume on the file input, instead of the resume stored in the Indeed
   * account. The step loop's normal Continue click follows; the gate checks Review later.
   */
  async function uploadRowResumeOnSmartApplySelection() {
    const url = (await chrome.tabs.get(currentTabId).catch(() => null))?.url || "";
    if (!isSmartApplyUrl(url) || indeedResumeSwapped || indeedSelectionUploadTried) return false;
    let pageKind = "";
    if (!smartApplyResumePageKind(url)) {
      pageKind = (await sendResumeStepToFrames(currentTabId, { op: "read" }).catch(() => null))?.kind || "";
    }
    const needed = smartApplySelectionUploadNeeded({
      url,
      pageKind,
      swappedThisRun: indeedResumeSwapped,
      tried: indeedSelectionUploadTried
    });
    if (!needed) return false;
    indeedSelectionUploadTried = true;
    const doc = await loadRowResumeDoc();
    if (!doc) return false; // the gate before Submit reports "no resume file found"
    await setApplyStatus(`Apply: Indeed — uploading ${doc.fileName}…`);
    for (let round = 0; round < 4; round += 1) {
      const res = await sendResumeStepToFrames(currentTabId, { op: "upload", resume: doc }).catch(() => null);
      if (res?.uploaded) {
        indeedResumeSwapped = true;
        summary.uploadResumeName = doc.fileName;
        await sleep(1200);
        return true;
      }
      if (!res?.clicked) return false;
      await sleep(1200); // Resume options menu / upload area opened
    }
    return false;
  }

  /** "ok" (submit may go on) | "swapped" (re-probe Review) | "fail" (summary set, stop). */
  async function indeedResumeGate() {
    const url = (await chrome.tabs.get(currentTabId).catch(() => null))?.url || "";
    if (!isSmartApplyUrl(url)) return "ok";
    const doc = await loadRowResumeDoc();
    const reviewNames = indeedResumeSwapped ? await readSmartApplyResumeNames(currentTabId) : [];
    const decision = indeedResumeGateDecision({
      url,
      rowFileName: doc?.fileName || "",
      hasRowFile: Boolean(doc),
      swappedThisRun: indeedResumeSwapped,
      swapAttempted: indeedResumeSwapAttempted,
      reviewNames
    });
    if (decision.verdict === "ok" || decision.verdict === "skip") return "ok";
    if (decision.verdict === "swap") {
      indeedResumeSwapAttempted = true;
      if (await swapSmartApplyResume(currentTabId, doc)) {
        indeedResumeSwapped = true;
        summary.uploadResumeName = doc.fileName;
        return "swapped";
      }
      return indeedResumeGate(); // swapAttempted → unconfirmed
    }
    summary.status = "needs_review";
    summary.detail = decision.detail || "SmartApply resume not replaced. Not submitted.";
    summary.pauseKind = "resume_not_replaced";
    summary.tabId = currentTabId;
    await setApplyStatus("Apply: SmartApply resume not replaced — stopped before Submit.");
    return "fail";
  }

  function syncLiveSiteFromUrl(url) {
    const detected = applySiteFromUrl(url || "");
    if (!detected || detected === liveSite) return;
    // Upgrade Jobgether / generic → employer ATS after APPLY redirect.
    if (
      isEmployerAtsSite(detected) &&
      (liveSite === "jobgether" || liveSite === "generic" || liveSite === detected)
    ) {
      liveSite = detected;
      siteLabel = applySiteLabel(detected);
      summary.site = detected;
      if (
        !assistMode &&
        (Boolean(autoSubmit) ||
          initialSite === "jobgether" ||
          getAdapter(detected)?.alwaysAutoSubmit ||
          getAdapter(initialSite)?.alwaysAutoSubmit)
      ) {
        effectiveAutoSubmit = resolveEffectiveAutoSubmit(detected, true);
        summary.autoSubmit = effectiveAutoSubmit;
      }
      stepBudget = Math.max(stepBudget, stepBudgetForSite(detected, stepBudget));
      reportAutofillProgress(currentTabId, onProgress, {
        phase: "advance",
        site: liveSite,
        siteLabel,
        autoSubmit: effectiveAutoSubmit,
        statusText: `Switched to ${siteLabel}…`
      });
    }
  }

  /**
   * Board hop landed on an employer-ATS adapter host (Workday / Greenhouse / Lever / Ashby
   * job page): restart the normal multi-step flow on this tab, as if the row's link were that
   * URL — settle, panel, the site's own Apply entry, its adapter + unchanged submit policy
   * (#89, 2026-11-29). null → keep going in this run (generic page: fill + pause as before).
   */
  async function handOffBoardHop(boardLabel, landedUrl) {
    const handoff = boardHopHandoff(landedUrl);
    if (!handoff) return null;
    await setApplyStatus(`Apply: ${boardLabel} → ${handoff.label}…`);
    await sleep(APPLY_SETTLE_MS);
    await showAutofillPanelOnTab(currentTabId, { expand: false }).catch(() => false);
    return startMultiStepApplyOnTab(currentTabId, {
      maxSteps,
      applyHint,
      autoSubmit,
      assistMode,
      onProgress,
      shouldAbort
    });
  }

  // Himalayas signed out (2026-12-03, Q63): Apply now is only a Himalayas sign-up link. Follow
  // the employer's own route once per run: company page → website → careers → posting with the
  // row's title (himalayas-employer-route.js pickers). Never LinkedIn; any miss pauses the row
  // on the page reached with the step that failed. Not in assist mode (the user's own tab).
  let triedHimalayasRoute = false;
  function shouldTryHimalayasRoute(reason) {
    return !triedHimalayasRoute && !assistMode && isHimalayasSignInBlock(reason);
  }

  async function rowTitleForRoute() {
    try {
      const data = await chrome.storage.local.get(["job_queue", "last_job_title"]);
      const queue = Array.isArray(data.job_queue) ? data.job_queue : [];
      const n =
        applyHint?.csvRow != null && String(applyHint.csvRow).trim() !== "" ? Number(applyHint.csvRow) : NaN;
      const row = Number.isFinite(n) ? queue.find((j) => Number(j.csvRow) === n) : null;
      return String(row?.jobTitle || row?.title || data.last_job_title || "").trim();
    } catch {
      return "";
    }
  }

  async function readRouteLinks() {
    const frames = await sendMessageToAllFrames(currentTabId, { type: "list_page_links" }).catch(() => []);
    return frames.flatMap((f) => (Array.isArray(f?.links) ? f.links : []));
  }

  async function routeNavigate(url) {
    await chrome.tabs.update(currentTabId, { url });
    await waitForTabComplete(currentTabId, 30000).catch(() => {});
    await sleep(1500);
    return (await chrome.tabs.get(currentTabId).catch(() => null))?.url || url;
  }

  async function routeFail(step, ctx = {}) {
    summary.status = "needs_review";
    summary.detail = routeFailureDetail(step, ctx);
    summary.pauseKind = "himalayas_route";
    summary.tabId = currentTabId;
    summary.tabUrl = (await chrome.tabs.get(currentTabId).catch(() => null))?.url || summary.tabUrl;
    await setApplyStatus(`Apply: ${summary.detail}`);
    return summary;
  }

  /** summary (stopped, or the handed-off run's result) | null (posting open — keep looping). */
  async function runHimalayasRoute() {
    triedHimalayasRoute = true;
    const startUrl = (await chrome.tabs.get(currentTabId).catch(() => null))?.url || "";
    const title = await rowTitleForRoute();
    const companyUrl = himalayasCompanyPageUrl(startUrl);
    if (!companyUrl) return routeFail("company");
    await setApplyStatus("Apply: Himalayas signed out — following the employer's site…");
    let landed = await routeNavigate(companyUrl);
    if (!isHimalayasHost(landed)) return routeFail("load", { host: hostnameFromUrl(landed) });
    let companyLinks = [];
    for (let i = 0; i < 3 && !pickEmployerWebsiteUrl(landed, companyLinks); i += 1) {
      if (i) await sleep(1500);
      companyLinks = await readRouteLinks();
    }
    const website = pickEmployerWebsiteUrl(landed, companyLinks);
    if (!website) return routeFail("website");

    const visited = [landed];
    let target = website;
    let stage = "website";
    let hops = 0;
    for (;;) {
      const allowed = routeHopAllowed(target, hops);
      if (!allowed.ok) {
        return routeFail(allowed.why === "url" ? "load" : allowed.why, { title, host: hostnameFromUrl(landed) });
      }
      await setApplyStatus(`Apply: Himalayas → ${hostnameFromUrl(target) || "employer site"} (${stage})…`);
      const prev = landed;
      landed = await routeNavigate(target);
      hops += 1;
      visited.push(target, landed);
      if (isLinkedInHost(landed)) {
        // Redirected onto LinkedIn: never stay there.
        await routeNavigate(prev).catch(() => {});
        return routeFail("linkedin");
      }
      if (stage === "posting") break;
      // Careers lists render late (client apps, ATS iframes): a few reads until a posting shows.
      let links = [];
      let posting = null;
      for (let i = 0; i < 4; i += 1) {
        if (i) await sleep(2000);
        links = await readRouteLinks();
        posting = pickPostingUrl(landed, links, title);
        if (posting) break;
      }
      const host = hostnameFromUrl(landed);
      if (posting?.ambiguous) return routeFail("ambiguous", { title, host });
      if (posting?.url) {
        target = posting.url;
        stage = "posting";
        continue;
      }
      const careers = pickCareersUrl(landed, links, { visited });
      if (careers?.url) {
        target = careers.url;
        stage = "careers";
        continue;
      }
      return routeFail(stage === "website" ? "careers" : "posting", { title, host });
    }

    summary.tabUrl = landed;
    await rememberApplyTab(currentTabId);
    const handedOff = await handOffBoardHop("Himalayas", landed);
    if (handedOff) return handedOff;
    syncLiveSiteFromUrl(landed);
    triedKnownFormOpener = false; // the employer page may need its own fixed opener step
    return null;
  }

  try {
  for (let step = 0; step < stepBudget; step += 1) {
    if (typeof shouldAbort === "function" && shouldAbort()) {
      summary.status = "cancelled";
      summary.detail = "Autofill cancelled.";
      return summary;
    }
    const currentTab = await chrome.tabs.get(currentTabId).catch(() => null);
    if (await stopIfOnOtherListing(currentTabId, currentTab?.url || "")) return summary;
    syncLiveSiteFromUrl(currentTab?.url || "");
    if (
      initialSite === "indeed" &&
      !isUrlOnApplySite(currentTab?.url || "", "indeed")
    ) {
      summary.status = "skipped";
      summary.detail =
        "Indeed redirected to an external ATS. Automatic filling and submission stopped.";
      summary.tabId = currentTabId;
      summary.tabUrl = currentTab?.url || summary.tabUrl;
      return summary;
    }
    const stepLabel = workdayStepHint
      ? `${siteLabel} · ${workdayStepHint}`
      : siteLabel;
    await setApplyStatus(`Apply: ${stepLabel} (${step + 1}/${stepBudget}) — checking page...`);
    await ensureAutofillScript(currentTabId);
    if (await stopIfNonUsEmployerPage(currentTabId)) return summary;

    // Job boards (SkipTheDrive / SimplyHired / Built In): open the listing's employer apply
    // link directly, like Jobgether — once per run, before anything is filled on the board.
    // The employer ATS then gets its own adapter + the unchanged submit policy.
    const boardUrl = currentTab?.url || "";
    const board = !triedBoardFollow ? jobBoardFromUrl(boardUrl) : null;
    if (board) {
      triedBoardFollow = true;
      // Listings render the apply link late (Built In / SimplyHired are client-rendered).
      let pick = null;
      for (let tries = 0; tries < 3 && !pick; tries += 1) {
        if (tries) await sleep(1500);
        const listed = await sendMessageToTab(
          currentTabId,
          { type: "list_apply_anchors" },
          { attempts: 2, frameId: 0 }
        ).catch(() => null);
        pick = pickBoardApplyUrl(boardUrl, listed?.anchors || []);
      }
      if (pick?.blocked === "linkedin") {
        summary.status = "skipped";
        summary.detail = `${board.label} apply link goes to LinkedIn — LinkedIn jobs are never batch-applied.`;
        summary.tabId = currentTabId;
        return summary;
      }
      if (!pick?.url && board.id === "builtin" && (await tabWantsPhone(currentTabId))) {
        // Only the person can pass it: the background parks the site and goes on with other jobs.
        summary.status = "needs_review";
        summary.detail = PHONE_CHECK_DETAIL;
        summary.tabId = currentTabId;
        return summary;
      }
      if (!pick?.url && board.id === "jobicy") {
        summary.status = "needs_review";
        summary.detail = JOBICY_CLICK_DETAIL;
        summary.tabId = currentTabId;
        return summary;
      }
      if (!pick?.url && board.id === "simplyhired") {
        // SimplyHired Quick Apply → hosted Indeed Apply: click the live link (its /out?r= token
        // is per render), pass the sign-in modal once, then hand over to the Indeed flow.
        const hop = await runSimplyHiredQuickApply(currentTabId);
        if (hop.handoff) {
          await setApplyStatus("Apply: SimplyHired → Indeed Apply…");
          return await startMultiStepApplyOnTab(currentTabId, {
            maxSteps,
            applyHint,
            autoSubmit,
            assistMode,
            onProgress,
            shouldAbort
          });
        }
        if (hop.status) {
          summary.status = hop.status;
          summary.detail = hop.detail;
          if (hop.pauseKind) summary.pauseKind = hop.pauseKind;
          summary.tabId = currentTabId;
          summary.tabUrl = hop.url || summary.tabUrl;
          return summary;
        }
        if (hop.navigated) {
          // /out led to an employer page: an adapter ATS takes over, else fill it like any board hop.
          const handedOff = await handOffBoardHop(board.label, hop.url);
          if (handedOff) return handedOff;
          summary.tabUrl = hop.url;
          syncLiveSiteFromUrl(hop.url);
          await rememberApplyTab(currentTabId);
          step -= 1;
          continue;
        }
        // No Quick Apply on the listing: fall through to the generic probe.
      }
      if (pick?.url) {
        await setApplyStatus(`Apply: ${board.label} → ${hostnameFromUrl(pick.url) || "employer site"}…`);
        await chrome.tabs.update(currentTabId, { url: pick.url });
        await waitForTabComplete(currentTabId, 30000).catch(() => {});
        await sleep(1500);
        const landed = (await chrome.tabs.get(currentTabId).catch(() => null))?.url || pick.url;
        summary.tabUrl = landed;
        if (await stopIfOnOtherListing(currentTabId, landed)) return summary;
        if (isLinkedInUrl(landed)) {
          summary.status = "skipped";
          summary.detail = `${board.label} apply link redirected to LinkedIn — LinkedIn jobs are never batch-applied.`;
          summary.tabId = currentTabId;
          return summary;
        }
        if (jobBoardFromUrl(landed)?.id === board.id) {
          // Built In ApplyRedirect while signed out → "applyRequired" sign-up bar. Never
          // sign up / in on the job board: leave the tab for a hand-off.
          summary.status = "needs_review";
          summary.detail = `${board.label} asks to sign in / sign up before Apply — open the employer's application by hand.`;
          summary.tabId = currentTabId;
          return summary;
        }
        await rememberApplyTab(currentTabId);
        const handedOff = await handOffBoardHop(board.label, landed);
        if (handedOff) return handedOff;
        syncLiveSiteFromUrl(landed);
        step -= 1; // the hop to the employer page is not a form step
        continue;
      }
    }

    let probe = await getApplyActionFromTab(currentTabId).catch(() => ({
      best: null,
      anyForm: false,
      blockedReason: "",
      jobUnavailable: "",
      applyUrls: [],
      signature: "",
      href: ""
    }));

    if (probe.jobUnavailable) {
      summary.status = "unavailable";
      summary.detail = probe.jobUnavailable || "inactive job";
      summary.tabId = currentTabId;
      return summary;
    }

    if (probe.alreadyApplied || probe.applySuccess) {
      summary.status = "submitted";
      summary.detail =
        probe.applySuccessText ||
        (probe.alreadyApplied ? "You've already applied" : "Your application is on its way");
      summary.tabId = currentTabId;
      summary.alreadyApplied = Boolean(probe.alreadyApplied);
      return summary;
    }

    if (shouldTryHimalayasRoute(probe.blockedReason)) {
      const routed = await runHimalayasRoute();
      if (routed) return routed;
      step -= 1; // the route to the employer posting is not a form step
      continue;
    }
    if (probe.blockedReason) {
      summary.status = "needs_review";
      summary.detail = probe.blockedReason;
      if (/^CAPTCHA \/ bot protection\b/.test(probe.blockedReason)) summary.pauseKind = "captcha";
      summary.tabId = currentTabId;
      return summary;
    }
    if (probe.emailVerification && effectiveAutoSubmit && liveSite === "greenhouse") {
      const otp = await completeGreenhouseEmailVerification(currentTabId, {
        afterEpochMs: greenhouseSubmitAt || Date.now() - 120_000
      });
      if (otp.ok) {
        summary.status = "submitted";
        summary.detail = otp.detail || "Your application has been received";
        summary.tabId = currentTabId;
        return summary;
      }
      summary.status = "needs_review";
      summary.detail = otp.detail || "Greenhouse security code verification failed.";
      summary.tabId = currentTabId;
      return summary;
    }
    if (probe.blockedReason) {
      summary.status = "needs_review";
      summary.detail = probe.blockedReason;
      summary.tabId = currentTabId;
      return summary;
    }

    if (probe.workdayWizard) {
      workdayStepHint = probe.workdayWizard.current || workdayStepHint;
      // Cap the loop to what this employer actually shows (+ room for account/auth).
      const detected = Number(probe.workdayWizard.stepCount || 0);
      if (detected > 0) {
        const adaptive = Math.min(22, Math.max(detected + 5, 8));
        if (adaptive < stepBudget) stepBudget = adaptive;
      }
    }

    if (!probe.anyForm && (!probe.best || probe.best.action.type === "entry")) {
      const live = await chrome.tabs.get(currentTabId).catch(() => null);
      const prevUrl = live?.url || "";
      const prevSig = probe.signature || "";
      let alreadyOpen = false;
      let followExternal = initialSite === "jobgether" || liveSite === "jobgether";
      let followUrl = "";

      if (probe.best?.action?.type === "entry") {
        const entryClick = await sendMessageToTab(
          currentTabId,
          { type: "click_apply_action", preferredType: "entry", autoSubmit: false },
          { attempts: 2, frameId: probe.best.frameId }
        ).catch(() => null);
        followExternal = followExternal || Boolean(entryClick?.followExternal);
        followUrl = String(entryClick?.externalUrl || "").trim();
        if (entryClick?.externalRedirect && !followExternal) {
          summary.status = "skipped";
          summary.detail =
            "Indeed uses an external ATS for this job. Automatic application was not started.";
          summary.tabId = currentTabId;
          return summary;
        }
      } else {
        const entry = await sendMessageToTab(
          currentTabId,
          { type: "click_easy_apply_entry" },
          { attempts: 2 }
        ).catch(() => null);
        alreadyOpen = Boolean(entry?.alreadyOpen);
        followExternal = followExternal || Boolean(entry?.followExternal);
        followUrl = String(entry?.externalUrl || "").trim();
        if (entry?.externalRedirect && !followExternal) {
          summary.status = "skipped";
          summary.detail =
            "Indeed uses an external ATS for this job. Automatic application was not started.";
          summary.tabId = currentTabId;
          return summary;
        }
        if (!entry?.clicked && !alreadyOpen && probe.applyUrls?.length) {
          const nextUrl =
            probe.applyUrls
              .map((url) => String(url || "").trim())
              .find((url) => {
                if (!url) return false;
                if (initialSite === "indeed") return isUrlOnApplySite(url, "indeed");
                if (initialSite === "jobgether" || liveSite === "jobgether") {
                  return isEmployerAtsSite(applySiteFromUrl(url));
                }
                return true;
              }) ||
            (initialSite === "jobgether" || liveSite === "jobgether"
              ? ""
              : probe.applyUrls.map((u) => String(u || "").trim()).find(Boolean)) ||
            "";
          if (initialSite === "indeed" && !nextUrl) {
            summary.status = "skipped";
            summary.detail =
              "Indeed uses an external ATS for this job. Automatic application was not started.";
            summary.tabId = currentTabId;
            return summary;
          }
          if (nextUrl) {
            followUrl = nextUrl;
            await chrome.tabs.update(currentTabId, { url: nextUrl });
            await waitForTabComplete(currentTabId, 30000).catch(() => {});
            syncLiveSiteFromUrl(nextUrl);
          }
        } else if (!entry?.clicked && !alreadyOpen && probe.blockedReason) {
          summary.status = "needs_review";
          summary.detail = probe.blockedReason;
          summary.tabId = currentTabId;
          return summary;
        }
      }

      // Jobgether hands back the employer URL without clicking APPLY (clicking shows its
      // sign-up wall when signed out). Open it directly, whatever the ATS; sites without an
      // adapter then fill and pause for a hand-off as usual.
      let directFollowed = false;
      if (followExternal && followUrl && !isUrlOnApplySite(followUrl, "jobgether")) {
        await setApplyStatus(`Apply: job board → ${hostnameFromUrl(followUrl) || "employer site"}…`);
        await chrome.tabs.update(currentTabId, { url: followUrl });
        await waitForTabComplete(currentTabId, 30000).catch(() => {});
        await sleep(1500);
        syncLiveSiteFromUrl(followUrl);
        await rememberApplyTab(currentTabId);
        probe = await getApplyActionFromTab(currentTabId).catch(() => probe);
        directFollowed = true;
        if (await stopIfNonUsEmployerPage(currentTabId)) return summary;

        // The employer link is usually the ATS job page, not the form (Cencora / Veradigm
        // Workday, rows 92/95/96/97 on 2026-11-21 paused "No application form found"). Press
        // that page's own Apply entry once — the same entry click a direct ATS row gets — then
        // re-probe. Entry clicks never submit; the usual form / pause logic runs after it.
        const onJobPage =
          !probe.applySuccess &&
          !probe.jobUnavailable &&
          !probe.anyForm &&
          !(probe.best && probe.best.action?.type !== "entry");
        if (onJobPage) {
          const jobPageUrl = (await chrome.tabs.get(currentTabId).catch(() => null))?.url || followUrl;
          const jobPageSig = probe.signature || "";
          await setApplyStatus(
            `Apply: ${hostnameFromUrl(jobPageUrl) || "employer site"} — opening the application from the job page…`
          );
          const employerEntry = await sendMessageToTab(
            currentTabId,
            { type: "click_easy_apply_entry" },
            { attempts: 2 }
          ).catch(() => null);
          if (employerEntry?.clicked) {
            const advanced = await waitForApplyAdvance(currentTabId, jobPageSig, jobPageUrl, 20000);
            currentTabId = advanced.tabId || currentTabId;
            await rememberApplyTab(currentTabId);
            const afterUrl = (await chrome.tabs.get(currentTabId).catch(() => null))?.url || "";
            syncLiveSiteFromUrl(afterUrl);
            if (advanced.applySuccess) {
              summary.status = "submitted";
              summary.detail = advanced.applySuccessText || "Your application is on its way";
              summary.tabId = currentTabId;
              return summary;
            }
            probe = await getApplyActionFromTab(currentTabId).catch(() => probe);
          }
        }
      }

      if (alreadyOpen) {
        probe = await getApplyActionFromTab(currentTabId).catch(() => probe);
        if (probe.applySuccess) {
          summary.status = "submitted";
          summary.detail = probe.applySuccessText || "Your application is on its way";
          summary.tabId = currentTabId;
          return summary;
        }
      }
      if (
        !directFollowed &&
        (!alreadyOpen || (!probe.anyForm && !(probe.best && probe.best.action.type !== "entry")))
      ) {
        if (followExternal) {
          await setApplyStatus(
            `Apply: Jobgether — waiting for Workday / Greenhouse…`
          );
        }
        const advanced = await waitForApplyAdvance(
          currentTabId,
          prevSig,
          prevUrl,
          followExternal ? 20000 : 12000
        );
        // Jobgether intentionally follows off-site ATS — adopt that tab instead of skipping.
        if (advanced.reason === "external_redirect" && !followExternal) {
          summary.status = "skipped";
          summary.detail =
            "Indeed redirected to an external ATS. Automatic application was stopped.";
          summary.tabId = advanced.tabId || currentTabId;
          return summary;
        }
        if (
          followExternal &&
          !advanced.advanced &&
          followUrl &&
          isEmployerAtsSite(applySiteFromUrl(followUrl))
        ) {
          await chrome.tabs.update(currentTabId, { url: followUrl });
          await waitForTabComplete(currentTabId, 30000).catch(() => {});
          syncLiveSiteFromUrl(followUrl);
        } else {
          currentTabId = advanced.tabId || currentTabId;
        }
        await rememberApplyTab(currentTabId);
        const afterUrl = (await chrome.tabs.get(currentTabId).catch(() => null))?.url || "";
        syncLiveSiteFromUrl(afterUrl);
        if (advanced.applySuccess) {
          summary.status = "submitted";
          summary.detail = advanced.applySuccessText || "Your application is on its way";
          summary.tabId = currentTabId;
          return summary;
        }
        probe = await getApplyActionFromTab(currentTabId).catch(() => probe);
      }

      if (probe.applySuccess) {
        summary.status = "submitted";
        summary.detail = probe.applySuccessText || "Your application is on its way";
        summary.tabId = currentTabId;
        return summary;
      }

      // Known job pages whose form needs one fixed step (Workable …/apply/, Zoho Recruit
      // "I'm interested", Himalayas "I'm ready to apply") — try it once per run, then re-probe.
      if (
        !triedKnownFormOpener &&
        !probe.blockedReason &&
        !probe.jobUnavailable &&
        !probe.anyForm &&
        !(probe.best && probe.best.action.type !== "entry")
      ) {
        triedKnownFormOpener = true;
        const openerUrl = (await chrome.tabs.get(currentTabId).catch(() => null))?.url || "";
        const openerSig = probe.signature || "";
        const opened = await sendMessageToTab(
          currentTabId,
          { type: "open_known_application_form" },
          { attempts: 1, frameId: 0 }
        ).catch(() => null);
        if (opened?.opened) {
          await setApplyStatus(
            `Apply: ${hostnameFromUrl(openerUrl) || "job page"} — opening the application form (${opened.text || "apply"})…`
          );
          const advanced = await waitForApplyAdvance(currentTabId, openerSig, openerUrl, 20000);
          currentTabId = advanced.tabId || currentTabId;
          await waitForTabComplete(currentTabId, 30000).catch(() => {});
          await rememberApplyTab(currentTabId);
          syncLiveSiteFromUrl((await chrome.tabs.get(currentTabId).catch(() => null))?.url || "");
          if (advanced.applySuccess) {
            summary.status = "submitted";
            summary.detail = advanced.applySuccessText || "Your application is on its way";
            summary.tabId = currentTabId;
            return summary;
          }
          probe = await getApplyActionFromTab(currentTabId).catch(() => probe);
        } else if (opened?.blockedReason) {
          // e.g. Himalayas signed out: Apply now is only a sign-up link (2026-12-03).
          probe = { ...probe, blockedReason: String(opened.blockedReason) };
          if (shouldTryHimalayasRoute(probe.blockedReason)) {
            const routed = await runHimalayasRoute();
            if (routed) return routed;
            step -= 1; // the route to the employer posting is not a form step
            continue;
          }
        }
      }

      if (!probe.anyForm && !(probe.best && probe.best.action.type !== "entry")) {
        summary.status = "needs_review";
        summary.detail =
          probe.blockedReason ||
          "No application form found on this page. Open the apply form, then click Autofill this page.";
        summary.tabId = currentTabId;
        return summary;
      }
    }

    if (await stopIfNonUsEmployerPage(currentTabId)) return summary;
    const fillStepLabel = workdayStepHint
      ? `${siteLabel} · ${workdayStepHint}`
      : siteLabel;
    reportAutofillProgress(currentTabId, onProgress, {
      phase: "step",
      step: step + 1,
      stepBudget,
      stepLabel: workdayStepHint || fillStepLabel,
      site: liveSite,
      siteLabel,
      autoSubmit: effectiveAutoSubmit,
      progressPct: Math.min(95, Math.round(((step + 0.35) / Math.max(1, stepBudget)) * 100)),
      statusText: `Step ${step + 1}/${stepBudget} — filling…`
    });
    await setApplyStatus(`Apply: ${fillStepLabel} (${step + 1}/${stepBudget}) — filling form...`);
    let fillRes;
    try {
      fillRes = await startAutofillOnTab(currentTabId, applyHint);
    } catch (err) {
      if (!applyStallToSummary(summary, err, currentTabId)) throw err;
      return summary;
    }
    summary.filled += Number(fillRes?.filledCount || 0);
    summary.filledCount = summary.filled;
    summary.uploaded += Number(fillRes?.uploadedCount || 0);
    summary.uploadedCount = summary.uploaded;
    summary.bankHits += Number(fillRes?.bankHits || 0);
    summary.extraFilled += Number(fillRes?.extraFilled || 0);
    summary.aiHits += Number(fillRes?.aiHits || 0);
    summary.unmatchedAfterFirst += Number(fillRes?.unmatchedAfterFirst || 0);
    summary.unmatchedAfterSecondPass = Number(
      fillRes?.unmatchedAfterSecondPass ?? summary.unmatchedAfterSecondPass ?? 0
    );
    summary.secondPassFilled += Number(fillRes?.secondPassFilled || 0);
    if (Number(fillRes?.fillRate || 0) > 0) {
      summary.fillRate = Math.max(Number(summary.fillRate || 0), Number(fillRes.fillRate));
    }
    summary.uploadResumeName = fillRes?.uploadResumeName || summary.uploadResumeName || "";
    summary.uploadCoverName = fillRes?.uploadCoverName || summary.uploadCoverName || "";
    // Cover-letter upload fields left empty (no cover PDF built) — resume-only runs report a
    // blocked Submit as "Cover letter required but none built" (resume-only-apply.js).
    const coverSkips = skippedCoverFields(fillRes?.uploadSkipped);
    if (coverSkips.length) {
      summary.coverFieldsSkipped = [
        ...(summary.coverFieldsSkipped || []),
        ...coverSkips.map((f) => ({ label: String(f.label || "").slice(0, 80), required: Boolean(f.required) }))
      ].slice(0, 6);
    }
    summary.uploadFolder = fillRes?.uploadFolder || summary.uploadFolder || "";
    summary.steps = step + 1;
    summary.tabId = currentTabId;
    summary.tabUrl = (await chrome.tabs.get(currentTabId).catch(() => null))?.url || summary.tabUrl;
    if (isSmartApplyUrl(summary.tabUrl) && !indeedResumeSwapped && !indeedSelectionUploadTried) {
      await uploadRowResumeOnSmartApplySelection().catch(() => false);
    }

    reportAutofillProgress(currentTabId, onProgress, {
      phase: "filled",
      step: step + 1,
      stepBudget,
      filledCount: summary.filled,
      bankHits: summary.bankHits,
      aiHits: summary.aiHits,
      site: liveSite,
      siteLabel,
      autoSubmit: effectiveAutoSubmit,
      progressPct: Math.min(95, Math.round(((step + 0.85) / Math.max(1, stepBudget)) * 100)),
      statusText: formatAutofillSummary({
        filledCount: fillRes?.filledCount,
        bankHits: fillRes?.bankHits,
        aiHits: fillRes?.aiHits,
        unmatchedAfterSecondPass: fillRes?.unmatchedAfterSecondPass
      })
    });

    probe = await getApplyActionFromTab(currentTabId).catch(() => ({ best: null, anyForm: false }));
    if (probe.workdayWizard?.current) {
      workdayStepHint = probe.workdayWizard.current;
    }

    if (probe.applySuccess) {
      summary.status = "submitted";
      summary.detail = probe.applySuccessText || "Your application is on its way";
      summary.tabId = currentTabId;
      return summary;
    }

    // Workday Review (including short wizards) paints Submit after fill — wait briefly.
    if (
      (!probe.best || (probe.workdayWizard?.isReview && probe.best.action?.type !== "submit")) &&
      probe.anyForm
    ) {
      for (let retry = 0; retry < 8 && !(probe.best?.action?.type === "submit"); retry += 1) {
        await sleep(450 + retry * 100);
        probe = await getApplyActionFromTab(currentTabId).catch(() => probe);
        if (probe.workdayWizard?.current) workdayStepHint = probe.workdayWizard.current;
        if (probe.applySuccess) {
          summary.status = "submitted";
          summary.detail = probe.applySuccessText || "Your application is on its way";
          summary.tabId = currentTabId;
          return summary;
        }
        if (probe.best && !probe.workdayWizard?.isReview) break;
      }
    }

    // Dice review step paints sticky footer Submit slightly after fill completes.
    if (!probe.best && probe.anyForm) {
      for (let retry = 0; retry < 8 && !probe.best; retry += 1) {
        await sleep(450 + retry * 100);
        probe = await getApplyActionFromTab(currentTabId).catch(() => probe);
        if (probe.applySuccess) {
          summary.status = "submitted";
          summary.detail = probe.applySuccessText || "Your application is on its way";
          summary.tabId = currentTabId;
          return summary;
        }
      }
    }

    if (!probe.best) {
      summary.status = probe.anyForm ? "ready_for_review" : "needs_review";
      const files = attachedFilesText(summary, fillRes);
      summary.detail = probe.anyForm
        ? (summary.uploaded
            ? `Uploaded ${files || `${summary.uploaded} file(s)`}. No Next/Submit button detected — please review and submit.`
            : "Filled the form. No Next/Submit button detected — please review and submit.")
        : "No application form or action button found on this page.";
      return summary;
    }

    if (probe.best.action.type === "submit") {
      if (effectiveAutoSubmit) {
        const resumeGate = await indeedResumeGate();
        if (resumeGate === "fail") return summary;
        if (resumeGate === "swapped") continue; // re-probe Review with the row's resume
        const gate = await ensureRequiredFieldsBeforeSubmit(
          currentTabId,
          extras,
          metricsPersonId,
          metricsSiteHost() || liveSite,
          applicantInfo,
          summary
        );
        if (!gate.ok) {
          summary.status = "needs_review";
          summary.detail =
            gate.validationReason ||
            probe.blockedReason ||
            probe.validationReason ||
            "A required answer needs review.";
          summary.pauseKind = gate.pauseKind || "unanswerable_required";
          summary.unansweredLabels = gate.unansweredLabels || [];
          summary.tabId = currentTabId;
          return summary;
        }
        probe = await getApplyActionFromTab(currentTabId).catch(() => probe);
        if (probe.blockedReason) {
          summary.status = "needs_review";
          summary.detail = probe.blockedReason;
          summary.tabId = currentTabId;
          return summary;
        }
        await setApplyStatus(`Apply: submitting (${probe.best.action.text || "Submit"})...`);
        const live = await chrome.tabs.get(currentTabId).catch(() => null);
        const prevUrl = live?.url || "";
        const prevSig = probe.signature || "";
        const clickRes = await sendMessageToTab(
          currentTabId,
          { type: "click_apply_action", preferredType: "submit", autoSubmit: true },
          { attempts: 2, frameId: probe.best.frameId }
        ).catch((err) => ({ ok: false, error: String(err?.message || err) }));
        if (stopOnEeoSelfIdBlock(summary, clickRes, currentTabId)) return summary;

        if (clickRes?.externalRedirect) {
          summary.status = "skipped";
          summary.detail =
            "Submission would leave Indeed for an external ATS, so it was not clicked.";
          summary.tabId = currentTabId;
          return summary;
        }
        if (clickRes?.clicked || clickRes?.submitted) {
          greenhouseSubmitAt = Date.now();
          const confirmed = await waitForApplySuccess(currentTabId, liveSite, 20000);
          if (confirmed.ok) {
            summary.status = "submitted";
            summary.detail = confirmed.text || "Your application is on its way";
            summary.tabId = currentTabId;
            return summary;
          }
          if (confirmed.reason === "email_verification" && liveSite === "greenhouse") {
            const otp = await completeGreenhouseEmailVerification(currentTabId, {
              afterEpochMs: greenhouseSubmitAt
            });
            if (otp.ok) {
              summary.status = "submitted";
              summary.detail = otp.detail || "Your application has been received";
              summary.tabId = currentTabId;
              return summary;
            }
            summary.status = "needs_review";
            summary.detail = otp.detail || "Greenhouse security code verification failed.";
            summary.tabId = currentTabId;
            return summary;
          }
          if (confirmed.reason === "external_redirect") {
            summary.status = "skipped";
            summary.detail =
              "Indeed redirected to an external ATS after the click. Submission was not confirmed.";
            summary.tabId = currentTabId;
            return summary;
          }
          const advanced = await waitForApplyAdvance(currentTabId, prevSig, prevUrl, 8000).catch(() => null);
          if (advanced?.applySuccess) {
            summary.status = "submitted";
            summary.detail = advanced.applySuccessText || "Your application is on its way";
            summary.tabId = advanced.tabId || currentTabId;
            return summary;
          }
          if (advanced?.emailVerification && liveSite === "greenhouse") {
            const otp = await completeGreenhouseEmailVerification(currentTabId, {
              afterEpochMs: greenhouseSubmitAt
            });
            if (otp.ok) {
              summary.status = "submitted";
              summary.detail = otp.detail || "Your application has been received";
              summary.tabId = currentTabId;
              return summary;
            }
            summary.status = "needs_review";
            summary.detail = otp.detail || "Greenhouse security code verification failed.";
            summary.tabId = currentTabId;
            return summary;
          }
          if (advanced?.reason === "external_redirect") {
            summary.status = "skipped";
            summary.detail =
              "Indeed redirected to an external ATS after the click. Submission was not confirmed.";
            summary.tabId = advanced.tabId || currentTabId;
            return summary;
          }
          summary.status = "needs_review";
          summary.detail =
            `Submit was clicked but the ${siteLabel} success screen was not detected. Confirm in the tab, then click Start.`;
          summary.tabId = currentTabId;
          return summary;
        }
        if (await markIfAlreadyAppliedAfterSubmit(currentTabId, summary)) return summary;
        summary.status = "needs_review";
        summary.detail =
          clickRes?.error ||
          clickRes?.validationReason ||
          clickRes?.blockedReason ||
          "Reached Submit but could not click it (a required field or CAPTCHA likely needs your input).";
        summary.tabId = currentTabId;
        return summary;
      }
      summary.status = "ready_for_review";
      const files = attachedFilesText(summary, fillRes);
      summary.detail = files
        ? `Uploaded ${files}. Reached Submit (${probe.best.action.text || "Submit"}). Stopped so you can review.`
        : `Reached Submit (${probe.best.action.text || "Submit"}). Stopped so you can review.`;
      return summary;
    }

    const live = await chrome.tabs.get(currentTabId).catch(() => null);
    const prevUrl = live?.url || "";
    const prevSig = probe.signature || "";
    const actionType = probe.best.action.type;

    // Empty optional Workday pages (no fields): advance quickly instead of over-filling.
    if (
      liveSite === "workday" &&
      actionType === "next" &&
      Number(probe.fillableCount || 0) === 0 &&
      Number(fillRes?.filledCount || 0) === 0
    ) {
      await setApplyStatus(
        `Apply: ${siteLabel}${workdayStepHint ? ` · ${workdayStepHint}` : ""} — empty step, continuing…`
      );
    }

    await setApplyStatus(`Apply: clicking ${probe.best.action.text || actionType}...`);
    reportAutofillProgress(currentTabId, onProgress, {
      phase: "advance",
      action: probe.best.action.type,
      statusText: `Clicking ${probe.best.action.text || actionType}…`
    });
    const clickRes = await sendMessageToTab(
      currentTabId,
      { type: "click_apply_action", preferredType: actionType, autoSubmit: false },
      { attempts: 2, frameId: probe.best.frameId }
    ).catch((err) => ({ ok: false, error: String(err?.message || err) }));
    if (stopOnEeoSelfIdBlock(summary, clickRes, currentTabId)) return summary;

    if (clickRes?.isSubmit) {
      if (effectiveAutoSubmit) {
        const resumeGate = await indeedResumeGate();
        if (resumeGate === "fail") return summary;
        if (resumeGate === "swapped") continue;
        await setApplyStatus("Apply: submitting...");
        const submitRes = await sendMessageToTab(
          currentTabId,
          { type: "click_apply_action", preferredType: "submit", autoSubmit: true },
          { attempts: 2, frameId: probe.best.frameId }
        ).catch((err) => ({ ok: false, error: String(err?.message || err) }));
        if (stopOnEeoSelfIdBlock(summary, submitRes, currentTabId)) return summary;
        if (submitRes?.externalRedirect) {
          summary.status = "skipped";
          summary.detail =
            "Submission would leave Indeed for an external ATS, so it was not clicked.";
          summary.tabId = currentTabId;
          return summary;
        }
        if (submitRes?.clicked || submitRes?.submitted) {
          greenhouseSubmitAt = Date.now();
          const confirmed = await waitForApplySuccess(currentTabId, liveSite, 20000);
          if (confirmed.ok) {
            summary.status = "submitted";
            summary.detail = confirmed.text || "Your application is on its way";
            summary.tabId = currentTabId;
            return summary;
          }
          if (confirmed.reason === "email_verification" && liveSite === "greenhouse") {
            const otp = await completeGreenhouseEmailVerification(currentTabId, {
              afterEpochMs: greenhouseSubmitAt
            });
            if (otp.ok) {
              summary.status = "submitted";
              summary.detail = otp.detail || "Your application has been received";
              summary.tabId = currentTabId;
              return summary;
            }
            summary.status = "needs_review";
            summary.detail = otp.detail || "Greenhouse security code verification failed.";
            summary.tabId = currentTabId;
            return summary;
          }
          if (confirmed.reason === "external_redirect") {
            summary.status = "skipped";
            summary.detail =
              "Indeed redirected to an external ATS after the click. Submission was not confirmed.";
            summary.tabId = currentTabId;
            return summary;
          }
          const advanced = await waitForApplyAdvance(currentTabId, prevSig, prevUrl, 8000).catch(() => null);
          if (advanced?.applySuccess) {
            summary.status = "submitted";
            summary.detail = advanced.applySuccessText || "Your application is on its way";
            summary.tabId = advanced.tabId || currentTabId;
            return summary;
          }
          if (advanced?.emailVerification && liveSite === "greenhouse") {
            const otp = await completeGreenhouseEmailVerification(currentTabId, {
              afterEpochMs: greenhouseSubmitAt
            });
            if (otp.ok) {
              summary.status = "submitted";
              summary.detail = otp.detail || "Your application has been received";
              summary.tabId = currentTabId;
              return summary;
            }
            summary.status = "needs_review";
            summary.detail = otp.detail || "Greenhouse security code verification failed.";
            summary.tabId = currentTabId;
            return summary;
          }
          if (advanced?.reason === "external_redirect") {
            summary.status = "skipped";
            summary.detail =
              "Indeed redirected to an external ATS after the click. Submission was not confirmed.";
            summary.tabId = advanced.tabId || currentTabId;
            return summary;
          }
          summary.status = "needs_review";
          summary.detail =
            `Submit was clicked but the ${siteLabel} success screen was not detected. Confirm in the tab, then click Start.`;
          return summary;
        }
        if (await markIfAlreadyAppliedAfterSubmit(currentTabId, summary)) return summary;
        summary.status = "needs_review";
        summary.detail =
          submitRes?.error ||
          submitRes?.validationReason ||
          submitRes?.blockedReason ||
          "Reached Submit but could not click it (a required field or CAPTCHA likely needs your input).";
        return summary;
      }
      summary.status = "ready_for_review";
      summary.detail = "Reached the final Submit step. Stopped so you can review and submit.";
      return summary;
    }

    const advanced = await waitForApplyAdvance(currentTabId, prevSig, prevUrl, 15000);
    if (advanced.reason === "external_redirect") {
      summary.status = "skipped";
      summary.detail =
        "Indeed redirected to an external ATS. Automatic application was stopped.";
      summary.tabId = advanced.tabId || currentTabId;
      return summary;
    }
    currentTabId = advanced.tabId;
    await rememberApplyTab(currentTabId);
    summary.tabId = currentTabId;
    // Before anything is filled on the new page (third pass below), make sure the click did
    // not open another job's listing.
    if (await stopIfOnOtherListing(currentTabId)) return summary;

    if (advanced.applySuccess) {
      summary.status = "submitted";
      summary.detail = advanced.applySuccessText || "Your application is on its way";
      return summary;
    }
    if (advanced.emailVerification && effectiveAutoSubmit && liveSite === "greenhouse") {
      greenhouseSubmitAt = greenhouseSubmitAt || Date.now();
      const otp = await completeGreenhouseEmailVerification(currentTabId, {
        afterEpochMs: greenhouseSubmitAt
      });
      if (otp.ok) {
        summary.status = "submitted";
        summary.detail = otp.detail || "Your application has been received";
        summary.tabId = currentTabId;
        return summary;
      }
      summary.status = "needs_review";
      summary.detail = otp.detail || "Greenhouse security code verification failed.";
      summary.tabId = currentTabId;
      return summary;
    }

    if (advanced.advanced) {
      noAdvance = 0;
      const thirdPass = await runSecondFillPass(
        currentTabId,
        extras,
        metricsPersonId,
        metricsSiteHost() || liveSite,
        applicantInfo
      );
      summary.filled += Number(thirdPass.extraFilled || 0);
      summary.filledCount = summary.filled;
      summary.bankHits += Number(thirdPass.bankHits || 0);
      summary.extraFilled += Number(thirdPass.extraFilled || 0);
      summary.aiHits += Number(thirdPass.aiHits || 0);
      summary.unmatchedAfterSecondPass = Number(thirdPass.unmatchedAfter ?? summary.unmatchedAfterSecondPass);
      summary.secondPassFilled += Number(thirdPass.extraFilled || 0);
      await notifyAutofillToast(currentTabId, {
        filledCount: summary.filled,
        bankHits: summary.bankHits,
        aiHits: summary.aiHits,
        unmatchedAfterSecondPass: summary.unmatchedAfterSecondPass,
        text: `Step ${step + 1}/${stepBudget} — ${formatAutofillSummary(summary)}`
      });
    } else {
      noAdvance += 1;
      if (noAdvance >= 2) {
        // Still on the wizard with Submit visible — try final submit once before pausing.
        if (effectiveAutoSubmit) {
          const lastProbe = await getApplyActionFromTab(currentTabId).catch(() => null);
          if (lastProbe?.best?.action?.type === "submit") {
            const resumeGate = await indeedResumeGate();
            if (resumeGate === "fail") return summary;
            if (resumeGate === "swapped") {
              noAdvance = 0;
              continue;
            }
            const gate = await ensureRequiredFieldsBeforeSubmit(
              currentTabId,
              extras,
              metricsPersonId,
              metricsSiteHost() || liveSite,
              applicantInfo,
              summary
            );
            if (!gate.ok) {
              summary.status = "needs_review";
              summary.detail =
                gate.validationReason ||
                lastProbe.blockedReason ||
                lastProbe.validationReason ||
                "A required answer needs review.";
              summary.pauseKind = gate.pauseKind || "unanswerable_required";
              summary.unansweredLabels = gate.unansweredLabels || [];
              return summary;
            }
            if (lastProbe.blockedReason) {
              summary.status = "needs_review";
              summary.detail = lastProbe.blockedReason;
              return summary;
            }
            await setApplyStatus(
              `Apply: retrying Submit (${lastProbe.best.action.text || "Submit"})...`
            );
            const submitRes = await sendMessageToTab(
              currentTabId,
              { type: "click_apply_action", preferredType: "submit", autoSubmit: true },
              { attempts: 2, frameId: lastProbe.best.frameId }
            ).catch((err) => ({ ok: false, error: String(err?.message || err) }));
            if (stopOnEeoSelfIdBlock(summary, submitRes, currentTabId)) return summary;
            if (submitRes?.clicked || submitRes?.submitted) {
              greenhouseSubmitAt = Date.now();
              const confirmed = await waitForApplySuccess(currentTabId, liveSite, 20000);
              if (confirmed.ok) {
                summary.status = "submitted";
                summary.detail = confirmed.text || "Your application is on its way";
                summary.tabId = currentTabId;
                return summary;
              }
              if (confirmed.reason === "email_verification" && liveSite === "greenhouse") {
                const otp = await completeGreenhouseEmailVerification(currentTabId, {
                  afterEpochMs: greenhouseSubmitAt
                });
                if (otp.ok) {
                  summary.status = "submitted";
                  summary.detail = otp.detail || "Your application has been received";
                  summary.tabId = currentTabId;
                  return summary;
                }
                summary.status = "needs_review";
                summary.detail = otp.detail || "Greenhouse security code verification failed.";
                summary.tabId = currentTabId;
                return summary;
              }
              if (confirmed.reason === "external_redirect") {
                summary.status = "skipped";
                summary.detail =
                  "Indeed redirected to an external ATS after the click. Submission was not confirmed.";
                summary.tabId = currentTabId;
                return summary;
              }
            }
          }
        }
        // Required blanks often block Next — try bank + Codex/AI-tab once before pausing.
        const stuckProbe = await getApplyActionFromTab(currentTabId).catch(() => null);
        if (stuckProbe?.validationReason || stuckProbe?.anyForm) {
          const gate = await ensureRequiredFieldsBeforeSubmit(
            currentTabId,
            extras,
            metricsPersonId,
            metricsSiteHost() || liveSite,
            applicantInfo,
            summary
          );
          if (gate.ok) {
            noAdvance = 0;
            continue;
          }
          summary.status = "needs_review";
          summary.detail =
            gate.validationReason ||
            stuckProbe.validationReason ||
            stuckProbe.blockedReason ||
            "Could not advance past this step (a required field or CAPTCHA likely needs your input).";
          summary.pauseKind = gate.pauseKind || "unanswerable_required";
          summary.unansweredLabels = gate.unansweredLabels || [];
          return summary;
        }
        summary.status = "needs_review";
        summary.detail =
          stuckProbe?.blockedReason ||
          "Could not advance past this step (a required field or CAPTCHA likely needs your input).";
        return summary;
      }
    }
  }

  summary.status = "ready_for_review";
  summary.detail = "Reached the step limit; please review the remaining steps.";
  return summary;
  } finally {
    finishProgress();
  }
}


function diceJobIdFromUrl(url) {
  const match = String(url || "").match(
    /dice\.com\/(?:job-detail|job-applications)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
  );
  return match ? match[1] : "";
}

function diceWizardUrl(jobId) {
  return jobId ? `https://www.dice.com/job-applications/${jobId}/wizard` : "";
}

async function findExistingDiceApplyTab(jdLink, isFree = () => true) {
  const id = diceJobIdFromUrl(jdLink);
  if (!id) return null;
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: ["https://www.dice.com/*", "https://*.dice.com/*"] });
  } catch {
    tabs = await chrome.tabs.query({});
  }
  tabs = tabs.filter(isFree);
  const wizard = tabs.find((t) => (t.url || "").includes(`/job-applications/${id}`));
  if (wizard) return { tab: wizard, isWizard: true };
  const detail = tabs.find((t) => (t.url || "").includes(`/job-detail/${id}`));
  if (detail) return { tab: detail, isWizard: false };
  return null;
}

async function findExistingApplyTab(jdLink, csvRow = "") {
  const href = String(jdLink || "").trim();
  if (!href) return null;
  // Never take over a tab held for another row (paused hand-off, "On hold" skip, review).
  const holds = await readHeldTabs();
  const isFree = (t) => !isTabHeldByOtherRow(holds, t?.id, csvRow);

  const dice = await findExistingDiceApplyTab(href, isFree);
  if (dice) return dice;

  let tabs = [];
  try {
    tabs = await chrome.tabs.query({});
  } catch {
    return null;
  }
  const http = tabs.filter((t) => /^https?:/i.test(t.url || "") && isFree(t));
  const hit = http.find((t) => tabAlreadyOnJob(t.url, href));
  if (hit) return { tab: hit, isWizard: looksLikeApplicationUrl(hit.url) };
  return null;
}

/** Add https when a sheet/CSV link was saved without a scheme. */
export function toAbsoluteHttpUrl(raw) {
  let href = String(raw || "").trim();
  if (!href) return "";
  if (/^https?:\/\//i.test(href)) return href;
  if (href.startsWith("//")) return `https:${href}`;
  if (/^[\w.-]+\.[a-z]{2,}([/:?#]|$)/i.test(href)) return `https://${href}`;
  return href;
}

/**
 * True when the tab is already this job posting or a deeper apply step for it.
 * A shorter page on the same site (company board, search) is not the job.
 */
export function tabAlreadyOnJob(tabUrl, href) {
  const current = String(tabUrl || "").trim();
  const target = toAbsoluteHttpUrl(href);
  if (!current || !target) return false;
  if (normalizeJobLink(current) === normalizeJobLink(target)) return true;
  const jobId = diceJobIdFromUrl(target) || diceJobIdFromUrl(current);
  if (jobId && new RegExp(`/job-applications/${jobId}(?:/|$)`, "i").test(current)) return true;
  try {
    const have = new URL(current);
    const want = new URL(target);
    if (have.origin !== want.origin) return false;
    const a = have.pathname.replace(/\/+$/, "") || "/";
    const b = want.pathname.replace(/\/+$/, "") || "/";
    if (a === b) return true;
    if (b !== "/" && a.startsWith(`${b}/`)) return true;
  } catch {
    return false;
  }
  return false;
}

export async function openJobAndApply(
  url,
  { multiStep = true, csvRow, jobDir, jdLink, autoSubmit = false, openOnly = false } = {}
) {
  const href = toAbsoluteHttpUrl(url);
  if (!href || !/^https?:\/\//i.test(href)) throw new Error("Missing job URL.");
  const applyHint = {
    csvRow,
    jobDir,
    jdLink: jdLink || href
  };
  await setActiveApplyJob(applyHint);
  const jobId = diceJobIdFromUrl(href);
  const diceWizard =
    !openOnly && jobId && /dice\.com/i.test(href) ? diceWizardUrl(jobId) : "";
  const destination = diceWizard || href;
  const existing = await findExistingApplyTab(href, csvRow);
  let tab = existing?.tab || null;
  const alreadyThere = Boolean(tab?.id && tabAlreadyOnJob(tab.url, href));
  if (tab?.id && alreadyThere) {
    await rememberApplyTab(tab.id);
    await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
    if (diceWizard && !existing.isWizard && isDiceJobDetailUrl(tab.url || "")) {
      await chrome.tabs.update(tab.id, { url: diceWizard, active: true });
      await waitForTabComplete(tab.id, 35000).catch(() => {});
    }
  } else if (tab?.id) {
    await rememberApplyTab(tab.id);
    await chrome.tabs.update(tab.id, { url: destination, active: true });
    await waitForTabComplete(tab.id, 35000).catch(() => {});
  } else {
    tab = await chrome.tabs.create({ url: destination, active: true });
    await rememberApplyTab(tab.id);
    try {
      await waitForTabComplete(tab.id, 35000);
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* fill anyway */
    }
  }
  await sleep(APPLY_SETTLE_MS);
  // Mount the green Autofill tab when opening apply from the queue (collapsed by default).
  // Greenhouse SPAs often load before the form probe is ready.
  await showAutofillPanelOnTab(tab.id, { expand: false }).catch(() => false);

  let unavailable = await probeTabJobUnavailable(tab.id);
  if (unavailable) return unavailable;

  const live = await chrome.tabs.get(tab.id).catch(() => null);
  if (jobId && /dice\.com/i.test(live?.url || href)) {
    let probe = await getApplyActionFromTab(tab.id).catch(() => null);
    if (!probe?.anyForm && !probe?.best?.action) {
      await chrome.tabs.update(tab.id, { url: href });
      await waitForTabComplete(tab.id, 35000).catch(() => {});
      await sleep(APPLY_SETTLE_MS);
      await showAutofillPanelOnTab(tab.id, { expand: false }).catch(() => false);
      unavailable = await probeTabJobUnavailable(tab.id);
      if (unavailable) return unavailable;
    }
  }
  if (openOnly) {
    await showAutofillPanelOnTab(tab.id, { expand: false }).catch(() => false);
    return {
      status: "opened",
      tabId: tab.id,
      detail: "Job link opened — Autofill panel ready.",
      openedOnly: true
    };
  }
  if (multiStep) {
    return startMultiStepApplyOnTab(tab.id, { applyHint, autoSubmit: Boolean(autoSubmit) });
  }
  return startAutofillOnTab(tab.id, applyHint);
}

/** Close a tab opened for apply (Dice wizard / external ATS). Ignores missing tabs. */
export async function closeApplyTab(tabId) {
  const id = Number(tabId);
  if (!Number.isFinite(id) || id <= 0) return false;
  // A held tab (row paused / left for review / skipped "On hold") is the user's — never closed
  // by the bot (apply-tab-hold.js).
  if (isTabHeld(await readHeldTabs(), id)) return false;
  try {
    await chrome.tabs.remove(id);
    return true;
  } catch {
    return false;
  }
}

export async function handleProfileLearnCapture(message) {
  const key = String(message.key || "").trim();
  const value = String(message.value || "").trim();
  if (!key || !value) return { ok: false };
  const result = await applyLearnedApplicantField(key, value);
  return { ok: true, learned: Boolean(result) };
}

export async function handleQaLearnCapture(message) {
  const question = String(message.question || "").trim();
  const answer = String(message.answer || "").trim();
  if (!question || !answer) return { ok: false };
  if (isJunkQuestionLabel(question) || isSensitiveProfileQuestion(question)) {
    return { ok: false, skipped: "sensitive_or_junk" };
  }
  if (isJunkAutofillAnswer(answer, { questionLabel: question })) {
    return { ok: false, skipped: "junk_answer" };
  }
  const { person } = await getApplicantInfoForAutofill();
  const saved = await saveQa({
    profileId: person?.id || "",
    question,
    answer,
    fieldType: message.fieldType || "text",
    source: "user",
    site: message.site || ""
  });
  if (!saved) return { ok: false };
  await mergeAutofillExtras({ [normalizeQuestion(question).slice(0, 48) || question]: answer }).catch(
    () => null
  );
  try {
    await chrome.storage.local.set({ qa_bank_version: Date.now() });
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* ignore */
  }
  return { ok: true, id: saved.id || "" };
}

/** Used by the content-script Easy Apply path when leftover questions need answers. */
export async function answerQuestionsFromBank(
  questions = [],
  { choice = false, site = "", jobMeta = null } = {}
) {
  const { person, extras, applicantInfo } = await getApplicantInfoForAutofill();
  const info = await withResumeCertifications(applicantInfo);
  const answers = await resolveQuestionAnswers(
    questions,
    extras,
    person?.id || "",
    site,
    { choice, applicantInfo: info }
  );
  await enrichAnswersWithAi(questions, answers, {
    choice,
    profileId: person?.id || "",
    site,
    applicantInfo: info,
    jobMeta,
    forceAi: true
  });
  return answers;
}

/**
 * Ask dialog: bank match first, then API (OpenAI or Claude API) grounded on the
 * active person + current job. Reuses one message thread per job. ChatGPT/Claude
 * tab continuity is handled in background.js via prepareCustomQaAsk + newChat.
 */
export async function answerCustomQaAsk({
  question,
  strongModel = false,
  skipBank = false
} = {}) {
  const q = String(question || "").trim();
  if (!q) throw new Error("Enter or paste a question first.");

  const { person, applicantInfo } = await getApplicantInfoForAutofill();
  const profileId = person?.id || "";
  const personLabel = person?.label || person?.name || person?.firstName || "";

  if (!skipBank) {
    let match = null;
    try {
      match = await findQaMatch(profileId, q, { fieldType: "text" });
    } catch {
      match = null;
    }
    const bankAnswer = String(match?.record?.answer || "").trim();
    if (
      bankAnswer &&
      !isJunkAutofillAnswer(bankAnswer, { questionLabel: q }) &&
      bankAnswerFitsQuestion(q, bankAnswer)
    ) {
      recordQaUsage(match.record.id).catch(() => {});
      return {
        ok: true,
        answer: bankAnswer,
        source: "bank",
        profileId,
        personLabel,
        score: match.score
      };
    }
  }

  const llm = await getAutofillLlmSettings({ strongModel });
  if (!llm.apiKey) {
    throw new Error(
      `${llm.label} key is missing. Add ${llm.envKeyName} to the extension .env, or use ChatGPT/Claude tab instead.`
    );
  }
  const { apiKey, model, complete, answerSource, label } = llm;
  const ctx = await getAutofillAiContext();
  const jobKey = buildCustomQaJobKey(profileId, ctx.jobMeta);
  const chatMode = await resolveCustomQaChatReuse(jobKey);
  const priorMessages =
    chatMode.reuseChat && Array.isArray(chatMode.session?.openaiMessages)
      ? chatMode.session.openaiMessages
      : [];

  const info = await withResumeCertifications({
    ...applicantInfo,
    skills: ctx.skills,
    recentRoles: ctx.recentRoles.length
      ? ctx.recentRoles
      : normalizeRecentRoles(person?.workHistory || [])
  });

  // Answer cert yes/no from profile facts before spending an API call.
  // Ask again (skipBank) must reach the model — do not re-hit profile facts.
  if (!skipBank && isCertificationQuestion(q)) {
    const factual = answerCertificationQuestion(q, info.certifications);
    if (factual) {
      saveQa({
        profileId,
        question: q,
        answer: factual,
        fieldType: "text",
        source: "profile"
      }).catch(() => {});
      return {
        ok: true,
        answer: factual,
        source: "profile",
        profileId,
        personLabel
      };
    }
  }

  const result = await generateSingleProfileAnswer({
    apiKey,
    model,
    complete,
    answerSource,
    question: q,
    applicantInfo: info,
    jobMeta: ctx.jobMeta,
    resumeText: ctx.resumeText,
    skills: ctx.skills,
    recentRoles: info.recentRoles || ctx.recentRoles,
    priorMessages
  });
  const answer = cleanCustomQaAnswer(result.answer);
  if (!answer) {
    throw new Error(`${label} returned an empty answer. Try again or use ChatGPT/Claude tab.`);
  }
  if (Array.isArray(result.messages)) {
    await saveCustomQaSession({
      jobKey,
      openaiMessages: result.messages,
      agentSeeded: Boolean(chatMode.session?.agentSeeded)
    }).catch(() => null);
  }
  const bankSource = result.source === "profile" ? "profile" : answerSource;
  // Persist for this profile so the next Autofill can reuse it from the Q&A bank.
  saveQa({
    profileId,
    question: q,
    answer,
    fieldType: "text",
    source: bankSource
  }).catch(() => {});
  return {
    ok: true,
    answer,
    source: result.source === "profile" ? "profile" : answerSource,
    model: result.source === "profile" ? undefined : model,
    usage: result.usage || null,
    profileId,
    personLabel,
    jobKey,
    reusedThread: priorMessages.length > 0
  };
}

/** Shared prep for ChatGPT/Claude Custom Q&A (bank hit or agent prompt). */
export async function prepareCustomQaAsk({ question, skipBank = false, engine = "" } = {}) {
  const q = String(question || "").trim();
  if (!q) throw new Error("Enter or paste a question first.");

  const { person, applicantInfo } = await getApplicantInfoForAutofill();
  const profileId = person?.id || "";
  const personLabel = person?.label || person?.name || person?.firstName || "";

  if (!skipBank) {
    let match = null;
    try {
      match = await findQaMatch(profileId, q, { fieldType: "text" });
    } catch {
      match = null;
    }
    const bankAnswer = String(match?.record?.answer || "").trim();
    if (
      bankAnswer &&
      !isJunkAutofillAnswer(bankAnswer, { questionLabel: q }) &&
      bankAnswerFitsQuestion(q, bankAnswer)
    ) {
      recordQaUsage(match.record.id).catch(() => {});
      return {
        bankHit: {
          ok: true,
          answer: bankAnswer,
          source: "bank",
          profileId,
          personLabel,
          score: match.score
        }
      };
    }
  }

  const ctx = await getAutofillAiContext();
  const info = await withResumeCertifications({
    ...applicantInfo,
    skills: ctx.skills,
    recentRoles: ctx.recentRoles.length
      ? ctx.recentRoles
      : normalizeRecentRoles(person?.workHistory || [])
  });

  // Ask again (skipBank) must ask the AI tab — skip profile-fact short-circuit too.
  if (!skipBank && isCertificationQuestion(q)) {
    const factual = answerCertificationQuestion(q, info.certifications);
    if (factual) {
      saveQa({
        profileId,
        question: q,
        answer: factual,
        fieldType: "text",
        source: "profile"
      }).catch(() => {});
      return {
        bankHit: {
          ok: true,
          answer: factual,
          source: "profile",
          profileId,
          personLabel
        }
      };
    }
  }

  const jobKey = buildCustomQaJobKey(profileId, ctx.jobMeta);
  const chatMode = await resolveCustomQaChatReuse(jobKey, { engine });
  // Full seed: JD + verified profile facts (work auth, certs, roles) + resume. Follow-ups in
  // the same job thread send a shorter prompt that still includes this job's JD excerpt.
  const seedPrompt = buildCustomQaAgentPrompt({
    question: q,
    applicantInfo: info,
    jobMeta: ctx.jobMeta,
    resumeText: ctx.resumeText,
    skills: ctx.skills,
    recentRoles: info.recentRoles || ctx.recentRoles
  });
  const prompt = chatMode.useFollowUp
    ? buildCustomQaFollowUpPrompt(q, ctx.jobMeta)
    : seedPrompt;
  return {
    bankHit: null,
    prompt,
    seedPrompt,
    profileId,
    personLabel,
    question: q,
    jobKey,
    reuseChat: chatMode.reuseChat,
    useFollowUp: chatMode.useFollowUp,
    jobMeta: ctx.jobMeta,
    codexConversationId:
      engine === "codex" && chatMode.reuseChat
        ? String(chatMode.session?.codexConversationId || "")
        : "",
    codexParentMessageId:
      engine === "codex" && chatMode.reuseChat
        ? String(chatMode.session?.codexParentMessageId || "")
        : ""
  };
}

/** Mark Custom Q&A agent chat as seeded for this job after a successful ask. */
export async function markCustomQaAgentSession(
  jobKey,
  { seeded = true, engine = "", conversationId = "", parentMessageId = "" } = {}
) {
  const key = String(jobKey || "").trim();
  if (!key) return null;
  const prev = await loadCustomQaSession();
  if (engine === "codex") {
    const same = prev.codexJobKey === key;
    return saveCustomQaSession({
      codexJobKey: key,
      codexSeeded: Boolean(seeded) || (same && Boolean(prev.codexSeeded)),
      codexConversationId: String(conversationId || (same ? prev.codexConversationId : "") || ""),
      codexParentMessageId: String(parentMessageId || (same ? prev.codexParentMessageId : "") || "")
    });
  }
  const same = prev.jobKey === key;
  const openaiMessages = same ? prev.openaiMessages || [] : [];
  return saveCustomQaSession({
    jobKey: key,
    // seeded:false binds the job without clearing an already-seeded chat flag.
    agentSeeded: Boolean(seeded) || (same && Boolean(prev.agentSeeded)),
    openaiMessages
  });
}

export async function saveCustomQaAnswer({
  question,
  answer,
  source = "custom_ask"
} = {}) {
  const q = String(question || "").trim();
  const a = String(answer || "").trim();
  if (!q || !a) throw new Error("Question and answer are required to save.");
  const { person } = await getApplicantInfoForAutofill();
  const saved = await saveQa({
    profileId: person?.id || "",
    question: q,
    answer: a,
    fieldType: "text",
    source: String(source || "custom_ask").slice(0, 40)
  });
  return {
    ok: true,
    id: saved?.id || "",
    profileId: person?.id || "",
    personLabel: person?.label || person?.name || ""
  };
}

function isCustomQaScanNoise(label) {
  const raw = String(label || "").replace(/\s+/g, " ").trim();
  if (!raw || raw.length < 2 || raw.length > 400) return true;
  if (/[{}<>]|https?:|javascript:|\.html\b|\.assign\s*\(|function\s*\(/i.test(raw)) return true;
  if (/([A-Za-z]{4,})\1/.test(raw.replace(/\s+/g, ""))) return true;
  if (/\b(select a conversation|olkerror|microsoft 365)\b/i.test(raw)) return true;
  if (/\b(completed step|current step|step \d+ of \d+|indicates a required field|search for jobs|candidate home|job alerts)\b/i.test(raw)) return true;
  if (/english/i.test(raw) && /settings/i.test(raw)) return true;
  if (/@/.test(raw) && !/^(e-?mail|email address)\b/i.test(raw)) return true;
  return false;
}

function isNavChoiceList(options = []) {
  const nav = /search for jobs|candidate home|job alerts|my applications|account settings/i;
  const hits = options.filter((option) => nav.test(option));
  return hits.length >= 2;
}

function customQaQuestionRows(inventory) {
  const rows = [
    ...(inventory?.unmatchedQuestions || []),
    ...(inventory?.unmatchedChoiceQuestions || [])
  ];
  const seen = new Set();
  const questions = [];
  for (const row of rows) {
    const label = String(row?.label || "").replace(/\s+/g, " ").trim();
    const rawOptions = Array.isArray(row.options) ? row.options : [];
    if (isCustomQaScanNoise(label) || isNavChoiceList(rawOptions)) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const options = (Array.isArray(row.options) ? row.options : [])
      .map((option) => String(option || "").replace(/\s+/g, " ").trim())
      .map((option) => {
        if (/^(true|on)$/i.test(option)) return "Yes";
        if (/^(false|off)$/i.test(option)) return "No";
        return option;
      })
      .filter((option) => option && !/[{}<>]|https?:|\.html\b/.test(option))
      .slice(0, 8);
    questions.push({
      label: label.slice(0, 400),
      fieldType: String(row.fieldType || "text"),
      options: [...new Set(options)]
    });
    if (questions.length >= 40) break;
  }
  return questions;
}

/**
 * Empty fields on the current apply page (any ATS), same inventory as the autofill panel.
 * Custom Q&A fills the Question field from the row the user picks.
 */
export async function listCustomQaPageQuestions(tabId = null) {
  const tab = tabId
    ? await chrome.tabs.get(tabId).catch(() => null)
    : (await getCurrentApplicationTab()) || (await resolveAssistTab());

  if (!tab?.id) {
    throw new Error("No active application tab. Focus the job form tab first.");
  }
  if (!/^https?:\/\//i.test(tab.url || "")) {
    throw new Error("Cannot scan Chrome system pages. Focus the job application tab.");
  }

  if (tab.status === "loading") {
    try {
      await waitForTabComplete(tab.id, 25000);
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* continue */
    }
    await sleep(APPLY_SETTLE_MS);
  }

  const scan = await scanFieldsOnTab(tab.id);
  const emptyFields = (scan?.fields || []).filter(
    (field) => field && field.matchSource !== "filled" && field.matchSource !== "optional"
  );
  return {
    ok: true,
    questions: customQaQuestionRows({
      unmatchedQuestions: emptyFields.map((field) => ({
        label: field.label,
        fieldType: field.type || "text",
        options: field.options || []
      }))
    })
  };
}

/**
 * Dedicated Apply Assist action: scan empty special questions on the current
 * application tab and answer them via Q&A bank + API leftovers (OpenAI or Claude API).
 * Use after Autofill when profile aliases cannot map screening / essay fields.
 */
export async function runCustomOpenAiQaOnTab(tabId = null) {
  const llm = await getAutofillLlmSettings();
  if (!llm.apiKey) {
    throw new Error(
      `${llm.label} key is missing. Add ${llm.envKeyName} to the extension .env file, then reload the extension.`
    );
  }

  const { person, applicantInfo, extras } = await getApplicantInfoForAutofill();
  const tab = tabId
    ? await chrome.tabs.get(tabId).catch(() => null)
    : (await getCurrentApplicationTab()) || (await resolveAssistTab());

  if (!tab?.id) {
    throw new Error("No active application tab. Focus the job form tab first.");
  }
  if (!/^https?:\/\//i.test(tab.url || "")) {
    throw new Error("Cannot run Custom Q&A on Chrome system pages. Focus the job application tab.");
  }

  await rememberApplyTab(tab.id);
  if (tab.status === "loading") {
    try {
      await waitForTabComplete(tab.id, 25000);
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* continue */
    }
    await sleep(APPLY_SETTLE_MS);
  }

  await ensureAutofillScript(tab.id);
  await showAutofillPanelOnTab(tab.id, { expand: false }).catch(() => false);
  await setApplyStatus("Custom Q&A: scanning special questions…");

  const site = hostnameFromUrl(tab.url || "");
  const inventory = await collectRemainingUnmatchedFromTab(tab.id, applicantInfo);
  const pending =
    (inventory.unmatchedQuestions?.length || 0) + (inventory.unmatchedChoiceQuestions?.length || 0);

  if (!pending) {
    const statusText = "Custom Q&A: no empty special questions found on this step.";
    await setApplyStatus(statusText);
    return {
      ok: true,
      filledCount: 0,
      extraFilled: 0,
      bankHits: 0,
      aiHits: 0,
      unmatched: 0,
      unmatchedAfterSecondPass: 0,
      customQa: true,
      statusText
    };
  }

  await setApplyStatus(
    `Custom Q&A: answering ${pending} question(s) with bank + ${llm.label}…`
  );
  const pass = await fillInventoryPlannerPass(
    tab.id,
    inventory,
    extras,
    person?.id || "",
    site,
    applicantInfo,
    { forceAi: true }
  );

  const still = await collectRemainingUnmatchedFromTab(tab.id, applicantInfo);
  const left =
    (still.unmatchedQuestions?.length || 0) + (still.unmatchedChoiceQuestions?.length || 0);

  const result = {
    ok: true,
    filledCount: Number(pass.extraFilled || 0),
    extraFilled: Number(pass.extraFilled || 0),
    bankHits: Number(pass.bankHits || 0),
    aiHits: Number(pass.aiHits || 0),
    unmatched: left,
    unmatchedAfterSecondPass: left,
    customQa: true
  };
  result.statusText = formatAutofillSummary(result).replace(/^Autofill complete/, "Custom Q&A complete");
  if (result.statusText === "Custom Q&A complete" && pending) {
    result.statusText = `Custom Q&A: processed ${pending} question(s)`;
  }
  await setApplyStatus(result.statusText);
  return result;
}
