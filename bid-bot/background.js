import {
  appendJobToSpreadsheet,
  markJobAppliedOnSpreadsheet,
  formatAppliedStatus,
  formatSkipStatus,
  shortSkipReason,
  formatApplicationDateTime,
  fetchExistingSheetDedupKeys,
  fetchCaptureSheetJobs,
  fetchSheetRows,
  buildKnownLinkSet,
  normalizeJobLink,
  extractSpreadsheetGid,
  resolveSheetTabNameForPerson,
  emailBidSheetFields
} from "./sheets.js";
import { captureRowsToJobs } from "./sheet-jobs.js";
import { waitForTabComplete, withTimeout } from "./sw-async.js";
import {
  configureNativeCsv,
  connectNativeHost,
  disconnectNativePort,
  getNativePort,
  getNativeWatchPath
} from "./native-csv.js";
import {
  cancelPdfRenderIdleCleanup,
  configurePdfRender,
  htmlToPdfBase64,
  schedulePdfRenderIdleCleanup
} from "./pdf-render.js";
import { installSwallowedErrorHook, getSwallowedErrors, clearSwallowedErrors } from "./swallowed-errors.js";
import {
  formatSheetSyncStatus,
  reconcileQueueWithSheetRows
} from "./sheet-sync.js";
import { notifySlackBatchComplete, notifySlackAlert, notifySlackJobStatus, notifySlackDuplicates, slackKindAllowed } from "./slack.js";
import { isAiMessageLimitText, shouldExcludeFromAi } from "./autofill-junk.js";
import {
  findCoveringJob,
  findAppliedSameCompany,
  companyHistoryKey,
  addAppliedCompanies,
  findAppliedCompanyInHistory,
  appliedHistoryOfPerson,
  importManualCompanies,
  removeManualCompany,
  appliedHistorySummary,
  sameJobAppliedVerdict,
  isPlaceholderCompany
} from "./job-dedupe.js";
import {
  canFetchJdFromLink,
  cleanJobPageText,
  companyFromJdText,
  isUsableJdText,
  pickEmployerName
} from "./jd-from-page.js";
import {
  buildCoverLetterPrompt,
  buildPrompt,
  getActivePerson,
  getAutofillContact,
  getPersonSheetConfig,
  getProfileById,
  applicantInfoWithStandingAnswers,
  resolveExperienceRulesForPerson,
  resolveRoleTrackForPerson,
  getPersonTemplateChoice,
  DEFAULT_PROFILE_ID
} from "./profiles.js";
import {
  formatRoleTrackStatus,
  getSessionRoleTrack,
  jdRequiredSkills,
  normalizeRoleTrackId,
  resolveEffectiveRoleTrack,
  signatureTitleFallbackForTrack
} from "./role-tracks.js";
import { getStoredResumeJson, setStoredResumeJson } from "./history.js";
import {
  getStrongHumanizeMode,
  shouldApplyStrongHumanize
} from "./prompts/humanize-resume.js";
import {
  isGenericApplicationsDir,
  normalizeDownloadsRelativeDir,
  normalizeResumeFilePrefix,
  outputDirFromPerson,
  personOutputNameToken,
  resolveOutputDirForPerson
} from "./resume-profile.js";
import {
  setLastGeneratedDocs,
  getLastGeneratedDocs,
  startAutofillOnTab,
  startMultiStepApplyOnTab,
  startJobrightStyleAutofill,
  cancelJobrightStyleAutofill,
  scanFieldsOnTab,
  probeApplicationFormOnTab,
  showAutofillPanelOnTab,
  resolveAssistTab,
  mightAutoOfferAutofillPanel,
  openJobAndApply,
  closeApplyTab,
  probeJobLinkInactive,
  resolveUploadDocs,
  setActiveApplyJob,
  hydrateJobsWithFolders,
  listJobFoldersFromDisk,
  locateJobFolder,
  handleProfileLearnCapture,
  highlightFieldOnTab,
  applyPanelFieldAnswerOnTab,
  handleQaLearnCapture,
  answerQuestionsFromBank,
  runCustomOpenAiQaOnTab,
  listCustomQaPageQuestions,
  answerCustomQaAsk,
  prepareCustomQaAsk,
  markCustomQaAgentSession,
  saveCustomQaAnswer,
  setCustomQaEngineAsker,
  getStoredCustomQaEngine,
  normalizeCustomQaEngine
} from "./autofill-runner.js";
import { formatAutofillSummary } from "./autofill-summary.js";
import { isOpenAiQaAssistEnabled } from "./openai.js";
import {
  completeCoverLetter,
  completeResumeJson,
  getOpenAiDocsSettings,
  isOpenAiDocsEnabled
} from "./openai-docs.js";
import {
  completeClaudeCoverLetter,
  completeClaudeResumeJson,
  getClaudeDocsSettings,
  isClaudeApiDocsEnabled
} from "./claude-docs.js";
import {
  aiMessageLimitError,
  cleanCustomQaAnswer,
  extractAiMessageLimitNotice,
  extractAiServiceNotice,
  extractFreshCustomQaAnswer,
  buildCustomQaJobKey,
  enforceMasterCertifications
} from "./ai-answers.js";
import {
  resumeJsonToHtml,
  extractResumeJson,
  enforceJdSkills,
  rolesMissingJdSkills,
  buildJdSkillsRetryPrompt,
  totalExperienceBullets,
  isUsableResumeJson,
  isMinimallySaveableResume,
  isRichResumeJson,
  resumeJsonLooksComplete,
  sanitizeResumeData,
  looksLikeSchemaPlaceholderResume,
  describeResumeGaps,
  missingExperienceCompanies,
  buildMissingExperienceRetryPrompt,
  incompleteExperienceEntries,
  underfilledExperienceEntries,
  truncatedBulletRoles,
  buildIncompleteExperienceRetryPrompt,
  setExperienceValidationRules
} from "./resume-json.js";
import { formatRequiredEmployersList } from "./experience-rules.js";
import { openProfileEditor } from "./open-profile-editor.js";
import {
  DEFAULT_TEMPLATE_ID,
  TEMPLATE_ACCENT_KEY,
  accentById,
  resolveAccentId
} from "./templates/index.js";
import {
  resolvePastedResume,
  isStyledExportResume,
  certificationsFromSourceText,
  applyCertificationsForOutput
} from "./resume-text.js";
import { buildJobFolderName, csvRowFromFolderName, jobDirMatchesCsvRow } from "./job-folder.js";
import { buildResumeDocx } from "./resume-docx.js";
import { resolveLosslessResume } from "./resume-fidelity.js";
import {
  buildStandaloneExportPlan,
  bytesToBase64,
  standaloneStatusLine
} from "./standalone-export.js";
import { applyQueueJobTiming } from "./queue-timing.js";
import {
  BATCH_RUN_MODE_KEY,
  BATCH_APPLY_ALL_SOURCES_KEY,
  resolveBatchRunMode,
  isBatchApplyJob,
  resolveBatchApplyBoard,
  batchApplyAutoSubmitForBoard,
  isHandoffBoard,
  BATCH_PRIORITY_KEY,
  normalizeBatchPriority,
  pickPriorityJob,
  summarizePriorityGroups
} from "./batch-apply-policy.js";
import {
  prefilterJob,
  hybridOnsiteVerdict,
  federalProjectVerdict,
  faithAttestationVerdict,
  normalizeUsState,
  parseYesNo,
  profileListsClearance,
  qaBankListsClearance
} from "./job-prefilter.js";
import { getAllQa } from "./qa-store.js";
import {
  parseJobsCsv,
  filterJobsByChannel,
  normalizeChannelFilter,
  isIndeedJob
} from "./csv.js";
import {
  CSV_SOURCE_ALARM,
  clampPollMinutes,
  fingerprintText,
  getCsvSourceSettings,
  jobIdentity,
  mergeParsedJobs,
  saveCsvSourceSettings
} from "./csv-source.js";
import {
  isExplicitlyHostedIndeedJob,
  isIndeedSearchChromeTitle,
  isIndeedUrl,
  indeedViewJobLink,
  normalizeIndeedCapturedJob
} from "./indeed.js";
import {
  shouldRetryAtsScore,
  evaluateAtsScore,
  boostResumeForAts,
  buildAtsScoreRetryPrompt,
  recentRolesDepthGaps,
  enforceAtsTerms,
  restoreLockedResumeFields,
  ATS_REWRITE_MAX_KEY,
  normalizeAtsRewriteMax
} from "./ats-score.js";
import {
  AI_PROVIDER_KEY,
  AI_PROVIDERS,
  aiProviderHomeUrl,
  aiProviderLabel,
  aiProviderNewChatUrl,
  isAiProviderUrl,
  isApiAiProvider,
  isChatGptUrl,
  isCodexUrl,
  isDeleteAiChatHistoryEnabled,
  normalizeAiProvider,
  storedAiProvider,
  usesAiComposer
} from "./ai-provider.js";
import {
  prepareEmailBidDraft,
  sendConfirmedEmailBid,
  resolveEmailBidAttachments
} from "./email-bid.js";
import { harvestContactsFromAiText } from "./email-contacts.js";
import { harvestEmailDraftFromAiText } from "./prompts/email-compose.js";
import {
  batchControlAbortCheck,
  CODEX_QA_TOTAL_DEADLINE_MS,
  codexFailureReason,
  coverAttemptAction,
  raceWithDeadline,
  shouldFallbackCodexToChatgpt
} from "./codex-fallback.js";
import {
  dropTrailingSignoff,
  stripWritingBlockFence,
  coverLetterCompleteness,
  coverLetterProblem,
  coverSendRescueStep,
  extractCoverLetterText,
  isCompleteCoverLetter,
  looksLikeCoverLetterBody,
  readNewestAssistantProseInPage,
  readNewestAssistantTurnInPage,
  stripChatGptChrome
} from "./cover-letter-harvest.js";
import {
  APPLY_WITHOUT_COVER_KEY,
  isApplyWithoutCoverEnabled,
  uploadDocsApplyDecision,
  buildCoverNote,
  coverFailureReason,
  shouldApplyAfterBuild,
  finalizeResumeOnlyResult,
  RESUME_ONLY_STATUS
} from "./resume-only-apply.js";
import {
  builtRowHasApplyAttemptsLeft,
  undoHandSkipPatch,
  handSkipPatch,
  HAND_SKIP_UNDONE_SHEET_STATUS,
  dropRequeuedSheetLinks
} from "./hand-skip.js";
import {
  CLEAR_SET_ASIDE,
  MAX_SET_ASIDE_TABS,
  SET_ASIDE_KEY,
  isOnByDefault,
  openSetAsideCount,
  releaseLostSetAside,
  setAsidePatch
} from "./set-aside.js";
import {
  UNTRIED,
  blockSite,
  forgetClosedSites,
  isCheckDetail,
  isOnBlockedSite,
  readBlockedSites,
  refreshBlockedSites,
  releaseCheckRows,
  siteHost,
  waitingBySite
} from "./site-check.js";
import {
  holdApplyTab,
  heldTabApplyHint,
  heldTabInfo,
  readHeldTabs,
  releaseApplyTab,
  releaseHeldTabsForStart,
  releaseRowApplyTabs
} from "./apply-tab-hold.js";

installSwallowedErrorHook();
configurePdfRender({ isRunning: () => isRunning, setStatus: (status) => setStatus(status) });
configureNativeCsv({
  ingestCsvText: (args) => ingestCsvText(args),
  saveCsvSourceSettings: (patch) => saveCsvSourceSettings(patch)
});

const QUEUE_KEY = "job_queue";
const BATCH_STATE_KEY = "batch_state";
const APPLY_HISTORY_KEY = "apply_history";
const ALL_US_JOBS_KEY = "all_us_jobs";
const JOB_CHANNEL_FILTER_KEY = "job_channel_filter";
const REMOVED_JOB_IDENTITIES_KEY = "removed_job_identities";
const LAST_ONE_OFF_ATS_KEY = "last_one_off_ats";
const LAST_ONE_OFF_RESULT_KEY = "last_one_off_result";
const ONE_OFF_DRAFT_KEY = "one_off_draft";
const DEFAULT_CHANNEL_FILTER = "dice";
const AUTOFILL_ENABLED_KEY = "autofill_enabled";

/** Popup "Batch mode": "generate" (files only) or "apply" (build → apply each job). */
async function getBatchRunMode() {
  const data = await chrome.storage.local.get([
    BATCH_RUN_MODE_KEY,
    BATCH_APPLY_ALL_SOURCES_KEY,
    JOB_CHANNEL_FILTER_KEY
  ]);
  return resolveBatchRunMode({
    mode: data[BATCH_RUN_MODE_KEY],
    legacyAllSources: data[BATCH_APPLY_ALL_SOURCES_KEY] === true,
    channel: normalizeChannelFilter(data[JOB_CHANNEL_FILTER_KEY] || DEFAULT_CHANNEL_FILTER)
  });
}

/** Batch applies only in "Generate + Apply" mode. */
async function isBatchAutoApplyEnabled() {
  return (await getBatchRunMode()) === "apply";
}

/** In "Generate + Apply" every linked row (any source) is applied right after its build. */
async function isBatchApplyAllSourcesEnabled() {
  return (await getBatchRunMode()) === "apply";
}

/** Manual Apply assist and non-hosted batch apply. Hosted Dice/Greenhouse batch always auto-applies. Default on. */
async function isAutofillEnabled() {
  const data = await chrome.storage.local.get([AUTOFILL_ENABLED_KEY]);
  return data[AUTOFILL_ENABLED_KEY] !== false;
}

/** Dice + Greenhouse may batch/queue auto-apply+submit (product decision). */
function isHostedBatchAutoApplyBoard(board = "") {
  const b = String(board || "").trim();
  return b === "Dice" || b === "Greenhouse";
}

/** Dice + Greenhouse by default; any linked row when opts.allSources (batch-apply-policy.js). */
function isHostedBatchAutoApplyJob(j = {}, opts = {}) {
  return isBatchApplyJob(j, opts);
}

/** @deprecated Prefer isHostedBatchAutoApplyBoard — kept for older call sites. */
function isDiceBatchAutoApply(board = "") {
  return isHostedBatchAutoApplyBoard(board);
}

/** A row is retried this many times before the batch moves on without it. */
const MAX_JOB_ATTEMPTS = 2;
/** Retries of the resume prompt inside one chat before the row is failed.
 * 3 = initial + up to two re-prompts (e.g. missing employers, then stub/parse).
 * When JSON is already complete we harvest instead of re-prompting. */
const MAX_JSON_ATTEMPTS = 3;

const JSON_RETRY_PROMPT = `Your previous reply was not usable (it looked like a schema stub or incomplete JSON). Return ONLY one complete valid resume JSON object with REAL tailored content.

Rules:
- No markdown, no code fences, no commentary before or after the JSON
- Start with { and end with }
- Include filled: name, headline, location, phone, email, linkedin, profile (4–6 real sentences), technicalSummary (6–10 real bullets), education, ALL certifications from the source list, skills (multiple categories), experience (ALL employers from FIXED COMPANY HISTORY with full bullet counts — do not omit any company)
- NEVER output placeholder text such as "One summary paragraph", "One sentence bullet", "tailored to the JD", or "One realistic project name"
- Finish the entire JSON in one message. Do not ask clarifying questions.

Output JSON now.`;

function buildJsonRetryPrompt(partialData) {
  const incomplete = incompleteExperienceEntries(partialData);
  const underfilled = underfilledExperienceEntries(partialData);
  const truncated = truncatedBulletRoles(partialData);
  if (incomplete.length || underfilled.length || truncated.length) {
    return buildIncompleteExperienceRetryPrompt(partialData);
  }
  const missing = missingExperienceCompanies(partialData);
  if (missing.length) return buildMissingExperienceRetryPrompt(partialData);
  return JSON_RETRY_PROMPT;
}

/** Install per-person experience employer rules for validation + content-script harvest. */
async function activatePersonExperienceRules(person) {
  const experienceRules = resolveExperienceRulesForPerson(person);
  setExperienceValidationRules(experienceRules);
  await chrome.storage.local
    .set({
      experience_validation_rules: experienceRules,
      experience_validation_person: person?.name || person?.label || ""
    })
    .catch(() => {});
  return experienceRules;
}

/**
 * Dedicated deep DOM scan (all assistant turns + page-wide <pre>).
 * Used when the narrow poller misses JSON the user can clearly see.
 */
async function deepHarvestResumeFromTab(tabId) {
  if (typeof tabId !== "number") return null;
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const texts = [];
        const seen = new Set();
        const push = (t) => {
          let s = String(t || "")
            .replace(/\uFEFF/g, "")
            .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
            .replace(/[\u2018\u2019]/g, "'")
            .replace(/\u00A0/g, " ")
            .trim();
          if (s.length < 80) return;
          const fp = `${s.length}:${s.slice(0, 60)}:${s.slice(-30)}`;
          if (seen.has(fp)) return;
          seen.add(fp);
          texts.push(s.slice(0, 500000));
        };
        const blocks = Array.from(
          document.querySelectorAll(
            "[data-message-author-role='assistant'], [data-response-body], [data-turn='assistant'], section[data-turn='assistant'], [data-testid='assistant-message'], [data-testid='assistant'], [class*='font-claude-message'], [class*='assistant-message']"
          )
        );
        const startBi = Math.max(0, blocks.length - 20);
        for (let bi = startBi; bi < blocks.length; bi += 1) {
          const block = blocks[bi];
          for (const el of block.querySelectorAll(
            "pre code, pre, code, [class*='language-json'], [class*='markdown'], [class*='prose']"
          )) {
            push(el.innerText || el.textContent || "");
          }
          push(block.innerText || block.textContent || "");
        }
        for (const el of document.querySelectorAll("main pre, main pre code, [class*='language-json']")) {
          const t = el.innerText || el.textContent || "";
          if (t.includes('"experience"')) push(t);
        }

        const extractBalanced = (str) => {
          const out = [];
          const input = String(str || "").slice(0, 400000);
          let depth = 0;
          let startIdx = -1;
          let inString = false;
          let escaped = false;
          for (let i = 0; i < input.length; i += 1) {
            const ch = input[i];
            if (inString) {
              if (escaped) escaped = false;
              else if (ch === "\\") escaped = true;
              else if (ch === '"') inString = false;
              continue;
            }
            if (ch === '"') {
              inString = true;
              continue;
            }
            if (ch === "{") {
              if (depth === 0) startIdx = i;
              depth += 1;
            } else if (ch === "}") {
              if (depth > 0) {
                depth -= 1;
                if (depth === 0 && startIdx >= 0) {
                  out.push(input.slice(startIdx, i + 1));
                  startIdx = -1;
                  if (out.length >= 16) break;
                }
              }
            }
          }
          return out;
        };

        const scoreObj = (obj) => {
          if (!obj || typeof obj !== "object") return -1;
          const jobs = Array.isArray(obj.experience) ? obj.experience.length : 0;
          const bullets = Array.isArray(obj.experience)
            ? obj.experience.reduce(
                (n, j) => n + (Array.isArray(j?.bullets) ? j.bullets.length : 0),
                0
              )
            : 0;
          if (!obj.name && jobs < 1) return -1;
          return (
            jobs * 10000 +
            bullets * 40 +
            (Array.isArray(obj.certifications) ? obj.certifications.length * 30 : 0) +
            (Array.isArray(obj.skills) ? obj.skills.length * 20 : 0) +
            String(obj.profile || "").length
          );
        };

        let best = null;
        let bestScore = -1;
        const looseFix = (s) => {
          let t = String(s || "");
          for (let i = 0; i < 8; i += 1) {
            const n = t.replace(/,\s*([}\]])/g, "$1");
            if (n === t) break;
            t = n;
          }
          return t;
        };
        const tryParse = (s) => {
          try {
            return JSON.parse(s);
          } catch {
            try {
              return JSON.parse(looseFix(s));
            } catch {
              return null;
            }
          }
        };
        for (const raw of texts) {
          if (!raw.includes('"experience"')) continue;
          const normalized = raw
            .replace(/[\u201C\u201D]/g, '"')
            .replace(/[\u2018\u2019]/g, "'")
            .replace(/^```(?:json|JSON)?\s*/i, "")
            .replace(/```\s*$/i, "");
          for (const slice of extractBalanced(normalized)) {
            const obj = tryParse(slice);
            if (!obj) continue;
            const s = scoreObj(obj);
            if (s > bestScore) {
              best = obj;
              bestScore = s;
            }
          }
          {
            const a = normalized.indexOf("{");
            const b = normalized.lastIndexOf("}");
            if (a >= 0 && b > a) {
              const obj = tryParse(normalized.slice(a, b + 1));
              if (obj) {
                const s = scoreObj(obj);
                if (s > bestScore) {
                  best = obj;
                  bestScore = s;
                }
              }
            }
          }
        }
        return best;
      }
    });
    const data = results?.[0]?.result;
    if (data && typeof data === "object") return data;
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    // ignore
  }
  return null;
}

/**
 * Read resume JSON that is ALREADY on the ChatGPT page.
 * Prefer the explicit chatgpt_json_ready flag set by the content script after
 * streaming settles — that means "use this JSON and generate files now".
 */
async function tryRecognizeResumeOnPage(tabId) {
  if (isUsableResumeJson(lastUsableResumeData)) return lastUsableResumeData;

  try {
    const stored = await chrome.storage.local.get([
      "chatgpt_json_ready",
      "chatgpt_json_ready_at",
      "chatgpt_harvested_resume"
    ]);
    if (stored.chatgpt_json_ready && isUsableResumeJson(stored.chatgpt_harvested_resume)) {
      lastUsableResumeData = stored.chatgpt_harvested_resume;
      return stored.chatgpt_harvested_resume;
    }
    if (isUsableResumeJson(stored.chatgpt_harvested_resume)) {
      lastUsableResumeData = stored.chatgpt_harvested_resume;
      return stored.chatgpt_harvested_resume;
    }
    const person = await getActivePerson().catch(() => null);
    const scoped = await getStoredResumeJson(person?.id || "");
    if (isUsableResumeJson(scoped)) {
      lastUsableResumeData = scoped;
      return scoped;
    }
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    // ignore
  }

  if (typeof tabId !== "number") return null;

  const deep = await deepHarvestResumeFromTab(tabId);
  if (isUsableResumeJson(deep) || isMinimallySaveableResume(deep)) {
    lastUsableResumeData = deep;
    await persistActiveResumeJson(deep, {
      chatgpt_harvested_resume: deep,
      chatgpt_harvested_at: Date.now(),
      chatgpt_json_ready: true,
      chatgpt_json_ready_at: Date.now()
    }).catch(() => {});
    return deep;
  }

  try {
    const state = await withTimeout(
      chatgptPollState(tabId, { harvestJson: true }),
      20000,
      "Page harvest timed out."
    );
    if (isUsableResumeJson(state.resumeData)) {
      lastUsableResumeData = state.resumeData;
      await persistActiveResumeJson(state.resumeData, {
        chatgpt_harvested_resume: state.resumeData,
        chatgpt_harvested_at: Date.now(),
        chatgpt_json_ready: true,
        chatgpt_json_ready_at: Date.now()
      }).catch(() => {});
      return state.resumeData;
    }
    const fromText = extractResumeJson(state.latest);
    if (isUsableResumeJson(fromText)) {
      lastUsableResumeData = fromText;
      await persistActiveResumeJson(fromText, {
        chatgpt_harvested_resume: fromText,
        chatgpt_harvested_at: Date.now(),
        chatgpt_json_ready: true,
        chatgpt_json_ready_at: Date.now()
      }).catch(() => {});
      return fromText;
    }
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    // ignore — caller may retry prompting
  }
  return null;
}

/** Wait for the page ready flag / harvest after ChatGPT finishes streaming. */
async function waitForJsonReadyFlag(tabId, { since = 0, timeoutMs = 20000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (batchControl.skipCurrent || batchControl.stop) return null;
    try {
      const stored = await chrome.storage.local.get([
        "chatgpt_json_ready",
        "chatgpt_json_ready_at",
        "chatgpt_harvested_resume",
        "chatgpt_harvested_at"
      ]);
      const readyAt = Number(stored.chatgpt_json_ready_at || 0);
      const harvestedAt = Number(stored.chatgpt_harvested_at || 0);
      const stamp = Math.max(readyAt, harvestedAt);
      if (stamp >= since && isUsableResumeJson(stored.chatgpt_harvested_resume)) {
        lastUsableResumeData = stored.chatgpt_harvested_resume;
        return stored.chatgpt_harvested_resume;
      }
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      // ignore
    }
    const harvested = await tryRecognizeResumeOnPage(tabId);
    if (isUsableResumeJson(harvested)) return harvested;
    await new Promise((r) => setTimeout(r, 800));
  }
  return tryRecognizeResumeOnPage(tabId);
}

function describeUnusableResume(rawText, data) {
  const preview = String(rawText || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
  if (!data || typeof data !== "object") {
    if (/"experience"|"name"|"profile"/.test(String(rawText || ""))) {
      return `Resume JSON was on screen but could not be recognized/parsed for file generation. Click “Save JSON now” or retry. Preview: "${preview}${preview.length >= 160 ? "…" : ""}"`;
    }
    if (/^\s*\{/.test(String(rawText || "").trim())) {
      return `ChatGPT JSON could not be recognized/parsed for file generation. Preview: "${preview}${preview.length >= 160 ? "…" : ""}"`;
    }
    return `ChatGPT did not return resume JSON (got text/HTML instead). Preview: "${preview}${preview.length >= 160 ? "…" : ""}"`;
  }
  if (looksLikeSchemaPlaceholderResume(data)) {
    return `ChatGPT returned schema placeholder text instead of a filled resume (e.g. "One summary paragraph…"). Retry the job after reload. Preview: "${preview}${preview.length >= 160 ? "…" : ""}"`;
  }
  // Mirror the minimum bar in isUsableResumeJson so the message is actionable.
  const missing = [];
  if (!String(data.name || "").trim()) missing.push("name");
  if (String(data.profile || "").trim().length < 40) missing.push("profile(<40 chars)");
  if (!Array.isArray(data.experience) || data.experience.length < 1) missing.push("experience");
  const missingCos = missingExperienceCompanies(data);
  if (missingCos.length) missing.push(`missingCompanies(${missingCos.join("; ")})`);
  const cutRoles = incompleteExperienceEntries(data);
  if (cutRoles.length) missing.push(`emptyRoles(${cutRoles.join("; ")})`);
  const thinRoles = underfilledExperienceEntries(data);
  if (thinRoles.length) missing.push(`thinRoles(${thinRoles.join("; ")})`);
  const cutBullets = truncatedBulletRoles(data);
  if (cutBullets.length) missing.push(`truncatedBullet(${cutBullets.join("; ")})`);
  const bullets = Array.isArray(data.experience)
    ? data.experience.reduce(
        (n, j) => n + (Array.isArray(j?.bullets) ? j.bullets.filter(Boolean).length : 0),
        0
      )
    : 0;
  if (bullets < 4) missing.push(`bullets(${bullets}<4)`);
  const avg =
    bullets > 0
      ? Math.round(
          (Array.isArray(data.experience)
            ? data.experience.reduce(
                (n, j) =>
                  n +
                  (Array.isArray(j?.bullets)
                    ? j.bullets.reduce((m, b) => m + String(b || "").trim().length, 0)
                    : 0),
                0
              )
            : 0) / bullets
        )
      : 0;
  if (avg > 0 && avg < 40) missing.push(`avgBulletLen(${avg}<40)`);
  if (missing.length) {
    return `Resume JSON recognized but incomplete for PDF (${missing.join(", ")}). Preview: "${preview}${preview.length >= 160 ? "…" : ""}"`;
  }
  return `Resume JSON not usable for file generation. Preview: "${preview}${preview.length >= 160 ? "…" : ""}"`;
}
let isRunning = false;
let keepAliveTimer = null;
/** Last usable resume object harvested during ChatGPT polling (survives messy page text). */
let lastUsableResumeData = null;
let batchControl = {
  pauseAfterCurrent: false,
  skipCurrent: false,
  stop: false,
  forceProceed: false
};
/** Next job's active/inactive probe, started during the previous job's chat reset. */
let inflightInactiveProbe = null;
/** Set after a workflow-start history wipe left one blank chat for the next send. */
let workflowBlankChatReady = false;

function startKeepAlive() {
  stopKeepAlive({ keepPdfRender: true });
  cancelPdfRenderIdleCleanup();
  // MV3 service workers can sleep during long ChatGPT waits; ping storage periodically.
  keepAliveTimer = setInterval(() => {
    chrome.storage.local.set({ generation_heartbeat: Date.now() }).catch(() => {});
  }, 15000);
  try {
    chrome.alarms.create("brightstar-tick", { periodInMinutes: 1 });
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    // alarms may be unavailable in some contexts
  }
}

function stopKeepAlive({ keepPdfRender = false } = {}) {
  if (keepAliveTimer) {
    clearInterval(keepAliveTimer);
    keepAliveTimer = null;
  }
  try {
    chrome.alarms.clear("brightstar-tick");
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    // alarms may be unavailable in some contexts
  }
  // Close the reused PDF tab shortly after a run ends (kept briefly for back-to-back Manual Bids).
  if (!keepPdfRender) schedulePdfRenderIdleCleanup(45000);
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm?.name === CSV_SOURCE_ALARM) {
    pollCsvSources({ reason: "alarm" }).catch(async (err) => {
      await saveCsvSourceSettings({
        lastStatus: `Poll failed: ${String(err?.message || err)}`
      }).catch(() => {});
    });
    return;
  }
  if (alarm?.name !== "brightstar-tick") return;
  (async () => {
    const data = await chrome.storage.local.get([
      "generation_heartbeat",
      BATCH_STATE_KEY,
      "generation_running",
      QUEUE_KEY,
      "batch_output_dir"
    ]);
    const batchState = data[BATCH_STATE_KEY];
    if (batchState !== "running") return;

    const age = Date.now() - Number(data.generation_heartbeat || 0);
    // Service worker died mid-batch: heartbeat goes stale while UI still says running.
    if (age > 90000 && !isRunning) {
      await setStatus("Batch heartbeat lost — auto-resuming from pending jobs…");
      const queue = Array.isArray(data[QUEUE_KEY]) ? data[QUEUE_KEY] : [];
      const now = Date.now();
      const fixed = queue.map((j) =>
        j.status === "running"
          ? applyQueueJobTiming(j, {
              status: "pending",
              error: "Auto-resumed after worker sleep"
            }, now)
          : j
      );
      await chrome.storage.local.set({
        [QUEUE_KEY]: fixed,
        generation_running: true,
        generation_heartbeat: Date.now()
      });
      const outputDir = await resolveOutputDir(data.batch_output_dir);
      isRunning = true;
      runBatchLoop(outputDir, { resumed: true }).catch(async (err) => {
        isRunning = false;
        await setStatus(`Auto-resume failed: ${String(err?.message || err)}`);
        await chrome.storage.local.set({ generation_running: false });
        await setBatchState("paused");
      });
    } else {
      await chrome.storage.local.set({ generation_heartbeat: Date.now() }).catch(() => {});
    }
  })().catch(() => {});
});

function safeSendResponse(sendResponse, payload) {
  try {
    sendResponse(payload);
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    // Popup may have closed; status is already in storage.
  }
}

const DETACHED_WINDOW_KEY = "detached_window_id";
const DETACHED_WINDOW_BOUNDS_KEY = "detached_window_bounds";
const DEFAULT_APP_WINDOW = { width: 580, height: 860 };

/** The docked panel reuses popup.html but needs the full-width layout. */
function configureSidePanel() {
  try {
    chrome.sidePanel
      ?.setOptions?.({ path: "popup.html?ctx=panel", enabled: true })
      ?.catch(() => {});
    chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: false })?.catch(() => {});
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    // Side panel is unsupported in this Chrome build.
  }
}

function sanitizeWindowBounds(bounds = {}) {
  const width = Math.min(Math.max(Number(bounds.width) || DEFAULT_APP_WINDOW.width, 420), 1400);
  const height = Math.min(Math.max(Number(bounds.height) || DEFAULT_APP_WINDOW.height, 560), 1400);
  const left = Number.isFinite(Number(bounds.left)) ? Math.round(Number(bounds.left)) : undefined;
  const top = Number.isFinite(Number(bounds.top)) ? Math.round(Number(bounds.top)) : undefined;
  return { width, height, ...(left != null ? { left } : {}), ...(top != null ? { top } : {}) };
}

async function rememberAppWindowBounds(windowId) {
  if (windowId == null) return;
  try {
    const win = await chrome.windows.get(windowId);
    if (!win || win.type !== "popup") return;
    await chrome.storage.local.set({
      [DETACHED_WINDOW_BOUNDS_KEY]: sanitizeWindowBounds({
        width: win.width,
        height: win.height,
        left: win.left,
        top: win.top
      })
    });
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    // Window may already be gone.
  }
}

/** Open (or focus) the bot as a dedicated popup app window. */
async function openBotAppWindow() {
  const stored = await chrome.storage.local.get([DETACHED_WINDOW_KEY, DETACHED_WINDOW_BOUNDS_KEY]);
  const existingId = stored[DETACHED_WINDOW_KEY];
  if (existingId != null) {
    try {
      await chrome.windows.update(existingId, { focused: true, drawAttention: true });
      return { ok: true, focused: true, windowId: existingId };
    } catch {
      await chrome.storage.local.remove(DETACHED_WINDOW_KEY).catch(() => {});
    }
  }

  const bounds = sanitizeWindowBounds(stored[DETACHED_WINDOW_BOUNDS_KEY] || DEFAULT_APP_WINDOW);
  const created = await chrome.windows.create({
    url: chrome.runtime.getURL("popup.html?ctx=window"),
    type: "popup",
    focused: true,
    ...bounds
  });
  if (created?.id != null) {
    await chrome.storage.local.set({ [DETACHED_WINDOW_KEY]: created.id });
  }
  return { ok: true, created: true, windowId: created?.id ?? null };
}

/** Move UI from detached window app → Chrome side panel on a normal browser window. */
async function dockToSidePanel(sourceWindowId = null) {
  if (typeof chrome.sidePanel?.open !== "function") {
    throw new Error("Side panel is not supported in this Chrome version.");
  }

  const normalWindows = await chrome.windows.getAll({ windowTypes: ["normal"] });
  const sourceId = sourceWindowId != null ? Number(sourceWindowId) : null;
  const target =
    normalWindows.find((w) => w.focused && w.id !== sourceId) ||
    normalWindows.find((w) => w.id !== sourceId) ||
    normalWindows[0];
  if (!target?.id) {
    throw new Error("Open a regular Chrome browser window first, then try again.");
  }

  await configureSidePanel();
  await chrome.sidePanel.open({ windowId: target.id });

  const stored = await chrome.storage.local.get(DETACHED_WINDOW_KEY);
  const detachedId = stored[DETACHED_WINDOW_KEY];
  const toClose = sourceId && detachedId === sourceId ? sourceId : detachedId;
  if (toClose != null) {
    await chrome.windows.remove(toClose).catch(() => {});
    await chrome.storage.local.remove(DETACHED_WINDOW_KEY).catch(() => {});
  }

  return { ok: true, windowId: target.id };
}

configureSidePanel();

const PANEL_SKIP_URL_RE =
  /^(chrome-extension:|chrome:|about:|https:\/\/(chatgpt\.com|chat\.openai\.com|claude\.ai|outlook\.(office|live)\.com|mail\.google\.com|www\.google\.com)\/)/i;

// A closed tab is no longer held (apply-tab-hold.js).
chrome.tabs.onRemoved.addListener((tabId) => {
  releaseApplyTab(tabId).catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== "complete") return;
  const url = tab?.url || "";
  if (!/^https?:\/\//i.test(url) || PANEL_SKIP_URL_RE.test(url)) return;
  if (!mightAutoOfferAutofillPanel(url)) return;
  (async () => {
    try {
      if (!(await isAutofillEnabled())) return;
      // Mount the green tab on ATS / apply URLs (collapsed) — do not wait for form probe.
      await showAutofillPanelOnTab(tabId, { expand: false });
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
  })();
});

chrome.windows.onRemoved.addListener((windowId) => {
  chrome.storage.local.get(DETACHED_WINDOW_KEY).then((data) => {
    if (data[DETACHED_WINDOW_KEY] === windowId) {
      chrome.storage.local.remove(DETACHED_WINDOW_KEY).catch(() => {});
    }
  });
});

if (chrome.windows.onBoundsChanged) {
  chrome.windows.onBoundsChanged.addListener((windowId) => {
    chrome.storage.local.get(DETACHED_WINDOW_KEY).then((data) => {
      if (data[DETACHED_WINDOW_KEY] === windowId) {
        rememberAppWindowBounds(windowId).catch(() => {});
      }
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  isRunning = false;
  stopKeepAlive();
  configureSidePanel();
  recoverInterruptedBatch("Ready.").then(resumeBatchIfInterrupted);
});

chrome.runtime.onStartup.addListener(() => {
  isRunning = false;
  stopKeepAlive();
  configureSidePanel();
  recoverInterruptedBatch("Ready.").then(resumeBatchIfInterrupted);
});

/**
 * @param {string} statusMessage
 * @param {{retryFailed?: boolean}} [options] retryFailed resets rows that hit the
 *   attempt ceiling so an explicit Start re-runs them.
 * @returns {Promise<boolean>} whether a batch was running when it was interrupted
 */
async function recoverInterruptedBatch(statusMessage = "Ready.", { retryFailed = false } = {}) {
  try {
    const data = await chrome.storage.local.get([QUEUE_KEY, BATCH_STATE_KEY, "generation_running"]);
    const queue = Array.isArray(data[QUEUE_KEY]) ? data[QUEUE_KEY] : [];
    const wasRunning = data[BATCH_STATE_KEY] === "running";
    let changed = false;
    const now = Date.now();
    const next = queue.map((j) => {
      if (j.status === "running") {
        changed = true;
        return applyQueueJobTiming(
          j,
          { status: "pending", error: "Interrupted — resuming" },
          now
        );
      }
      if (retryFailed && (j.status === "failed" || j.status === "error")) {
        changed = true;
        return { ...j, status: "pending", attempts: 0, error: "" };
      }
      return j;
    });
    const patch = {
      generation_running: false,
      generation_status: statusMessage,
      [BATCH_STATE_KEY]: "idle"
    };
    if (changed) patch[QUEUE_KEY] = next;
    await chrome.storage.local.set(patch);
    return wasRunning;
  } catch {
    await chrome.storage.local.set({
      generation_running: false,
      generation_status: statusMessage,
      [BATCH_STATE_KEY]: "idle"
    });
    return false;
  }
}

/** Chrome restarted / the worker was evicted mid-batch: pick the queue back up. */
async function resumeBatchIfInterrupted(wasRunning) {
  if (!wasRunning || isRunning) return;
  const data = await chrome.storage.local.get([QUEUE_KEY, "batch_output_dir"]);
  const queue = Array.isArray(data[QUEUE_KEY]) ? data[QUEUE_KEY] : [];
  const hasWork = queue.some(
    (j) => j.status === "pending" || (j.status === "error" && Number(j.attempts || 0) < MAX_JOB_ATTEMPTS)
  );
  if (!hasWork) return;

  isRunning = true;
  await setStatus("Resuming interrupted batch…");
  runBatchLoop(await resolveOutputDir(data.batch_output_dir), { resumed: true }).catch(async (err) => {
    isRunning = false;
    await setStatus(`Auto-resume failed: ${String(err?.message || err)}`);
    await chrome.storage.local.set({ generation_running: false });
    await setBatchState("paused");
  });
}

/**
 * Engine forced for the row being built right now (Codex → ChatGPT fallback, 2026-11-29).
 * Set only inside runAutoJob({ forceProvider }) and cleared in its finally, so every
 * helper of that row (tab, fresh chat, send, harvest, cover letter, chat cleanup)
 * uses that engine while the stored `ai_provider` stays unchanged.
 */
let rowAiProviderOverride = "";

async function getStoredAiProvider() {
  if (rowAiProviderOverride) return rowAiProviderOverride;
  const data = await chrome.storage.local.get([AI_PROVIDER_KEY]);
  return storedAiProvider(data[AI_PROVIDER_KEY]);
}

async function getOpenAiTab(provider) {
  const p = normalizeAiProvider(provider);
  const tabs = await chrome.tabs.query({});
  const chatTabs = tabs.filter((tab) => isAiProviderUrl(tab.url, p) && typeof tab.id === "number");
  if (!chatTabs.length) return null;

  chatTabs.sort((a, b) => {
    if (!!b.active !== !!a.active) return (b.active ? 1 : 0) - (a.active ? 1 : 0);
    return (b.lastAccessed || 0) - (a.lastAccessed || 0);
  });
  return chatTabs[0];
}

/**
 * Full automation must not stall on a missing tab: open the selected AI site
 * when none is present. Signed-out users still get a clear error from send.
 */
async function ensureAiTab(provider) {
  const p = normalizeAiProvider(provider || (await getStoredAiProvider()));
  if (isApiAiProvider(p)) {
    throw new Error(
      `${aiProviderLabel(p)} uses the API key in .env. Switch the AI engine to ChatGPT or Claude for a chat tab.`
    );
  }
  const label = aiProviderLabel(p);
  const existing = await getOpenAiTab(p);
  if (existing && typeof existing.id === "number") return existing;

  await setStatus(`No ${label} tab open — opening one…`);
  const tab = await chrome.tabs.create({ url: aiProviderHomeUrl(p), active: true });
  if (typeof tab?.id !== "number") {
    throw new Error(`Open ${label} in a browser tab first.`);
  }
  try {
    await withTimeout(waitForTabComplete(tab.id, 30000), 32000, `Timed out opening ${label}.`);
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    // Slow load is fine — the composer wait below covers it.
  }
  for (let i = 0; i < 40; i += 1) {
    const state = await readChatReadiness(tab.id, p);
    if (state.hasInput) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return chrome.tabs.get(tab.id);
}

const CODEX_ACCOUNT_MODEL = "gpt-5.3-codex";
const CODEX_QA_TIMEOUT_MS = 90 * 1000;
const CODEX_RESUME_TIMEOUT_MS = 4 * 60 * 1000;
// 12-06: 2 min was short for a letter on the long resume thread; a timeout retries once, then ChatGPT.
const CODEX_COVER_TIMEOUT_MS = 3 * 60 * 1000;

function withCodexResumeInstruction(prompt) {
  return `Return only the resume JSON object requested below. No markdown fences, no commentary.\n\n${String(prompt || "")}`;
}

function withCodexCoverInstruction(prompt) {
  return `Write only the cover letter plain text requested below. No JSON, no markdown fences, no commentary.\n\n${String(prompt || "")}`;
}

/** Any logged-in chatgpt.com tab can lend its session. Do not open the Codex app page. */
async function ensureChatGptSessionTab() {
  const tabs = await chrome.tabs.query({});
  const chatTabs = tabs.filter((tab) => isChatGptUrl(tab.url) && typeof tab.id === "number");
  chatTabs.sort((a, b) => {
    const aCodex = isCodexUrl(a.url) ? 1 : 0;
    const bCodex = isCodexUrl(b.url) ? 1 : 0;
    if (aCodex !== bCodex) return aCodex - bCodex;
    if (!!b.active !== !!a.active) return (b.active ? 1 : 0) - (a.active ? 1 : 0);
    return (b.lastAccessed || 0) - (a.lastAccessed || 0);
  });
  if (chatTabs[0]) return chatTabs[0];

  await setStatus("No ChatGPT tab open — opening one to use your account…");
  const tab = await chrome.tabs.create({ url: "https://chatgpt.com/", active: false });
  if (typeof tab?.id !== "number") {
    throw new Error("Sign in to ChatGPT in this browser, then try Codex again.");
  }
  try {
    await withTimeout(waitForTabComplete(tab.id, 30000), 32000, "Timed out opening ChatGPT.");
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* session fetch below reports a signed-out tab */
  }
  return chrome.tabs.get(tab.id);
}

/**
 * Ask Codex on the logged-in ChatGPT account. One backend request, no composer.
 * @returns {Promise<{ answer: string, conversationId: string, parentMessageId: string }>}
 */
async function askCodexWithChatGptSession(
  prompt,
  { conversationId = "", parentMessageId = "", timeoutMs = CODEX_QA_TIMEOUT_MS } = {}
) {
  const text = String(prompt || "").trim();
  if (!text) throw new Error("Enter or paste a question first.");
  const requestTimeoutMs = Number(timeoutMs) > 0 ? Number(timeoutMs) : CODEX_QA_TIMEOUT_MS;
  const tab = await ensureChatGptSessionTab();
  if (typeof tab?.id !== "number") {
    throw new Error("Sign in to ChatGPT in this browser, then try Codex again.");
  }

  let results;
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["chatgpt-sentinel.js", "codex-stream.js"]
    });
    results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      args: [
        text,
        String(conversationId || ""),
        String(parentMessageId || ""),
        CODEX_ACCOUNT_MODEL,
        requestTimeoutMs
      ],
      func: async (fullPrompt, priorConversationId, priorParentId, model, requestTimeout) => {
        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const origin = location.origin.includes("openai.com") ? "https://chat.openai.com" : "https://chatgpt.com";
        const readCookie = (name) => {
          const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
          return match ? decodeURIComponent(match[1]) : "";
        };
        const fetchWithTimeout = async (url, opts = {}, ms = 90000) => {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), ms);
          try {
            return await fetch(url, { ...opts, signal: ctrl.signal });
          } finally {
            clearTimeout(timer);
          }
        };
        const decodeAccountId = (token) => {
          try {
            const part = String(token || "").split(".")[1] || "";
            const json = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
            const auth = json?.["https://api.openai.com/auth"] || {};
            return String(auth.chatgpt_account_id || auth.account_id || "").trim();
          } catch {
            return "";
          }
        };

        let token = "";
        let accountId = "";
        for (const sessionUrl of [`${origin}/api/auth/session`, "/api/auth/session"]) {
          try {
            const session = await fetchWithTimeout(sessionUrl, { credentials: "include" }, 8000).then((r) =>
              r.json()
            );
            token = session?.accessToken || session?.access_token || "";
            accountId = String(
              session?.account?.id || session?.account?.account_id || session?.chatgpt_account_id || ""
            ).trim();
            if (token) break;
          } catch (err) {
            globalThis.__bbSwallow?.(err);
            /* try the next session URL */
          }
        }
        if (token && !accountId) accountId = decodeAccountId(token);
        if (!token) {
          return { ok: false, error: "Sign in to ChatGPT in this browser, then try Codex again." };
        }

        const headers = {
          Authorization: `Bearer ${token}`,
          Accept: "text/event-stream",
          "Content-Type": "application/json",
          "oai-language": "en-US"
        };
        if (accountId) headers["ChatGPT-Account-ID"] = accountId;
        const deviceId = readCookie("oai-did");
        if (deviceId) headers["OAI-Device-Id"] = deviceId;

        const authHeaders = {
          Authorization: headers.Authorization,
          Accept: "application/json",
          "Content-Type": "application/json",
          "oai-language": "en-US"
        };
        if (headers["ChatGPT-Account-ID"]) authHeaders["ChatGPT-Account-ID"] = headers["ChatGPT-Account-ID"];
        if (headers["OAI-Device-Id"]) authHeaders["OAI-Device-Id"] = headers["OAI-Device-Id"];
        try {
          const sentinel = globalThis.__brightstarSentinel;
          let prepareToken = "";
          try {
            const prepRes = await fetchWithTimeout(
              `${origin}/backend-api/sentinel/chat-requirements/prepare`,
              { method: "POST", credentials: "include", headers: authHeaders, body: "{}" },
              20000
            );
            if (prepRes.ok) {
              const prep = await prepRes.json();
              prepareToken = String(prep?.prepare_token || prep?.token || prep?.p || "").trim();
            }
          } catch (err) {
            globalThis.__bbSwallow?.(err);
            /* the requirements call can still run */
          }
          const proofSeed = prepareToken || (sentinel?.getRequirementsToken ? sentinel.getRequirementsToken(navigator.userAgent) : "");
          if (!proofSeed) {
            return { ok: false, error: "Codex could not start the ChatGPT account check. Reload the extension and try again." };
          }
          const reqRes = await fetchWithTimeout(
            `${origin}/backend-api/sentinel/chat-requirements`,
            {
              method: "POST",
              credentials: "include",
              headers: authHeaders,
              body: JSON.stringify({ p: proofSeed })
            },
            20000
          );
          if (!reqRes.ok) {
            const raw = await reqRes.text();
            return {
              ok: false,
              error: `Codex error (HTTP ${reqRes.status}): ${raw.slice(0, 220) || "ChatGPT blocked the account check."}`
            };
          }
          const req = await reqRes.json();
          if (req?.token) headers["OpenAI-Sentinel-Chat-Requirements-Token"] = String(req.token);
          const pow = req?.proofofwork || {};
          if (pow.required && pow.seed && pow.difficulty) {
            if (!sentinel?.solvePow) {
              return { ok: false, error: "Codex could not solve the ChatGPT account check. Reload the extension and try again." };
            }
            const proof = sentinel.solvePow(String(pow.seed), String(pow.difficulty), navigator.userAgent);
            if (proof) headers["OpenAI-Sentinel-Proof-Token"] = proof;
          }
        } catch (err) {
          return { ok: false, error: `Codex request failed: ${String(err?.message || err)}` };
        }

        const messageId = crypto.randomUUID();
        const parent = String(priorParentId || "").trim() || crypto.randomUUID();
        const body = {
          action: "next",
          messages: [
            {
              id: messageId,
              author: { role: "user" },
              content: { content_type: "text", parts: [fullPrompt] },
              metadata: {}
            }
          ],
          parent_message_id: parent,
          model,
          timezone_offset_min: new Date().getTimezoneOffset(),
          conversation_mode: { kind: "primary_assistant" },
          force_use_sse: true,
          history_and_training_disabled: false
        };
        const existingConversation = String(priorConversationId || "").trim();
        if (existingConversation) body.conversation_id = existingConversation;

        let response;
        try {
          response = await fetchWithTimeout(
            `${origin}/backend-api/conversation`,
            {
              method: "POST",
              credentials: "include",
              headers,
              body: JSON.stringify(body)
            },
            Number(requestTimeout) > 0 ? Number(requestTimeout) : 90000
          );
        } catch (err) {
          return { ok: false, error: `Codex request failed: ${String(err?.message || err)}` };
        }

        if (!response.ok) {
          const raw = await response.text();
          let message = raw.slice(0, 240);
          try {
            const parsed = JSON.parse(raw);
            message = parsed?.detail || parsed?.error?.message || parsed?.message || message;
          } catch (err) {
            globalThis.__bbSwallow?.(err);
            /* keep the raw slice */
          }
          if (response.status === 403 && /unusual activity/i.test(message)) {
            message += " Open chatgpt.com while signed in, wait a minute, then try again.";
          }
          if (response.status === 429 && !/rate limit|too many requests/i.test(message)) {
            message = `rate limit: ${message || "ChatGPT asked us to slow down."}`;
          }
          return { ok: false, error: `Codex error (HTTP ${response.status}): ${message}` };
        }

        const reader = response.body?.getReader?.();
        if (!reader) return { ok: false, error: "Codex returned no stream." };
        const decoder = new TextDecoder();
        const streamApi = globalThis.__brightstarCodexStream;
        if (typeof streamApi?.createAccumulator !== "function") {
          return { ok: false, error: "Codex stream reader missing. Reload the extension and try again." };
        }
        // Reads every event format (snapshots, bare deltas, batched patches) until the stream ends.
        const acc = streamApi.createAccumulator();
        let buffer = "";
        while (true) {
          const step = await reader.read();
          if (step.done) break;
          buffer += decoder.decode(step.value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith("data:")) continue;
            acc.takeData(trimmed.slice(5));
          }
        }
        buffer += decoder.decode();
        for (const line of buffer.split("\n")) {
          const trimmed = line.trim();
          if (trimmed.startsWith("data:")) acc.takeData(trimmed.slice(5));
        }
        const out = acc.result();
        const answer = String(out.text || "").trim();
        const conversationOut = out.conversationId || existingConversation;
        const parentOut = out.messageId;
        if (!answer) {
          await sleep(0);
          return { ok: false, error: "Codex returned an empty answer. Try again." };
        }
        return {
          ok: true,
          answer,
          complete: Boolean(out.complete),
          finishType: String(out.finishType || ""),
          conversationId: conversationOut,
          parentMessageId: parentOut || messageId
        };
      }
    });
  } catch (err) {
    throw new Error(`Codex request failed: ${String(err?.message || err)}`);
  }

  const row = results?.[0]?.result;
  if (!row?.ok) {
    throw new Error(String(row?.error || "Codex returned an empty answer. Try again."));
  }
  return {
    answer: String(row.answer || "").trim(),
    complete: row.complete !== false,
    finishType: String(row.finishType || ""),
    conversationId: String(row.conversationId || ""),
    parentMessageId: String(row.parentMessageId || ""),
    tabId: tab.id
  };
}

/**
 * One Codex thread for this job's resume, retries, and cover letter.
 * Screening questions keep the 90s timeout; file calls pass a longer one.
 */
async function askCodexForFiles(prompt, thread, { timeoutMs, kind = "resume" } = {}) {
  const state = thread && typeof thread === "object" ? thread : {};
  const text =
    kind === "cover" ? withCodexCoverInstruction(prompt) : withCodexResumeInstruction(prompt);
  const ask = async ({ fresh = false } = {}) => {
    // The account's message limit ("You've reached our limit of messages per 24 hours…"), as
    // an error or as the reply itself, is a rate limit for the batch, not a failed build.
    const asked = await askCodexWithChatGptSession(text, {
      conversationId: fresh ? "" : state.conversationId || "",
      parentMessageId: fresh ? "" : state.parentMessageId || "",
      timeoutMs
    }).catch((askErr) => {
      throw aiMessageLimitError("Codex", String(askErr?.message || askErr)) || askErr;
    });
    const limitErr = aiMessageLimitError("Codex", asked.answer);
    if (limitErr) throw limitErr;
    if (typeof asked.tabId === "number") state.tabId = asked.tabId;
    // A fresh retry thread never replaces the job's resume thread (later Q&A continues it).
    if (fresh) return asked;
    if (asked.conversationId) state.conversationId = asked.conversationId;
    if (asked.parentMessageId) state.parentMessageId = asked.parentMessageId;
    if (state.conversationId) {
      await chrome.storage.local
        .set({
          last_ai_chat_id: state.conversationId,
          last_ai_provider: AI_PROVIDERS.CODEX,
          last_ai_chat_ids: [state.conversationId]
        })
        .catch(() => {});
    }
    return asked;
  };
  if (kind !== "cover") return (await ask()).answer;

  // Cover letter: only a finished letter counts (#92 Marlabs: 84 words, cut mid-sentence).
  let asked = await ask();
  let check = coverLetterCompleteness(extractCoverLetterText(asked.answer) || asked.answer);
  if (check.ok) return asked.answer;
  await setStatus(
    `Codex cover letter incomplete (${check.reason}${asked.complete ? "" : ", stream not finished"}) — asking Codex once more…`
  );
  asked = await ask({ fresh: true });
  check = coverLetterCompleteness(extractCoverLetterText(asked.answer) || asked.answer);
  if (check.ok) return asked.answer;
  const err = new Error(`Codex cover letter incomplete after a retry (${check.reason}, ${check.words} words)`);
  err.coverIncomplete = true;
  throw err;
}

/**
 * Codex could not write a finished letter for this row: write it in a fresh ChatGPT chat
 * (the stored engine stays Codex). Returns the letter text or "".
 */
async function writeCoverLetterInChatGptTab(coverPrompt) {
  const tab = await ensureChatGptSessionTab();
  if (typeof tab?.id !== "number") return "";
  await focusTabForInput(tab.id).catch(() => {});
  await waitOutChatGptRateLimit(tab.id).catch(() => {});
  let reply = "";
  try {
    reply = await automateChatGpt(tab.id, coverPrompt, {
      provider: AI_PROVIDERS.CHATGPT,
      newChat: true,
      expectResumeJson: false,
      rememberGlobalChat: false,
      statusLabel: "Codex letter incomplete — writing the cover letter in ChatGPT…"
    });
  } catch (err) {
    if (!/never started a reply/i.test(String(err?.message || err))) throw err;
    reply = await rescueCoverLetterAfterSendFail(tab.id, AI_PROVIDERS.CHATGPT);
    if (!reply) throw err;
  }
  const fromReply = extractCoverLetterText(reply);
  if (fromReply && looksLikeCoverLetterBody(fromReply)) return fromReply;
  const latest = await readLatestAssistantPlainText(tab.id);
  return extractCoverLetterText(latest) || String(latest || "").trim();
}

/** Let later Codex screening questions continue the resume thread for this job. */
async function rememberCodexFileThread(jobMeta, profileId, person, thread) {
  const conversationId = String(thread?.conversationId || "").trim();
  if (!conversationId) return;
  const jobKey = buildCustomQaJobKey(profileId || person?.id || "", {
    jdLink: jobMeta?.jdLink || "",
    jobTitle: jobMeta?.jobTitle || jobMeta?.title || "",
    companyName: jobMeta?.companyName || jobMeta?.company || ""
  });
  if (!jobKey) return;
  await markCustomQaAgentSession(jobKey, {
    seeded: true,
    engine: "codex",
    conversationId,
    parentMessageId: String(thread?.parentMessageId || "")
  }).catch(() => null);
}

function formatEngineQaQuestion(question, { choice = false } = {}) {
  const label = String(question?.label || "").trim();
  if (!label) return "";
  const options = Array.isArray(question?.options)
    ? question.options.map((o) => String(o || "").trim()).filter(Boolean)
    : [];
  if (choice && options.length) {
    return (
      `${label}\n\nChoose exactly one of these options. Reply with the option text only:\n` +
      options.map((o) => `- ${o}`).join("\n")
    );
  }
  return label;
}

/**
 * Apply Q&A engines that answered with a message-limit notice ("You've reached our limit of
 * messages per 24 hours"): not asked again for a while, so a limited account is not sent every
 * leftover question of every form (12-01). Kept in memory only; a worker restart asks once more.
 */
const CUSTOM_QA_LIMIT_HOLD_MS = 15 * 60 * 1000;
const customQaLimitedUntil = { codex: 0, tab: 0 };

function customQaLimitHoldError(engineLabel) {
  return new Error(`${engineLabel} is at its message limit — not asked again for a few minutes.`);
}

async function askCustomQaEngineOnce(
  questionText,
  preferredEngine,
  { bankQuestion = "", shouldAbort = null } = {}
) {
  const text = String(questionText || "").trim();
  if (!text) return { answer: "", source: "" };
  const bankLabel = String(bankQuestion || text).trim() || text;
  let engine = normalizeCustomQaEngine(preferredEngine) || (await getStoredCustomQaEngine());
  if (engine === "openai") engine = "codex";

  const tryCodex = async ({ freshThread = false } = {}) => {
    if (Date.now() < customQaLimitedUntil.codex) throw customQaLimitHoldError("Codex");
    const prep = await prepareCustomQaAsk({ question: text, skipBank: true, engine: "codex" });
    // A retry starts a new Codex thread (full JD + profile seed) instead of the job's thread.
    let asked;
    try {
      asked = await askCodexWithChatGptSession(
        freshThread ? prep.seedPrompt || prep.prompt : prep.prompt,
        freshThread
          ? {}
          : { conversationId: prep.codexConversationId, parentMessageId: prep.codexParentMessageId }
      );
    } catch (err) {
      if (isAiMessageLimitText(String(err?.message || err).slice(0, 400))) {
        customQaLimitedUntil.codex = Date.now() + CUSTOM_QA_LIMIT_HOLD_MS;
      }
      throw err;
    }
    if (isAiMessageLimitText(asked.answer)) {
      customQaLimitedUntil.codex = Date.now() + CUSTOM_QA_LIMIT_HOLD_MS;
    }
    const fresh = extractFreshCustomQaAnswer(asked.answer, { prompt: prep.prompt });
    const cleaned = fresh || cleanCustomQaAnswer(asked.answer);
    if (!cleaned) throw new Error("Codex returned an empty answer.");
    await markCustomQaAgentSession(prep.jobKey, {
      seeded: true,
      engine: "codex",
      conversationId: asked.conversationId,
      parentMessageId: asked.parentMessageId
    }).catch(() => null);
    await saveCustomQaAnswer({ question: bankLabel, answer: cleaned, source: "codex" }).catch(() => null);
    return { answer: cleaned, source: "codex" };
  };

  const tryAiTab = async () => {
    const prep = await prepareCustomQaAsk({ question: text, skipBank: true, engine: "chatgpt" });
    const provider = await getStoredAiProvider();
    const providerLabel = aiProviderLabel(provider);
    const reuseChat = Boolean(prep.reuseChat);
    if (Date.now() < customQaLimitedUntil.tab) throw customQaLimitHoldError(providerLabel);
    const tab = await ensureAiTab(provider);
    let raw;
    try {
      raw = await automateChatGpt(tab.id, prep.prompt, {
        newChat: !reuseChat,
        expectResumeJson: false,
        replyKind: "answer",
        statusLabel: reuseChat
          ? `Apply Q&A follow-up via ${providerLabel}…`
          : `Apply Q&A via ${providerLabel}…`
      });
    } catch (err) {
      if (err?.code === "ai_service_notice" && err.messageLimit) {
        customQaLimitedUntil.tab = Date.now() + CUSTOM_QA_LIMIT_HOLD_MS;
      }
      throw err;
    }
    const answer = extractFreshCustomQaAnswer(raw, { prompt: prep.prompt }) || cleanCustomQaAnswer(raw);
    if (!answer) throw new Error(`${providerLabel} returned an empty answer.`);
    await markCustomQaAgentSession(prep.jobKey, { seeded: true }).catch(() => null);
    const answerSource = provider === AI_PROVIDERS.CLAUDE ? "claude" : "chatgpt";
    await saveCustomQaAnswer({ question: bankLabel, answer, source: answerSource }).catch(() => null);
    return { answer, source: answerSource };
  };

  // Codex first for application questions (user 2026-11-22); every other method stays
  // available: the "chatgpt" engine uses the AI tab directly, and when Codex fails twice
  // (job thread, then a new thread) the AI tab is still the fallback, as before.
  if (engine === "chatgpt") {
    return tryAiTab();
  }
  // Both Codex attempts share one deadline (12-03: a hung Codex call held the row forever);
  // Pause / Stop / Skip end the wait at once (no AI tab fallback then).
  const codexDeadlineAt = Date.now() + CODEX_QA_TOTAL_DEADLINE_MS;
  const runCodex = (opts) =>
    raceWithDeadline(() => tryCodex(opts), {
      timeoutMs: codexDeadlineAt - Date.now(),
      shouldAbort: typeof shouldAbort === "function" ? shouldAbort : () => false,
      label: "Codex"
    });
  const afterCodexError = async (err, note) => {
    if (err?.code === "deadline_aborted") throw err;
    if (err?.code === "deadline_timeout") {
      await setStatus(`Apply Q&A: ${String(err.message)} Falling back to AI tab…`).catch(() => {});
      const fallback = await tryAiTab();
      return { ...fallback, codexTimedOut: true };
    }
    await setStatus(note).catch(() => {});
    return null;
  };
  try {
    return await runCodex();
  } catch (err) {
    const handled = await afterCodexError(
      err,
      `Apply Q&A: Codex failed (${String(err?.message || err)}). Retrying Codex on a new thread…`
    );
    if (handled) return handled;
  }
  try {
    return await runCodex({ freshThread: true });
  } catch (err) {
    if (err?.code === "deadline_aborted" || err?.code === "deadline_timeout") {
      return afterCodexError(err, "");
    }
    await setStatus(
      `Apply Q&A: Codex failed again (${String(err?.message || err)}). Falling back to AI tab…`
    ).catch(() => {});
    return tryAiTab();
  }
}

/** Batch hosted recovery: answer leftover screening questions via Codex or AI tab. */
setCustomQaEngineAsker(async (questions = [], { choice = false, engine = "" } = {}) => {
  const list = (Array.isArray(questions) ? questions : [])
    .filter((q) => q?.id && !shouldExcludeFromAi(q.label, q.options))
    .slice(0, 8);
  const preferred = normalizeCustomQaEngine(engine) || (await getStoredCustomQaEngine());
  // Pause / Stop / Skip pressed while waiting on Codex ends this call (12-03).
  const shouldAbort = batchControlAbortCheck(() => batchControl);
  let codexTimedOut = false;
  const out = [];
  for (const q of list) {
    if (shouldAbort()) break;
    const promptText = formatEngineQaQuestion(q, { choice });
    if (!promptText || !q?.id) continue;
    try {
      // After one Codex timeout the rest of this form goes straight to the AI tab fallback.
      const result = await askCustomQaEngineOnce(promptText, codexTimedOut ? "chatgpt" : preferred, {
        bankQuestion: String(q.label || "").trim(),
        shouldAbort
      });
      if (result?.codexTimedOut) codexTimedOut = true;
      const { answer, source } = result || {};
      if (!answer) continue;
      out.push({
        id: q.id,
        answer,
        source: source || preferred,
        options: Array.isArray(q.options) ? q.options : []
      });
    } catch (err) {
      if (err?.code === "deadline_aborted") {
        await setStatus("Apply Q&A: Codex wait stopped (Pause / Stop).").catch(() => {});
        break;
      }
      if (err?.code === "deadline_timeout") codexTimedOut = true;
      await setStatus(
        `Apply Q&A skipped for “${String(q.label || "").slice(0, 60)}”: ${String(err?.message || err)}`
      ).catch(() => {});
    }
  }
  return out;
});

async function getOpenChatGptTab() {
  return getOpenAiTab(AI_PROVIDERS.CHATGPT);
}

async function setStatus(status) {
  await chrome.storage.local.set({ generation_status: status });
}

/** Fire-and-forget Slack alert; never throws into the batch loop. */
async function trySlackAlert(opts) {
  try {
    const data = await chrome.storage.local.get(["slack_webhook_url", "dashboard_public_url"]);
    const webhookUrl = String(data.slack_webhook_url || "").trim();
    if (!webhookUrl) return false;
    const person = await getActivePerson().catch(() => null);
    const dash = String(data.dashboard_public_url || "").trim();
    await notifySlackAlert({
      webhookUrl,
      personLabel: person?.label || person?.name || "",
      footer: dash.startsWith("https://") ? `👉 Open Mission Control: ${dash}` : "",
      ...opts
    });
    return true;
  } catch {
    return false;
  }
}

/** Per-job Slack status (done / failed / retry). Never throws. */
async function trySlackJobStatus(opts) {
  try {
    const data = await chrome.storage.local.get(["slack_webhook_url", "slack_level"]);
    if (!slackKindAllowed(data.slack_level, "job")) return false; // only alerts that need a person
    const webhookUrl = String(data.slack_webhook_url || "").trim();
    if (!webhookUrl) return false;
    const person = await getActivePerson().catch(() => null);
    await notifySlackJobStatus({
      webhookUrl,
      personLabel: person?.label || person?.name || "",
      ...opts
    });
    return true;
  } catch {
    return false;
  }
}

async function queueSlackProgress(queue) {
  const list = Array.isArray(queue) ? queue : await getQueue();
  return {
    done: list.filter((j) => j.status === "done").length,
    failed: list.filter((j) => j.status === "failed").length,
    remaining: list.filter((j) => ["pending", "running", "error"].includes(j.status)).length,
    total: list.length
  };
}

async function trySlackBatchComplete(summary) {
  try {
    const data = await chrome.storage.local.get(["slack_webhook_url", "slack_level"]);
    if (!slackKindAllowed(data.slack_level, "batch")) return false; // only alerts that need a person
    const webhookUrl = String(data.slack_webhook_url || "").trim();
    if (!webhookUrl) return false;
    const person = await getActivePerson().catch(() => null);
    await notifySlackBatchComplete({
      webhookUrl,
      personLabel: person?.label || person?.name || "",
      ...summary
    });
    return true;
  } catch (err) {
    throw err;
  }
}

async function trySlackDuplicates(duplicates, sheetLinkCount) {
  try {
    const data = await chrome.storage.local.get(["slack_webhook_url", "slack_level"]);
    if (!slackKindAllowed(data.slack_level, "duplicates")) return false; // only alerts that need a person
    const webhookUrl = String(data.slack_webhook_url || "").trim();
    if (!webhookUrl || !duplicates?.length) return false;
    const person = await getActivePerson().catch(() => null);
    await notifySlackDuplicates({
      webhookUrl,
      duplicates,
      sheetLinkCount,
      personLabel: person?.label || person?.name || ""
    });
    return true;
  } catch {
    return false;
  }
}

async function getSheetConfig() {
  const person = await getActivePerson().catch(() => null);
  const personCfg = person?.id ? await getPersonSheetConfig(person.id).catch(() => ({})) : {};
  const data = await chrome.storage.local.get(["spreadsheet_url", "sheets_web_app_url"]);
  // Shared workbook first; legacy per-person URLs remain a fallback for older installs.
  const spreadsheetUrl = String(
    data.spreadsheet_url || personCfg.spreadsheetUrl || person?.spreadsheetUrl || ""
  ).trim();
  const webAppUrl = String(
    data.sheets_web_app_url || personCfg.sheetsWebAppUrl || person?.sheetsWebAppUrl || ""
  ).trim();
  const sheetTabName = resolveSheetTabNameForPerson({
    ...(person || {}),
    sheetTabName: personCfg.sheetTabName || person?.sheetTabName || ""
  });
  return { spreadsheetUrl, webAppUrl, sheetTabName };
}

/**
 * Email Bid: run a prompt on the AI tab and wait for contacts or draft JSON.
 * @param {string} prompt
 * @param {{ company?: string, harvest?: "contacts"|"draft" }} [opts]
 */
/**
 * Track ChatGPT/Claude conversation ids created during Email Bid prepare so
 * they can be deleted after send (when "Delete AI chat after job" is on).
 * @param {{ tabId?: number|null, chatIds?: string[] }} tracked
 * @param {number} tabId
 * @param {string} chatId
 */
function trackEmailBidAiChat(tracked, tabId, chatId) {
  if (!tracked || typeof tracked !== "object") return;
  if (typeof tabId === "number") tracked.tabId = tabId;
  const id = String(chatId || "").trim();
  if (!id) return;
  if (!Array.isArray(tracked.chatIds)) tracked.chatIds = [];
  if (!tracked.chatIds.includes(id)) tracked.chatIds.push(id);
}

const EMAIL_BID_PENDING_AI_CHATS_KEY = "email_bid_pending_ai_chats";

/** Persist prepare-time chat ids until Confirm & Send / Open in Outlook. */
async function saveEmailBidPendingAiChats(tracked = {}) {
  const chatIds = [
    ...new Set((Array.isArray(tracked?.chatIds) ? tracked.chatIds : []).map(String).filter(Boolean))
  ];
  const tabId = typeof tracked?.tabId === "number" ? tracked.tabId : null;
  try {
    if (!chatIds.length && tabId == null) {
      await chrome.storage.local.remove(EMAIL_BID_PENDING_AI_CHATS_KEY);
      return;
    }
    const prev = await chrome.storage.local.get(EMAIL_BID_PENDING_AI_CHATS_KEY);
    const old = prev[EMAIL_BID_PENDING_AI_CHATS_KEY] || {};
    const merged = [
      ...new Set([...(Array.isArray(old.chatIds) ? old.chatIds : []), ...chatIds].map(String).filter(Boolean))
    ].slice(-12);
    await chrome.storage.local.set({
      [EMAIL_BID_PENDING_AI_CHATS_KEY]: {
        tabId: tabId ?? (typeof old.tabId === "number" ? old.tabId : null),
        chatIds: merged,
        savedAt: Date.now()
      }
    });
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* ignore */
  }
}

async function loadEmailBidPendingAiChats() {
  try {
    const data = await chrome.storage.local.get(EMAIL_BID_PENDING_AI_CHATS_KEY);
    const pending = data[EMAIL_BID_PENDING_AI_CHATS_KEY] || {};
    return {
      tabId: typeof pending.tabId === "number" ? pending.tabId : null,
      chatIds: (Array.isArray(pending.chatIds) ? pending.chatIds : []).map(String).filter(Boolean)
    };
  } catch {
    return { tabId: null, chatIds: [] };
  }
}

/**
 * Sidebar leftovers from Email Bid (contacts + outreach draft). ChatGPT titles
 * often look like "Find hiring contacts" / "Find Salesforce Recruiters".
 */
async function collectEmailBidChatIdsFromSidebar(tabId, provider) {
  const p = normalizeAiProvider(provider || (await getStoredAiProvider()));
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      args: [p],
      func: (site) => {
        const re =
          /find\s+(hiring\s+)?contacts|find\s+.+\s+recruiters|hiring\s+outreach|write\s+hiring\s+outreach|hiring\s+contact\s+search|research\s+contacts|outreach\s+contacts|email\s+bid|contact\s+research|salesforce\s+recruiters/i;
        const out = [];
        const seen = new Set();
        const hrefRe = site === "claude" ? /\/chat\/([a-f0-9-]+)/i : /\/c\/([a-zA-Z0-9_-]+)/;
        const sel = site === "claude" ? 'a[href*="/chat/"]' : 'a[href*="/c/"]';
        for (const a of document.querySelectorAll(sel)) {
          const href = String(a.getAttribute("href") || a.href || "");
          const id = (href.match(hrefRe) || [])[1] || "";
          if (!id || seen.has(id)) continue;
          const title = String(a.textContent || "")
            .replace(/\s+/g, " ")
            .trim();
          if (!title || !re.test(title)) continue;
          seen.add(id);
          out.push(id);
          if (out.length >= 16) break;
        }
        return out;
      }
    });
    return (Array.isArray(results?.[0]?.result) ? results[0].result : [])
      .map((id) => String(id || "").trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Remove AI chats used for the last Email Bid (tracked ids + matching sidebar
 * titles). Respects "Delete AI chat after job". Called after send / open web.
 */
async function cleanupEmailBidAiChats(tracked = {}, { sweepSidebar = true, quiet = false } = {}) {
  const pending = await loadEmailBidPendingAiChats();
  const preferredTab =
    typeof tracked?.tabId === "number"
      ? tracked.tabId
      : typeof pending.tabId === "number"
        ? pending.tabId
        : null;
  const tabId = await resolveAiTabForCleanup(preferredTab);
  if (typeof tabId !== "number") {
    try {
      await chrome.storage.local.remove(EMAIL_BID_PENDING_AI_CHATS_KEY);
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
    return { ok: true, via: "no-tab" };
  }

  const provider = await getStoredAiProvider();
  const ids = [];
  const pushId = (v) => {
    const id = String(v || "").trim();
    if (id && !ids.includes(id)) ids.push(id);
  };
  (Array.isArray(tracked?.chatIds) ? tracked.chatIds : []).forEach(pushId);
  pending.chatIds.forEach(pushId);

  if (sweepSidebar) {
    try {
      const fromApi = await collectBotChatIdsFromConversationsApi(tabId, provider, {
        includeEmailBid: true,
        limit: 20
      });
      fromApi.forEach(pushId);
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
    try {
      const fromSidebar = await collectEmailBidChatIdsFromSidebar(tabId, provider);
      fromSidebar.forEach(pushId);
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
  }

  if (!(await isDeleteAiChatHistoryEnabled())) {
    try {
      if (ids.length) {
        const stored = await chrome.storage.local.get(["last_ai_chat_id", "last_ai_chat_ids"]);
        const prev = Array.isArray(stored.last_ai_chat_ids) ? stored.last_ai_chat_ids : [];
        const kept = prev.map(String).filter((id) => id && !ids.includes(id));
        const patch = { last_ai_chat_ids: kept };
        if (ids.includes(String(stored.last_ai_chat_id || ""))) {
          patch.last_ai_chat_id = kept[kept.length - 1] || "";
        }
        await chrome.storage.local.set(patch);
      }
      await chrome.storage.local.remove(EMAIL_BID_PENDING_AI_CHATS_KEY);
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
    await setStatus("Keeping AI chat history (Delete AI chat after job is off).");
    return { ok: true, via: "skipped-toggle-off" };
  }

  if (!ids.length) {
    try {
      await chrome.storage.local.remove(EMAIL_BID_PENDING_AI_CHATS_KEY);
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
    return { ok: true, via: "nothing-to-delete" };
  }

  if (!quiet) {
    await setStatus(
      `Email Bid · removing AI chat${ids.length > 1 ? `s (${ids.length})` : ""}…`
    );
  }
  const failed = [];
  for (let i = 0; i < ids.length; i += 1) {
    const id = ids[i];
    try {
      await deleteCurrentAiConversation(tabId, {
        chatId: id,
        skipExtras: true,
        leaveBlank: false
      });
    } catch {
      failed.push(id);
    }
  }
  try {
    await ensureFreshChat(tabId, provider);
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* ignore */
  }
  try {
    const stored = await chrome.storage.local.get(["last_ai_chat_id", "last_ai_chat_ids"]);
    const prev = Array.isArray(stored.last_ai_chat_ids) ? stored.last_ai_chat_ids : [];
    const kept = prev
      .map(String)
      .filter((id) => id && !ids.includes(id))
      .concat(failed);
    const patch = { last_ai_chat_ids: [...new Set(kept)].slice(-8) };
    if (ids.includes(String(stored.last_ai_chat_id || ""))) {
      patch.last_ai_chat_id =
        failed[0] || patch.last_ai_chat_ids[patch.last_ai_chat_ids.length - 1] || "";
    }
    await chrome.storage.local.set(patch);
    if (!failed.length && !patch.last_ai_chat_ids.length) {
      await chrome.storage.local.remove(["last_ai_chat_id", "last_ai_provider", "last_ai_chat_ids"]);
    }
    if (failed.length) {
      await chrome.storage.local.set({
        [EMAIL_BID_PENDING_AI_CHATS_KEY]: {
          tabId,
          chatIds: failed,
          savedAt: Date.now()
        }
      });
    } else {
      await chrome.storage.local.remove(EMAIL_BID_PENDING_AI_CHATS_KEY);
    }
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* ignore */
  }
  if (failed.length) {
    if (!quiet) await setStatus(`Email Bid chat cleanup partial — ${failed.length} left.`);
    return { ok: false, via: "partial", failed };
  }
  if (!quiet) await setStatus("Email Bid · AI chat history cleared.");
  return { ok: true, via: "ok", chatIds: ids };
}

/**
 * One-shot sweep of leftover bot + Email Bid AI chats (popup "Clean leftover AI chats").
 * Uses the same gather + delete + verify path as post-job cooldown.
 */
async function cleanupLeftoverAiChats({ quiet = false } = {}) {
  const provider = await getStoredAiProvider();
  const label = aiProviderLabel(provider);
  const tabId = await resolveAiTabForCleanup(null);
  if (typeof tabId !== "number") {
    return { ok: false, error: `no-${label.toLowerCase()}-tab`, via: "no-tab" };
  }
  if (!(await isDeleteAiChatHistoryEnabled())) {
    if (!quiet) {
      await setStatus("Keeping AI chat history (Delete AI chat after job is off).");
    }
    return { ok: true, via: "skipped-toggle-off" };
  }
  if (!quiet) await setStatus(`Cleaning leftover ${label} chats…`);
  try {
    const detail = await deleteCurrentAiConversation(tabId, {
      chatId: "",
      skipExtras: false,
      leaveBlank: true
    });
    if (!quiet) {
      await setStatus(
        detail?.via === "skipped-toggle-off"
          ? "Keeping AI chat history (Delete AI chat after job is off)."
          : `Leftover ${label} chats cleaned (${detail?.via || "ok"}).`
      );
    }
    return { ok: true, via: detail?.via || "ok", chatId: detail?.chatId || "" };
  } catch (err) {
    const msg = String(err?.message || err);
    if (!quiet) await setStatus(`Leftover chat cleanup: ${msg}`);
    return { ok: false, error: msg, via: "failed" };
  }
}

async function runEmailBidAi(prompt, opts = {}) {
  const harvest = opts.harvest === "draft" ? "draft" : "contacts";
  const provider = await getStoredAiProvider();
  const tab = await ensureAiTab(provider);
  const tabId = tab?.id;
  if (typeof tabId !== "number") {
    throw new Error(`Open ${aiProviderLabel(provider)} in a browser tab first.`);
  }
  trackEmailBidAiChat(opts.trackedChats, tabId, "");
  await aiSendPrompt(tabId, prompt, true);
  let chatId = await rememberAiChatFromTab(tabId, provider).catch(() => "");
  trackEmailBidAiChat(opts.trackedChats, tabId, chatId);
  if (chatId) {
    await dismissEmptyNewChatStubs(tabId, provider, { keepChatId: chatId }).catch(() => 0);
  }
  const start = Date.now();
  const timeoutMs = 3 * 60 * 1000;
  let lastText = "";
  let retriedShortReply = false;
  const replyIsUseful = (text) => {
    if (harvest === "draft") return Boolean(harvestEmailDraftFromAiText(text)?.subject);
    return harvestContactsFromAiText(text, { company: opts.company }).length > 0;
  };
  while (Date.now() - start < timeoutMs) {
    await sleep(2000);
    if (batchControl.stop) break;
    // Conversation id can appear slightly after the first message.
    if (opts.trackedChats && !String(chatId || "").trim()) {
      chatId = await rememberAiChatFromTab(tabId, provider).catch(() => "");
      trackEmailBidAiChat(opts.trackedChats, tabId, chatId);
    }
    // Latest assistant turn only — do not reuse resume-JSON scoring from chatgptPollState.
    const plain = await readLatestAssistantPlainText(tabId).catch(() => "");
    const state = await chatgptPollState(tabId, { harvestJson: false }).catch(() => null);
    const generating = Boolean(state?.generating);
    if (plain) lastText = plain;
    if (replyIsUseful(lastText)) return lastText;
    const shortReply = String(lastText || "").trim().length < 40;
    if (!generating && shortReply && !retriedShortReply) {
      retriedShortReply = true;
      await setStatus("Email Bid · AI reply was empty — asking again…");
      await aiSendPrompt(tabId, prompt, false);
      lastText = "";
    }
  }
  if (replyIsUseful(lastText) || String(lastText || "").trim().length >= 40) return lastText;
  throw new Error(
    harvest === "draft"
      ? "Timed out waiting for email draft JSON from the AI tab."
      : "Timed out waiting for contact research JSON from the AI tab."
  );
}

/**
 * Shared deps for Email Bid prepare / confirm send.
 * @param {object} person
 * @param {object} jobMeta
 * @param {{ writeSheet?: boolean, trackedChats?: { tabId?: number|null, chatIds?: string[] } }} [extra]
 */
function buildEmailBidDeps(person, jobMeta, extra = {}) {
  const company = jobMeta?.company || jobMeta?.companyName || "";
  const trackedChats = extra.trackedChats || null;
  return {
    attachCover: true,
    writeSheet: extra.writeSheet !== false,
    reportStatus: setStatus,
    runAiPrompt: async (prompt, promptOpts = {}) =>
      runEmailBidAi(prompt, {
        company,
        harvest: promptOpts.harvest === "draft" ? "draft" : "contacts",
        trackedChats
      }),
    resolveResumeAttachment: async () => {
      const docs = await resolveUploadDocs({
        csvRow: jobMeta?.csvRow,
        jobDir: jobMeta?.jobDir || jobMeta?.savedDir || "",
        jdLink: jobMeta?.jdLink || ""
      }).catch(() => null);
      if (docs?.resume?.base64) {
        return {
          fileName: docs.resume.fileName || "Resume.pdf",
          mimeType: docs.resume.mimeType || "application/pdf",
          base64: docs.resume.base64
        };
      }
      const last = await getLastGeneratedDocs().catch(() => null);
      if (last?.resume?.base64) {
        return {
          fileName: last.resume.fileName || "Resume.pdf",
          mimeType: last.resume.mimeType || "application/pdf",
          base64: last.resume.base64
        };
      }
      return null;
    },
    resolveCoverAttachment: async () => {
      const docs = await resolveUploadDocs({
        csvRow: jobMeta?.csvRow,
        jobDir: jobMeta?.jobDir || jobMeta?.savedDir || "",
        jdLink: jobMeta?.jdLink || ""
      }).catch(() => null);
      if (docs?.coverLetter?.base64) {
        return {
          fileName: docs.coverLetter.fileName || "Cover Letter.pdf",
          mimeType: docs.coverLetter.mimeType || "application/pdf",
          base64: docs.coverLetter.base64
        };
      }
      const last = await getLastGeneratedDocs().catch(() => null);
      if (last?.coverLetter?.base64) {
        return {
          fileName: last.coverLetter.fileName || "Cover Letter.pdf",
          mimeType: last.coverLetter.mimeType || "application/pdf",
          base64: last.coverLetter.base64
        };
      }
      return null;
    },
    appendSheetReady: async (meta) => {
      // Kept for compatibility — Email Bid now prefers recordSheetApplied (Applied upsert).
      const { spreadsheetUrl, webAppUrl, sheetTabName } = await getSheetConfig();
      if (!spreadsheetUrl || !webAppUrl) {
        return { ok: false, skipped: true, reason: "no-sheet" };
      }
      await appendJobToSpreadsheet({
        spreadsheetUrl,
        webAppUrl,
        sheetName: sheetTabName,
        jobNo: meta?.csvRow != null ? meta.csvRow : meta?.jobNo || "",
        jobTitle: meta?.title || meta?.jobTitle || "",
        companyName: meta?.company || meta?.companyName || "",
        jdLink: meta?.jdLink || "",
        salary: meta?.salary || "",
        bidSource: meta?.bidSource || "email-bid"
      });
      return { ok: true };
    },
    markSheetApplied: async (meta) => recordEmailBidSheetApplied(meta || jobMeta),
    recordSheetApplied: async (meta) => recordEmailBidSheetApplied(meta || jobMeta)
  };
}

/**
 * Email Bid sheet write: upsert Applied by job link (Apps Script appends if missing).
 * Prefer this over Ready-then-Applied so failed sends do not leave stray Ready rows.
 */
async function recordEmailBidSheetApplied(jobMeta = {}) {
  const { spreadsheetUrl, webAppUrl, sheetTabName } = await getSheetConfig();
  if (!spreadsheetUrl || !webAppUrl) {
    return { ok: false, skipped: true, reason: "no-sheet" };
  }
  const fields = emailBidSheetFields(jobMeta);
  if (!fields.canRecord) {
    return { ok: false, reason: "no-job-identity" };
  }
  try {
    const result = await markJobAppliedOnSpreadsheet({
      spreadsheetUrl,
      webAppUrl,
      sheetName: sheetTabName,
      jobNo: fields.jobNo,
      jobTitle: fields.jobTitle,
      companyName: fields.companyName,
      jdLink: fields.jdLink,
      salary: fields.salary,
      bidSource: fields.bidSource
    });
    return {
      ok: true,
      updated: Boolean(result?.updated),
      appended: Boolean(result?.appended),
      sheetName: sheetTabName
    };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

/** Persist harvested resume JSON scoped to the active person (avoids cross-profile autofill history). */
async function persistActiveResumeJson(resumeData, extra = {}) {
  if (!resumeData || typeof resumeData !== "object") return;
  const person = await getActivePerson().catch(() => null);
  const locked = enforceMasterCertifications(resumeData, person?.masterResume || "");
  await setStoredResumeJson(locked, person?.id || "");
  const keys = Object.keys(extra || {});
  if (keys.length) await chrome.storage.local.set(extra);
}

/** Tag untagged queue rows for the active person (Applications-* folder or claimable pending). */
async function backfillQueueProfileIds(person) {
  if (!person?.id) return 0;
  const queue = await getQueue();
  let n = 0;
  const apps = String(outputDirFromPerson(person) || "")
    .replace(/\\/g, "/")
    .toLowerCase();
  const next = queue.map((job) => {
    if (String(job?.profileId || "").trim()) return job;
    const dir = String(job?.jobDir || "")
      .replace(/\\/g, "/")
      .toLowerCase();
    const inPersonDir =
      Boolean(apps) &&
      Boolean(dir) &&
      (dir === apps || dir.startsWith(`${apps}/`) || dir.includes(`/${apps}/`));
    const claimPending =
      !dir &&
      (job.status === "pending" || job.status === "error" || job.status === "failed");
    if (!inPersonDir && !claimPending) return job;
    n += 1;
    return { ...job, profileId: person.id };
  });
  if (n) await setQueue(next);
  return n;
}

/** Remember the current job so leftover-question OpenAI calls have JD context. */
async function persistJobContextForAutofill(job = {}) {
  const csvRow = job.csvRow != null && String(job.csvRow).trim() !== "" ? Number(job.csvRow) : "";
  let jobDir = String(job.jobDir || "").trim();
  const jdLink = String(job.jdLink || job.url || "").trim();
  if (!jobDir && csvRow !== "") {
    const located = await locateJobFolder({
      csvRow,
      jobDir: "",
      jdLink,
      company: job.companyName || job.company || "",
      title: job.jobTitle || job.title || ""
    }).catch(() => null);
    jobDir = String(located?.jobDir || "").trim();
  }
  if (!jobDir && csvRow !== "") {
    const queue = await getQueue();
    const row = queue.find((j) => Number(j.csvRow) === Number(csvRow));
    const hist = (await chrome.storage.local.get(APPLY_HISTORY_KEY))[APPLY_HISTORY_KEY] || {};
    jobDir = String(row?.jobDir || hist[String(csvRow)]?.jobDir || "").trim();
  }
  // A folder that names a different row belongs to another job — drop it.
  if (jobDir && csvRow !== "" && !jobDirMatchesCsvRow(jobDir, csvRow)) {
    jobDir = "";
  }
  // Prefer explicit jdText; otherwise keep prior storage / queue JD so Custom Q&A
  // still gets the posting when Apply opens the panel without re-passing jdText.
  let jdText = String(job.jdText || "").trim();
  if (!jdText) {
    try {
      const prev = await chrome.storage.local.get(["last_jd_text", "last_jd_link"]);
      const prevLink = String(prev.last_jd_link || "").trim();
      if (prev.last_jd_text && (!jdLink || !prevLink || prevLink === jdLink)) {
        jdText = String(prev.last_jd_text || "").trim();
      }
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
  }
  if (!jdText && csvRow !== "") {
    try {
      const queue = await getQueue();
      const row = queue.find((j) => Number(j.csvRow) === Number(csvRow));
      jdText = String(row?.jdText || "").trim();
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
  }
  await chrome.storage.local.set({
    last_job_title: String(job.jobTitle || job.title || "").trim(),
    last_company_name: String(job.companyName || job.company || "").trim(),
    last_jd_link: jdLink,
    last_jd_text: jdText
  });
  await setActiveApplyJob({ csvRow, jobDir, jdLink });
  // Bind Custom Q&A to this job so ChatGPT/Claude/OpenAI reuse one chat/thread.
  try {
    const person = await getActivePerson().catch(() => null);
    const jobKey = buildCustomQaJobKey(person?.id || job.profileId || "", {
      jdLink,
      jobTitle: job.jobTitle || job.title || "",
      companyName: job.companyName || job.company || ""
    });
    await markCustomQaAgentSession(jobKey, { seeded: false });
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* ignore */
  }
}

/** Mark the sheet row Applied (or a custom Status) after apply / inactive detection. */
async function markQueueJobAppliedOnSheet(jobMeta = {}, statusOverride = "") {
  const jdLink = String(jobMeta.jdLink || jobMeta.url || "").trim();
  if (!jdLink) return { skipped: true, reason: "no-link" };
  const { spreadsheetUrl, webAppUrl, sheetTabName } = await getSheetConfig();
  if (!spreadsheetUrl || !webAppUrl) return { skipped: true, reason: "no-sheet" };
  const statusText = String(statusOverride || "").trim();
  try {
    const result = await markJobAppliedOnSpreadsheet({
      spreadsheetUrl,
      webAppUrl,
      sheetName: sheetTabName,
      jobNo: jobMeta.csvRow != null ? jobMeta.csvRow : jobMeta.jobNo || "",
      jobTitle: jobMeta.jobTitle || jobMeta.title || "",
      companyName: jobMeta.companyName || jobMeta.company || "",
      jdLink,
      salary: jobMeta.salary || "",
      bidSource: jobMeta.bidSource || (isManualOneOffJob(jobMeta) ? "one-off" : "batch"),
      ...(statusText ? { status: statusText } : {})
    });
    if (jobMeta.csvRow != null && jobMeta.csvRow !== "" && !statusText) {
      await updateQueueJob(jobMeta.csvRow, {
        applied: true,
        appliedDate: result.appliedDate || ""
      });
    }
    return result;
  } catch (err) {
    return { skipped: false, error: String(err?.message || err) };
  }
}

/** Status fragment after markApplied — empty when sheet was skipped (no config / no link). */
function describeSheetAppliedResult(sheet, appliedDate = "") {
  if (sheet?.error) return `Sheet Applied failed: ${sheet.error}`;
  if (sheet?.skipped) return "";
  const date = String(sheet?.appliedDate || appliedDate || "").trim();
  return `Sheet: ${sheet?.status || (date ? `Applied ${date}` : "Applied")}`;
}

const MAX_HOSTED_APPLY_ATTEMPTS = 3;

/** True when this queue row is already known to be an inactive / removed posting. */
function isJobMarkedInactive(j) {
  if (!j) return false;
  if (j.inactive) return true;
  const err = String(j.error || "")
    .trim()
    .toLowerCase();
  return err === "inactive job" || /\binactive\b.*\b(job|posting|listing)\b/.test(err);
}

/** Mark a queue row inactive — no resume build / apply retries. */
async function markJobSkippedAsInactive(csvRow, reason = "inactive job", jobMeta = {}) {
  const detail = String(reason || "inactive job").trim() || "inactive job";
  const sheet = await markQueueJobAppliedOnSheet(
    {
      csvRow,
      jobTitle: jobMeta.jobTitle || jobMeta.title || "",
      companyName: jobMeta.companyName || jobMeta.company || "",
      jdLink: jobMeta.jdLink || "",
      salary: jobMeta.salary || ""
    },
    "inactive job"
  ).catch(() => null);
  await updateQueueJob(csvRow, {
    status: "skipped",
    applied: false,
    inactive: true,
    applyAttempted: true,
    applyAttempts: MAX_HOSTED_APPLY_ATTEMPTS,
    error: detail
  }).catch(() => {});
  return sheet;
}

/** Mark a queue row Applied when the job page says already applied — skip generate/apply. */
async function markJobSkippedAsAlreadyApplied(csvRow, reason = "already applied", jobMeta = {}) {
  const detail = String(reason || "already applied").trim() || "already applied";
  const sheet = await markQueueJobAppliedOnSheet({
    csvRow,
    jobTitle: jobMeta.jobTitle || jobMeta.title || "",
    companyName: jobMeta.companyName || jobMeta.company || "",
    jdLink: jobMeta.jdLink || "",
    salary: jobMeta.salary || "",
    jobDir: jobMeta.jobDir || ""
  }).catch((err) => ({ error: String(err?.message || err) }));
  const appliedDate = sheet?.appliedDate || formatApplicationDateTime();
  await updateQueueJob(csvRow, {
    status: "skipped",
    applied: !sheet?.error,
    inactive: false,
    applyAttempted: true,
    applyAttempts: MAX_HOSTED_APPLY_ATTEMPTS,
    appliedDate: sheet?.error ? "" : appliedDate,
    companySheetSkipLocked: !sheet?.error,
    error: sheet?.error ? `Already applied; sheet mark failed: ${sheet.error}` : detail
  }).catch(() => {});
  return sheet;
}

/** Mark a built row inactive after apply detected the posting is gone. */
async function markQueueJobInactive(jobMeta = {}, detail = "inactive job") {
  const sheetStatus = "inactive job";
  const sheet = await markQueueJobAppliedOnSheet(
    {
      csvRow: jobMeta.csvRow,
      jobTitle: jobMeta.jobTitle || jobMeta.title || "",
      companyName: jobMeta.companyName || jobMeta.company || "",
      jdLink: jobMeta.jdLink || "",
      salary: jobMeta.salary || "",
      jobDir: jobMeta.jobDir || ""
    },
    sheetStatus
  );
  await updateQueueJob(jobMeta.csvRow, {
    applied: false,
    inactive: true,
    applyAttempted: true,
    applyAttempts: MAX_HOSTED_APPLY_ATTEMPTS,
    error: detail,
    jobDir: jobMeta.jobDir || ""
  }).catch(() => {});
  await setStatus(
    sheet?.error
      ? `Row ${jobMeta.csvRow}: inactive job (sheet update failed: ${sheet.error}). Closing tab…`
      : `Row ${jobMeta.csvRow}: inactive job — marked on sheet. Closing tab…`
  );
  return sheet;
}

/** Queue rows belong to a person via profileId, or via Applications-* jobDir for legacy rows. */
function jobBelongsToPerson(job, person) {
  if (!person?.id) return true;
  const pid = String(job?.profileId || "").trim();
  if (pid) return pid === person.id;
  const apps = String(outputDirFromPerson(person) || "")
    .replace(/\\/g, "/")
    .toLowerCase();
  const dir = String(job?.jobDir || "")
    .replace(/\\/g, "/")
    .toLowerCase();
  if (apps && dir) {
    if (dir === apps || dir.startsWith(`${apps}/`) || dir.includes(`/${apps}/`)) return true;
    // Built for a different person's Applications-* folder.
    if (/\/applications-[^/]+\//i.test(`/${dir}/`) || /^applications-[^/]+\//i.test(dir)) {
      return false;
    }
  }
  // Untagged legacy rows with no jobDir: only the default person owns them.
  return person.id === DEFAULT_PROFILE_ID;
}

/**
 * True when this JD link was already handled for the SAME person.
 * @param {string} jdLink
 * @param {{ excludeCsvRow?: number|string, purpose?: "generate"|"apply" }} [opts]
 *   generate — any sheet row (Ready or Applied) blocks resume build
 *   apply — only Applied (or queue.applied) blocks auto-apply; Ready is expected after build
 */
async function isJobLinkAlreadyCovered(
  jdLink,
  { excludeCsvRow, purpose = "generate", company = "", title = "", jdText = "" } = {}
) {
  const linkKey = normalizeJobLink(jdLink || "");
  if (!linkKey) return { covered: false };

  const person = await getActivePerson().catch(() => null);
  const forApply = purpose === "apply";

  const queue = await getQueue();
  // Same job via another listing site (different link): same requisition id, or same employer
  // (incl. old / parent name named in the JD) + matching title — already Applied, or (before a
  // build) already built from another listing. Inactive rows never cover anything.
  if (company && title) {
    const covering = findCoveringJob({ company, title, jdLink, jdText }, queue, {
      excludeCsvRow,
      includeBuilt: !forApply,
      belongs: (j) =>
        !isJobMarkedInactive(j) && (person ? jobBelongsToPerson(j, person) : true)
    });
    if (covering) {
      return {
        covered: true,
        reason: `${covering.reason} (different listing link)`
      };
    }
  }
  for (const j of queue) {
    if (excludeCsvRow != null && Number(j.csvRow) === Number(excludeCsvRow)) continue;
    if (person && !jobBelongsToPerson(j, person)) continue;
    if (normalizeJobLink(j.jdLink || "") !== linkKey) continue;
    if (j.applied || j.inactive) {
      return {
        covered: true,
        reason: j.applied
          ? `same job link already Applied (row ${j.csvRow})`
          : `same job link marked inactive (row ${j.csvRow})`
      };
    }
    // For generate: a prior DONE build for this person also blocks a rebuild.
    if (!forApply && j.status === "done") {
      return {
        covered: true,
        reason: `same job link already handled (row ${j.csvRow})`
      };
    }
  }

  const { spreadsheetUrl, webAppUrl, sheetTabName } = await getSheetConfig();
  if (!spreadsheetUrl || !webAppUrl) return { covered: false };
  try {
    const keys = await fetchExistingSheetDedupKeys({
      spreadsheetUrl,
      webAppUrl,
      sheetName: sheetTabName
    });
    // A link whose only sheet row says "Queued — skip undone" (hand skip undone) is not a duplicate.
    const known = buildKnownLinkSet(
      dropRequeuedSheetLinks(keys.links || [], keys.linkStatuses || [], normalizeJobLink)
    );
    const applied = buildKnownLinkSet(keys.appliedLinks || []);
    if (forApply) {
      if (applied.has(linkKey)) {
        return { covered: true, reason: "same job link already Applied on Google Sheet" };
      }
      // Ready (or unknown status) must not block apply — we just appended Ready after build.
      return { covered: false };
    }
    if (known.has(linkKey)) {
      return { covered: true, reason: "same job link already on Google Sheet" };
    }
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* sheet check optional when unreachable */
  }
  return { covered: false };
}

/**
 * Duplicate gate that MUST run before ChatGPT resume build.
 * Returns a human reason if the job should be skipped, else "".
 */
async function getPreGenerateSkipReason(jobMeta = {}) {
  if (jobMeta.forceRebuild || jobMeta.forceRegenerate) return "";
  const linkDup = await isJobLinkAlreadyCovered(jobMeta.jdLink || "", {
    excludeCsvRow: jobMeta.csvRow,
    purpose: "generate",
    company: jobMeta.companyName || jobMeta.company || "",
    title: jobMeta.jobTitle || jobMeta.title || "",
    jdText: jobMeta.jdText || ""
  });
  if (linkDup.covered) {
    return linkDup.reason || "duplicate job link";
  }
  return "";
}

/* ------------------------------------------------------------------------------------------
 * Queue pre-check (2026-11-22): text-only eligibility rules (job-prefilter.js) that run before
 * the AI tab builds files — closed listing, non-US, state residency, required relocation.
 * Skipped rows keep their record: status "skipped", `precheck: {code, reason, at}`, and a line
 * in `precheck_log`. `precheck_restore` puts a row back (and exempts it from the rules).
 * ---------------------------------------------------------------------------------------- */
const PRECHECK_ENABLED_KEY = "precheck_enabled";
const PRECHECK_LOG_KEY = "precheck_log";
const PRECHECK_LOG_MAX = 500;

async function isPrecheckEnabled() {
  const data = await chrome.storage.local.get([PRECHECK_ENABLED_KEY]);
  return data[PRECHECK_ENABLED_KEY] !== false;
}

/**
 * Opt-in (2026-11-29, popup "Skip other titles at companies already applied to"): a row at an
 * employer that already has an Applied row (any title) is skipped like a pre-check skip
 * (precheck record + precheck_log, undo with precheck_restore). Placeholder employers
 * ("Company", "Confidential", …) never match. Default off.
 */
const SKIP_SAME_COMPANY_KEY = "skip_same_company_any_title";

/** Resume-only auto-apply when no cover PDF was built (default on; resume-only-apply.js). */
async function isApplyWithoutCoverLetterEnabled() {
  try {
    const data = await chrome.storage.local.get([APPLY_WITHOUT_COVER_KEY]);
    return isApplyWithoutCoverEnabled(data);
  } catch {
    return true;
  }
}

async function isSkipSameCompanyEnabled() {
  try {
    const data = await chrome.storage.local.get([SKIP_SAME_COMPANY_KEY]);
    return data[SKIP_SAME_COMPANY_KEY] === true;
  } catch {
    return false;
  }
}

/**
 * Opt-in (2026-12-01, popup "Skip hybrid / on-site postings (remote only)"): a row whose posting
 * is clearly hybrid or on-site (job-prefilter.js hybridOnsiteVerdict) is skipped like a pre-check
 * skip (code `hybrid_onsite`, precheck record + precheck_log, undo with precheck_restore).
 * Independent of `precheck_enabled`. Default off.
 */
const SKIP_HYBRID_ONSITE_KEY = "skip_hybrid_onsite";

async function isSkipHybridOnsiteEnabled() {
  try {
    const data = await chrome.storage.local.get([SKIP_HYBRID_ONSITE_KEY]);
    return data[SKIP_HYBRID_ONSITE_KEY] === true;
  } catch {
    return false;
  }
}

/** Hybrid / on-site verdict (pre-check shape); never for Applied, restored or forced rows. */
function hybridVerdictForJob(job) {
  if (!job || job.applied || job.forceRebuild || job.precheckOverride) {
    return { skip: false, code: "", reason: "" };
  }
  return hybridOnsiteVerdict(job);
}

/**
 * Applied-company history (2026-12-01): employers each person has applied to, kept outside the
 * queue so Load from sheet / CSV and Clear queue cannot forget them (job-dedupe.js helpers).
 * Shape: { [profileId | "_"]: { [companyHistoryKey]: { name, at, src, link } } }.
 * Written when a row is marked Applied, from Applied queue rows, and from the person's sheet tab
 * (rows whose Status is Applied) at every sheet duplicate check. Only read by the same-company
 * skip, which stays opt-in (SKIP_SAME_COMPANY_KEY). Nothing in the bot clears this key.
 */
const APPLIED_COMPANIES_KEY = "applied_companies";
let appliedCompaniesWriteChain = Promise.resolve(0);

/** One person's history map ({} when none). */
async function getAppliedCompanyHistory(person) {
  try {
    const data = await chrome.storage.local.get([APPLIED_COMPANIES_KEY]);
    return appliedHistoryOfPerson(data[APPLIED_COMPANIES_KEY], person?.id);
  } catch {
    return {};
  }
}

/**
 * Add employers to the history (first entry per employer wins; placeholders are dropped).
 * Writes run one after the other so two marks close together cannot lose each other.
 * @param {Array<{ bucket: string, company: string, link?: string }>} rows
 * @returns {Promise<number>} employers added — never rejects
 */
function rememberAppliedCompanies(rows = [], src = "") {
  const byBucket = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    const bucket = String(r?.bucket || "").trim();
    if (!bucket || !companyHistoryKey(r.company)) continue;
    if (!byBucket.has(bucket)) byBucket.set(bucket, []);
    byBucket.get(bucket).push({ company: r.company, link: normalizeJobLink(r.link || "") });
  }
  if (!byBucket.size) return Promise.resolve(0);
  const run = async () => {
    const data = await chrome.storage.local.get([APPLIED_COMPANIES_KEY]);
    const prev = data[APPLIED_COMPANIES_KEY];
    const all = prev && typeof prev === "object" && !Array.isArray(prev) ? { ...prev } : {};
    const at = new Date().toISOString();
    let added = 0;
    let changed = false;
    for (const [bucket, items] of byBucket) {
      const res = addAppliedCompanies(all[bucket], items, { at, src });
      // `links`: another applied job link at an employer that is already in the history.
      if (!res.added && !res.links) continue;
      all[bucket] = res.map;
      added += res.added;
      changed = true;
    }
    if (changed) await chrome.storage.local.set({ [APPLIED_COMPANIES_KEY]: all });
    return added;
  };
  appliedCompaniesWriteChain = appliedCompaniesWriteChain.then(run, run).catch(() => 0);
  return appliedCompaniesWriteChain;
}

/**
 * Change one bucket of the history through the same write chain (popup manual import /
 * remove, 2026-12-02). `fn(map)` returns `{ map, ...result }`; the map is saved only when it
 * is a different object. Resolves to fn's result plus `summary` of the saved map.
 */
function updateAppliedCompanyBucket(bucket, fn) {
  const key = String(bucket || "").trim() || "_";
  const run = async () => {
    const data = await chrome.storage.local.get([APPLIED_COMPANIES_KEY]);
    const prev = data[APPLIED_COMPANIES_KEY];
    const all = prev && typeof prev === "object" && !Array.isArray(prev) ? { ...prev } : {};
    const before = appliedHistoryOfPerson(all, key);
    const res = fn(before) || { map: before };
    if (res.map && res.map !== before) {
      all[key] = res.map;
      await chrome.storage.local.set({ [APPLIED_COMPANIES_KEY]: all });
    }
    return { ...res, summary: appliedHistorySummary(res.map || before) };
  };
  const result = appliedCompaniesWriteChain.then(run, run);
  appliedCompaniesWriteChain = result.then(() => 0, () => 0);
  return result;
}

/** History bucket of a queue row: its profileId, else the active person when the row is theirs. */
function appliedCompanyBucketForJob(job, person) {
  const pid = String(job?.profileId || "").trim();
  if (pid) return pid;
  if (!person?.id) return "_";
  return jobBelongsToPerson(job, person) ? person.id : "";
}

/** Applied (not inactive) rows of `queue` as history rows. */
function appliedCompanyRowsFromQueue(queue, person) {
  const out = [];
  for (const j of Array.isArray(queue) ? queue : []) {
    if (!j || !j.applied || isJobMarkedInactive(j)) continue;
    const bucket = appliedCompanyBucketForJob(j, person);
    if (bucket) out.push({ bucket, company: j.company ?? j.companyName ?? "", link: j.jdLink || "" });
  }
  return out;
}

/** Employers of the person's sheet rows whose Status is Applied (listLinks reply). */
function appliedCompanyRowsFromSheetKeys(keys, person) {
  const applied = buildKnownLinkSet(keys?.appliedLinks || []);
  if (!applied.size) return [];
  const bucket = person?.id || "_";
  const out = [];
  for (const row of Array.isArray(keys?.companyRows) ? keys.companyRows : []) {
    const linkKey = normalizeJobLink(row?.link || "");
    if (linkKey && applied.has(linkKey)) out.push({ bucket, company: row.company || "", link: linkKey });
  }
  return out;
}

/** Keep the Applied rows of the stored queue in the history before the queue is replaced. */
async function rememberAppliedCompaniesOfQueue(src = "queue") {
  try {
    const person = await getActivePerson().catch(() => null);
    const data = await chrome.storage.local.get([QUEUE_KEY, ALL_US_JOBS_KEY]);
    const rows = [
      ...(Array.isArray(data[QUEUE_KEY]) ? data[QUEUE_KEY] : []),
      ...(Array.isArray(data[ALL_US_JOBS_KEY]) ? data[ALL_US_JOBS_KEY] : [])
    ];
    return await rememberAppliedCompanies(appliedCompanyRowsFromQueue(rows, person), src);
  } catch {
    return 0;
  }
}

/** A row was just marked Applied → its employer goes into the history. Never rejects. */
async function rememberAppliedCompanyOfRow(row) {
  try {
    const person = String(row?.profileId || "").trim()
      ? null
      : await getActivePerson().catch(() => null);
    return await rememberAppliedCompanies(appliedCompanyRowsFromQueue([row], person), "mark");
  } catch {
    return 0;
  }
}

/**
 * Same-company verdict (pre-check shape) against `queue`, then against the applied-company
 * `history` of the person (employers of past runs); never for restored / forced rows.
 */
function sameCompanyVerdictForJob(job, queue, person, history = null) {
  if (!job || job.applied || job.forceRebuild || job.precheckOverride) {
    return { skip: false, code: "", reason: "" };
  }
  const hit =
    findAppliedSameCompany(job, queue, {
      excludeCsvRow: job.csvRow,
      belongs: (j) => !isJobMarkedInactive(j) && (person ? jobBelongsToPerson(j, person) : true)
    }) ||
    findAppliedCompanyInHistory(job, history, { linkKey: normalizeJobLink(job.jdLink || "") });
  if (!hit) return { skip: false, code: "", reason: "" };
  return { skip: true, code: "same_company_applied", reason: hit.reason };
}

/**
 * Same job, earlier run: the row is not Applied but its link is a recorded application in the
 * person's applied history (code `same_job_applied`). Not a toggle — runs in every pre-check,
 * in the per-row check before generate and before a backlog apply; restored / forced rows are
 * exempt (job-dedupe.js sameJobAppliedVerdict).
 */
function sameJobVerdictForJob(job, history = null) {
  return sameJobAppliedVerdict(job, history, { linkKey: normalizeJobLink(job?.jdLink || "") });
}

/** Candidate facts the rules need: home state + relocation answer (blank = not permitted). */
async function precheckCandidateContext(person) {
  if (!person) return { candidateState: "", willingToRelocate: null };
  let info = {};
  try {
    info = (await applicantInfoWithStandingAnswers(person)) || {};
  } catch {
    info = {};
  }
  return {
    candidateState: normalizeUsState(info.state),
    willingToRelocate: parseYesNo(info.willingToRelocate)
  };
}

/**
 * Does the person hold a security clearance? true = the profile record or a Q&A bank answer
 * (own or shared) names one; false = neither does; null = unknown (no person, bank unreadable).
 * The clearance rule skips only on false (job-prefilter.js detectActiveClearanceRequired).
 */
async function precheckHoldsClearance(person) {
  if (!person) return null;
  if (profileListsClearance(person)) return true;
  try {
    const id = String(person.id || "");
    const records = await getAllQa(null);
    return qaBankListsClearance(records.filter((r) => r && (!r.profileId || r.profileId === id)));
  } catch {
    return null;
  }
}

/** Candidate facts plus the clearance fact (async: reads the Q&A bank). */
async function precheckContextForPerson(person) {
  return {
    ...(await precheckCandidateContext(person)),
    holdsClearance: await precheckHoldsClearance(person)
  };
}

/** Rule verdict for one row; never skips forced rebuilds or rows the user restored. */
function precheckVerdictForJob(job, ctx) {
  if (!job || job.forceRebuild || job.precheckOverride) return { skip: false, code: "", reason: "" };
  return prefilterJob(job, ctx);
}

/**
 * Federal / government-contractor project (user, 2026-12-04: always skip, every person):
 * job-prefilter.js federalProjectVerdict, code `federal_project`. Independent of the toggles;
 * never skips applied rows, forced rebuilds or rows the user restored (precheck_restore).
 */
function federalVerdictForJob(job) {
  if (!job || job.applied || job.forceRebuild || job.precheckOverride) {
    return { skip: false, code: "", reason: "" };
  }
  const fed = federalProjectVerdict(job);
  if (fed.skip) return fed;
  // Faith / belief attestation (Statement of Faith …; user, 2026-12-04: always skip).
  return faithAttestationVerdict(job);
}

async function appendPrecheckLog(entries = []) {
  if (!entries.length) return;
  const data = await chrome.storage.local.get([PRECHECK_LOG_KEY]);
  const prev = Array.isArray(data[PRECHECK_LOG_KEY]) ? data[PRECHECK_LOG_KEY] : [];
  const next = [...prev, ...entries].slice(-PRECHECK_LOG_MAX);
  await chrome.storage.local.set({ [PRECHECK_LOG_KEY]: next });
}

async function markJobSkippedByPrecheck(job, verdict, person = null) {
  const at = new Date().toISOString();
  await updateQueueJob(job.csvRow, {
    status: "skipped",
    applied: false,
    applyAttempted: true,
    applyAttempts: MAX_HOSTED_APPLY_ATTEMPTS,
    precheck: { code: verdict.code, reason: verdict.reason, at },
    error: `Skipped (pre-check) — ${verdict.reason}`
  }).catch(() => {});
  await appendPrecheckLog([
    {
      at,
      csvRow: job.csvRow,
      profileId: person?.id || job.profileId || "",
      company: job.company || "",
      title: job.title || "",
      jdLink: job.jdLink || "",
      code: verdict.code,
      reason: verdict.reason
    }
  ]).catch(() => {});
}

/**
 * Run the text rules over every pending (or retryable) row of the active person.
 * dryRun: report only, change nothing.
 * @returns {{ ok: true, checked: number, skipped: Array<object>, byCode: object, groups: object }}
 */
async function precheckPendingQueue({ dryRun = false, rules, sameCompany, hybrid } = {}) {
  const person = await getActivePerson().catch(() => null);
  const ctx = await precheckContextForPerson(person);
  const queue = await getQueue();
  const runRules = rules ?? (await isPrecheckEnabled());
  const runSameCompany = sameCompany ?? (await isSkipSameCompanyEnabled());
  const runHybrid = hybrid ?? (await isSkipHybridOnsiteEnabled());
  // Read only — the history is written at marks / sheet checks, so a dry run changes nothing.
  // Always loaded: the same-job check below does not depend on any toggle.
  const history = await getAppliedCompanyHistory(person);
  const isOpen = (j) =>
    j &&
    !isJobMarkedInactive(j) &&
    (j.status === "pending" ||
      (j.status === "error" && Number(j.attempts || 0) < MAX_JOB_ATTEMPTS)) &&
    (!person || jobBelongsToPerson(j, person));
  const skipped = [];
  const byCode = {};
  let checked = 0;
  for (const j of queue) {
    if (!isOpen(j)) continue;
    checked += 1;
    // Already applied to this very job in an earlier run — first, and whatever the toggles say.
    let verdict = sameJobVerdictForJob(j, history);
    if (!verdict.skip && runRules) verdict = precheckVerdictForJob(j, ctx);
    if (!verdict.skip) verdict = federalVerdictForJob(j);
    if (!verdict.skip && runHybrid) verdict = hybridVerdictForJob(j);
    if (!verdict.skip && runSameCompany) {
      verdict = sameCompanyVerdictForJob(j, queue, person, history);
    }
    if (!verdict.skip) continue;
    byCode[verdict.code] = (byCode[verdict.code] || 0) + 1;
    skipped.push({
      csvRow: j.csvRow,
      company: j.company || "",
      title: j.title || "",
      code: verdict.code,
      reason: verdict.reason
    });
    if (!dryRun) await markJobSkippedByPrecheck(j, verdict, person);
  }
  const after = dryRun ? queue : await getQueue();
  return {
    ok: true,
    dryRun,
    checked,
    candidateState: ctx.candidateState,
    holdsClearance: ctx.holdsClearance,
    skipped,
    byCode,
    groups: summarizePriorityGroups(after, isOpen)
  };
}

/** Popup / dashboard choice of batch order; default = self-submit sites first. */
async function getBatchPriorityOrder() {
  try {
    const data = await chrome.storage.local.get([BATCH_PRIORITY_KEY]);
    return normalizeBatchPriority(data[BATCH_PRIORITY_KEY]);
  } catch {
    return normalizeBatchPriority("");
  }
}

/** Next row to build: pending first, then retryable errors; self-submit tiers before hand-offs. */
function pickNextGenerateJob(allRows, order, blockedSites = {}) {
  const queue = (Array.isArray(allRows) ? allRows : []).filter((j) => !isOnBlockedSite(blockedSites, j));
  return (
    pickPriorityJob(queue, (j) => j?.status === "pending" && !isJobMarkedInactive(j), { order }) ||
    pickPriorityJob(
      queue,
      (j) =>
        j?.status === "error" &&
        Number(j.attempts || 0) < MAX_JOB_ATTEMPTS &&
        !isJobMarkedInactive(j),
      { order }
    )
  );
}

/**
 * A pending row whose resume AND cover letter are already in ITS OWN job folder — mark it built
 * instead of asking the AI again. Strict on purpose: disk hydration also matches folders by
 * company + title, so a repost (row 218 → row 47's folder) or an older queue load (row 144 →
 * "189_10-21_…") looks like it has files. Reuse only when
 *  - the folder name starts with this row's number, and
 *  - the bot's own build history says that folder was built for this row's job link.
 */
async function canReuseSavedFiles(job, person) {
  if (!job || job.forceRebuild || job.applied) return false;
  if (job.status !== "pending" && job.status !== "error") return false;
  const jobDir = String(job.jobDir || "").trim();
  if (!job.hasFiles || !jobDir) return false;
  const resume = String(job.resumeName || "");
  const cover = String(job.coverName || "");
  if (!resume || !cover) return false;
  if (/resume/i.test(cover) && !/cover/i.test(cover)) return false;
  if (person && !jobBelongsToPerson(job, person)) return false;
  if (Number(csvRowFromFolderName(jobDir)) !== Number(job.csvRow)) return false;
  const linkKey = normalizeJobLink(job.jdLink || "");
  if (!linkKey) return false;
  try {
    const data = await chrome.storage.local.get(APPLY_HISTORY_KEY);
    const hist = data[APPLY_HISTORY_KEY] && typeof data[APPLY_HISTORY_KEY] === "object"
      ? data[APPLY_HISTORY_KEY]
      : {};
    const entry = hist[String(job.csvRow)] || {};
    return entry.jobDir === jobDir && normalizeJobLink(entry.jdLink || "") === linkKey;
  } catch {
    return false;
  }
}

function formatPrecheckSummary(result = {}) {
  const n = Array.isArray(result.skipped) ? result.skipped.length : 0;
  if (!n) return `Pre-check: ${result.checked || 0} open rows, none skipped.`;
  const labels = {
    closed: "closed",
    non_us: "non-US",
    state_residency: "state residency",
    relocation_required: "relocation",
    clearance_required: "clearance",
    hybrid_onsite: "hybrid / on-site",
    federal_project: "federal project",
    faith_attestation: "faith attestation",
    same_company_applied: "company already applied",
    same_job_applied: "same job already applied"
  };
  const parts = Object.entries(result.byCode || {}).map(
    ([code, count]) => `${count} ${labels[code] || code}`
  );
  return `Pre-check: skipped ${n} of ${result.checked} before generate (${parts.join(", ")}).`;
}

/** Mark a queue row skipped for company/link coverage — no resume build, no apply. */
async function markJobSkippedAsDuplicate(csvRow, reason, { lockSheetSkip = true } = {}) {
  const detail = String(reason || "duplicate").trim() || "duplicate";
  await updateQueueJob(csvRow, {
    status: "skipped",
    applied: false,
    applyAttempted: true,
    applyAttempts: MAX_HOSTED_APPLY_ATTEMPTS,
    companySheetSkipLocked: Boolean(lockSheetSkip),
    error: `Skipped — ${detail}`
  }).catch(() => {});
}

/**
 * Hosted-board interleaved flow: auto-apply with submit after files exist.
 * On incomplete apply, pause (keep tab open) so Start can retry.
 */
async function runHostedInterleavedApply(jobMeta = {}, board = "Dice", { skipDuplicateCheck = false } = {}) {
  if (!isDiceBatchAutoApply(board) && !(await isAutofillEnabled())) {
    await setStatus(`Row ${jobMeta.csvRow}: autofill disabled — files ready, apply skipped.`);
    return { status: "skipped", detail: "Autofill disabled", tabId: null, needsPause: false };
  }
  const boardLabel = String(board || "").trim() || "Dice";
  const jdLink = String(jobMeta.jdLink || "").trim();
  const prevAttempts = Number(jobMeta.applyAttempts || 0);

  const queueSnap = await getQueue().catch(() => []);
  const prior = (queueSnap || []).find((j) => Number(j.csvRow) === Number(jobMeta.csvRow));
  if (isJobMarkedInactive(prior || jobMeta)) {
    const detail = prior?.error || jobMeta.error || "inactive job";
    await setStatus(`Row ${jobMeta.csvRow}: inactive job — skipping apply.`);
    return { status: "unavailable", detail, tabId: null, needsPause: false };
  }

  if (!skipDuplicateCheck) {
    const person = await getActivePerson().catch(() => null);
    const rowForCheck = {
      ...(prior || {}),
      csvRow: jobMeta.csvRow,
      company: jobMeta.companyName || jobMeta.company || prior?.company || "",
      title: jobMeta.jobTitle || jobMeta.title || prior?.title || "",
      jdLink: jdLink || prior?.jdLink || ""
    };
    const history = await getAppliedCompanyHistory(person);
    // Built earlier, but this very job is a recorded application of an earlier run (always
    // checked), or another row at this employer was Applied since (opt-in toggle).
    let verdict = sameJobVerdictForJob(rowForCheck, history);
    if (!verdict.skip && (await isSkipSameCompanyEnabled())) {
      verdict = sameCompanyVerdictForJob(rowForCheck, queueSnap || [], person, history);
    }
    if (verdict.skip) {
      await markJobSkippedByPrecheck(rowForCheck, verdict, person);
      if (prior?.jobDir || prior?.hasFiles) {
        await markQueueJobAppliedOnSheet(
          { ...jobMeta, jdLink: jdLink || jobMeta.jdLink },
          formatSkipStatus(shortSkipReason(verdict.reason))
        ).catch(() => null);
      }
      await setStatus(`Row ${jobMeta.csvRow}: skipped apply — ${verdict.reason}. Continuing…`);
      return { status: "skipped", detail: verdict.reason, tabId: null, needsPause: false };
    }
  }

  if (!skipDuplicateCheck) {
    const linkDup = await isJobLinkAlreadyCovered(jdLink, {
      excludeCsvRow: jobMeta.csvRow,
      purpose: "apply",
      company: jobMeta.companyName || jobMeta.company || "",
      title: jobMeta.jobTitle || jobMeta.title || ""
    });
    if (linkDup.covered) {
      const queueSnap = await getQueue().catch(() => []);
      const prior = (queueSnap || []).find((j) => Number(j.csvRow) === Number(jobMeta.csvRow));
      const alreadyApplied = /already Applied/i.test(String(linkDup.reason || ""));
      await updateQueueJob(jobMeta.csvRow, {
        applied: alreadyApplied ? true : false,
        applyAttempted: true,
        applyAttempts: MAX_HOSTED_APPLY_ATTEMPTS,
        companySheetSkipLocked: Boolean(prior?.companySheetSkipLocked) || alreadyApplied,
        error: alreadyApplied
          ? ""
          : `Skipped — ${linkDup.reason}`
      }).catch(() => {});
      // Built rows sit at "Ready" on the sheet — record why they were not applied.
      if (!alreadyApplied && (prior?.jobDir || prior?.hasFiles)) {
        await markQueueJobAppliedOnSheet(
          { ...jobMeta, jdLink: jdLink || jobMeta.jdLink },
          formatSkipStatus(shortSkipReason(linkDup.reason))
        ).catch(() => null);
      }
      await setStatus(
        alreadyApplied
          ? `Row ${jobMeta.csvRow}: already Applied on sheet — skipping apply.`
          : `Row ${jobMeta.csvRow}: skipped duplicate job link. Continuing…`
      );
      return {
        status: alreadyApplied ? "submitted" : "skipped",
        detail: linkDup.reason || "Duplicate job link",
        tabId: null,
        needsPause: false
      };
    }
  }

  // Clearing a prior false-positive sheet skip so apply can proceed.
  if (jobMeta.csvRow != null && jobMeta.csvRow !== "") {
    await updateQueueJob(jobMeta.csvRow, {
      error: "",
      companySheetSkipLocked: false,
      applyAttempts: prevAttempts < MAX_HOSTED_APPLY_ATTEMPTS ? prevAttempts : 0
    }).catch(() => {});
  }

  if (!jdLink) {
    await updateQueueJob(jobMeta.csvRow, {
      applied: false,
      applyAttempted: true,
      applyAttempts: prevAttempts + 1,
      error: `Generated files, but missing job URL for ${boardLabel} auto-apply`
    });
    await setStatus(
      `Row ${jobMeta.csvRow}: files ready, but no JD link — skipping apply and continuing…`
    );
    return { status: "needs_review", detail: "Missing job URL", tabId: null };
  }

  // Hosted apply (esp. Dice) must not run without a real cover PDF — otherwise the
  // cover slot often keeps a profile resume / wrong file.
  const uploadDocs = await resolveUploadDocs({
    csvRow: jobMeta.csvRow,
    jobDir: jobMeta.jobDir || "",
    jdLink
  }).catch(() => null);
  // No cover PDF but a resume → apply with the resume only (user decision 2026-11-29).
  const docsDecision = uploadDocsApplyDecision(uploadDocs, {
    allowWithoutCover: await isApplyWithoutCoverLetterEnabled()
  });
  const resumeOnly = docsDecision.resumeOnly;
  if (!docsDecision.apply) {
    const detail = docsDecision.detail;
    await updateQueueJob(jobMeta.csvRow, {
      applied: false,
      applyAttempted: true,
      applyAttempts: prevAttempts + 1,
      error: detail
    }).catch(() => {});
    await setStatus(`Row ${jobMeta.csvRow}: ${detail}. Skipping ${boardLabel} apply…`);
    return {
      status: "needs_review",
      detail,
      tabId: null,
      needsPause: false
    };
  }

  if (batchControl.skipCurrent || batchControl.stop) {
    return { status: "skipped", detail: "Skipped before apply", tabId: null };
  }

  await setStatus(
    `${boardLabel} auto-apply: row ${jobMeta.csvRow} — ${jobMeta.companyName || jobMeta.company} / ${jobMeta.jobTitle || jobMeta.title}${resumeOnly ? " (resume only — no cover letter)" : ""}`
  );

  let applyResult;
  try {
    applyResult = await openJobAndApply(jdLink, {
      multiStep: true,
      // Runner still applies ats/adapters.js policy; external Indeed is withheld here.
      autoSubmit: batchApplyAutoSubmitForBoard(boardLabel),
      csvRow: jobMeta.csvRow,
      jobDir: jobMeta.jobDir || "",
      jdLink
    });
  } catch (err) {
    applyResult = {
      status: "needs_review",
      detail: String(err?.message || err).slice(0, 240),
      tabId: null
    };
  }
  if (resumeOnly) {
    applyResult = finalizeResumeOnlyResult({ ...applyResult, resumeOnly: true });
  }

  if (batchControl.skipCurrent) {
    batchControl.skipCurrent = false;
    await closeApplyTab(applyResult?.tabId).catch(() => false);
    await updateQueueJob(jobMeta.csvRow, {
      applied: false,
      applyAttempted: true,
      applyAttempts: prevAttempts + 1,
      error: `Skipped during ${boardLabel} auto-apply`
    });
    return { ...applyResult, status: "skipped", detail: "Skipped during apply" };
  }

  const status = String(applyResult?.status || "");
  const detail = String(applyResult?.detail || "").slice(0, 240);
  const nextAttempts = prevAttempts + 1;

  // Employer page turned out non-US after the board hop / redirect (runner read its location
  // before filling; 2026-11-29 #82, #128): skip like a pre-check skip (precheck record +
  // precheck_log, undo with precheck_restore), sheet "Ready" → skip reason, close the tab.
  if (status === "skipped" && applyResult?.precheck?.code) {
    const verdict = {
      skip: true,
      code: String(applyResult.precheck.code),
      reason: String(applyResult.precheck.reason || detail).slice(0, 200)
    };
    const person = await getActivePerson().catch(() => null);
    await markJobSkippedByPrecheck(
      {
        ...(prior || {}),
        csvRow: jobMeta.csvRow,
        company: jobMeta.companyName || jobMeta.company || prior?.company || "",
        title: jobMeta.jobTitle || jobMeta.title || prior?.title || "",
        jdLink: jdLink || prior?.jdLink || ""
      },
      verdict,
      person
    );
    await markQueueJobAppliedOnSheet(
      { ...jobMeta, jdLink: jdLink || jobMeta.jdLink },
      formatSkipStatus(shortSkipReason(verdict.reason))
    ).catch(() => null);
    await setStatus(`Row ${jobMeta.csvRow}: ${verdict.reason} — not filled. Continuing…`);
    await trySlackJobStatus({
      outcome: "skipped",
      csvRow: jobMeta.csvRow,
      company: jobMeta.companyName || jobMeta.company || "",
      jobTitle: jobMeta.jobTitle || jobMeta.title || "",
      jdLink,
      board: boardLabel,
      message: `Not applied — ${verdict.reason} (nothing filled)`,
      progress: await queueSlackProgress().catch(() => null)
    }).catch(() => {});
    await closeApplyTab(applyResult?.tabId).catch(() => false);
    return {
      ...applyResult,
      status: "skipped",
      detail: `${verdict.reason} — not filled`,
      tabId: null,
      needsPause: false
    };
  }

  if (status === "unavailable") {
    const sheetStatus = "inactive job";
    await markQueueJobInactive(
      {
        csvRow: jobMeta.csvRow,
        jobTitle: jobMeta.jobTitle || jobMeta.title || "",
        companyName: jobMeta.companyName || jobMeta.company || "",
        jdLink,
        salary: jobMeta.salary || "",
        jobDir: jobMeta.jobDir || applyResult?.uploadFolder || ""
      },
      detail || sheetStatus
    );
    await closeApplyTab(applyResult?.tabId).catch(() => false);
    return {
      ...applyResult,
      status: "unavailable",
      detail: detail || sheetStatus,
      needsPause: false
    };
  }

  if (status === "submitted") {
    const sheet = await markQueueJobAppliedOnSheet({
      csvRow: jobMeta.csvRow,
      jobTitle: jobMeta.jobTitle || jobMeta.title || "",
      companyName: jobMeta.companyName || jobMeta.company || "",
      jdLink,
      salary: jobMeta.salary || "",
      jobDir: jobMeta.jobDir || applyResult?.uploadFolder || ""
    });
    const appliedDate = sheet?.appliedDate || formatApplicationDateTime();
    const docsPatch = {
      applied: !sheet?.error,
      applyAttempted: true,
      applyAttempts: nextAttempts,
      appliedDate: sheet?.error ? "" : appliedDate,
      jobDir: applyResult?.uploadFolder || jobMeta.jobDir || "",
      hasFiles: true,
      error: sheet?.error
        ? `Submitted; sheet mark failed: ${sheet.error}`
        : resumeOnly
          ? `Submitted — ${RESUME_ONLY_STATUS}`
          : "",
      ...(resumeOnly ? { appliedResumeOnly: true } : {})
    };
    if (applyResult?.uploadResumeName) docsPatch.resumeName = applyResult.uploadResumeName;
    if (applyResult?.uploadCoverName) docsPatch.coverName = applyResult.uploadCoverName;
    await updateQueueJob(jobMeta.csvRow, docsPatch).catch(() => {});
    await rememberApplyHistory(jobMeta.csvRow, {
      jobDir: docsPatch.jobDir,
      jdLink,
      applied: docsPatch.applied,
      appliedDate: docsPatch.appliedDate
    }).catch(() => {});
    await setStatus(
      sheet?.error
        ? `Row ${jobMeta.csvRow}: submitted, but sheet mark failed (${sheet.error}). Continuing…`
        : `Row ${jobMeta.csvRow}: submitted${resumeOnly ? ` (${RESUME_ONLY_STATUS})` : ""} and marked Applied. Closing tab…`
    );
    await trySlackJobStatus({
      outcome: "applied",
      csvRow: jobMeta.csvRow,
      company: jobMeta.companyName || jobMeta.company || "",
      jobTitle: jobMeta.jobTitle || jobMeta.title || "",
      jdLink,
      board: boardLabel,
      message: sheet?.error
        ? `Submitted by the bot — sheet mark failed: ${sheet.error}`
        : applyResult?.alreadyApplied
          ? "Already applied — marked Applied on the sheet"
          : resumeOnly
            ? `Submitted by the bot — ${RESUME_ONLY_STATUS} — sheet marked Applied`
            : "Submitted by the bot — sheet marked Applied",
      progress: await queueSlackProgress().catch(() => null)
    }).catch(() => {});
    await closeApplyTab(applyResult?.tabId).catch(() => false);
    return applyResult;
  }

  const reviewMsg =
    detail ||
    (status === "unavailable" ? "Job unavailable" : "Apply needs review (login, CAPTCHA, or form blocker)");
  // No cover PDF will appear on a retry: a cover-required block stops this row (tab stays open).
  const coverRequired = Boolean(applyResult?.coverRequired);
  const exhausted =
    status === "skipped" || coverRequired || nextAttempts >= MAX_HOSTED_APPLY_ATTEMPTS;
  await updateQueueJob(jobMeta.csvRow, {
    applied: false,
    applyAttempted: exhausted,
    applyAttempts: status === "skipped" ? MAX_HOSTED_APPLY_ATTEMPTS : nextAttempts,
    error: reviewMsg.slice(0, 240)
  }).catch(() => {});
  await setStatus(`Row ${jobMeta.csvRow}: ${reviewMsg}`);
  if (exhausted && status !== "unavailable") {
    // Out of attempts and not applied: replace "Ready" on the sheet with the reason.
    await markQueueJobAppliedOnSheet(
      { ...jobMeta, jdLink: jdLink || jobMeta.jdLink },
      formatSkipStatus(shortSkipReason(reviewMsg))
    ).catch(() => null);
  }
  // Sites without an auto-submit adapter pause by design → "Needs hand-off", not an error.
  // A second pass on the same hand-off row means it was left unfinished → "skipped".
  const handoff = isHandoffBoard(boardLabel);
  await trySlackJobStatus({
    outcome: handoff ? (exhausted ? "skipped" : "handoff") : "error",
    csvRow: jobMeta.csvRow,
    company: jobMeta.companyName || jobMeta.company || "",
    jobTitle: jobMeta.jobTitle || jobMeta.title || "",
    jdLink,
    board: boardLabel,
    message: handoff
      ? (exhausted ? `Not applied — moved on (${reviewMsg})` : reviewMsg)
      : `${boardLabel} auto-apply: ${reviewMsg}`,
    unansweredLabels: Array.isArray(applyResult?.unansweredLabels) ? applyResult.unansweredLabels : [],
    ...(handoff ? {} : { attempts: nextAttempts, maxAttempts: MAX_HOSTED_APPLY_ATTEMPTS }),
    progress: await queueSlackProgress().catch(() => null)
  }).catch(() => {});

  // Keep the tab open for review when submit did not finish — and hold it: until the user acts
  // (Start, row Apply / Retry, Mark applied) the bot never fills, advances, submits, reuses or
  // closes it (#189).
  await holdApplyTab(applyResult?.tabId, {
    csvRow: jobMeta.csvRow,
    reason: applyResult?.pauseKind || status || "needs_review"
  }).catch(() => {});
  applyResult = {
    ...applyResult,
    status: status || "needs_review",
    detail: reviewMsg,
    board: boardLabel,
    boardLabel,
    csvRow: jobMeta.csvRow,
    company: jobMeta.companyName || jobMeta.company || "",
    jobTitle: jobMeta.jobTitle || jobMeta.title || "",
    pauseKind: applyResult?.pauseKind || "",
    unansweredLabels: Array.isArray(applyResult?.unansweredLabels)
      ? applyResult.unansweredLabels
      : [],
    needsPause: !exhausted && status !== "unavailable" && status !== "skipped"
  };
  return applyResult;
}

function isUnanswerableRequiredPause(applyResult = {}) {
  if (applyResult?.pauseKind === "unanswerable_required") return true;
  if (Array.isArray(applyResult?.unansweredLabels) && applyResult.unansweredLabels.length > 0) {
    return true;
  }
  const detail = String(applyResult?.detail || "");
  if (/CAPTCHA|sign-?in|password|login/i.test(detail)) return false;
  return /required answer|required field|Required answer is missing|A required answer/i.test(detail);
}

function formatUnanswerableSlackMessage(applyResult = {}) {
  const detail = String(applyResult?.detail || "Required field unanswered").trim();
  const labels = Array.isArray(applyResult?.unansweredLabels)
    ? applyResult.unansweredLabels.map((l) => String(l || "").trim()).filter(Boolean)
    : [];
  const parts = [detail];
  if (labels.length) {
    parts.push(`Unanswered: ${labels.slice(0, 6).join(" · ")}`);
  }
  return parts.join(" — ").slice(0, 500);
}

/** The site shows a bot check: keep one tab of it for the user, leave its other jobs for later. */
async function parkSite(host, tabId, csvRow) {
  const { added, sites } = await blockSite(host, { tabId, csvRow });
  if (!added && sites[host]?.tabId !== tabId) await closeApplyTab(tabId).catch(() => false);
  const n = waitingBySite(await getQueue(), sites)[host] || 1;
  await setStatus(`${host} wants a check by you: ${n} job${n === 1 ? "" : "s"} there wait. Pass it in the open tab. Continuing with other sites…`);
}

/** Start with an old bot-check tab of a row: the first one per site stays for the user, the others close. */
async function closeOrPark(tabId, job) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) return;
  await parkSite(siteHost(job.jdLink), tabId, job.csvRow);
}

/** Sites whose check is gone: their jobs are picked again and the tab is closed. */
async function reopenPassedSites() {
  const { sites, passed, tabs } = await refreshBlockedSites();
  for (const id of tabs) await closeApplyTab(id).catch(() => false);
  if (passed.length) await setStatus(`Bot check passed: ${passed.join(", ")}. Its jobs continue.`);
  return sites;
}

/**
 * The form could not be finished: keep its tab for the user and let the batch go on (set-aside.js).
 * False = pause instead: switched off, no tab was kept, or too many forms are waiting already.
 */
async function setAsideFailedApply(applyResult, csvRow) {
  if (isCheckDetail(applyResult?.detail)) {
    const tab = applyResult.tabId ? await chrome.tabs.get(applyResult.tabId).catch(() => null) : null;
    const row = (await getQueue()).find((j) => Number(j.csvRow) === Number(csvRow));
    // Only the job's own site is parked: a check on an employer page behind it is that one form's.
    if (tab && row && siteHost(tab.url) === siteHost(row.jdLink)) {
      await releaseRowApplyTabs(csvRow).catch(() => {});
      await updateQueueJob(csvRow, { ...UNTRIED });
      await parkSite(siteHost(row.jdLink), tab.id, csvRow);
      return true;
    }
  }
  const stored = await chrome.storage.local.get(SET_ASIDE_KEY).catch(() => ({}));
  if (!isOnByDefault(stored?.[SET_ASIDE_KEY])) return false;
  const holds = await readHeldTabs();
  if (!Object.values(holds).some((h) => Number(h?.csvRow) === Number(csvRow))) return false;
  const waiting = openSetAsideCount(await getQueue(), holds);
  if (waiting >= MAX_SET_ASIDE_TABS) {
    applyResult.detail = `${waiting} unfinished forms are already waiting for you. ${applyResult.detail || ""}`.trim();
    return false;
  }
  await updateQueueJob(csvRow, setAsidePatch(applyResult.unansweredLabels));
  await setStatus(`Row ${csvRow}: set aside for you (${applyResult.detail || "needs review"}). Continuing…`);
  return true;
}

async function pauseAfterFailedHostedApply(applyResult, jobLabel = "") {
  const detail = String(applyResult?.detail || "Application needs review");
  const board =
    String(applyResult?.board || applyResult?.boardLabel || "").trim() || "Dice";
  await setBatchState("paused");
  await setStatus(
    `${jobLabel ? `Row ${jobLabel}: ` : ""}${detail}. Batch paused — fix the form (login/CAPTCHA/Next), then click Start to retry apply.`
  );
  await chrome.storage.local.set({ generation_running: false });
  if (!isHandoffBoard(board) && isUnanswerableRequiredPause(applyResult)) {
    await trySlackAlert({
      title: `${board} apply paused — required field unanswered ⛔`,
      message: formatUnanswerableSlackMessage(applyResult),
      csvRow: applyResult?.csvRow ?? jobLabel,
      company: applyResult?.company || applyResult?.companyName || "",
      jobTitle: applyResult?.jobTitle || applyResult?.title || ""
    }).catch(() => {});
  }
}

function hostedApplyAttemptCount(j) {
  const n = Number(j.applyAttempts || 0);
  if (n > 0) return n;
  // Legacy rows only had applyAttempted — count as one try so Start can still retry.
  return j.applyAttempted ? 1 : 0;
}

/** Prior skip from a false-positive sheet duplicate (legacy company or link). */
function isRetriableReadyRowCompanySkip(j) {
  return (
    Boolean(j) &&
    !j.skippedByHand &&
    !j.companySheetSkipLocked &&
    /^Skipped — same (company|job link) already on Google Sheet/i.test(String(j.error || ""))
  );
}

function isIndeedHostedApplyJob(j) {
  if (!isIndeedJob(j || {})) return false;
  return isExplicitlyHostedIndeedJob(j);
}

function resolveHostedApplyBoard(j = {}, opts = {}) {
  return resolveBatchApplyBoard(j, opts);
}

/** Older skips that matched the employer name, not the job URL. */
function isCompanyOnlyDuplicateSkip(job) {
  // A hand skip is the user's decision — never restored to pending by the duplicate check.
  if (!job || job.applied || job.inactive || job.skippedByHand) return false;
  if (String(job.status || "") !== "skipped") return false;
  const text = String(job.error || "");
  if (!/company/i.test(text) || /job link/i.test(text)) return false;
  return /duplicate|already on google sheet|already earlier in this csv/i.test(text);
}

/** Skipped as sheet/queue duplicate but not Applied — user can continue auto-apply. */
function isSkippedSheetDuplicateJob(j) {
  if (!j || j.applied || j.inactive) return false;
  if (String(j.status || "") !== "skipped") return false;
  if (!String(j.jdLink || "").trim()) return false;
  return /duplicate|already on google sheet|already earlier in this csv/i.test(String(j.error || ""));
}

function isHostedApplyBacklogJob(j, person = null, opts = {}) {
  // Dice + Greenhouse: batch/queue auto-apply+submit. Other ATS use Autofill panel only —
  // unless opts.allSources ("Apply after each build (all sources)").
  // Row state (built, link, attempts left) in hand-skip.js; no cover-letter requirement.
  if (!isHostedBatchAutoApplyJob(j, opts) || isJobMarkedInactive(j)) return false;
  if (
    !builtRowHasApplyAttemptsLeft(j, MAX_HOSTED_APPLY_ATTEMPTS, {
      ignoreAttempts: isRetriableReadyRowCompanySkip(j)
    })
  ) {
    return false;
  }
  if (person) return jobBelongsToPerson(j, person);
  return true;
}

/**
 * Skip queue jobs whose JD link is already on the Google Sheet
 * (or appears twice in this queue). Alerts Slack with the skipped list.
 * A repeated company name with a new URL is not a duplicate.
 */
async function dedupeQueueAgainstSheet({ notifySlack = true } = {}) {
  const { spreadsheetUrl, webAppUrl, sheetTabName } = await getSheetConfig();
  let links = [];
  let sheetKeys = null;
  let sheetError = "";
  let sheetConfigured = Boolean(spreadsheetUrl && webAppUrl);

  if (sheetConfigured) {
    await setStatus("Checking Google Sheet for job links already bid…");
    try {
      const keys = await fetchExistingSheetDedupKeys({
        spreadsheetUrl,
        webAppUrl,
        sheetName: sheetTabName
      });
      sheetKeys = keys;
      links = keys.links || [];
    } catch (err) {
      sheetError = String(err?.message || err);
      await setStatus(
        `Sheet duplicate check failed (${sheetError}). Deduping within this queue only…`
      );
    }
  } else {
    await setStatus("Google Sheet not configured — deduping within this queue only…");
  }

  // A link whose only sheet row says "Queued — skip undone" (hand skip undone) is not a duplicate.
  const knownLinks = buildKnownLinkSet(
    dropRequeuedSheetLinks(links, sheetKeys?.linkStatuses || [], normalizeJobLink)
  );
  const queue = await getQueue();
  const person = await getActivePerson().catch(() => null);
  // Applied-company history: Applied queue rows + the sheet tab's Applied rows (employers of past
  // runs that a fresh sheet load dropped from the queue). Awaited so the pre-check that follows
  // at Start sees them; a failure only means a smaller history.
  await rememberAppliedCompanies(appliedCompanyRowsFromQueue(queue, person), "queue");
  if (sheetKeys) {
    await rememberAppliedCompanies(appliedCompanyRowsFromSheetKeys(sheetKeys, person), "sheet");
  }
  const duplicates = [];
  const restored = [];
  const seenLinks = new Set(knownLinks);

  for (const job of queue) {
    if (person && !jobBelongsToPerson(job, person)) continue;
    if (isCompanyOnlyDuplicateSkip(job)) continue;
    if (!(job.status === "done" || job.status === "skipped" || job.applied || job.inactive)) {
      continue;
    }
    const linkKey = normalizeJobLink(job.jdLink || "");
    if (linkKey) seenLinks.add(linkKey);
  }

  const next = queue.map((job) => {
    const companyOnlySkip = isCompanyOnlyDuplicateSkip(job);
    if ((job.status === "done" || job.status === "skipped") && !companyOnlySkip) return job;
    if (person && job.profileId && !jobBelongsToPerson(job, person)) return job;
    const linkKey = normalizeJobLink(job.jdLink || "");

    if (linkKey && seenLinks.has(linkKey)) {
      duplicates.push(job);
      return {
        ...job,
        status: "skipped",
        error: sheetConfigured
          ? "Duplicate — same job link already in Google Sheet (or earlier in this CSV)"
          : "Duplicate — same job link already earlier in this CSV"
      };
    }

    if (linkKey) seenLinks.add(linkKey);
    if (companyOnlySkip) {
      restored.push(job);
      return {
        ...job,
        status: "pending",
        error: "",
        companySheetSkipLocked: false,
        applyAttempted: false,
        applyAttempts: 0
      };
    }
    return person?.id ? { ...job, profileId: job.profileId || person.id } : job;
  });

  if (duplicates.length || restored.length) {
    await setQueue(next);
    if (notifySlack) {
      await trySlackDuplicates(duplicates, links.length);
    }
  }

  return {
    ok: sheetConfigured ? !sheetError : true,
    checked: true,
    skipped: duplicates.length,
    sheetLinkCount: links.length,
    pendingLeft: next.filter((j) => j.status === "pending" || j.status === "error").length,
    duplicates,
    ...(!sheetConfigured
      ? { reason: "Google Sheet not configured — duplicate check used queue only." }
      : {}),
    ...(sheetError ? { error: sheetError } : {})
  };
}

function startDownload(url, filename) {
  const safeName = assertDownloadsRelativeFilename(filename);
  return new Promise((resolve, reject) => {
    chrome.downloads.download(
      {
        url,
        filename: safeName,
        saveAs: false,
        conflictAction: "uniquify"
      },
      (downloadId) => {
        if (chrome.runtime.lastError) {
          reject(
            new Error(
              `${chrome.runtime.lastError.message} (filename: ${safeName})`
            )
          );
          return;
        }
        if (typeof downloadId !== "number") {
          reject(new Error(`Chrome refused the download (no id returned; filename: ${safeName}).`));
          return;
        }
        resolve(downloadId);
      }
    );
  });
}

/**
 * chrome.downloads only accepts paths relative to Downloads.
 * Absolute / empty / ".." paths make Chromium save data: URLs as bare "download"
 * (sometimes "download.js" when MIME is mis-guessed).
 */
function assertDownloadsRelativeFilename(filename) {
  let s = String(filename || "")
    .trim()
    .replace(/\\/g, "/");
  if (!s) {
    throw new Error("Download filename is empty — refusing to save as generic download.");
  }
  if (/^[a-zA-Z]:\//.test(s) || s.startsWith("/") || s.startsWith("//")) {
    throw new Error(
      `Download path must be relative to Downloads (got absolute: ${s}). Use Applications-{Name}/…`
    );
  }
  if (s.split("/").some((part) => part === ".." || part === "")) {
    throw new Error(`Download path has invalid segments: ${s}`);
  }
  // Strip a leading "Downloads/" if the user pasted a full path fragment.
  s = s.replace(/^Downloads\//i, "");
  if (!s || /^download(\.\w+)?$/i.test(s.split("/").pop() || "")) {
    throw new Error(`Refusing unsafe download filename: ${filename}`);
  }
  return s;
}

async function downloadDataUrl(url, filename, { timeoutMs = 60000, pollMs = 1000 } = {}) {
  const downloadId = await startDownload(url, filename);
  await waitForDownloadComplete(downloadId, timeoutMs, pollMs);
  return downloadId;
}

/**
 * chrome.downloads.download() resolves as soon as the download *starts*, so an
 * interrupted write (blocked, disk full, bad path) used to be reported as a
 * success. Wait for the terminal state and surface the real error instead.
 */
function waitForDownloadComplete(downloadId, timeoutMs = 60000, pollMs = 1000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const pollEvery = Math.max(100, Number(pollMs) || 1000);

    const finish = (err, filename) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(poll);
      chrome.downloads.onChanged.removeListener(onChanged);
      if (err) reject(err);
      else resolve(filename || "");
    };

    const inspect = (item) => {
      if (!item) return;
      if (item.state === "complete") finish(null, item.filename);
      else if (item.state === "interrupted") {
        finish(new Error(`Download interrupted (${item.error || "unknown reason"}).`));
      }
    };

    const onChanged = (delta) => {
      if (delta.id !== downloadId) return;
      if (delta.state?.current === "complete") {
        chrome.downloads.search({ id: downloadId }).then(
          (items) => finish(null, items?.[0]?.filename || ""),
          () => finish(null, "")
        );
      } else if (delta.state?.current === "interrupted") {
        finish(new Error(`Download interrupted (${delta.error?.current || "unknown reason"}).`));
      }
    };
    chrome.downloads.onChanged.addListener(onChanged);

    // The terminal state can land before the listener attaches (data: URLs are fast).
    const check = () => {
      chrome.downloads.search({ id: downloadId }).then((items) => inspect(items?.[0]), () => {});
    };
    const poll = setInterval(check, pollEvery);
    check();

    const timer = setTimeout(() => {
      // Slow disk is not a failure — treat a still-running download as started.
      finish(null, "");
    }, timeoutMs);
  });
}

/** data: URLs have size limits — keep JD downloads under a safe ceiling. */
function downloadTextFile(text, mimeType, filename) {
  let body = String(text || "");
  const maxChars = 400000;
  if (body.length > maxChars) {
    body = `${body.slice(0, maxChars)}\n\n---\n[Truncated for download size limit]\n`;
  }
  const url = `data:${mimeType};charset=utf-8,${encodeURIComponent(body)}`;
  // Small text finishes almost immediately — poll faster / fail soft sooner.
  return downloadDataUrl(url, filename, { timeoutMs: 15000, pollMs: 200 });
}

function downloadBase64File(base64, mimeType, filename) {
  const url = `data:${mimeType};base64,${base64}`;
  return downloadDataUrl(url, filename, { timeoutMs: 60000, pollMs: 300 });
}

function sanitizePathSegment(value, fallback = "untitled") {
  const cleaned = String(value || "")
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "")
    .slice(0, 80)
    .trim();
  return cleaned || fallback;
}

/**
 * Prefer the active person's save folder (sheet tab name under Downloads).
 * Explicit override wins when it already targets that person route.
 */
async function resolveOutputDir(explicit = "") {
  let person = null;
  let personDir = "";
  try {
    person = await getActivePerson();
    personDir = resolveOutputDirForPerson(person);
  } catch {
    personDir = "";
  }

  const fromArg = normalizeDownloadsRelativeDir(explicit, "");
  if (fromArg && personDir) {
    const personKey = personDir.toLowerCase();
    const argKey = fromArg.toLowerCase();
    const personFolder = String(
      person?.sheetTabName || person?.outputDir || outputDirFromPerson({ ...(person || {}), outputDir: "" }) || ""
    )
      .trim()
      .toLowerCase();
    if (
      argKey === personKey ||
      argKey.startsWith(personKey + "/") ||
      personKey.startsWith(argKey + "/") ||
      (personFolder && argKey.includes("/" + personFolder))
    ) {
      return fromArg;
    }
  }
  if (personDir) return personDir;

  if (fromArg && !isGenericApplicationsDir(fromArg)) return fromArg;

  try {
    const data = await chrome.storage.local.get(["output_dir", "batch_output_dir"]);
    const stored = normalizeDownloadsRelativeDir(
      data.output_dir || data.batch_output_dir || "",
      ""
    );
    if (stored && personDir) {
      const storedKey = stored.toLowerCase();
      const personKey = personDir.toLowerCase();
      if (storedKey === personKey || storedKey.startsWith(personKey + "/")) return stored;
    }
    if (stored && !isGenericApplicationsDir(stored) && !personDir) return stored;
    if (stored && !personDir) return stored;
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    // ignore
  }
  return personDir || fromArg || "Applications";
}

function joinDownloadPath(...parts) {
  return parts
    .map((part) => String(part || "").replace(/^\/+|\/+$/g, "").replace(/\\/g, "/"))
    .filter(Boolean)
    .join("/");
}

function buildJdTxtContent({ jobTitle, companyName, jdLink, jdText }) {
  return [
    `Job Title: ${jobTitle || ""}`,
    `Company: ${companyName || ""}`,
    `JD Link: ${jdLink || ""}`,
    "",
    "---",
    "",
    jdText || ""
  ].join("\n");
}

/** Runs in the job page: text of the biggest description-like block, else the whole page. */
function readJobDescriptionInPage() {
  const body = document.body;
  if (!body) return "";
  const sel = [
    '[itemprop="description"]',
    '[class*="jobDescription" i]',
    '[class*="job-description" i]',
    '[class*="description" i]',
    '[id*="description" i]',
    "article",
    "main"
  ].join(",");
  let best = "";
  for (const el of document.querySelectorAll(sel)) {
    const t = String(el.innerText || "");
    if (t.length > best.length) best = t;
  }
  return best.length >= 400 ? best : String(body.innerText || "");
}

/**
 * Runs in the job page: employer-name candidates, best first (JSON-LD hiringOrganization,
 * Indeed's company header "Pennant Solutions Group - Richmond, VA", itemprop, company-name
 * classes). Self-contained (serialized by executeScript); pickEmployerName cleans them.
 */
function readJobEmployerCandidatesInPage() {
  const out = [];
  const push = (v) => {
    const t = String(v || "").replace(/\s+/g, " ").trim();
    if (t && t.length <= 200) out.push(t);
  };
  const walk = (node, depth = 0) => {
    if (!node || typeof node !== "object" || depth > 6) return;
    if (Array.isArray(node)) {
      node.forEach((n) => walk(n, depth + 1));
      return;
    }
    const org = node.hiringOrganization;
    if (org) push(typeof org === "string" ? org : org.name);
    if (node["@graph"]) walk(node["@graph"], depth + 1);
  };
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      walk(JSON.parse(s.textContent || ""));
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* bad JSON-LD */
    }
  }
  const sels = [
    '[data-testid="inlineHeader-companyName"]',
    '[data-testid="jobsearch-CompanyInfoContainer"] [data-company-name]',
    "[data-company-name]",
    '[data-testid="jobsearch-CompanyInfoContainer"] a',
    '[itemprop="hiringOrganization"] [itemprop="name"]',
    '[class*="company-name" i]',
    '[class*="companyName" i]'
  ];
  for (const sel of sels) {
    for (const el of document.querySelectorAll(sel)) {
      push(el.getAttribute?.("data-company-name") || el.innerText || el.textContent);
      if (out.length > 12) return out;
    }
  }
  return out;
}

/**
 * Open the job link in a background tab, read the posting text (and, with wantCompany, the
 * employer name), close the tab. → { text, company }.
 */
async function fetchJobPageFromLink(url, { wantText = true, wantCompany = false } = {}) {
  const empty = { text: "", company: "" };
  if (!canFetchJdFromLink(url)) return empty;
  let tabId = null;
  try {
    const tab = await chrome.tabs.create({ url, active: false });
    tabId = tab?.id ?? null;
    if (typeof tabId !== "number") return empty;
    await waitForTabComplete(tabId, 30000).catch(() => {});
    await sleep(2500); // JS-rendered boards fill the description after "complete"
    let text = "";
    let company = "";
    if (wantText) {
      const results = await chrome.scripting.executeScript({
        target: { tabId },
        func: readJobDescriptionInPage
      });
      text = cleanJobPageText(results?.[0]?.result || "");
    }
    if (wantCompany) {
      const res = await chrome.scripting
        .executeScript({ target: { tabId }, func: readJobEmployerCandidatesInPage })
        .catch(() => null);
      company = pickEmployerName(res?.[0]?.result || []);
    }
    return { text, company };
  } catch {
    return empty;
  } finally {
    if (typeof tabId === "number") await chrome.tabs.remove(tabId).catch(() => {});
  }
}

// MV3 service workers have no URL.createObjectURL / Blob URL support,
// so all downloads use data: URLs (see downloadTextFile / downloadBase64File above).

/** First-name token for files like Name_Resume.pdf / Name_Cover Letter.pdf */
function outputNameToken(jobMeta = {}, resumeData = {}) {
  const token = personOutputNameToken({
    resumeFilePrefix: jobMeta.resumeFilePrefix,
    name: resumeData?.name || jobMeta.personName || ""
  });
  return sanitizePathSegment(token, "Applicant");
}

async function autoDownloadResumeFiles(rawText, resumeData, jobMeta = {}) {
  // Style comes from the selected Brightstar template; content comes from resume JSON.
  const templateId = jobMeta.templateId || DEFAULT_TEMPLATE_ID;
  // Always re-resolve so a stale "Applications" Start value cannot orphan custom profiles.
  const outputDir = await resolveOutputDir(jobMeta.outputDir);
  const jobFolder = buildJobFolderName(jobMeta);
  const jobDir = joinDownloadPath(outputDir, jobFolder);
  const nameToken = outputNameToken(jobMeta, resumeData);
  const resumePdfName = `${nameToken}_Resume.pdf`;

  const jdTxt = buildJdTxtContent({
    jobTitle: jobMeta.jobTitle || "",
    companyName: jobMeta.companyName || "",
    jdLink: jobMeta.jdLink || "",
    jdText: jobMeta.jdText || ""
  });

  const saved = { jd: false, pdf: false, pdfError: "", resumePdfName, nameToken };

  await setStatus(`Saving jd.txt → Downloads / ${jobDir}`);
  try {
    await downloadTextFile(jdTxt, "text/plain", joinDownloadPath(jobDir, "jd.txt"));
    saved.jd = true;
  } catch (err) {
    throw new Error(`Failed to save jd.txt: ${String(err?.message || err)}`);
  }

  // Last content change before the file is written. Generated resumes lock to the
  // job person's master (profileId, else active). Paste export keeps preview lines.
  const certPerson = await personForCertLock(jobMeta);
  const certOut = applyCertificationsForOutput(resumeData, {
    masterText: certPerson?.masterResume || "",
    preserveCertifications: jobMeta.preserveCertifications === true
  });
  resumeData = certOut.data;

  // Persist JSON snapshot immediately so progress is visible even if PDF hangs.
  try {
    await persistActiveResumeJson(resumeData, {
      last_response: String(rawText || "").slice(0, 200000),
      last_output_dir: jobDir
    });
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    // ignore
  }

  let html = "";
  try {
    await setStatus("Building resume HTML…");
    const accentId = Object.prototype.hasOwnProperty.call(jobMeta, "templateAccent")
      ? accentById(jobMeta.templateAccent)
        ? jobMeta.templateAccent
        : ""
      : await pickTemplateAccent(templateId, {});
    html = resumeJsonToHtml(resumeData, templateId, { accentId });
  } catch (err) {
    throw new Error(`Resume HTML render failed: ${String(err?.message || err)}`);
  }

  await setStatus(
    `Saving ${resumePdfName} with ${certOut.note}… (Allow debugger if Chrome prompts — do not ignore the dialog)`
  );
  try {
    const pdfBase64 = await htmlToPdfBase64(html);
    await setStatus(`Downloading ${resumePdfName}…`);
    await downloadBase64File(pdfBase64, "application/pdf", joinDownloadPath(jobDir, resumePdfName));
    saved.pdf = true;
    await setLastGeneratedDocs({
      resume: { fileName: resumePdfName, mimeType: "application/pdf", base64: pdfBase64 },
      folderName: jobDir,
      jobDir,
      csvRow: jobMeta.csvRow,
      jdLink: jobMeta.jdLink || ""
    }).catch(() => {});
  } catch (err) {
    saved.pdfError = `${resumePdfName} failed: ${String(err?.message || err)}`;
    throw new Error(saved.pdfError);
  }

  return { jobDir, resumeFilePrefix: `${nameToken}_Resume`, nameToken, resumePdfName, saved };
}

/**
 * Paste resume text (or JSON) → job folder (jd.txt + resume PDF) + Applied on Google Sheet.
 * Same save/sheet path as Manual Bid Confirm, without AI cover letter.
 */
async function exportStyledResumePdf(jsonText, { templateId = "", jobMeta = {}, resumeData: providedResume } = {}) {
  const person = await getActivePerson().catch(() => null);
  let resumeData = null;
  if (providedResume && typeof providedResume === "object") {
    // Prefer preview-saved / flushed JSON so edits are not clobbered by re-parsing the textarea.
    resumeData = sanitizeResumeData(providedResume) || providedResume;
  } else {
    const raw = String(jsonText || "").trim();
    if (!raw) throw new Error("Paste resume text first.");
    resumeData = resolvePastedResume(raw, { person });
  }
  if (!isStyledExportResume(resumeData)) {
    throw new Error(
      "Could not build a resume from that paste. Include a name and body text (summary, experience, or skills)."
    );
  }
  resumeData = sanitizeResumeData(resumeData) || resumeData;

  const jdLink = String(jobMeta.jdLink || "").trim();
  const jobTitle = String(jobMeta.jobTitle || "").trim();
  const companyName = String(jobMeta.companyName || "").trim();
  if (!jobTitle && !companyName) throw new Error("Add a job title or company.");

  const tid =
    String(templateId || jobMeta.templateId || "").trim() ||
    (await pickTemplateId(jobMeta, person || {})) ||
    DEFAULT_TEMPLATE_ID;
  const resumeFilePrefix = normalizeResumeFilePrefix(
    jobMeta.resumeFilePrefix || person?.resumeFilePrefix,
    person?.name || person?.label || resumeData?.name || ""
  );
  let meta = {
    ...jobMeta,
    jobTitle,
    companyName,
    jdLink,
    jdText: String(jobMeta.jdText || "").trim(),
    templateId: tid,
    resumeFilePrefix,
    personName: person?.name || person?.label || resumeData?.name || "",
    profileId: jobMeta.profileId || person?.id || "",
    bidSource: "one-off",
    preserveCertifications: true,
    outputDir: await resolveOutputDir(
      jobMeta.outputDir || (person ? outputDirFromPerson(person) : "")
    )
  };

  const csvRow = await ensureOneOffQueueJob(meta);
  meta = { ...meta, csvRow };

  await chrome.storage.local
    .set({
      style_export_paste_json: resumeData,
      selected_template_id: tid
    })
    .catch(() => {});

  await setStatus("Saving jd.txt + resume PDF…");
  const result = await saveResumeAndCoverLetter(
    null,
    JSON.stringify(resumeData, null, 2),
    resumeData,
    meta,
    { runCoverLetter: false, preserveCertifications: true }
  );

  await updateQueueJob(csvRow, {
    status: "done",
    jobDir: result.savedDir,
    profileId: meta.profileId || "",
    bidSource: "one-off",
    error: ""
  }).catch(() => {});
  await rememberApplyHistory(csvRow, {
    jobDir: result.savedDir,
    jdLink: meta.jdLink || "",
    status: "done",
    title: meta.jobTitle,
    company: meta.companyName
  }).catch(() => {});

  await setStatus(result.status);
  return { ok: true, status: result.status, savedDir: result.savedDir, templateId: tid, resumeData };
}

/**
 * Template + resume text/JSON → PDF and/or DOCX in Downloads/StyledResumes.
 * No job title / company / JD, no person profile, no queue row, no Sheet write —
 * the job-bound `exportStyledResumePdf` above is unchanged and stays the Manual Bid path.
 */
async function exportStyledResumeStandalone(
  jsonText,
  {
    templateId = "",
    format = "",
    resumeData: providedResume = null,
    lockCertifications = false,
    profileId = ""
  } = {}
) {
  let resumeData = null;
  if (providedResume && typeof providedResume === "object") {
    resumeData = sanitizeResumeData(providedResume) || providedResume;
  } else {
    const raw = String(jsonText || "").trim();
    if (!raw) throw new Error("Paste resume text first.");
    // No profile fallback, no bot rewrite rules, every pasted line kept (resume-fidelity.js).
    resumeData = resolveLosslessResume(raw).data;
  }
  if (!isStyledExportResume(resumeData)) {
    throw new Error(
      "Could not build a resume from that paste. Include a name and body text (summary, experience, or skills)."
    );
  }

  // Draft Download PDF/Word locks to the person's master. Paste / verbatim keeps lines as shown.
  const preserve =
    resumeData?.verbatim === true || lockCertifications !== true;
  const certPerson = preserve
    ? null
    : await personForCertLock({ profileId: profileId || "" });
  const certOut = applyCertificationsForOutput(resumeData, {
    masterText: certPerson?.masterResume || "",
    preserveCertifications: preserve
  });
  resumeData = certOut.data;

  const stored = await chrome.storage.local.get("selected_template_id").catch(() => ({}));
  const tid =
    String(templateId || stored?.selected_template_id || "").trim() || DEFAULT_TEMPLATE_ID;
  const plan = buildStandaloneExportPlan(resumeData, { format });

  for (const file of plan.files) {
    if (file.format === "pdf") {
      await setStatus(`Building resume HTML (${certOut.note})…`);
      const accentId = await pickTemplateAccent(tid, {});
      const html = resumeJsonToHtml(resumeData, tid, { accentId });
      const pdfBase64 = await htmlToPdfBase64(html);
      await setStatus(`Downloading ${file.fileName}…`);
      await downloadBase64File(pdfBase64, file.mimeType, file.path);
    } else {
      await setStatus(`Downloading ${file.fileName}…`);
      await downloadBase64File(bytesToBase64(buildResumeDocx(resumeData)), file.mimeType, file.path);
    }
  }

  return {
    ok: true,
    status: `${standaloneStatusLine(plan)} · ${certOut.note}`,
    savedDir: plan.dir,
    files: plan.files.map((f) => f.fileName),
    templateId: tid,
    certificationNote: certOut.note
  };
}

/** Status fragment for a best-effort Email Bid / Reply sheet write. */
function replySheetNote(sheetResult) {
  if (sheetResult?.skipped && sheetResult?.reason === "no-sheet") return " · sheet not configured";
  if (sheetResult?.reason === "no-job-identity") {
    return " · sheet skipped (add a title, company, or link)";
  }
  if (sheetResult?.ok === false) {
    return ` · sheet failed: ${String(sheetResult.error || sheetResult.reason || "unknown").slice(0, 80)}`;
  }
  if (sheetResult?.appended) return " · sheet Applied (new row)";
  if (sheetResult?.ok !== false) return " · sheet Applied";
  return "";
}

/**
 * Reply Send: log the sheet row only. Does not download jd.txt, a resume, or a cover letter.
 */
async function saveReplyJobFiles(jobMeta = {}) {
  const person = await getActivePerson().catch(() => null);
  const meta = {
    ...jobMeta,
    jobTitle: String(jobMeta.jobTitle || jobMeta.title || "").trim(),
    companyName: String(jobMeta.companyName || jobMeta.company || "").trim(),
    jdLink: String(jobMeta.jdLink || "").trim(),
    jdText: String(jobMeta.jdText || "").trim(),
    salary: String(jobMeta.salary || "").trim(),
    profileId: jobMeta.profileId || person?.id || "",
    bidSource: "email-bid"
  };
  const sheetResult = await recordEmailBidSheetApplied(meta);
  const status = `Reply${replySheetNote(sheetResult)}`;
  await setStatus(status);
  return { ok: true, sheetResult, status, saved: [] };
}

/** Write jd.txt only under the person's Downloads job folder. */
async function saveJdTxtOnly(jobMeta = {}) {
  const outputDir = await resolveOutputDir(jobMeta.outputDir);
  const jobFolder = buildJobFolderName(jobMeta);
  const jobDir = joinDownloadPath(outputDir, jobFolder);
  const jdTxt = buildJdTxtContent({
    jobTitle: jobMeta.jobTitle || "",
    companyName: jobMeta.companyName || "",
    jdLink: jobMeta.jdLink || "",
    jdText: jobMeta.jdText || ""
  });
  await setStatus(`Saving jd.txt → Downloads / ${jobDir}`);
  await downloadTextFile(jdTxt, "text/plain", joinDownloadPath(jobDir, "jd.txt"));
  return { jobDir };
}

/** Profile apply log: jd.txt + sheet Applied. No AI, PDF, or Apply clicks. */
async function logProfileApply(jobMeta = {}) {
  const person = await getActivePerson().catch(() => null);
  const jobTitle = String(jobMeta.jobTitle || "").trim();
  const companyName = String(jobMeta.companyName || "").trim();
  const jdLink = String(jobMeta.jdLink || "").trim();
  const jdText = String(jobMeta.jdText || "").trim();
  if (!jobTitle && !companyName) throw new Error("Add a job title or company.");
  if (!jdLink && !jdText) throw new Error("Add a JD link or paste the job description.");

  let meta = {
    ...jobMeta,
    jobTitle,
    companyName,
    jdLink,
    jdText,
    salary: String(jobMeta.salary || "").trim(),
    profileId: jobMeta.profileId || person?.id || "",
    personName: person?.name || person?.label || "",
    resumeFilePrefix: normalizeResumeFilePrefix(
      jobMeta.resumeFilePrefix || person?.resumeFilePrefix,
      person?.name || person?.label || ""
    ),
    bidSource: "profile-apply",
    outputDir: await resolveOutputDir(
      jobMeta.outputDir || (person ? outputDirFromPerson(person) : "")
    )
  };

  const linkDup = await isJobLinkAlreadyCovered(meta.jdLink, { purpose: "apply" });
  if (linkDup.covered) {
    const status = `Already Applied — ${linkDup.reason || "same job link on sheet"}`;
    await setStatus(status);
    return { ok: true, duplicate: true, status };
  }

  const { jobDir } = await saveJdTxtOnly(meta);

  let spreadsheetUrl = String(jobMeta.spreadsheetUrl || "").trim();
  let sheetsWebAppUrl = String(jobMeta.sheetsWebAppUrl || "").trim();
  let sheetTabName = String(jobMeta.sheetTabName || jobMeta.sheetName || "").trim();
  if (!spreadsheetUrl || !sheetsWebAppUrl || !sheetTabName) {
    const sheetCfg = await getSheetConfig();
    if (!spreadsheetUrl) spreadsheetUrl = String(sheetCfg.spreadsheetUrl || "").trim();
    if (!sheetsWebAppUrl) sheetsWebAppUrl = String(sheetCfg.webAppUrl || "").trim();
    if (!sheetTabName) sheetTabName = String(sheetCfg.sheetTabName || "").trim();
  }

  let sheetLabel = "";
  if (spreadsheetUrl && sheetsWebAppUrl) {
    await setStatus("Recording Applied on Google Sheet (Profile apply)…");
    try {
      const sheetResult = await markJobAppliedOnSpreadsheet({
        spreadsheetUrl,
        webAppUrl: sheetsWebAppUrl,
        sheetName: sheetTabName,
        jobNo: meta.csvRow != null ? meta.csvRow : meta.jobNo || "",
        jobTitle: meta.jobTitle,
        companyName: meta.companyName,
        jdLink: meta.jdLink,
        salary: meta.salary || "",
        bidSource: "profile-apply"
      });
      sheetLabel = sheetResult.status || formatAppliedStatus();
    } catch (sheetErr) {
      const status = `jd.txt saved to Downloads / ${jobDir}, but sheet failed: ${String(sheetErr?.message || sheetErr)}`;
      await setStatus(status);
      return { ok: true, savedDir: jobDir, status, sheetError: String(sheetErr?.message || sheetErr) };
    }
  } else {
    const status = `jd.txt saved to Downloads / ${jobDir}. Configure Google Sheet to record Applied.`;
    await setStatus(status);
    return { ok: true, savedDir: jobDir, status };
  }

  const status = `jd.txt saved · Sheet: ${sheetLabel} (Profile apply)`;
  await setStatus(status);
  return { ok: true, savedDir: jobDir, status, duplicate: false };
}

function coverLetterTextToParagraphs(raw) {
  let s = stripChatGptChrome(raw);

  // If ChatGPT returned HTML anyway, convert block boundaries to newlines, then strip tags.
  if (/<\/?[a-z][^>]*>/i.test(s)) {
    s = s
      .replace(/<\s*br\s*\/?>/gi, "\n")
      .replace(/<\/\s*(p|div|h[1-6]|li|section|article)\s*>/gi, "\n\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&nbsp;/g, " ");
  }

  // Strip ChatGPT message-toolbar labels that innerText captures around the
  // reply (e.g. a leading "Edit", "Copy", "Share"). Remove them line by line
  // from the very start so the letter opens with the real salutation.
  let prevLabel;
  do {
    prevLabel = s;
    s = s.replace(
      /^\s*(?:edit|copy code|copy|share|regenerate(?: response)?|read aloud|good response|bad response|continue|stop generating)\s*(?:\r?\n)+/i,
      ""
    );
  } while (s !== prevLabel);

  // Strip markdown code fences / links ChatGPT sometimes injects.
  s = s.replace(/```[a-z]*\s*/gi, "").replace(/```/g, "");
  s = s.replace(/\[([^\]]*)\]\(([^)]+)\)/g, "$1");
  s = s.replace(/https?:\/\/[^\s)]+/gi, (url) => {
    // Keep bare URLs out of the letter body — signature already has LinkedIn.
    if (/linkedin\.com/i.test(url) || /mailto:/i.test(url)) return "";
    return url;
  });

  return s
    .split(/\n\s*\n+/)
    .map((p) => p.replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, " ").trim())
    .filter(Boolean);
}

function cleanCoverLetterParagraphs(paragraphs, name) {
  const nameLc = String(name || "").toLowerCase().trim();
  const firstNameLc = nameLc.split(/\s+/)[0] || "";
  const closingRe = /^(sincerely|regards|best regards|kind regards|warm regards|best|respectfully|thank you)\b[,.]?$/i;
  const uiLabelRe =
    /^(edit|copy code|copy|share|regenerate( response)?|read aloud|good response|bad response|continue|stop generating)$/i;

  // "Sincerely, <name>" (lines joined) + ChatGPT suggestion chips after it.
  const unfenced = (Array.isArray(paragraphs) ? paragraphs : []).map((p, i, all) => {
    let s = String(p || "");
    if (i === 0) s = stripWritingBlockFence(s);
    if (i === all.length - 1) s = stripWritingBlockFence(s);
    return s;
  });
  return dropTrailingSignoff(unfenced, name).filter((p) => {
    const lc = p.toLowerCase().trim();
    if (!lc) return false;
    if (uiLabelRe.test(lc)) return false; // ChatGPT message-toolbar button labels
    if (/chatgpt can make mistakes|check important info|latest response|thinking effort/i.test(lc)) return false;
    if (closingRe.test(lc)) return false; // local signature adds this
    if (nameLc && lc === nameLc) return false; // trailing full-name line
    if (firstNameLc && lc === firstNameLc) return false; // trailing first-name line
    if (/^(email|phone|linkedin|mobile|tel)\s*:/i.test(p)) return false; // contact echoes
    // Drop accidental JSON / resume dumps into the letter body.
    if (/^\s*\{/.test(p) && /"experience"|"technicalSummary"/i.test(p)) return false;
    if (/^["']?name["']?\s*:/i.test(p)) return false;
    return true;
  });
}

/** Read only the newest assistant turn — used so cover letters are not the prior JSON. */
async function readLatestAssistantPlainText(tabId) {
  if (typeof tabId !== "number") return "";
  await ensureChatGptDomHarvest(tabId);
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: readNewestAssistantProseInPage
    });
    return String(results?.[0]?.result || "").trim();
  } catch {
    return "";
  }
}

/** Newest assistant turn even when it is a short Q&A paragraph, not a cover letter. */
async function readLatestAssistantAnswer(tabId) {
  if (typeof tabId !== "number") return "";
  await ensureChatGptDomHarvest(tabId);
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: readNewestAssistantTurnInPage
    });
    return String(results?.[0]?.result || "").trim();
  } catch {
    return "";
  }
}

/**
 * Person whose master resume owns certifications for this job.
 * Prefer jobMeta.profileId so Confirm/batch stay correct if the UI active
 * person was switched after Generate.
 */
async function personForCertLock(jobMeta = {}) {
  const profileId = String(jobMeta?.profileId || "").trim();
  if (profileId) {
    try {
      const person = await getProfileById(profileId);
      if (person?.id) return person;
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* fall through */
    }
  }
  return getActivePerson().catch(() => null);
}

/** Prefer person-profile contact over ChatGPT-mangled JSON fields. */
async function finalizeResumeData(
  resumeData,
  { preserveCertifications = false, jobMeta = null } = {}
) {
  let data = sanitizeResumeData(resumeData) || resumeData;
  if (!data || typeof data !== "object") return data;
  const certPerson = await personForCertLock(jobMeta || {});
  try {
    const contact = await getAutofillContact();
    // Always prefer saved person contact when present — AI often invents stale phones.
    data = {
      ...data,
      name: contact.name || data.name,
      email: contact.email || data.email,
      phone: contact.phone || data.phone,
      linkedin: contact.linkedin || data.linkedin,
      location: contact.location || data.location
    };
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    // keep sanitized contact fields
  }
  // Master certification list is locked outside the contact try — a contact
  // lookup failure must not leave the model's shortened list on the PDF.
  // Paste export sets preserveCertifications so the preview lines stay.
  if (!preserveCertifications) {
    data = enforceMasterCertifications(data, certPerson?.masterResume || "");
  }
  return sanitizeResumeData(data);
}

// Replace every markdown link `[text](url)` with its destination URL.
function stripMarkdownLink(value) {
  return String(value || "")
    .replace(/\[([^\]]*)\]\(([^)]+)\)/g, (_match, _text, url) => url)
    .trim();
}

function buildCoverLetterHtml(rawText, contact = {}) {
  const esc = (v) =>
    String(v || "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");

  const name = String(contact.name || "").trim() || "Applicant";
  const title = String(contact.signatureTitle || contact.headline || "").trim();
  const email = stripMarkdownLink(contact.email || "")
    .replace(/^mailto:/i, "")
    .trim();
  let phone = String(contact.phone || "")
    .replace(/^\+1\s*/i, "")
    .trim();
  let linkedin = stripMarkdownLink(contact.linkedin || "").trim();
  if (linkedin && !/^https?:\/\//i.test(linkedin)) linkedin = `https://${linkedin}`;
  if (linkedin && !/\/$/.test(linkedin)) linkedin = `${linkedin}/`;

  const paragraphs = cleanCoverLetterParagraphs(coverLetterTextToParagraphs(rawText), name);
  const bodyHtml = paragraphs.map((p) => `<p>${esc(p)}</p>`).join("\n");

  const signatureLines = [
    `<p>Sincerely,</p>`,
    `<p class="cl-name-sign">${esc(name)}</p>`,
    title ? `<p class="cl-sign-title">${esc(title)}</p>` : "",
    email ? `<p class="cl-sign-line">✉️ <a href="mailto:${esc(email)}">${esc(email)}</a></p>` : "",
    phone ? `<p class="cl-sign-line">📞 ${esc(phone)}</p>` : "",
    linkedin ? `<p class="cl-sign-line">🌐 <a href="${esc(linkedin)}">${esc(linkedin)}</a></p>` : ""
  ].filter(Boolean);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  @page { size: A4; margin: 18mm; }
  body {
    font-family: "Times New Roman", Times, "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", serif;
    font-size: 11pt;
    line-height: 1.45;
    color: #000;
    margin: 0;
  }
  p { margin: 0 0 12px 0; text-align: justify; text-align-last: left; hyphens: none; -webkit-hyphens: none; word-break: normal; overflow-wrap: normal; }
  a, a:visited { color: #000; text-decoration: underline; }
  .signature { margin-top: 6px; }
  .signature p { margin: 0 0 2px 0; text-align: left; }
  .signature .cl-name-sign { font-weight: 700; margin-top: 10px; }
  .signature .cl-sign-title { margin-bottom: 4px; }
  .signature .cl-sign-line { font-size: 10.5pt; }
</style>
</head>
<body>
  ${bodyHtml}
  <div class="signature">
    ${signatureLines.join("\n    ")}
  </div>
</body>
</html>`;
}

async function autoDownloadCoverLetterPdf(
  rawText,
  jobDir,
  contact = {},
  nameToken = "Applicant",
  jobMeta = {}
) {
  const plain = String(rawText || "").trim();
  const token = sanitizePathSegment(nameToken || "Applicant", "Applicant");
  const coverPdfName = `${token}_Cover Letter.pdf`;
  try {
    const html = buildCoverLetterHtml(rawText, contact);
    const pdfBase64 = await htmlToPdfBase64(html);
    await chrome.storage.local.set({
      last_cover_letter_response: plain.slice(0, 100000)
    }).catch(() => {});
    await downloadBase64File(
      pdfBase64,
      "application/pdf",
      joinDownloadPath(jobDir, coverPdfName)
    );
    // The letter text as printed, kept with THIS row's docs for cover-letter text boxes.
    const letterText = cleanCoverLetterParagraphs(
      coverLetterTextToParagraphs(rawText),
      String(contact.name || "").trim() || "Applicant"
    ).join("\n\n");
    await setLastGeneratedDocs({
      coverLetter: { fileName: coverPdfName, mimeType: "application/pdf", base64: pdfBase64 },
      coverText: letterText,
      folderName: jobDir,
      jobDir,
      csvRow: jobMeta.csvRow,
      jdLink: jobMeta.jdLink || ""
    }).catch(() => {});
    return { pdf: true, coverPdfName };
  } catch (err) {
    throw new Error(
      `${coverPdfName} failed (Allow debugger if Chrome prompts): ${String(err?.message || err)}`
    );
  }
}

/** Pause between finished jobs so ChatGPT is less likely to rate-limit.
 * Each job = new chat + resume + cover letter (2–3 sends). Overridable via storage. */
const DEFAULT_JOB_GAP_SEC = 45;
const MIN_JOB_GAP_SEC = 15;
const MAX_JOB_GAP_SEC = 180;
const DEFAULT_HARD_PAUSE_HITS = 3;
const CHATGPT_PACING_KEY = "chatgpt_pacing";

/** Minimum wait after a rate-limit modal before we probe “cleared”. */
const RATE_LIMIT_BASE_WAIT_MS = 60 * 1000;
/** Cap how long we sit on one rate-limit encounter. */
const RATE_LIMIT_MAX_WAIT_MS = 8 * 60 * 1000;
/** Quiet time after a hit before the next Send (overlaps with the wait above). */
const RATE_LIMIT_AFTER_HIT_MS = 45 * 1000;
/** How often to re-check whether the rate-limit UI is gone. */
const RATE_LIMIT_PROBE_MS = 12 * 1000;
/** Brief settle after the UI clears before sending again. */
const RATE_LIMIT_CLEAR_SETTLE_MS = 4 * 1000;
/** Gap before cover-letter send in the same chat. */
const COVER_LETTER_GAP_MS = 6 * 1000;

/** Timestamp of the last ChatGPT rate-limit detection (ms). */
let lastRateLimitHitAt = 0;
/** Escalate job gaps after repeated rate limits in one batch. */
let rateLimitHitsThisBatch = 0;
/** Cached pacing prefs (refreshed at batch start). */
let pacingCache = {
  jobGapSeconds: DEFAULT_JOB_GAP_SEC,
  hardPauseAfterHits: DEFAULT_HARD_PAUSE_HITS
};

/**
 * Rate-limit state survives a worker restart (chrome.storage.session lives until the browser
 * quits): an auto-resumed batch keeps its quiet time and its hard-pause count.
 */
const RATE_LIMIT_SESSION_KEY = "rate_limit_state";

function persistRateLimitState() {
  try {
    Promise.resolve(
      chrome.storage.session?.set({
        [RATE_LIMIT_SESSION_KEY]: { lastRateLimitHitAt, rateLimitHitsThisBatch }
      })
    ).catch((err) => globalThis.__bbSwallow?.(err));
  } catch (err) {
    globalThis.__bbSwallow?.(err);
  }
}

function noteRateLimitHit() {
  lastRateLimitHitAt = Date.now();
  rateLimitHitsThisBatch += 1;
  persistRateLimitState();
}

async function restoreRateLimitState() {
  try {
    const saved = (await chrome.storage.session?.get(RATE_LIMIT_SESSION_KEY))?.[RATE_LIMIT_SESSION_KEY];
    if (!saved) return;
    lastRateLimitHitAt = Math.max(lastRateLimitHitAt, Number(saved.lastRateLimitHitAt) || 0);
    rateLimitHitsThisBatch = Math.max(rateLimitHitsThisBatch, Number(saved.rateLimitHitsThisBatch) || 0);
  } catch (err) {
    globalThis.__bbSwallow?.(err);
  }
}

const rateLimitStateRestored = restoreRateLimitState();

function clampNumber(n, min, max, fallback) {
  const v = Number(n);
  if (!Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}

async function getChatGptPacing() {
  try {
    const data = await chrome.storage.local.get(CHATGPT_PACING_KEY);
    const raw = data[CHATGPT_PACING_KEY] || {};
    return {
      jobGapSeconds: clampNumber(
        raw.jobGapSeconds,
        MIN_JOB_GAP_SEC,
        MAX_JOB_GAP_SEC,
        DEFAULT_JOB_GAP_SEC
      ),
      hardPauseAfterHits: clampNumber(raw.hardPauseAfterHits, 2, 10, DEFAULT_HARD_PAUSE_HITS)
    };
  } catch {
    return {
      jobGapSeconds: DEFAULT_JOB_GAP_SEC,
      hardPauseAfterHits: DEFAULT_HARD_PAUSE_HITS
    };
  }
}

async function refreshPacingCache() {
  pacingCache = await getChatGptPacing();
  return pacingCache;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Human-readable remaining wait (seconds under ~2 min). */
function formatWaitLeft(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  if (s < 120) return `${s}s`;
  return `${Math.ceil(s / 60)}m`;
}

/**
 * Gap between jobs: user base + escalate after rate-limit hits + ±15% jitter
 * so sends are less metronomic.
 */
function currentJobGapMs() {
  const hits = rateLimitHitsThisBatch;
  let base = (pacingCache.jobGapSeconds || DEFAULT_JOB_GAP_SEC) * 1000;
  if (hits >= 3) base = Math.max(base, 90 * 1000);
  else if (hits >= 1) base = Math.max(base, Math.round(base * 1.75));
  const factor = 0.85 + Math.random() * 0.3;
  return Math.round(base * factor);
}

/** After too many ChatGPT rate limits in one batch, pause for a human cool-down. */
async function maybeHardPauseForRateLimit(detail = "") {
  const limit = pacingCache.hardPauseAfterHits || DEFAULT_HARD_PAUSE_HITS;
  if (rateLimitHitsThisBatch < limit) return false;
  const msg =
    `ChatGPT rate-limited ${rateLimitHitsThisBatch}× this batch — paused so the account can cool down. ` +
    `Wait a few minutes, then click Start.${detail ? ` (${detail})` : ""}`;
  await setBatchState("paused");
  await setStatus(msg);
  await chrome.storage.local.set({ generation_running: false });
  await trySlackAlert({
    title: "Batch paused — ChatGPT rate limit ⛔",
    message: msg
  }).catch(() => {});
  return true;
}

/**
 * Detect ChatGPT's "Too many requests" / temporary access limit UI.
 * Also clicks "Got it" when present so the modal does not block the composer.
 */
async function detectChatGptRateLimit(tabId) {
  if (typeof tabId !== "number") return { limited: false };
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const hay = `${document.body?.innerText || ""}`.slice(0, 40000);
        const limited =
          /too many requests/i.test(hay) ||
          /making requests too quickly/i.test(hay) ||
          /temporarily limited access(?: to your conversations)?/i.test(hay) ||
          (/please wait a few minutes/i.test(hay) && /trying again/i.test(hay));

        // Headings / toast nodes often lack role=dialog.
        const nodes = Array.from(
          document.querySelectorAll(
            '[role="dialog"], [role="alertdialog"], [data-testid*="modal"], h2, h3, [class*="toast"], [class*="Toast"], [class*="modal"]'
          )
        );
        const nodeHit = nodes.some((el) => {
          const t = `${el.innerText || el.textContent || ""}`;
          return /too many requests/i.test(t) || /making requests too quickly/i.test(t);
        });

        if (!limited && !nodeHit) return { limited: false, dismissed: false };

        let dismissed = false;
        const buttons = Array.from(document.querySelectorAll("button"));
        for (const btn of buttons) {
          const label = `${btn.textContent || ""} ${btn.getAttribute("aria-label") || ""}`.trim();
          if (/^got it$/i.test(label) || /^ok$/i.test(label) || /^dismiss$/i.test(label)) {
            try {
              btn.click();
              dismissed = true;
              break;
            } catch (err) {
              globalThis.__bbSwallow?.(err);
              // ignore
            }
          }
        }
        return { limited: true, dismissed };
      }
    });
    return results?.[0]?.result || { limited: false };
  } catch {
    return { limited: false };
  }
}

/**
 * Detect Claude overload / capacity / "try again later" UI.
 * Clicks Retry / Try again when present.
 */
async function detectClaudeCapacityLimit(tabId) {
  if (typeof tabId !== "number") return { limited: false };
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const hay = `${document.body?.innerText || ""}`.slice(0, 40000);
        const limited =
          /\bat (?:full )?capacity\b/i.test(hay) ||
          /\boverloaded\b/i.test(hay) ||
          /\bhigh demand\b/i.test(hay) ||
          /\bunable to (?:process|complete) (?:your )?(?:request|message)\b/i.test(hay) ||
          (/\btry again (?:later|in a (?:few |couple )?(?:minutes?|moments?))\b/i.test(hay) &&
            /\b(error|issue|problem|unavailable|capacity)\b/i.test(hay)) ||
          /\bClaude is (?:experiencing|having) (?:high|elevated) (?:traffic|load|demand)\b/i.test(hay);

        if (!limited) return { limited: false, dismissed: false };

        let dismissed = false;
        for (const btn of document.querySelectorAll("button")) {
          const label = `${btn.textContent || ""} ${btn.getAttribute("aria-label") || ""}`.trim();
          if (/^(retry|try again|reload|refresh)$/i.test(label) || /^try again$/i.test(label)) {
            try {
              btn.click();
              dismissed = true;
              break;
            } catch (err) {
              globalThis.__bbSwallow?.(err);
              /* ignore */
            }
          }
        }
        return { limited: true, dismissed };
      }
    });
    return results?.[0]?.result || { limited: false };
  } catch {
    return { limited: false };
  }
}

/** Wait briefly when Claude reports capacity / overload, then resume polling. */
async function waitOutClaudeCapacityLimit(tabId, { maxWaitMs = 3 * 60 * 1000 } = {}) {
  let hit = await detectClaudeCapacityLimit(tabId);
  if (!hit.limited) return false;

  noteRateLimitHit();
  if (await maybeHardPauseForRateLimit("detected while waiting for Claude")) {
    throw new Error("__RATE_LIMIT_PAUSE__");
  }

  const deadline = Date.now() + maxWaitMs;
  await setStatus("Claude capacity / overload — waiting before retry…");
  while (Date.now() < deadline) {
    if (batchControl.skipCurrent || batchControl.stop) throw new Error("__SKIP__");
    await sleep(8000);
    hit = await detectClaudeCapacityLimit(tabId);
    if (!hit.limited) {
      await setStatus("Claude capacity cleared — continuing…");
      return true;
    }
    await setStatus(
      `Claude still overloaded (~${formatWaitLeft(deadline - Date.now())} wait budget left)…`
    );
    await chrome.storage.local.set({ generation_heartbeat: Date.now() }).catch(() => {});
  }
  throw new Error(
    "Claude is still at capacity after waiting. Pause the batch a few minutes, then Retry errors."
  );
}

/** Wait out the mandatory quiet window after a prior rate-limit hit. */
async function enforcePostRateLimitCooldown() {
  if (!lastRateLimitHitAt) return;
  const elapsed = Date.now() - lastRateLimitHitAt;
  const left = RATE_LIMIT_AFTER_HIT_MS - elapsed;
  if (left <= 0) return;
  const until = Date.now() + left;
  while (Date.now() < until) {
    if (batchControl.skipCurrent || batchControl.stop) throw new Error("__SKIP__");
    await setStatus(
      `Post rate-limit cooldown (~${formatWaitLeft(until - Date.now())} left). Leave ChatGPT open…`
    );
    await sleep(Math.min(5000, until - Date.now()));
    await chrome.storage.local.set({ generation_heartbeat: Date.now() }).catch(() => {});
  }
}

/**
 * If ChatGPT is rate-limiting, wait (with status updates). Clicking "Got it"
 * only closes the UI — we still wait a short minimum, then resume as soon as
 * the limit banner stays gone (adaptive, not a fixed 5–10 min sit).
 */
async function waitOutChatGptRateLimit(tabId, { maxWaitMs = RATE_LIMIT_MAX_WAIT_MS } = {}) {
  await enforcePostRateLimitCooldown();

  let hit = await detectChatGptRateLimit(tabId);
  if (!hit.limited) return false;

  noteRateLimitHit();

  if (await maybeHardPauseForRateLimit("detected while waiting for ChatGPT")) {
    throw new Error("__RATE_LIMIT_PAUSE__");
  }

  const started = Date.now();
  await setStatus(
    `ChatGPT rate limit — waiting ~${formatWaitLeft(RATE_LIMIT_BASE_WAIT_MS)}, then probing (Got it only closes the dialog)…`
  );

  while (Date.now() - started < maxWaitMs) {
    if (batchControl.skipCurrent || batchControl.stop) {
      throw new Error("__SKIP__");
    }

    const remaining = Math.max(0, maxWaitMs - (Date.now() - started));
    const slice = Math.min(RATE_LIMIT_PROBE_MS, remaining);
    const until = Date.now() + slice;
    while (Date.now() < until) {
      if (batchControl.skipCurrent || batchControl.stop) throw new Error("__SKIP__");
      await sleep(Math.min(5000, until - Date.now()));
      await chrome.storage.local.set({ generation_heartbeat: Date.now() }).catch(() => {});
      const elapsed = Date.now() - started;
      const minLeft = Math.max(0, RATE_LIMIT_BASE_WAIT_MS - elapsed);
      await setStatus(
        minLeft > 0
          ? `ChatGPT rate limit — min wait (~${formatWaitLeft(minLeft)}), then probe…`
          : `ChatGPT rate limit — probing if clear (~${formatWaitLeft(remaining)} budget left)…`
      );
      await detectChatGptRateLimit(tabId);
    }

    // After half the min wait, start trusting a clear UI (faster resume).
    const earlyProbeAt = Math.round(RATE_LIMIT_BASE_WAIT_MS * 0.5);
    if (Date.now() - started < earlyProbeAt) {
      continue;
    }

    hit = await detectChatGptRateLimit(tabId);
    if (!hit.limited) {
      // Do NOT reset lastRateLimitHitAt here — that used to stack another
      // full after-hit cooldown on top of the wait we already did.
      await setStatus("Rate limit looks clear — brief settle, then continuing…");
      await sleep(RATE_LIMIT_CLEAR_SETTLE_MS);
      return true;
    }

    // Still limited — keep waiting until full base min, then keep probing.
    if (Date.now() - started < RATE_LIMIT_BASE_WAIT_MS) {
      continue;
    }
  }

  throw new Error(
    "ChatGPT rate limit still active after waiting. Pause the batch a few minutes, then Retry errors."
  );
}

async function focusTabForInput(tabId) {
  // ChatGPT's ProseMirror composer only accepts execCommand/paste insertion
  // when its tab is the active, focused tab. Bring it to the foreground first.
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab && typeof tab.windowId === "number") {
      await chrome.windows.update(tab.windowId, { focused: true });
    }
    await chrome.tabs.update(tabId, { active: true });
    // Give the page a moment to regain focus before we type into it.
    await new Promise((resolve) => setTimeout(resolve, 250));
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    // Best-effort focusing; injection below still attempts insertion.
  }
}

/**
 * ChatGPT UI (2026-11) can stay in a phantom "generating" state after the
 * resume reply has finished: Stop button + "Thinking", the user turn shown
 * twice, and nothing streaming. The composer then swallows the same-chat cover
 * prompt (nothing sent; the bot waited 4 min per attempt). A reload of the same
 * /c/<id> clears it. Returns true when the tab was reloaded.
 */
async function clearStuckChatGptGeneration(tabId, provider) {
  if (normalizeAiProvider(provider || AI_PROVIDERS.CHATGPT) !== AI_PROVIDERS.CHATGPT) return false;
  // The Stop button in this state is hidden (aria-label "Stop", no test id), so
  // readAiComposerSendState().generating stays false. The reliable sign is the
  // last user turn rendered twice with identical text.
  const probe = async () => {
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          const users = [...document.querySelectorAll("[data-user-message-bubble]")].map((el) =>
            // The twin copy differs only in spacing between list items.
            String(el.innerText || "").replace(/\s+/g, "")
          );
          const n = users.length;
          const doubled = n >= 2 && users[n - 1].length > 200 && users[n - 1] === users[n - 2];
          return { doubled, len: String(document.querySelector("main")?.innerText || "").length };
        }
      });
      return results?.[0]?.result || { doubled: false, len: -1 };
    } catch {
      return { doubled: false, len: -1 };
    }
  };
  const first = await probe();
  if (!first.doubled) return false;
  await sleep(8000);
  const second = await probe();
  if (!second.doubled || first.len < 0 || second.len !== first.len) return false; // still streaming
  await setStatus("ChatGPT shows the last message twice and nothing streaming — reloading the chat before the cover letter…");
  try {
    await chrome.tabs.reload(tabId);
    await withTimeout(waitForTabComplete(tabId, 30000), 32000, "Timed out reloading ChatGPT.").catch(() => null);
  } catch {
    return false;
  }
  await sleep(4000);
  await ensureChatGptDomHarvest(tabId).catch(() => {});
  return true;
}

/**
 * Whether the AI composer still holds an unsent prompt (common after a missed
 * Send click on same-chat cover letters).
 */
async function readAiComposerSendState(tabId, provider) {
  const p = normalizeAiProvider(provider || AI_PROVIDERS.CHATGPT);
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      args: [p],
      func: (site) => {
        const claude = site === "claude";
        const input = claude
          ? document.querySelector('div[contenteditable="true"][data-testid]') ||
            document.querySelector("div.ProseMirror[contenteditable='true']") ||
            document.querySelector('div[contenteditable="true"]')
          : document.querySelector("#prompt-textarea") ||
            document.querySelector("div.ProseMirror[contenteditable='true']") ||
            document.querySelector("textarea[placeholder*='Message']") ||
            document.querySelector("textarea[placeholder*='Ask']") ||
            document.querySelector("div[contenteditable='true']");
        const composerChars = String(
          input?.innerText || input?.textContent || input?.value || ""
        ).trim().length;
        const stopBtn =
          document.querySelector("button[data-testid='stop-button']") ||
          document.querySelector("button[aria-label='Stop streaming']") ||
          document.querySelector("button[aria-label='Stop generating']") ||
          document.querySelector('[data-is-streaming="true"]');
        const generating = Boolean(
          (stopBtn && stopBtn.offsetParent !== null) ||
            stopBtn?.getAttribute?.("data-is-streaming") === "true"
        );
        const sendCandidates = Array.from(
          document.querySelectorAll(
            [
              "button[data-testid='send-button']",
              "button[data-testid='composer-send-button']",
              "button[data-testid*='send']",
              "#composer-submit-button",
              "button[aria-label*='Send prompt']",
              "button[aria-label*='Send message']",
              "button[aria-label='Send']",
              "button[aria-label*='Send']"
            ].join(", ")
          )
        ).filter((b) => b instanceof HTMLButtonElement);
        const sendBtn = sendCandidates.find((b) => {
          const blob = `${b.getAttribute("data-testid") || ""} ${b.getAttribute("aria-label") || ""} ${b.textContent || ""}`.toLowerCase();
          return !/stop|speech|voice|mic|attach|upload|file/.test(blob);
        });
        const sendEnabled = Boolean(
          sendBtn &&
            !sendBtn.disabled &&
            sendBtn.getAttribute("aria-disabled") !== "true" &&
            !sendBtn.hasAttribute("disabled")
        );
        return {
          composerChars,
          generating,
          hasSend: Boolean(sendBtn),
          sendEnabled,
          stuck: composerChars >= 80 && !generating
        };
      }
    });
    return (
      results?.[0]?.result || {
        composerChars: 0,
        generating: false,
        hasSend: false,
        sendEnabled: false,
        stuck: false
      }
    );
  } catch {
    return {
      composerChars: 0,
      generating: false,
      hasSend: false,
      sendEnabled: false,
      stuck: false
    };
  }
}

/**
 * Re-focus + click Send when a prompt is sitting idle in the composer.
 * Safe for cover-letter follow-ups; does not re-paste text.
 */
async function nudgeStuckAiComposerSend(tabId, provider) {
  const p = normalizeAiProvider(provider || AI_PROVIDERS.CHATGPT);
  await focusTabForInput(tabId);
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      args: [p],
      func: async (site) => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const claude = site === "claude";
        const findInput = () =>
          claude
            ? document.querySelector('div[contenteditable="true"][data-testid]') ||
              document.querySelector("div.ProseMirror[contenteditable='true']") ||
              document.querySelector('div[contenteditable="true"]')
            : document.querySelector("#prompt-textarea") ||
              document.querySelector("div.ProseMirror[contenteditable='true']") ||
              document.querySelector("textarea[placeholder*='Message']") ||
              document.querySelector("div[contenteditable='true']");
        const input = findInput();
        const text = String(input?.innerText || input?.textContent || input?.value || "").trim();
        if (!input || text.length < 80) return { nudged: false, reason: "empty" };

        const stopBtn =
          document.querySelector("button[data-testid='stop-button']") ||
          document.querySelector("button[aria-label='Stop streaming']") ||
          document.querySelector("button[aria-label='Stop generating']") ||
          document.querySelector('[data-is-streaming="true"]');
        if (
          (stopBtn && stopBtn.offsetParent !== null) ||
          stopBtn?.getAttribute?.("data-is-streaming") === "true"
        ) {
          return { nudged: false, reason: "generating" };
        }

        const isNonSend = (btn) => {
          const blob = `${btn.getAttribute("data-testid") || ""} ${btn.getAttribute("aria-label") || ""} ${btn.textContent || ""}`.toLowerCase();
          return /stop|speech|speak|dictat|voice|mic|audio|attach|upload|photo|image|file|plus|model|search|tool|gpt|canvas|deep.?research/.test(
            blob
          );
        };
        const findSend = () => {
          const selectors = [
            "button[data-testid='send-button']",
            "button[data-testid='composer-send-button']",
            "button[data-testid*='send']",
            "#composer-submit-button",
            "button[aria-label*='Send prompt']",
            "button[aria-label*='Send message']",
            "button[aria-label='Send']",
            "button[aria-label*='Send']"
          ];
          for (const sel of selectors) {
            const btn = document.querySelector(sel);
            if (btn instanceof HTMLButtonElement && !isNonSend(btn)) return btn;
          }
          const composer =
            input.closest?.("form") ||
            document.querySelector("[class*='composer']") ||
            document.body;
          return (
            Array.from(composer.querySelectorAll("button")).find(
              (b) => b instanceof HTMLButtonElement && !isNonSend(b) && /send/i.test(`${b.getAttribute("data-testid") || ""} ${b.getAttribute("aria-label") || ""}`)
            ) || null
          );
        };

        input.focus();
        await sleep(120);
        const btn = findSend();
        if (!btn) return { nudged: false, reason: "no-send" };
        if (btn.disabled || btn.getAttribute("aria-disabled") === "true") {
          btn.disabled = false;
          btn.removeAttribute("disabled");
          btn.setAttribute("aria-disabled", "false");
        }
        if (typeof btn.click === "function") btn.click();
        else btn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
        await sleep(600);
        // Click swallowed (prompt still in the box, nothing streaming): submit the composer
        // form, then Enter — one at a time, same order as the résumé send path.
        const stillThere = () => {
          const el = findInput();
          return String(el?.innerText || el?.textContent || el?.value || "").trim().length >= 80;
        };
        const streaming = () => {
          const s =
            document.querySelector("button[data-testid='stop-button']") ||
            document.querySelector("button[aria-label='Stop streaming']") ||
            document.querySelector("button[aria-label='Stop generating']");
          return Boolean(s && s.offsetParent !== null);
        };
        if (stillThere() && !streaming()) await sleep(900); // slow UI: let a real send clear the box
        if (stillThere() && !streaming()) {
          const form = input.closest?.("form");
          if (form && typeof form.requestSubmit === "function") {
            try {
              form.requestSubmit();
            } catch (err) {
              globalThis.__bbSwallow?.(err);
              /* no submit handler */
            }
            await sleep(600);
          }
          if (stillThere() && !streaming()) {
            const el = findInput() || input;
            el.focus();
            const opts = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true };
            el.dispatchEvent(new KeyboardEvent("keydown", opts));
            el.dispatchEvent(new KeyboardEvent("keypress", opts));
            el.dispatchEvent(new KeyboardEvent("keyup", opts));
            await sleep(600);
            return { nudged: true, reason: stillThere() ? "clicked+enter-still-there" : "clicked+enter" };
          }
          return { nudged: true, reason: "clicked+submit" };
        }
        return { nudged: true, reason: "clicked" };
      }
    });
    return results?.[0]?.result || { nudged: false, reason: "no-result" };
  } catch (err) {
    return { nudged: false, reason: String(err?.message || err || "error") };
  }
}

/**
 * Cover letter after "never started a reply": bring the AI tab to the front; if the prompt is
 * still in the composer press Send once more (never re-paste), then wait up to `waitMs` for a
 * finished letter. Returns the letter text or "" (2026-12-02, 3/3 send failures).
 */
async function rescueCoverLetterAfterSendFail(tabId, provider, { waitMs = 90000 } = {}) {
  await focusTabForInput(tabId);
  // An older letter already on the page is not this row's reply.
  const before = extractCoverLetterText(await readLatestAssistantPlainText(tabId).catch(() => ""));
  const composer = await readAiComposerSendState(tabId, provider);
  const step = coverSendRescueStep(composer, { nudges: 3, finalRescueDone: false });
  if (step === "final") {
    await setStatus("Cover letter: prompt still in the composer — pressing Send once more…");
    await nudgeStuckAiComposerSend(tabId, provider);
  } else if (step === "empty") {
    return ""; // nothing to press — the caller sends afresh
  }
  const started = Date.now();
  let last = "";
  let stable = 0;
  while (Date.now() - started < waitMs) {
    await sleep(3000);
    await chrome.storage.local.set({ generation_heartbeat: Date.now() }).catch(() => {});
    const state = await readAiComposerSendState(tabId, provider);
    const plain = await readLatestAssistantPlainText(tabId).catch(() => "");
    const letter = extractCoverLetterText(plain);
    if (letter && letter !== before && looksLikeCoverLetterBody(letter) && !state.generating) {
      stable = letter === last ? stable + 1 : 0;
      last = letter;
      if (stable >= 1) return letter;
    }
    if (!state.generating && state.stuck && Date.now() - started > 30000) return "";
  }
  return "";
}

/** True when the tab shows an empty composer and zero assistant messages. */
async function readChatReadiness(tabId, provider) {
  const p = normalizeAiProvider(provider || AI_PROVIDERS.CHATGPT);
  if (p === AI_PROVIDERS.CHATGPT) await ensureChatGptDomHarvest(tabId);
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      args: [p],
      func: (site) => {
        const claude = site === "claude";
        const input = claude
          ? document.querySelector('div[contenteditable="true"][data-testid]') ||
            document.querySelector("div.ProseMirror[contenteditable='true']") ||
            document.querySelector('div[contenteditable="true"]')
          : document.querySelector("#prompt-textarea") ||
            document.querySelector("div.ProseMirror[contenteditable='true']") ||
            document.querySelector("textarea[placeholder*='Message']") ||
            document.querySelector("textarea[placeholder*='Ask']") ||
            document.querySelector("div[contenteditable='true']");
        const shared = !claude ? globalThis.__brightstarDomHarvest?.countChatBlocks?.(document) : null;
        const assistantBlocks = shared
          ? Number(shared.assistantBlocks) || 0
          : claude
            ? document.querySelectorAll(
                '[data-testid="assistant-message"], [data-testid="assistant"], [data-is-streaming="true"]'
              ).length
            : document.querySelectorAll(
                "[data-message-author-role='assistant'], [data-response-body], [data-message-role='assistant'], [data-turn='assistant']"
              ).length;
        const userBlocks = shared
          ? Number(shared.userBlocks) || 0
          : claude
            ? document.querySelectorAll('[data-testid="user-message"], [data-testid="user"]').length
            : document.querySelectorAll(
                "[data-message-author-role='user'], [data-user-message-bubble], [data-message-role='user'], [data-turn='user']"
              ).length;
        return {
          hasInput: Boolean(input && input.offsetParent !== null),
          assistantBlocks,
          userBlocks
        };
      }
    });
    return results?.[0]?.result || { hasInput: false, assistantBlocks: -1, userBlocks: -1 };
  } catch {
    return { hasInput: false, assistantBlocks: -1, userBlocks: -1 };
  }
}

function gptSessionFaultDetail(message) {
  const msg = String(message || "");
  if (!msg.startsWith("__GPT_SESSION__:")) return "";
  return msg.slice("__GPT_SESSION__:".length).trim() || "ChatGPT could not load models";
}

/** ChatGPT sometimes paints the composer but fails the model picker. */
async function readChatGptPageHealth(tabId) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const chunks = [];
        const main = document.querySelector("main");
        if (main) chunks.push(String(main.innerText || "").slice(0, 6000));
        for (const el of document.querySelectorAll(
          '[role="alert"], [role="status"], [role="dialog"], [class*="toast"], [class*="Toast"]'
        )) {
          chunks.push(String(el.innerText || el.textContent || "").slice(0, 500));
        }
        const t = chunks.join("\n");
        const sessionFault =
          /could not load (?:chatgpt )?models?/i.test(t) ||
          /can(?:not|'t) load (?:the )?(?:chatgpt )?models?/i.test(t) ||
          /unable to load (?:the )?(?:chatgpt )?models?/i.test(t) ||
          /failed to load (?:chatgpt )?models?/i.test(t) ||
          /unable to load (?:chat )?history/i.test(t) ||
          /could not load (?:your )?chats/i.test(t);
        return {
          modelsFailed: sessionFault,
          historyFailed: false,
          ready: /ready when you are/i.test(t)
        };
      }
    });
    return (
      results?.[0]?.result || { modelsFailed: false, historyFailed: false, ready: false }
    );
  } catch {
    return { modelsFailed: false, historyFailed: false, ready: false };
  }
}

/**
 * Wait out a broken ChatGPT model picker, then reload once if it is still stuck.
 * A blank composer with this banner still has no Delete menu.
 */
async function recoverChatGptComposerIfBroken(tabId, provider) {
  const p = normalizeAiProvider(provider || (await getStoredAiProvider()));
  if (p !== AI_PROVIDERS.CHATGPT) return;
  let health = await readChatGptPageHealth(tabId);
  if (!health.modelsFailed && !health.historyFailed) return;
  await setStatus("ChatGPT failed to load models — waiting for the page to recover…");
  for (let i = 0; i < 12; i += 1) {
    await sleep(1000);
    health = await readChatGptPageHealth(tabId);
    if (!health.modelsFailed && !health.historyFailed) return;
  }
  await setStatus("ChatGPT still failed to load models — reloading the tab once…");
  try {
    await chrome.tabs.reload(tabId);
    await withTimeout(
      waitForTabComplete(tabId, 30000),
      32000,
      "Timed out reloading ChatGPT."
    ).catch(() => null);
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* send path reports a clearer error if the composer stays broken */
  }
  for (let i = 0; i < 20; i += 1) {
    health = await readChatGptPageHealth(tabId);
    if (!health.modelsFailed && !health.historyFailed) return;
    await sleep(500);
  }
}

/**
 * Soft-delete empty Recents "New chat" stubs that are not the active conversation.
 * ChatGPT often leaves a twin blank entry after navigate-to-/ + first message.
 */
async function dismissEmptyNewChatStubs(tabId, provider, { keepChatId = "" } = {}) {
  const p = normalizeAiProvider(provider || (await getStoredAiProvider()));
  if (p !== AI_PROVIDERS.CHATGPT) return 0;
  const keep = String(keepChatId || "").trim();
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      args: [keep],
      func: async (keepId) => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const origin = location.origin.includes("openai.com")
          ? "https://chat.openai.com"
          : "https://chatgpt.com";

        const readCookie = (name) => {
          const m = document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
          return m ? decodeURIComponent(m[1]) : "";
        };

        const fetchWithTimeout = async (url, opts = {}, ms = 30000) => {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), ms);
          try {
            return await fetch(url, { ...opts, signal: ctrl.signal });
          } finally {
            clearTimeout(timer);
          }
        };

        const stubIds = [];
        const seen = new Set();
        for (const a of document.querySelectorAll('a[href*="/c/"]')) {
          const href = String(a.getAttribute("href") || a.href || "");
          const id = (href.match(/\/c\/([a-zA-Z0-9_-]+)/) || [])[1] || "";
          if (!id || seen.has(id) || (keepId && id === keepId)) continue;
          const title = String(a.textContent || "")
            .replace(/\s+/g, " ")
            .trim();
          // Empty draft shells ChatGPT leaves in Recents after / navigation.
          if (!/^(new chat|untitled)$/i.test(title)) continue;
          seen.add(id);
          stubIds.push(id);
          if (stubIds.length >= 6) break;
        }
        if (!stubIds.length) return { removed: 0, ids: [] };

        let token = "";
        let accountId = "";
        try {
          const session = await fetchWithTimeout(
            `${origin}/api/auth/session`,
            { credentials: "include" },
            8000
          ).then((r) => r.json());
          token = session?.accessToken || session?.access_token || "";
          accountId =
            session?.account?.id ||
            session?.account?.account_id ||
            session?.chatgpt_account_id ||
            "";
          if (!accountId && token) {
            try {
              const part = token.split(".")[1] || "";
              const json = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
              const auth = json?.["https://api.openai.com/auth"] || {};
              accountId = String(auth.chatgpt_account_id || auth.account_id || "").trim();
            } catch (err) {
              globalThis.__bbSwallow?.(err);
              /* ignore */
            }
          }
        } catch (err) {
          globalThis.__bbSwallow?.(err);
          /* ignore */
        }
        if (!token) return { removed: 0, ids: stubIds, error: "no-token" };

        const deviceId = readCookie("oai-did") || "";
        const headers = {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json"
        };
        if (accountId) {
          headers["ChatGPT-Account-ID"] = String(accountId);
          headers["Chatgpt-Account-Id"] = String(accountId);
        }
        if (deviceId) headers["OAI-Device-Id"] = deviceId;

        let removed = 0;
        for (const id of stubIds) {
          try {
            let patch = await fetchWithTimeout(
              `${origin}/backend-api/conversation/${id}`,
              {
                method: "PATCH",
                credentials: "include",
                headers,
                body: JSON.stringify({ is_visible: false })
              },
              30000
            );
            if (patch.status === 429 || (patch.status >= 500 && patch.status <= 599)) {
              await sleep(800);
              patch = await fetchWithTimeout(
                `${origin}/backend-api/conversation/${id}`,
                {
                  method: "PATCH",
                  credentials: "include",
                  headers,
                  body: JSON.stringify({ is_visible: false })
                },
                30000
              );
            }
            if (patch.ok || patch.status === 204 || patch.status === 404) {
              let gone = patch.status === 404;
              if (!gone) {
                const check = await fetchWithTimeout(
                  `${origin}/backend-api/conversation/${id}`,
                  { credentials: "include", headers },
                  15000
                );
                gone = check.status === 404;
              }
              if (!gone) continue;
              removed += 1;
              const link =
                document.querySelector(`a[href="/c/${id}"]`) ||
                document.querySelector(`a[href*="/c/${id}"]`);
              const row =
                link?.closest("li") ||
                link?.closest('[data-testid*="history"]') ||
                link?.closest("div.group") ||
                link?.parentElement;
              try {
                (row || link)?.remove();
              } catch (err) {
                globalThis.__bbSwallow?.(err);
                /* ignore */
              }
            }
          } catch (err) {
            globalThis.__bbSwallow?.(err);
            /* ignore one stub */
          }
          await sleep(200);
        }
        return { removed, ids: stubIds };
      }
    });
    return Number(results?.[0]?.result?.removed || 0);
  } catch {
    return 0;
  }
}

/**
 * Hard-guarantee a blank chat before each job. Clicking "New chat"
 * control silently no-ops on some builds, and the poller then harvests the
 * PREVIOUS job's resume JSON — wrong resume, saved under the new company.
 * Navigating the tab is deterministic; the in-page click stays as a fallback
 * only when navigation never left a prior /c/... conversation.
 * @returns {{ ok: boolean, navigated: boolean }}
 */
async function ensureFreshChat(tabId, provider, freshChatUrl = "") {
  const p = normalizeAiProvider(provider || (await getStoredAiProvider()));
  const label = freshChatUrl ? "Codex" : aiProviderLabel(p);
  const base = String(freshChatUrl || "").trim() || aiProviderNewChatUrl(p);

  const waitForBlankComposer = async (attempts = 40) => {
    for (let i = 0; i < attempts; i += 1) {
      const state = await readChatReadiness(tabId, p);
      if (
        state.hasInput &&
        Number(state.assistantBlocks) === 0 &&
        Number(state.userBlocks) === 0
      ) {
        return true;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    return false;
  };

  // Already on a blank shell (e.g. post-delete cooldown) — do not navigate again.
  // Re-hitting / or /new often creates a second empty Recents "New chat".
  try {
    if (await isBlankFreshAiChat(tabId, p)) {
      return { ok: true, navigated: false };
    }
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* continue to navigate */
  }

  try {
    await chrome.tabs.update(tabId, { url: base });
    await withTimeout(waitForTabComplete(tabId, 30000), 32000, `Timed out loading a new ${label} chat.`);
  } catch {
    return { ok: false, navigated: false };
  }

  if (await waitForBlankComposer(40)) return { ok: true, navigated: true };

  // SPA sometimes keeps the prior thread visible after / load.
  // Do NOT navigate a second time with ?fresh= — that seeds a twin empty "New chat".
  // Wait longer once; in-page New chat is handled only by shouldUseInPageNewChat
  // when this returns navigated:true + ok:false is NOT used for a click (navigated blocks it).
  if (await waitForBlankComposer(24)) return { ok: true, navigated: true };

  // Navigated to blank URL but old thread still painted — stay put; caller must not
  // click New chat after a / navigation (twin stub). Treat as navigated so UI click is skipped.
  return { ok: false, navigated: true };
}

/** True when the AI tab still has a prior conversation with messages. */
async function aiTabStillOnPriorConversation(tabId, provider) {
  const p = normalizeAiProvider(provider || (await getStoredAiProvider()));
  try {
    const state = await readChatReadiness(tabId, p);
    // Empty /c/<id> after navigate is a fresh chat — not "prior".
    // Only treat as prior when user/assistant turns already exist.
    if (Number(state.userBlocks) > 0 || Number(state.assistantBlocks) > 0) return true;
    return false;
  } catch {
    return false;
  }
}

/** True when composer is ready and the chat has no messages yet. */
async function isBlankFreshAiChat(tabId, provider) {
  const p = normalizeAiProvider(provider || (await getStoredAiProvider()));
  const state = await readChatReadiness(tabId, p);
  if (!state.hasInput) return false;
  if (Number(state.userBlocks) > 0 || Number(state.assistantBlocks) > 0) return false;
  return true;
}

/**
 * After opening a fresh chat for a job, decide whether an in-page "New chat"
 * click is still needed. Never double-open when navigation already left a blank shell.
 */
async function shouldUseInPageNewChat(tabId, provider, freshResult) {
  const p = normalizeAiProvider(provider);
  // ChatGPT: never click in-page New chat. Navigate-to-/ already seeds one Recents
  // "New chat"; a second click creates the twin empty stub next to the real job chat.
  if (p === AI_PROVIDERS.CHATGPT) return false;

  // chatgpt.com/ / claude.ai/new already seeds one Recents "New chat".
  // Clicking New chat (or a[href='/']) again creates a twin empty entry — common on one-off.
  if (freshResult?.navigated) return false;
  if (freshResult?.ok) return false;
  try {
    if (await isBlankFreshAiChat(tabId, provider)) return false;
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* fall through */
  }
  // Navigate failed entirely — fall back to in-page New chat only if still on a prior thread.
  return aiTabStillOnPriorConversation(tabId, provider);
}

async function chatgptSendPrompt(tabId, prompt, startNewChat, { freshChatUrl = "", rememberGlobalChat = true } = {}) {
  await ensureChatGptDomHarvest(tabId);
  await recoverChatGptComposerIfBroken(tabId, AI_PROVIDERS.CHATGPT);
  const health = await readChatGptPageHealth(tabId);
  if (health.modelsFailed || health.historyFailed) {
    throw new Error("__GPT_SESSION__:ChatGPT could not load models");
  }
  const codex = Boolean(String(freshChatUrl || "").trim());
  let needsInPageNewChat = Boolean(startNewChat);
  if (startNewChat) {
    await setStatus(codex ? "Opening a fresh Codex chat…" : "Opening a fresh ChatGPT chat…");
    const fresh = await ensureFreshChat(tabId, AI_PROVIDERS.CHATGPT, freshChatUrl);
    needsInPageNewChat = await shouldUseInPageNewChat(tabId, AI_PROVIDERS.CHATGPT, fresh);
    if (await aiTabStillOnPriorConversation(tabId, AI_PROVIDERS.CHATGPT)) {
      await setStatus(
        codex
          ? "Codex is still on the previous chat — opening a new one again…"
          : "ChatGPT is still on the previous chat — opening a new one again…"
      );
      await ensureFreshChat(tabId, AI_PROVIDERS.CHATGPT, freshChatUrl);
    }
    if (await aiTabStillOnPriorConversation(tabId, AI_PROVIDERS.CHATGPT)) {
      throw new Error(
        codex
          ? "Codex is still on the previous chat. Not sending this prompt into it."
          : "ChatGPT is still on the previous chat. Not sending this prompt into it."
      );
    }
    // Blank /c/<id> shells count toward cleanup if a twin is created later.
    if (rememberGlobalChat) {
      await rememberAiChatFromTab(tabId, AI_PROVIDERS.CHATGPT).catch(() => "");
    }
  }

  const usersBeforeSend = await readChatReadiness(tabId, AI_PROVIDERS.CHATGPT)
    .then((s) => Number(s.userBlocks || 0))
    .catch(() => 0);

  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await focusTabForInput(tabId);
    // Do not send while ChatGPT is rate-limiting — wait it out first.
    await enforcePostRateLimitCooldown();
    await waitOutChatGptRateLimit(tabId);
    if (attempt > 0) {
      // First attempt may have posted the prompt but failed confirmation — do not
      // paste+Send again (that creates two identical resume requests).
      // Only trust a NEW user bubble (or active generation / cleared composer).
      // Do NOT use assistantBlocks>0 — same-chat cover letters already have the
      // resume reply, which falsely skipped re-send while the prompt sat unsent.
      try {
        const state = await readChatReadiness(tabId, AI_PROVIDERS.CHATGPT);
        const userGrew = Number(state.userBlocks || 0) > usersBeforeSend;
        const composer = await readAiComposerSendState(tabId, AI_PROVIDERS.CHATGPT);
        if (userGrew || composer.generating) {
          await setStatus("ChatGPT already accepted the prompt — continuing without re-send…");
          return { blocksBefore: 0, latestBefore: "" };
        }
        if (composer.stuck) {
          await setStatus("Prompt still in ChatGPT composer — clicking Send again…");
          const nudge = await nudgeStuckAiComposerSend(tabId, AI_PROVIDERS.CHATGPT);
          if (nudge.nudged) {
            await sleep(900);
            const after = await readAiComposerSendState(tabId, AI_PROVIDERS.CHATGPT);
            const usersNow = await readChatReadiness(tabId, AI_PROVIDERS.CHATGPT)
              .then((s) => Number(s.userBlocks || 0))
              .catch(() => usersBeforeSend);
            if (after.generating || usersNow > usersBeforeSend || after.composerChars < 40) {
              await setStatus("ChatGPT Send registered after nudge — continuing…");
              return { blocksBefore: 0, latestBefore: "" };
            }
          }
        }
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* fall through to cautious retry */
      }
      await setStatus("Retrying ChatGPT Send…");
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    try {
      return await chatgptSendPromptOnce(tabId, prompt, attempt === 0 ? needsInPageNewChat : false);
    } catch (err) {
      lastError = err;
      const msg = String(err?.message || err);
      if (!/did not accept Send|did not appear in the ChatGPT input/i.test(msg) || attempt === 1) {
        throw err;
      }
    }
  }
  throw lastError || new Error("ChatGPT Send failed.");
}

async function chatgptSendPromptOnce(tabId, prompt, needsInPageNewChat) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    args: [prompt, Boolean(needsInPageNewChat)],
    func: async (fullPrompt, shouldStartNewChat) => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

      const clickIfExists = (selectors) => {
        for (const selector of selectors) {
          if (selector.startsWith("text:")) {
            const wanted = selector.slice(5).toLowerCase();
            const btn = Array.from(document.querySelectorAll("button")).find((b) =>
              (b.textContent || "").toLowerCase().includes(wanted)
            );
            if (btn) {
              btn.click();
              return true;
            }
            continue;
          }
          const el = document.querySelector(selector);
          if (el instanceof HTMLElement) {
            el.click();
            return true;
          }
        }
        return false;
      };

      const findInput = () => {
        const selectors = [
          "#prompt-textarea",
          "div.ProseMirror[contenteditable='true']",
          "div[contenteditable='true'][data-placeholder]",
          "textarea[placeholder*='Message']",
          "textarea[name='prompt-textarea']",
          "textarea",
          "div[contenteditable='true']"
        ];
        for (const selector of selectors) {
          const el = document.querySelector(selector);
          if (el && el instanceof HTMLElement && el.offsetParent !== null) return el;
        }
        return null;
      };

      const firePointerClick = (el) => {
        if (!(el instanceof HTMLElement)) return false;
        // One activation only. Dispatching click AND el.click() double-submits
        // the same prompt (two identical user bubbles / twin chats).
        if (typeof el.click === "function") {
          el.click();
          return true;
        }
        const opts = { bubbles: true, cancelable: true, view: window };
        el.dispatchEvent(new MouseEvent("click", opts));
        return true;
      };

      /**
       * Prefer insertText — ClipboardEvent paste turns large prompts into
       * "Pasted text(….txt)" Document chips and ChatGPT may also keep the text,
       * which looks like a double request and can fork a second chat.
       */
      const removePastedChips = () => {
        const roots = [
          document.querySelector("#prompt-textarea")?.closest("form"),
          document.querySelector("form:has(#prompt-textarea)"),
          document.querySelector("[class*='composer']"),
          document.body
        ].filter(Boolean);
        const seen = new Set();
        for (const root of roots) {
          if (seen.has(root)) continue;
          seen.add(root);
          for (const node of root.querySelectorAll(
            '[data-testid*="file" i], [data-testid*="attachment" i], [class*="attachment"], [class*="file-thumbnail"], button, a, span, div'
          )) {
            const label = `${node.getAttribute?.("aria-label") || ""} ${node.textContent || ""}`
              .replace(/\s+/g, " ")
              .trim();
            if (!/pasted text|pasted\s*\(|\.txt\b/i.test(label)) continue;
            const chip =
              node.closest('[data-testid*="file"], [data-testid*="attachment"], [class*="attachment"], li, button, div') ||
              node;
            try {
              chip.remove();
            } catch (err) {
              globalThis.__bbSwallow?.(err);
              /* ignore */
            }
          }
        }
      };

      const setInputValue = (el, text) => {
        if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
          el.focus();
          const prototype =
            el instanceof HTMLTextAreaElement
              ? HTMLTextAreaElement.prototype
              : HTMLInputElement.prototype;
          const descriptor = Object.getOwnPropertyDescriptor(prototype, "value");
          if (descriptor && typeof descriptor.set === "function") {
            descriptor.set.call(el, text);
          } else {
            el.value = text;
          }
          el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
          return (el.value || "").trim().length > 20;
        }
        if (!el.isContentEditable) return false;
        el.focus();

        // Clear existing content + any leftover Pasted-text chips first.
        try {
          document.execCommand("selectAll", false);
          document.execCommand("delete", false);
        } catch (err) {
          globalThis.__bbSwallow?.(err);
          // ignore
        }
        removePastedChips();

        let inserted = false;
        // 1) insertText — keeps prompt as composer text (no Document chip).
        try {
          inserted = Boolean(document.execCommand("insertText", false, text));
        } catch {
          inserted = false;
        }
        inserted = inserted || (el.innerText || el.textContent || "").trim().length > 40;

        // 2) beforeinput + input events
        if (!inserted) {
          try {
            el.dispatchEvent(
              new InputEvent("beforeinput", {
                bubbles: true,
                cancelable: true,
                inputType: "insertText",
                data: text
              })
            );
            el.dispatchEvent(
              new InputEvent("input", {
                bubbles: true,
                cancelable: true,
                inputType: "insertText",
                data: text
              })
            );
            inserted = (el.innerText || el.textContent || "").trim().length > 40;
          } catch {
            inserted = false;
          }
        }

        // 3) Clipboard paste only as last resort (may create Pasted text chip).
        if (!inserted) {
          try {
            const dt = new DataTransfer();
            dt.setData("text/plain", text);
            el.dispatchEvent(
              new ClipboardEvent("paste", {
                bubbles: true,
                cancelable: true,
                clipboardData: dt
              })
            );
            inserted = (el.innerText || el.textContent || "").trim().length > 40;
            // If ChatGPT turned this into a file chip, strip it and fall through to DOM write.
            removePastedChips();
            if ((el.innerText || el.textContent || "").trim().length < 40) inserted = false;
          } catch {
            inserted = false;
          }
        }

        // 4) DOM write fallback
        if (!inserted) {
          el.innerHTML = "";
          for (const line of String(text).split("\n")) {
            const p = document.createElement("p");
            p.textContent = line || "\u00a0";
            el.appendChild(p);
          }
          el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
          inserted = (el.innerText || el.textContent || "").trim().length > 40;
        }
        removePastedChips();
        return inserted;
      };

      const inputHasText = (el) => {
        if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
          return (el.value || "").trim().length > 0;
        }
        return (el.innerText || el.textContent || "").trim().length > 0;
      };

      const buttonMeta = (btn) => {
        const testid = String(btn.getAttribute("data-testid") || "").toLowerCase();
        const label = `${btn.getAttribute("aria-label") || ""} ${btn.getAttribute("title") || ""} ${btn.textContent || ""}`.toLowerCase();
        return { testid, label, blob: `${testid} ${label}` };
      };

      const isNonSendControl = (btn) => {
        const { blob } = buttonMeta(btn);
        return /stop|speech|speak|dictat|voice|mic|audio|listen|record|attach|upload|photo|image|file|plus|model|search|tool|gpt|canvas|deep.?research/.test(
          blob
        );
      };

      const looksLikeSendControl = (btn) => {
        if (!(btn instanceof HTMLButtonElement) || isNonSendControl(btn)) return false;
        const { testid, label } = buttonMeta(btn);
        if (/send/.test(testid) || /send/.test(label)) return true;
        // Up-arrow send glyph (exclude paperclip / plus / mic paths when labeled).
        const path = Array.from(btn.querySelectorAll("path"))
          .map((p) => p.getAttribute("d") || "")
          .join(" ")
          .toLowerCase();
        if (path && /m12\s+5|m4\s+12|l12\s+5|arrow/.test(path) && /send|submit|arrow/.test(`${label} ${testid} arrow`)) {
          return true;
        }
        return false;
      };

      const findSendButton = () => {
        const selectors = [
          "button[data-testid='send-button']",
          "button[data-testid='composer-send-button']",
          "button[data-testid*='send']",
          "#composer-submit-button",
          "button[aria-label='Send prompt']",
          "button[aria-label*='Send prompt']",
          "button[aria-label='Send message']",
          "button[aria-label*='Send message']",
          "button[aria-label='Send']",
          "button[aria-label*='Send']"
        ];
        for (const selector of selectors) {
          const btn = document.querySelector(selector);
          if (btn instanceof HTMLButtonElement && !isNonSendControl(btn)) return btn;
        }

        const composer =
          document.querySelector("#prompt-textarea")?.closest("form") ||
          document.querySelector("form:has(#prompt-textarea)") ||
          document.querySelector("form:has(div.ProseMirror)") ||
          document.querySelector("[class*='composer']") ||
          document.body;

        const buttons = Array.from(composer.querySelectorAll("button")).filter(
          (b) => b instanceof HTMLButtonElement
        );
        const byLook = buttons.find((b) => looksLikeSendControl(b));
        if (byLook) return byLook;

        // Last resort: enabled icon button in the composer that is not speech/attach.
        // Do NOT pick the last SVG blindly — ChatGPT often shows mic there until Send enables.
        const iconButtons = buttons.filter((b) => {
          if (isNonSendControl(b)) return false;
          if (!b.querySelector("svg")) return false;
          return !b.disabled && b.getAttribute("aria-disabled") !== "true";
        });
        return iconButtons.length === 1 ? iconButtons[0] : null;
      };

      const isSendEnabled = (btn) => {
        if (!(btn instanceof HTMLButtonElement)) return false;
        if (isNonSendControl(btn)) return false;
        if (btn.disabled) return false;
        if (btn.getAttribute("aria-disabled") === "true") return false;
        if (btn.hasAttribute("disabled")) return false;
        return true;
      };

      const clickSendButton = ({ force = false } = {}) => {
        const btn = findSendButton();
        if (!btn) return false;
        if (!force && !isSendEnabled(btn)) return false;
        if (force && (btn.disabled || btn.getAttribute("aria-disabled") === "true")) {
          btn.disabled = false;
          btn.removeAttribute("disabled");
          btn.setAttribute("aria-disabled", "false");
        }
        firePointerClick(btn);
        return true;
      };

      const submitComposerForm = (el) => {
        const form = el?.closest?.("form");
        if (!(form instanceof HTMLFormElement)) return false;
        try {
          if (typeof form.requestSubmit === "function") {
            form.requestSubmit();
            return true;
          }
        } catch (err) {
          globalThis.__bbSwallow?.(err);
          // fall through
        }
        try {
          form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
          return true;
        } catch {
          return false;
        }
      };

      const pressEnterToSend = (el) => {
        const opts = {
          key: "Enter",
          code: "Enter",
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true,
          composed: true
        };
        el.dispatchEvent(new KeyboardEvent("keydown", opts));
        el.dispatchEvent(new KeyboardEvent("keypress", opts));
        el.dispatchEvent(new KeyboardEvent("keyup", opts));
      };


      const countUserBlocks = () => {
        const shared = globalThis.__brightstarDomHarvest?.countChatBlocks?.(document);
        if (shared && Number.isFinite(Number(shared.userBlocks))) return Number(shared.userBlocks);
        return document.querySelectorAll(
          [
            "[data-message-author-role='user'], [data-user-message-bubble]",
            "[data-message-author-role=user]",
            "[data-message-role='user']",
            "[data-turn='user']",
            '[data-testid*="user-message"]'
          ].join(", ")
        ).length;
      };

      const isGenerating = () => {
        const stopBtn =
          document.querySelector("button[data-testid='stop-button']") ||
          document.querySelector("button[aria-label='Stop streaming']") ||
          document.querySelector("button[aria-label='Stop generating']") ||
          document.querySelector('[data-is-streaming="true"]');
        return Boolean(
          (stopBtn && stopBtn.offsetParent !== null) ||
            stopBtn?.getAttribute?.("data-is-streaming") === "true"
        );
      };

      const promptWasSent = (el, usersBefore) => {
        if (isGenerating()) return true;
        if (countUserBlocks() > usersBefore) return true;
        return false;
      };

      const composerLooksCleared = (el) => {
        const text = (el?.innerText || el?.textContent || el?.value || "").trim();
        return text.length < 40;
      };

      const getAssistantBlocks = () => {
        const shared = globalThis.__brightstarDomHarvest?.countChatBlocks?.(document);
        if (shared && Number(shared.assistantBlocks) > 0) {
          return Array.from({ length: Number(shared.assistantBlocks) });
        }
        return Array.from(
          document.querySelectorAll(
            [
              "[data-message-author-role='assistant'], [data-response-body]",
              "[data-message-role='assistant']",
              "[data-turn='assistant']",
              '[data-testid="assistant-message"]',
              "[data-testid^='conversation-turn']"
            ].join(", ")
          )
        );
      };

      const scorePayload = (text) => {
        const t = String(text || "");
        let score = t.length;
        if (t.includes('"experience"')) score += 100000;
        if (t.includes('"certifications"')) score += 50000;
        if (t.includes('"profile"')) score += 25000;
        return score;
      };

      const readAssistantBlock = (block) => {
        if (!block) return "";
        const candidates = [];
        for (const pre of block.querySelectorAll("pre")) {
          const text = (pre.innerText || pre.textContent || "").trim();
          if (text) candidates.push(text);
        }
        for (const code of block.querySelectorAll("pre code")) {
          const text = (code.innerText || code.textContent || "").trim();
          if (text) candidates.push(text);
        }
        if (candidates.length) {
          candidates.sort((a, b) => scorePayload(b) - scorePayload(a));
          return candidates[0];
        }
        return (block.innerText || block.textContent || "").trim();
      };

      const readLatestBeforeText = () => {
        try {
          const fromApi = globalThis.__brightstarDomHarvest?.readNewestAssistantTurn?.(document);
          const text = String(fromApi || "").trim();
          if (text) return text;
        } catch (err) {
          globalThis.__bbSwallow?.(err);
          /* fall through to the last assistant node */
        }
        const nodes = Array.from(
          document.querySelectorAll(
            [
              "[data-message-author-role='assistant'], [data-response-body]",
              "[data-message-role='assistant']",
              "[data-turn='assistant']",
              '[data-testid="assistant-message"]'
            ].join(", ")
          )
        );
        const last = nodes[nodes.length - 1];
        return last ? readAssistantBlock(last) : "";
      };

      if (shouldStartNewChat) {
        const usersNow = countUserBlocks();
        const assistantsNow = getAssistantBlocks().length;
        // Already on a blank composer (e.g. after navigate to /) — do not click
        // New chat or a[href='/']; that creates a twin empty Recents entry.
        if (usersNow === 0 && assistantsNow === 0) {
          // stay on this blank chat
        } else {
          clickIfExists([
            "button[data-testid='create-new-chat-button']",
            "button[data-testid='new-chat-button']",
            "a[data-testid='create-new-chat-button']",
            "text:new chat"
          ]);
          await sleep(1200);
        }
      }

      const blocks = getAssistantBlocks();
      const blocksBefore = blocks.length;
      const latestBefore = readLatestBeforeText();
      const usersBefore = countUserBlocks();

      let input = null;
      for (let i = 0; i < 40; i += 1) {
        input = findInput();
        if (input) break;
        await sleep(500);
      }
      if (!input) {
        throw new Error("Cannot find ChatGPT message input box.");
      }

      let filled = false;
      // One insert only — looping setInputValue with paste created multiple
      // "Pasted text….txt" chips and duplicate user bubbles.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        input = findInput() || input;
        input.focus();
        await sleep(150);
        filled = Boolean(setInputValue(input, fullPrompt));
        await sleep(400);
        removePastedChips();
        input = findInput() || input;
        if (filled && inputHasText(input) && (input.innerText || input.textContent || "").trim().length > 80) {
          break;
        }
        filled = false;
      }
      if (!filled) {
        throw new Error(
          "Prompt text did not appear in the ChatGPT input. Keep the ChatGPT tab visible and try again."
        );
      }
      removePastedChips();

      // Wait for the real Send control (not the mic) to enable after insert.
      // After the first Send click, only wait for confirmation — never click Send again.
      let sent = false;
      let clickedSend = false;
      for (let i = 0; i < 48; i += 1) {
        input = findInput() || input;
        if (promptWasSent(input, usersBefore) || (clickedSend && composerLooksCleared(input))) {
          sent = true;
          break;
        }
        if (clickedSend) {
          await sleep(400);
          continue;
        }
        const btn = findSendButton();
        if (btn && isSendEnabled(btn)) {
          // Single click only — do not also submit form / press Enter in the same turn.
          if (clickSendButton({ force: false })) clickedSend = true;
          await sleep(800);
          if (
            promptWasSent(findInput() || input, usersBefore) ||
            composerLooksCleared(findInput() || input)
          ) {
            sent = true;
            break;
          }
        } else {
          input.focus();
          input.dispatchEvent(
            new InputEvent("input", { bubbles: true, inputType: "insertText", data: " " })
          );
          await sleep(200);
          // Do not re-insert the full prompt here (causes Pasted-text / double bubbles).
        }
        await sleep(250);
      }

      // Last resorts: only if we never clicked Send yet.
      if (!sent && !clickedSend) {
        for (let round = 0; round < 2; round += 1) {
          input = findInput() || input;
          if (!inputHasText(input) || (input.innerText || input.textContent || "").trim().length < 40) {
            setInputValue(input, fullPrompt);
            removePastedChips();
            await sleep(400);
          }
          input.focus();
          if (clickSendButton({ force: true })) clickedSend = true;
          else if (submitComposerForm(input)) clickedSend = true;
          else {
            pressEnterToSend(input);
            clickedSend = true;
          }
          await sleep(800);
          const afterRound = findInput() || input;
          if (
            promptWasSent(afterRound, usersBefore) ||
            (clickedSend && composerLooksCleared(afterRound))
          ) {
            sent = true;
            break;
          }
        }
      } else if (!sent && clickedSend) {
        for (let w = 0; w < 10; w += 1) {
          await sleep(400);
          const afterWait = findInput() || input;
          if (
            promptWasSent(afterWait, usersBefore) ||
            composerLooksCleared(afterWait) ||
            isGenerating()
          ) {
            sent = true;
            break;
          }
        }
        // Same-chat follow-ups (cover letter): first click often misses when focus
        // was stolen by PDF/render. One forced re-click if the prompt is still here.
        if (!sent && !shouldStartNewChat) {
          input = findInput() || input;
          const stillTyped = (input?.innerText || input?.textContent || input?.value || "").trim().length > 40;
          if (stillTyped) {
            input.focus();
            await sleep(150);
            if (clickSendButton({ force: true }) || submitComposerForm(input)) {
              await sleep(900);
              const afterNudge = findInput() || input;
              if (
                promptWasSent(afterNudge, usersBefore) ||
                composerLooksCleared(afterNudge) ||
                isGenerating()
              ) {
                sent = true;
              }
            }
          }
        }
      }

      const after = findInput() || input;
      if (
        !(
          promptWasSent(after, usersBefore) ||
          (clickedSend && composerLooksCleared(after)) ||
          isGenerating()
        )
      ) {
        throw new Error(
          "Prompt was typed but ChatGPT did not accept Send. Keep the ChatGPT tab focused (close/minimize the extension popup) and try again."
        );
      }

      // First message creates /c/<id> — wait so cooldown cleanup can target it.
      for (let i = 0; i < 24; i += 1) {
        if (/\/c\/[a-zA-Z0-9_-]+/.test(location.pathname)) break;
        await sleep(250);
      }

      return { blocksBefore, latestBefore };
    }
  });

  if (!results?.length) throw new Error("No response from content script.");
  if (results[0].result === undefined && results[0].error) {
    throw new Error(String(results[0].error.message || results[0].error));
  }
  return results[0].result || { blocksBefore: 0, latestBefore: "" };
}

async function claudeSendPrompt(tabId, prompt, startNewChat) {
  await ensureChatGptDomHarvest(tabId);
  let needsInPageNewChat = Boolean(startNewChat);
  if (startNewChat) {
    await setStatus("Opening a fresh Claude chat…");
    const fresh = await ensureFreshChat(tabId, AI_PROVIDERS.CLAUDE);
    needsInPageNewChat = await shouldUseInPageNewChat(tabId, AI_PROVIDERS.CLAUDE, fresh);
    if (await aiTabStillOnPriorConversation(tabId, AI_PROVIDERS.CLAUDE)) {
      await setStatus("Claude is still on the previous chat — opening a new one again…");
      await ensureFreshChat(tabId, AI_PROVIDERS.CLAUDE);
    }
    if (await aiTabStillOnPriorConversation(tabId, AI_PROVIDERS.CLAUDE)) {
      throw new Error("Claude is still on the previous chat. Not sending this prompt into it.");
    }
    await rememberAiChatFromTab(tabId, AI_PROVIDERS.CLAUDE).catch(() => "");
  }

  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await focusTabForInput(tabId);
    if (attempt > 0) {
      await setStatus("Retrying Claude Send…");
      await sleep(400);
    }
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId },
        args: [prompt, attempt === 0 ? needsInPageNewChat : false],
        func: async (fullPrompt, shouldStartNewChat) => {
          const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
          const wantLen = String(fullPrompt || "").length;
          const enoughFilled = (text) => {
            const n = String(text || "").trim().length;
            if (n < 40) return false;
            if (wantLen <= 0) return n > 20;
            const minNeed = Math.min(Math.floor(wantLen * 0.9), Math.max(wantLen - 200, 40));
            return n >= minNeed;
          };

          const firePointerClick = (el) => {
            if (!(el instanceof HTMLElement)) return false;
            // One activation only — click + el.click() double-submits.
            if (typeof el.click === "function") {
              el.click();
              return true;
            }
            el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
            return true;
          };

          const findInput = () => {
            const candidates = [
              document.querySelector('div[contenteditable="true"][data-testid]'),
              document.querySelector("div.ProseMirror[contenteditable='true']"),
              document.querySelector('div[contenteditable="true"][enterkeyhint]'),
              document.querySelector('fieldset div[contenteditable="true"]'),
              document.querySelector('div[contenteditable="true"]')
            ].filter(Boolean);
            return (
              candidates.find((el) => el instanceof HTMLElement && el.offsetParent !== null) || null
            );
          };

          /** Remove ProseMirror text and Claude PASTED chips so retries do not stack. */
          const clearComposer = (el) => {
            if (!(el instanceof HTMLElement)) return;
            el.focus();
            try {
              document.execCommand("selectAll", false);
              document.execCommand("delete", false);
            } catch (err) {
              globalThis.__bbSwallow?.(err);
              /* ignore */
            }
            try {
              el.innerHTML = "";
              el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
            } catch (err) {
              globalThis.__bbSwallow?.(err);
              /* ignore */
            }

            const roots = [el.closest("form"), el.closest("fieldset"), el.parentElement, document.body].filter(
              Boolean
            );
            const seen = new Set();
            for (const root of roots) {
              if (seen.has(root)) continue;
              seen.add(root);
              for (const node of root.querySelectorAll(
                '[data-testid*="paste" i], [class*="paste" i], [aria-label*="paste" i]'
              )) {
                const label = `${node.getAttribute?.("aria-label") || ""} ${node.textContent || ""}`.trim();
                if (/^pasted$/i.test(label) || /paste/i.test(node.getAttribute?.("data-testid") || "")) {
                  try {
                    node.remove();
                  } catch (err) {
                    globalThis.__bbSwallow?.(err);
                    /* ignore */
                  }
                }
              }
              for (const node of root.querySelectorAll("button, span, div, a")) {
                const t = `${node.textContent || ""}`.trim();
                if (t !== "PASTED" && t !== "Pasted") continue;
                const chip = node.closest("[class*='chip'], [class*='badge'], [class*='pill'], button, div") || node;
                try {
                  chip.remove();
                } catch (err) {
                  globalThis.__bbSwallow?.(err);
                  /* ignore */
                }
              }
            }
          };

          /**
           * Prefer insertText so Claude does not wrap the prompt as a PASTED chip.
           * ClipboardEvent paste is fallback only.
           */
          const setInputValue = (el, text) => {
            if (!(el instanceof HTMLElement)) return false;
            clearComposer(el);
            el.focus();

            let inserted = false;
            try {
              inserted = Boolean(document.execCommand("insertText", false, text));
            } catch {
              inserted = false;
            }
            inserted = inserted || enoughFilled(el.innerText || el.textContent || "");

            if (!inserted) {
              try {
                el.dispatchEvent(
                  new InputEvent("beforeinput", {
                    bubbles: true,
                    cancelable: true,
                    inputType: "insertText",
                    data: text
                  })
                );
                el.dispatchEvent(
                  new InputEvent("input", {
                    bubbles: true,
                    cancelable: true,
                    inputType: "insertText",
                    data: text
                  })
                );
              } catch (err) {
                globalThis.__bbSwallow?.(err);
                /* ignore */
              }
              inserted = enoughFilled(el.innerText || el.textContent || "");
            }

            if (!inserted) {
              try {
                const dt = new DataTransfer();
                dt.setData("text/plain", text);
                el.dispatchEvent(
                  new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt })
                );
              } catch (err) {
                globalThis.__bbSwallow?.(err);
                /* ignore */
              }
              inserted = enoughFilled(el.innerText || el.textContent || "");
            }

            if (!inserted) {
              el.innerHTML = "";
              for (const line of String(text).split("\n")) {
                const p = document.createElement("p");
                p.textContent = line || "\u00a0";
                el.appendChild(p);
              }
              el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
              inserted = enoughFilled(el.innerText || el.textContent || "");
            }
            return inserted;
          };

          const findSendButton = () => {
            const selectors = [
              'button[aria-label="Send Message"]',
              'button[aria-label*="Send Message"]',
              'button[aria-label="Send message"]',
              'button[aria-label*="Send message"]',
              'button[data-testid="send-button"]',
              'button[aria-label="Send"]',
              'button[aria-label*="Send"]'
            ];
            for (const selector of selectors) {
              const btn = document.querySelector(selector);
              if (!(btn instanceof HTMLButtonElement)) continue;
              const label = `${btn.getAttribute("aria-label") || ""}`.toLowerCase();
              if (/stop|mic|voice|attach|upload/.test(label)) continue;
              return btn;
            }
            return null;
          };

          const isSendEnabled = (btn) =>
            btn instanceof HTMLButtonElement &&
            !btn.disabled &&
            btn.getAttribute("aria-disabled") !== "true";

          const countUser = () =>
            document.querySelectorAll(
              '[data-testid="user-message"], [data-testid="user"], [data-role="user"]'
            ).length;

          const isGenerating = () => {
            const stop =
              document.querySelector('button[aria-label*="Stop"]') ||
              document.querySelector('button[aria-label*="stop"]') ||
              document.querySelector('[data-is-streaming="true"]');
            return Boolean(
              stop && (stop.offsetParent !== null || stop.getAttribute?.("data-is-streaming") === "true")
            );
          };

          const readPriorAssistantText = () => {
            try {
              const fromApi = globalThis.__brightstarDomHarvest?.readNewestAssistantTurn?.(document);
              const text = String(fromApi || "").trim();
              if (text) return text;
            } catch (err) {
              globalThis.__bbSwallow?.(err);
              /* fall through to the last assistant node */
            }
            const nodes = Array.from(
              document.querySelectorAll(
                '[data-testid="assistant-message"], [data-testid="assistant"], [data-message-author-role="assistant"], [class*="font-claude-message"]'
              )
            );
            const last = nodes[nodes.length - 1];
            return String(last?.innerText || last?.textContent || "").trim();
          };

          const assistantCount = () =>
            document.querySelectorAll(
              '[data-testid="assistant-message"], [data-testid="assistant"], [class*="font-claude-message"]'
            ).length;

          const composerEmpty = () => {
            const el = findInput();
            const n = (el?.innerText || el?.textContent || "").trim().length;
            return n < 40;
          };

          const findCautionBanner = () => {
            const hay = `${document.body?.innerText || ""}`.slice(0, 20000);
            if (!/Use caution before running this prompt|Malicious conversation content/i.test(hay)) {
              return null;
            }
            const nodes = Array.from(
              document.querySelectorAll(
                '[role="dialog"], [role="alertdialog"], [role="alert"], [class*="banner"], [class*="Banner"], [class*="warning"], [class*="Warning"], [class*="caution"], div, section'
              )
            );
            return (
              nodes.find((el) => {
                if (!(el instanceof HTMLElement) || el.offsetParent === null) return false;
                const t = `${el.innerText || el.textContent || ""}`;
                if (t.length > 1200) return false;
                return /Use caution before running this prompt|Malicious conversation content/i.test(t);
              }) || null
            );
          };

          const dismissCautionBanner = () => {
            const banner = findCautionBanner();
            if (!banner) return { present: false, dismissed: false };
            const scope = banner.closest('[role="dialog"], [role="alertdialog"], form, section, div') || banner;
            const buttons = Array.from(scope.querySelectorAll("button, a[role='button'], [role='button']"));
            for (const btn of buttons) {
              const label = `${btn.textContent || ""} ${btn.getAttribute("aria-label") || ""}`.trim();
              if (
                /^(continue|proceed|accept|run anyway|i understand|allow|ok|dismiss|got it)$/i.test(label) ||
                /continue|proceed|run anyway|accept|allow/i.test(label)
              ) {
                firePointerClick(btn);
                return { present: true, dismissed: true };
              }
            }
            // Broader page search for dismiss CTAs near the warning.
            for (const btn of document.querySelectorAll("button")) {
              const label = `${btn.textContent || ""} ${btn.getAttribute("aria-label") || ""}`.trim();
              if (/continue|proceed|run anyway|i understand|accept and continue/i.test(label)) {
                firePointerClick(btn);
                return { present: true, dismissed: true };
              }
            }
            return { present: true, dismissed: false };
          };

          if (shouldStartNewChat) {
            const userCount = document.querySelectorAll(
              '[data-testid="user-message"], [data-testid="user"]'
            ).length;
            const asstCount = document.querySelectorAll(
              '[data-testid="assistant-message"], [data-testid="assistant"], [data-is-streaming="true"]'
            ).length;
            if (userCount === 0 && asstCount === 0) {
              // Already blank after navigate — do not open a twin New chat.
            } else {
              const newBtn = Array.from(document.querySelectorAll("a, button")).find((el) =>
                /new chat/i.test(`${el.getAttribute("aria-label") || ""} ${el.textContent || ""}`)
              );
              if (newBtn instanceof HTMLElement) {
                firePointerClick(newBtn);
                await sleep(1200);
              }
            }
          }

          // Snapshot before Send so a later harvest can reject this turn.
          const blocksBefore = assistantCount();
          const latestBefore = readPriorAssistantText();

          let input = null;
          for (let i = 0; i < 40; i += 1) {
            input = findInput();
            if (input) break;
            await sleep(500);
          }
          if (!input) throw new Error("Cannot find Claude message input box.");

          // Do not re-paste while Claude is already generating.
          if (isGenerating()) {
            return {
              blocksBefore,
              latestBefore,
              alreadyGenerating: true
            };
          }

          const usersBefore = countUser();
          clearComposer(input);
          await sleep(150);
          input = findInput() || input;

          let filled = enoughFilled(input.innerText || input.textContent || "");
          if (!filled) {
            // Single insert attempt — never loop 4 blind pastes (creates PASTED chips).
            filled = setInputValue(input, fullPrompt);
            await sleep(500);
            input = findInput() || input;
            filled = filled || enoughFilled(input.innerText || input.textContent || "");
          }
          if (!filled) {
            // One recovery: clear again + one more insert.
            clearComposer(input);
            await sleep(120);
            filled = setInputValue(findInput() || input, fullPrompt);
            await sleep(500);
            input = findInput() || input;
            filled = filled || enoughFilled(input.innerText || input.textContent || "");
          }
          if (!filled) {
            throw new Error(
              "Prompt text did not appear in the Claude input. Keep the Claude tab visible and try again."
            );
          }

          // Dismiss Claude's "malicious conversation content" caution before Send.
          let caution = dismissCautionBanner();
          if (caution.dismissed) await sleep(400);
          caution = { present: Boolean(findCautionBanner()), dismissed: caution.dismissed };
          if (caution.present) {
            caution = dismissCautionBanner();
            await sleep(350);
          }
          if (findCautionBanner() && !isSendEnabled(findSendButton())) {
            throw new Error(
              "Claude blocked the prompt as potentially malicious. Dismiss the caution banner in the Claude tab, then retry — or shorten the prompt."
            );
          }

          const sendAccepted = () =>
            isGenerating() || countUser() > usersBefore || composerEmpty();

          let sent = false;
          for (let i = 0; i < 40; i += 1) {
            if (sendAccepted()) {
              sent = true;
              break;
            }
            if (findCautionBanner()) {
              dismissCautionBanner();
              await sleep(300);
            }
            const btn = findSendButton();
            if (btn && isSendEnabled(btn)) {
              firePointerClick(btn);
              await sleep(500);
              if (sendAccepted()) {
                sent = true;
                break;
              }
            } else {
              input = findInput() || input;
              input?.focus();
              // Nudge composer so Send enables — do NOT re-paste the full prompt.
              input?.dispatchEvent(
                new InputEvent("input", { bubbles: true, inputType: "insertText", data: " " })
              );
              await sleep(250);
            }
            await sleep(250);
          }

          if (!sent) {
            const btn = findSendButton();
            if (btn) {
              btn.disabled = false;
              btn.removeAttribute("disabled");
              firePointerClick(btn);
              await sleep(700);
            }
          }

          if (!sendAccepted()) {
            if (findCautionBanner()) {
              throw new Error(
                "Claude blocked the prompt as potentially malicious. Dismiss the caution banner in the Claude tab, then retry."
              );
            }
            throw new Error(
              "Prompt was typed but Claude did not accept Send. Keep the Claude tab focused and try again."
            );
          }

          // First message creates /chat/<uuid> — wait so cleanup can target it later.
          for (let i = 0; i < 20; i += 1) {
            if (/\/chat\/[a-f0-9-]+/i.test(location.pathname)) break;
            await sleep(250);
          }

          return {
            blocksBefore,
            latestBefore
          };
        }
      });
      if (!results?.length) throw new Error("No response from Claude page script.");
      if (results[0].result === undefined && results[0].error) {
        throw new Error(String(results[0].error.message || results[0].error));
      }
      return results[0].result || { blocksBefore: 0, latestBefore: "" };
    } catch (err) {
      lastError = err;
      const msg = String(err?.message || err);
      // Do not retry paste loops when Claude blocked as malicious — user must dismiss.
      if (/malicious|blocked the prompt/i.test(msg)) throw err;
      if (!/did not accept Send|did not appear in the Claude input/i.test(msg) || attempt === 1) {
        throw err;
      }
    }
  }
  throw lastError || new Error("Claude Send failed.");
}

async function aiSendPrompt(tabId, prompt, startNewChat, sendOptions = null) {
  const provider = sendOptions?.provider
    ? normalizeAiProvider(sendOptions.provider)
    : await getStoredAiProvider();
  if (provider === AI_PROVIDERS.CLAUDE) {
    return claudeSendPrompt(tabId, prompt, startNewChat);
  }
  return chatgptSendPrompt(tabId, prompt, startNewChat, {
    freshChatUrl: sendOptions?.freshChatUrl || "",
    rememberGlobalChat: sendOptions?.rememberGlobalChat !== false
  });
}

/** Read the current Claude/ChatGPT conversation id from the tab URL. */
async function readAiConversationId(tabId, provider) {
  const p = normalizeAiProvider(provider || (await getStoredAiProvider()));
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      args: [p],
      func: (site) => {
        const href = String(location.href || "");
        const pathName = String(location.pathname || "");
        if (site === "claude") {
          return (pathName.match(/\/chat\/([a-f0-9-]+)/i) || href.match(/\/chat\/([a-f0-9-]+)/i) || [])[1] || "";
        }
        return (pathName.match(/\/c\/([a-zA-Z0-9_-]+)/) || href.match(/\/c\/([a-zA-Z0-9_-]+)/) || [])[1] || "";
      }
    });
    const fromPage = String(results?.[0]?.result || "").trim();
    if (fromPage) return fromPage;
    const tab = await chrome.tabs.get(tabId);
    const url = String(tab?.url || "");
    if (p === AI_PROVIDERS.CLAUDE) {
      return (url.match(/\/chat\/([a-f0-9-]+)/i) || [])[1] || "";
    }
    return (url.match(/\/c\/([a-zA-Z0-9_-]+)/) || [])[1] || "";
  } catch {
    return "";
  }
}

/**
 * Persist conversation id as soon as the first resume message creates /c/<id>
 * so failed jobs can still delete the chat before a batch retry.
 * Also accumulates ids for this job so twin empty chats can be cleaned up.
 */
async function rememberAiChatFromTab(tabId, provider) {
  const p = normalizeAiProvider(provider || (await getStoredAiProvider()));
  let chatId = await readAiConversationId(tabId, p);
  if (!chatId) {
    for (let i = 0; i < 16 && !chatId; i += 1) {
      await sleep(250);
      chatId = await readAiConversationId(tabId, p);
    }
  }
  if (chatId) {
    try {
      const stored = await chrome.storage.local.get(["last_ai_chat_ids"]);
      const prev = Array.isArray(stored.last_ai_chat_ids) ? stored.last_ai_chat_ids : [];
      const ids = [...new Set([...prev.map(String), chatId])].filter(Boolean).slice(-8);
      await chrome.storage.local.set({
        last_ai_chat_id: chatId,
        last_ai_provider: p,
        last_ai_chat_ids: ids
      });
    } catch {
      await chrome.storage.local
        .set({ last_ai_chat_id: chatId, last_ai_provider: p })
        .catch(() => {});
    }
  }
  return chatId || "";
}

function attachAiContextToError(err, { aiTabId = null, aiChatId = "", aiProvider = "" } = {}) {
  const error = err instanceof Error ? err : new Error(String(err?.message || err));
  if (typeof aiTabId === "number") error.aiTabId = aiTabId;
  if (aiChatId) error.aiChatId = String(aiChatId);
  if (aiProvider) error.aiProvider = aiProvider;
  return error;
}

/**
 * Collect ChatGPT sidebar conversation ids that look like bot resume-generation
 * leftovers (e.g. "Resume rewrite JSON", "Rewrite Salesforce Resume").
 */
async function collectBotResumeChatIdsFromSidebar(tabId, provider) {
  const p = normalizeAiProvider(provider || (await getStoredAiProvider()));
  if (p !== AI_PROVIDERS.CHATGPT && p !== AI_PROVIDERS.CODEX) return [];
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const re =
          /^(resume\s+rewrite|rewrite\b.+\bresum|salesforce\b.+\bresum)|resume\s+rewrite(\s+(json|request))?|rewrite\s+salesforce|salesforce\s+resume/i;
        const out = [];
        const seen = new Set();
        for (const a of document.querySelectorAll('a[href*="/c/"]')) {
          const href = String(a.getAttribute("href") || a.href || "");
          const id = (href.match(/\/c\/([a-zA-Z0-9_-]+)/) || [])[1] || "";
          if (!id || seen.has(id)) continue;
          const title = String(a.textContent || "")
            .replace(/\s+/g, " ")
            .trim();
          if (!title || !re.test(title)) continue;
          seen.add(id);
          out.push(id);
          if (out.length >= 20) break;
        }
        return out;
      }
    });
    return (Array.isArray(results?.[0]?.result) ? results[0].result : [])
      .map((id) => String(id || "").trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Primary leftover discovery: list conversations via ChatGPT backend API and
 * filter bot resume + Email Bid titles. More reliable than DOM-only sweeps.
 */
async function collectBotChatIdsFromConversationsApi(
  tabId,
  provider,
  { includeEmailBid = true, limit = 20 } = {}
) {
  const p = normalizeAiProvider(provider || (await getStoredAiProvider()));
  if (p !== AI_PROVIDERS.CHATGPT && p !== AI_PROVIDERS.CODEX) return [];
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      args: [Boolean(includeEmailBid), Math.min(40, Math.max(1, Number(limit) || 20))],
      func: async (withEmailBid, maxIds) => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const origin = location.origin.includes("openai.com")
          ? "https://chat.openai.com"
          : "https://chatgpt.com";
        const resumeRe =
          /^(resume\s+rewrite|rewrite\b.+\bresum|salesforce\b.+\bresum)|resume\s+rewrite(\s+(json|request))?|rewrite\s+salesforce|salesforce\s+resume/i;
        const emailRe =
          /find\s+(hiring\s+)?contacts|find\s+.+\s+recruiters|hiring\s+outreach|write\s+hiring\s+outreach|hiring\s+contact\s+search|research\s+contacts|outreach\s+contacts|email\s+bid|contact\s+research|salesforce\s+recruiters/i;
        const titleMatches = (title) => {
          const t = String(title || "")
            .replace(/\s+/g, " ")
            .trim();
          if (!t) return false;
          if (resumeRe.test(t)) return true;
          if (withEmailBid && emailRe.test(t)) return true;
          return false;
        };

        const readCookie = (name) => {
          const m = document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
          return m ? decodeURIComponent(m[1]) : "";
        };

        const fetchWithTimeout = async (url, opts = {}, ms = 30000) => {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), ms);
          try {
            return await fetch(url, { ...opts, signal: ctrl.signal });
          } finally {
            clearTimeout(timer);
          }
        };

        let token = "";
        let accountId = "";
        for (const sessionUrl of [`${origin}/api/auth/session`, "/api/auth/session"]) {
          try {
            const session = await fetchWithTimeout(sessionUrl, { credentials: "include" }, 8000).then(
              (r) => r.json()
            );
            token = session?.accessToken || session?.access_token || "";
            accountId =
              session?.account?.id ||
              session?.account?.account_id ||
              session?.chatgpt_account_id ||
              "";
            if (!accountId && token) {
              try {
                const part = token.split(".")[1] || "";
                const json = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
                const auth = json?.["https://api.openai.com/auth"] || {};
                accountId = String(auth.chatgpt_account_id || auth.account_id || "").trim();
              } catch (err) {
                globalThis.__bbSwallow?.(err);
                /* ignore */
              }
            }
            if (token) break;
          } catch (err) {
            globalThis.__bbSwallow?.(err);
            /* try next */
          }
        }
        if (!token) return { ids: [], error: "no-token" };

        const deviceId = readCookie("oai-did") || "";
        const headers = {
          Authorization: `Bearer ${token}`,
          Accept: "application/json"
        };
        if (accountId) {
          headers["ChatGPT-Account-ID"] = String(accountId);
          headers["Chatgpt-Account-Id"] = String(accountId);
        }
        if (deviceId) headers["OAI-Device-Id"] = deviceId;

        let items = [];
        try {
          let res = await fetchWithTimeout(
            `${origin}/backend-api/conversations?offset=0&limit=100&order=updated`,
            { credentials: "include", headers },
            30000
          );
          if (res.status === 429 || (res.status >= 500 && res.status <= 599)) {
            await sleep(800);
            res = await fetchWithTimeout(
              `${origin}/backend-api/conversations?offset=0&limit=100&order=updated`,
              { credentials: "include", headers },
              30000
            );
          }
          if (!res.ok) return { ids: [], error: `list-status-${res.status}` };
          const data = await res.json();
          items = Array.isArray(data?.items)
            ? data.items
            : Array.isArray(data?.conversations)
              ? data.conversations
              : Array.isArray(data?.data)
                ? data.data
                : Array.isArray(data)
                  ? data
                  : null;
          if (!items) return { ids: [], error: "list-unparsed" };
        } catch (err) {
          return { ids: [], error: String(err?.message || err || "list-failed") };
        }

        const out = [];
        const seen = new Set();
        for (const item of items) {
          const id = String(item?.id || item?.conversation_id || "").trim();
          const title = item?.title || item?.name || "";
          if (!id || seen.has(id) || !titleMatches(title)) continue;
          seen.add(id);
          out.push(id);
          if (out.length >= maxIds) break;
        }
        return { ids: out };
      }
    });
    const payload = results?.[0]?.result;
    return (Array.isArray(payload?.ids) ? payload.ids : [])
      .map((id) => String(id || "").trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Remove the conversation used for a finished job so history stays clean.
 * Prefer API delete (Claude needs JSON body = uuid). UI is fallback.
 * Intended to run during inter-job cooldown, not mid file-save.
 * Deletes every tracked id for the job (covers twin empty / rewrite chats).
 */
async function deleteCurrentAiConversation(
  tabId,
  { chatId = "", skipExtras = false, leaveBlank = true, force = false } = {}
) {
  const provider = await getStoredAiProvider();
  const label = aiProviderLabel(provider);

  if (!force && !(await isDeleteAiChatHistoryEnabled())) {
    if (!skipExtras) {
      try {
        await chrome.storage.local.remove(["last_ai_chat_id", "last_ai_provider", "last_ai_chat_ids"]);
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        // ignore
      }
      await setStatus(`Keeping ${label} chat history (Delete AI chat after job is off).`);
    }
    return { ok: true, via: "skipped-toggle-off", chatId: String(chatId || "").trim() };
  }

  // Top-level cleanup: gather every id for this job, delete each, then one blank shell.
  if (!skipExtras) {
    const ids = [];
    const pushId = (v) => {
      const id = String(v || "").trim();
      if (id && !ids.includes(id)) ids.push(id);
    };
    pushId(chatId);
    pushId(await readAiConversationId(tabId, provider));
    try {
      const stored = await chrome.storage.local.get([
        "last_ai_chat_id",
        "last_ai_provider",
        "last_ai_chat_ids"
      ]);
      if (
        normalizeAiProvider(stored.last_ai_provider) === provider ||
        !stored.last_ai_provider
      ) {
        pushId(stored.last_ai_chat_id);
      }
      (Array.isArray(stored.last_ai_chat_ids) ? stored.last_ai_chat_ids : []).forEach(pushId);
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
    // API list first (authoritative), then DOM sidebar as secondary.
    try {
      const fromApi = await collectBotChatIdsFromConversationsApi(tabId, provider, {
        includeEmailBid: true,
        limit: 20
      });
      fromApi.forEach(pushId);
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
    try {
      const leftovers = await collectBotResumeChatIdsFromSidebar(tabId, provider);
      leftovers.forEach(pushId);
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
    try {
      const emailLeft = await collectEmailBidChatIdsFromSidebar(tabId, provider);
      emailLeft.forEach(pushId);
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }

    if (!ids.length) {
      await setStatus(`Removing finished ${label} chat…`);
      // Fall through to single-shot path (may still find a sidebar row / current URL).
    } else {
      await focusTabForInput(tabId);
      await setStatus(
        `Removing finished ${label} chat${ids.length > 1 ? `s (${ids.length})` : ` (${ids[0].slice(0, 8)}…)`}…`
      );
      const failed = [];
      let lastDetail = null;
      for (let i = 0; i < ids.length; i += 1) {
        const id = ids[i];
        await setStatus(
          `Removing finished ${label} chat (${i + 1}/${ids.length}: ${id.slice(0, 8)}…)…`
        );
        try {
          lastDetail = await deleteCurrentAiConversation(tabId, {
            chatId: id,
            skipExtras: true,
            leaveBlank: false,
            force
          });
          // If we are still sitting on the deleted /c/<id> page, leave it so the
          // red "Failed to delete… Conversation has been deleted" banner clears.
          // Use a single navigate — do not call ensureFreshChat here (that can
          // stack with leaveBlank and seed twin empty "New chat" stubs).
          try {
            const stillOn = await readAiConversationId(tabId, provider);
            if (stillOn === id) {
              await chrome.tabs.update(tabId, { url: aiProviderNewChatUrl(provider) });
              await withTimeout(
                waitForTabComplete(tabId, 20000),
                22000,
                `Timed out leaving deleted ${label} chat.`
              ).catch(() => null);
            }
          } catch (err) {
            globalThis.__bbSwallow?.(err);
            /* ignore */
          }
        } catch {
          failed.push(id);
        }
      }
      if (leaveBlank) {
        try {
          await ensureFreshChat(tabId, provider);
        } catch (err) {
          globalThis.__bbSwallow?.(err);
          /* ignore */
        }
      }
      if (failed.length) {
        try {
          await chrome.storage.local.set({
            last_ai_chat_id: failed[0],
            last_ai_provider: provider,
            last_ai_chat_ids: failed
          });
        } catch (err) {
          globalThis.__bbSwallow?.(err);
          /* ignore */
        }
        throw new Error(
          `${label} chat cleanup left ${failed.length} chat(s) undeleted — will retry next cooldown.`
        );
      }
      try {
        await chrome.storage.local.remove(["last_ai_chat_id", "last_ai_provider", "last_ai_chat_ids"]);
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* ignore */
      }
      await setStatus(
        `Removed finished ${label} chat${ids.length > 1 ? `s (${ids.length})` : ""} (${lastDetail?.via || "ok"}).`
      );
      return lastDetail || { ok: true, via: "ok", chatId: ids[0] };
    }
  }

  let targetChatId = String(chatId || "").trim();
  if (!targetChatId) {
    targetChatId = await readAiConversationId(tabId, provider);
  }
  if (!targetChatId) {
    try {
      const stored = await chrome.storage.local.get(["last_ai_chat_id", "last_ai_provider"]);
      if (normalizeAiProvider(stored.last_ai_provider) === provider || !stored.last_ai_provider) {
        targetChatId = String(stored.last_ai_chat_id || "").trim();
      }
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      // ignore
    }
  }
  if (!targetChatId && (await isBlankFreshAiChat(tabId, provider).catch(() => false))) {
    if (!skipExtras) {
      try {
        await chrome.storage.local.remove(["last_ai_chat_id", "last_ai_provider", "last_ai_chat_ids"]);
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* ignore */
      }
      await setStatus(`No previous ${label} chat to remove — already on a new chat.`);
    }
    return { ok: true, via: "already-blank", chatId: "" };
  }
  await focusTabForInput(tabId);
  await setStatus(
    targetChatId
      ? `Removing finished ${label} chat (${targetChatId.slice(0, 8)}…)…`
      : `Removing finished ${label} chat…`
  );

  const results = await chrome.scripting.executeScript({
    target: { tabId },
    args: [provider, targetChatId],
    func: async (site, knownChatId) => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

      const clickMatching = (re, roots = null) => {
        const scope = roots || document;
        const nodes = Array.from(
          scope.querySelectorAll("button, a, [role='menuitem'], div[role='button'], [role='option']")
        );
        const hit = nodes.find((el) =>
          re.test(`${el.getAttribute("aria-label") || ""} ${el.textContent || ""}`.trim())
        );
        if (hit instanceof HTMLElement) {
          hit.click();
          return true;
        }
        return false;
      };

      const apiJson = async (path, opts = {}) => {
        const res = await fetch(`https://claude.ai/api${path}`, {
          credentials: "include",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          ...opts
        });
        let data = null;
        const text = await res.text();
        if (text) {
          try {
            data = JSON.parse(text);
          } catch {
            data = text;
          }
        }
        return { ok: res.ok || res.status === 204 || res.status === 404, status: res.status, data };
      };

      if (site === "claude") {
        const chatId =
          String(knownChatId || "").trim() ||
          (location.pathname.match(/\/chat\/([a-f0-9-]+)/i) || [])[1] ||
          "";

        if (chatId) {
          try {
            const orgsRes = await apiJson("/organizations");
            const orgs = Array.isArray(orgsRes.data)
              ? orgsRes.data
              : Array.isArray(orgsRes.data?.data)
                ? orgsRes.data.data
                : orgsRes.data
                  ? [orgsRes.data]
                  : [];
            for (const org of orgs) {
              const orgId = org?.uuid || org?.id;
              if (!orgId) continue;
              const path = `/organizations/${orgId}/chat_conversations/${chatId}`;
              const plain = await apiJson(path, { method: "DELETE" });
              if (plain.ok) return { ok: true, via: "api", chatId };
              // Older Claude builds want the uuid JSON string as the body.
              const withBody = await apiJson(path, {
                method: "DELETE",
                body: JSON.stringify(chatId)
              });
              if (withBody.ok) return { ok: true, via: "api-body", chatId };
              const many = await apiJson(`/organizations/${orgId}/chat_conversations/delete_many`, {
                method: "POST",
                body: JSON.stringify({ conversation_uuids: [chatId] })
              });
              if (many.ok) return { ok: true, via: "api-many", chatId };
            }
          } catch (err) {
            globalThis.__bbSwallow?.(err);
            // fall through to UI
          }
        }

        // UI: open chat header / sidebar menu → Delete → confirm.
        const menuSelectors = [
          'button[aria-label*="Chat menu"]',
          'button[aria-label*="chat menu"]',
          'button[data-testid="chat-menu"]',
          'button[aria-label*="More"]',
          'button[aria-haspopup="menu"]'
        ];
        for (const selector of menuSelectors) {
          const btn = document.querySelector(selector);
          if (btn instanceof HTMLElement && btn.offsetParent !== null) {
            btn.click();
            await sleep(450);
            break;
          }
        }
        // Sidebar row for this chat (hover reveals ⋯).
        if (chatId) {
          const link = document.querySelector(`a[href*="/chat/${chatId}"]`);
          if (link instanceof HTMLElement) {
            link.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
            await sleep(250);
            const row = link.closest("div") || link.parentElement;
            if (row) {
              const more = row.querySelector("button");
              if (more instanceof HTMLElement) more.click();
              await sleep(400);
            }
          }
        }
        clickMatching(/delete/i);
        await sleep(400);
        clickMatching(/^delete$/i);
        await sleep(500);
        const stillThere = chatId ? Boolean(document.querySelector(`a[href*="/chat/${chatId}"]`)) : true;
        return {
          ok: Boolean(chatId) && !stillThere,
          via: "ui",
          chatId,
          error: stillThere ? "still-in-sidebar" : ""
        };
      }

      // ChatGPT — hide/delete via backend API, verify via conversations list (UI last resort).
      const origin = location.origin.includes("openai.com")
        ? "https://chat.openai.com"
        : "https://chatgpt.com";
      const convId =
        String(knownChatId || "").trim() ||
        (location.pathname.match(/\/c\/([a-zA-Z0-9_-]+)/) || [])[1] ||
        "";

      const readCookie = (name) => {
        const m = document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
        return m ? decodeURIComponent(m[1]) : "";
      };

      const sidebarLink = (id) => {
        if (!id) return null;
        return (
          document.querySelector(`a[href="/c/${id}"]`) ||
          document.querySelector(`a[href*="/c/${id}"]`) ||
          document.querySelector(`a[href*="${id}"]`)
        );
      };

      const pageSaysAlreadyDeleted = () => {
        const t = String(document.body?.innerText || "").slice(0, 8000);
        return /conversation has been deleted|chat (?:has )?been deleted/i.test(t);
      };

      const conversationAlreadyGone = (id) => {
        if (!id) return pageSaysAlreadyDeleted();
        // Sidebar row still present → not gone, regardless of banners.
        if (sidebarLink(id)) return false;
        const onThisChat = new RegExp(`/c/${id}(?:[/?#]|$)`).test(
          `${location.pathname}${location.search}`
        );
        // A missing sidebar row is not proof of deletion — Recents is virtualized,
        // and cooldown often leaves this tab on a different chat.
        if (!onThisChat) return false;
        if (pageSaysAlreadyDeleted()) return true;
        const hasComposer =
          Boolean(document.querySelector("#prompt-textarea")) ||
          Boolean(document.querySelector('[data-testid="composer"]')) ||
          Boolean(document.querySelector('div[contenteditable="true"]'));
        const hasMessages =
          document.querySelectorAll(
            '[data-message-author-role], [data-response-body], [data-user-message-bubble], [data-testid*="conversation-turn"]'
          ).length > 0;
        return hasComposer && !hasMessages;
      };

      const firePointerClick = (el) => {
        if (!(el instanceof HTMLElement)) return false;
        const opts = { bubbles: true, cancelable: true, view: window };
        el.dispatchEvent(new PointerEvent("pointerdown", { ...opts, pointerId: 1, pointerType: "mouse" }));
        el.dispatchEvent(new MouseEvent("mousedown", opts));
        el.dispatchEvent(new PointerEvent("pointerup", { ...opts, pointerId: 1, pointerType: "mouse" }));
        el.dispatchEvent(new MouseEvent("mouseup", opts));
        el.dispatchEvent(new MouseEvent("click", opts));
        if (typeof el.click === "function") el.click();
        return true;
      };

      const fetchWithTimeout = async (url, opts = {}, ms = 30000) => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), ms);
        try {
          return await fetch(url, { ...opts, signal: ctrl.signal });
        } finally {
          clearTimeout(timer);
        }
      };

      let cachedAuth = null;
      const resolveAuth = async () => {
        if (cachedAuth?.token) return cachedAuth;
        let token = "";
        let accountId = "";
        for (const sessionUrl of [`${origin}/api/auth/session`, "/api/auth/session"]) {
          try {
            const session = await fetchWithTimeout(sessionUrl, { credentials: "include" }, 8000).then(
              (r) => r.json()
            );
            token = session?.accessToken || session?.access_token || "";
            accountId =
              session?.account?.id ||
              session?.account?.account_id ||
              session?.chatgpt_account_id ||
              "";
            if (!accountId && token) {
              try {
                const part = token.split(".")[1] || "";
                const json = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
                const auth = json?.["https://api.openai.com/auth"] || {};
                accountId = String(auth.chatgpt_account_id || auth.account_id || "").trim();
              } catch (err) {
                globalThis.__bbSwallow?.(err);
                /* ignore */
              }
            }
            if (token) break;
          } catch (err) {
            globalThis.__bbSwallow?.(err);
            /* try next */
          }
        }
        if (!token) {
          try {
            for (const store of [localStorage, sessionStorage]) {
              for (let i = 0; i < store.length; i += 1) {
                const key = store.key(i) || "";
                const raw = store.getItem(key) || "";
                if (!/access.?token|auth/i.test(key) && !/"accessToken"/i.test(raw)) continue;
                try {
                  const parsed = JSON.parse(raw);
                  token =
                    parsed?.accessToken ||
                    parsed?.access_token ||
                    parsed?.token ||
                    (typeof parsed === "string" && parsed.startsWith("ey") ? parsed : "") ||
                    token;
                  accountId =
                    accountId ||
                    parsed?.account?.id ||
                    parsed?.account?.account_id ||
                    parsed?.chatgpt_account_id ||
                    "";
                } catch {
                  if (/^ey[A-Za-z0-9_-]+\./.test(raw)) token = raw;
                }
                if (token) break;
              }
              if (token) break;
            }
          } catch (err) {
            globalThis.__bbSwallow?.(err);
            /* ignore */
          }
        }
        const deviceId = readCookie("oai-did") || "";
        if (token && !accountId) {
          try {
            const part = token.split(".")[1] || "";
            const json = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
            const auth = json?.["https://api.openai.com/auth"] || {};
            accountId = String(auth.chatgpt_account_id || auth.account_id || "").trim();
          } catch (err) {
            globalThis.__bbSwallow?.(err);
            /* ignore */
          }
        }
        if (token && !accountId) {
          try {
            const checked = await fetchWithTimeout(
              `${origin}/backend-api/accounts/check/v4-2023-04-27`,
              {
                credentials: "include",
                headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }
              },
              8000
            );
            if (checked.ok) {
              const data = await checked.json();
              const ordering = Array.isArray(data?.account_ordering) ? data.account_ordering : [];
              accountId = String(
                ordering[0] || Object.keys(data?.accounts || {})[0] || ""
              ).trim();
            }
          } catch (err) {
            globalThis.__bbSwallow?.(err);
            /* omit account header rather than send the user id */
          }
        }
        cachedAuth = { token, accountId, deviceId };
        return cachedAuth;
      };

      const authHeaders = async (extra = {}) => {
        const auth = await resolveAuth();
        if (!auth.token) return null;
        const headers = {
          Authorization: `Bearer ${auth.token}`,
          Accept: "application/json",
          "oai-language": "en-US",
          ...extra
        };
        if (auth.accountId) {
          headers["ChatGPT-Account-ID"] = String(auth.accountId);
          headers["Chatgpt-Account-Id"] = String(auth.accountId);
        }
        if (auth.deviceId) headers["OAI-Device-Id"] = auth.deviceId;
        return headers;
      };

      const listConversationIds = async () => {
        const headers = await authHeaders();
        if (!headers) return { ids: null, error: "no-token" };
        try {
          let res = await fetchWithTimeout(
            `${origin}/backend-api/conversations?offset=0&limit=100&order=updated`,
            { credentials: "include", headers },
            30000
          );
          if (res.status === 429 || (res.status >= 500 && res.status <= 599)) {
            await sleep(900);
            res = await fetchWithTimeout(
              `${origin}/backend-api/conversations?offset=0&limit=100&order=updated`,
              { credentials: "include", headers },
              30000
            );
          }
          if (!res.ok) return { ids: null, error: `list-${res.status}` };
          const data = await res.json();
          const items = Array.isArray(data?.items)
            ? data.items
            : Array.isArray(data?.conversations)
              ? data.conversations
              : Array.isArray(data?.data)
                ? data.data
                : Array.isArray(data)
                  ? data
                  : null;
          if (!items) return { ids: null, error: "list-unparsed" };
          const ids = new Set(
            items
              .map((item) => String(item?.id || item?.conversation_id || "").trim())
              .filter(Boolean)
          );
          return { ids, error: "" };
        } catch (err) {
          return { ids: null, error: String(err?.message || err || "list-failed") };
        }
      };

      const conversationServerStatus = async (id) => {
        const headers = await authHeaders();
        if (!headers) return "unknown";
        try {
          const res = await fetchWithTimeout(
            `${origin}/backend-api/conversation/${id}`,
            { credentials: "include", headers },
            20000
          );
          if (res.status === 404) return "gone";
          if (res.ok) {
            try {
              const data = await res.json();
              if (data && data.is_visible === false) return "gone";
            } catch (err) {
              globalThis.__bbSwallow?.(err);
              /* non-json 200 still means the conversation exists */
            }
            return "present";
          }
          return "unknown";
        } catch {
          return "unknown";
        }
      };

      const verifyDeleted = async (id, { polls = 5 } = {}) => {
        if (!id) return false;
        for (let i = 0; i < polls; i += 1) {
          if (i > 0) await sleep(400 * i);
          // Server state only. A missing Recents row is not confirmation.
          const status = await conversationServerStatus(id);
          if (status === "gone") {
            dropSidebarRow(id);
            return true;
          }
          if (status === "present") continue;
          const listed = await listConversationIds();
          if (listed.ids && !listed.ids.has(id)) {
            dropSidebarRow(id);
            return true;
          }
          if (listed.ids && listed.ids.has(id)) continue;
          if (conversationAlreadyGone(id)) return true;
        }
        return false;
      };

      const dropSidebarRow = (id) => {
        const link = sidebarLink(id);
        if (!(link instanceof HTMLElement)) return;
        const row =
          link.closest("li") ||
          link.closest('[data-testid*="history"]') ||
          link.closest("div.group") ||
          link.parentElement;
        try {
          (row || link).remove();
        } catch (err) {
          globalThis.__bbSwallow?.(err);
          /* ignore */
        }
      };

      const chatgptDeleteViaApi = async (id) => {
        if (!id) return { ok: false, error: "missing-id" };
        if (await verifyDeleted(id, { polls: 1 })) {
          return { ok: true, via: "already-gone" };
        }
        const headers = await authHeaders({ "Content-Type": "application/json" });
        if (!headers) return { ok: false, error: "no-token" };

        const patchOnce = async () =>
          fetchWithTimeout(
            `${origin}/backend-api/conversation/${id}`,
            {
              method: "PATCH",
              credentials: "include",
              headers,
              body: JSON.stringify({ is_visible: false })
            },
            30000
          );

        try {
          let patch = await patchOnce();
          if (patch.status === 429 || (patch.status >= 500 && patch.status <= 599)) {
            await sleep(1000);
            patch = await patchOnce();
          }
          if (patch.ok || patch.status === 204 || patch.status === 404) {
            if (await verifyDeleted(id, { polls: 5 })) {
              return { ok: true, via: "api-patch", status: patch.status };
            }
            // HTTP ok but still listed — wait once more then treat as soft success only
            // if DOM is also clear (avoid false ok that leaves Recents piles).
            await sleep(800);
            if (await verifyDeleted(id, { polls: 3 })) {
              return { ok: true, via: "api-patch-delayed", status: patch.status };
            }
            return { ok: false, error: "api-ok-still-listed", status: patch.status };
          }

          const del = await fetchWithTimeout(
            `${origin}/backend-api/conversation/${id}`,
            {
              method: "DELETE",
              credentials: "include",
              headers
            },
            30000
          );
          if (del.ok || del.status === 204 || del.status === 404) {
            if (await verifyDeleted(id, { polls: 5 })) {
              return { ok: true, via: "api-delete", status: del.status };
            }
            return { ok: false, error: "api-delete-still-listed", status: del.status };
          }
          if (await verifyDeleted(id, { polls: 2 })) {
            return { ok: true, via: "already-gone-after-api", status: del.status || patch.status };
          }
          return {
            ok: false,
            error: `api-status-patch-${patch.status}-del-${del.status}`,
            status: del.status || patch.status
          };
        } catch (err) {
          if (await verifyDeleted(id, { polls: 2 })) {
            return { ok: true, via: "already-gone-on-error" };
          }
          return { ok: false, error: String(err?.message || err || "api-failed") };
        }
      };

      const chatgptDeleteViaUi = async (id) => {
        // Never UI-delete a chat that is already gone — that produces the red
        // "Failed to delete chat… Conversation has been deleted" banner and stalls.
        if (id && (await verifyDeleted(id, { polls: 1 }))) {
          return { ok: true, via: "already-gone" };
        }
        if (id && !sidebarLink(id)) {
          // No row to click; wait for API list to confirm rather than opening wrong menus.
          if (await verifyDeleted(id, { polls: 3 })) {
            return { ok: true, via: "no-sidebar-row" };
          }
          return { ok: false, error: "no-sidebar-row-still-listed" };
        }
        let opened = false;
        if (id) {
          const link = sidebarLink(id);
          if (link instanceof HTMLElement) {
            link.scrollIntoView({ block: "nearest" });
            link.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
            link.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
            link.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
            await sleep(350);
            const row =
              link.closest('[data-testid*="history"]') ||
              link.closest("[data-testid]") ||
              link.closest("li") ||
              link.closest("div.group") ||
              link.closest("div[class*='group']") ||
              link.parentElement;
            const optionsBtn =
              row?.querySelector('button[data-testid="history-item-options"]') ||
              row?.querySelector('button[aria-label*="Open conversation options" i]') ||
              row?.querySelector('button[aria-label*="Conversation options" i]') ||
              row?.querySelector('button[aria-label*="Options" i]') ||
              row?.querySelector('button[aria-label*="More" i]') ||
              [...(row?.querySelectorAll("button") || [])].find((b) =>
                /options|more|menu/i.test(
                  `${b.getAttribute("aria-label") || ""} ${b.getAttribute("data-testid") || ""}`
                )
              ) ||
              row?.querySelector("button");
            if (optionsBtn instanceof HTMLElement) {
              firePointerClick(optionsBtn);
              opened = true;
              await sleep(500);
            }
          }
        }
        if (!opened) {
          for (const selector of [
            'button[data-testid="conversation-options-button"]',
            'button[aria-label*="Open conversation options" i]',
            'button[aria-label*="Conversation options" i]',
            'button[aria-label*="More actions" i]',
            'button[aria-label*="More options" i]',
            'button[data-testid="history-item-options"]'
          ]) {
            const btn = document.querySelector(selector);
            if (btn instanceof HTMLElement && btn.offsetParent !== null) {
              firePointerClick(btn);
              opened = true;
              await sleep(500);
              break;
            }
          }
        }
        const clickedDelete =
          clickMatching(/delete chat|delete conversation|^delete$/i) || clickMatching(/delete/i);
        if (!clickedDelete) {
          if (await verifyDeleted(id, { polls: 2 })) return { ok: true, via: "already-gone" };
          const hasMessages =
            document.querySelectorAll(
              '[data-message-author-role], [data-response-body], [data-user-message-bubble], [data-testid*="conversation-turn"]'
            ).length > 0;
          if (!id && !hasMessages) return { ok: true, via: "already-blank" };
          return { ok: false, error: "no-delete-menu" };
        }
        await sleep(550);
        const dialog =
          document.querySelector('[role="alertdialog"]') ||
          document.querySelector('[role="dialog"]') ||
          document.querySelector('[data-testid*="modal"]');
        if (dialog) {
          clickMatching(/delete chat|^delete$/i, dialog) ||
            clickMatching(/confirm|yes,?\s*delete/i, dialog);
        } else {
          clickMatching(/^delete$/i) ||
            clickMatching(/delete chat|confirm|yes,?\s*delete/i) ||
            clickMatching(/^confirm$/i);
        }
        // Poll until row gone or timeout — do not report ok while spinner/row remains.
        for (let i = 0; i < 8; i += 1) {
          await sleep(400 + i * 150);
          if (await verifyDeleted(id, { polls: 1 })) {
            dropSidebarRow(id);
            return { ok: true, via: "ui" };
          }
          if (pageSaysAlreadyDeleted() && !sidebarLink(id)) {
            return { ok: true, via: "ui-or-already-gone" };
          }
        }
        const stillThere = id ? Boolean(sidebarLink(id)) : true;
        return {
          ok: false,
          error: stillThere && id ? "still-in-sidebar" : "ui-unconfirmed"
        };
      };

      if (convId) {
        if (await verifyDeleted(convId, { polls: 1 })) {
          return { ok: true, via: "already-gone", chatId: convId };
        }
        let lastErr = "";
        // Prefer API; UI only when still listed after API failure.
        for (let attempt = 0; attempt < 2; attempt += 1) {
          if (attempt > 0) await sleep(600 * attempt);
          const api = await chatgptDeleteViaApi(convId);
          if (api.ok) {
            return { ok: true, via: api.via || "api", chatId: convId, attempt: attempt + 1 };
          }
          lastErr = api.error || lastErr;
          if (await verifyDeleted(convId, { polls: 2 })) {
            return { ok: true, via: "already-gone-after-api-fail", chatId: convId };
          }
          // Skip UI when API said ok-but-still-listed and we're still hydrating —
          // retry API on next attempt first.
          if (api.error === "api-ok-still-listed" && attempt === 0) {
            continue;
          }
          if (!sidebarLink(convId)) {
            // No DOM target — another API wait, then fail if still listed.
            if (await verifyDeleted(convId, { polls: 4 })) {
              return { ok: true, via: "already-gone-no-row", chatId: convId };
            }
            lastErr = lastErr || "listed-no-sidebar-row";
            continue;
          }
          const ui = await chatgptDeleteViaUi(convId);
          if (ui.ok) return { ok: true, via: ui.via || "ui", chatId: convId, attempt: attempt + 1 };
          lastErr = ui.error || api.error || lastErr;
          if (await verifyDeleted(convId, { polls: 2 })) {
            return { ok: true, via: "already-gone", chatId: convId };
          }
        }
        return {
          ok: false,
          via: "failed",
          chatId: convId,
          error: lastErr || "chatgpt-delete-failed"
        };
      }

      const pageLooksLikeBlankNewChat = () => {
        const hasMessages =
          document.querySelectorAll(
            '[data-message-author-role], [data-response-body], [data-user-message-bubble], [data-testid*="conversation-turn"]'
          ).length > 0;
        if (hasMessages) return false;
        const path = String(location.pathname || "");
        const t = String(document.body?.innerText || "").slice(0, 6000);
        return (
          path === "/" ||
          /^\/(new|g\/[^/]*)\/?$/i.test(path) ||
          /ready when you are/i.test(t)
        );
      };

      if (pageSaysAlreadyDeleted() || pageLooksLikeBlankNewChat()) {
        return { ok: true, via: "already-blank", chatId: "" };
      }
      const uiOnly = await chatgptDeleteViaUi("");
      return {
        ok: Boolean(uiOnly.ok),
        via: uiOnly.ok ? uiOnly.via || "ui" : "failed",
        chatId: "",
        error: uiOnly.error || "missing-chat-id"
      };
    }
  });

  const detail = results?.[0]?.result || { ok: false };
  if (!detail?.ok) {
    // Do not open another chat when delete failed — that is how Recents pile up.
    throw new Error(
      `${label} chat cleanup did not confirm${detail?.error ? ` (${detail.error})` : ""}.`
    );
  }

  // Single-id path (skipExtras): caller handles blank shell + storage.
  if (!skipExtras) {
    // Delete any twin / leftover ids recorded for this job (same batch row).
    try {
      const stored = await chrome.storage.local.get(["last_ai_chat_ids"]);
      const extras = (Array.isArray(stored.last_ai_chat_ids) ? stored.last_ai_chat_ids : [])
        .map((id) => String(id || "").trim())
        .filter((id) => id && id !== targetChatId && id !== String(detail.chatId || "").trim());
      for (const extraId of extras) {
        try {
          await deleteCurrentAiConversation(tabId, {
            chatId: extraId,
            skipExtras: true,
            leaveBlank: false
          });
        } catch (err) {
          globalThis.__bbSwallow?.(err);
          /* keep cleaning others */
        }
      }
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }

    // One blank shell for the next job — skip when already blank (avoids twin empties).
    if (leaveBlank) {
      try {
        await ensureFreshChat(tabId, provider);
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        // ignore
      }
    }
    try {
      await chrome.storage.local.remove(["last_ai_chat_id", "last_ai_provider", "last_ai_chat_ids"]);
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      // ignore
    }
    await setStatus(`Removed finished ${label} chat (${detail.via || "ok"}).`);
  }
  return detail;
}

/**
 * Open the job page, read inactive / already-applied, then close the tab.
 * Safe to run beside AI chat cleanup — it uses its own background tab.
 */
async function probeJobLinkInactiveAndClose(url) {
  let probe = null;
  try {
    probe = await probeJobLinkInactive(url);
    return probe;
  } finally {
    // The tab of a bot check stays: the batch keeps one per site for the user (site-check.js).
    if (probe?.tabId && !probe.siteBlocked) await closeApplyTab(probe.tabId).catch(() => false);
  }
}

function siteBlockedError(jdLink, tabId) {
  const err = new Error(`${siteHost(jdLink)} shows a bot check. Pass it in its tab, then try again.`);
  err.siteBlocked = { host: siteHost(jdLink), tabId };
  return err;
}

/** An unused check of the next job: its bot-check tab, if any, is not needed. */
function dropProbe(promise) {
  void promise
    .then((p) => (p?.siteBlocked && p.tabId ? closeApplyTab(p.tabId) : false))
    .catch(() => {});
}

function discardInflightInactiveProbe() {
  const slot = inflightInactiveProbe;
  inflightInactiveProbe = null;
  if (slot?.promise) dropProbe(slot.promise);
}

function takeInflightInactiveProbe(jobMeta = {}) {
  const slot = inflightInactiveProbe;
  if (!slot?.promise) return null;
  const sameRow = jobMeta.csvRow != null && Number(slot.csvRow) === Number(jobMeta.csvRow);
  const sameLink =
    normalizeJobLink(slot.jdLink || "") === normalizeJobLink(jobMeta.jdLink || "");
  inflightInactiveProbe = null;
  if (!sameRow && !sameLink) {
    dropProbe(slot.promise);
    return null;
  }
  return slot.promise;
}

/**
 * Start the next queued job's inactive check now, so it overlaps chat delete,
 * new-chat open, and the inter-job gap. The result is used only if that same
 * job is generated next — a Dice backlog apply drops it and rechecks later.
 */
async function armInactiveProbeForNextGenerateJob() {
  if (batchControl?.stop) return;
  let queue = [];
  try {
    queue = await getQueue();
  } catch {
    return;
  }
  const eligible = (j) =>
    j &&
    !isJobMarkedInactive(j) &&
    String(j.jdLink || "").trim() &&
    String(j.jdText || "").trim();
  // Probe the row the batch will actually build next (same priority pick as runBatchLoop).
  const picked = pickNextGenerateJob(queue, await getBatchPriorityOrder(), await readBlockedSites());
  const next = picked && eligible(picked) ? picked : null;
  if (!next) {
    discardInflightInactiveProbe();
    return;
  }
  const jdLink = String(next.jdLink || "").trim();
  const same =
    inflightInactiveProbe &&
    Number(inflightInactiveProbe.csvRow) === Number(next.csvRow) &&
    normalizeJobLink(inflightInactiveProbe.jdLink) === normalizeJobLink(jdLink);
  if (same) return;
  discardInflightInactiveProbe();
  const promise = probeJobLinkInactiveAndClose(jdLink);
  void promise.catch(() => {});
  inflightInactiveProbe = { csvRow: next.csvRow, jdLink, promise };
}

/**
 * Delete the finished conversation and leave one blank chat.
 * No-op when cooldown already left a blank composer — a second navigate
 * creates a twin empty "New chat".
 */
/**
 * Start of a batch or Manual Bid: delete previous bot chats, then leave one blank chat.
 * Manual Bid always sends into that new chat — never the conversation already on screen.
 * @param {string} reason
 */
async function resetAiHistoryForNewWorkflow(reason = "workflow") {
  const provider = await getStoredAiProvider();
  const label = aiProviderLabel(provider);
  const tab = await ensureAiTab(provider);
  const tabId = tab?.id;
  if (typeof tabId !== "number") {
    throw new Error(`Open ${label} in a browser tab first.`);
  }
  workflowBlankChatReady = false;
  await recoverChatGptComposerIfBroken(tabId, provider);
  await setStatus(`New ${reason} — clearing previous ${label} chat history…`);
  try {
    await deleteCurrentAiConversation(tabId, {
      chatId: "",
      skipExtras: false,
      leaveBlank: true,
      force: true
    });
  } catch (err) {
    const blank = await isBlankFreshAiChat(tabId, provider).catch(() => false);
    const prior = await aiTabStillOnPriorConversation(tabId, provider).catch(() => true);
    if (blank && !prior) {
      await setStatus(
        `New ${reason} — ${label} chat cleanup skipped (${String(err?.message || err)}). Using the open blank chat.`
      );
    } else {
      throw err;
    }
  }
  if (!(await isBlankFreshAiChat(tabId, provider).catch(() => false))) {
    await ensureFreshChat(tabId, provider);
  }
  if (await aiTabStillOnPriorConversation(tabId, provider)) {
    throw new Error(
      `Could not open a blank ${label} chat for ${reason}. The previous conversation is still open.`
    );
  }
  workflowBlankChatReady = true;
  await setStatus(`New ${reason} — previous ${label} chats cleared. Using a new chat.`);
  return { tabId, blank: true };
}

async function prepareBlankAiChatAlongsideProbe(tabId, provider) {
  try {
    if (await isBlankFreshAiChat(tabId, provider)) return { blank: true, navigated: false };
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* fall through */
  }

  let chatId = "";
  try {
    const stored = await chrome.storage.local.get(["last_ai_chat_id"]);
    chatId = String(stored.last_ai_chat_id || "").trim();
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* ignore */
  }

  const stillOnPrior = await aiTabStillOnPriorConversation(tabId, provider).catch(() => false);
  if (stillOnPrior && (await isDeleteAiChatHistoryEnabled())) {
    try {
      await deleteCurrentAiConversation(tabId, { chatId });
      const blank = await isBlankFreshAiChat(tabId, provider).catch(() => false);
      return { blank, navigated: true };
    } catch (err) {
      await setStatus(
        `Chat cleanup skipped while checking job: ${String(err?.message || err)}`
      );
    }
  }

  try {
    const fresh = await ensureFreshChat(tabId, provider);
    const blank = await isBlankFreshAiChat(tabId, provider).catch(() => false);
    return { blank, navigated: Boolean(fresh?.navigated) };
  } catch {
    return { blank: false, navigated: false };
  }
}

/**
 * Inter-job cooldown: delete the finished AI chat first, then wait out the rest
 * of the configured gap. Keeps cleanup off the critical save/apply path.
 * The next job's inactive check may already be running in another tab.
 */
async function resolveAiTabForCleanup(preferredTabId = null) {
  if (typeof preferredTabId === "number") {
    try {
      const tab = await chrome.tabs.get(preferredTabId);
      if (tab?.id) return tab.id;
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      // tab closed — fall through
    }
  }
  try {
    const provider = await getStoredAiProvider();
    const tab = await getOpenAiTab(provider);
    return tab?.id ?? null;
  } catch {
    return null;
  }
}

async function cooldownBeforeNextJob({
  aiTabId = null,
  aiChatId = "",
  reason = "next job"
} = {}) {
  const gapMs = currentJobGapMs();
  const started = Date.now();
  const tabId = await resolveAiTabForCleanup(aiTabId);
  let chatId = String(aiChatId || "").trim();
  if (!chatId) {
    try {
      const stored = await chrome.storage.local.get(["last_ai_chat_id"]);
      chatId = String(stored.last_ai_chat_id || "").trim();
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      // ignore
    }
  }
  const jobCheckRunning = Boolean(inflightInactiveProbe);
  if (typeof tabId === "number") {
    try {
      if (await isDeleteAiChatHistoryEnabled()) {
        await setStatus(
          jobCheckRunning
            ? "Cooling down — removing finished AI chat while the next job is checked…"
            : "Cooling down — removing finished AI chat…"
        );
      }
      await deleteCurrentAiConversation(tabId, { chatId });
    } catch (err) {
      await setStatus(`Cooling down — chat cleanup skipped: ${String(err?.message || err)}`);
    }
  } else if (chatId) {
    await setStatus("Cooling down — chat cleanup skipped (no AI tab open).");
  }
  const left = Math.max(0, gapMs - (Date.now() - started));
  if (left <= 0) return;
  await setStatus(
    jobCheckRunning
      ? `Cooling down ${Math.round(left / 1000)}s before ${reason} (job check running)…`
      : `Cooling down ${Math.round(left / 1000)}s before ${reason}…`
  );
  const end = Date.now() + left;
  while (Date.now() < end) {
    if (batchControl?.stop) break;
    await chrome.storage.local.set({ generation_heartbeat: Date.now() }).catch(() => {});
    await sleep(Math.min(5000, Math.max(0, end - Date.now())));
  }
}

async function ensureChatGptDomHarvest(tabId) {
  try {
    const check = await chrome.scripting.executeScript({
      target: { tabId },
      func: () =>
        typeof globalThis.__brightstarDomHarvest?.readNewestAssistantTurn === "function"
    });
    if (check?.[0]?.result) return;
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["chatgpt-dom-harvest.js"]
    });
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    // Tab may not be ready; the poller still reads assistant turns.
  }
}

async function chatgptPollState(tabId, { harvestJson = false } = {}) {
  await ensureChatGptDomHarvest(tabId);
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    args: [Boolean(harvestJson)],
    func: async (shouldHarvestJson) => {
      let panel = { text: "", scrolled: false, incomplete: false };

      const isGenerating = () => {
        const stopBtn =
          document.querySelector("button[data-testid='stop-button']") ||
          document.querySelector("button[aria-label='Stop streaming']") ||
          document.querySelector("button[aria-label='Stop generating']") ||
          document.querySelector('[data-is-streaming="true"]');
        if (stopBtn && (stopBtn.offsetParent !== null || stopBtn.getAttribute?.("data-is-streaming") === "true")) {
          return true;
        }
        return false;
      };

      const scorePayload = (text) => {
        const t = String(text || "");
        let score = t.length;
        if (t.includes('"experience"')) score += 100000;
        if (t.includes('"name"')) score += 50000;
        if (t.includes('"profile"')) score += 25000;
        if (t.includes('"skills"')) score += 15000;
        if (t.includes('"certifications"')) score += 10000;
        if (/^\s*\{/.test(t) && t.includes("}")) score += 20000;
        return score;
      };

      const collectTextCandidates = () => {
        const out = [];
        const seen = new Set();
        const push = (t, maxLen = 500000) => {
          let text = String(t || "")
            .replace(/\uFEFF/g, "")
            .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
            .replace(/[\u2018\u2019]/g, "'")
            .replace(/\u00A0/g, " ")
            .trim();
          if (text.length > maxLen) text = text.slice(0, maxLen);
          if (text.length < 40) return;
          const fp = `${text.length}:${text.slice(0, 60)}:${text.slice(-30)}`;
          if (seen.has(fp)) return;
          seen.add(fp);
          out.push(text);
        };

        // Deep scan: last 20 assistant turns (retries push good JSON out of last-3).
        // Includes ChatGPT + Claude message roots.
        const harvestApi = globalThis.__brightstarDomHarvest;
        if (harvestApi?.collectAssistantTexts) {
          try {
            for (const t of harvestApi.collectAssistantTexts(document)) push(t);
          } catch (err) {
            globalThis.__bbSwallow?.(err);
            /* turn finder is best-effort */
          }
        }

        const blocks = document.querySelectorAll(
          "[data-message-author-role='assistant'], [data-response-body], [data-message-author-role=assistant], [data-message-role='assistant'], [data-message-role=assistant], [data-turn='assistant'], section[data-turn='assistant'], [data-testid='assistant-message'], [data-testid='assistant'], [data-is-streaming], [class*='assistant-message'], [class*='font-claude-message']"
        );
        if (blocks.length) {
          const start = Math.max(0, blocks.length - 20);
          for (let bi = start; bi < blocks.length; bi += 1) {
            const block = blocks[bi];
            for (const el of block.querySelectorAll(
              "pre code, pre, code, [class*='language-json'], [class*='markdown'], [class*='prose'], [class*='code'], [class*='artifact'], [data-message-content], .cm-content"
            )) {
              push(el.innerText || el.textContent || "");
            }
            push(block.innerText || block.textContent || "");
          }
        }

        // Page-wide JSON code blocks
        for (const el of document.querySelectorAll(
          "main pre, main pre code, [class*='language-json'], [class*='artifact'] pre, [class*='Artifact'] pre, [data-testid*='code'] pre, .monaco-editor .view-lines, .cm-content"
        )) {
          const t = el.innerText || el.textContent || "";
          if (t.includes('"experience"') || t.includes('"name"')) push(t);
        }
        if (panel?.text) push(panel.text);
        return out;
      };

      // Assistant text first. Scroll the canvas only when that text is still a fragment.
      if (shouldHarvestJson && globalThis.__brightstarDomHarvest?.collectFullResumeDomText) {
        const preview = collectTextCandidates();
        const assistantReady = preview.some(
          (t) =>
            globalThis.__brightstarDomHarvest.domTextLooksIncomplete &&
            !globalThis.__brightstarDomHarvest.domTextLooksIncomplete(t)
        );
        if (!assistantReady) {
          try {
            const read = await globalThis.__brightstarDomHarvest.collectFullResumeDomText();
            if (read && typeof read === "object") panel = read;
          } catch (err) {
            globalThis.__bbSwallow?.(err);
            // canvas read is best-effort
          }
        }
      }

      const extractBalancedObjects = (str) => {
        const objects = [];
        // Cap work — huge ChatGPT transcripts must not freeze the poller.
        const input = String(str || "").slice(0, 400000);
        let depth = 0;
        let startIdx = -1;
        let inString = false;
        let escaped = false;
        for (let i = 0; i < input.length; i += 1) {
          const ch = input[i];
          if (inString) {
            if (escaped) escaped = false;
            else if (ch === "\\") escaped = true;
            else if (ch === '"') inString = false;
            continue;
          }
          if (ch === '"') {
            inString = true;
            continue;
          }
          if (ch === "{") {
            if (depth === 0) startIdx = i;
            depth += 1;
          } else if (ch === "}") {
            if (depth > 0) {
              depth -= 1;
              if (depth === 0 && startIdx >= 0) {
                objects.push(input.slice(startIdx, i + 1));
                startIdx = -1;
                // Enough candidates — stop early
                if (objects.length >= 8) break;
              }
            }
          }
        }
        return objects;
      };

      const normalizeCandidate = (text) => {
        let t = String(text || "")
          .replace(/^\uFEFF/, "")
          .replace(/[\u201C\u201D]/g, '"')
          .replace(/[\u2018\u2019]/g, "'")
          .replace(/\u00A0/g, " ")
          .trim();
        if (/^```/m.test(t)) {
          t = t.replace(/^```(?:json|JSON)?\s*\r?\n?/, "").replace(/\r?\n?```\s*$/, "").trim();
        }
        t = t.replace(/^(json|JSON)\s*\r?\n/, "");
        if (/\]\(/.test(t)) t = t.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
        // Escape literal newlines/tabs inside JSON strings (DOM/ChatGPT common).
        {
          let out = "";
          let inString = false;
          let escaped = false;
          for (let i = 0; i < t.length; i += 1) {
            const ch = t[i];
            const code = ch.charCodeAt(0);
            if (inString) {
              if (escaped) {
                out += ch;
                escaped = false;
                continue;
              }
              if (ch === "\\") {
                out += ch;
                escaped = true;
                continue;
              }
              if (ch === '"') {
                out += ch;
                inString = false;
                continue;
              }
              if (ch === "\n") {
                out += "\\n";
                continue;
              }
              if (ch === "\r") {
                out += "\\r";
                continue;
              }
              if (ch === "\t") {
                out += "\\t";
                continue;
              }
              if (code < 32) {
                out += `\\u${code.toString(16).padStart(4, "0")}`;
                continue;
              }
              out += ch;
              continue;
            }
            if (ch === '"') inString = true;
            out += ch;
          }
          t = out;
        }
        return t;
      };

      const closeTruncated = (text) => {
        let str = String(text || "");
        const brace = str.indexOf("{");
        if (brace < 0) return null;
        str = str.slice(brace);
        const scan = (input) => {
          const stack = [];
          let inString = false;
          let escaped = false;
          for (let i = 0; i < input.length; i += 1) {
            const ch = input[i];
            if (inString) {
              if (escaped) escaped = false;
              else if (ch === "\\") escaped = true;
              else if (ch === '"') inString = false;
              continue;
            }
            if (ch === '"') inString = true;
            else if (ch === "{" || ch === "[") stack.push(ch);
            else if (ch === "}" || ch === "]") {
              if (stack.length) stack.pop();
            }
          }
          return { stack, inString };
        };
        let { stack, inString } = scan(str);
        if (!stack.length && !inString) return null;
        if (inString) {
          let bs = 0;
          for (let i = str.length - 1; i >= 0 && str[i] === "\\"; i -= 1) bs += 1;
          if (bs % 2 === 1) str += "\\";
          str += '"';
        }
        let repaired = str.replace(/\s+$/, "");
        for (let pass = 0; pass < 4; pass += 1) {
          const before = repaired;
          repaired = repaired.replace(/,\s*$/, "");
          repaired = repaired
            .replace(/,\s*"[^"\\]*(?:\\.[^"\\]*)*"\s*:\s*$/, "")
            .replace(/\{\s*"[^"\\]*(?:\\.[^"\\]*)*"\s*:\s*$/, "{")
            .replace(/:\s*$/, "");
          const top = scan(repaired).stack;
          if (top[top.length - 1] === "{") {
            repaired = repaired.replace(/,\s*"[^"\\]*(?:\\.[^"\\]*)*"\s*$/, "");
          }
          repaired = repaired.replace(/,\s*$/, "");
          if (repaired === before) break;
        }
        ({ stack, inString } = scan(repaired));
        if (inString) {
          repaired += '"';
          repaired = repaired.replace(/,\s*$/, "");
          ({ stack } = scan(repaired));
        }
        repaired = repaired.replace(/,\s*$/, "");
        ({ stack } = scan(repaired));
        for (let i = stack.length - 1; i >= 0; i -= 1) {
          repaired += stack[i] === "{" ? "}" : "]";
        }
        return repaired;
      };

      const scoreObj = (obj) => {
        if (!obj || typeof obj !== "object" || Array.isArray(obj)) return -1;
        const jobs = Array.isArray(obj.experience) ? obj.experience.length : 0;
        const certs = Array.isArray(obj.certifications) ? obj.certifications.length : 0;
        const skills = Array.isArray(obj.skills) ? obj.skills.length : 0;
        const bullets = Array.isArray(obj.experience)
          ? obj.experience.reduce(
              (n, j) => n + (Array.isArray(j?.bullets) ? j.bullets.length : 0),
              0
            )
          : 0;
        const profileLen = String(obj.profile || "").length;
        if (!obj.name && jobs < 1) return -1;
        return (
          jobs * 10000 +
          bullets * 50 +
          certs * 20 +
          skills * 10 +
          profileLen +
          (obj.name ? 500 : 0)
        );
      };

      /** Parse every {...} in text and return the richest resume-shaped object. */
      const parseBestObject = (raw) => {
        const normalized = normalizeCandidate(raw);
        let best = null;
        let bestScore = -1;
        const looseFix = (s) => {
          let t = String(s || "");
          for (let i = 0; i < 8; i += 1) {
            const n = t.replace(/,\s*([}\]])/g, "$1");
            if (n === t) break;
            t = n;
          }
          return t;
        };
        const tryParse = (s) => {
          try {
            return JSON.parse(s);
          } catch {
            try {
              return JSON.parse(looseFix(s));
            } catch {
              return null;
            }
          }
        };
        const consider = (obj) => {
          if (!obj || typeof obj !== "object") return;
          const s = scoreObj(obj);
          if (s > bestScore) {
            best = obj;
            bestScore = s;
          }
        };
        for (const slice of extractBalancedObjects(normalized)) {
          consider(tryParse(slice));
        }
        {
          const start = normalized.indexOf("{");
          const end = normalized.lastIndexOf("}");
          if (start >= 0 && end > start) consider(tryParse(normalized.slice(start, end + 1)));
        }
        if (!best || bestScore < 10000) {
          const closed = closeTruncated(normalized);
          if (closed) consider(tryParse(closed));
        }
        return best;
      };

      const harvestBestJsonText = () => {
        let best = "";
        let bestScore = -1;
        for (const candidate of collectTextCandidates()) {
          if (candidate.includes('"name"') && candidate.includes('"experience"')) {
            const directScore = scorePayload(candidate);
            if (directScore > bestScore) {
              best = candidate;
              bestScore = directScore;
            }
          }
          for (const obj of extractBalancedObjects(normalizeCandidate(candidate))) {
            if (!obj.includes('"name"')) continue;
            if (!(obj.includes('"experience"') || obj.includes('"profile"'))) continue;
            const s = scorePayload(obj);
            if (s > bestScore) {
              best = obj;
              bestScore = s;
            }
          }
        }
        return best;
      };

      const readAssistantBlock = (block) => {
        if (!block) return "";
        const candidates = [];
        for (const pre of block.querySelectorAll("pre")) {
          const text = (pre.innerText || pre.textContent || "").trim();
          if (text) candidates.push(text);
        }
        for (const code of block.querySelectorAll("pre code, code")) {
          const text = (code.innerText || code.textContent || "").trim();
          if (text && text.length > 40) candidates.push(text);
        }
        for (const el of block.querySelectorAll("[class*='code'], [class*='Code'], [data-message-content]")) {
          const text = (el.innerText || el.textContent || "").trim();
          if (text.includes('"experience"') || (text.startsWith("{") && text.includes('"name"'))) {
            candidates.push(text);
          }
        }
        if (candidates.length) {
          candidates.sort((a, b) => scorePayload(b) - scorePayload(a));
          return candidates[0];
        }
        return (block.innerText || block.textContent || "").trim();
      };

      const blocks = Array.from(
        document.querySelectorAll(
          [
            "[data-message-author-role='assistant'], [data-response-body]",
            "[data-message-role='assistant']",
            "[data-turn='assistant']",
            "section[data-turn='assistant']",
            '[data-testid="assistant-message"]',
            '[data-testid="assistant"]',
            '[data-is-streaming]',
            '[class*="assistant-message"]',
            '[class*="font-claude-message"]'
          ].join(", ")
        )
      );
      let latest = "";
      if (blocks.length) {
        if (shouldHarvestJson) {
          // Resume mode: score many assistant blocks — retries push the good JSON out of last-3.
          const start = Math.max(0, blocks.length - 20);
          for (let bi = start; bi < blocks.length; bi += 1) {
            const text = readAssistantBlock(blocks[bi]);
            if (scorePayload(text) > scorePayload(latest)) latest = text;
          }
        } else {
          // Cover-letter mode: newest assistant message root. A nested
          // [data-is-streaming] node is often last in document order and is not the letter.
          const roots = blocks.filter((el) => {
            if (el.matches?.("[data-is-streaming], button")) return false;
            return !blocks.some((other) => other !== el && other.contains(el));
          });
          const turnNodes = Array.from(
            document.querySelectorAll('[data-testid^="conversation-turn"]')
          ).filter(
            (turn) =>
              !turn.querySelector(
                "[data-message-author-role='user'], [data-user-message-bubble], [data-turn='user'], [data-testid*='user-message']"
              )
          );
          const pool = roots.length ? roots : turnNodes;
          const message = pool[pool.length - 1] || null;
          if (message) {
            const widgetBoxes = message.querySelectorAll(
              "[data-client-defined-widget] [role='textbox']"
            );
            const source = widgetBoxes.length ? widgetBoxes[widgetBoxes.length - 1] : message;
            const clone = source.cloneNode(true);
            clone.querySelectorAll("pre, code, button, [data-is-streaming]").forEach((node) => {
              node.remove();
            });
            // A detached clone has no layout: innerText would glue paragraphs together.
            clone.querySelectorAll("br").forEach((node) => node.replaceWith("\n"));
            clone.querySelectorAll("p, li, h1, h2, h3, h4, h5, h6, div").forEach((node) => {
              node.append(node.tagName === "P" ? "\n\n" : "\n");
            });
            latest = String(clone.textContent || "")
              .replace(/\n{3,}/g, "\n\n")
              .trim();
          }
        }
      }
      if (shouldHarvestJson) {
        const harvested = harvestBestJsonText();
        if (scorePayload(harvested) > scorePayload(latest)) {
          latest = harvested;
        }
      } else if (globalThis.__brightstarDomHarvest?.readNewestAssistantProse) {
        const prose = String(
          globalThis.__brightstarDomHarvest.readNewestAssistantProse(document) || ""
        ).trim();
        if (prose) latest = prose;
      }

      // Parse on-page so background gets a structured object (avoids huge-string IPC issues).
      // ALWAYS keep the raw `latest` text — never replace it with a partial parse.
      // A schema stub can parse first while the full resume JSON is still in the reply.
      let resumeData = null;
      if (shouldHarvestJson && latest) {
        let bestObj = null;
        let bestObjScore = -1;
        for (const raw of [latest, ...collectTextCandidates()].filter(Boolean)) {
          const obj = parseBestObject(raw);
          if (!obj) continue;
          const s = scoreObj(obj);
          if (s > bestObjScore) {
            bestObj = obj;
            bestObjScore = s;
          }
        }
        resumeData = bestObj;
      }

      // Large tailored resumes are ~15–30KB JSON. Shipping 200KB of raw page
      // text + the object through executeScript routinely times out the poller —
      // which is exactly when the user can SEE the JSON but files never generate.
      // Persist into extension storage HERE so recognition survives return timeouts.
      const recognizedWell =
        resumeData &&
        Array.isArray(resumeData.experience) &&
        resumeData.experience.length >= 1 &&
        scoreObj(resumeData) >= 15000;

      if (recognizedWell && resumeData) {
        try {
          const jobs = resumeData.experience.length;
          const bullets = Array.isArray(resumeData.experience)
            ? resumeData.experience.reduce(
                (n, j) => n + (Array.isArray(j?.bullets) ? j.bullets.length : 0),
                0
              )
            : 0;
          const profile = String(resumeData.profile || "").trim();
          const skills = Array.isArray(resumeData.skills) ? resumeData.skills.length : 0;
          const certs = Array.isArray(resumeData.certifications)
            ? resumeData.certifications.length
            : 0;
          const edu = Array.isArray(resumeData.education) ? resumeData.education.length : 0;
          const looksComplete =
            Boolean(String(resumeData.name || "").trim()) &&
            bullets >= 4 &&
            (profile.length >= 40 ||
              (Array.isArray(resumeData.technicalSummary) &&
                resumeData.technicalSummary.filter(Boolean).length >= 3)) &&
            (skills >= 1 ||
              certs >= 1 ||
              edu >= 1 ||
              (jobs >= 3 && bullets >= 8 && profile.length >= 60) ||
              (jobs >= 2 && bullets >= 10));
          const payload = {
            chatgpt_harvested_resume: resumeData,
            chatgpt_harvested_at: Date.now(),
            chatgpt_harvested_jobs: jobs,
            chatgpt_json_ready: Boolean(looksComplete),
            chatgpt_json_ready_at: looksComplete ? Date.now() : 0
          };
          if (typeof chrome !== "undefined" && chrome.storage?.local?.set) {
            chrome.storage.local.set(payload);
          }
        } catch (err) {
          globalThis.__bbSwallow?.(err);
          // storage may be temporarily unavailable
        }
      }

      // When recognizedWell, do NOT blank latest to "" — that left background
      // holding a mid-stream truncated lastText while the full JSON was on screen.
      // Prefer a compact serialized object (or a short slice) for IPC.
      let latestOut = String(latest || "").slice(0, 120000);
      if (recognizedWell && resumeData) {
        try {
          latestOut = JSON.stringify(resumeData);
        } catch {
          latestOut = latestOut.slice(0, 8000);
        }
      }

      return {
        blockCount: blocks.length,
        latest: latestOut,
        resumeData: resumeData || null,
        jobCount: Array.isArray(resumeData?.experience) ? resumeData.experience.length : 0,
        generating: isGenerating(),
        harvestedJson: shouldHarvestJson,
        recognizedWell: Boolean(recognizedWell),
        panelScrolled: Boolean(panel.scrolled),
        panelIncomplete: Boolean(panel.incomplete)
      };
    }
  });

  if (!results?.length) throw new Error("No response from content script.");
  if (results[0].result === undefined && results[0].error) {
    throw new Error(String(results[0].error.message || results[0].error));
  }
  const polled = results[0].result || { blockCount: 0, latest: "", resumeData: null, generating: false };
  if (!harvestJson) {
    const prose = await readLatestAssistantPlainText(tabId);
    if (prose) polled.latest = prose;
  }
  return polled;
}

async function pageShowsResumeMarkers(tabId) {
  if (typeof tabId !== "number") return false;
  await ensureChatGptDomHarvest(tabId);
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => Boolean(globalThis.__brightstarDomHarvest?.pageHasResumeMarkers?.(document))
    });
    return Boolean(results?.[0]?.result);
  } catch {
    return false;
  }
}

async function automateChatGpt(tabId, prompt, options = {}) {
  const provider = options.provider
    ? normalizeAiProvider(options.provider)
    : await getStoredAiProvider();
  const providerLabel = options.providerLabel || aiProviderLabel(provider);
  const startNewChat = options.newChat !== false;
  const label = options.statusLabel || `Waiting for ${providerLabel} response...`;
  const expectResumeJson = Boolean(options.expectResumeJson);
  const replyKind = options.replyKind === "answer" ? "answer" : "letter";
  const rememberGlobalChat = options.rememberGlobalChat !== false;

  const { blocksBefore, latestBefore } = await aiSendPrompt(tabId, prompt, startNewChat, {
    provider,
    freshChatUrl: options.freshChatUrl || "",
    rememberGlobalChat
  });

  // Capture /c/<id> after send so mid-poll failures (rate limit, timeout) and
  // twin empty shells can still be deleted during inter-job cooldown.
  // Codex Q&A opts out so it does not replace the resume chat id.
  let activeChatId = "";
  if (rememberGlobalChat) {
    activeChatId = await rememberAiChatFromTab(tabId, provider).catch(() => "");
    // Drop leftover empty "New chat" Recents stubs from / navigation (twin issue).
    if (startNewChat || activeChatId) {
      await dismissEmptyNewChatStubs(tabId, provider, { keepChatId: activeChatId }).catch(() => 0);
    }
  }

  // Active polling budget (rate-limit cooldowns do NOT count against this).
  const timeoutMs = expectResumeJson ? 12 * 60 * 1000 : 4 * 60 * 1000;
  // Consecutive no-growth polls (≈1s each) after streaming stops before we give
  // up on the current answer and let the caller re-prompt.
  const SETTLE_HITS = 4;
  /** Extra pause after stream ends so the full JSON finishes painting into the
   * DOM before we harvest — guards against grabbing a truncated mid-stream tail. */
  const POST_STREAM_DELAY_MS = 2500;
  const start = Date.now();
  let pausedMs = 0;
  let lastText = "";
  let sawGeneration = false;
  let stableHits = 0;
  let lastLen = 0;
  let lastJobCount = 0;
  let postStreamDelayDone = false;
  let qaStableText = "";
  let qaStableHits = 0;
  /** Cover-letter / Q&A: how many times we re-clicked Send on a stuck composer. */
  let stuckSendNudges = 0;
  /** Cover letter: one extra Send click before "never started a reply", even after 3 nudges. */
  let finalRescueDone = false;
  let sendFailExtraSec = 0;
  let lastCoverFocusSec = 0;
  const pollHarvest = () => chatgptPollState(tabId, { harvestJson: expectResumeJson });

  function freshQaAnswer(text) {
    return extractFreshCustomQaAnswer(text, { prompt, previous: latestBefore });
  }

  /** Latest assistant text of the last Q&A read, and how long it has been a provider notice. */
  let qaLatestRaw = "";
  let qaNoticeHits = 0;
  let buildNoticeHits = 0;
  // A notice that was already the last turn before Send gets more time: the new reply may
  // just not have started yet.
  const QA_NOTICE_HITS = extractAiServiceNotice(latestBefore) ? 20 : 6;

  async function readSettledQaAnswer() {
    const plain = await readLatestAssistantAnswer(tabId);
    qaLatestRaw = String(plain || lastText || "");
    return freshQaAnswer(plain) || freshQaAnswer(lastText);
  }

  function noteQaAnswer(answerNow, generating) {
    if (!answerNow) {
      if (generating) qaStableHits = 0;
      return "";
    }
    if (answerNow === qaStableText) qaStableHits += 1;
    else {
      qaStableText = answerNow;
      qaStableHits = 1;
    }
    if (qaStableHits >= 2 && !generating) return answerNow;
    if (qaStableHits >= 3) return answerNow;
    return "";
  }

  // A leftover batch Skip/Stop flag must not abort a panel Custom Q&A ask.
  // An explicit Skip during this wait still aborts, after one harvest attempt.
  if (replyKind === "answer" && !expectResumeJson && !isRunning && batchControl.skipCurrent) {
    batchControl.skipCurrent = false;
  }

  // Ignore any previous job's harvested JSON / ready flag.
  if (expectResumeJson) {
    await chrome.storage.local
      .set({
        chatgpt_harvested_resume: null,
        chatgpt_harvested_at: 0,
        chatgpt_harvested_jobs: 0,
        chatgpt_json_ready: false,
        chatgpt_json_ready_at: 0
      })
      .catch(() => {});
  }

  while (Date.now() - start - pausedMs < timeoutMs) {
    await sleep(1000);
    await chrome.storage.local.set({ generation_heartbeat: Date.now() }).catch(() => {});

    if (batchControl.skipCurrent) {
      if (replyKind === "answer" && !expectResumeJson) {
        const rescued = await readSettledQaAnswer();
        if (rescued) return rescued;
      }
      throw new Error("__SKIP__");
    }

    // Mid-reply rate-limit / capacity banner: cool down, then keep polling for JSON.
    if (provider === AI_PROVIDERS.CHATGPT) {
      try {
        const rate = await detectChatGptRateLimit(tabId);
        if (rate.limited) {
          const pauseStart = Date.now();
          await waitOutChatGptRateLimit(tabId);
          pausedMs += Date.now() - pauseStart;
          continue;
        }
      } catch (rateErr) {
        if (String(rateErr?.message || rateErr) === "__SKIP__") throw rateErr;
        if (String(rateErr?.message || rateErr) === "__RATE_LIMIT_PAUSE__") throw rateErr;
        // ignore transient detection errors
      }
    } else if (provider === AI_PROVIDERS.CLAUDE) {
      try {
        const cap = await detectClaudeCapacityLimit(tabId);
        if (cap.limited) {
          const pauseStart = Date.now();
          await waitOutClaudeCapacityLimit(tabId);
          pausedMs += Date.now() - pauseStart;
          continue;
        }
      } catch (capErr) {
        if (String(capErr?.message || capErr) === "__SKIP__") throw capErr;
        if (String(capErr?.message || capErr) === "__RATE_LIMIT_PAUSE__") throw capErr;
      }
    }

    // A model-picker / history banner means the session is stuck. Refresh once
    // here; if it is still broken, let the batch retry without sitting out the
    // full reply timeout. Do not reload after a reply has already started.
    if (provider === AI_PROVIDERS.CHATGPT && !sawGeneration) {
      const health = await readChatGptPageHealth(tabId);
      if (health.modelsFailed || health.historyFailed) {
        await recoverChatGptComposerIfBroken(tabId, provider);
        const again = await readChatGptPageHealth(tabId);
        if (again.modelsFailed || again.historyFailed) {
          throw new Error("__GPT_SESSION__:ChatGPT could not load models");
        }
      }
    }

    // Ready flag from content.js = JSON complete on page → generate files now.
    if (expectResumeJson) {
      try {
        const stored = await chrome.storage.local.get([
          "chatgpt_json_ready",
          "chatgpt_json_ready_at",
          "chatgpt_harvested_resume",
          "chatgpt_harvested_at"
        ]);
        const readyAt = Number(stored.chatgpt_json_ready_at || stored.chatgpt_harvested_at || 0);
        const harvested = stored.chatgpt_harvested_resume;
        if (readyAt >= start && (isUsableResumeJson(harvested) || isMinimallySaveableResume(harvested))) {
          lastUsableResumeData = harvested;
          await setStatus(
            `Resume JSON ready flag set (${harvested.experience?.length || 0} jobs). Saving jd.txt + resume + cover letter…`
          );
          return JSON.stringify(harvested);
        }
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        // ignore
      }
    }

    if (expectResumeJson && batchControl.forceProceed && isUsableResumeJson(lastUsableResumeData)) {
      batchControl.forceProceed = false;
      await setStatus(`Force-save: using harvested JSON. Saving…`);
      return JSON.stringify(lastUsableResumeData);
    }

    let state = { latest: "", resumeData: null, generating: false, blockCount: 0, jobCount: 0 };
    try {
      state = await withTimeout(
        pollHarvest(),
        8000,
        `${providerLabel} page poll timed out (harvest too slow).`
      );
    } catch (pollErr) {
      await setStatus(`${label} (poll warning: ${String(pollErr?.message || pollErr)})`);
      // Still allow force-save / storage harvest on next loop — do not block forever.
      continue;
    }
    if (state.generating) {
      sawGeneration = true;
      postStreamDelayDone = false;
    }

    // A finished letter counts even while a stop control is still up, and even
    // when the reply does not start with "Dear". Ignore prose that was already
    // on the page before this send (the resume turn). Do this before the
    // send-fail timeout so a visible letter is not thrown away.
    if (!expectResumeJson && replyKind !== "answer") {
      const letterNow =
        extractCoverLetterText(state.latest) || extractCoverLetterText(lastText);
      const alreadyThere =
        letterNow && String(latestBefore || "").includes(letterNow.slice(0, 80));
      if (letterNow && looksLikeCoverLetterBody(letterNow) && !alreadyThere) return letterNow;
    }

    // Stream just finished → wait for DOM settle, then harvest (user's requested delay).
    if (expectResumeJson && sawGeneration && !state.generating && !postStreamDelayDone) {
      postStreamDelayDone = true;
      await setStatus(`${label} — stream finished, waiting ${POST_STREAM_DELAY_MS / 1000}s for JSON to settle…`);
      const settlePauseStart = Date.now();
      await new Promise((r) => setTimeout(r, POST_STREAM_DELAY_MS));
      pausedMs += Date.now() - settlePauseStart;
      await chrome.storage.local.set({ generation_heartbeat: Date.now() }).catch(() => {});
      const settled = await waitForJsonReadyFlag(tabId, { since: start, timeoutMs: 8000 });
      if (isUsableResumeJson(settled) || isMinimallySaveableResume(settled)) {
        await setStatus(
          `Resume JSON recognized after settle (${settled.experience?.length || 0} jobs). Saving jd.txt + resume + cover letter…`
        );
        return JSON.stringify(settled);
      }
      // Re-poll once after the delay so `state` below is fresh.
      try {
        state = await withTimeout(
          pollHarvest(),
          8000,
          `${providerLabel} page poll timed out (harvest too slow).`
        );
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        // keep previous state
      }
    }

    // Keep the richest raw text seen for resume JSON — never shrink away a full reply.
    // For cover letters / plain text, ALWAYS prefer the newest assistant turn after
    // our send (a short letter must replace the previous huge JSON message).
    if (state.latest) {
      if (!expectResumeJson) {
        if (state.blockCount > blocksBefore) {
          lastText = state.latest;
        } else if (
          !lastText ||
          (state.latest.length >= lastText.length && !/"experience"\s*:/.test(state.latest))
        ) {
          lastText = state.latest;
        }
      } else if (
        !lastText ||
        state.latest.length >= lastText.length ||
        (state.latest.includes('"experience"') && !lastText.includes('"experience"')) ||
        // Recognized full object serialized — always replace truncated mid-stream text.
        (state.recognizedWell && state.resumeData && state.latest.startsWith("{"))
      ) {
        lastText = state.latest;
      }
    }

    // Custom Q&A: a finished one-paragraph answer is not a cover letter.
    // Accept it once it stops changing, even if the stop control is still up.
    // Do not settle the turn that was already on screen before Send.
    if (replyKind === "answer" && !expectResumeJson) {
      // A new paragraph is enough. Block count and the stop button stay up on
      // the current ChatGPT UI, so waiting on them reports Send as failed
      // after the reply is already on screen. Stale prior turns are rejected
      // by extractFreshCustomQaAnswer via latestBefore.
      const ready = noteQaAnswer(await readSettledQaAnswer(), state.generating);
      if (ready) return ready;
      // A provider limit / outage notice where the reply should be ("You've reached our
      // limit of messages per 24 hours…") is not an answer (12-01: it was filled into a
      // form). Once it has stayed up for a few polls, stop instead of waiting out the timeout.
      const notice = state.generating ? "" : extractAiServiceNotice(qaLatestRaw, { prompt });
      qaNoticeHits = notice ? qaNoticeHits + 1 : 0;
      if (qaNoticeHits >= QA_NOTICE_HITS) {
        const messageLimit = isAiMessageLimitText(notice);
        const noticeErr = new Error(
          messageLimit
            ? `${providerLabel} is at its message limit (a notice on the page instead of an answer).`
            : `${providerLabel} shows an error notice instead of an answer.`
        );
        noticeErr.code = "ai_service_notice";
        noticeErr.messageLimit = messageLimit;
        throw noticeErr;
      }
    }

    // Structured object already harvested — prefer it over any stale lastText.
    if (expectResumeJson && state.recognizedWell && state.resumeData) {
      lastUsableResumeData = state.resumeData;
      if (
        isUsableResumeJson(state.resumeData) ||
        isMinimallySaveableResume(state.resumeData)
      ) {
        await persistActiveResumeJson(state.resumeData, {
          chatgpt_harvested_resume: state.resumeData,
          chatgpt_harvested_at: Date.now(),
          chatgpt_json_ready: true,
          chatgpt_json_ready_at: Date.now()
        }).catch(() => {});
        await setStatus(
          `Resume JSON recognized (${state.resumeData.name || "ok"}, ${
            state.resumeData.experience?.length || 0
          } jobs). Saving jd.txt + resume + cover letter…`
        );
        return JSON.stringify(state.resumeData);
      }
    }

    const elapsedSec = Math.round((Date.now() - start - pausedMs) / 1000);
    let parsed = null;
    if (expectResumeJson) {
      // Recognize from BOTH the structured poll parse and a fresh parse of raw text.
      // The page often contains a small schema example AND the real resume JSON;
      // taking only the first object used to miss the complete reply the user can see.
      const fromPoll = state.resumeData && typeof state.resumeData === "object" ? state.resumeData : null;
      const fromText = extractResumeJson(lastText);
      let fromStorage = null;
      try {
        const stored = await chrome.storage.local.get([
          "chatgpt_harvested_resume",
          "chatgpt_harvested_at"
        ]);
        const stamp = Number(stored.chatgpt_harvested_at || 0);
        if (stamp >= start && isUsableResumeJson(stored.chatgpt_harvested_resume)) {
          fromStorage = stored.chatgpt_harvested_resume;
        } else if (stamp >= start) {
          const person = await getActivePerson().catch(() => null);
          const scoped = await getStoredResumeJson(person?.id || "");
          if (isUsableResumeJson(scoped)) fromStorage = scoped;
        }
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        // ignore
      }
      const fromHarvest = isUsableResumeJson(lastUsableResumeData) ? lastUsableResumeData : null;
      const rank = (obj) => {
        if (!obj || typeof obj !== "object") return -1;
        const jobs = Array.isArray(obj.experience) ? obj.experience.length : 0;
        const bullets = Array.isArray(obj.experience)
          ? obj.experience.reduce(
              (n, j) => n + (Array.isArray(j?.bullets) ? j.bullets.length : 0),
              0
            )
          : 0;
        return (
          (isUsableResumeJson(obj) ? 1000000 : 0) +
          (isRichResumeJson(obj) ? 500000 : 0) +
          (resumeJsonLooksComplete(obj) ? 250000 : 0) +
          jobs * 10000 +
          bullets * 50 +
          String(obj.profile || "").length
        );
      };
      parsed = [fromPoll, fromText, fromStorage, fromHarvest].reduce(
        (best, cur) => (rank(cur) > rank(best) ? cur : best),
        null
      );
    }
    const usable = expectResumeJson && isUsableResumeJson(parsed);
    const softOk = expectResumeJson && !usable && isMinimallySaveableResume(parsed);
    const rich = usable && isRichResumeJson(parsed);
    const looksComplete = usable && resumeJsonLooksComplete(parsed);
    if (usable || softOk) {
      lastUsableResumeData = parsed;
      await persistActiveResumeJson(parsed, {
        chatgpt_harvested_resume: parsed,
        chatgpt_harvested_at: Date.now(),
        chatgpt_json_ready: true,
        chatgpt_json_ready_at: Date.now()
      }).catch(() => {});
    }

    // Build path (resume JSON / cover letter): the provider's message-limit notice where the
    // reply should be ("You've reached our limit of messages per 24 hours…") does not clear by
    // waiting here. Once it has stayed up for a few polls, stop with a rate-limit error so the
    // batch keeps the row pending and counts the hit, instead of waiting out the timeout.
    if (replyKind !== "answer" && !state.generating && !usable && !softOk) {
      const buildNotice = extractAiMessageLimitNotice(
        (await readLatestAssistantAnswer(tabId).catch(() => "")) || state.latest || "",
        { prompt }
      );
      buildNoticeHits = buildNotice ? buildNoticeHits + 1 : 0;
      if (buildNotice && buildNoticeHits >= QA_NOTICE_HITS) {
        throw (
          aiMessageLimitError(providerLabel, buildNotice) ||
          new Error(`${providerLabel} rate limit: ${buildNotice}`)
        );
      }
    } else {
      buildNoticeHits = 0;
    }

    if (elapsedSec > 0 && elapsedSec % 2 === 0) {
      const waitHint = expectResumeJson
        ? usable || softOk
          ? `, JSON ready (${parsed?.experience?.length || "?"} jobs)${
              state.generating ? " — GPT still busy, saving anyway" : " — saving files"
            }`
          : parsed
            ? `, waiting: ${describeResumeGaps(parsed) || "almost ready"} (jobs=${state.jobCount || 0})`
            : lastText.includes('"experience"')
              ? ", JSON visible — settling…"
              : state.panelScrolled && state.panelIncomplete
                ? ", JSON panel open but not fully readable — focus the ChatGPT tab"
                : ", waiting for JSON"
        : "";
      await setStatus(
        `${label} (${elapsedSec}s${state.generating ? ", streaming" : ""}${waitHint})`
      );
    }

    // Nothing arrived at all: Send never registered. Fail fast instead of
    // burning the whole timeout — the caller retries with a fresh chat.
    // Cover letters / Q&A: give Send more time, and re-click if the prompt is
    // still sitting in the composer (common after PDF focus steal).
    const sendFailSec = (expectResumeJson ? 120 : 90) + sendFailExtraSec;
    // Cover letter, nothing started yet: keep the AI tab in front (a backgrounded tab swallowed
    // Send 3/3 on 2026-12-02). Q&A answers run during autofill — never steal focus there.
    if (
      replyKind === "letter" &&
      !expectResumeJson &&
      !sawGeneration &&
      !state.generating &&
      elapsedSec >= 6 &&
      elapsedSec - lastCoverFocusSec >= 10
    ) {
      lastCoverFocusSec = elapsedSec;
      await focusTabForInput(tabId);
    }
    if (!expectResumeJson && !sawGeneration && !state.generating && elapsedSec >= 12) {
      const nudgeAt = stuckSendNudges === 0 ? 12 : stuckSendNudges === 1 ? 28 : 50;
      if (elapsedSec >= nudgeAt && stuckSendNudges < 3) {
        const composer = await readAiComposerSendState(tabId, provider);
        if (composer.stuck) {
          stuckSendNudges += 1;
          await setStatus(
            `Prompt still in ${providerLabel} composer — clicking Send (nudge ${stuckSendNudges}/3)…`
          );
          await nudgeStuckAiComposerSend(tabId, provider);
          continue;
        }
      }
    }
    if (!sawGeneration && !state.generating && state.blockCount <= blocksBefore && elapsedSec > sendFailSec) {
      if (expectResumeJson) {
        const rescuedNow = await tryRecognizeResumeOnPage(tabId);
        if (isUsableResumeJson(rescuedNow) || isMinimallySaveableResume(rescuedNow)) {
          await setStatus(
            `Resume JSON was already on screen (${rescuedNow.experience?.length || 0} jobs). Saving files…`
          );
          return JSON.stringify(rescuedNow);
        }
        const markers =
          /"experience"|"name"|"bullets"/.test(lastText) || (await pageShowsResumeMarkers(tabId));
        if (markers) {
          await setStatus(`${label} — JSON is on screen; harvesting instead of treating Send as failed…`);
          continue;
        }
      } else if (replyKind === "answer") {
        const rescued = await readSettledQaAnswer();
        if (rescued) return rescued;
      } else {
        const plain = await readLatestAssistantPlainText(tabId);
        const letter = extractCoverLetterText(plain) || extractCoverLetterText(lastText);
        if (letter && looksLikeCoverLetterBody(letter)) return letter;
        if (looksLikeCoverLetterBody(plain)) return plain;
        // Last chance: prompt may still be unsent in the box.
        const composer = await readAiComposerSendState(tabId, provider);
        const rescue = coverSendRescueStep(composer, { nudges: stuckSendNudges, finalRescueDone });
        if (rescue === "wait") continue; // composer shows a reply streaming — keep polling
        if (rescue === "nudge" || rescue === "final") {
          if (rescue === "final") finalRescueDone = true;
          else stuckSendNudges += 1;
          await setStatus(`Last try: clicking ${providerLabel} Send before failing…`);
          await nudgeStuckAiComposerSend(tabId, provider);
          if (rescue === "final") {
            // Give the rescued Send its own window instead of failing on the next poll.
            sendFailExtraSec += 45;
          }
          continue;
        }
      }
      throw new Error(
        `${providerLabel} never started a reply (Send did not register). Keep that tab focused and retry.`
      );
    }

    // Recognized resume JSON → generate files (jd + resume PDF + cover letter).
    // ChatGPT often keeps the stop/thinking UI after the JSON object is already
    // complete on the page — do not wait for stream end in that case.
    if (
      expectResumeJson &&
      usable &&
      (rich ||
        looksComplete ||
        !state.generating ||
        state.recognizedWell ||
        postStreamDelayDone)
    ) {
      await setStatus(
        `Resume JSON recognized (${parsed.name || "ok"}, ${parsed.experience?.length || 0} jobs)${
          state.generating ? " while GPT still busy" : ""
        }. Saving jd.txt + resume + cover letter…`
      );
      return JSON.stringify(parsed);
    }
    // Soft acceptance only after stream settles (avoid mid-stream thin repairs).
    if (expectResumeJson && softOk && (!state.generating || postStreamDelayDone)) {
      await setStatus(
        `Resume JSON accepted (soft bar, ${parsed.experience?.length || 0} jobs). Saving files…`
      );
      return JSON.stringify(parsed);
    }

    const isFreshText = Boolean(lastText) && lastText !== (latestBefore || "");
    const isNewBlock = state.blockCount > blocksBefore;
    if (!isFreshText && !isNewBlock && !(expectResumeJson && (lastText.length > 200 || usable))) continue;

    if (state.generating) {
      if (lastText.length > lastLen + 80 || (state.jobCount || 0) > (lastJobCount || 0)) {
        lastLen = Math.max(lastLen, lastText.length);
        lastJobCount = state.jobCount || 0;
        stableHits = 0;
      } else if (expectResumeJson && usable) {
        // JSON not growing while stop button still shows → treat as done.
        stableHits += 1;
        if (stableHits >= 3) {
          await setStatus(
            `Resume JSON stable while GPT still busy (${parsed.experience?.length || 0} jobs). Saving files…`
          );
          return JSON.stringify(parsed);
        }
      }
      continue;
    }

    if (!(sawGeneration || (isNewBlock && Date.now() - start > 8000) || (expectResumeJson && elapsedSec > 15))) {
      continue;
    }

    if (lastText.length > lastLen + 40) {
      lastLen = lastText.length;
      stableHits = 0;
      continue;
    }
    if (lastText.length > lastLen) lastLen = lastText.length;

    stableHits += 1;

    if (expectResumeJson) {
      if (stableHits >= 1 && usable) {
        await setStatus(
          `Resume JSON recognized (${parsed.name || "ok"}, ${parsed.experience?.length || 0} jobs). Saving jd.txt + resume + cover letter…`
        );
        return JSON.stringify(parsed);
      }
      // Settled without a usable parse — deep harvest, never stub-trigger a retry loop.
      if (stableHits >= SETTLE_HITS) {
        const rescued = await waitForJsonReadyFlag(tabId, { since: start, timeoutMs: 10000 });
        if (isUsableResumeJson(rescued) || isMinimallySaveableResume(rescued)) {
          await setStatus(
            `Resume JSON rescued from page (${rescued.experience?.length || 0} jobs). Saving files…`
          );
          return JSON.stringify(rescued);
        }
        if (isUsableResumeJson(lastUsableResumeData) || isMinimallySaveableResume(lastUsableResumeData)) {
          return JSON.stringify(lastUsableResumeData);
        }
        const repaired = extractResumeJson(lastText);
        if (isUsableResumeJson(repaired) || isMinimallySaveableResume(repaired)) {
          return JSON.stringify(repaired);
        }
        // Truncated mid-stream text looks like JSON in the preview but will not
        // parse — keep waiting rather than returning poison to the caller.
        const openBraces = (String(lastText).match(/\{/g) || []).length;
        const closeBraces = (String(lastText).match(/\}/g) || []).length;
        if (
          /"name"|"experience"/.test(lastText) &&
          (openBraces > closeBraces || !repaired) &&
          stableHits < SETTLE_HITS + 20
        ) {
          await setStatus(
            `${label} — JSON visible but incomplete/unparsed; harvesting (${stableHits}s settled)…`
          );
          continue;
        }
        return lastText;
      }
      continue;
    }

    if (!expectResumeJson) {
      if (replyKind === "answer") {
        const ready = noteQaAnswer(await readSettledQaAnswer(), state.generating);
        if (ready) return ready;
        continue;
      }
      // Prefer the newest assistant turn — poller used to keep returning resume JSON.
      const plain = await readLatestAssistantPlainText(tabId);
      const letter = extractCoverLetterText(plain) || extractCoverLetterText(lastText);
      const letterAlreadyThere =
        letter && String(latestBefore || "").includes(letter.slice(0, 80));
      if (letter && looksLikeCoverLetterBody(letter) && !letterAlreadyThere) return letter;

      // Still stuck on the previous resume JSON turn — keep waiting for the letter.
      if (/"experience"\s*:/.test(lastText) && /"name"\s*:/.test(lastText)) {
        const rescued = extractCoverLetterText(plain) || extractCoverLetterText(lastText);
        const rescuedAlreadyThere =
          rescued && String(latestBefore || "").includes(rescued.slice(0, 80));
        if (rescued && looksLikeCoverLetterBody(rescued) && !rescuedAlreadyThere) return rescued;
        if (looksLikeCoverLetterBody(plain) && !(plain && String(latestBefore || "").includes(plain.slice(0, 80)))) {
          return plain;
        }
        if (elapsedSec > 90 && !state.generating) {
          const late = extractCoverLetterText(plain) || extractCoverLetterText(lastText);
          if (late && looksLikeCoverLetterBody(late) && !String(latestBefore || "").includes(late.slice(0, 80))) {
            return late;
          }
          if (looksLikeCoverLetterBody(plain)) return plain;
          throw new Error(
            "Cover letter reply did not appear after the resume JSON. Prompt may still be sitting in the composer — focus the AI tab and click Send, or Skip/Retry."
          );
        }
        continue;
      }
      if (stableHits >= 2 && looksLikeCoverLetterBody(lastText)) {
        const finished = extractCoverLetterText(lastText) || stripChatGptChrome(lastText);
        if (looksLikeCoverLetterBody(finished)) return finished;
      }
      continue;
    }
  }

  if (expectResumeJson && isUsableResumeJson(extractResumeJson(lastText))) {
    lastUsableResumeData = extractResumeJson(lastText);
    return lastText;
  }
  if (expectResumeJson) {
    const rescued = await waitForJsonReadyFlag(tabId, { since: start, timeoutMs: 10000 });
    if (isUsableResumeJson(rescued) || isMinimallySaveableResume(rescued)) {
      return JSON.stringify(rescued);
    }
    for (let i = 0; i < 4; i += 1) {
      const deep = await tryRecognizeResumeOnPage(tabId);
      if (isUsableResumeJson(deep) || isMinimallySaveableResume(deep)) {
        return JSON.stringify(deep);
      }
      await sleep(1200);
    }
  }
  if (expectResumeJson && (isUsableResumeJson(lastUsableResumeData) || isMinimallySaveableResume(lastUsableResumeData))) {
    return JSON.stringify(lastUsableResumeData);
  }

  if (!expectResumeJson && replyKind === "answer") {
    const rescued = await readSettledQaAnswer();
    if (rescued) return rescued;
  }

  if (!expectResumeJson) {
    const plain = await readLatestAssistantPlainText(tabId);
    const letter = extractCoverLetterText(plain) || extractCoverLetterText(lastText);
    const letterAlreadyThere =
      letter && String(latestBefore || "").includes(letter.slice(0, 80));
    if (letter && looksLikeCoverLetterBody(letter) && !letterAlreadyThere) return letter;
  }

  throw new Error(
    expectResumeJson
      ? `Timed out waiting to recognize complete resume JSON from ${providerLabel} (JSON may be on screen — click Save JSON now).`
      : `Timed out waiting for cover letter / ${providerLabel} response.`
  );
}

/**
 * One ChatGPT chat per job:
 *  1) new chat → resume prompt (JD inside)
 *  2) save jd.txt + [Name]_Resume.pdf
 *  3) same chat → cover letter prompt (batch only — skipped for Manual one-off)
 *  4) save [Name]_Cover Letter.pdf
 */
function isManualOneOffJob(jobMeta = {}) {
  return jobMeta?.bidSource === "one-off" || jobMeta?.oneOff === true;
}

async function saveResumeAndCoverLetter(
  tabId,
  output,
  resumeData,
  jobMeta,
  {
    runCoverLetter = true,
    fetchCoverLetter = null,
    fallbackCoverLetter = null,
    preserveCertifications = false
  } = {}
) {
  const keepCerts = preserveCertifications || jobMeta?.preserveCertifications === true;
  resumeData = await finalizeResumeData(resumeData, {
    preserveCertifications: keepCerts,
    jobMeta
  });
  const manualBid = isManualOneOffJob(jobMeta);

  // Resolve sheet config early so Manual Bid can start Applied in parallel with PDF work
  // (keeps Octobrowser/SW networking busy before debugger PDF finishes).
  let spreadsheetUrl = String(jobMeta.spreadsheetUrl || "").trim();
  let sheetsWebAppUrl = String(jobMeta.sheetsWebAppUrl || "").trim();
  let sheetTabName = String(jobMeta.sheetTabName || jobMeta.sheetName || "").trim();
  if (!spreadsheetUrl || !sheetsWebAppUrl || !sheetTabName) {
    const sheetCfg = await getSheetConfig();
    if (!spreadsheetUrl) spreadsheetUrl = String(sheetCfg.spreadsheetUrl || "").trim();
    if (!sheetsWebAppUrl) sheetsWebAppUrl = String(sheetCfg.webAppUrl || "").trim();
    if (!sheetTabName) sheetTabName = String(sheetCfg.sheetTabName || "").trim();
  }

  let manualSheetStatus = "";
  let manualSheetPromise = null;
  if (manualBid && spreadsheetUrl && sheetsWebAppUrl) {
    manualSheetPromise = (async () => {
      try {
        const sheetResult = await markJobAppliedOnSpreadsheet({
          spreadsheetUrl,
          webAppUrl: sheetsWebAppUrl,
          sheetName: sheetTabName,
          jobNo: jobMeta.csvRow != null ? jobMeta.csvRow : jobMeta.jobNo || "",
          jobTitle: jobMeta.jobTitle,
          companyName: jobMeta.companyName,
          jdLink: jobMeta.jdLink,
          salary: jobMeta.salary || "",
          bidSource: jobMeta.bidSource || "one-off"
        });
        await rememberSheetIdentityForJob(jobMeta.csvRow, {
          jobNo: sheetResult.jobNo || jobMeta.csvRow,
          row: sheetResult.row
        }).catch(() => {});
        const label = sheetResult.status || formatAppliedStatus();
        return ` Sheet: ${label}.`;
      } catch (sheetErr) {
        return `, but sheet update failed: ${String(sheetErr?.message || sheetErr)}`;
      }
    })();
  }

  await setStatus(
    manualSheetPromise
      ? "Saving jd.txt + resume PDF and recording Applied…"
      : "Saving jd.txt + resume PDF…"
  );
  const filesPromise = autoDownloadResumeFiles(output, resumeData, jobMeta);
  let savedDir;
  let nameToken;
  let resumePdfName;
  let saved;
  if (manualSheetPromise) {
    const settled = await Promise.allSettled([filesPromise, manualSheetPromise]);
    if (settled[1].status === "fulfilled") {
      manualSheetStatus = settled[1].value || "";
    } else {
      manualSheetStatus = `, but sheet update failed: ${String(
        settled[1].reason?.message || settled[1].reason || "unknown"
      )}`;
    }
    if (settled[0].status === "rejected") {
      throw settled[0].reason;
    }
    ({ jobDir: savedDir, nameToken, resumePdfName, saved } = settled[0].value);
  } else {
    ({ jobDir: savedDir, nameToken, resumePdfName, saved } = await filesPromise);
  }

  const parts = [];
  if (saved?.jd) parts.push("jd.txt");
  if (saved?.pdf) parts.push(resumePdfName || saved.resumePdfName || "Resume.pdf");
  let status = `Saved to Downloads / ${savedDir} (${parts.join(" + ") || "partial"})`;
  if (saved?.pdfError && !saved?.pdf) {
    status = saved?.jd
      ? `jd.txt saved to Downloads / ${savedDir}; resume PDF failed (${saved.pdfError}). Sheet can still mark Ready — retry PDF or regenerate.`
      : `${status} — ${saved.pdfError}`;
  } else if (saved?.pdfError) {
    status += ` — ${saved.pdfError}`;
  }
  const shouldRunCover = Boolean(runCoverLetter) && !manualBid;
  let coverLetterSaved = false;
  // Why no cover letter was created (row note): what each attempt returned, then the last error.
  let coverLetterError = "";
  const coverTrail = [];
  const useOpenAiCover =
    shouldRunCover && typeof fetchCoverLetter === "function" && typeof tabId !== "number";
  if (useOpenAiCover) {
    try {
      const coverLabel = aiProviderLabel(await getStoredAiProvider());
      await setStatus(`${coverLabel}: writing cover letter…`);
      const person = await getActivePerson().catch(() => null);
      const sessionRoleTrack =
        jobMeta.sessionRoleTrack || (await getSessionRoleTrack().catch(() => "")) || "";
      const roleTrack = normalizeRoleTrackId(
        jobMeta.roleTrack || resolveEffectiveRoleTrack(person, sessionRoleTrack)
      );
      const coverPrompt = await buildCoverLetterPrompt({
        jdText: jobMeta.jdText || "",
        jobTitle: jobMeta.jobTitle || "",
        companyName: jobMeta.companyName || "",
        roleTrack,
        sessionRoleTrack
      });
      let coverOutput = "";
      const pickCover = (reply) => {
        const fromReply = extractCoverLetterText(reply);
        if (fromReply && looksLikeCoverLetterBody(fromReply)) return fromReply;
        if (looksLikeCoverLetterBody(reply)) return String(reply || "").trim();
        return String(reply || "").trim();
      };
      const finishedLetter = (t) => looksLikeCoverLetterBody(t) && isCompleteCoverLetter(t);
      let codexIncomplete = false;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        const prompt =
          attempt === 1
            ? coverPrompt
            : attempt === 2
              ? "Stop. Do NOT return JSON or resume content. Write ONLY a plain-text cover letter body for this job: start with Dear Hiring Manager, then 3–4 short paragraphs. No markdown links, no email/URL lines, no signature block."
              : "IMPORTANT: Ignore the resume JSON above. Reply with ONLY the cover letter plain text starting with Dear Hiring Manager, — nothing else.";
        // Codex session (ChatGPT-tab fallback present): retry once, then the fallback (12-06).
        const hasFallback = typeof fallbackCoverLetter === "function";
        try {
          const reply = await fetchCoverLetter(prompt);
          coverOutput = pickCover(reply);
          if (finishedLetter(coverOutput)) break;
          coverTrail.push(`${coverLabel} ${attempt}: ${coverLetterProblem(coverOutput) || "empty reply"}`);
          if (coverAttemptAction(null, { attempt, hasFallback }) !== "retry") break;
          await setStatus(
            looksLikeCoverLetterBody(coverOutput)
              ? `Cover letter incomplete (${coverLetterCompleteness(coverOutput).reason}). Retrying…`
              : "Cover letter looked wrong (JSON/stale reply). Retrying…"
          );
        } catch (attemptErr) {
          // Skip/Stop must end the row, not count as a failed letter attempt.
          if (/__SKIP__/.test(String(attemptErr?.message || attemptErr))) throw attemptErr;
          coverTrail.push(`${coverLabel} ${attempt}: ${String(attemptErr?.message || attemptErr)}`);
          const action = coverAttemptAction(attemptErr, { attempt, hasFallback });
          // Message limit / control errors end the letter here.
          if (action === "rethrow") throw attemptErr;
          // Timeout / empty / request error after one retry, or a cut-off letter Codex already
          // retried: go to the ChatGPT fallback below (it used to rethrow and skip the fallback).
          if (action === "fallback") {
            codexIncomplete = Boolean(attemptErr?.coverIncomplete);
            break;
          }
          await setStatus(
            `Cover letter attempt ${attempt} failed (${String(attemptErr?.message || attemptErr)}). Retrying…`
          );
        }
      }
      if (!finishedLetter(coverOutput) && typeof fallbackCoverLetter === "function") {
        if (batchControl.skipCurrent || batchControl.stop) throw new Error("__SKIP__");
        await setStatus(
          `${codexIncomplete ? "Codex letter cut off" : "Codex letter unusable"} — writing this row's cover letter in ChatGPT…`
        );
        try {
          const fallback = await fallbackCoverLetter(coverPrompt);
          if (finishedLetter(fallback)) coverOutput = fallback;
          else coverTrail.push(`ChatGPT fallback: ${coverLetterProblem(fallback)}`);
        } catch (fallbackErr) {
          if (/__SKIP__/.test(String(fallbackErr?.message || fallbackErr))) throw fallbackErr;
          coverTrail.push(`ChatGPT fallback: ${String(fallbackErr?.message || fallbackErr)}`);
          await setStatus(`ChatGPT cover letter fallback failed (${String(fallbackErr?.message || fallbackErr)}).`);
        }
      }
      if (!finishedLetter(coverOutput)) {
        // Never save a cut-off letter: the row stays "cover letter not created" (no auto-apply).
        const check = coverLetterCompleteness(coverOutput);
        throw new Error(
          looksLikeCoverLetterBody(coverOutput) || check.words > 40
            ? `Cover letter incomplete (${coverLetterProblem(coverOutput) || check.reason}, ${check.words} words). Resume PDF was saved — use Retry on this row for the letter.`
            : "Cover letter response was unusable (got JSON/resume text or empty). Resume PDF was saved — use Retry on this row for the letter."
        );
      }

      const token = nameToken || outputNameToken(jobMeta, resumeData);
      const coverPdfName = `${token}_Cover Letter.pdf`;
      await setStatus(`Saving ${coverPdfName}…`);
      const contact = await getAutofillContact();
      const titleFallback = signatureTitleFallbackForTrack(roleTrack);
      const cl = await autoDownloadCoverLetterPdf(
        coverOutput,
        savedDir,
        {
          name: contact.name || resumeData?.name || "Applicant",
          signatureTitle:
            contact.signatureTitle || resumeData?.headline || titleFallback,
          headline: resumeData?.headline || contact.signatureTitle || "",
          location: contact.location || resumeData?.location || "",
          email: contact.email || resumeData?.email || "",
          phone: contact.phone || resumeData?.phone || "",
          linkedin: contact.linkedin || resumeData?.linkedin || ""
        },
        token,
        jobMeta
      );
      if (cl.pdf) {
        coverLetterSaved = true;
        status = `${status} + ${cl.coverPdfName || coverPdfName}`;
      }
    } catch (coverErr) {
      status = `${status}; cover letter failed: ${String(coverErr?.message || coverErr)}`;
      coverLetterError = coverFailureReason(coverErr, coverTrail);
      await setLastGeneratedDocs({
        coverLetter: null,
        folderName: savedDir,
        jobDir: savedDir,
        csvRow: jobMeta.csvRow,
        jdLink: jobMeta.jdLink || ""
      }).catch(() => {});
    }
  } else if (shouldRunCover && typeof tabId === "number") {
    try {
      // Brief pause so the AI finishes any post-JSON UI before the CL prompt.
      await sleep(COVER_LETTER_GAP_MS);
      const provider = await getStoredAiProvider();
      // PDF/render tabs often stole focus — reclaim ChatGPT/Claude before typing.
      await focusTabForInput(tabId);
      if (provider === AI_PROVIDERS.CHATGPT) {
        await waitOutChatGptRateLimit(tabId).catch(() => {});
      }
      await setStatus(`Same chat: sending cover letter prompt (${aiProviderLabel(provider)})…`);
      const person = await getActivePerson().catch(() => null);
      const sessionRoleTrack =
        jobMeta.sessionRoleTrack || (await getSessionRoleTrack().catch(() => "")) || "";
      const roleTrack = normalizeRoleTrackId(
        jobMeta.roleTrack || resolveEffectiveRoleTrack(person, sessionRoleTrack)
      );
      const coverPrompt = await buildCoverLetterPrompt({
        jdText: jobMeta.jdText || "",
        jobTitle: jobMeta.jobTitle || "",
        companyName: jobMeta.companyName || "",
        roleTrack,
        sessionRoleTrack
      });
      // IMPORTANT: same chat as resume (one chat per position).
      let coverOutput = "";
      const pickCover = async (reply) => {
        const fromReply = extractCoverLetterText(reply);
        if (fromReply && looksLikeCoverLetterBody(fromReply)) return fromReply;
        // Stale JSON often comes back from the poller — read the newest turn only.
        const latest = await readLatestAssistantPlainText(tabId);
        const fromPage = extractCoverLetterText(latest);
        if (fromPage && looksLikeCoverLetterBody(fromPage)) return fromPage;
        if (looksLikeCoverLetterBody(latest)) return String(latest).trim();
        if (fromReply) return fromReply;
        return String(reply || "").trim();
      };

      const finishedLetter = (t) => looksLikeCoverLetterBody(t) && isCompleteCoverLetter(t);
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        if (batchControl.skipCurrent || batchControl.stop) throw new Error("__SKIP__");
        // Phantom "Thinking" after the resume reply blocks the same-chat send.
        await clearStuckChatGptGeneration(tabId, provider).catch(() => false);
        if (attempt > 1) {
          const already = await pickCover("");
          if (finishedLetter(already)) {
            coverOutput = already;
            await setStatus("Cover letter already on the page — saving it.");
            break;
          }
          // Prior attempt may have left the prompt unsent — press Send again (tab in front) and
          // wait for the reply instead of re-pasting the prompt.
          await focusTabForInput(tabId);
          const stuck = await readAiComposerSendState(tabId, provider);
          if (stuck.stuck || stuck.generating) {
            await setStatus("Prior cover prompt still in composer — clicking Send…");
            const rescued = await rescueCoverLetterAfterSendFail(tabId, provider, { waitMs: 60000 });
            const afterNudge = finishedLetter(rescued) ? rescued : await pickCover("");
            if (finishedLetter(afterNudge)) {
              coverOutput = afterNudge;
              await setStatus("Cover letter arrived after Send nudge — saving it.");
              break;
            }
          }
        }
        try {
          const prompt =
            attempt === 1
              ? coverPrompt
              : attempt === 2
                ? "Stop. Do NOT return JSON or resume content. Write ONLY a plain-text cover letter body for this job: start with Dear Hiring Manager, then 3–4 short paragraphs. No markdown links, no email/URL lines, no signature block."
                : "IMPORTANT: Ignore the resume JSON above. Reply with ONLY the cover letter plain text starting with Dear Hiring Manager, — no signature block, nothing else.";
          await focusTabForInput(tabId);
          const reply = await automateChatGpt(tabId, prompt, {
            newChat: false,
            expectResumeJson: false,
            statusLabel:
              attempt === 1
                ? "Waiting for cover letter (same chat)…"
                : `Retrying cover letter (attempt ${attempt}/3)…`
          });
          coverOutput = await pickCover(reply);
          if (finishedLetter(coverOutput)) break;
          // Still streaming / harvested early: re-read the page before sending another prompt.
          for (let wait = 0; wait < 20 && !finishedLetter(coverOutput); wait += 1) {
            if (batchControl.skipCurrent || batchControl.stop) throw new Error("__SKIP__");
            await sleep(3000);
            const reread = await pickCover("");
            if (reread && reread.length >= coverOutput.length) coverOutput = reread;
          }
          if (finishedLetter(coverOutput)) break;
          coverTrail.push(`${aiProviderLabel(provider)} ${attempt}: ${coverLetterProblem(coverOutput)}`);
          await setStatus(
            looksLikeCoverLetterBody(coverOutput) || coverLetterCompleteness(coverOutput).words > 40
              ? `Cover letter incomplete (${coverLetterCompleteness(coverOutput).reason}). Retrying…`
              : "Cover letter looked wrong (JSON/stale reply). Retrying…"
          );
          await sleep(1000);
        } catch (attemptErr) {
          // Skip/Stop must end the row, not count as a failed letter attempt.
          if (/__SKIP__/.test(String(attemptErr?.message || attemptErr))) throw attemptErr;
          coverTrail.push(`${aiProviderLabel(provider)} ${attempt}: ${String(attemptErr?.message || attemptErr)}`);
          if (attempt === 3 && /never started a reply/i.test(String(attemptErr?.message || attemptErr))) {
            // Last attempt: one more Send on a stuck composer before failing the letter.
            const rescued = await rescueCoverLetterAfterSendFail(tabId, provider);
            const picked = finishedLetter(rescued) ? rescued : await pickCover("");
            if (finishedLetter(picked)) {
              coverOutput = picked;
              await setStatus("Cover letter arrived after the last Send rescue — saving it.");
              break;
            }
          }
          // The account's message limit: another prompt in this chat would hit it too.
          if (attempt === 3 || attemptErr?.messageLimit) throw attemptErr;
          await setStatus(
            `Cover letter attempt ${attempt} failed (${String(attemptErr?.message || attemptErr)}). Retrying…`
          );
          await sleep(1000);
        }
      }
      if (!finishedLetter(coverOutput)) {
        // Soft-fail: resume files already saved; do not mark the whole row as failed.
        // A cut-off letter is never saved (11-23 / 11-26 / 11-29 PDFs ended mid-sentence).
        throw new Error(
          "Cover letter response was unusable (got JSON/resume text or empty). Resume PDF was saved — use Retry on this row for the letter."
        );
      }

      const token = nameToken || outputNameToken(jobMeta, resumeData);
      const coverPdfName = `${token}_Cover Letter.pdf`;
      await setStatus(`Saving ${coverPdfName}…`);
      const contact = await getAutofillContact();
      const titleFallback = signatureTitleFallbackForTrack(roleTrack);
      // Always use person-profile contact for the signature — never ChatGPT-mangled JSON fields.
      const cl = await autoDownloadCoverLetterPdf(
        coverOutput,
        savedDir,
        {
          name: contact.name || resumeData?.name || "Applicant",
          signatureTitle:
            contact.signatureTitle || resumeData?.headline || titleFallback,
          headline: resumeData?.headline || contact.signatureTitle || "",
          location: contact.location || resumeData?.location || "",
          email: contact.email || resumeData?.email || "",
          phone: contact.phone || resumeData?.phone || "",
          linkedin: contact.linkedin || resumeData?.linkedin || ""
        },
        token,
        jobMeta
      );
      if (cl.pdf) {
        coverLetterSaved = true;
        status = `${status} + ${cl.coverPdfName || coverPdfName}`;
      }
    } catch (coverErr) {
      status = `${status}; cover letter failed: ${String(coverErr?.message || coverErr)}`;
      coverLetterError = coverFailureReason(coverErr, coverTrail);
      // Do not leave a prior job's cover letter attached to this row.
      await setLastGeneratedDocs({
        coverLetter: null,
        folderName: savedDir,
        jobDir: savedDir,
        csvRow: jobMeta.csvRow,
        jdLink: jobMeta.jdLink || ""
      }).catch(() => {});
    }
  } else if (manualBid) {
    // Manual one-off: resume only — clear any stale cover letter from a prior job.
    await setLastGeneratedDocs({
      coverLetter: null,
      folderName: savedDir,
      jobDir: savedDir,
      csvRow: jobMeta.csvRow,
      jdLink: jobMeta.jdLink || ""
    }).catch(() => {});
  } else if (runCoverLetter) {
    status = `${status}. Cover letter skipped: open a ChatGPT or Claude tab.`;
  }

  if (manualBid) {
    status = `${status}${manualSheetStatus}`;
  } else if (spreadsheetUrl && sheetsWebAppUrl) {
    // Batch: Ready append stays after PDF so a Ready row means files exist.
    await setStatus("Appending row to Google Sheet...");
    try {
      const sheetResult = await appendJobToSpreadsheet({
        spreadsheetUrl,
        webAppUrl: sheetsWebAppUrl,
        sheetName: sheetTabName,
        jobNo: jobMeta.csvRow != null ? jobMeta.csvRow : jobMeta.jobNo || "",
        jobTitle: jobMeta.jobTitle,
        companyName: jobMeta.companyName,
        jdLink: jobMeta.jdLink,
        salary: jobMeta.salary || "",
        bidSource: jobMeta.bidSource || "batch"
      });
      await rememberSheetIdentityForJob(jobMeta.csvRow, sheetResult).catch(() => {});
      status = sheetResult.duplicate
        ? `${status} (already on Google Sheet — not re-appended)`
        : `${status} and appended to Google Sheet`;
    } catch (sheetErr) {
      status = `${status}, but sheet update failed: ${String(sheetErr?.message || sheetErr)}`;
    }
  }

  return { savedDir, status, coverLetterSaved, coverLetterError };
}

async function runGenerationPipeline({ jobMeta, jsonText }) {
  // Strict manual path: parse the pasted JSON, render + save, then cover letter.
  const data = extractResumeJson(jsonText);
  if (!data) {
    throw new Error(
      "Pasted text is not valid resume JSON. Copy the full JSON object (starting with { and ending with })."
    );
  }
  const rawText = JSON.stringify(data, null, 2);
  const tab = await getOpenChatGptTab();
  await chrome.storage.local.set({ last_response: rawText });
  const person = await getActivePerson().catch(() => null);
  const resumeFilePrefix = normalizeResumeFilePrefix(
    jobMeta?.resumeFilePrefix || person?.resumeFilePrefix,
    person?.name || person?.label || data?.name || ""
  );
  const templateId = await pickTemplateId(jobMeta || {}, person || {});
  const enrichedMeta = {
    ...(jobMeta || {}),
    resumeFilePrefix,
    personName: person?.name || person?.label || data?.name || "",
    templateId,
    templateAccent: await pickTemplateAccent(templateId, jobMeta || {}),
    outputDir: await resolveOutputDir(jobMeta?.outputDir || "")
  };
  return saveResumeAndCoverLetter(tab?.id, rawText, data, enrichedMeta, {
    runCoverLetter: !isManualOneOffJob(enrichedMeta)
  });
}

async function getQueue() {
  const data = await chrome.storage.local.get(QUEUE_KEY);
  return Array.isArray(data[QUEUE_KEY]) ? data[QUEUE_KEY] : [];
}

async function setQueue(queue) {
  await chrome.storage.local.set({ [QUEUE_KEY]: queue });
}

async function setBatchState(state) {
  await chrome.storage.local.set({ [BATCH_STATE_KEY]: state });
}

/** One queue write at a time: the user can close a set-aside row while the batch updates another. */
let queueJobWrite = Promise.resolve();
function updateQueueJob(csvRow, patch) {
  const run = queueJobWrite.then(() => writeQueueJob(csvRow, patch));
  queueJobWrite = run.catch(() => {});
  return run;
}

async function writeQueueJob(csvRow, patch) {
  const queue = await getQueue();
  const now = Date.now();
  const next = queue.map((j) =>
    Number(j.csvRow) === Number(csvRow) ? applyQueueJobTiming(j, patch, now) : j
  );
  await setQueue(next);
  const updated = next.find((j) => Number(j.csvRow) === Number(csvRow));
  // Marked Applied → employer into the applied-company history (never blocks or fails the update).
  if (patch && patch.applied === true && updated) void rememberAppliedCompanyOfRow(updated);
  return updated;
}

/** Persist sheet No / spreadsheet row onto queue + all_us_jobs (display badge + latest sort). */
async function rememberSheetIdentityForJob(csvRow, sheetResult = {}) {
  if (csvRow == null || csvRow === "") return null;
  const sheetNo = Number(String(sheetResult?.jobNo ?? "").trim());
  const sheetRow = Number(sheetResult?.row);
  const patch = {};
  if (Number.isFinite(sheetNo) && sheetNo > 0) {
    patch.sheetJobNo = sheetNo;
    patch.jobNo = sheetNo;
  }
  if (Number.isFinite(sheetRow) && sheetRow > 0) patch.sheetRow = sheetRow;
  if (!Object.keys(patch).length) return null;

  const data = await chrome.storage.local.get([QUEUE_KEY, ALL_US_JOBS_KEY]);
  const queue = Array.isArray(data[QUEUE_KEY]) ? data[QUEUE_KEY] : [];
  const allUs = Array.isArray(data[ALL_US_JOBS_KEY]) ? data[ALL_US_JOBS_KEY] : [];
  const row = Number(csvRow);
  const nextQueue = queue.map((j) => (Number(j.csvRow) === row ? { ...j, ...patch } : j));
  const nextAll = allUs.map((j) => (Number(j.csvRow) === row ? { ...j, ...patch } : j));
  await chrome.storage.local.set({ [QUEUE_KEY]: nextQueue, [ALL_US_JOBS_KEY]: nextAll });
  return patch;
}

async function persistOneOffResult(payload = {}) {
  const record = {
    ok: payload.ok !== false,
    error: String(payload.error || ""),
    jdLink: String(payload.jdLink || ""),
    csvRow: payload.csvRow != null && payload.csvRow !== "" ? Number(payload.csvRow) : null,
    atsScore: payload.atsScore != null && Number.isFinite(Number(payload.atsScore))
      ? Math.round(Number(payload.atsScore))
      : null,
    atsGrade: String(payload.atsGrade || ""),
    atsEvaluation: payload.atsEvaluation || null,
    draft: Boolean(payload.draft),
    updatedAt: Date.now()
  };
  await chrome.storage.local.set({
    [LAST_ONE_OFF_ATS_KEY]: record,
    [LAST_ONE_OFF_RESULT_KEY]: record
  });
  return record;
}

async function persistOneOffDraft({
  resumeData,
  jobMeta,
  atsEvaluation,
  templateId,
  aiTabId,
  aiChatId,
  aiProvider
} = {}) {
  const draft = {
    resumeData,
    jobMeta: jobMeta || {},
    atsEvaluation: atsEvaluation || null,
    templateId: String(templateId || jobMeta?.templateId || DEFAULT_TEMPLATE_ID),
    aiTabId: typeof aiTabId === "number" ? aiTabId : null,
    aiChatId: String(aiChatId || ""),
    aiProvider: String(aiProvider || ""),
    updatedAt: Date.now()
  };
  await chrome.storage.local.set({ [ONE_OFF_DRAFT_KEY]: draft });
  await persistActiveResumeJson(resumeData).catch(() => {});
  try {
    chrome.runtime.sendMessage({ type: "one_off_draft_updated" }).catch(() => {});
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* no preview listeners */
  }
  return draft;
}

/**
 * Lock certifications to the person's master resume (built-in or custom).
 * Replaces the AI list when the master has credentials, or clears inventions when
 * the master Certifications section is explicitly empty (None / N/A).
 */
function lockSourceCertifications(resumeData, person) {
  return enforceMasterCertifications(resumeData, person?.masterResume || "") || resumeData;
}

/**
 * The model sometimes returns fewer (or invented) certifications vs the master.
 * Lock to the master list so draft preview and PDF/DOCX stay correct.
 */
async function restoreSourceCertifications(resumeData, person, rowLabel = "", companyName = "") {
  const before = Array.isArray(resumeData?.certifications) ? resumeData.certifications.length : 0;
  const locked = lockSourceCertifications(resumeData, person);
  const after = Array.isArray(locked?.certifications) ? locked.certifications.length : 0;
  if (before === after && locked === resumeData) return { resumeData, status: "" };
  const sourceCerts = certificationsFromSourceText(person?.masterResume || "");
  return {
    resumeData: locked,
    status: `Row ${rowLabel}${companyName}: ${sourceCerts.length} certifications in source, ${after} in resume${
      before !== after ? ` (locked from ${before})` : ""
    }`
  };
}

async function clearOneOffDraft() {
  await chrome.storage.local.remove([ONE_OFF_DRAFT_KEY, LAST_ONE_OFF_ATS_KEY, LAST_ONE_OFF_RESULT_KEY]);
}

async function getOneOffDraft() {
  const data = await chrome.storage.local.get(ONE_OFF_DRAFT_KEY);
  const draft = data[ONE_OFF_DRAFT_KEY];
  if (!draft || typeof draft !== "object") return null;
  if (!draft.resumeData || typeof draft.resumeData !== "object") return null;
  return draft;
}

/**
 * Upsert a queue row for Manual one-off, keyed by normalized JD link (per active person).
 * Returns csvRow for runAutoJob ATS / Apply badge wiring.
 */
async function ensureOneOffQueueJob(meta = {}) {
  const link = normalizeJobLink(meta.jdLink || "");
  const data = await chrome.storage.local.get([QUEUE_KEY, ALL_US_JOBS_KEY]);
  const queue = Array.isArray(data[QUEUE_KEY]) ? data[QUEUE_KEY] : [];
  const allUs = Array.isArray(data[ALL_US_JOBS_KEY]) ? data[ALL_US_JOBS_KEY] : [];
  const person = await getActivePerson().catch(() => null);

  let existing = null;
  if (link) {
    existing =
      queue.find((j) => {
        if (normalizeJobLink(j.jdLink || "") !== link) return false;
        if (person && !jobBelongsToPerson(j, person)) return false;
        return true;
      }) || null;
  }
  if (!existing && meta.csvRow != null && meta.csvRow !== "") {
    existing = queue.find((j) => Number(j.csvRow) === Number(meta.csvRow)) || null;
  }

  const maxRow = Math.max(
    0,
    ...queue.map((j) => Number(j.csvRow) || 0),
    ...allUs.map((j) => Number(j.csvRow) || 0)
  );
  const csvRow = existing?.csvRow != null ? Number(existing.csvRow) : maxRow + 1;
  const title = String(meta.jobTitle || existing?.title || existing?.jobTitle || "").trim();
  const company = String(meta.companyName || existing?.company || existing?.companyName || "").trim();
  const patch = applyQueueJobTiming(
    existing || {},
    {
      csvRow,
      title,
      company,
      jobTitle: title,
      companyName: company,
      jdLink: String(meta.jdLink || existing?.jdLink || "").trim(),
      jdText: String(meta.jdText || existing?.jdText || "").trim(),
      status: "running",
      error: "",
      bidSource: "one-off",
      source: existing?.source || "one-off",
      profileId: meta.profileId || person?.id || existing?.profileId || "",
      applied: Boolean(existing?.applied),
      attempts: Number(existing?.attempts || 0),
      jobDir: existing?.jobDir || ""
    },
    Date.now()
  );

  const nextQueue = existing
    ? queue.map((j) => (Number(j.csvRow) === csvRow ? { ...j, ...patch } : j))
    : [...queue, patch];
  let nextAll = allUs;
  const allIdx = allUs.findIndex((j) => Number(j.csvRow) === csvRow);
  if (allIdx >= 0) {
    nextAll = allUs.map((j, i) => (i === allIdx ? { ...j, ...patch } : j));
  } else if (link) {
    const byLink = allUs.findIndex((j) => {
      if (normalizeJobLink(j.jdLink || "") !== link) return false;
      if (person && !jobBelongsToPerson(j, person)) return false;
      return true;
    });
    if (byLink >= 0) {
      nextAll = allUs.map((j, i) => (i === byLink ? { ...j, ...patch } : j));
    } else {
      nextAll = [...allUs, patch];
    }
  } else {
    nextAll = [...allUs, patch];
  }

  await chrome.storage.local.set({
    [QUEUE_KEY]: nextQueue,
    [ALL_US_JOBS_KEY]: nextAll
  });
  return csvRow;
}

async function rememberApplyHistory(csvRow, entry) {
  const data = await chrome.storage.local.get(APPLY_HISTORY_KEY);
  const map = data[APPLY_HISTORY_KEY] && typeof data[APPLY_HISTORY_KEY] === "object" ? data[APPLY_HISTORY_KEY] : {};
  map[String(csvRow)] = { ...(map[String(csvRow)] || {}), ...entry, updatedAt: Date.now() };
  await chrome.storage.local.set({ [APPLY_HISTORY_KEY]: map });
}

function mergeApplyHistoryIntoJobs(jobs, hist = {}) {
  return (Array.isArray(jobs) ? jobs : []).map((job) => {
    const entry = hist[String(job.csvRow)] || {};
    // History is keyed by row number; only trust it when it points at this job's folder.
    const remembered = entry.jobDir && job.jobDir && entry.jobDir === job.jobDir ? entry : {};
    return {
      ...job,
      resumeName: job.resumeName || remembered.resumeName || "",
      coverName: job.coverName || remembered.coverName || ""
    };
  });
}

async function hydrateQueueFromDisk() {
  const data = await chrome.storage.local.get([QUEUE_KEY, ALL_US_JOBS_KEY, APPLY_HISTORY_KEY]);
  const queue = Array.isArray(data[QUEUE_KEY]) ? data[QUEUE_KEY] : [];
  const allUs = Array.isArray(data[ALL_US_JOBS_KEY]) ? data[ALL_US_JOBS_KEY] : [];
  const hist = data[APPLY_HISTORY_KEY] && typeof data[APPLY_HISTORY_KEY] === "object" ? data[APPLY_HISTORY_KEY] : {};
  const nextQueue = mergeApplyHistoryIntoJobs(await hydrateJobsWithFolders(queue), hist);
  const nextAll = mergeApplyHistoryIntoJobs(await hydrateJobsWithFolders(allUs), hist);
  // Compare both ways so a cleared stale folder (jobDir → "") is saved too.
  const changed =
    nextQueue.some((j, i) => (j.jobDir || "") !== (queue[i]?.jobDir || "")) ||
    nextAll.some((j, i) => (j.jobDir || "") !== (allUs[i]?.jobDir || "")) ||
    nextQueue.some((j, i) => Boolean(j.hasFiles) !== Boolean(queue[i]?.hasFiles)) ||
    nextQueue.some((j, i) => (j.resumeName || "") !== (queue[i]?.resumeName || "")) ||
    nextQueue.some((j, i) => (j.coverName || "") !== (queue[i]?.coverName || ""));
  if (changed) {
    await chrome.storage.local.set({
      [QUEUE_KEY]: nextQueue,
      [ALL_US_JOBS_KEY]: nextAll
    });
    for (const job of nextQueue) {
      if (job?.csvRow != null && job.jobDir) {
        await rememberApplyHistory(job.csvRow, {
          jobDir: job.jobDir,
          jdLink: job.jdLink || "",
          resumeName: job.resumeName || "",
          coverName: job.coverName || ""
        });
      }
    }
  }
  return { queue: nextQueue, allUsJobs: nextAll };
}

async function syncQueueWithSheet() {
  const batchSnap = await chrome.storage.local.get([BATCH_STATE_KEY, "generation_running"]);
  if (batchSnap[BATCH_STATE_KEY] === "running" || batchSnap.generation_running) {
    throw new Error("Pause the batch before Sync with sheet.");
  }

  const { spreadsheetUrl, webAppUrl, sheetTabName } = await getSheetConfig();
  if (!spreadsheetUrl || !webAppUrl) {
    throw new Error("Configure Google Sheet (spreadsheet link and Web App URL) first.");
  }

  await setStatus(`Reading ${sheetTabName || "sheet"}…`);
  const fetched = await fetchSheetRows({
    spreadsheetUrl,
    webAppUrl,
    sheetName: sheetTabName
  });
  const folders = await listJobFoldersFromDisk().catch(() => []);
  const person = await getActivePerson().catch(() => null);
  const data = await chrome.storage.local.get([QUEUE_KEY, ALL_US_JOBS_KEY]);
  const queue = Array.isArray(data[QUEUE_KEY]) ? data[QUEUE_KEY] : [];
  const allUs = Array.isArray(data[ALL_US_JOBS_KEY]) ? data[ALL_US_JOBS_KEY] : [];
  const result = reconcileQueueWithSheetRows({
    queue,
    allUsJobs: allUs,
    sheetRows: fetched.rows,
    folders,
    person,
    belongsToPerson: jobBelongsToPerson
  });

  await chrome.storage.local.set({
    [QUEUE_KEY]: result.queue,
    [ALL_US_JOBS_KEY]: result.allUsJobs
  });
  // Rows the sheet says are Applied → applied-company history (non-fatal).
  await rememberAppliedCompanies(appliedCompanyRowsFromQueue(result.queue, person), "queue");
  for (const job of result.queue) {
    if (job?.csvRow != null && job.jobDir) {
      await rememberApplyHistory(job.csvRow, {
        jobDir: job.jobDir,
        jdLink: job.jdLink || "",
        resumeName: job.resumeName || "",
        coverName: job.coverName || "",
        applied: Boolean(job.applied)
      }).catch(() => {});
    }
  }

  await hydrateQueueFromDisk().catch(() => {});
  const nativeHost = Boolean(getNativePort());
  const status = formatSheetSyncStatus({
    sheetName: fetched.sheetName || sheetTabName,
    counts: result.counts,
    nativeHost
  });
  await setStatus(status);
  const stored = await chrome.storage.local.get([QUEUE_KEY, ALL_US_JOBS_KEY]);
  return {
    ok: true,
    sheetName: fetched.sheetName || sheetTabName,
    counts: result.counts,
    nativeHost,
    status,
    queue: Array.isArray(stored[QUEUE_KEY]) ? stored[QUEUE_KEY] : result.queue,
    allUsJobs: Array.isArray(stored[ALL_US_JOBS_KEY]) ? stored[ALL_US_JOBS_KEY] : result.allUsJobs
  };
}

async function pickTemplateId(jobMeta = {}, person = {}) {
  if (jobMeta.templateId) return jobMeta.templateId;
  // The Resume style picked in Settings for this person wins over the built-in person default.
  const picked = person?.id ? await getPersonTemplateChoice(person.id).catch(() => "") : "";
  if (picked) return picked;
  if (person?.templateId) return person.templateId;
  const stored = await chrome.storage.local.get("selected_template_id");
  return stored.selected_template_id || DEFAULT_TEMPLATE_ID;
}

/** Color chosen for this template. A job that already recorded one keeps it. */
async function pickTemplateAccent(templateId, jobMeta = {}) {
  if (Object.prototype.hasOwnProperty.call(jobMeta, "templateAccent")) {
    return accentById(jobMeta.templateAccent) ? jobMeta.templateAccent : "";
  }
  const stored = await chrome.storage.local.get(TEMPLATE_ACCENT_KEY);
  const map = stored[TEMPLATE_ACCENT_KEY];
  return resolveAccentId(templateId, map && typeof map === "object" ? map : {});
}

/**
 * OpenAI (engine or OPENAI_DOCS=1) or Claude API engine — no ChatGPT/Claude tab.
 * Claude API wins when that engine is selected, even if OPENAI_DOCS=1 is set.
 */
async function resolveApiDocsBackend() {
  const selected = await getStoredAiProvider();
  if (selected === AI_PROVIDERS.CODEX) {
    return {
      aiProvider: AI_PROVIDERS.CODEX,
      label: "Codex",
      session: true,
      envKeyName: "",
      apiKey: "",
      model: CODEX_ACCOUNT_MODEL,
      completeResumeJson: null,
      completeCoverLetter: null
    };
  }
  if (await isClaudeApiDocsEnabled()) {
    const { apiKey, model } = await getClaudeDocsSettings();
    return {
      aiProvider: AI_PROVIDERS.CLAUDE_API,
      label: "Claude API",
      envKeyName: "ANTHROPIC_API_KEY",
      apiKey,
      model,
      completeResumeJson: completeClaudeResumeJson,
      completeCoverLetter: completeClaudeCoverLetter
    };
  }
  if (await isOpenAiDocsEnabled()) {
    const { apiKey, model } = await getOpenAiDocsSettings();
    return {
      aiProvider: AI_PROVIDERS.OPENAI,
      label: "OpenAI",
      envKeyName: "OPENAI_API_KEY",
      apiKey,
      model,
      completeResumeJson,
      completeCoverLetter
    };
  }
  return null;
}

async function getAtsRewriteMax() {
  const stored = await chrome.storage.local.get(ATS_REWRITE_MAX_KEY).catch(() => ({}));
  return normalizeAtsRewriteMax(stored?.[ATS_REWRITE_MAX_KEY]);
}

/**
 * Up to two same-chat rewrites (Settings: Extra resume rewrites; 0 = none) while the local score is under 90 or the three
 * most recent roles are short on bullets or metrics, then a local term enforce.
 * Identity, employers, dates, education, and certifications stay on the pre-rewrite JSON.
 */
async function raiseResumeAts({ resumeData, person, jobMeta, roleTrack, rowLabel, rewrite }) {
  const atsJd = jobMeta.jdText || "";
  const atsTitle = jobMeta.jobTitle || jobMeta.title || "";
  const atsCompany = jobMeta.companyName || jobMeta.company || "";
  const scoreOpts = { jdText: atsJd, jobTitle: atsTitle, roleTrack, companyName: atsCompany };

  let data = resumeData;
  let atsEvaluation = evaluateAtsScore(data, scoreOpts);
  const boosted = boostResumeForAts(data, scoreOpts);
  if (boosted.changed) {
    data = lockSourceCertifications(boosted.data, person);
    atsEvaluation = evaluateAtsScore(data, scoreOpts);
    await setStatus(`ATS cleanup → ${atsEvaluation.score}/100 (${atsEvaluation.grade}).`);
  }
  const atsFirstScore = Number(atsEvaluation?.score);
  let atsRetried = false;
  const lockedSnapshot = data;
  const maxRewrites = await getAtsRewriteMax();

  const needsRewrite = () =>
    shouldRetryAtsScore(atsEvaluation?.score) || recentRolesDepthGaps(data).length > 0;

  for (let attempt = 1; attempt <= maxRewrites && needsRewrite(); attempt += 1) {
    if (batchControl.skipCurrent || batchControl.stop) break;
    if (typeof rewrite !== "function") break;
    atsRetried = true;
    const gaps = recentRolesDepthGaps(data);
    await setStatus(
      `Row ${rowLabel}${jobMeta.companyName}: ATS ${atsEvaluation.score}/100 — project-bank retry ${attempt}/${maxRewrites}…`
    );
    try {
      const retryRaw = await rewrite(
        buildAtsScoreRetryPrompt(data, atsEvaluation, { ...scoreOpts, depthGaps: gaps })
      );
      let improved = restoreLockedResumeFields(
        lockSourceCertifications(extractResumeJson(retryRaw), person),
        lockedSnapshot
      );
      improved = lockSourceCertifications(improved, person);
      if (!(isUsableResumeJson(improved) || isMinimallySaveableResume(improved))) continue;
      const nextEval = evaluateAtsScore(improved, scoreOpts);
      const beforeBullets = totalExperienceBullets(data);
      const beforeGaps = gaps.length;
      const afterGaps = recentRolesDepthGaps(improved).length;
      const bulletsOk = totalExperienceBullets(improved) >= beforeBullets * 0.8;
      const scoreUp = nextEval.score > atsEvaluation.score;
      const depthBetter = afterGaps < beforeGaps && nextEval.score >= atsEvaluation.score;
      if (bulletsOk && (scoreUp || depthBetter)) {
        data = improved;
        atsEvaluation = nextEval;
        await setStatus(`ATS retry → ${atsEvaluation.score}/100 (${atsEvaluation.grade}).`);
      } else {
        await setStatus("ATS retry was not higher — keeping the previous resume.");
      }
    } catch (err) {
      await setStatus(`ATS retry skipped (${err?.message || "failed"}). Keeping resume.`);
      break;
    }
  }

  if (shouldRetryAtsScore(atsEvaluation?.score) && !batchControl.skipCurrent && !batchControl.stop) {
    const enforced = enforceAtsTerms(data, scoreOpts);
    if (enforced.changed) {
      data = lockSourceCertifications(
        restoreLockedResumeFields(enforced.data, lockedSnapshot),
        person
      );
      atsEvaluation = evaluateAtsScore(data, scoreOpts);
      await setStatus(`ATS enforce → ${atsEvaluation.score}/100 (${atsEvaluation.grade}).`);
    }
  }

  data = lockSourceCertifications(restoreLockedResumeFields(data, lockedSnapshot), person);
  return { resumeData: data, atsEvaluation, atsFirstScore, atsRetried };
}

/**
 * Same pipeline as runAutoJob, but resume JSON and the cover letter come from
 * Codex (logged-in ChatGPT account) or the OpenAI / Anthropic API. No composer tab.
 */
async function runAutoJobViaApi(
  jobMeta,
  { draftOnly = false, backend: givenBackend = null, progress = null } = {}
) {
  const backend = givenBackend || (await resolveApiDocsBackend());
  const stage = progress && typeof progress === "object" ? progress : {};
  const codexThread = { conversationId: "", parentMessageId: "", tabId: null };
  if (backend?.session) {
    backend.completeResumeJson = ({ prompt }) =>
      askCodexForFiles(prompt, codexThread, { timeoutMs: CODEX_RESUME_TIMEOUT_MS, kind: "resume" });
    backend.completeCoverLetter = ({ prompt }) =>
      askCodexForFiles(prompt, codexThread, { timeoutMs: CODEX_COVER_TIMEOUT_MS, kind: "cover" });
  } else if (!backend?.apiKey) {
    const keyName = backend?.envKeyName || "OPENAI_API_KEY or ANTHROPIC_API_KEY";
    const label = backend?.label || "API";
    throw new Error(
      `${label} key is missing. Add ${keyName} to the extension .env, then reload the extension.`
    );
  }
  const {
    apiKey,
    model,
    label,
    aiProvider,
    completeResumeJson: completeJson,
    completeCoverLetter: completeCover
  } = backend;

  const jdLink = String(jobMeta.jdLink || "").trim();
  const shouldProbe = Boolean(jdLink) && !isManualOneOffJob(jobMeta);
  if (shouldProbe && (batchControl.skipCurrent || batchControl.stop)) {
    throw new Error("__SKIP__");
  }

  const inflightProbe = shouldProbe ? takeInflightInactiveProbe(jobMeta) : null;
  const probePromise = shouldProbe
    ? inflightProbe || probeJobLinkInactiveAndClose(jdLink)
    : Promise.resolve(null);
  if (shouldProbe && !inflightProbe) void probePromise.catch(() => {});

  const rowPrefix = jobMeta.csvRow != null ? `Row ${jobMeta.csvRow}: ` : "";
  if (shouldProbe) {
    await setStatus(
      inflightProbe
        ? `${rowPrefix}finishing active/inactive check…`
        : `${rowPrefix}checking if job is active…`
    );
  }

  const inactiveProbe = await probePromise;
  if (shouldProbe) {
    if (batchControl.skipCurrent || batchControl.stop) throw new Error("__SKIP__");
    if (inactiveProbe?.siteBlocked) throw siteBlockedError(jobMeta.jdLink, inactiveProbe.tabId);
    if (inactiveProbe?.unavailable) {
      throw new Error(`__INACTIVE_SKIP__:${inactiveProbe.detail || "inactive job"}`);
    }
    if (inactiveProbe?.alreadyApplied) {
      throw new Error(
        `__ALREADY_APPLIED_SKIP__:${inactiveProbe.detail || "You've already applied to this job"}`
      );
    }
  }
  // A ChatGPT fallback for this row does not need to open the posting again.
  if (shouldProbe) stage.probed = true;

  const person = await getActivePerson();
  const sessionRoleTrack = await getSessionRoleTrack();
  const personRoleTrack = resolveRoleTrackForPerson(person);
  const roleTrack = resolveEffectiveRoleTrack(person, sessionRoleTrack);
  const trackStatus = formatRoleTrackStatus(roleTrack, {
    sessionOverride: sessionRoleTrack,
    personTrack: personRoleTrack
  });
  const experienceRules = await activatePersonExperienceRules(person);
  if (experienceRules?.roles?.length) {
    await setStatus(
      `Validating experience employers for ${person.name || person.label}: ${formatRequiredEmployersList(experienceRules)}`
    );
  } else {
    await setStatus(
      `Warning: no required employers configured for ${person.name || person.label} — incomplete experience may be saved. Add them in the person editor.`
    );
  }

  const profileId = jobMeta.profileId || person.id;
  const humanizeMode = await getStrongHumanizeMode();
  const strongHumanize = shouldApplyStrongHumanize(humanizeMode, {
    jdLink: jobMeta.jdLink || "",
    site: jobMeta.board || jobMeta.source || ""
  });
  const prompt = await buildPrompt(profileId, jobMeta.jdText || "", {
    jobTitle: jobMeta.jobTitle || "",
    companyName: jobMeta.companyName || "",
    masterResume: person.masterResume || "",
    roleTrack,
    sessionRoleTrack,
    jdLink: jobMeta.jdLink || "",
    site: jobMeta.board || "",
    strongHumanizeMode: humanizeMode,
    additionalPrompt: jobMeta.additionalPrompt || ""
  });

  const rowLabel = jobMeta.csvRow != null ? `${jobMeta.csvRow} · ` : "";
  await setStatus(
    `Row ${rowLabel}${jobMeta.companyName}: Track ${trackStatus}${
      strongHumanize ? " · strong humanize" : ""
    } · ${label} resume…`
  );

  if (batchControl.skipCurrent || batchControl.stop) {
    throw new Error("__SKIP__");
  }

  let rawOutput = "";
  let resumeData =
    isUsableResumeJson(jobMeta.harvestedResume) || isMinimallySaveableResume(jobMeta.harvestedResume)
      ? jobMeta.harvestedResume
      : null;
  if (resumeData) {
    rawOutput = JSON.stringify(resumeData);
    await setStatus(
      `Row ${rowLabel}${jobMeta.companyName}: resume JSON already available (${resumeData.experience?.length || 0} jobs). Saving files…`
    );
  }

  for (
    let attempt = 1;
    attempt <= MAX_JSON_ATTEMPTS &&
    !isUsableResumeJson(resumeData) &&
    !isMinimallySaveableResume(resumeData);
    attempt += 1
  ) {
    if (batchControl.skipCurrent || batchControl.stop) throw new Error("__SKIP__");
    const isFirst = attempt === 1;
    const retryPrompt = isFirst ? prompt : buildJsonRetryPrompt(resumeData);
    await setStatus(
      isFirst
        ? `Row ${rowLabel}${jobMeta.companyName}: ${label} resume JSON…`
        : `Row ${rowLabel}${jobMeta.companyName}: ${label} resume retry (${attempt}/${MAX_JSON_ATTEMPTS})…`
    );
    rawOutput = await completeJson({ apiKey, model, prompt: retryPrompt });
    resumeData = extractResumeJson(rawOutput);
    if (isUsableResumeJson(resumeData) || isMinimallySaveableResume(resumeData)) break;
    const missingCos = missingExperienceCompanies(resumeData);
    if (missingCos.length && attempt < MAX_JSON_ATTEMPTS) {
      await setStatus(
        `Row ${rowLabel}${jobMeta.companyName}: experience missing ${missingCos.join(", ")} — re-prompting…`
      );
    }
  }

  if (!isUsableResumeJson(resumeData) && !isMinimallySaveableResume(resumeData)) {
    throw new Error(describeUnusableResume(rawOutput, resumeData));
  }

  {
    const certRestore = await restoreSourceCertifications(resumeData, person, rowLabel, jobMeta.companyName);
    resumeData = certRestore.resumeData;
    if (certRestore.status) await setStatus(certRestore.status);
  }

  {
    const jd = jobMeta.jdText || "";
    const required = jdRequiredSkills(jd, roleTrack);
    if (required.length) {
      resumeData = enforceJdSkills(resumeData, jd, roleTrack);
      await setStatus(`JD skills enforced (${trackStatus}): ${required.map((p) => p.name).join(", ")}`);
      const gaps = rolesMissingJdSkills(resumeData, jd, { roles: 2, minBullets: 2, roleTrack });
      if (gaps.length && !batchControl.skipCurrent && !batchControl.stop) {
        await setStatus(
          `Row ${rowLabel}${jobMeta.companyName}: ${gaps
            .map((g) => `${g.company} proves ${g.covered}/${g.need}`)
            .join(", ")} — one ${label} re-prompt for JD-skill bullets…`
        );
        try {
          const bulletsRaw = await completeJson({
            apiKey,
            model,
            prompt: buildJdSkillsRetryPrompt(resumeData, jd, { roles: 2, minBullets: 3, roleTrack })
          });
          const improved = lockSourceCertifications(
            enforceJdSkills(extractResumeJson(bulletsRaw), jd, roleTrack),
            person
          );
          if (isUsableResumeJson(improved) || isMinimallySaveableResume(improved)) {
            const before = rolesMissingJdSkills(resumeData, jd, { roles: 2, minBullets: 2, roleTrack }).length;
            const after = rolesMissingJdSkills(improved, jd, { roles: 2, minBullets: 2, roleTrack }).length;
            if (after <= before && totalExperienceBullets(improved) >= totalExperienceBullets(resumeData) * 0.8) {
              resumeData = improved;
              await setStatus(
                after === 0
                  ? "JD-skill bullets added to both recent roles."
                  : `JD-skill bullets improved (${before} → ${after} roles short).`
              );
            } else {
              await setStatus("Re-prompt was weaker than the original — keeping the first resume.");
            }
          }
        } catch (err) {
          await setStatus(`JD-skill re-prompt skipped (${err?.message || "failed"}). Keeping resume.`);
        }
      }
    }
  }

  const raised = await raiseResumeAts({
    resumeData,
    person,
    jobMeta,
    roleTrack,
    rowLabel,
    rewrite: async (prompt) => completeJson({ apiKey, model, prompt })
  });
  resumeData = raised.resumeData;
  const atsEvaluation = raised.atsEvaluation;
  // Resume JSON accepted — later failures are files / sheet, not AI generation.
  stage.aiDone = true;
  if (jobMeta.csvRow != null) {
    const atsPatch = {
      atsScore: atsEvaluation.score,
      atsGrade: atsEvaluation.grade,
      atsFirstScore: raised.atsFirstScore,
      atsRetried: raised.atsRetried,
      atsEvaluation
    };
    if (draftOnly) atsPatch.status = "draft";
    await updateQueueJob(jobMeta.csvRow, atsPatch);
  }

  const resumeFilePrefix = normalizeResumeFilePrefix(
    jobMeta.resumeFilePrefix || person.resumeFilePrefix,
    person.name || person.label || resumeData?.name || ""
  );
  const templateIdForJob = await pickTemplateId(jobMeta, person);
  const enrichedMeta = {
    ...jobMeta,
    templateId: templateIdForJob,
    templateAccent: await pickTemplateAccent(templateIdForJob, jobMeta),
    resumeFilePrefix,
    personName: person.name || person.label || "",
    outputDir: await resolveOutputDir(jobMeta.outputDir || ""),
    roleTrack,
    sessionRoleTrack
  };

  if (draftOnly) {
    await rememberCodexFileThread(jobMeta, profileId, person, codexThread);
    const codexTabId = typeof codexThread.tabId === "number" ? codexThread.tabId : null;
    const codexChatId = String(codexThread.conversationId || "");
    await persistOneOffDraft({
      resumeData,
      jobMeta: enrichedMeta,
      atsEvaluation,
      templateId: enrichedMeta.templateId,
      aiTabId: codexTabId,
      aiChatId: codexChatId,
      aiProvider
    });
    await persistOneOffResult({
      ok: true,
      draft: true,
      jdLink: enrichedMeta.jdLink,
      csvRow: enrichedMeta.csvRow,
      atsScore: atsEvaluation.score,
      atsGrade: atsEvaluation.grade,
      atsEvaluation
    });
    await setStatus(
      `Draft ready (${resumeData.name || "ok"}) · ATS ${atsEvaluation.score}/100 (${atsEvaluation.grade}). Review preview, then Confirm.`
    );
    return {
      draft: true,
      resumeData,
      atsEvaluation,
      enrichedMeta,
      aiTabId: codexTabId,
      aiChatId: codexChatId,
      aiProvider,
      status: `Draft ready · ATS ${atsEvaluation.score}/100 (${atsEvaluation.grade})`
    };
  }

  await setStatus(
    `JSON accepted (${resumeData.name || "ok"}) · ATS ${atsEvaluation.score}/100 (${atsEvaluation.grade}). Saving jd.txt + PDF…`
  );

  const result = await saveResumeAndCoverLetter(
    null,
    JSON.stringify(resumeData, null, 2),
    resumeData,
    enrichedMeta,
    {
      runCoverLetter: !isManualOneOffJob(enrichedMeta),
      fetchCoverLetter: (coverPrompt) => completeCover({ apiKey, model, prompt: coverPrompt }),
      // Codex: a letter still failing after one retry (cut off, timeout, empty) is written in the
      // ChatGPT tab (this row only).
      fallbackCoverLetter: backend?.session ? (coverPrompt) => writeCoverLetterInChatGptTab(coverPrompt) : null
    }
  );

  try {
    const found = await chrome.downloads.search({
      query: [result.savedDir.split("/").pop() || "jd.txt"],
      limit: 5,
      orderBy: ["-startTime"]
    });
    if (!found?.length) {
      await setStatus(
        `${result.status} — WARNING: Chrome Downloads may have blocked files. Check the Downloads shelf / allow downloads.`
      );
    }
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    // ignore
  }

  await rememberCodexFileThread(enrichedMeta, profileId, person, codexThread);
  return {
    ...result,
    atsEvaluation,
    aiTabId: typeof codexThread.tabId === "number" ? codexThread.tabId : null,
    aiChatId: String(codexThread.conversationId || ""),
    aiProvider,
    profileId
  };
}

/** Queue-row fields naming the engine that built the files (ChatGPT after a Codex fallback). */
function rowEngineFields(result) {
  const fields = { codexFallback: Boolean(result?.codexFallback) };
  if (result?.aiProvider) fields.aiProvider = normalizeAiProvider(result.aiProvider);
  if (result?.codexFallback) fields.codexError = String(result.codexError || "");
  return fields;
}

/**
 * Fully automatic — ONE new ChatGPT chat per position:
 * resume (with JD) → [optional draft stop] → save files → (batch) cover letter in the same chat.
 * @param {object} jobMeta
 * @param {{ draftOnly?: boolean }} [opts] When draftOnly, harvest + ATS only — no PDFs/sheet.
 */
async function runAutoJob(jobMeta, { draftOnly = false, forceProvider = "" } = {}) {
  // Duplicate / coverage first — never spend ChatGPT time on a job link we already bid.
  const preSkipReason = await getPreGenerateSkipReason(jobMeta);
  if (preSkipReason) {
    throw new Error(`__DUPLICATE_SKIP__:${preSkipReason}`);
  }
  const forced = forceProvider ? normalizeAiProvider(forceProvider) : "";
  if (forced) {
    return runAutoJobWithProvider(jobMeta, { draftOnly, forceProvider: forced });
  }
  // A normal row always starts on the stored engine: a Codex → ChatGPT fallback override
  // from an earlier row must never leak into this one (seen 2026-11-29: one person's rows all
  // built in the ChatGPT tab with Codex selected).
  rowAiProviderOverride = "";
  const apiBackend = await resolveApiDocsBackend();
  if (apiBackend) {
    const progress = { probed: false, aiDone: false };
    try {
      return await runAutoJobViaApi(jobMeta, { draftOnly, backend: apiBackend, progress });
    } catch (err) {
      // Codex could not build this row → build it in the ChatGPT tab (this row only;
      // the stored engine stays Codex). Skip / stop / closed / file errors never fall back.
      if (shouldFallbackCodexToChatgpt(err, apiBackend, batchControl, progress)) {
        const reason = codexFailureReason(err);
        const rowLabel = jobMeta.csvRow != null ? `Row ${jobMeta.csvRow}` : "This job";
        await setStatus(`${rowLabel}: Codex failed (${reason}) — building with ChatGPT for this row…`);
        try {
          const result = await runAutoJobWithProvider(jobMeta, {
            draftOnly,
            forceProvider: AI_PROVIDERS.CHATGPT,
            skipProbe: progress.probed
          });
          return {
            ...result,
            aiProvider: AI_PROVIDERS.CHATGPT,
            codexFallback: true,
            codexError: reason
          };
        } catch (fallbackErr) {
          const error = attachAiContextToError(fallbackErr, {});
          error.codexFallback = true;
          error.codexError = reason;
          throw error;
        }
      }
      if (err?.aiChatId) throw err;
      const stored = await chrome.storage.local
        .get(["last_ai_chat_id", "last_ai_provider"])
        .catch(() => ({}));
      if (
        normalizeAiProvider(stored?.last_ai_provider) === AI_PROVIDERS.CODEX &&
        stored?.last_ai_chat_id
      ) {
        throw attachAiContextToError(err, {
          aiChatId: String(stored.last_ai_chat_id),
          aiProvider: AI_PROVIDERS.CODEX
        });
      }
      throw err;
    }
  }
  return runAutoJobWithProvider(jobMeta, { draftOnly });
}

/**
 * Chat-tab build (ChatGPT / Claude composer). With `forceProvider` every helper of this
 * row reads that engine (rowAiProviderOverride) instead of the stored one; reset in finally.
 */
async function runAutoJobWithProvider(jobMeta, { draftOnly = false, forceProvider = "", skipProbe = false } = {}) {
  const forced = forceProvider ? normalizeAiProvider(forceProvider) : "";
  if (!forced) return runAutoJobInAiTab(jobMeta, { draftOnly, skipProbe });
  const previous = rowAiProviderOverride;
  rowAiProviderOverride = forced;
  try {
    return await runAutoJobInAiTab(jobMeta, { draftOnly, skipProbe, provider: forced });
  } finally {
    // Overlapping forced rows could otherwise restore each other's override and leave it stuck.
    rowAiProviderOverride = previous && previous !== forced ? previous : "";
  }
}

async function runAutoJobInAiTab(jobMeta, { draftOnly = false, skipProbe = false, provider: givenProvider = "" } = {}) {
  const jdLink = String(jobMeta.jdLink || "").trim();
  // Manual bid / one-off: user already verified the posting — skip live active/inactive probe.
  const shouldProbe = Boolean(jdLink) && !isManualOneOffJob(jobMeta);
  if (shouldProbe && (batchControl.skipCurrent || batchControl.stop)) {
    throw new Error("__SKIP__");
  }
  // Codex fallback: the Codex attempt already checked the posting — only reset the chat.
  const runProbe = shouldProbe && !skipProbe;

  const inflightProbe = runProbe ? takeInflightInactiveProbe(jobMeta) : null;
  const probePromise = runProbe
    ? inflightProbe || probeJobLinkInactiveAndClose(jdLink)
    : Promise.resolve(null);
  if (runProbe && !inflightProbe) void probePromise.catch(() => {});

  const rowPrefix = jobMeta.csvRow != null ? `Row ${jobMeta.csvRow}: ` : "";
  if (runProbe) {
    await setStatus(
      inflightProbe
        ? `${rowPrefix}finishing active/inactive check — AI chat is resetting alongside it…`
        : `${rowPrefix}checking if job is active — deleting the last AI chat and opening a new one…`
    );
  }

  const provider = givenProvider ? normalizeAiProvider(givenProvider) : await getStoredAiProvider();
  const providerLabel = aiProviderLabel(provider);
  let reusePreparedChat = false;
  // Manual Bid never continues the chat already on screen.
  if (draftOnly || isManualOneOffJob(jobMeta)) {
    await resetAiHistoryForNewWorkflow("manual bid");
    reusePreparedChat = true;
    workflowBlankChatReady = false;
  }
  const [inactiveProbe, tab] = await Promise.all([
    probePromise,
    ensureAiTab(provider).then(async (aiTab) => {
      if (shouldProbe && typeof aiTab?.id === "number") {
        const prepared = await prepareBlankAiChatAlongsideProbe(aiTab.id, provider);
        reusePreparedChat = Boolean(prepared?.blank);
      }
      if (workflowBlankChatReady && typeof aiTab?.id === "number") {
        const blank = await isBlankFreshAiChat(aiTab.id, provider).catch(() => false);
        if (blank) reusePreparedChat = true;
        workflowBlankChatReady = false;
      }
      return aiTab;
    })
  ]);
  if (shouldProbe) {
    if (batchControl.skipCurrent || batchControl.stop) throw new Error("__SKIP__");
    if (inactiveProbe?.siteBlocked) throw siteBlockedError(jobMeta.jdLink, inactiveProbe.tabId);
    if (inactiveProbe?.unavailable) {
      throw new Error(`__INACTIVE_SKIP__:${inactiveProbe.detail || "inactive job"}`);
    }
    if (inactiveProbe?.alreadyApplied) {
      throw new Error(
        `__ALREADY_APPLIED_SKIP__:${inactiveProbe.detail || "You've already applied to this job"}`
      );
    }
  }
  if (!tab || typeof tab.id !== "number") {
    throw new Error(`Open ${providerLabel} in a browser tab first.`);
  }
  let jobAiChatId = "";

  try {
  const person = await getActivePerson();
  const sessionRoleTrack = await getSessionRoleTrack();
  const personRoleTrack = resolveRoleTrackForPerson(person);
  const roleTrack = resolveEffectiveRoleTrack(person, sessionRoleTrack);
  const trackStatus = formatRoleTrackStatus(roleTrack, {
    sessionOverride: sessionRoleTrack,
    personTrack: personRoleTrack
  });
  const experienceRules = await activatePersonExperienceRules(person);
  if (experienceRules?.roles?.length) {
    await setStatus(
      `Validating experience employers for ${person.name || person.label}: ${formatRequiredEmployersList(experienceRules)}`
    );
  } else {
    await setStatus(
      `Warning: no required employers configured for ${person.name || person.label} — incomplete experience may be saved. Add them in the person editor.`
    );
  }

  const profileId = jobMeta.profileId || person.id;
  const humanizeMode = await getStrongHumanizeMode();
  const strongHumanize = shouldApplyStrongHumanize(humanizeMode, {
    jdLink: jobMeta.jdLink || "",
    site: jobMeta.board || jobMeta.source || ""
  });
  const prompt = await buildPrompt(profileId, jobMeta.jdText || "", {
    jobTitle: jobMeta.jobTitle || "",
    companyName: jobMeta.companyName || "",
    masterResume: person.masterResume || "",
    roleTrack,
    sessionRoleTrack,
    jdLink: jobMeta.jdLink || "",
    site: jobMeta.board || "",
    strongHumanizeMode: humanizeMode,
    additionalPrompt: jobMeta.additionalPrompt || ""
  });

  await setStatus(
    `Row ${jobMeta.csvRow != null ? jobMeta.csvRow + " · " : ""}${jobMeta.companyName}: Track ${trackStatus}${
      strongHumanize ? " · strong humanize" : ""
    } · ${reusePreparedChat ? "using the fresh" : "opening ONE new"} ${providerLabel} chat…`
  );

  if (batchControl.skipCurrent || batchControl.stop) {
    throw new Error("__SKIP__");
  }

  // Step A: new chat + resume JSON (JD is already inside the prompt via {JD}).
  // After ChatGPT finishes, wait for the page "JSON ready" flag (set by the
  // content script after a settle delay) and generate files — do NOT spam
  // "not usable / retry" prompts when complete JSON is already on screen.
  lastUsableResumeData = null;
  const rowLabel = jobMeta.csvRow != null ? `${jobMeta.csvRow} · ` : "";
  let rawOutput = "";
  let resumeData =
    isUsableResumeJson(jobMeta.harvestedResume) || isMinimallySaveableResume(jobMeta.harvestedResume)
      ? jobMeta.harvestedResume
      : null;
  const promptStartedAt = Date.now();

  if (resumeData) {
    rawOutput = JSON.stringify(resumeData);
    await setStatus(
      `Row ${rowLabel}${jobMeta.companyName}: resume JSON already on screen (${resumeData.experience?.length || 0} jobs). Saving files…`
    );
  }

  for (let attempt = 1; attempt <= MAX_JSON_ATTEMPTS && !isUsableResumeJson(resumeData) && !isMinimallySaveableResume(resumeData); attempt += 1) {
    const isFirst = attempt === 1;

    // Before any follow-up prompt: settle + harvest. Never re-prompt if ready.
    if (!isFirst) {
      await setStatus(
        `Row ${rowLabel}${jobMeta.companyName}: waiting for JSON ready flag (no re-prompt yet)…`
      );
      const already = await waitForJsonReadyFlag(tab.id, {
        since: promptStartedAt,
        timeoutMs: 8000
      });
      if (isUsableResumeJson(already)) {
        resumeData = already;
        rawOutput = JSON.stringify(already);
        await setStatus(
          `Row ${rowLabel}${jobMeta.companyName}: JSON ready (${already.experience?.length || 0} jobs). ${
            draftOnly ? "Preparing draft…" : "Saving files…"
          }`
        );
        break;
      }
      // Still nothing usable — only then one clean re-prompt.
      const gapHint = describeResumeGaps(resumeData || already);
      await setStatus(
        `Row ${rowLabel}${jobMeta.companyName}: no ready JSON yet — one re-prompt (${attempt}/${MAX_JSON_ATTEMPTS})${
          gapHint ? ` [${gapHint}]` : ""
        }…`
      );
    }

    const retryPrompt = isFirst ? prompt : buildJsonRetryPrompt(resumeData);
    // Cooldown often already left a blank chat — reusing it avoids a second
    // "Rewrite … Resume" sidebar entry for the same job.
    let openNewChat = isFirst && !reusePreparedChat;
    if (isFirst && (await isBlankFreshAiChat(tab.id, provider))) {
      openNewChat = false;
      await setStatus(
        `Row ${rowLabel}${jobMeta.companyName}: blank ${providerLabel} chat ready — sending resume (no second New chat)…`
      );
    }
    rawOutput = await automateChatGpt(tab.id, retryPrompt, {
      newChat: openNewChat,
      expectResumeJson: true,
      statusLabel: openNewChat
        ? `Chat 1/1 · resume JSON (${jobMeta.companyName || "job"})…`
        : isFirst
          ? `Same blank chat · resume JSON (${jobMeta.companyName || "job"})…`
          : `Same chat · retry resume JSON (${jobMeta.companyName || "job"})…`
    });

    // Persist chat id as soon as the first resume message creates the conversation
    // so a later failure can delete it before batch retry (avoids twin "Rewrite…" chats).
    if (isFirst) {
      jobAiChatId = await rememberAiChatFromTab(tab.id, provider);
      await dismissEmptyNewChatStubs(tab.id, provider, { keepChatId: jobAiChatId }).catch(
        () => 0
      );
    }

    if (batchControl.skipCurrent || batchControl.stop) {
      throw new Error("__SKIP__");
    }

    resumeData = extractResumeJson(rawOutput);
    if (
      !isUsableResumeJson(resumeData) &&
      !isMinimallySaveableResume(resumeData) &&
      (isUsableResumeJson(lastUsableResumeData) || isMinimallySaveableResume(lastUsableResumeData))
    ) {
      resumeData = lastUsableResumeData;
    }
    if (!isUsableResumeJson(resumeData) && !isMinimallySaveableResume(resumeData)) {
      await setStatus(
        `Row ${rowLabel}${jobMeta.companyName}: post-reply settle — checking JSON ready flag…`
      );
      const harvested = await waitForJsonReadyFlag(tab.id, {
        since: promptStartedAt,
        timeoutMs: 10000
      });
      if (isUsableResumeJson(harvested) || isMinimallySaveableResume(harvested)) {
        resumeData = harvested;
      }
    }
    // JSON markers on screen but still unusable → harvest harder, do NOT re-prompt
    // (re-prompts push the good JSON up the chat and make recognition worse).
    if (!isUsableResumeJson(resumeData) && !isMinimallySaveableResume(resumeData)) {
      const deep = await tryRecognizeResumeOnPage(tab.id);
      if (isUsableResumeJson(deep) || isMinimallySaveableResume(deep)) resumeData = deep;
    }
    if (isUsableResumeJson(resumeData) || isMinimallySaveableResume(resumeData)) break;

    // Missing fixed employers: allow a targeted re-prompt (do not treat as "JSON visible → done").
    const missingCos = missingExperienceCompanies(resumeData);
    if (missingCos.length && attempt < MAX_JSON_ATTEMPTS) {
      await setStatus(
        `Row ${rowLabel}${jobMeta.companyName}: experience missing ${missingCos.join(", ")} — re-prompting…`
      );
      continue;
    }

    // Only skip further re-prompt when there is resume-shaped JSON but the gap is
    // not a missing-employer issue (parse/stub problems harvest better than re-prompt).
    const pageHasJsonMarkers = /"experience"|"profile"|"technicalSummary"/.test(
      String(rawOutput || "")
    );
    if (pageHasJsonMarkers) {
      await setStatus(
        `Row ${rowLabel}${jobMeta.companyName}: JSON visible — skipping re-prompt, final harvest…`
      );
      break;
    }
  }

  if (!isUsableResumeJson(resumeData) && !isMinimallySaveableResume(resumeData)) {
    const lastChance = await waitForJsonReadyFlag(tab.id, {
      since: promptStartedAt,
      timeoutMs: 10000
    });
    if (isUsableResumeJson(lastChance) || isMinimallySaveableResume(lastChance)) {
      resumeData = lastChance;
    }
  }
  if (
    !isUsableResumeJson(resumeData) &&
    !isMinimallySaveableResume(resumeData) &&
    (isUsableResumeJson(lastUsableResumeData) || isMinimallySaveableResume(lastUsableResumeData))
  ) {
    resumeData = lastUsableResumeData;
  }
  if (!isUsableResumeJson(resumeData) && !isMinimallySaveableResume(resumeData)) {
    try {
      const stored = await chrome.storage.local.get(["chatgpt_harvested_resume"]);
      if (isUsableResumeJson(stored.chatgpt_harvested_resume) || isMinimallySaveableResume(stored.chatgpt_harvested_resume)) {
        resumeData = stored.chatgpt_harvested_resume;
      } else {
        const person = await getActivePerson().catch(() => null);
        const scoped = await getStoredResumeJson(person?.id || "");
        if (isUsableResumeJson(scoped) || isMinimallySaveableResume(scoped)) {
          resumeData = scoped;
        }
      }
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      // ignore
    }
  }
  // JSON visibly on screen but still not accepted — keep deep-harvesting before ERROR.
  if (!isUsableResumeJson(resumeData) && !isMinimallySaveableResume(resumeData)) {
    await setStatus(
      `Row ${rowLabel}${jobMeta.companyName}: JSON still not accepted — final deep harvest…`
    );
    for (let i = 0; i < 5; i += 1) {
      const deep = await tryRecognizeResumeOnPage(tab.id);
      if (isUsableResumeJson(deep) || isMinimallySaveableResume(deep)) {
        resumeData = deep;
        break;
      }
      const fromRaw = extractResumeJson(rawOutput);
      if (isUsableResumeJson(fromRaw) || isMinimallySaveableResume(fromRaw)) {
        resumeData = fromRaw;
        break;
      }
      await sleep(1500);
    }
  }

  if (!isUsableResumeJson(resumeData) && !isMinimallySaveableResume(resumeData)) {
    throw new Error(describeUnusableResume(rawOutput, resumeData));
  }

  {
    const certRestore = await restoreSourceCertifications(
      resumeData,
      person,
      jobMeta.csvRow != null ? `${jobMeta.csvRow} · ` : "",
      jobMeta.companyName
    );
    resumeData = certRestore.resumeData;
    if (certRestore.status) await setStatus(certRestore.status);
  }

  // ChatGPT drops JD-required Salesforce products even when the prompt forbids
  // it, and a person's saved prompt may predate that rule — enforce it here.
  {
    const jd = jobMeta.jdText || "";
    const required = jdRequiredSkills(jd, roleTrack);
    if (required.length) {
      resumeData = enforceJdSkills(resumeData, jd, roleTrack);
      await setStatus(`JD skills enforced (${trackStatus}): ${required.map((p) => p.name).join(", ")}`);

      const gaps = rolesMissingJdSkills(resumeData, jd, { roles: 2, minBullets: 2, roleTrack });
      if (gaps.length && !batchControl.skipCurrent && !batchControl.stop) {
        await setStatus(
          `Row ${rowLabel}${jobMeta.companyName}: ${gaps
            .map((g) => `${g.company} proves ${g.covered}/${g.need}`)
            .join(", ")} — one re-prompt for JD-skill bullets…`
        );
        try {
          const bulletsRaw = await automateChatGpt(
            tab.id,
            buildJdSkillsRetryPrompt(resumeData, jd, { roles: 2, minBullets: 3, roleTrack }),
            {
              newChat: false,
              expectResumeJson: true,
              statusLabel: `Same chat · JD-skill bullets (${jobMeta.companyName || "job"})…`
            }
          );
          const improved = lockSourceCertifications(
            enforceJdSkills(extractResumeJson(bulletsRaw), jd, roleTrack),
            person
          );
          if (isUsableResumeJson(improved) || isMinimallySaveableResume(improved)) {
            const before = rolesMissingJdSkills(resumeData, jd, { roles: 2, minBullets: 2, roleTrack }).length;
            const after = rolesMissingJdSkills(improved, jd, { roles: 2, minBullets: 2, roleTrack }).length;
            if (after <= before && totalExperienceBullets(improved) >= totalExperienceBullets(resumeData) * 0.8) {
              resumeData = improved;
              await setStatus(
                after === 0
                  ? "JD-skill bullets added to both recent roles."
                  : `JD-skill bullets improved (${before} → ${after} roles short).`
              );
            } else {
              await setStatus("Re-prompt was weaker than the original — keeping the first resume.");
            }
          }
        } catch (err) {
          await setStatus(`JD-skill re-prompt skipped (${err?.message || "failed"}). Keeping resume.`);
        }
      }
    }
  }

  // Local ATS cleanup, up to two project-bank rewrites, then term enforce under 90.
  const raised = await raiseResumeAts({
    resumeData,
    person,
    jobMeta,
    roleTrack,
    rowLabel,
    rewrite:
      tab && typeof tab.id === "number"
        ? async (prompt) =>
            automateChatGpt(tab.id, prompt, {
              newChat: false,
              expectResumeJson: true,
              statusLabel: `Same chat · ATS retry (${jobMeta.companyName || "job"})…`
            })
        : null
  });
  resumeData = raised.resumeData;
  const atsEvaluation = raised.atsEvaluation;
  if (jobMeta.csvRow != null) {
    const atsPatch = {
      atsScore: atsEvaluation.score,
      atsGrade: atsEvaluation.grade,
      atsFirstScore: raised.atsFirstScore,
      atsRetried: raised.atsRetried,
      atsEvaluation
    };
    if (draftOnly) atsPatch.status = "draft";
    await updateQueueJob(jobMeta.csvRow, atsPatch);
  }

  const resumeFilePrefix = normalizeResumeFilePrefix(
    jobMeta.resumeFilePrefix || person.resumeFilePrefix,
    person.name || person.label || resumeData?.name || ""
  );
  const templateIdForJob = await pickTemplateId(jobMeta, person);
  const enrichedMeta = {
    ...jobMeta,
    templateId: templateIdForJob,
    templateAccent: await pickTemplateAccent(templateIdForJob, jobMeta),
    resumeFilePrefix,
    personName: person.name || person.label || "",
    // Person folder (+ shared root) is source of truth — do not keep a stale Start override.
    outputDir: await resolveOutputDir(jobMeta.outputDir || ""),
    roleTrack,
    sessionRoleTrack
  };

  if (!jobAiChatId) {
    jobAiChatId = await rememberAiChatFromTab(tab.id, provider);
  }
  const aiChatId = jobAiChatId;

  if (draftOnly) {
    await persistOneOffDraft({
      resumeData,
      jobMeta: enrichedMeta,
      atsEvaluation,
      templateId: enrichedMeta.templateId,
      aiTabId: tab.id,
      aiChatId,
      aiProvider: provider
    });
    await persistOneOffResult({
      ok: true,
      draft: true,
      jdLink: enrichedMeta.jdLink,
      csvRow: enrichedMeta.csvRow,
      atsScore: atsEvaluation.score,
      atsGrade: atsEvaluation.grade,
      atsEvaluation
    });
    await setStatus(
      `Draft ready (${resumeData.name || "ok"}) · ATS ${atsEvaluation.score}/100 (${atsEvaluation.grade}). Review preview, then Confirm.`
    );
    try {
      const jobKey = buildCustomQaJobKey(profileId || person?.id || "", {
        jdLink: jobMeta.jdLink || "",
        jobTitle: jobMeta.jobTitle || jobMeta.title || "",
        companyName: jobMeta.companyName || jobMeta.company || ""
      });
      if (jobKey && jobAiChatId) {
        await markCustomQaAgentSession(jobKey, { seeded: true });
      }
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
    return {
      draft: true,
      resumeData,
      atsEvaluation,
      enrichedMeta,
      aiTabId: tab.id,
      aiChatId,
      aiProvider: provider,
      status: `Draft ready · ATS ${atsEvaluation.score}/100 (${atsEvaluation.grade})`
    };
  }

  await setStatus(
    `JSON accepted (${resumeData.name || "ok"}) · ATS ${atsEvaluation.score}/100 (${atsEvaluation.grade}). Saving jd.txt + PDF…`
  );

  // Save JD + resume; cover letter only for CSV/batch (not Manual one-off).
  const result = await saveResumeAndCoverLetter(
    tab.id,
    JSON.stringify(resumeData, null, 2),
    resumeData,
    enrichedMeta,
    { runCoverLetter: !isManualOneOffJob(enrichedMeta) }
  );

  // Confirm at least jd.txt landed in Downloads.
  try {
    const found = await chrome.downloads.search({
      query: [result.savedDir.split("/").pop() || "jd.txt"],
      limit: 5,
      orderBy: ["-startTime"]
    });
    if (!found?.length) {
      await setStatus(
        `${result.status} — WARNING: Chrome Downloads may have blocked files. Check the Downloads shelf / allow downloads.`
      );
    }
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    // ignore
  }

  try {
    const jobKey = buildCustomQaJobKey(profileId || person?.id || "", {
      jdLink: jobMeta.jdLink || "",
      jobTitle: jobMeta.jobTitle || jobMeta.title || "",
      companyName: jobMeta.companyName || jobMeta.company || ""
    });
    // Resume (+ CL) already live in this chat — Custom Q&A should continue it.
    if (jobKey && jobAiChatId) {
      await markCustomQaAgentSession(jobKey, { seeded: true });
    }
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* ignore */
  }

  return { ...result, atsEvaluation, aiTabId: tab.id, aiChatId, aiProvider: provider };
  } catch (err) {
    if (!jobAiChatId) {
      jobAiChatId = await rememberAiChatFromTab(tab.id, provider).catch(() => "");
    }
    throw attachAiContextToError(err, {
      aiTabId: tab.id,
      aiChatId: jobAiChatId,
      aiProvider: provider
    });
  }
}

async function runBatchLoop(outputDir, { resumed = false } = {}) {
  batchControl = { pauseAfterCurrent: false, skipCurrent: false, stop: false, forceProceed: false };
  await rateLimitStateRestored;
  if (!resumed) {
    rateLimitHitsThisBatch = 0;
    persistRateLimitState();
  }
  await refreshPacingCache();
  await setBatchState("running");
  await chrome.storage.local.set({
    generation_running: true,
    batch_output_dir: outputDir || (await resolveOutputDir()),
    generation_heartbeat: Date.now()
  });
  const startPerson = await getActivePerson().catch(() => null);
  await backfillQueueProfileIds(startPerson).catch(() => 0);
  startKeepAlive();

  try {
    const apiDocsBackend = await resolveApiDocsBackend();
    if (apiDocsBackend) {
      await setStatus(
        `${apiDocsBackend.label} docs mode — skipping ChatGPT/Claude chat reset.`
      );
    } else {
      try {
        await resetAiHistoryForNewWorkflow("batch");
      } catch (resetErr) {
        workflowBlankChatReady = false;
        await setStatus(
          `Batch chat reset: ${String(resetErr?.message || resetErr)}. The first job will still require a new chat.`
        );
      }
      await setStatus(
        `${aiProviderLabel(await getStoredAiProvider())} pacing: ~${pacingCache.jobGapSeconds}s between jobs (hard-pause after ${pacingCache.hardPauseAfterHits} rate limits).`
      );
    }
    const dedupe = await dedupeQueueAgainstSheet({ notifySlack: true });
    if (dedupe.skipped > 0) {
      await setStatus(
        `Skipped ${dedupe.skipped} duplicate(s) before generate. Continuing with remaining jobs…`
      );
    } else if (dedupe.error) {
      await setStatus(
        `Sheet duplicate check failed (${dedupe.error}). Continuing with in-queue dedupe…`
      );
    }

    // Text-only eligibility rules over the whole open queue, before any AI build. Runs with
    // every toggle off too: the same-job-already-applied check is not a toggle.
    {
      const precheckAnyRuleOn =
        (await isPrecheckEnabled()) ||
        (await isSkipSameCompanyEnabled()) ||
        (await isSkipHybridOnsiteEnabled());
      try {
        const pre = await precheckPendingQueue({ dryRun: false });
        if (precheckAnyRuleOn || (pre.skipped || []).length) {
          await setStatus(formatPrecheckSummary(pre));
        }
      } catch (preErr) {
        await setStatus(
          `Pre-check failed (${String(preErr?.message || preErr)}). Continuing; rows are still checked one by one…`
        );
      }
    }

    while (!batchControl.stop) {
      if (batchControl.pauseAfterCurrent) {
        batchControl.pauseAfterCurrent = false;
        await setBatchState("paused");
        await setStatus("Batch paused. Click Start/Resume to continue.");
        await chrome.storage.local.set({ generation_running: false });
        return;
      }

      const blockedSites = await reopenPassedSites();
      const queue = await getQueue();
      const activePerson = await getActivePerson().catch(() => null);
      const batchAutoApply = await isBatchAutoApplyEnabled();
      const applyOpts = { allSources: await isBatchApplyAllSourcesEnabled() };
      const priorityOrder = await getBatchPriorityOrder();
      const allowNoCover = await isApplyWithoutCoverLetterEnabled();

      // Apply already-built rows first (no ChatGPT) — self-submit sites before hand-offs.
      // Gated by job type / Batch mode. Active person's rows only.
      const backlog = batchAutoApply
        ? pickPriorityJob(
            queue,
            (j) => isHostedApplyBacklogJob(j, activePerson, applyOpts) && !isOnBlockedSite(blockedSites, j),
            { order: priorityOrder }
          )
        : null;
      if (backlog) {
        // Apply can take long enough that a check started during cooldown goes stale.
        discardInflightInactiveProbe();
        const backlogBoard = resolveHostedApplyBoard(backlog, applyOpts) || "Dice";
        if (batchControl.skipCurrent) {
          batchControl.skipCurrent = false;
          await updateQueueJob(backlog.csvRow, {
            applied: false,
            applyAttempted: true,
            applyAttempts: Number(backlog.applyAttempts || 0) + 1,
            error: `Skipped during ${backlogBoard} apply backlog`
          });
          continue;
        }
        await setStatus(
          `${backlogBoard} auto-apply: row ${backlog.csvRow} — ${backlog.company} / ${backlog.title}`
        );
        const applyRes = await runHostedInterleavedApply({
          csvRow: backlog.csvRow,
          jobTitle: backlog.title,
          companyName: backlog.company,
          company: backlog.company,
          title: backlog.title,
          jdLink: backlog.jdLink || "",
          salary: backlog.salary || "",
          jobDir: backlog.jobDir || "",
          profileId: activePerson?.id || backlog.profileId || "",
          applyAttempts: hostedApplyAttemptCount(backlog)
        }, backlogBoard);
        if (batchControl.stop) break;
        if (applyRes?.needsPause && !(await setAsideFailedApply(applyRes, backlog.csvRow))) {
          await pauseAfterFailedHostedApply(applyRes, backlog.csvRow);
          return;
        }
        if (String(applyRes?.status || "") !== "submitted") {
          // Exhausted or unavailable — continue to next work item.
          await setStatus(
            `Cooling down ${Math.round(currentJobGapMs() / 1000)}s before next job…`
          );
          await sleep(currentJobGapMs());
          continue;
        }
        await setStatus(
          `Cooling down ${Math.round(currentJobGapMs() / 1000)}s before next job…`
        );
        await sleep(currentJobGapMs());
        continue;
      }

      // Fresh rows first, then rows that errored but still have retries left.
      // Rows at the attempt ceiling become "failed" and are never re-picked, so
      // the loop always terminates. Inside each, self-submit sites before hand-offs.
      const next = pickNextGenerateJob(queue, priorityOrder, blockedSites);
      if (!next) {
        const done = queue.filter((j) => j.status === "done").length;
        const failedJobs = queue.filter((j) => j.status === "failed" || j.status === "error");
        const failed = failedJobs.length;
        const skipped = queue.filter((j) => j.status === "skipped").length;
        await setBatchState("idle");
        let statusMsg = failed
          ? `Batch complete — ${done} saved, ${failed} failed (use Start to retry failed rows).`
          : "Batch complete — no pending US jobs left.";
        const waitingForms = openSetAsideCount(queue, await readHeldTabs());
        if (waitingForms) statusMsg = `${statusMsg} ${waitingForms} unfinished form${waitingForms === 1 ? "" : "s"} waiting for you.`;
        const parked = Object.entries(waitingBySite(queue, blockedSites));
        if (parked.length) {
          statusMsg = `${statusMsg} Waiting for a bot check: ${parked.map(([h, n]) => `${h} (${n})`).join(", ")}. Pass it in the open tab, then click Start.`;
        }

        try {
          const cfg = await chrome.storage.local.get(["slack_webhook_url"]);
          if (String(cfg.slack_webhook_url || "").trim()) {
            await setStatus("Notifying Slack…");
            await trySlackBatchComplete({
              done,
              failed,
              skipped,
              total: queue.length,
              outputDir: outputDir || (await resolveOutputDir()),
              errors: failedJobs.map((j) => ({
                csvRow: j.csvRow,
                company: j.company,
                title: j.title,
                error: j.error || j.status,
                status: j.status
              }))
            });
            statusMsg = `${statusMsg} Slack notified.`;
          }
        } catch (slackErr) {
          statusMsg = `${statusMsg} Slack notify failed: ${String(slackErr?.message || slackErr)}`;
        }

        await setStatus(statusMsg);
        await chrome.storage.local.set({ generation_running: false });
        return;
      }

      // No employer on the row ("Company" placeholder): read it from the job page / JD before
      // the precheck, the folder and the documents use the name (2026-12-02).
      const needsEmployer = isPlaceholderCompany(next.company);
      let pageEmployer = "";
      if (!String(next.jdText || "").trim()) {
        // Empty JD cell: read the posting from the job link before giving up.
        let pageJd = "";
        if (canFetchJdFromLink(next.jdLink)) {
          await setStatus(`Row ${next.csvRow}: job description empty — reading it from the job link…`);
          const page = await fetchJobPageFromLink(next.jdLink, { wantCompany: needsEmployer }).catch(
            () => ({ text: "", company: "" })
          );
          pageJd = page.text;
          pageEmployer = page.company;
        }
        if (!isUsableJdText(pageJd)) {
          await updateQueueJob(next.csvRow, {
            status: "error",
            error: next.jdLink
              ? "Empty job description in CSV (job link had no readable description)"
              : "Empty job description in CSV"
          });
          continue;
        }
        next.jdText = pageJd;
        await updateQueueJob(next.csvRow, { jdText: pageJd });
      }
      if (needsEmployer) {
        let employer = pageEmployer || companyFromJdText(next.jdText);
        if (!employer && canFetchJdFromLink(next.jdLink)) {
          await setStatus(`Row ${next.csvRow}: employer missing — reading it from the job link…`);
          const page = await fetchJobPageFromLink(next.jdLink, { wantText: false, wantCompany: true }).catch(
            () => ({ text: "", company: "" })
          );
          employer = page.company;
        }
        if (employer) {
          next.company = employer;
          await updateQueueJob(next.csvRow, { company: employer });
          await setStatus(`Row ${next.csvRow}: employer missing — read "${employer}" from the job page.`);
        }
      }

      // Eligibility rules (residency, relocation, non-US, closed) BEFORE ChatGPT.
      const precheckRulesOn = await isPrecheckEnabled();
      const sameCompanyOn = await isSkipSameCompanyEnabled();
      const hybridOn = await isSkipHybridOnsiteEnabled();
      {
        const appliedHistory = await getAppliedCompanyHistory(activePerson);
        // Not a toggle: this very job is a recorded application of an earlier run.
        let verdict = sameJobVerdictForJob(next, appliedHistory);
        if (!verdict.skip && precheckRulesOn) {
          verdict = precheckVerdictForJob(next, await precheckContextForPerson(activePerson));
        }
        // Always on (user, 2026-12-04): federal / government-contractor projects.
        if (!verdict.skip) verdict = federalVerdictForJob(next);
        // Opt-in remote-only: the posting is clearly hybrid / on-site.
        if (!verdict.skip && hybridOn) verdict = hybridVerdictForJob(next);
        // Fresh queue: another row at this employer may have been Applied since Start.
        if (!verdict.skip && sameCompanyOn) {
          verdict = sameCompanyVerdictForJob(next, await getQueue(), activePerson, appliedHistory);
        }
        if (verdict.skip) {
          await markJobSkippedByPrecheck(next, verdict, activePerson);
          await setStatus(
            `Row ${next.csvRow}: skipped before generate — ${verdict.reason}. Continuing…`
          );
          continue;
        }
      }

      // Files for this row are already on disk (earlier Generate run): reuse, don't rebuild.
      if (await canReuseSavedFiles(next, activePerson)) {
        await updateQueueJob(next.csvRow, {
          status: "done",
          error: "",
          reusedFiles: true,
          profileId: activePerson?.id || next.profileId || ""
        });
        await rememberApplyHistory(next.csvRow, {
          jobDir: next.jobDir,
          jdLink: next.jdLink || "",
          status: "done",
          title: next.title,
          company: next.company
        }).catch(() => {});
        await setStatus(
          `Row ${next.csvRow}: resume + cover letter already saved (${next.jobDir}) — reusing them, no new build.`
        );
        continue;
      }

      // Validate duplicates BEFORE ChatGPT — do not build a resume we will skip.
      await setStatus(
        `Row ${next.csvRow}: checking Google Sheet / queue for a duplicate job link…`
      );
      const preSkipReason = await getPreGenerateSkipReason({
        csvRow: next.csvRow,
        companyName: next.company,
        company: next.company,
        jobTitle: next.title,
        title: next.title,
        jdText: next.jdText || "",
        jdLink: next.jdLink || "",
        forceRebuild: Boolean(next.forceRebuild)
      });
      if (preSkipReason) {
        await markJobSkippedAsDuplicate(next.csvRow, preSkipReason);
        await setStatus(
          `Row ${next.csvRow}: skipped before generate (${preSkipReason}). Continuing…`
        );
        continue;
      }

      await updateQueueJob(next.csvRow, { status: "running", error: "" });
      await setStatus(`Batch: generating row ${next.csvRow} — ${next.company} / ${next.title}`);

      // Cool down before opening a new chat if ChatGPT already rate-limited us.
      try {
        const provider = await getStoredAiProvider();
        if (usesAiComposer(provider)) {
          const tab = await ensureAiTab(provider);
          if (tab?.id && provider === AI_PROVIDERS.CHATGPT) {
            await waitOutChatGptRateLimit(tab.id);
          }
        }
      } catch (preErr) {
        const preMsg = String(preErr?.message || preErr);
        if (preMsg === "__RATE_LIMIT_PAUSE__") {
          await updateQueueJob(next.csvRow, {
            status: "pending",
            error: "AI rate limit — batch paused for cool-down"
          });
          return;
        }
        if (preMsg === "__SKIP__") {
          batchControl.skipCurrent = false;
          await updateQueueJob(next.csvRow, { status: "skipped", error: "" });
          continue;
        }
        if (/rate limit/i.test(preMsg)) {
          await updateQueueJob(next.csvRow, {
            status: "pending",
            error: "Waiting for AI rate limit to clear"
          });
          await setBatchState("paused");
          await setStatus(
            "Batch paused: AI rate limit. Wait a few minutes, then click Start / Retry errors."
          );
          await chrome.storage.local.set({ generation_running: false });
          return;
        }
      }

      const jobMeta = {
        csvRow: next.csvRow,
        jobTitle: next.title,
        companyName: next.company,
        jdLink: next.jdLink || "",
        jdText: next.jdText || "",
        salary: next.salary || "",
        additionalPrompt: next.additionalPrompt || "",
        forceRebuild: Boolean(next.forceRebuild),
        outputDir: outputDir || (await resolveOutputDir())
      };

      try {
        if (batchControl.skipCurrent) {
          batchControl.skipCurrent = false;
          await updateQueueJob(next.csvRow, { status: "skipped", error: "" });
          continue;
        }

        const result = await runAutoJob(jobMeta);

        if (batchControl.skipCurrent) {
          batchControl.skipCurrent = false;
          await updateQueueJob(next.csvRow, { status: "skipped", error: "Skipped during run" });
          continue;
        }

        await updateQueueJob(next.csvRow, {
          status: "done",
          jobDir: result.savedDir,
          profileId: activePerson?.id || next.profileId || "",
          atsScore: result.atsEvaluation?.score ?? null,
          atsGrade: result.atsEvaluation?.grade || "",
          atsEvaluation: result.atsEvaluation || null,
          ...rowEngineFields(result),
          forceRebuild: false,
          error: buildCoverNote(result.coverLetterSaved, allowNoCover, result.coverLetterError)
        });
        await rememberApplyHistory(next.csvRow, {
          jobDir: result.savedDir,
          jdLink: next.jdLink || "",
          status: "done",
          title: next.title,
          company: next.company
        });
        await setStatus(`Done row ${next.csvRow}. ${result.status}`);

        // Dice + Greenhouse: generate → auto-apply+submit. Other ATS: files + Autofill panel.
        // All channel: generate files only — no auto-apply.
        const hostedApplyBoard =
          batchAutoApply && isHostedBatchAutoApplyJob(next, applyOpts)
            ? resolveHostedApplyBoard(next, applyOpts)
            : "";
        if (
          hostedApplyBoard &&
          !batchControl.stop &&
          shouldApplyAfterBuild(result.coverLetterSaved, allowNoCover)
        ) {
          // Apply after build: Ready row on the sheet is expected — only Applied blocks apply.
          const applyRes = await runHostedInterleavedApply({
            csvRow: next.csvRow,
            jobTitle: next.title,
            companyName: next.company,
            company: next.company,
            title: next.title,
            jdLink: next.jdLink || "",
            salary: next.salary || "",
            jobDir: result.savedDir || "",
            profileId: activePerson?.id || next.profileId || "",
            applyAttempts: hostedApplyAttemptCount(next)
          }, hostedApplyBoard);
          if (applyRes?.needsPause && !(await setAsideFailedApply(applyRes, next.csvRow))) {
            await pauseAfterFailedHostedApply(applyRes, next.csvRow);
            return;
          }
        }

        if (batchControl.stop) {
          await cooldownBeforeNextJob({
            aiTabId: result?.aiTabId,
            aiChatId: result?.aiChatId || "",
            reason: "stop"
          });
          break;
        }

        await armInactiveProbeForNextGenerateJob();
        await cooldownBeforeNextJob({
          aiTabId: result?.aiTabId,
          aiChatId: result?.aiChatId || "",
          reason: "next job (rate-limit protection)"
        });
      } catch (err) {
        const msg = String(err?.message || err);
        if (err?.siteBlocked) {
          await updateQueueJob(next.csvRow, { status: "pending", error: "" });
          await parkSite(err.siteBlocked.host, err.siteBlocked.tabId, next.csvRow);
          continue;
        }
        if (msg.startsWith("__DUPLICATE_SKIP__:")) {
          const reason = msg.slice("__DUPLICATE_SKIP__:".length) || "duplicate job link";
          await markJobSkippedAsDuplicate(next.csvRow, reason);
          await setStatus(
            `Row ${next.csvRow}: skipped before generate (${reason}). Continuing…`
          );
          continue;
        }
        if (msg.startsWith("__INACTIVE_SKIP__:")) {
          const reason = msg.slice("__INACTIVE_SKIP__:".length) || "inactive job";
          await markJobSkippedAsInactive(next.csvRow, reason, {
            csvRow: next.csvRow,
            jobTitle: next.title,
            companyName: next.company,
            jdLink: next.jdLink || ""
          });
          await setStatus(`Row ${next.csvRow}: inactive job — skipped before generate. Continuing…`);
          continue;
        }
        if (msg.startsWith("__ALREADY_APPLIED_SKIP__:")) {
          const reason = msg.slice("__ALREADY_APPLIED_SKIP__:".length) || "already applied";
          await markJobSkippedAsAlreadyApplied(next.csvRow, reason, {
            csvRow: next.csvRow,
            jobTitle: next.title,
            companyName: next.company,
            jdLink: next.jdLink || ""
          });
          await setStatus(
            `Row ${next.csvRow}: already applied on job page — marked Applied, skipped generate. Continuing…`
          );
          continue;
        }
        if (msg === "__RATE_LIMIT_PAUSE__") {
          await cooldownBeforeNextJob({
            aiTabId: err?.aiTabId ?? null,
            aiChatId: err?.aiChatId || "",
            reason: "rate limit pause"
          }).catch(() => {});
          await updateQueueJob(next.csvRow, {
            status: "pending",
            error: "ChatGPT rate limit — batch paused for cool-down"
          });
          return;
        }
        if (msg === "__SKIP__" || batchControl.skipCurrent) {
          batchControl.skipCurrent = false;
          await updateQueueJob(next.csvRow, { status: "skipped", error: "" });
          continue;
        }
        const sessionFault = gptSessionFaultDetail(msg);
        if (sessionFault) {
          const refreshes = Number(next.sessionRefreshes || 0) + 1;
          if (refreshes >= 2) {
            await updateQueueJob(next.csvRow, {
              status: "error",
              attempts: Number(next.attempts || 0) + 1,
              sessionRefreshes: refreshes,
              error: `${sessionFault} — session refresh did not clear it`.slice(0, 240)
            });
            await setStatus(
              `Row ${next.csvRow}: ChatGPT still could not load models after a refresh. Next job…`
            );
            await armInactiveProbeForNextGenerateJob();
            await cooldownBeforeNextJob({
              aiTabId: err?.aiTabId ?? null,
              aiChatId: err?.aiChatId || "",
              reason: "next job after session refresh"
            });
            continue;
          }
          await updateQueueJob(next.csvRow, {
            status: "pending",
            sessionRefreshes: refreshes,
            error: "ChatGPT session refreshed — retrying"
          });
          await setStatus(
            `Row ${next.csvRow}: refreshed the ChatGPT tab. Retrying this row; batch keeps going…`
          );
          continue;
        }
        if (batchControl.stop) {
          await cooldownBeforeNextJob({
            aiTabId: err?.aiTabId ?? null,
            aiChatId: err?.aiChatId || "",
            reason: "stop"
          });
          break;
        }

        // Only a global blocker (no ChatGPT tab / signed out) pauses the batch.
        // Anything row-specific must not stop the remaining jobs.
        if (/Open (ChatGPT|Claude|AI) in a browser tab first/i.test(msg) || /No (ChatGPT|Claude) tab open/i.test(msg)) {
          await updateQueueJob(next.csvRow, {
            status: "pending",
            error: "Waiting for an AI tab"
          });
          await setBatchState("paused");
          await setStatus(`Batch paused: ${msg}`);
          await chrome.storage.local.set({ generation_running: false });
          await trySlackAlert({
            title: "Batch paused ⛔",
            message: msg,
            csvRow: next.csvRow,
            company: next.company,
            jobTitle: next.title
          });
          return;
        }

        // Rate limit: keep pending (do not burn attempts), delete the orphaned
        // chat, then cool down — otherwise retry opens a twin "Rewrite…" chat.
        if (/rate limit|too many requests|requests too quickly|temporarily limited/i.test(msg)) {
          noteRateLimitHit();
          await updateQueueJob(next.csvRow, {
            status: "pending",
            error: "ChatGPT rate limit — will retry after cooldown"
          });
          if (await maybeHardPauseForRateLimit(msg.slice(0, 120))) {
            await cooldownBeforeNextJob({
              aiTabId: err?.aiTabId ?? null,
              aiChatId: err?.aiChatId || "",
              reason: "rate limit hard pause"
            }).catch(() => {});
            return;
          }
          await setStatus(
            `Row ${next.csvRow}: ChatGPT rate limit. Removing chat, then waiting before retry…`
          );
          await armInactiveProbeForNextGenerateJob();
          await cooldownBeforeNextJob({
            aiTabId: err?.aiTabId ?? null,
            aiChatId: err?.aiChatId || "",
            reason: "rate limit retry"
          });
          continue;
        }

        const rescuedTab = typeof err?.aiTabId === "number" ? err.aiTabId : null;
        if (
          rescuedTab != null &&
          /resume JSON|never started a reply|recognize complete resume/i.test(msg)
        ) {
          const rescued = await tryRecognizeResumeOnPage(rescuedTab).catch(() => null);
          if (isUsableResumeJson(rescued) || isMinimallySaveableResume(rescued)) {
            try {
              await setStatus(
                `Row ${next.csvRow}: resume JSON was already on screen — saving instead of skipping…`
              );
              // JSON rescued from a Codex-fallback ChatGPT chat: finish the row in that tab too.
              const rescueResult = await runAutoJob(
                { ...jobMeta, harvestedResume: rescued },
                err?.codexFallback ? { forceProvider: AI_PROVIDERS.CHATGPT } : {}
              );
              const result = err?.codexFallback
                ? { ...rescueResult, codexFallback: true, codexError: err.codexError || "" }
                : rescueResult;
              if (batchControl.skipCurrent) {
                batchControl.skipCurrent = false;
                await updateQueueJob(next.csvRow, { status: "skipped", error: "Skipped during run" });
                continue;
              }
              await updateQueueJob(next.csvRow, {
                status: "done",
                jobDir: result.savedDir,
                profileId: activePerson?.id || next.profileId || "",
                atsScore: result.atsEvaluation?.score ?? null,
                atsGrade: result.atsEvaluation?.grade || "",
                atsEvaluation: result.atsEvaluation || null,
                ...rowEngineFields(result),
                forceRebuild: false,
                error: buildCoverNote(result.coverLetterSaved, allowNoCover, result.coverLetterError)
              });
              await rememberApplyHistory(next.csvRow, {
                jobDir: result.savedDir,
                jdLink: next.jdLink || "",
                status: "done",
                title: next.title,
                company: next.company
              });
              await setStatus(`Done row ${next.csvRow}. ${result.status}`);
              const hostedApplyBoard =
                batchAutoApply && isHostedBatchAutoApplyJob(next, applyOpts)
                  ? resolveHostedApplyBoard(next, applyOpts)
                  : "";
              if (
          hostedApplyBoard &&
          !batchControl.stop &&
          shouldApplyAfterBuild(result.coverLetterSaved, allowNoCover)
        ) {
                const applyRes = await runHostedInterleavedApply(
                  {
                    csvRow: next.csvRow,
                    jobTitle: next.title,
                    companyName: next.company,
                    company: next.company,
                    title: next.title,
                    jdLink: next.jdLink || "",
                    salary: next.salary || "",
                    jobDir: result.savedDir || "",
                    profileId: activePerson?.id || next.profileId || "",
                    applyAttempts: hostedApplyAttemptCount(next)
                  },
                  hostedApplyBoard
                );
                if (applyRes?.needsPause && !(await setAsideFailedApply(applyRes, next.csvRow))) {
                  await pauseAfterFailedHostedApply(applyRes, next.csvRow);
                  return;
                }
              }
              if (batchControl.stop) {
                await cooldownBeforeNextJob({
                  aiTabId: result?.aiTabId,
                  aiChatId: result?.aiChatId || "",
                  reason: "stop"
                });
                break;
              }
              await armInactiveProbeForNextGenerateJob();
              await cooldownBeforeNextJob({
                aiTabId: result?.aiTabId,
                aiChatId: result?.aiChatId || "",
                reason: "next job (rate-limit protection)"
              });
              continue;
            } catch (err) {
              globalThis.__bbSwallow?.(err);
              // Recognition succeeded but save failed — record the original error below.
            }
          }
        }

        const attempts = Number(next.attempts || 0) + 1;
        const exhausted = attempts >= MAX_JOB_ATTEMPTS;
        await updateQueueJob(next.csvRow, {
          status: exhausted ? "failed" : "error",
          attempts,
          error: msg.slice(0, 240)
        });
        await setStatus(
          exhausted
            ? `Row ${next.csvRow} failed after ${attempts} attempts: ${msg}. Moving to the next job…`
            : `Row ${next.csvRow} error (attempt ${attempts}/${MAX_JOB_ATTEMPTS}): ${msg}. Continuing…`
        );
        await trySlackJobStatus({
          outcome: exhausted ? "failed" : "error",
          csvRow: next.csvRow,
          company: next.company,
          jobTitle: next.title,
          jdLink: next.jdLink || "",
          message: msg,
          attempts,
          maxAttempts: MAX_JOB_ATTEMPTS,
          progress: await queueSlackProgress()
        });
        // Delete the failed attempt's chat before retry so Recents don't show twins.
        // Inactive check for the next row runs during that cleanup.
        await armInactiveProbeForNextGenerateJob();
        await cooldownBeforeNextJob({
          aiTabId: err?.aiTabId ?? null,
          aiChatId: err?.aiChatId || "",
          reason: "next job after error"
        });
        continue;
      }

      if (batchControl.pauseAfterCurrent) {
        batchControl.pauseAfterCurrent = false;
        await setBatchState("paused");
        await setStatus("Batch paused after current job. Click Start to resume.");
        await chrome.storage.local.set({ generation_running: false });
        return;
      }
    }

    await setBatchState("idle");
    await setStatus("Batch stopped.");
  } finally {
    discardInflightInactiveProbe();
    isRunning = false;
    stopKeepAlive();
    await chrome.storage.local.set({ generation_running: false });
    if (!batchControl.stop) {
      const state = (await chrome.storage.local.get(BATCH_STATE_KEY))[BATCH_STATE_KEY];
      if (state === "running") await setBatchState("idle");
    } else {
      await setBatchState("idle");
    }
  }
}

async function revealJobFiles({ csvRow, jobDir, jdLink }) {
  const located = await locateJobFolder({ csvRow, jobDir, jdLink }).catch(() => null);
  let filenamePrefix = located?.jobDir || jobDir || "";
  if (!filenamePrefix && csvRow != null) {
    const hist = (await chrome.storage.local.get(APPLY_HISTORY_KEY))[APPLY_HISTORY_KEY] || {};
    filenamePrefix = hist[String(csvRow)]?.jobDir || "";
  }
  if (!filenamePrefix) {
    const queue = await getQueue();
    const job = queue.find((j) => Number(j.csvRow) === Number(csvRow));
    filenamePrefix = job?.jobDir || "";
  }
  if (!filenamePrefix) {
    throw new Error("No saved folder for this job yet. Generate it first.");
  }

  if (csvRow != null && filenamePrefix) {
    await updateQueueJob(csvRow, { jobDir: filenamePrefix, hasFiles: true }).catch(() => {});
    await rememberApplyHistory(csvRow, { jobDir: filenamePrefix, jdLink: jdLink || "" }).catch(() => {});
  }

  await persistJobContextForAutofill({ csvRow, jobDir: filenamePrefix, jdLink: jdLink || "" });
  await resolveUploadDocs({ csvRow, jobDir: filenamePrefix, jdLink: jdLink || "" }).catch(() => null);

  const results = await chrome.downloads.search({
    filenameRegex: filenamePrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\//g, "[\\\\/]") + ".*",
    limit: 20,
    orderBy: ["-startTime"]
  });

  if (!results?.length) {
    // Fallback: search by path segment
    const segment = filenamePrefix.split("/").pop();
    const loose = await chrome.downloads.search({
      query: [segment],
      limit: 20,
      orderBy: ["-startTime"]
    });
    if (!loose?.length) {
      throw new Error(`No downloads found under ${filenamePrefix}`);
    }
    await chrome.downloads.show(loose[0].id);
    return { shown: loose[0].filename };
  }

  await chrome.downloads.show(results[0].id);
  return { shown: results[0].filename };
}

async function autofillActiveTab(tabId = null) {
  if (!(await isAutofillEnabled())) {
    throw new Error("Autofill is disabled. Turn it on in Apply assist.");
  }
  const tab = await resolveAssistTab(tabId);
  if (tab?.id) await showAutofillPanelOnTab(tab.id, { expand: false });
  return startAutofillOnTab(tab?.id || tabId);
}

async function findActiveIndeedTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const active = tabs[0];
  if (active?.id && isIndeedUrl(active.url)) return active;
  const all = await chrome.tabs.query({ url: ["https://*.indeed.com/*", "https://indeed.com/*"] });
  const focused = all.find((t) => t.active) || all[0];
  if (!focused?.id) {
    throw new Error("Open an Indeed job tab first (select a listing so the details pane is visible).");
  }
  return focused;
}

/** Inject autofill scrape helpers and invoke the latest window.__brightstarScrapeJobPage. */
async function invokeTabJobScrape(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: false },
      files: ["content/ats-auth-hosts.js", "content/autofill.js"]
    });
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    // Already injected or host not injectable.
  }
  try {
    const [{ result } = {}] = await chrome.scripting.executeScript({
      target: { tabId, allFrames: false },
      world: "ISOLATED",
      func: async () => {
        const run = globalThis.__brightstarScrapeJobPage;
        if (typeof run !== "function") {
          return {
            ok: false,
            error: "Job scraper not installed on this page. Refresh the tab and try Scrape again."
          };
        }
        return await run();
      }
    });
    if (result) return result;
  } catch (err) {
    // Fall through to sendMessage for older injected builds.
    try {
      return await chrome.tabs.sendMessage(tabId, { type: "scrape_job_page" });
    } catch {
      throw err;
    }
  }
  return chrome.tabs.sendMessage(tabId, { type: "scrape_job_page" });
}

function linkedInJobIdFromString(value) {
  const raw = String(value || "");
  return (
    raw.match(/[?&#]currentJobId=(\d{6,})/i)?.[1] ||
    raw.match(/\/jobs\/view\/(\d{6,})/i)?.[1] ||
    raw.match(/urn:li:jobPosting:(\d{6,})/i)?.[1] ||
    (/^\d{6,}$/.test(raw.trim()) ? raw.trim() : "") ||
    ""
  );
}

function linkedInCleanJobLink(jobId) {
  const id = linkedInJobIdFromString(jobId);
  return id ? `https://www.linkedin.com/jobs/view/${id}` : "";
}

function isLinkedInSearchChromeLink(url) {
  try {
    return /\/jobs\/(search-results|search|collections)\b/i.test(new URL(String(url || "")).pathname);
  } catch {
    return /\/jobs\/(search-results|search|collections)\b/i.test(String(url || ""));
  }
}

function isThinLinkedInJd(text) {
  const t = String(text || "").trim();
  if (!t) return true;
  if (t.length < 160) return true;
  const lines = t
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length <= 5) {
    return lines.every((line) =>
      /^(role|title|location|employment(\s*type)?|job\s*type|type|company|posted|salary|compensation|workplace|work\s*arrangement|remote|hybrid|on-?site)\b/i.test(
        line
      )
    );
  }
  return false;
}

/** Collapsed LinkedIn JD chrome — long enough to look complete, but still truncated. */
function isTruncatedLinkedInJd(text) {
  const t = String(text || "").trim();
  if (!t) return false;
  if (/\b(show more|see more|see full description|ver mais|mostrar mais)\b/i.test(t)) return true;
  // AI Search inline expander: "Functional overview... more" / "… more"
  if (/(?:\u2026|\.{2,3})\s*more\b/i.test(t)) return true;
  if (/\bshow less\b/i.test(t) && t.length < 1200) return true;
  // Ellipsis / clamp stubs at the end of a short description body.
  if (t.length < 900 && /\u2026|\.\.\.\s*$/.test(t)) return true;
  return false;
}

function linkedInCleanJdText(text) {
  return String(text || "")
    .replace(/\r\n/g, "\n")
    .replace(/\b(show more|show less|see more|see less|see full description|ver mais|mostrar mais|ver menos|mostrar menos)\b/gi, "")
    .replace(/(?:\u2026|\.{2,3})\s*more\b/gi, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function linkedInPlainTextFromGuestHtml(html) {
  const raw = String(html || "");
  if (!raw) return { jdText: "", jobTitle: "", companyName: "" };
  const title =
    raw.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() ||
    "";
  const company =
    raw
      .match(/topcard__org-name-link[^>]*>([\s\S]*?)<\/a>/i)?.[1]
      ?.replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim() ||
    raw
      .match(/href="[^"]*\/company\/[^"]*"[^>]*>([\s\S]*?)<\/a>/i)?.[1]
      ?.replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim() ||
    "";
  const block =
    raw.match(
      /<(?:div|section)[^>]*(?:show-more-less-html__markup|description__text|jobs-description|id=["']job-details)[^>]*>([\s\S]*?)<\/(?:div|section)>/i
    )?.[1] || "";
  let text = block
    ? block
        .replace(/<\s*br\s*\/?>/gi, "\n")
        .replace(/<\/\s*(p|div|li|h[1-6]|ul|ol)\s*>/gi, "\n")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .replace(/[ \t]{2,}/g, " ")
        .trim()
    : "";
  if (text.length < 160) {
    const about = raw.search(/about the job/i);
    if (about >= 0) {
      text = raw
        .slice(about, about + 40000)
        .replace(/<[^>]+>/g, "\n")
        .replace(/&nbsp;/gi, " ")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .replace(/^about the job\s*/i, "")
        .trim();
    }
  }
  text = text
    .replace(/^about the job\s*/i, "")
    .replace(/\b(show more|show less|see more|see less|see full description)\b/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { jdText: text, jobTitle: title, companyName: company };
}

async function readLiveLinkedInJobContext(tabId) {
  try {
    const [{ result } = {}] = await chrome.scripting.executeScript({
      target: { tabId, allFrames: false },
      func: async () => {
        const fromHref = (raw) => {
          const s = String(raw || "");
          return (
            s.match(/[?&#]currentJobId=(\d{6,})/i)?.[1] ||
            s.match(/[?&#]jobId=(\d{6,})/i)?.[1] ||
            s.match(/\/jobs\/view\/(\d{6,})/i)?.[1] ||
            s.match(/urn:li:(?:fsd_)?jobPosting:(\d{6,})/i)?.[1] ||
            (/^\d{6,}$/.test(s.trim()) ? s.trim() : "") ||
            ""
          );
        };
        const fromAttrs = (el) => {
          if (!el?.getAttribute) return "";
          const vals = [
            el.getAttribute("data-job-id"),
            el.getAttribute("data-occludable-job-id"),
            el.getAttribute("data-job-posting-id"),
            el.getAttribute("data-entity-urn"),
            el.getAttribute("data-urn"),
            el.getAttribute("componentkey"),
            el.getAttribute("data-test-job-id")
          ];
          for (const v of vals) {
            const id = fromHref(v || "");
            if (id) return id;
          }
          const attrs = el.getAttributeNames?.() || [];
          for (const name of attrs) {
            const id = fromHref(el.getAttribute(name) || "");
            if (id) return id;
          }
          return "";
        };
        const selectedCard = () =>
          document.querySelector(
            [
              '.jobs-search-results-list [aria-current="page"]',
              ".jobs-search-results__list-item--active",
              '.scaffold-layout__list [aria-current="true"]',
              '[aria-current="page"][data-occludable-job-id]',
              'div[role="button"][aria-pressed="true"]',
              'div[role="button"][aria-current="true"]',
              'div[role="button"][componentkey*="jobPosting"]',
              'div[role="button"][componentkey*="JobPosting"]'
            ].join(", ")
          );

        const resolveId = () => {
          let jobId = "";
          const href = String(location.href || "");
          try {
            jobId =
              new URLSearchParams(location.search).get("currentJobId") ||
              new URLSearchParams(location.search).get("jobId") ||
              (location.pathname.match(/\/jobs\/view\/(\d{6,})/i) || [])[1] ||
              "";
          } catch {
            jobId = fromHref(href);
          }
          if (!/^\d{6,}$/.test(jobId)) jobId = fromHref(href);

          if (!/^\d{6,}$/.test(jobId)) {
            const selected = selectedCard();
            jobId =
              fromAttrs(selected) ||
              fromAttrs(
                selected?.querySelector?.(
                  "[data-occludable-job-id],[data-entity-urn],[componentkey],[data-job-id]"
                )
              );
          }

          if (!/^\d{6,}$/.test(jobId)) {
            for (const a of document.querySelectorAll(
              'a[href*="/jobs/view/"], a[href*="currentJobId="]'
            )) {
              jobId = fromHref(a.getAttribute("href") || "");
              if (/^\d{6,}$/.test(jobId)) break;
            }
          }

          if (!/^\d{6,}$/.test(jobId)) {
            try {
              let best = "";
              let bestTs = -1;
              for (const entry of performance.getEntriesByType("resource")) {
                const name = String(entry?.name || "");
                const id =
                  name.match(/jobPostings?\/(\d{6,})/i)?.[1] ||
                  name.match(/fsd_jobPosting%3A(\d{6,})/i)?.[1] ||
                  name.match(/[?&]currentJobId=(\d{6,})/i)?.[1] ||
                  "";
                if (!id) continue;
                const ts = Number(entry.responseEnd || entry.startTime || 0);
                if (ts >= bestTs) {
                  bestTs = ts;
                  best = id;
                }
              }
              jobId = best;
            } catch (err) {
              globalThis.__bbSwallow?.(err);
              /* ignore */
            }
          }

          if (!/^\d{6,}$/.test(jobId)) {
            jobId =
              String(document.body?.innerHTML || "")
                .slice(0, 400000)
                .match(/urn:li:(?:fsd_)?jobPosting:(\d{6,})/i)?.[1] || "";
          }
          return /^\d{6,}$/.test(jobId) ? jobId : "";
        };

        let jobId = resolveId();
        // AI Search: re-activate the selected card so currentJobId lands in the URL.
        if (
          !jobId &&
          /\/jobs\/(search-results|search|collections)\b/i.test(location.pathname)
        ) {
          const selected = selectedCard();
          if (selected) {
            try {
              selected.click();
            } catch {
              try {
                selected.dispatchEvent(
                  new MouseEvent("click", { bubbles: true, cancelable: true })
                );
              } catch (err) {
                globalThis.__bbSwallow?.(err);
                /* ignore */
              }
            }
            await new Promise((r) => setTimeout(r, 700));
            jobId = resolveId();
          }
        }

        return {
          href: String(location.href || "").trim(),
          jobId: jobId || ""
        };
      }
    });
    return {
      href: String(result?.href || "").trim(),
      jobId: linkedInJobIdFromString(result?.jobId || "")
    };
  } catch {
    return { href: "", jobId: "" };
  }
}

/** Prefer an active LinkedIn jobs tab; fall back to any jobs tab in the focused window. */
async function resolveJobScrapeTab() {
  const activeTabs = await chrome.tabs.query({ active: true, currentWindow: true });
  let tab = activeTabs[0] || null;
  const isLinkedInJobsUrl = (u) => {
    try {
      const parsed = new URL(String(u || ""));
      return /(^|\.)linkedin\.com$/i.test(parsed.hostname) && /\/jobs\b/i.test(parsed.pathname);
    } catch {
      return false;
    }
  };
  if (tab?.id && isLinkedInJobsUrl(tab.url)) return tab;

  const focused = await chrome.tabs.query({ lastFocusedWindow: true });
  const linkedInJobs = focused.filter((t) => t?.id && isLinkedInJobsUrl(t.url));
  const withJobId = linkedInJobs.find((t) => linkedInJobIdFromString(t.url));
  if (withJobId) return withJobId;
  if (linkedInJobs[0]) return linkedInJobs[0];

  if (tab?.id) return tab;
  throw new Error("No active tab.");
}

async function parseLinkedInGuestHtmlInTab(tabId, html) {
  const raw = String(html || "");
  if (!raw || raw.length < 200) return null;
  try {
    const [{ result } = {}] = await chrome.scripting.executeScript({
      target: { tabId, allFrames: false },
      func: (pageHtml) => {
        const doc = new DOMParser().parseFromString(String(pageHtml || ""), "text/html");
        // Prefer the markup node itself — parent sections also contain Show more / Show less buttons.
        const el =
          doc.querySelector(".show-more-less-html__markup") ||
          doc.querySelector(".description__text--rich") ||
          doc.querySelector(".description__text") ||
          doc.querySelector("#job-details") ||
          doc.querySelector(".jobs-description") ||
          doc.querySelector(".jobs-box__html-content");
        // textContent survives CSS line-clamp better than innerText on guest shells.
        let jdText = String(el?.textContent || el?.innerText || "").trim();
        if (jdText.length < 160) {
          const body = String(doc.body?.textContent || doc.body?.innerText || "").trim();
          const cut = body.search(/\babout the job\b/i);
          if (cut >= 0) {
            jdText = body
              .slice(cut)
              .replace(/^about the job\s*/i, "")
              .split(
                /\n(?=\s*(Seniority level|Employment type|Job function|Industries|About the company)\b)/i
              )[0]
              .trim();
          }
        }
        jdText = jdText
          .replace(/\b(show more|show less|see more|see less|see full description)\b/gi, "")
          .replace(/^about the job\s*/i, "")
          .replace(/\n{3,}/g, "\n\n")
          .trim();
        const jobTitle = String(doc.querySelector("h1")?.innerText || "").trim();
        const companyName = String(
          doc.querySelector(".topcard__org-name-link, a.topcard__org-name-link, a[href*='/company/']")
            ?.innerText || ""
        ).trim();
        return { jdText, jobTitle, companyName };
      },
      args: [raw]
    });
    if (result && String(result.jdText || "").trim().length >= 160) return result;
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* fall through to regex */
  }
  const parsed = linkedInPlainTextFromGuestHtml(raw);
  if (String(parsed.jdText || "").trim().length >= 160) return parsed;
  return null;
}

/**
 * Fetch JD via Voyager inside the LinkedIn tab (cookies + CSRF), then guest HTML.
 * AI Search DOM is intentionally not trusted for description text.
 */
async function fetchLinkedInVoyagerJobInTab(tabId, jobId, trace = null) {
  if (!tabId || !/^\d{6,}$/.test(String(jobId || ""))) return null;
  try {
    const [{ result } = {}] = await chrome.scripting.executeScript({
      target: { tabId, allFrames: false },
      func: async (id) => {
        const csrf =
          document.cookie.match(/(?:^|;\s*)JSESSIONID="?([^";]+)"?/)?.[1] ||
          document.querySelector('meta[name="csrf-token"]')?.getAttribute("content") ||
          "";
        const urls = [
          `https://www.linkedin.com/voyager/api/jobs/jobPostings/${id}?decorationId=com.linkedin.voyager.deco.jobs.web.shared.WebLightJobPosting-23`,
          `https://www.linkedin.com/voyager/api/jobs/jobPostings/${id}`
        ];
        const pickDesc = (node) => {
          if (!node || typeof node !== "object") return "";
          const d = node.description;
          if (typeof d === "string") return d.trim();
          if (d && typeof d.text === "string") return d.text.trim();
          return "";
        };
        const pickTitle = (node) =>
          String(node?.title?.text || node?.title || node?.name || "").trim();
        const pickCompany = (node) => {
          const details = node?.companyDetails || {};
          for (const v of Object.values(details)) {
            const name =
              v?.companyResolutionResult?.name || v?.company?.name || v?.name || "";
            if (name) return String(name).trim();
          }
          return String(
            node?.companyName || node?.primaryDescription?.text || node?.company?.name || ""
          ).trim();
        };
        const trace = [];
        if (!csrf) trace.push("no csrf");
        let urlIdx = 0;
        for (const url of urls) {
          urlIdx += 1;
          try {
            const headers = {
              Accept: "application/vnd.linkedin.normalized+json+2.1",
              "x-restli-protocol-version": "2.0.0"
            };
            if (csrf) headers["csrf-token"] = csrf;
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 7000);
            let res;
            try {
              res = await fetch(url, {
                credentials: "include",
                headers,
                cache: "no-store",
                signal: ctrl.signal
              });
            } finally {
              clearTimeout(timer);
            }
            if (!res.ok) {
              trace.push(`v${urlIdx}:${res.status}`);
              continue;
            }
            const data = await res.json();
            let jdText = pickDesc(data) || pickDesc(data.data);
            let jobTitle = pickTitle(data) || pickTitle(data.data);
            let companyName = pickCompany(data) || pickCompany(data.data);
            const included = Array.isArray(data.included)
              ? data.included
              : Array.isArray(data.data?.included)
                ? data.data.included
                : [];
            for (const node of included) {
              if (!jdText) jdText = pickDesc(node);
              if (!jobTitle) jobTitle = pickTitle(node);
              if (!companyName) companyName = pickCompany(node);
            }
            jdText = String(jdText || "")
              .replace(/\r\n/g, "\n")
              .replace(/\n{3,}/g, "\n\n")
              .trim();
            if (jdText.length >= 160) {
              return { jdText, jobTitle, companyName, trace };
            }
            trace.push(`v${urlIdx}:200 no-desc`);
          } catch {
            trace.push(`v${urlIdx}:err`);
          }
        }
        return { jdText: "", trace };
      },
      args: [String(jobId)]
    });
    if (Array.isArray(trace)) {
      trace.push(...(Array.isArray(result?.trace) ? result.trace.slice(0, 8) : []));
    }
    if (result && String(result.jdText || "").trim().length >= 160) return result;
  } catch (err) {
    if (Array.isArray(trace)) trace.push(`voyager-exec:${String(err?.message || err).slice(0, 60)}`);
  }
  return null;
}

/**
 * Job-id-first enrich: Voyager (in-tab) then guest HTML.
 * Service workers have no DOMParser — guest HTML is parsed in the tab.
 */
async function enrichLinkedInJobFromGuest(tabId, job, tabUrl = "", trace = []) {
  const out = { ...(job || {}) };
  const jobId =
    linkedInJobIdFromString(out.jobId) ||
    linkedInJobIdFromString(out.jdLink) ||
    linkedInJobIdFromString(out.applyLink) ||
    linkedInJobIdFromString(tabUrl);
  let guestAttempted = false;
  let guestOk = false;

  if (jobId) {
    out.jobId = jobId;
    out.jdLink = linkedInCleanJobLink(jobId);
  } else if (isLinkedInSearchChromeLink(out.jdLink)) {
    out.jdLink = "";
  }

  // Detect truncation on RAW text first — cleaning strips "… more" markers.
  const rawJd = String(out.jdText || "").trim();
  const wasTruncated = isTruncatedLinkedInJd(rawJd);
  let jd = linkedInCleanJdText(rawJd);
  out.jdText = jd;
  // Keep a fallback copy: if guest/Voyager fail we still return cleaned DOM text
  // instead of an empty JD field (the prior clear-on-truncate path looked "broken").
  let fallbackJd = jd;
  if (!jobId) {
    trace.push("no jobId");
    return { job: out, guestAttempted, guestOk };
  }
  // AI match / BETA card text is long enough to look like a JD — never accept it.
  if (jd && /show match details|your profile and resume match|is this information helpful/i.test(jd)) {
    trace.push("dom jd was match card");
    jd = "";
    out.jdText = "";
    fallbackJd = "";
  }
  // Collapsed "… more" / Show more stubs are incomplete — still fetch guest.
  if (wasTruncated || isTruncatedLinkedInJd(jd)) {
    trace.push("dom jd truncated");
    fallbackJd = jd || linkedInCleanJdText(rawJd);
    jd = "";
    out.jdText = "";
  }
  if (!isThinLinkedInJd(jd) && !wasTruncated && !isTruncatedLinkedInJd(jd)) {
    trace.push(`dom jd ${jd.length}`);
    return { job: out, guestAttempted, guestOk: true };
  }

  guestAttempted = true;

  // Guest HTML first (timeout-bounded). Voyager is a short backup.
  const urls = [
    `https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${jobId}`,
    `https://www.linkedin.com/jobs/view/${jobId}`
  ];
  let urlIdx = 0;
  for (const url of urls) {
    urlIdx += 1;
    for (const credentials of ["omit", "include"]) {
      const tag = `g${urlIdx}${credentials === "omit" ? "o" : "i"}`;
      try {
        let res = await linkedInFetchWithTimeout(
          url,
          { credentials, headers: { Accept: "text/html" }, cache: "no-store" },
          8000
        );
        if (res.status === 429 || res.status === 999) {
          await sleep(500);
          res = await linkedInFetchWithTimeout(
            url,
            { credentials, headers: { Accept: "text/html" }, cache: "no-store" },
            8000
          );
        }
        if (!res.ok) {
          trace.push(`${tag}:${res.status}`);
          continue;
        }
        const html = await res.text();
        if (!html || html.length < 200) {
          trace.push(`${tag}:empty`);
          continue;
        }
        if (
          !/(show-more-less-html__markup|description__text|jobs-description|about the job|sobre a vaga)/i.test(
            html
          )
        ) {
          trace.push(`${tag}:no-markup(${html.length})`);
          continue;
        }
        const parsed = await parseLinkedInGuestHtmlInTab(tabId, html);
        const guestJd = linkedInCleanJdText(parsed?.jdText || "");
        if (guestJd.length >= 160 && !isTruncatedLinkedInJd(guestJd)) {
          out.jdText = guestJd;
          if (!out.jobTitle && parsed.jobTitle) out.jobTitle = String(parsed.jobTitle).trim();
          if (!out.companyName && parsed.companyName) {
            out.companyName = String(parsed.companyName).trim();
          }
          trace.push(`${tag} ok ${guestJd.length}`);
          guestOk = true;
          return { job: out, guestAttempted, guestOk };
        }
        if (guestJd.length > String(out.jdText || "").length) {
          out.jdText = guestJd;
        }
        trace.push(`${tag}:parse-thin(${guestJd.length})`);
      } catch (err) {
        const msg = String(err?.name || err?.message || err);
        trace.push(`${tag}:${/abort/i.test(msg) ? "timeout" : `err ${msg.slice(0, 30)}`}`);
      }
    }
  }

  const voyager = await fetchLinkedInVoyagerJobInTab(tabId, jobId, trace);
  const voyagerJd = linkedInCleanJdText(voyager?.jdText || "");
  if (voyagerJd.length >= 160 && !isTruncatedLinkedInJd(voyagerJd)) {
    out.jdText = voyagerJd;
    if (!out.jobTitle && voyager.jobTitle) out.jobTitle = String(voyager.jobTitle).trim();
    if (!out.companyName && voyager.companyName) {
      out.companyName = String(voyager.companyName).trim();
    }
    trace.push(`voyager ok ${voyagerJd.length}`);
    guestOk = true;
    return { job: out, guestAttempted, guestOk };
  }

  // Prefer any longer guest/voyager attempt residue; else restore cleaned DOM fallback.
  const finalJd = linkedInCleanJdText(out.jdText || "");
  if (!isThinLinkedInJd(finalJd) && !isTruncatedLinkedInJd(finalJd)) {
    out.jdText = finalJd;
  } else if (fallbackJd && fallbackJd.length >= 40) {
    out.jdText = fallbackJd;
    trace.push(`fallback dom ${fallbackJd.length}`);
  } else {
    out.jdText = finalJd;
  }
  return { job: out, guestAttempted, guestOk };
}

async function scrapeIndeedJobFromTab(tabId) {
  await sleep(200);
  const result = await invokeTabJobScrape(tabId);
  if (!result?.ok || !result.jobData) {
    throw new Error(result?.error || "Could not read the selected Indeed job.");
  }
  return result.jobData;
}

const LINKEDIN_SCRAPE_BG_BUILD = "bg-2026-11-05.jd10";

function linkedInFetchWithTimeout(url, opts = {}, ms = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  return fetch(url, { ...opts, signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

/** Scrape title/company/link/JD from the user's active tab (any supported ATS / schema.org). */
async function scrapeActiveJobTab() {
  const tab = await resolveJobScrapeTab();
  if (!tab?.id) {
    throw new Error("No active tab.");
  }
  const url = String(tab.url || "");
  if (!/^https?:\/\//i.test(url)) {
    throw new Error("Open a job posting tab (http/https), then try again.");
  }

  let isDice = false;
  let isLinkedIn = false;
  let isIndeed = false;
  try {
    const host = new URL(url).hostname;
    isDice = /(^|\.)dice\.com$/i.test(host);
    isLinkedIn = /(^|\.)linkedin\.com$/i.test(host);
    isIndeed = /(^|\.)indeed\.com$/i.test(host);
  } catch {
    isDice = false;
    isLinkedIn = false;
    isIndeed = false;
  }

  // LinkedIn: resolve live currentJobId first so guest JD can run even if DOM scrape is thin.
  let liveTabUrl = url;
  let liveJobId = "";
  let guestAttempted = false;
  let guestOk = false;
  const trace = [];
  if (isLinkedIn) {
    const live = await readLiveLinkedInJobContext(tab.id);
    if (live.href) liveTabUrl = live.href;
    liveJobId = live.jobId || linkedInJobIdFromString(liveTabUrl) || linkedInJobIdFromString(url);
    trace.push(liveJobId ? `id ${liveJobId}` : "id none");
  }
  let contentBuild = "";

  const isThinJd = isThinLinkedInJd;

  let result = null;
  let lastErr = "";
  // LinkedIn + known jobId: one timed DOM pass for title/company, then guest/Voyager.
  // Extra retries here were hanging Scrape on AI Search (status stuck on "Scraping…").
  const attempts = isLinkedIn && liveJobId ? 1 : isDice || isLinkedIn ? 3 : 3;
  for (let i = 0; i < attempts; i++) {
    await sleep(i === 0 ? 150 : isDice || isLinkedIn ? 700 : 600);
    try {
      const scrapePromise = invokeTabJobScrape(tab.id);
      result =
        isLinkedIn
          ? await Promise.race([
              scrapePromise,
              sleep(14000).then(() => ({
                ok: false,
                error: "content scrape timed out (14s)"
              }))
            ])
          : await scrapePromise;
    } catch (err) {
      lastErr = String(err?.message || err);
      result = null;
      if (isLinkedIn) trace.push(`dom err ${lastErr.slice(0, 50)}`);
      continue;
    }
    if (result?.build) contentBuild = String(result.build);
    if (!result?.ok || !result.jobData) {
      lastErr = result?.error || "No job details found";
      if (isLinkedIn) trace.push(`dom ${lastErr.slice(0, 40)}`);
      continue;
    }
    const probe = result.jobData || {};
    const title = String(probe.jobTitle || probe.title || "").trim();
    const text = String(probe.jdText || "").trim();
    // SPA boards hydrate late — retry while JD is still a stub / header-only.
    // LinkedIn with a known jobId can stop early: guest enrich fills the JD next.
    if (isLinkedIn && liveJobId && title) break;
    if (title && isThinJd(text) && i < attempts - 1) continue;
    if (title || text) break;
  }

  if (!result?.ok || !result.jobData) {
    // LinkedIn with a resolved id can still succeed via guest-only enrich.
    if (!(isLinkedIn && liveJobId)) {
      throw new Error(
        lastErr
          ? `Could not scrape this tab (${lastErr}). Open a Greenhouse, Workday, Indeed, Dice, LinkedIn, Jobright, or similar job page.`
          : "No job details found on this page. Open a Greenhouse, Workday, Indeed, Dice, LinkedIn, or similar job listing, or paste the JD manually."
      );
    }
    result = { ok: true, site: "linkedin", jobData: {} };
  }
  let d = { ...(result.jobData || {}) };
  if (isLinkedIn && liveJobId) {
    d.jobId = liveJobId;
    d.jdLink = linkedInCleanJobLink(liveJobId);
  }

  if (isLinkedIn) {
    const enriched = await enrichLinkedInJobFromGuest(tab.id, d, liveTabUrl, trace);
    d = enriched.job;
    guestAttempted = enriched.guestAttempted;
    guestOk = enriched.guestOk;
  }

  let jobTitle = String(d.jobTitle || d.title || "").trim();
  if (isIndeed && isIndeedSearchChromeTitle(jobTitle)) jobTitle = "";
  const companyName = String(d.companyName || d.company || "").trim();
  const jdText = isLinkedIn
    ? linkedInCleanJdText(d.jdText || "")
    : String(d.jdText || "").trim();
  let jdLink = String(d.jdLink || d.applyLink || "").trim();
  let jobId = "";
  if (isDice) {
    try {
      const selected = new URL(url).searchParams.get("selectedJobId");
      if (selected) jdLink = `https://www.dice.com/job-detail/${selected}`;
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* keep scraped link */
    }
  }
  if (isIndeed) {
    const viewLink = indeedViewJobLink(jdLink || url, url);
    if (viewLink) jdLink = viewLink;
  }
  if (isLinkedIn) {
    jobId =
      linkedInJobIdFromString(d.jobId) ||
      linkedInJobIdFromString(liveJobId) ||
      linkedInJobIdFromString(jdLink) ||
      linkedInJobIdFromString(liveTabUrl) ||
      linkedInJobIdFromString(url);
    if (jobId) {
      jdLink = linkedInCleanJobLink(jobId);
    } else if (!jdLink || isLinkedInSearchChromeLink(jdLink)) {
      // Never keep bare /jobs/search-results as the JD link.
      jdLink = "";
    }
  } else if (!jdLink) {
    jdLink = url;
  }
  if (!jdText && !jobTitle && !(isLinkedIn && jobId)) {
    throw new Error(
      "No job details found on this page. Open a Greenhouse, Workday, Indeed, Dice, LinkedIn, or similar job listing."
    );
  }
  return {
    jobTitle,
    companyName,
    jdText,
    jdLink,
    jobId,
    guestAttempted: isLinkedIn ? guestAttempted : false,
    guestOk: isLinkedIn ? guestOk : false,
    site: result.site || (isLinkedIn ? "linkedin" : ""),
    bgBuild: LINKEDIN_SCRAPE_BG_BUILD,
    contentBuild,
    debug: isLinkedIn ? trace.join(" | ") : ""
  };
}

async function enqueueIndeedGrabbedJob(raw) {
  const data = await chrome.storage.local.get([
    ALL_US_JOBS_KEY,
    QUEUE_KEY,
    REMOVED_JOB_IDENTITIES_KEY
  ]);
  const previousAll = Array.isArray(data[ALL_US_JOBS_KEY]) ? data[ALL_US_JOBS_KEY] : [];
  const previousQueue = Array.isArray(data[QUEUE_KEY]) ? data[QUEUE_KEY] : [];
  const removedIdentities = new Set(
    Array.isArray(data[REMOVED_JOB_IDENTITIES_KEY])
      ? data[REMOVED_JOB_IDENTITIES_KEY].map(String)
      : []
  );
  const nextRow =
    previousAll.reduce((max, job) => Math.max(max, Number(job?.csvRow || 0)), 0) + 1;
  const hosted = Boolean(raw.applyOnIndeed || raw.indeedApplyOnSite || raw.hostedApply);
  let candidate = normalizeIndeedCapturedJob(
    {
      title: raw.jobTitle || raw.title || "",
      company: raw.companyName || raw.company || "",
      jdLink: raw.jdLink || raw.applyLink || "",
      jdText: raw.jdText || "",
      location: raw.jobLocation || raw.location || "",
      salary: raw.salaryRaw || [raw.salaryMin, raw.salaryMax].filter(Boolean).join(" - "),
      remoteRestrictedTo: /remote/i.test(String(raw.workArrangement || raw.jobLocation || ""))
        ? "United States"
        : "",
      isRemote: /remote/i.test(String(raw.workArrangement || raw.jobLocation || "")),
      applyOnIndeed: hosted,
      indeedApplyOnSite: hosted,
      hostedApply: hosted,
      externalApply: !hosted,
      applyEvidence: hosted ? "hosted" : "unknown",
      source: "indeed"
    },
    nextRow
  );
  if (!candidate.title || !candidate.jdLink) {
    throw new Error("Indeed page is missing a job title or link. Select a job in the results pane first.");
  }
  if (!candidate.jdText || candidate.jdText.length < 40) {
    throw new Error("Indeed job description looks empty. Wait for the details pane to finish loading.");
  }
  if (removedIdentities.has(jobIdentity(candidate))) {
    throw new Error("That job was previously removed from the queue.");
  }
  const prior = previousAll.find((j) => jobIdentity(j) === jobIdentity(candidate));
  if (prior) {
    candidate = {
      ...prior,
      ...candidate,
      csvRow: prior.csvRow,
      status: prior.status === "done" || prior.applied ? prior.status : "pending",
      attempts: prior.attempts || 0,
      jobDir: prior.jobDir || "",
      applied: Boolean(prior.applied)
    };
  }
  const incoming = prior
    ? previousAll.map((j) => (jobIdentity(j) === jobIdentity(candidate) ? candidate : j))
    : [...previousAll, candidate];
  const merged = mergeParsedJobs(previousAll, previousQueue, incoming);
  const filtered = filterJobsByChannel(merged.allUsJobs, "indeed");
  await chrome.storage.local.set({
    [ALL_US_JOBS_KEY]: merged.allUsJobs,
    [QUEUE_KEY]: filtered,
    [JOB_CHANNEL_FILTER_KEY]: "indeed",
    csv_file_name: "Indeed selected job",
    csv_total_rows: merged.allUsJobs.length
  });
  return {
    job: filtered.find((j) => jobIdentity(j) === jobIdentity(candidate)) || candidate,
    duplicated: Boolean(prior)
  };
}

/** Grab selected Indeed job → resume/sheet → optional full auto-apply. */
async function runIndeedGrabAndApply({ autoApply = true } = {}) {
  if (isRunning) throw new Error("Pause the generation/apply batch before grabbing an Indeed job.");
  isRunning = true;
  startKeepAlive();
  const setGrab = (status, message) =>
    chrome.storage.local
      .set({ indeed_grab_status: { status, message, updatedAt: Date.now() } })
      .catch(() => {});
  await chrome.storage.local.set({ generation_running: true });
  await setGrab("running", autoApply ? "Grabbing → resume → auto-apply…" : "Grabbing into queue…");
  try {
    const tab = await findActiveIndeedTab();
    await setStatus("Indeed: reading the selected job…");
    const scraped = await scrapeIndeedJobFromTab(tab.id);
    const { job, duplicated } = await enqueueIndeedGrabbedJob(scraped);
    const hosted = isIndeedHostedApplyJob(job) || isExplicitlyHostedIndeedJob(scraped);
    await setStatus(
      duplicated
        ? `Indeed: refreshed ${job.title} @ ${job.company} (already in queue)`
        : `Indeed: grabbed ${job.title} @ ${job.company}`
    );

    if (job.status === "done" && job.applied) {
      await setStatus(`Indeed: ${job.company} / ${job.title} already applied.`);
      await setGrab("idle", `Already applied — ${job.company} / ${job.title}`);
      return { ok: true, job, skipped: true, reason: "already-applied" };
    }

    let result = null;
    if (job.status !== "done" || !job.jobDir) {
      const preSkipReason = await getPreGenerateSkipReason({
        csvRow: job.csvRow,
        companyName: job.company,
        company: job.company,
        jdLink: job.jdLink || ""
      });
      if (preSkipReason) {
        await markJobSkippedAsDuplicate(job.csvRow, preSkipReason);
        await setStatus(`Indeed: skipped before generate — ${preSkipReason}`);
        await setGrab("idle", `Skipped — ${preSkipReason}`);
        return { ok: true, job, skipped: true, reason: preSkipReason };
      }

      await updateQueueJob(job.csvRow, { status: "running", error: "" });
      const person = await getActivePerson();
      try {
        result = await runAutoJob({
          csvRow: job.csvRow,
          jobTitle: job.title,
          companyName: job.company,
          jdLink: job.jdLink,
          jdText: job.jdText || "",
          salary: job.salary || "",
          outputDir: await resolveOutputDir(),
          templateId: await pickTemplateId({}, person),
          resumeFilePrefix: normalizeResumeFilePrefix(
            person.resumeFilePrefix,
            person.name || person.label || ""
          ),
          personName: person.name || person.label || "",
          profileId: person.id,
          bidSource: "indeed-grab"
        });
      } catch (genErr) {
        const genMsg = String(genErr?.message || genErr);
        if (genMsg.startsWith("__DUPLICATE_SKIP__:")) {
          const reason = genMsg.slice("__DUPLICATE_SKIP__:".length) || "duplicate job link";
          await markJobSkippedAsDuplicate(job.csvRow, reason);
          await setStatus(`Indeed: skipped before generate — ${reason}`);
          await setGrab("idle", `Skipped — ${reason}`);
          return { ok: true, job, skipped: true, reason };
        }
        if (genMsg.startsWith("__INACTIVE_SKIP__:")) {
          const reason = genMsg.slice("__INACTIVE_SKIP__:".length) || "inactive job";
          await markJobSkippedAsInactive(job.csvRow, reason, {
            csvRow: job.csvRow,
            jobTitle: job.title,
            companyName: job.company,
            jdLink: job.jdLink || ""
          });
          await setStatus(`Indeed: inactive job — skipped before generate.`);
          await setGrab("idle", `Inactive — ${job.company} / ${job.title}`);
          return { ok: true, job, skipped: true, reason, inactive: true };
        }
        if (genMsg.startsWith("__ALREADY_APPLIED_SKIP__:")) {
          const reason = genMsg.slice("__ALREADY_APPLIED_SKIP__:".length) || "already applied";
          await markJobSkippedAsAlreadyApplied(job.csvRow, reason, {
            csvRow: job.csvRow,
            jobTitle: job.title,
            companyName: job.company,
            jdLink: job.jdLink || ""
          });
          await setStatus(`Indeed: already applied — marked Applied, skipped generate.`);
          await setGrab("idle", `Already applied — ${job.company} / ${job.title}`);
          return { ok: true, job, skipped: true, reason, alreadyApplied: true };
        }
        throw genErr;
      }
      await updateQueueJob(job.csvRow, {
        status: "done",
        jobDir: result.savedDir,
        profileId: person.id,
        atsScore: result.atsEvaluation?.score ?? null,
        atsGrade: result.atsEvaluation?.grade || "",
        atsEvaluation: result.atsEvaluation || null,
        ...rowEngineFields(result),
        error: ""
      });
      await setStatus(`Indeed: resume saved for ${job.company} / ${job.title}.`);
      if (result?.aiTabId) {
        if (autoApply) {
          // Clean chat now; don't burn the full inter-job gap before Apply.
          try {
            await deleteCurrentAiConversation(result.aiTabId, { chatId: result.aiChatId || "" });
          } catch (cleanupErr) {
            await setStatus(
              `Indeed: files ready; chat cleanup skipped: ${String(cleanupErr?.message || cleanupErr)}`
            );
          }
        } else {
          await cooldownBeforeNextJob({
            aiTabId: result.aiTabId,
            aiChatId: result.aiChatId || "",
            reason: "next action"
          });
        }
      }
    }

    if (!autoApply) {
      await setGrab("idle", `Queued — ${job.company} / ${job.title}`);
      return { ok: true, job, result, applied: false };
    }
    if (!hosted) {
      await setStatus(
        `Indeed: files ready for ${job.company} — external ATS (not Apply-on-Indeed). Use Apply + Autofill panel.`
      );
      await setGrab("idle", `External ATS — ${job.company} / ${job.title}`);
      return { ok: true, job, result, applied: false, external: true };
    }

    // Indeed is panel-only (Dice alone keeps SW auto-apply). Open apply URL + Autofill panel.
    await persistJobContextForAutofill({
      csvRow: job.csvRow,
      jobTitle: job.title,
      companyName: job.company,
      jdLink: job.jdLink,
      jobDir: result?.savedDir || job.jobDir || ""
    });
    const opened = await openJobAndApply(job.jdLink, {
      openOnly: true,
      csvRow: job.csvRow,
      jobDir: result?.savedDir || job.jobDir || "",
      jdLink: job.jdLink
    });
    await setStatus(
      `Indeed: ${opened?.detail || "Autofill panel ready"} — fill from the panel (Q&A bank, uploads).`
    );
    await setGrab("idle", `Panel ready — ${job.company} / ${job.title}`);
    return { ok: true, job, result, opened, applied: false, panelOnly: true };
  } catch (err) {
    await setGrab("error", String(err?.message || err));
    throw err;
  } finally {
    isRunning = false;
    stopKeepAlive();
    await chrome.storage.local.set({ generation_running: false });
    const latest = (await chrome.storage.local.get("indeed_grab_status")).indeed_grab_status;
    if (latest?.status === "running") {
      await setGrab("idle", "Select a job on Indeed, then grab it.");
    }
  }
}

/** Ensure the CSV poll alarm matches current settings. */
async function syncCsvSourceAlarm() {
  const settings = await getCsvSourceSettings();
  const need =
    settings.urlEnabled ||
    settings.pinEnabled ||
    settings.nativeEnabled;
  try {
    await chrome.alarms.clear(CSV_SOURCE_ALARM);
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    // ignore
  }
  if (!need) return { scheduled: false };
  const minutes = clampPollMinutes(settings.pollMinutes);
  await chrome.alarms.create(CSV_SOURCE_ALARM, { periodInMinutes: minutes });
  return { scheduled: true, minutes };
}

async function ensureOffscreenDocument() {
  if (!chrome.offscreen?.createDocument) {
    throw new Error("Offscreen API unavailable in this Chrome build.");
  }
  try {
    const contexts = await chrome.runtime.getContexts?.({
      contextTypes: ["OFFSCREEN_DOCUMENT"]
    });
    if (Array.isArray(contexts) && contexts.length) return;
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    // getContexts may be missing — try create and ignore "already exists"
  }
  try {
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["DOM_SCRAPING"],
      justification: "Read pinned jobs CSV via File System Access API"
    });
  } catch (err) {
    const msg = String(err?.message || err);
    if (!/already|exists/i.test(msg)) throw err;
  }
}

async function readPinnedCsvViaOffscreen() {
  await ensureOffscreenDocument();
  // Brief settle so the offscreen listener is registered.
  await new Promise((r) => setTimeout(r, 50));
  const result = await chrome.runtime.sendMessage({ type: "offscreen_read_pinned_csv" });
  if (result == null) {
    throw new Error("Offscreen CSV reader did not respond.");
  }
  return result;
}

async function fetchCsvFromUrl(url) {
  const target = String(url || "").trim();
  if (!target) throw new Error("CSV URL is empty.");
  const res = await fetch(target, { cache: "no-store" });
  if (!res.ok) throw new Error(`CSV URL HTTP ${res.status}`);
  const text = await res.text();
  if (!String(text || "").trim()) throw new Error("CSV URL returned empty body.");
  let fileName = "jobs_url.csv";
  try {
    fileName = decodeURIComponent(target.split("?")[0].split("/").pop() || fileName);
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    // keep default
  }
  return { text, fileName };
}

/**
 * Load jobs from a capture Google Sheet tab (Role/Company/Link/JD/Salary).
 * Replaces all_us_jobs like a fresh CSV upload; never auto-starts batch.
 * Bid-tracking dedupe still uses the active person's tab via getSheetConfig().
 */
const DEFAULT_CAPTURE_TAB = "US-SF-Jobs";

async function ingestSheetJobs({
  spreadsheetUrl = "",
  webAppUrl = "",
  sheetName = "",
  sheetGid = ""
} = {}) {
  let sourceUrl = String(spreadsheetUrl || "").trim();
  let endpoint = String(webAppUrl || "").trim();
  let tabName = String(sheetName || "").trim();
  const stored = await chrome.storage.local.get([
    "jobs_sheet_source_url",
    "jobs_sheet_source_tab",
    "sheets_web_app_url",
    "spreadsheet_url"
  ]);
  if (!sourceUrl) sourceUrl = String(stored.jobs_sheet_source_url || "").trim();
  if (!endpoint) endpoint = String(stored.sheets_web_app_url || "").trim();
  if (!tabName) tabName = String(stored.jobs_sheet_source_tab || "").trim();
  if (!sourceUrl) {
    throw new Error("Paste a Jobs sheet URL (Google Sheets edit link, with gid for the tab).");
  }
  if (!endpoint) {
    throw new Error("Paste the Apps Script Web App URL in the Google Sheet section.");
  }

  const gid =
    sheetGid !== "" && sheetGid != null
      ? String(sheetGid).trim()
      : extractSpreadsheetGid(sourceUrl);
  if (!tabName && !gid) {
    tabName = DEFAULT_CAPTURE_TAB;
  }

  const fetched = await fetchCaptureSheetJobs({
    spreadsheetUrl: sourceUrl,
    webAppUrl: endpoint,
    sheetName: tabName,
    sheetGid: gid
  });
  const mapped = captureRowsToJobs(fetched.rows, { sheetName: fetched.sheetName });
  const removedData = await chrome.storage.local.get([
    REMOVED_JOB_IDENTITIES_KEY,
    JOB_CHANNEL_FILTER_KEY
  ]);
  const removedIdentities = new Set(
    Array.isArray(removedData[REMOVED_JOB_IDENTITIES_KEY])
      ? removedData[REMOVED_JOB_IDENTITIES_KEY].map(String)
      : []
  );
  const person = await getActivePerson().catch(() => null);
  const tagProfile = (job) => {
    if (!person?.id) return job;
    return { ...job, profileId: job.profileId || person.id };
  };
  const allUsJobs = mapped.usJobs
    .filter((job) => !removedIdentities.has(jobIdentity(job)))
    .map((job) => tagProfile({ ...job, status: "pending" }));
  const channel = normalizeChannelFilter(
    removedData[JOB_CHANNEL_FILTER_KEY] || DEFAULT_CHANNEL_FILTER
  );
  const filtered = filterJobsByChannel(allUsJobs, channel);

  // The load replaces the queue: keep the employers of its Applied rows (applied-company history).
  await rememberAppliedCompaniesOfQueue("queue");
  await chrome.storage.local.set({
    [ALL_US_JOBS_KEY]: allUsJobs,
    [QUEUE_KEY]: filtered,
    [JOB_CHANNEL_FILTER_KEY]: channel,
    batch_state: "idle",
    csv_file_name: mapped.sheetLabel,
    csv_total_rows: mapped.totalRows,
    csv_dropped_non_us: mapped.droppedEmpty,
    jobs_sheet_source_url: sourceUrl,
    jobs_sheet_source_tab: fetched.sheetName || "",
    job_batch_source: "sheet"
  });

  let dedupe = { checked: false, skipped: 0 };
  try {
    dedupe = await dedupeQueueAgainstSheet({ notifySlack: true });
  } catch (err) {
    dedupe = { checked: false, skipped: 0, error: String(err?.message || err) };
  }

  try {
    await hydrateQueueFromDisk();
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* native host optional */
  }

  const queue = await getQueue();
  const pending = queue.filter(
    (j) => j.status === "pending" || j.status === "error" || j.status === "failed"
  ).length;

  const status =
    `Sheet (${fetched.sheetName || "tab"}): ${mapped.totalRows} rows → ${allUsJobs.length} jobs · ${pending} pending · sheet skipped ${dedupe.skipped || 0}. Review jobs, then click Start.`;
  await setStatus(status);
  await setBatchState("idle");

  return {
    ok: true,
    fileName: mapped.sheetLabel,
    sheetName: fetched.sheetName || "",
    totalRows: mapped.totalRows,
    loaded: allUsJobs.length,
    pending,
    droppedEmpty: mapped.droppedEmpty,
    dedupe,
    queue
  };
}

/**
 * Parse CSV text, merge with existing queue by job identity, sheet-dedupe, optionally auto-start.
 */
async function ingestCsvText({
  text,
  fileName = "jobs.csv",
  source = "manual",
  autoStart = false,
  force = false
} = {}) {
    const body = String(text || "");
  if (!body.trim()) throw new Error("CSV text is empty.");

  const fp = await fingerprintText(body);
  const settings = await getCsvSourceSettings();
  if (!force && settings.lastFingerprint && settings.lastFingerprint === fp) {
    await saveCsvSourceSettings({
      lastStatus: `Unchanged (${source}) — fingerprint match`,
      lastIngestAt: Date.now(),
      lastSource: source
    });
    return {
      ok: true,
      unchangedFile: true,
      added: 0,
      pending: 0,
      fileName,
      source
    };
  }

  const parsed = parseJobsCsv(body);
  const data = await chrome.storage.local.get([
    ALL_US_JOBS_KEY,
    QUEUE_KEY,
    JOB_CHANNEL_FILTER_KEY,
    REMOVED_JOB_IDENTITIES_KEY,
    "batch_output_dir"
  ]);
  const previousAll = Array.isArray(data[ALL_US_JOBS_KEY]) ? data[ALL_US_JOBS_KEY] : [];
  const previousQueue = Array.isArray(data[QUEUE_KEY]) ? data[QUEUE_KEY] : [];
  const removedIdentities = new Set(
    Array.isArray(data[REMOVED_JOB_IDENTITIES_KEY])
      ? data[REMOVED_JOB_IDENTITIES_KEY].map(String)
      : []
  );
  const reviewableJobs = parsed.usJobs.filter(
    (job) => !removedIdentities.has(jobIdentity(job))
  );
  const merged = mergeParsedJobs(previousAll, previousQueue, reviewableJobs);
  const channel = normalizeChannelFilter(data[JOB_CHANNEL_FILTER_KEY] || DEFAULT_CHANNEL_FILTER);
  const person = await getActivePerson().catch(() => null);
  const tagProfile = (job) => {
    if (!person?.id) return job;
    return { ...job, profileId: job.profileId || person.id };
  };
  const filtered = filterJobsByChannel(merged.allUsJobs, channel).map(tagProfile);
  const taggedAll = merged.allUsJobs.map(tagProfile);

  // Keep the employers of the Applied rows before the stored queue is rewritten.
  await rememberAppliedCompaniesOfQueue("queue");
  await chrome.storage.local.set({
    [ALL_US_JOBS_KEY]: taggedAll,
    [QUEUE_KEY]: filtered,
    [JOB_CHANNEL_FILTER_KEY]: channel,
    csv_file_name: fileName,
    csv_total_rows: parsed.totalRows,
    csv_dropped_non_us: parsed.droppedNonUs
  });

  let dedupe = { checked: false, skipped: 0 };
  try {
    dedupe = await dedupeQueueAgainstSheet({ notifySlack: merged.added > 0 });
  } catch (err) {
    dedupe = { checked: false, skipped: 0, error: String(err?.message || err) };
  }

  try {
    await hydrateQueueFromDisk();
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* native host optional */
  }

  const queue = await getQueue();
  const pending = queue.filter(
    (j) => j.status === "pending" || j.status === "error" || j.status === "failed"
  ).length;

  const status = `CSV (${source}): +${merged.added} new · ${pending} pending · sheet skipped ${dedupe.skipped || 0}. Review jobs, then click Start.`;
  await saveCsvSourceSettings({
    lastFingerprint: fp,
    lastIngestAt: Date.now(),
    lastSource: source,
    lastStatus: status
  });
  await setStatus(status);

  let started = false;
  if (autoStart && pending > 0 && !isRunning) {
    const person = await getActivePerson().catch(() => null);
    if (person) {
      isRunning = true;
      started = true;
      const outputDir = await resolveOutputDir(data.batch_output_dir);
      (async () => {
        await recoverInterruptedBatch("CSV auto-source starting batch…", {
          retryFailed: true
        }).catch(() => {});
        isRunning = true;
        await runBatchLoop(outputDir);
      })().catch(async (err) => {
        isRunning = false;
        stopKeepAlive();
        await setBatchState("idle");
        await chrome.storage.local.set({ generation_running: false });
        await setStatus(`Batch failed after CSV ingest: ${String(err?.message || err)}`);
      });
    }
  }

  return {
    ok: true,
    unchangedFile: false,
    added: merged.added,
    updated: merged.updated,
    unchanged: merged.unchanged,
    pending,
    skippedSheet: dedupe.skipped || 0,
    totalUs: merged.allUsJobs.length,
    fileName,
    source,
    started,
    dedupeError: dedupe.error || ""
  };
}

async function pollCsvSources({ reason = "poll", force = false } = {}) {
  const settings = await getCsvSourceSettings();
  const errors = [];

  if (settings.urlEnabled && settings.url) {
    try {
      const { text, fileName } = await fetchCsvFromUrl(settings.url);
      const result = await ingestCsvText({
        text,
        fileName,
        source: "url",
        autoStart: false,
        force
      });
      if (!result.unchangedFile) return { ok: true, via: "url", result, reason };
    } catch (err) {
      errors.push(`url: ${String(err?.message || err)}`);
    }
  }

  if (settings.pinEnabled) {
    try {
      const pinned = await readPinnedCsvViaOffscreen();
      if (pinned?.ok && pinned.text) {
        const result = await ingestCsvText({
          text: pinned.text,
          fileName: pinned.fileName || settings.pinFileName || "jobs.csv",
          source: "pinned",
          autoStart: false,
          force
        });
        if (!result.unchangedFile) return { ok: true, via: "pinned", result, reason };
      } else if (pinned?.reason === "permission") {
        errors.push("pinned: permission needed — open the bot and click Refresh CSV");
      } else if (pinned?.reason === "no_handle") {
        errors.push("pinned: no file pinned");
      } else if (pinned?.error) {
        errors.push(`pinned: ${pinned.error}`);
      }
    } catch (err) {
      errors.push(`pinned: ${String(err?.message || err)}`);
    }
  }

  if (settings.nativeEnabled) {
    try {
      if (!getNativePort()) connectNativeHost({ path: getNativeWatchPath() || "" });
      getNativePort()?.postMessage({
        type: "read",
        path: getNativeWatchPath() || undefined
      });
      await saveCsvSourceSettings({
        lastStatus: `Native read requested (${reason})`
      });
      return { ok: true, via: "native", reason };
    } catch (err) {
      errors.push(`native: ${String(err?.message || err)}`);
    }
  }

  if (errors.length) {
    await saveCsvSourceSettings({ lastStatus: errors.join(" · ") });
    return { ok: false, errors, reason };
  }
  await saveCsvSourceSettings({
    lastStatus: `No CSV changes (${reason})`
  });
  return { ok: true, unchanged: true, reason };
}

// Kick native host / alarm on SW start when enabled.
(async () => {
  try {
    await syncCsvSourceAlarm();
    const settings = await getCsvSourceSettings();
    if (settings.nativeEnabled) {
      connectNativeHost({});
    }
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    // best-effort
  }
})();

/**
 * chrome.runtime.onMessage handlers, keyed by message.type. Each gets
 * (message, sender, sendResponse, type, senderTabId) and returns what the listener
 * returns (true = sendResponse is called later).
 */
const RUNTIME_MESSAGE_HANDLERS = {
  scrape_active_job_tab(message, sender, sendResponse, type, senderTabId) {
    scrapeActiveJobTab()
      .then((data) => safeSendResponse(sendResponse, { ok: true, ...data }))
      .catch((err) =>
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) })
      );
    return true;
  },
  open_app_window(message, sender, sendResponse, type, senderTabId) {
    openBotAppWindow()
      .then((result) => safeSendResponse(sendResponse, result))
      .catch((err) =>
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) })
      );
    return true;
  },
  dock_to_side_panel(message, sender, sendResponse, type, senderTabId) {
    dockToSidePanel(message.sourceWindowId ?? null)
      .then((result) => safeSendResponse(sendResponse, result))
      .catch((err) =>
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) })
      );
    return true;
  },
  indeed_grab_and_apply(message, sender, sendResponse, type, senderTabId) {
    if (isRunning) {
      safeSendResponse(sendResponse, {
        ok: false,
        error: "Pause the generation/apply batch before grabbing an Indeed job."
      });
      return false;
    }
    safeSendResponse(sendResponse, { ok: true, started: true });
    runIndeedGrabAndApply({ autoApply: type === "indeed_grab_and_apply" })
      .then((result) => {
        const job = result?.job;
        const label = job ? job.company + " / " + job.title : "Indeed job";
        if (result?.skipped) {
          setStatus("Indeed: " + label + " already applied.");
          return;
        }
        if (result?.external) {
          setStatus("Indeed: files ready for " + label + " (external ATS — apply manually).");
          return;
        }
        if (result?.applied) {
          setStatus("Indeed: applied — " + label);
          return;
        }
        if (type === "indeed_grab_only") {
          setStatus("Indeed: queued " + label + ". Review then Start if needed.");
          return;
        }
        setStatus("Indeed: finished " + label);
      })
      .catch((err) => setStatus("Indeed grab failed: " + String(err?.message || err)));
    return false;
  },
  offscreen_read_pinned_csv(message, sender, sendResponse, type, senderTabId) {
    // Handled by offscreen.js when that document is the receiver.
    // If this SW somehow gets it (no offscreen), fall through as not handled.
    return false;
  },
  ingest_csv_text(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const result = await ingestCsvText({
          text: message.text,
          fileName: message.fileName || "jobs.csv",
          source: message.source || "manual",
          autoStart: message.autoStart === true,
          force: Boolean(message.force)
        });
        safeSendResponse(sendResponse, result);
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  ingest_sheet_jobs(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const result = await ingestSheetJobs({
          spreadsheetUrl: message.spreadsheetUrl || message.url || "",
          webAppUrl: message.webAppUrl || "",
          sheetName: message.sheetName || "",
          sheetGid: message.sheetGid || ""
        });
        safeSendResponse(sendResponse, result);
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  csv_source_refresh(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const result = await pollCsvSources({
          reason: "refresh",
          force: Boolean(message.force)
        });
        safeSendResponse(sendResponse, result);
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  csv_source_save(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const patch = message.settings || {};
        const next = await saveCsvSourceSettings({
          pollMinutes: clampPollMinutes(patch.pollMinutes),
          url: String(patch.url || "").trim(),
          urlEnabled: Boolean(patch.urlEnabled),
          pinEnabled: Boolean(patch.pinEnabled),
          pinFileName: String(patch.pinFileName || "").trim(),
          nativeEnabled: Boolean(patch.nativeEnabled),
          lastStatus: "Settings saved"
        });
        const alarm = await syncCsvSourceAlarm();
        if (next.nativeEnabled) {
          try {
            connectNativeHost({ path: String(message.nativePath || "").trim() });
          } catch (err) {
            next.lastStatus = `Native connect failed: ${String(err?.message || err)}`;
            await saveCsvSourceSettings({ lastStatus: next.lastStatus });
          }
        } else {
          disconnectNativePort();
        }
        safeSendResponse(sendResponse, { ok: true, settings: next, alarm });
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  csv_source_get(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const settings = await getCsvSourceSettings();
        safeSendResponse(sendResponse, {
          ok: true,
          settings,
          nativeConnected: Boolean(getNativePort()),
          extensionId: chrome.runtime.id
        });
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  dedupe_queue_against_sheet(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const result = await dedupeQueueAgainstSheet({
          notifySlack: message?.notifySlack !== false
        });
        await hydrateQueueFromDisk().catch(() => {});
        safeSendResponse(sendResponse, result);
      } catch (err) {
        safeSendResponse(sendResponse, {
          ok: false,
          checked: false,
          skipped: 0,
          error: String(err?.message || err)
        });
      }
    })();
    return true;
  },

  // Queue pre-check (text rules: closed / non-US / state residency / relocation).
  // dryRun: true = report only (safe for review before Start); false = mark rows skipped.
  precheck_queue(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const snap = await chrome.storage.local.get([BATCH_STATE_KEY]);
        const dryRun = message?.dryRun !== false;
        if (!dryRun && snap[BATCH_STATE_KEY] === "running") {
          throw new Error("Pause the batch before running the pre-check.");
        }
        const result = await precheckPendingQueue({ dryRun });
        if (!dryRun) await setStatus(formatPrecheckSummary(result));
        safeSendResponse(sendResponse, { ...result, summary: formatPrecheckSummary(result) });
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },

  // Applied-company history of the active person (popup, 2026-12-02): view, add names by hand
  // (employers confirmed only by a mail receipt), remove a manual entry. Same bucket as the
  // sheet rows of that person (person id, else "_").
  applied_companies_list(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const person = await getActivePerson().catch(() => null);
        const bucket = person?.id || "_";
        const who = String(person?.name || person?.id || "").trim();
        if (type === "applied_companies_list") {
          const map = await getAppliedCompanyHistory(person);
          safeSendResponse(sendResponse, { ok: true, person: who, summary: appliedHistorySummary(map) });
          return;
        }
        if (type === "applied_companies_import") {
          const at = new Date().toISOString();
          const res = await updateAppliedCompanyBucket(bucket, (map) =>
            importManualCompanies(map, message.text, { at })
          );
          safeSendResponse(sendResponse, {
            ok: true,
            person: who,
            added: res.added,
            already: res.already,
            invalid: res.invalid,
            summary: res.summary
          });
          return;
        }
        const res = await updateAppliedCompanyBucket(bucket, (map) =>
          removeManualCompany(map, message.key)
        );
        safeSendResponse(sendResponse, { ok: true, person: who, removed: res.removed, summary: res.summary });
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },

  // Undo one pre-check skip: row goes back to pending and is exempt from the rules from now on.
  precheck_restore(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const csvRow = Number(message.csvRow);
        if (!Number.isFinite(csvRow)) throw new Error("Missing CSV row.");
        const queue = await getQueue();
        const job = (queue || []).find((j) => Number(j.csvRow) === csvRow);
        if (!job) throw new Error(`Row ${csvRow} was not found.`);
        if (!job.precheck) throw new Error(`Row ${csvRow} was not skipped by the pre-check.`);
        if (job.applied) throw new Error(`Row ${csvRow} is already Applied.`);
        await updateQueueJob(csvRow, {
          status: "pending",
          precheckOverride: true,
          precheckRestored: { ...job.precheck, restoredAt: new Date().toISOString() },
          precheck: null,
          applyAttempted: false,
          applyAttempts: 0,
          error: ""
        });
        await setStatus(`Row ${csvRow}: pre-check skip undone — back in the queue.`);
        safeSendResponse(sendResponse, { ok: true, queue: await getQueue() });
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },

  // Row was submitted by hand (or by an agent) after the batch paused on it — record it as
  // Applied so Start does not re-open / re-apply it.
  mark_queue_job_applied(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const csvRow = Number(message.csvRow);
        if (!Number.isFinite(csvRow)) throw new Error("Missing CSV row.");
        const queue = await getQueue();
        const job = (queue || []).find((j) => Number(j.csvRow) === csvRow);
        if (!job) throw new Error(`Row ${csvRow} was not found.`);
        if (job.status === "running") throw new Error("Row is still running — pause first.");
        await releaseRowApplyTabs(csvRow).catch(() => {});
        const jobMeta = {
          csvRow,
          jobTitle: job.title || "",
          companyName: job.company || "",
          jdLink: job.jdLink || "",
          salary: job.salary || "",
          jobDir: job.jobDir || ""
        };
        const sheet = await markQueueJobAppliedOnSheet(jobMeta);
        const appliedDate = sheet?.appliedDate || formatApplicationDateTime();
        await updateQueueJob(csvRow, {
          applied: true,
          applyAttempted: true,
          appliedDate,
          error: sheet?.error ? `Applied; sheet mark failed: ${sheet.error}` : ""
        });
        await rememberApplyHistory(csvRow, {
          jobDir: job.jobDir || "",
          jdLink: job.jdLink || "",
          applied: true,
          appliedDate
        }).catch(() => {});
        await setStatus(
          sheet?.error
            ? `Row ${csvRow}: marked Applied (sheet failed: ${sheet.error}).`
            : `Row ${csvRow}: marked Applied.`
        );
        await trySlackJobStatus({
          outcome: "applied",
          csvRow,
          company: job.company || "",
          jobTitle: job.title || "",
          jdLink: job.jdLink || "",
          board: resolveHostedApplyBoard(job, { allSources: true }) || "",
          message: sheet?.error
            ? `Finished by hand — sheet mark failed: ${sheet.error}`
            : "Finished by hand — marked Applied",
          progress: await queueSlackProgress().catch(() => null)
        }).catch(() => {});
        safeSendResponse(sendResponse, { ok: true, appliedDate, queue: await getQueue() });
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },

  // User decided not to apply to this row (closed, hybrid, non-US, duplicate, …): write
  // "Skipped — <reason>" over "Ready" on the sheet and use up its apply attempts so Start
  // never re-opens it. Never touches Applied rows. Pending rows too (2026-12-01): they become
  // `skipped` (hand-skip.js handSkipPatch), so Start neither builds nor opens them.
  mark_queue_job_skipped(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const csvRow = Number(message.csvRow);
        if (!Number.isFinite(csvRow)) throw new Error("Missing CSV row.");
        const queue = await getQueue();
        const job = (queue || []).find((j) => Number(j.csvRow) === csvRow);
        if (!job) throw new Error(`Row ${csvRow} was not found.`);
        if (job.status === "running") throw new Error("Row is still running — pause first.");
        if (job.applied) throw new Error(`Row ${csvRow} is already Applied.`);
        // A row the batch could pick at any moment is only skipped while the batch is not running.
        if (isRunning && job.status !== "done" && job.status !== "skipped") {
          throw new Error("Pause the batch before skipping a row that is not built yet.");
        }
        const reason =
          String(message.reason || "").trim() || shortSkipReason(job.error) || "skipped by hand";
        const statusText = formatSkipStatus(reason);
        const sheet = await markQueueJobAppliedOnSheet(
          {
            csvRow,
            jobTitle: job.title || "",
            companyName: job.company || "",
            jdLink: job.jdLink || "",
            salary: job.salary || "",
            jobDir: job.jobDir || ""
          },
          statusText
        );
        await updateQueueJob(
          csvRow,
          handSkipPatch(job, statusText, MAX_HOSTED_APPLY_ATTEMPTS, {
            sheetError: sheet?.error || ""
          })
        );
        await setStatus(
          sheet?.error
            ? `Row ${csvRow}: marked skipped (sheet failed: ${sheet.error}).`
            : `Row ${csvRow}: marked skipped on the sheet.`
        );
        safeSendResponse(sendResponse, { ok: true, status: statusText, queue: await getQueue() });
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },

  // Undo a row "Mark skipped" (popup row button "Undo skip"): back into the queue / apply
  // backlog with fresh apply attempts; built rows keep their files and sheet goes back to Ready.
  // An unbuilt row goes back to pending and its sheet row to "Queued — skip undone", so the
  // sheet duplicate check does not skip it again (dropRequeuedSheetLinks).
  undo_queue_job_skip(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const csvRow = Number(message.csvRow);
        if (!Number.isFinite(csvRow)) throw new Error("Missing CSV row.");
        const queue = await getQueue();
        const job = (queue || []).find((j) => Number(j.csvRow) === csvRow);
        if (!job) throw new Error(`Row ${csvRow} was not found.`);
        const patch = undoHandSkipPatch(job);
        const built = patch.status === "done";
        let sheetNote = "";
        const writeSheetStatus = async (statusText) => {
          const sheet = await markQueueJobAppliedOnSheet(
            {
              csvRow,
              jobTitle: job.title || "",
              companyName: job.company || "",
              jdLink: job.jdLink || "",
              salary: job.salary || "",
              jobDir: job.jobDir || ""
            },
            statusText
          ).catch((err) => ({ error: String(err?.message || err) }));
          if (sheet?.error) sheetNote = ` (sheet failed: ${sheet.error})`;
        };
        // Unbuilt row: sheet first, so the row is never pending beside its old "Skipped — …" row.
        if (!built) await writeSheetStatus(HAND_SKIP_UNDONE_SHEET_STATUS);
        await updateQueueJob(csvRow, patch);
        if (built) await writeSheetStatus("Ready");
        const status =
          patch.status === "done"
            ? `Row ${csvRow}: skip undone — back in the auto-apply backlog${sheetNote}.`
            : `Row ${csvRow}: skip undone — back in the queue${sheetNote}.`;
        await setStatus(status);
        safeSendResponse(sendResponse, { ok: true, status, queue: await getQueue() });
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  remove_queue_job(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        if (isRunning) {
          throw new Error("Pause generation before removing a job.");
        }
        const csvRow = Number(message.csvRow);
        if (!Number.isFinite(csvRow)) throw new Error("Missing CSV row.");
        const data = await chrome.storage.local.get([
          QUEUE_KEY,
          ALL_US_JOBS_KEY,
          REMOVED_JOB_IDENTITIES_KEY
        ]);
        const queue = Array.isArray(data[QUEUE_KEY]) ? data[QUEUE_KEY] : [];
        const allJobs = Array.isArray(data[ALL_US_JOBS_KEY]) ? data[ALL_US_JOBS_KEY] : [];
        const target =
          queue.find((job) => Number(job.csvRow) === csvRow) ||
          allJobs.find((job) => Number(job.csvRow) === csvRow);
        if (!target) throw new Error(`Row ${csvRow} was not found.`);
        if (target.status === "running" || target.status === "done" || target.applied) {
          throw new Error("Only unprocessed jobs can be removed from the batch.");
        }
        const identity = jobIdentity(target);
        const removed = new Set(
          Array.isArray(data[REMOVED_JOB_IDENTITIES_KEY])
            ? data[REMOVED_JOB_IDENTITIES_KEY].map(String)
            : []
        );
        if (identity) removed.add(identity);
        const matchesTarget = (job) =>
          Number(job.csvRow) === csvRow || (identity && jobIdentity(job) === identity);
        const nextQueue = queue.filter((job) => !matchesTarget(job));
        const nextAll = allJobs.filter((job) => !matchesTarget(job));
        await chrome.storage.local.set({
          [QUEUE_KEY]: nextQueue,
          [ALL_US_JOBS_KEY]: nextAll,
          [REMOVED_JOB_IDENTITIES_KEY]: [...removed],
          generation_status: `Removed row ${csvRow} from the review batch.`
        });
        safeSendResponse(sendResponse, {
          ok: true,
          csvRow,
          removedIdentity: identity,
          queue: nextQueue,
          allJobs: nextAll
        });
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  clear_job_queue(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        isRunning = false;
                batchControl.stop = true;
        batchControl.skipCurrent = true;
        stopKeepAlive();
        // Clearing the list must not forget where the person applied (applied-company history).
        await rememberAppliedCompaniesOfQueue("queue");
        await chrome.storage.local.set({
          [QUEUE_KEY]: [],
          all_us_jobs: [],
          [BATCH_STATE_KEY]: "idle",
          generation_running: false,
          generation_status: "Job list cleared.",
          csv_file_name: "",
          csv_total_rows: 0,
          csv_dropped_non_us: 0,
          chatgpt_harvested_resume: null,
          chatgpt_json_ready: false,
          chatgpt_json_ready_at: 0,
          last_resume_json: null,
          [REMOVED_JOB_IDENTITIES_KEY]: [],
        });
        safeSendResponse(sendResponse, { ok: true });
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  reset_generation_state(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        isRunning = false;
                batchControl.stop = true;
        stopKeepAlive();
        const tab = await getOpenChatGptTab();
        if (tab?.id) {
          await chrome.tabs.reload(tab.id);
        }
        await chrome.storage.local.set({
          generation_status: "Reset complete. Job list cleared.",
          generation_running: false,
          last_response: "",
          [BATCH_STATE_KEY]: "idle",
          [QUEUE_KEY]: [],
          all_us_jobs: [],
          csv_file_name: "",
          csv_total_rows: 0,
          csv_dropped_non_us: 0,
          [REMOVED_JOB_IDENTITIES_KEY]: [],
        });
        safeSendResponse(sendResponse, { ok: true });
      } catch (err) {
        isRunning = false;
        stopKeepAlive();
        await chrome.storage.local.set({ generation_running: false });
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  send_prompt(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const tab = await getOpenChatGptTab();
        if (!tab || typeof tab.id !== "number") {
          safeSendResponse(sendResponse, {
            ok: false,
            error: "Open ChatGPT in a browser tab first."
          });
          return;
        }
        await chatgptSendPrompt(tab.id, message.prompt || "", true);
        try {
          await chrome.tabs.update(tab.id, { active: true });
        } catch (err) {
          globalThis.__bbSwallow?.(err);
          // focusing the tab is best-effort
        }
        safeSendResponse(sendResponse, { ok: true });
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  hydrate_job_dirs(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const result = await hydrateQueueFromDisk();
        safeSendResponse(sendResponse, { ok: true, ...result });
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  sync_queue_with_sheet(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const result = await syncQueueWithSheet();
        safeSendResponse(sendResponse, result);
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  reveal_job_files(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const result = await revealJobFiles({
          csvRow: message.csvRow,
          jobDir: message.jobDir,
          jdLink: message.jdLink || ""
        });
        safeSendResponse(sendResponse, { ok: true, ...result });
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  autofill_active_tab(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const result = await autofillActiveTab(message.tabId || null);
        const statusText = result.statusText || formatAutofillSummary(result);
        await setStatus(`${statusText} on the current page.`);
        safeSendResponse(sendResponse, { ok: true, ...result, statusText });
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  autofill_openai_qa(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        if (!(await isAutofillEnabled())) {
          safeSendResponse(sendResponse, {
            ok: false,
            error: "Autofill is disabled. Turn it on in Apply assist."
          });
          return;
        }
        if (!(await isOpenAiQaAssistEnabled())) {
          safeSendResponse(sendResponse, {
            ok: false,
            error: "OpenAI Custom Q&A is off. Enable it in Apply assist."
          });
          return;
        }
        const tab = await resolveAssistTab(message.tabId ?? senderTabId);
        await setStatus("Custom Q&A: answering special questions with OpenAI…");
        const result = await runCustomOpenAiQaOnTab(tab?.id || null);
        const statusText = result.statusText || formatAutofillSummary(result);
        await setStatus(statusText);
        safeSendResponse(sendResponse, { ok: true, ...result, statusText });
      } catch (err) {
        const msg = String(err?.message || err);
        await setStatus(`Custom Q&A failed: ${msg}`);
        safeSendResponse(sendResponse, { ok: false, error: msg });
      }
    })();
    return true;
  },
  custom_qa_list_questions(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        if (!(await isAutofillEnabled())) {
          safeSendResponse(sendResponse, {
            ok: false,
            error: "Autofill is disabled. Turn it on in Apply assist."
          });
          return;
        }
        const tab = await resolveAssistTab(message.tabId ?? senderTabId);
        const result = await listCustomQaPageQuestions(tab?.id || null);
        const count = result.questions?.length || 0;
        await setStatus(
          count
            ? `Custom Q&A: ${count} empty question${count === 1 ? "" : "s"} on this step.`
            : "Custom Q&A: no empty questions on this step."
        );
        safeSendResponse(sendResponse, result);
      } catch (err) {
        const msg = String(err?.message || err);
        await setStatus(`Custom Q&A scan failed: ${msg}`);
        safeSendResponse(sendResponse, { ok: false, error: msg });
      }
    })();
    return true;
  },
  custom_qa_ask(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const question = String(message.question || "").trim();
        if (!question) {
          safeSendResponse(sendResponse, { ok: false, error: "Enter or paste a question first." });
          return;
        }
        const engine = String(message.engine || "openai").toLowerCase();
        const strongModel = Boolean(message.strongModel);
        const skipBank = Boolean(message.skipBank);

        if (engine === "codex") {
          const prep = await prepareCustomQaAsk({ question, skipBank, engine: "codex" });
          if (prep.bankHit) {
            const via =
              prep.bankHit.source === "profile"
                ? `profile facts (${prep.bankHit.personLabel || "profile"})`
                : `bank (${prep.bankHit.personLabel || "profile"})`;
            await setStatus(`Custom Q&A: reused ${via}.`);
            safeSendResponse(sendResponse, prep.bankHit);
            return;
          }
          await setStatus(
            prep.reuseChat
              ? "Custom Q&A: continuing Codex on your ChatGPT account…"
              : "Custom Q&A: asking Codex on your ChatGPT account…"
          );
          const asked = await askCodexWithChatGptSession(prep.prompt, {
            conversationId: prep.codexConversationId,
            parentMessageId: prep.codexParentMessageId
          });
          const fresh = extractFreshCustomQaAnswer(asked.answer, { prompt: prep.prompt });
          const cleaned = fresh || cleanCustomQaAnswer(asked.answer);
          const promptFlat = String(prep.prompt || "").replace(/\s+/g, " ").trim();
          const answerFlat = String(cleaned || "").replace(/\s+/g, " ").trim();
          const echoed =
            /^continue in this same conversation/i.test(answerFlat) ||
            (answerFlat.length >= 40 && promptFlat.startsWith(answerFlat));
          const answer = echoed ? "" : cleaned;
          if (!answer) throw new Error("Codex returned an empty answer. Try again.");
          await markCustomQaAgentSession(prep.jobKey, {
            seeded: true,
            engine: "codex",
            conversationId: asked.conversationId,
            parentMessageId: asked.parentMessageId
          }).catch(() => null);
          await saveCustomQaAnswer({ question, answer, source: "codex" }).catch(() => null);
          await setStatus(
            prep.reuseChat
              ? "Custom Q&A: answer ready (Codex account, same job thread) · saved to bank."
              : "Custom Q&A: answer ready (Codex account) · saved to bank."
          );
          safeSendResponse(sendResponse, {
            ok: true,
            answer,
            source: "codex",
            profileId: prep.profileId,
            personLabel: prep.personLabel,
            jobKey: prep.jobKey || "",
            reusedChat: Boolean(prep.reuseChat)
          });
          return;
        }

        if (engine === "chatgpt" || engine === "agent" || engine === "claude") {
          const prep = await prepareCustomQaAsk({ question, skipBank });
          if (prep.bankHit) {
            const via =
              prep.bankHit.source === "profile"
                ? `profile facts (${prep.bankHit.personLabel || "profile"})`
                : `bank (${prep.bankHit.personLabel || "profile"})`;
            await setStatus(`Custom Q&A: reused ${via}.`);
            safeSendResponse(sendResponse, prep.bankHit);
            return;
          }
          const provider = await getStoredAiProvider();
          const providerLabel = aiProviderLabel(provider);
          const reuseChat = Boolean(prep.reuseChat);
          await setStatus(
            reuseChat
              ? `Custom Q&A: continuing ${providerLabel} chat for this job…`
              : `Custom Q&A: starting ${providerLabel} chat with this job’s JD + profile…`
          );
          const tab = await ensureAiTab(provider);
          const raw = await automateChatGpt(tab.id, prep.prompt, {
            // One chat per job apply: reuse while job key matches; seed once with JD+resume.
            newChat: !reuseChat,
            expectResumeJson: false,
            replyKind: "answer",
            statusLabel: reuseChat
              ? `Custom Q&A follow-up via ${providerLabel}…`
              : `Custom Q&A via ${providerLabel} (new job chat)…`
          });
          const answer = extractFreshCustomQaAnswer(raw, { prompt: prep.prompt }) || cleanCustomQaAnswer(raw);
          if (!answer) {
            throw new Error(`${providerLabel} returned an empty answer. Try again.`);
          }
          await markCustomQaAgentSession(prep.jobKey, { seeded: true }).catch(() => null);
          const answerSource = provider === AI_PROVIDERS.CLAUDE ? "claude" : "chatgpt";
          await saveCustomQaAnswer({
            question,
            answer,
            source: answerSource
          }).catch(() => null);
          await setStatus(
            reuseChat
              ? `Custom Q&A: answer ready (${providerLabel}, same job chat) · saved to bank.`
              : `Custom Q&A: answer ready (${providerLabel}) · saved to bank.`
          );
          safeSendResponse(sendResponse, {
            ok: true,
            answer,
            source: answerSource,
            profileId: prep.profileId,
            personLabel: prep.personLabel,
            jobKey: prep.jobKey || "",
            reusedChat: reuseChat
          });
          return;
        }

        await setStatus(
          strongModel
            ? "Custom Q&A: generating with stronger OpenAI model…"
            : "Custom Q&A: generating with OpenAI…"
        );
        const result = await answerCustomQaAsk({ question, strongModel, skipBank });
        const via =
          result.source === "bank"
            ? `bank (${result.personLabel || "profile"})`
            : result.source === "profile"
              ? `profile facts (${result.personLabel || "profile"})`
              : `OpenAI${result.model ? ` · ${result.model}` : ""}`;
        await setStatus(`Custom Q&A: answer ready (${via}).`);
        safeSendResponse(sendResponse, result);
      } catch (err) {
        const msg = String(err?.message || err);
        await setStatus(`Custom Q&A failed: ${msg}`);
        safeSendResponse(sendResponse, { ok: false, error: msg });
      }
    })();
    return true;
  },
  custom_qa_save(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const result = await saveCustomQaAnswer({
          question: message.question,
          answer: message.answer,
          source: message.source || "custom_ask"
        });
        await setStatus("Custom Q&A: saved to bank for this person.");
        safeSendResponse(sendResponse, result);
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  autofill_multi_step(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        if (!(await isAutofillEnabled())) {
          safeSendResponse(sendResponse, {
            ok: false,
            error: "Autofill is disabled. Turn it on in Apply assist."
          });
          return;
        }
        const stored = await chrome.storage.local.get([
          "last_apply_csv_row",
          "last_apply_job_dir",
          "last_apply_jd_link",
          "allowSubmitOnAssist"
        ]);
        const allowSubmit = Boolean(
          message.allowSubmitOnAssist ?? stored.allowSubmitOnAssist
        );
        const tab = await resolveAssistTab(message.tabId ?? senderTabId);
        const tabUrl = tab?.url || stored.last_apply_jd_link || "";
        if (tab?.id) await showAutofillPanelOnTab(tab.id, { expand: false });
        const result = await startMultiStepApplyOnTab(tab?.id || null, {
          autoSubmit: allowSubmit,
          assistMode: !allowSubmit,
          applyHint: {
            csvRow: stored.last_apply_csv_row,
            jobDir: stored.last_apply_job_dir,
            jdLink: stored.last_apply_jd_link || tabUrl
          }
        });
        const filled = Number(result.filled || result.filledCount || 0);
        const metricsBits = [
          filled ? `${filled} filled` : "",
          result.bankHits ? `${result.bankHits} bank` : "",
          result.aiHits ? `${result.aiHits} AI` : "",
          result.unmatchedAfterSecondPass != null
            ? `${result.unmatchedAfterSecondPass} unmatched`
            : "",
          result.fillRate ? `${result.fillRate}% fill` : ""
        ]
          .filter(Boolean)
          .join(" · ");
        const msg =
          result.detail ||
          `Apply assist filled ${filled} field(s) across ${result.steps || 1} step(s).`;
        await setStatus(metricsBits ? `${msg} (${metricsBits})` : msg);
        safeSendResponse(sendResponse, { ok: true, filled, ...result, status: msg });
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  autofill_panel_scan(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        if (!(await isAutofillEnabled())) {
          safeSendResponse(sendResponse, {
            ok: false,
            error: "Autofill is disabled. Turn it on in Apply assist."
          });
          return;
        }
        const tab = await resolveAssistTab(message.tabId ?? senderTabId);
        if (!tab?.id) {
          safeSendResponse(sendResponse, { ok: false, error: "No application tab found." });
          return;
        }
        const result = await scanFieldsOnTab(tab.id);
        safeSendResponse(sendResponse, result);
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  autofill_panel_highlight(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const tab = await resolveAssistTab(message.tabId ?? senderTabId);
        if (!tab?.id) {
          safeSendResponse(sendResponse, { ok: false, error: "No application tab found." });
          return;
        }
        const result = await highlightFieldOnTab(tab.id, message.fieldId || message.id || "");
        safeSendResponse(sendResponse, result);
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  autofill_panel_answer(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        if (!(await isAutofillEnabled())) {
          safeSendResponse(sendResponse, {
            ok: false,
            error: "Autofill is disabled. Turn it on in Apply assist."
          });
          return;
        }
        const tab = await resolveAssistTab(message.tabId ?? senderTabId);
        if (!tab?.id) {
          safeSendResponse(sendResponse, { ok: false, error: "No application tab found." });
          return;
        }
        const result = await applyPanelFieldAnswerOnTab(tab.id, {
          fieldId: message.fieldId || message.id || "",
          label: message.label || "",
          answer: message.answer || "",
          fieldType: message.fieldType || "text",
          options: message.options || []
        });
        safeSendResponse(sendResponse, result);
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  autofill_panel_probe(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const tab = await resolveAssistTab(message.tabId ?? senderTabId);
        if (!tab?.id || !/^https?:\/\//i.test(tab.url || "")) {
          safeSendResponse(sendResponse, { ok: true, isApplicationForm: false });
          return;
        }
        const probe = await probeApplicationFormOnTab(tab.id);
        safeSendResponse(sendResponse, { ok: true, ...probe });
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  autofill_panel_start(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        if (!(await isAutofillEnabled())) {
          safeSendResponse(sendResponse, {
            ok: false,
            error: "Autofill is disabled. Turn it on in Apply assist."
          });
          return;
        }
        const stored = await chrome.storage.local.get([
          "last_apply_csv_row",
          "last_apply_job_dir",
          "last_apply_jd_link",
          "allowSubmitOnAssist"
        ]);
        const allowSubmit = Boolean(
          message.allowSubmitOnAssist ?? stored.allowSubmitOnAssist ?? true
        );
        const tab = await resolveAssistTab(message.tabId ?? senderTabId);
        const tabUrl = tab?.url || stored.last_apply_jd_link || "";
        const applyHint = {
          csvRow: stored.last_apply_csv_row,
          jobDir: stored.last_apply_job_dir,
          jdLink: stored.last_apply_jd_link || tabUrl
        };
        // Held tab (batch paused / left for review on it): one fill pass on this page only —
        // no Next / Save and Continue / Submit chained after it (apply-tab-hold.js).
        const hold = tab?.id ? heldTabInfo(await readHeldTabs(), tab.id) : null;
        const held = Boolean(hold);
        const heldHint = held ? heldTabApplyHint(hold, await getQueue()) : null;
        if (held && !heldHint) {
          safeSendResponse(sendResponse, {
            ok: false,
            error: "The job of this tab is no longer in the list, so its resume is unknown."
          });
          return;
        }
        // The answer step reads the active job (company, pay, cover letter text). A running batch owns
        // that, so then only contact fields and this row's files are filled; else this row is the active one.
        const before = held
          ? await chrome.storage.local.get([BATCH_STATE_KEY, "generation_status"])
          : {};
        const batchRuns = isRunning || before[BATCH_STATE_KEY] === "running";
        if (held && !batchRuns) await setActiveApplyJob(heldHint);
        const result = held
          ? await startAutofillOnTab(tab.id, { ...heldHint, basicsOnly: batchRuns })
          : await startJobrightStyleAutofill(tab?.id || null, {
              autoSubmit: allowSubmit,
              applyHint
            });
        const statusText =
          (result.detail || formatAutofillSummary(result)) +
          (held ? " (held tab: one fill pass, no Next/Submit)" : "");
        if (!held) await setStatus(statusText);
        else if (!batchRuns) {
          // Keep why the batch waits: Start / Resume and the user read it there.
          await setStatus(before[BATCH_STATE_KEY] === "paused" ? before.generation_status || "" : statusText);
        }
        safeSendResponse(sendResponse, {
          ok: result.status !== "cancelled",
          ...result,
          statusText
        });
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  autofill_panel_cancel(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const tab = await resolveAssistTab(message.tabId ?? senderTabId);
        if (tab?.id) cancelJobrightStyleAutofill(tab.id);
        safeSendResponse(sendResponse, { ok: true });
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  autofill_panel_open(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        if (!(await isAutofillEnabled())) {
          safeSendResponse(sendResponse, {
            ok: false,
            error: "Autofill is disabled. Turn it on in Apply assist."
          });
          return;
        }
        const tab = await resolveAssistTab(message.tabId ?? senderTabId);
        if (!tab?.id || !/^https?:\/\//i.test(tab.url || "")) {
          safeSendResponse(sendResponse, {
            ok: false,
            error: "Click the job application tab first, then try again."
          });
          return;
        }
        const shown = await showAutofillPanelOnTab(tab.id, { expand: message.expand === true });
        safeSendResponse(sendResponse, {
          ok: shown,
          tabId: tab.id,
          error: shown ? "" : "Could not open panel on that tab — refresh the page and retry."
        });
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  open_profile_editor(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const person = await getActivePerson().catch(() => null);
        const result = await openProfileEditor({
          profileId: message.profileId || person?.id || "",
          tab: message.tab || "apply",
          presetId: message.presetId || ""
        });
        safeSendResponse(sendResponse, result);
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  open_popup(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const tab = (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
        if (tab?.windowId != null && chrome.sidePanel?.open) {
          await chrome.sidePanel.open({ windowId: tab.windowId });
        } else {
          await chrome.action.openPopup?.();
        }
        safeSendResponse(sendResponse, { ok: true });
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  apply_job_url(message, sender, sendResponse, type, senderTabId) {
    startKeepAlive();
    (async () => {
      const jobMeta = {
        ...(message.job && typeof message.job === "object" ? message.job : {}),
        jdLink: message.url || message.job?.jdLink || ""
      };
      let responded = false;
      const reply = (payload) => {
        if (responded) return;
        responded = true;
        safeSendResponse(sendResponse, payload);
      };
      try {
        // Row Apply = the user's go for this row's held tab.
        if (jobMeta.csvRow != null && jobMeta.csvRow !== "") {
          await releaseRowApplyTabs(jobMeta.csvRow).catch(() => {});
        }
        const queueSnap = await getQueue().catch(() => []);
        const prior = (queueSnap || []).find((j) => Number(j.csvRow) === Number(jobMeta.csvRow));
        if (isJobMarkedInactive(prior || jobMeta)) {
          const detail = prior?.error || jobMeta.error || "inactive job";
          reply({ ok: false, applied: false, started: false, error: detail });
          await setStatus(`Row ${jobMeta.csvRow}: inactive job — apply skipped.`);
          return;
        }

        const queueJob = { ...(prior || {}), ...jobMeta };
        queueJob.jdLink = String(message.url || queueJob.jdLink || "").trim();
        const hostedBoard = resolveHostedApplyBoard(queueJob);
        const hostedAutoApply = isHostedBatchAutoApplyBoard(hostedBoard);
        // Dice / Greenhouse: skipped Ready rows can resume full auto-apply+submit.
        // Other ATS: open + in-page Autofill panel (no SW multi-step).
        const continueHostedApply =
          hostedAutoApply && isSkippedSheetDuplicateJob(prior || queueJob);

        if (continueHostedApply) {
          const located = await locateJobFolder({
            csvRow: queueJob.csvRow,
            jobDir: queueJob.jobDir || "",
            jdLink: queueJob.jdLink,
            company: queueJob.companyName || queueJob.company || "",
            title: queueJob.jobTitle || queueJob.title || ""
          }).catch(() => null);
          if (located?.jobDir) {
            queueJob.jobDir = located.jobDir;
            if (queueJob.csvRow != null && queueJob.csvRow !== "") {
              await updateQueueJob(queueJob.csvRow, {
                jobDir: located.jobDir,
                hasFiles: true
              }).catch(() => {});
            }
          }
          await persistJobContextForAutofill(queueJob);
          reply({
            ok: true,
            started: true,
            applied: false,
            hostedAutoApply: true,
            status: `${hostedBoard} auto apply started for row ${queueJob.csvRow}…`
          });
          const applyRes = await runHostedInterleavedApply(queueJob, hostedBoard, {
            skipDuplicateCheck: true
          });
          const msg =
            applyRes?.status === "submitted"
              ? `Row ${queueJob.csvRow}: submitted and marked Applied.`
              : applyRes?.detail ||
                `${hostedBoard} auto apply finished (${applyRes?.status || "needs review"}).`;
          await setStatus(msg);
          return;
        }

        // Non-hosted ATS: open job first, mark Applied on sheet in parallel.
        // Hosted board with autofill off: same open-only path. Sheet failure must not block the tab.
        if (!hostedAutoApply || !(await isAutofillEnabled())) {
          const href = String(message.url || jobMeta.jdLink || "").trim();
          if (!href) {
            reply({ ok: false, applied: false, started: false, error: "Missing job URL." });
            await setStatus("Apply skipped — no job link.");
            return;
          }
          await persistJobContextForAutofill(jobMeta);
          const appliedDate = formatApplicationDateTime();
          if (jobMeta.csvRow != null && jobMeta.csvRow !== "") {
            await updateQueueJob(jobMeta.csvRow, {
              applied: true,
              appliedDate,
              jobDir: jobMeta.jobDir || "",
              hasFiles: Boolean(jobMeta.jobDir)
            }).catch(() => {});
          }
          const openHint = hostedAutoApply
            ? "Opening job — recording Applied on sheet…"
            : "Opening job — recording Applied on sheet. Use the Autofill panel to fill (Q&A bank, uploads)…";
          await setStatus(openHint);
          reply({
            ok: true,
            applied: true,
            started: false,
            openedOnly: true,
            autofillSkipped: !hostedAutoApply ? false : true,
            panelOnly: !hostedAutoApply,
            appliedDate,
            jobDir: jobMeta.jobDir || "",
            status: openHint
          });
          const openPromise = openJobAndApply(href, {
            openOnly: true,
            csvRow: jobMeta.csvRow,
            jobDir: jobMeta.jobDir || "",
            jdLink: jobMeta.jdLink || href
          }).then(
            (opened) => opened,
            (err) => ({
              status: "error",
              detail: `Job link failed: ${String(err?.message || err)}`,
              openError: true
            })
          );
          const folderPromise = locateJobFolder({
            csvRow: jobMeta.csvRow,
            jobDir: jobMeta.jobDir || "",
            jdLink: jobMeta.jdLink,
            company: jobMeta.companyName || jobMeta.company || "",
            title: jobMeta.jobTitle || jobMeta.title || ""
          })
            .then(async (located) => {
              if (!located?.jobDir) return;
              jobMeta.jobDir = located.jobDir;
              if (jobMeta.csvRow != null && jobMeta.csvRow !== "") {
                await updateQueueJob(jobMeta.csvRow, {
                  jobDir: located.jobDir,
                  hasFiles: true
                }).catch(() => {});
              }
              await persistJobContextForAutofill(jobMeta);
            })
            .catch(() => {});
          const sheetPromise = markQueueJobAppliedOnSheet(jobMeta);
          const [result, , sheet] = await Promise.all([openPromise, folderPromise, sheetPromise]);
          const sheetLabel = describeSheetAppliedResult(sheet, sheet?.appliedDate || appliedDate);
          const openedDetail =
            result?.detail || (hostedAutoApply ? "Opened job link." : "Autofill panel ready.");
          await setStatus(sheetLabel ? `${openedDetail} ${sheetLabel}.` : openedDetail);
          return;
        }

        // Hosted Dice/Greenhouse queue Apply: full multi-step with submit.
        const locatedForApply = await locateJobFolder({
          csvRow: queueJob.csvRow,
          jobDir: queueJob.jobDir || jobMeta.jobDir || "",
          jdLink: queueJob.jdLink,
          company: queueJob.companyName || queueJob.company || "",
          title: queueJob.jobTitle || queueJob.title || ""
        }).catch(() => null);
        if (locatedForApply?.jobDir) {
          queueJob.jobDir = locatedForApply.jobDir;
          if (queueJob.csvRow != null && queueJob.csvRow !== "") {
            await updateQueueJob(queueJob.csvRow, {
              jobDir: locatedForApply.jobDir,
              hasFiles: true
            }).catch(() => {});
          }
        }
        await persistJobContextForAutofill(queueJob);
        const boardName = hostedBoard || "Dice";
        const openingStatus = `Opening job and running ${boardName} Auto Apply…`;
        await setStatus(openingStatus);
        reply({
          ok: true,
          started: true,
          applied: false,
          hostedAutoApply: true,
          jobDir: queueJob.jobDir || "",
          status: openingStatus
        });
        const applyRes = await runHostedInterleavedApply(queueJob, boardName);
        const msg =
          applyRes?.status === "submitted"
            ? `Row ${queueJob.csvRow}: submitted and marked Applied.`
            : applyRes?.detail ||
              `${boardName} auto apply finished (${applyRes?.status || "needs review"}).`;
        await setStatus(msg);
      } catch (err) {
        const msg = `Apply assist failed: ${String(err?.message || err)}`;
        await setStatus(msg);
        reply({ ok: false, applied: false, appliedDate: "", error: msg });
      } finally {
        if (!isRunning) stopKeepAlive();
      }
    })();
    return true;
  },
  profile_learn_capture(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const result = await handleProfileLearnCapture(message);
        safeSendResponse(sendResponse, result);
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  qa_learn_capture(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const result = await handleQaLearnCapture(message);
        safeSendResponse(sendResponse, result);
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  easy_apply_answer_questions(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const answers = await answerQuestionsFromBank(message.questions || [], {
          choice: false,
          site: message.site || "",
          jobMeta: message.jobMeta || null
        });
        safeSendResponse(sendResponse, { ok: true, answers });
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, answers: [], error: String(err?.message || err) });
      }
    })();
    return true;
  },
  easy_apply_choice_answers(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const answers = await answerQuestionsFromBank(message.questions || [], {
          choice: true,
          site: message.site || ""
        });
        safeSendResponse(sendResponse, { ok: true, answers });
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, answers: [], error: String(err?.message || err) });
      }
    })();
    return true;
  },
  batch_pause(message, sender, sendResponse, type, senderTabId) {
    batchControl.pauseAfterCurrent = true;
    setStatus("Pause requested — will pause after the current job finishes writing files.");
    safeSendResponse(sendResponse, { ok: true, status: "Pause requested." });
    return false;
  },
  batch_skip(message, sender, sendResponse, type, senderTabId) {
    batchControl.skipCurrent = true;
    setStatus("Skip requested for current job.");
    safeSendResponse(sendResponse, { ok: true, status: "Skip requested." });
    return false;
  },
  batch_stop(message, sender, sendResponse, type, senderTabId) {
    batchControl.stop = true;
    batchControl.skipCurrent = true;
    setStatus("Stop requested — batch will halt.");
    setBatchState("idle");
    safeSendResponse(sendResponse, { ok: true, status: "Stop requested." });
    return false;
  },
  force_save_chatgpt_resume(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const tab = await getOpenChatGptTab();
        if (!tab?.id) throw new Error("Open the ChatGPT tab that has the resume JSON.");

        const person = await getActivePerson();
        await activatePersonExperienceRules(person);

        await setStatus("Force-save: collecting resume JSON…");

        let data = message.resumeData && typeof message.resumeData === "object" ? message.resumeData : null;

        if (!isUsableResumeJson(data)) {
          const stored = await chrome.storage.local.get(["chatgpt_harvested_resume"]);
          if (isUsableResumeJson(stored.chatgpt_harvested_resume)) {
            data = stored.chatgpt_harvested_resume;
          } else {
            const scoped = await getStoredResumeJson(person?.id || "");
            if (isUsableResumeJson(scoped)) data = scoped;
          }
        }

        if (!isUsableResumeJson(data)) {
          const state = await withTimeout(
            chatgptPollState(tab.id, { harvestJson: true }),
            20000,
            "Timed out reading ChatGPT page."
          );
          data = state.resumeData;
          if (!isUsableResumeJson(data)) data = extractResumeJson(state.latest);
        }

        if (!isUsableResumeJson(data)) {
          throw new Error(
            `Could not find full resume JSON (${describeResumeGaps(data) || "empty"}). Scroll to the JSON on the AI page, or copy it and use Ctrl+Shift+V.`
          );
        }

        lastUsableResumeData = data;
        await persistActiveResumeJson(data, { chatgpt_harvested_resume: data });

        // Abort any stuck poller waiting on this job.
        batchControl.forceProceed = true;
        batchControl.skipCurrent = false;

        const queue = await getQueue();
        const job =
          queue.find((j) => j.status === "running") ||
          queue.find((j) => j.status === "pending" || j.status === "error");
        if (!job) throw new Error("No queue job to attach files to. Upload CSV / Start batch first.");

        await setStatus(
          `Force-save: writing files for row ${job.csvRow} (${data.experience?.length || 0} jobs)…`
        );

        // Always save directly — do not wait for a stuck poller.
        const resumeFilePrefix = normalizeResumeFilePrefix(
          person.resumeFilePrefix,
          person.name || person.label || data?.name || ""
        );
        const result = await saveResumeAndCoverLetter(
          tab.id,
          JSON.stringify(data, null, 2),
          data,
          {
            csvRow: job.csvRow,
            jobTitle: job.title,
            companyName: job.company,
            jdLink: job.jdLink || "",
            jdText: job.jdText || "",
            salary: job.salary || "",
            outputDir: await resolveOutputDir(),
            templateId: await pickTemplateId({}, person),
            resumeFilePrefix,
            personName: person.name || person.label || ""
          },
          { runCoverLetter: true }
        );

        await updateQueueJob(job.csvRow, {
          status: "done",
          jobDir: result.savedDir,
          atsScore: result.atsEvaluation?.score ?? null,
          atsGrade: result.atsEvaluation?.grade || "",
          atsEvaluation: result.atsEvaluation || null,
          error: ""
        });
        batchControl.forceProceed = false;
        // If a poller is still waiting on this same job, skip it so the batch advances.
        batchControl.skipCurrent = true;
        await setStatus(`Force-saved row ${job.csvRow}. ${result.status}`);
        safeSendResponse(sendResponse, { ok: true, status: result.status, savedDir: result.savedDir });
      } catch (err) {
        await setStatus(`Force-save failed: ${String(err?.message || err)}`);
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  batch_status(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      const data = await chrome.storage.local.get([BATCH_STATE_KEY, QUEUE_KEY, "generation_status"]);
      safeSendResponse(sendResponse, {
        ok: true,
        state: data[BATCH_STATE_KEY] || "idle",
        queue: data[QUEUE_KEY] || [],
        status: data.generation_status || ""
      });
    })();
    return true;
  },
  retry_job(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
                const csvRow = Number(message.csvRow);
        if (!Number.isFinite(csvRow)) throw new Error("Missing csvRow.");
        const queue = await getQueue();
        const job = queue.find((j) => Number(j.csvRow) === csvRow);
        if (!job) throw new Error(`Row ${csvRow} not found in queue.`);
        await releaseRowApplyTabs(csvRow).catch(() => {});
        if (job.status !== "error" && job.status !== "failed" && job.status !== "skipped") {
          // Allow retry from any non-done state except currently running.
          if (job.status === "running") {
            throw new Error(`Row ${csvRow} is already running.`);
          }
        }
        await updateQueueJob(csvRow, {
          status: "pending",
          ...CLEAR_SET_ASIDE,
          attempts: 0,
          error: "",
          jobDir: job.jobDir || "",
          ...(typeof message.additionalPrompt === "string"
            ? { additionalPrompt: message.additionalPrompt }
            : {}),
          ...(message.forceRebuild ? { forceRebuild: true } : {})
        });
        const outputDir = await resolveOutputDir(message.outputDir);
        if (isRunning) {
          safeSendResponse(sendResponse, {
            ok: true,
            status: `Row ${csvRow} reset to pending — will run after the current job.`
          });
          return;
        }
        isRunning = true;
        safeSendResponse(sendResponse, {
          ok: true,
          started: true,
          status: `Retrying row ${csvRow}…`
        });
        runBatchLoop(outputDir).catch(async (err) => {
          isRunning = false;
          stopKeepAlive();
          await setBatchState("idle");
          await chrome.storage.local.set({ generation_running: false });
          await setStatus(`Retry failed: ${String(err?.message || err)}`);
        });
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  retry_error_jobs(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
                const queue = await getQueue();
        // Rows the user skipped by hand stay skipped ("Undo skip" brings one back).
        const isRetryTarget = (j) =>
          !j.skippedByHand &&
          (j.status === "error" || j.status === "failed" || j.status === "skipped");
        const targets = queue.filter(isRetryTarget);
        if (!targets.length) {
          safeSendResponse(sendResponse, { ok: false, error: "No error jobs to retry." });
          return;
        }
        const next = queue.map((j) =>
          isRetryTarget(j) ? { ...j, status: "pending", attempts: 0, error: "" } : j
        );
        await setQueue(next);
        const outputDir = await resolveOutputDir(message.outputDir);
        if (isRunning) {
          safeSendResponse(sendResponse, {
            ok: true,
            status: `Reset ${targets.length} error job(s) to pending — they will run after the current job.`
          });
          return;
        }
        isRunning = true;
        safeSendResponse(sendResponse, {
          ok: true,
          started: true,
          status: `Retrying ${targets.length} error job(s)…`
        });
        runBatchLoop(outputDir).catch(async (err) => {
          isRunning = false;
          stopKeepAlive();
          await setBatchState("idle");
          await chrome.storage.local.set({ generation_running: false });
          await setStatus(`Retry errors failed: ${String(err?.message || err)}`);
        });
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  batch_start(message, sender, sendResponse, type, senderTabId) {
    (async () => {
            if (isRunning) {
        safeSendResponse(sendResponse, { ok: false, error: "Generation already in progress." });
        return;
      }
      isRunning = true;
      safeSendResponse(sendResponse, { ok: true, started: true, status: "Batch started…" });
      // Clear leftover "running" rows from a killed service worker, and give
      // rows that hit the attempt ceiling a fresh set of attempts.
      await recoverInterruptedBatch("Starting batch…", { retryFailed: true }).catch(() => {});
      const openHolds = await readHeldTabs();
      await forgetClosedSites().catch(() => {});
      const queueAtStart = await getQueue();
      const startQueue = releaseCheckRows(queueAtStart);
      if (startQueue.some((j, i) => j !== queueAtStart[i])) {
        await setQueue(startQueue);
        for (const j of startQueue.filter((x, i) => x !== queueAtStart[i])) {
          const ids = Object.entries(openHolds).filter(([, h]) => Number(h?.csvRow) === Number(j.csvRow)).map(([id]) => Number(id));
          await releaseRowApplyTabs(j.csvRow).catch(() => {});
          for (const id of ids) await closeOrPark(id, j);
        }
      }
      const released = releaseLostSetAside(startQueue, Object.values(openHolds).map((h) => h?.csvRow));
      if (released.some((j, i) => j !== startQueue[i])) await setQueue(released);
      // Start = the user's go for rows the batch retries; hand-skipped ("On hold") and other
      // held rows keep their tabs.
      await releaseHeldTabsForStart(await getQueue(), MAX_HOSTED_APPLY_ATTEMPTS).catch(() => {});
      isRunning = true;
      await runBatchLoop(await resolveOutputDir(message.outputDir));
    })().catch(async (err) => {
      isRunning = false;
      stopKeepAlive();
      await setBatchState("idle");
      await chrome.storage.local.set({ generation_running: false });
      const msg = String(err?.message || err);
      await setStatus(`Batch failed: ${msg}`);
      await trySlackAlert({
        title: "Batch failed ❌",
        message: msg
      });
    });
    return true;
  },
  draft_one_off(message, sender, sendResponse, type, senderTabId) {
    if (isRunning) {
      safeSendResponse(sendResponse, { ok: false, error: "Generation already in progress." });
      return false;
    }
    isRunning = true;
    startKeepAlive();
    chrome.storage.local.set({ generation_running: true });
    safeSendResponse(sendResponse, { ok: true, started: true, draft: true });
    (async () => {
      const forceRebuild = Boolean(
        message.forceRebuild || message.regenerate || message.jobMeta?.forceRebuild
      );
      let meta = {
        ...(message.jobMeta || {}),
        bidSource: "one-off",
        forceRebuild
      };
      try {
        const existingDraft = await getOneOffDraft();
        const sameLinkDraft =
          existingDraft &&
          normalizeJobLink(existingDraft.jobMeta?.jdLink || "") ===
            normalizeJobLink(meta.jdLink || "") &&
          normalizeJobLink(meta.jdLink || "");
        // Regenerating the same link skips sheet dedupe; a brand-new Draft still checks.
        const skipSheetDedupe = forceRebuild || Boolean(sameLinkDraft && message.regenerate);

        const csvRow = await ensureOneOffQueueJob(meta);
        meta = { ...meta, csvRow };

        if (!skipSheetDedupe) {
          const preSkipReason = await getPreGenerateSkipReason(meta);
          if (preSkipReason) {
            await markJobSkippedAsDuplicate(csvRow, preSkipReason);
            await persistOneOffResult({
              ok: false,
              error: preSkipReason,
              jdLink: meta.jdLink,
              csvRow
            });
            await chrome.storage.local.set({ generation_running: false });
            await setStatus(
              `Skipped duplicate — ${preSkipReason}: ${meta.companyName || ""} / ${meta.jobTitle || ""}`
            );
            return;
          }
          const { spreadsheetUrl, webAppUrl, sheetTabName } = await getSheetConfig();
          const link = normalizeJobLink(meta.jdLink || "");
          if (link && spreadsheetUrl && webAppUrl) {
            try {
              const keys = await fetchExistingSheetDedupKeys({
                spreadsheetUrl,
                webAppUrl,
                sheetName: sheetTabName
              });
              const linkHit = buildKnownLinkSet(keys.links).has(link);
              if (linkHit) {
                await markJobSkippedAsDuplicate(csvRow, "same job link already on Google Sheet");
                await persistOneOffResult({
                  ok: false,
                  error: "same job link already on Google Sheet",
                  jdLink: meta.jdLink,
                  csvRow
                });
                await chrome.storage.local.set({ generation_running: false });
                await setStatus(
                  `Skipped duplicate — same job link already on Google Sheet: ${meta.companyName || ""} / ${meta.jobTitle || ""}`
                );
                await trySlackDuplicates(
                  [
                    {
                      csvRow,
                      company: meta.companyName,
                      title: meta.jobTitle,
                      jdLink: meta.jdLink
                    }
                  ],
                  keys.links.length
                );
                return;
              }
            } catch (dupErr) {
              await setStatus(
                `Sheet duplicate check failed (${String(dupErr?.message || dupErr)}); continuing draft…`
              );
            }
          }
        }

        // Clear prior draft when starting a different JD link.
        if (
          existingDraft &&
          normalizeJobLink(existingDraft.jobMeta?.jdLink || "") !==
            normalizeJobLink(meta.jdLink || "")
        ) {
          await clearOneOffDraft();
        }

        const result = await runAutoJob(meta, { draftOnly: true });
        await updateQueueJob(csvRow, {
          status: "draft",
          profileId: meta.profileId || "",
          atsScore: result.atsEvaluation?.score ?? null,
          atsGrade: result.atsEvaluation?.grade || "",
          atsEvaluation: result.atsEvaluation || null,
          bidSource: "one-off",
          error: ""
        }).catch(() => {});
        await chrome.storage.local.set({ generation_running: false });
        await setStatus(result.status || "Draft ready — review preview, then Confirm.");
      } catch (err) {
        await chrome.storage.local.set({ generation_running: false });
        const msg = gptSessionFaultDetail(err?.message || err) || String(err?.message || err);
        if (msg.startsWith("__DUPLICATE_SKIP__:")) {
          const reason = msg.slice("__DUPLICATE_SKIP__:".length) || "duplicate job link";
          if (meta.csvRow != null && meta.csvRow !== "") {
            await markJobSkippedAsDuplicate(meta.csvRow, reason);
          }
          await persistOneOffResult({
            ok: false,
            error: reason,
            jdLink: meta.jdLink,
            csvRow: meta.csvRow
          });
          await setStatus(
            `Skipped duplicate — ${reason}: ${meta.companyName || ""} / ${meta.jobTitle || ""}`
          );
          return;
        }
        if (msg.startsWith("__INACTIVE_SKIP__:")) {
          const reason = msg.slice("__INACTIVE_SKIP__:".length) || "inactive job";
          if (meta.csvRow != null && meta.csvRow !== "") {
            await markJobSkippedAsInactive(meta.csvRow, reason, meta);
          }
          await persistOneOffResult({
            ok: false,
            error: reason,
            jdLink: meta.jdLink,
            csvRow: meta.csvRow
          });
          await setStatus(
            `Skipped inactive job — ${meta.companyName || ""} / ${meta.jobTitle || ""}`
          );
          return;
        }
        if (msg.startsWith("__ALREADY_APPLIED_SKIP__:")) {
          const reason = msg.slice("__ALREADY_APPLIED_SKIP__:".length) || "already applied";
          if (meta.csvRow != null && meta.csvRow !== "") {
            await markJobSkippedAsAlreadyApplied(meta.csvRow, reason, meta);
          }
          await persistOneOffResult({
            ok: false,
            error: reason,
            jdLink: meta.jdLink,
            csvRow: meta.csvRow
          });
          await setStatus(
            `Already applied — marked Applied: ${meta.companyName || ""} / ${meta.jobTitle || ""}`
          );
          return;
        }
        if (meta.csvRow != null && meta.csvRow !== "") {
          await updateQueueJob(meta.csvRow, { status: "error", error: msg }).catch(() => {});
        }
        await persistOneOffResult({
          ok: false,
          error: msg,
          jdLink: meta.jdLink,
          csvRow: meta.csvRow
        });
        await setStatus(`Draft failed: ${msg}`);
        await trySlackJobStatus({
          outcome: "failed",
          company: meta.companyName,
          jobTitle: meta.jobTitle,
          jdLink: meta.jdLink || "",
          message: msg
        });
      } finally {
        isRunning = false;
        stopKeepAlive();
      }
    })();
    return false;
  },
  confirm_one_off(message, sender, sendResponse, type, senderTabId) {
    if (isRunning) {
      safeSendResponse(sendResponse, { ok: false, error: "Generation already in progress." });
      return false;
    }
    isRunning = true;
    startKeepAlive();
    chrome.storage.local.set({ generation_running: true });
    safeSendResponse(sendResponse, { ok: true, started: true, confirm: true });
    (async () => {
      let meta = {};
      try {
        const draft = await getOneOffDraft();
        if (!draft?.resumeData) {
          throw new Error("No draft to confirm. Generate a draft first.");
        }
        meta = { ...(draft.jobMeta || {}), bidSource: "one-off" };
        if (message.jobMeta && typeof message.jobMeta === "object") {
          // Allow popup to refresh outputDir / template / additional fields without wiping JD.
          // Keep the draft's profileId so certification lock uses the person who generated
          // the draft even if the UI active person changed before Confirm.
          const draftProfileId = String(meta.profileId || "").trim();
          meta = {
            ...meta,
            ...message.jobMeta,
            jdText: meta.jdText || message.jobMeta.jdText || "",
            jdLink: meta.jdLink || message.jobMeta.jdLink || "",
            jobTitle: meta.jobTitle || message.jobMeta.jobTitle || "",
            companyName: meta.companyName || message.jobMeta.companyName || "",
            profileId: draftProfileId || message.jobMeta.profileId || "",
            bidSource: "one-off"
          };
        }
        const csvRow =
          meta.csvRow != null && meta.csvRow !== ""
            ? meta.csvRow
            : await ensureOneOffQueueJob(meta);
        meta = { ...meta, csvRow };

        const provider = await getStoredAiProvider();
        let tabId = typeof draft.aiTabId === "number" ? draft.aiTabId : null;
        if (tabId != null) {
          try {
            await chrome.tabs.get(tabId);
          } catch {
            tabId = null;
          }
        }
        if (tabId == null && usesAiComposer(provider)) {
          const tab = await ensureAiTab(provider);
          tabId = tab?.id;
        }
        if (typeof tabId !== "number" && usesAiComposer(provider)) {
          throw new Error(`Open ${aiProviderLabel(provider)} in a browser tab first.`);
        }

        await setStatus("Confirming draft — saving jd.txt + resume…");
        const result = await saveResumeAndCoverLetter(
          typeof tabId === "number" ? tabId : null,
          JSON.stringify(draft.resumeData, null, 2),
          draft.resumeData,
          meta,
          { runCoverLetter: false }
        );

        await updateQueueJob(csvRow, {
          status: "done",
          jobDir: result.savedDir,
          profileId: meta.profileId || "",
          atsScore: draft.atsEvaluation?.score ?? null,
          atsGrade: draft.atsEvaluation?.grade || "",
          atsEvaluation: draft.atsEvaluation || null,
          bidSource: "one-off",
          error: ""
        });
        await rememberApplyHistory(csvRow, {
          jobDir: result.savedDir,
          jdLink: meta.jdLink || "",
          status: "done",
          title: meta.jobTitle,
          company: meta.companyName
        }).catch(() => {});
        await persistOneOffResult({
          ok: true,
          draft: false,
          jdLink: meta.jdLink,
          csvRow,
          atsScore: draft.atsEvaluation?.score ?? null,
          atsGrade: draft.atsEvaluation?.grade || "",
          atsEvaluation: draft.atsEvaluation || null
        });
        await clearOneOffDraft();
        await chrome.storage.local.set({ generation_running: false });
        await setStatus(result.status);
      } catch (err) {
        await chrome.storage.local.set({ generation_running: false });
        const msg = String(err?.message || err);
        if (meta.csvRow != null && meta.csvRow !== "") {
          await updateQueueJob(meta.csvRow, { status: "error", error: msg }).catch(() => {});
        }
        await persistOneOffResult({
          ok: false,
          error: msg,
          jdLink: meta.jdLink || "",
          csvRow: meta.csvRow
        });
        await setStatus(`Confirm failed: ${msg}`);
      } finally {
        isRunning = false;
        stopKeepAlive();
      }
    })();
    return false;
  },
  email_bid_resume_attachment(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const person = await getActivePerson();
        const jobMeta = message.jobMeta || {};
        const deps = buildEmailBidDeps(person || {}, jobMeta);
        const attachments = await resolveEmailBidAttachments(person || {}, jobMeta, deps);
        const resume =
          attachments.find((a) => a.kind === "resume") || attachments[0] || null;
        safeSendResponse(
          sendResponse,
          resume?.base64
            ? {
                ok: true,
                attachment: {
                  fileName: resume.fileName || "Resume.pdf",
                  mimeType: resume.mimeType || "application/pdf",
                  base64: resume.base64,
                  kind: resume.kind || "resume"
                }
              }
            : { ok: false, error: "No resume PDF found — pick a custom resume or generate docs first." }
        );
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  email_bid_prepare(message, sender, sendResponse, type, senderTabId) {
    safeSendResponse(sendResponse, { ok: true, started: true });
    (async () => {
      const trackedChats = { tabId: null, chatIds: [] };
      let draftOk = false;
      let draftStatus = "";
      try {
        const person = await getActivePerson();
        if (!person?.email) throw new Error("Active profile email is required for Email Bid.");
        const jobMeta = {
          ...(message.jobMeta || {}),
          bidSource: "email-bid",
          profileId: person.id || ""
        };
        const resumeJson =
          message.resumeJson ||
          (await chrome.storage.local
            .get(["last_resume_json"])
            .then((d) => {
              const last = d.last_resume_json;
              if (last && typeof last === "object" && last.profileId && last.profileId !== person.id) {
                return last.data || null;
              }
              return last?.data || last || null;
            })
            .catch(() => null));

        const deps = buildEmailBidDeps(person, jobMeta, { trackedChats });
        const draft = await prepareEmailBidDraft(person, jobMeta, resumeJson, deps);
        draftOk = Boolean(draft?.ok);
        const attachments = draft?.ok ? await resolveEmailBidAttachments(person, jobMeta, deps) : [];
        if (draftOk) {
          draftStatus = `Email Bid draft ready — review To (${
            draft.toEmails?.length || 0
          }) then Confirm & Send`;
        }
        chrome.runtime
          .sendMessage({
            type: "email_bid_prepare_done",
            ok: Boolean(draft?.ok),
            draft: draft?.ok
              ? {
                  from: draft.from,
                  contacts: draft.contacts,
                  toEmails: draft.toEmails,
                  subject: draft.subject,
                  body: draft.body,
                  templateId: draft.templateId,
                  templateName: draft.templateName,
                  attachments: attachments.map((a) => ({
                    fileName: a.fileName,
                    mimeType: a.mimeType,
                    kind: a.kind
                  })),
                  jobMeta
                }
              : null,
            reason: draft?.reason || "",
            error: draft?.error || draft?.reason || ""
          })
          .catch(() => {});
      } catch (err) {
        const msg = String(err?.message || err);
        await setStatus(`Email Bid prepare failed: ${msg}`);
        chrome.runtime
          .sendMessage({ type: "email_bid_prepare_done", ok: false, error: msg })
          .catch(() => {});
      } finally {
        // Keep chats until Confirm & Send / Open in Outlook — then delete.
        try {
          await saveEmailBidPendingAiChats(trackedChats);
        } catch (err) {
          globalThis.__bbSwallow?.(err);
          /* ignore */
        }
        if (draftOk && draftStatus) {
          await setStatus(draftStatus);
        }
      }
    })();
    return false;
  },
  email_bid_send(message, sender, sendResponse, type, senderTabId) {
    if (isRunning) {
      safeSendResponse(sendResponse, {
        ok: false,
        error: "Busy — try again when generation is idle."
      });
      return false;
    }
    isRunning = true;
    startKeepAlive();
    safeSendResponse(sendResponse, { ok: true, started: true });
    (async () => {
      let sendOk = false;
      let sendStatus = "";
      try {
        const person = await getActivePerson();
        if (!person?.email) throw new Error("Active profile email is required for Email Bid.");
        const jobMeta = {
          ...(message.jobMeta || message.draft?.jobMeta || {}),
          bidSource: "email-bid",
          profileId: person.id || ""
        };
        const deps = buildEmailBidDeps(person, jobMeta, {
          writeSheet: message.skipSheet !== true
        });
        let attachments = message.attachments || [];
        if (!attachments.length && message.requireResume !== false) {
          attachments = await resolveEmailBidAttachments(person, jobMeta, deps);
        }
        const result = await sendConfirmedEmailBid(
          person,
          {
            toEmails: message.toEmails || message.draft?.toEmails || [],
            subject: message.subject || message.draft?.subject || "",
            body: message.body || message.draft?.body || "",
            jobMeta,
            attachments,
            requireResume: message.requireResume !== false
          },
          deps
        );
        sendOk = Boolean(result?.ok);
        sendStatus = sendOk
          ? result.statusMessage ||
            `Email Bid sent — ${(message.toEmails || []).length || result.toEmails?.length || 0} recipients`
          : result?.error || result?.reason || "Send failed";
        chrome.runtime
          .sendMessage({
            type: "email_bid_send_done",
            ok: sendOk,
            status: sendStatus,
            error: result?.error || result?.reason || ""
          })
          .catch(() => {});
      } catch (err) {
        const msg = String(err?.message || err);
        await setStatus(`Email Bid send failed: ${msg}`);
        chrome.runtime
          .sendMessage({ type: "email_bid_send_done", ok: false, error: msg })
          .catch(() => {});
      } finally {
        isRunning = false;
        stopKeepAlive();
        if (sendOk) {
          try {
            await cleanupEmailBidAiChats({}, { sweepSidebar: true });
          } catch (cleanupErr) {
            await setStatus(
              `Email Bid chat cleanup skipped: ${String(cleanupErr?.message || cleanupErr)}`
            );
          }
          if (sendStatus) await setStatus(sendStatus);
        }
      }
    })();
    return false;
  },
  email_bid_reply_commit(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const result = await saveReplyJobFiles(message.jobMeta || {});
        safeSendResponse(sendResponse, result);
      } catch (err) {
        const msg = String(err?.message || err);
        await setStatus(`Reply · save failed: ${msg}`);
        safeSendResponse(sendResponse, { ok: false, error: msg });
      }
    })();
    return true;
  },
  email_bid_record_sheet(message, sender, sendResponse, type, senderTabId) {
    safeSendResponse(sendResponse, { ok: true, started: true });
    (async () => {
      const jobMeta = {
        ...(message.jobMeta || {}),
        bidSource: "email-bid"
      };
      try {
        const person = await getActivePerson().catch(() => null);
        if (person?.id) jobMeta.profileId = jobMeta.profileId || person.id;
        const sheetResult = await recordEmailBidSheetApplied(jobMeta);
        let statusText = "";
        if (sheetResult?.skipped && sheetResult?.reason === "no-sheet") {
          statusText = "Email Bid · compose opened (sheet not configured)";
        } else if (sheetResult?.reason === "no-job-identity") {
          statusText =
            "Email Bid · compose opened — add job title, company, or link for sheet Applied";
        } else if (sheetResult?.ok === false) {
          statusText = `Email Bid · compose opened — sheet failed: ${String(
            sheetResult.error || sheetResult.reason || "unknown"
          ).slice(0, 100)}`;
          await setStatus(statusText);
        } else if (sheetResult?.appended) {
          statusText = "Email Bid · sheet Applied (new row)";
          await setStatus(statusText);
        } else {
          statusText = "Email Bid · sheet Applied";
          await setStatus(statusText);
        }
        chrome.runtime
          .sendMessage({
            type: "email_bid_record_sheet_done",
            ok: sheetResult?.ok !== false || Boolean(sheetResult?.skipped),
            sheet: sheetResult,
            status: statusText
          })
          .catch(() => {});
      } catch (err) {
        const msg = String(err?.message || err);
        await setStatus(`Email Bid · sheet failed: ${msg}`);
        chrome.runtime
          .sendMessage({ type: "email_bid_record_sheet_done", ok: false, error: msg })
          .catch(() => {});
      }
    })();
    return false;
  },
  email_bid_cleanup_chats(message, sender, sendResponse, type, senderTabId) {
    safeSendResponse(sendResponse, { ok: true, started: true });
    (async () => {
      try {
        if (isRunning) {
          await setStatus("Email Bid chat cleanup deferred — batch still running.");
          chrome.runtime
            .sendMessage({
              type: "email_bid_cleanup_chats_done",
              ok: false,
              deferred: true,
              error: "busy"
            })
            .catch(() => {});
          return;
        }
        const detail = await cleanupEmailBidAiChats(
          {},
          { sweepSidebar: true, quiet: Boolean(message.quiet) }
        );
        chrome.runtime
          .sendMessage({
            type: "email_bid_cleanup_chats_done",
            ok: Boolean(detail?.ok !== false),
            via: detail?.via || "",
            error: detail?.error || ""
          })
          .catch(() => {});
      } catch (err) {
        const msg = String(err?.message || err);
        await setStatus(`Email Bid chat cleanup skipped: ${msg}`);
        chrome.runtime
          .sendMessage({ type: "email_bid_cleanup_chats_done", ok: false, error: msg })
          .catch(() => {});
      }
    })();
    return false;
  },
  cleanup_leftover_ai_chats(message, sender, sendResponse, type, senderTabId) {
    safeSendResponse(sendResponse, { ok: true, started: true });
    (async () => {
      try {
        if (isRunning) {
          await setStatus("Leftover chat cleanup deferred — batch still running.");
          chrome.runtime
            .sendMessage({
              type: "cleanup_leftover_ai_chats_done",
              ok: false,
              deferred: true,
              error: "busy"
            })
            .catch(() => {});
          return;
        }
        const detail = await cleanupLeftoverAiChats({ quiet: Boolean(message.quiet) });
        chrome.runtime
          .sendMessage({
            type: "cleanup_leftover_ai_chats_done",
            ok: Boolean(detail?.ok !== false),
            via: detail?.via || "",
            error: detail?.error || ""
          })
          .catch(() => {});
      } catch (err) {
        const msg = String(err?.message || err);
        await setStatus(`Leftover chat cleanup skipped: ${msg}`);
        chrome.runtime
          .sendMessage({ type: "cleanup_leftover_ai_chats_done", ok: false, error: msg })
          .catch(() => {});
      }
    })();
    return false;
  },
  clear_one_off_draft(message, sender, sendResponse, type, senderTabId) {
    clearOneOffDraft()
      .then(() => safeSendResponse(sendResponse, { ok: true }))
      .catch((err) => safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) }));
    return true;
  },
  get_swallowed_errors(message, sender, sendResponse, type, senderTabId) {
    const limit = Number(message?.limit) || 50;
    const tabId = Number(message?.tabId);
    if (Number.isInteger(tabId) && tabId > 0) {
      // Content-script world of that tab (every frame): content/autofill.js keeps its own buffer.
      chrome.scripting
        .executeScript({
          target: { tabId, allFrames: true },
          func: (max) => globalThis.__bbSwallowed?.({ limit: max }) ?? null,
          args: [limit]
        })
        .then((results) => {
          const frames = (results || []).map((r) => r?.result).filter(Boolean);
          safeSendResponse(sendResponse, { ok: true, tabId, frames });
        })
        .catch((err) => safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) }));
      return true;
    }
    const report = getSwallowedErrors({ limit });
    if (message?.clear) clearSwallowedErrors();
    safeSendResponse(sendResponse, { ok: true, ...report });
    return false;
  },
  get_one_off_draft(message, sender, sendResponse, type, senderTabId) {
    getOneOffDraft()
      .then((draft) => safeSendResponse(sendResponse, { ok: true, draft }))
      .catch((err) => safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) }));
    return true;
  },
  update_one_off_draft(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const existing = await getOneOffDraft();
        if (!existing) {
          safeSendResponse(sendResponse, { ok: false, error: "No draft to update." });
          return;
        }
        const resumeData = message.resumeData;
        if (!resumeData || typeof resumeData !== "object") {
          safeSendResponse(sendResponse, { ok: false, error: "Missing resume data." });
          return;
        }
        const nextTemplateId = String(
          message.templateId || existing.templateId || existing.jobMeta?.templateId || DEFAULT_TEMPLATE_ID
        ).trim();
        const jobMeta = {
          ...(existing.jobMeta || {}),
          templateId: nextTemplateId
        };
        const atsJd = jobMeta.jdText || "";
        const atsTitle = jobMeta.jobTitle || jobMeta.title || "";
        const atsCompany = jobMeta.companyName || jobMeta.company || "";
        const roleTrack = jobMeta.roleTrack || jobMeta.sessionRoleTrack || "";
        let atsEvaluation = existing.atsEvaluation || null;
        if (atsJd) {
          atsEvaluation = evaluateAtsScore(resumeData, {
            jdText: atsJd,
            jobTitle: atsTitle,
            roleTrack,
            companyName: atsCompany
          });
        }
        const draft = await persistOneOffDraft({
          resumeData,
          jobMeta,
          atsEvaluation,
          templateId: nextTemplateId,
          aiTabId: existing.aiTabId,
          aiChatId: existing.aiChatId,
          aiProvider: existing.aiProvider
        });
        if (atsEvaluation) {
          await persistOneOffResult({
            ok: true,
            draft: true,
            jdLink: jobMeta.jdLink,
            csvRow: jobMeta.csvRow,
            atsScore: atsEvaluation.score,
            atsGrade: atsEvaluation.grade,
            atsEvaluation
          });
          if (jobMeta.csvRow != null) {
            await updateQueueJob(jobMeta.csvRow, {
              atsScore: atsEvaluation.score,
              atsGrade: atsEvaluation.grade,
              atsEvaluation,
              status: "draft"
            });
          }
        }
        safeSendResponse(sendResponse, {
          ok: true,
          draft,
          atsEvaluation
        });
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  log_profile_apply(message, sender, sendResponse, type, senderTabId) {
    (async () => {
      try {
        const result = await logProfileApply(message.jobMeta || {});
        safeSendResponse(sendResponse, result);
      } catch (err) {
        safeSendResponse(sendResponse, { ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  },
  export_styled_resume_pdf(message, sender, sendResponse, type, senderTabId) {
    if (isRunning) {
      safeSendResponse(sendResponse, { ok: false, error: "Generation already in progress." });
      return false;
    }
    isRunning = true;
    startKeepAlive();
    chrome.storage.local.set({ generation_running: true });
    safeSendResponse(sendResponse, { ok: true, started: true });
    (async () => {
      try {
        const result = await exportStyledResumePdf(message.jsonText || "", {
          templateId: message.templateId || "",
          jobMeta: message.jobMeta || {},
          resumeData: message.resumeData || null
        });
        await chrome.storage.local.set({ generation_running: false });
        await setStatus(result.status);
      } catch (err) {
        await chrome.storage.local.set({ generation_running: false });
        await setStatus(`Style export failed: ${String(err?.message || err)}`);
      } finally {
        isRunning = false;
        stopKeepAlive();
      }
    })();
    return false;
  },
  export_styled_resume_standalone(message, sender, sendResponse, type, senderTabId) {
    if (isRunning) {
      safeSendResponse(sendResponse, { ok: false, error: "Generation already in progress." });
      return false;
    }
    isRunning = true;
    startKeepAlive();
    chrome.storage.local.set({ generation_running: true });
    (async () => {
      try {
        const result = await exportStyledResumeStandalone(message.jsonText || "", {
          templateId: message.templateId || "",
          format: message.format || "",
          resumeData: message.resumeData || null,
          lockCertifications: message.lockCertifications === true,
          profileId: message.profileId || ""
        });
        await setStatus(result.status);
        safeSendResponse(sendResponse, result);
      } catch (err) {
        const error = String(err?.message || err);
        await setStatus(`Style export failed: ${error}`);
        safeSendResponse(sendResponse, { ok: false, error });
      } finally {
        await chrome.storage.local.set({ generation_running: false }).catch(() => {});
        isRunning = false;
        stopKeepAlive();
      }
    })();
    // Async response: popup stays busy until the files are actually saved.
    return true;
  },
  save_from_json(message, sender, sendResponse, type, senderTabId) {
    if (isRunning) {
      safeSendResponse(sendResponse, { ok: false, error: "Generation already in progress." });
      return undefined;
    }

    isRunning = true;
    startKeepAlive();
    chrome.storage.local.set({ generation_running: true });
    setStatus("Rendering resume from pasted JSON...");
    safeSendResponse(sendResponse, { ok: true, started: true });

    (async () => {
      try {
        const result = await runGenerationPipeline({
          jobMeta: { ...(message.jobMeta || {}), bidSource: "one-off" },
          jsonText: message.jsonText || ""
        });
        await chrome.storage.local.set({ generation_running: false });
        await setStatus(result.status);
      } catch (err) {
        await chrome.storage.local.set({ generation_running: false });
        await setStatus(`Generation failed: ${String(err?.message || err)}`);
      } finally {
        isRunning = false;
        stopKeepAlive();
      }
    })();
    return false;
  }
};
RUNTIME_MESSAGE_HANDLERS.indeed_grab_only = RUNTIME_MESSAGE_HANDLERS.indeed_grab_and_apply;
RUNTIME_MESSAGE_HANDLERS.applied_companies_import = RUNTIME_MESSAGE_HANDLERS.applied_companies_list;
RUNTIME_MESSAGE_HANDLERS.applied_companies_remove = RUNTIME_MESSAGE_HANDLERS.applied_companies_list;
RUNTIME_MESSAGE_HANDLERS.batch_resume = RUNTIME_MESSAGE_HANDLERS.batch_start;
RUNTIME_MESSAGE_HANDLERS.run_one_off = RUNTIME_MESSAGE_HANDLERS.draft_one_off;
Object.freeze(RUNTIME_MESSAGE_HANDLERS);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const type = message?.type;
  const senderTabId = sender?.tab?.id ?? null;
  const handler =
    typeof type === "string" && Object.hasOwn(RUNTIME_MESSAGE_HANDLERS, type) ? RUNTIME_MESSAGE_HANDLERS[type] : null;
  if (!handler) return undefined;
  return handler(message, sender, sendResponse, type, senderTabId);
});

chrome.commands.onCommand.addListener((command) => {
  if (command === "open-window-app") {
    openBotAppWindow().catch((err) =>
      setStatus(`Could not open window app: ${String(err?.message || err)}`)
    );
    return;
  }
  if (command === "autofill-page") {
    isAutofillEnabled()
      .then((enabled) => {
        if (!enabled) {
          return setStatus("Autofill is disabled. Turn it on in Apply assist.");
        }
        return autofillActiveTab()
          .then((r) =>
            setStatus(r.statusText || formatAutofillSummary(r) || `Autofilled ${r.filled || 0} field(s).`)
          )
          .catch((err) => setStatus(`Autofill failed: ${String(err?.message || err)}`));
      })
      .catch((err) => setStatus(`Autofill failed: ${String(err?.message || err)}`));
  }
  if (command === "auto-apply-page") {
    (async () => {
      try {
        if (!(await isAutofillEnabled())) {
          await setStatus("Autofill is disabled. Turn it on in Apply assist.");
          return;
        }
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        const { allowSubmitOnAssist } = await chrome.storage.local.get(["allowSubmitOnAssist"]);
        const allowSubmit = Boolean(allowSubmitOnAssist);
        const r = await startMultiStepApplyOnTab(tab?.id || null, {
          autoSubmit: allowSubmit,
          assistMode: !allowSubmit
        });
        await setStatus(
          r.detail ||
            (r.status === "submitted"
              ? "Application submitted."
              : `Apply assist filled ${r.filled || 0} field(s). Review and submit.`)
        );
      } catch (err) {
        await setStatus(`Apply assist failed: ${String(err?.message || err)}`);
      }
    })();
  }
  if (command === "autofill-openai-qa") {
    (async () => {
      try {
        if (!(await isAutofillEnabled())) {
          await setStatus("Autofill is disabled. Turn it on in Apply assist.");
          return;
        }
        if (!(await isOpenAiQaAssistEnabled())) {
          await setStatus("OpenAI Custom Q&A is off. Enable it in Apply assist.");
          return;
        }
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        const r = await runCustomOpenAiQaOnTab(tab?.id || null);
        await setStatus(r.statusText || formatAutofillSummary(r) || "Custom Q&A complete.");
      } catch (err) {
        await setStatus(`Custom Q&A failed: ${String(err?.message || err)}`);
      }
    })();
  }
});
