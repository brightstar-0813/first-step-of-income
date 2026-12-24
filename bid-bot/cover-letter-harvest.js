/**
 * Cover-letter text checks used by the service worker.
 * The page reader is self-contained so chrome.scripting.executeScript can serialize it.
 */

/** Footer and model chrome that sits under the composer, not part of the letter. */
export function stripChatGptChrome(text) {
  return String(text || "")
    // eslint-disable-next-line no-misleading-character-class -- strips zero-width / emoji code points on purpose
    .replace(/[\u200B\u200C\u200D\uFEFF\u2060]/g, "")
    .replace(/^(?:the\s+)?(?:chatgpt|claude|gpt(?:-\d+(?:\.\d+)?)?|assistant|you)\s+said\b\s*[:：\-–—.]?\s*/i, "")
    .replace(/^(?:[.…]{2,}|…)\s*(?:show more|show less)?\s*/i, "")
    .replace(/^(?:show more|show less)\b\s*/i, "")
    // ChatGPT UI 2026-11 "Writing" widget label above the letter.
    .replace(/^Writing\s*\n+/i, "")
    .replace(/^Writing(?=Dear\b)/, "")
    .replace(/The\s*ChatGPT can make mistakes\.?/gi, "")
    .replace(/ChatGPT can make mistakes\.?/gi, "")
    .replace(/Check important info\.?/gi, "")
    .replace(/Latest\s*response/gi, "")
    .replace(/Thinking\s*effort/gi, "")
    .replace(/(^|[\s,])Instant\b/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function letterBodyChunks(text) {
  const chunks = String(text || "")
    .split(/\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 40 && !/^dear\s+/i.test(p));
  if (chunks.length >= 2) return chunks;
  return String(text || "")
    .split(/(?<=[.!?])\s+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 40 && !/^dear\s+/i.test(p));
}

/** Job-board scrapes and consent footers are not a letter, even when they say "consideration". */
function isJobPostingDump(text) {
  return /originally posted on|data privacy consent|by submitting your application|what we aim to give|has a working laptop\/desktop/i.test(
    String(text || "")
  );
}

const SIGNOFF_RE =
  /^(sincerely|regards|best regards|kind regards|warm regards|best|respectfully|yours truly|thank you)\b[,.!]?(?:\s+(.{0,80}))?$/i;

/**
 * ChatGPT (2026-11) sometimes returns the letter as a raw writing block:
 * `:::writing{variant="document" id="62841"}` … `:::`. Strip the fence lines
 * so they never reach the PDF (#156 Yudrio).
 */
export function stripWritingBlockFence(text) {
  return String(text || "")
    .replace(/^\s*:::[a-z-]+\{[^}\n]*\}[ \t]*\n?/i, "")
    .replace(/^\s*:::[a-z-]+\{[^}\n]*\}[ \t]*/i, "")
    .replace(/\n?[ \t]*:::[ \t]*$/, "")
    .replace(/[ \t]+:::$/, "")
    .trim();
}

/**
 * The PDF template appends its own "Sincerely, <name>" block. When ChatGPT
 * writes one too (retry prompts), lines are joined per paragraph, so the
 * letter ends "Sincerely, <name>" and may be followed by ChatGPT follow-up
 * suggestion chips. Drop a trailing sign-off paragraph (bare, or followed by
 * the candidate's name) and everything after it.
 */
export function dropTrailingSignoff(paragraphs, name = "") {
  const list = Array.isArray(paragraphs) ? paragraphs.slice() : [];
  const nameLc = String(name || "").toLowerCase().replace(/\s+/g, " ").trim();
  const firstLc = nameLc.split(" ")[0] || "";
  // Only look at the tail so a "Thank you …" sentence inside the body is safe.
  const from = Math.max(0, list.length - 4);
  for (let i = from; i < list.length; i += 1) {
    const p = String(list[i] || "").replace(/\s+/g, " ").trim();
    const m = p.match(SIGNOFF_RE);
    if (!m) continue;
    const rest = String(m[2] || "").toLowerCase().trim();
    if (!rest || (nameLc && rest.startsWith(nameLc)) || (firstLc && rest === firstLc)) {
      return list.slice(0, i);
    }
  }
  return list;
}

/** Why `text` is not a cover letter body, "" when it is one. The reason is shown on the row. */
export function coverLetterBodyProblem(text) {
  const s = stripChatGptChrome(text);
  // Resume JSON dumped into the "letter" slot.
  if (/"experience"\s*:/.test(s) && /"technicalSummary"|"certifications"\s*:/.test(s)) return "resume JSON";
  if (/^\s*\{/.test(s) && /"name"\s*:/.test(s)) return "resume JSON";
  // Salutation glued to the ChatGPT footer is not a finished letter.
  if (/ChatGPT can make mistakes|Check important info|Latest response|Thinking effort/i.test(s)) return "page footer text";
  if (isJobPostingDump(s)) return "job posting text";
  // A posting is third-person requirements. A letter speaks as the candidate.
  if (!/\bI(?:['’](?:m|ve|d|ll))?\b/.test(s)) return "no first-person text";
  const paras = letterBodyChunks(s);
  const bodyLen = paras.reduce((n, p) => n + p.length, 0);
  if (paras.length < 2 || bodyLen < 160) return "too little body text";
  // The closing is the last thing ChatGPT writes. A salutation, or a letter
  // that has not reached that line yet, is not ready to download.
  // Bare "consideration" also matches privacy text ("consideration of future job opportunities").
  const tail = s.slice(-600);
  if (
    !/thank you|for your consideration|welcome the (?:opportunity|chance)|i would welcome|happy to discuss/i.test(
      tail
    )
  ) {
    return "no closing line";
  }
  // A closing phrase earlier in the text is not enough: a reply cut off mid-sentence
  // ("…automated business processes") is still streaming or was truncated (#92 Marlabs).
  return coverLetterEndsMidSentence(s) ? "ends mid-sentence" : "";
}

export function looksLikeCoverLetterBody(text) {
  return !coverLetterBodyProblem(text);
}

/** Why a reply is not a finished cover letter ("" when it is): the body check, then length. */
export function coverLetterProblem(text) {
  if (!String(text || "").trim()) return "empty reply";
  return coverLetterBodyProblem(text) || coverLetterCompleteness(text).reason;
}

/** Sign-off word + at most a name ("Best regards, Jordan Avery"); not "Best practices …". */
const SHORT_SIGNOFF_RE =
  /^(sincerely|regards|best regards|kind regards|warm regards|best|respectfully|yours truly|thank you)\b\s*[,.!]?(?:\s+\S+){0,4}\s*$/i;

/** Lines after the body that are not prose: sign-off, name, contact, suggestion chips. */
function isLetterTailLine(line) {
  const l = String(line || "").trim();
  if (!l) return true;
  if (SHORT_SIGNOFF_RE.test(l)) return true;
  if (/^[:]{3}\s*$/.test(l)) return true;
  if (/@|https?:\/\/|linkedin\.com|\(\d{3}\)\s*\d{3}|\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b/i.test(l)) return true;
  // Name / title lines and short chips ("Make it shorter") have fewer than 6 words.
  return l.split(/\s+/).filter(Boolean).length < 6;
}

/**
 * The last prose line of the letter (sign-off, name, contact and chips skipped)
 * does not end a sentence: the reply was cut off.
 */
export function coverLetterEndsMidSentence(text) {
  const s = stripWritingBlockFence(stripChatGptChrome(text));
  const lines = s
    .split(/\n+/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  // A sign-off in the last lines ends the body: name / title / contact lines after it
  // ("Jordan Avery | Senior Salesforce Engineer | …") are not prose.
  for (let j = lines.length - 1; j >= Math.max(0, lines.length - 8); j -= 1) {
    if (SHORT_SIGNOFF_RE.test(lines[j]) && !/^thank you\b/i.test(lines[j])) {
      lines.length = j;
      break;
    }
  }
  let i = lines.length - 1;
  while (i >= 0 && (isLetterTailLine(lines[i]) || /\s\|\s/.test(lines[i]))) i -= 1;
  if (i < 0) return true;
  let last = lines[i];
  // "… consideration. Sincerely, Jordan Avery" joined on one line.
  last = last.replace(/\s+(sincerely|best regards|kind regards|warm regards|regards|respectfully|yours truly)\b[,.!]?.{0,80}$/i, "");
  last = last.replace(/[*_~`]+$/g, "").trim();
  if (/[.!?…]["'”’)\]]*$/.test(last)) return false;
  // A bare closing without the final period is still finished.
  if (/\b(thank you|consideration|regards)$/i.test(last)) return false;
  return true;
}

/** Shortest body (words, sign-off excluded) a finished letter has; built letters run 210–350. */
export const MIN_COVER_LETTER_WORDS = 150;

/**
 * Finished-letter check used before a cover letter PDF is written:
 * long enough and ending on a complete sentence.
 * @returns {{ ok: boolean, words: number, endsMidSentence: boolean, reason: string }}
 */
export function coverLetterCompleteness(text, { minWords = MIN_COVER_LETTER_WORDS } = {}) {
  const s = stripWritingBlockFence(stripChatGptChrome(text));
  const paragraphs = dropTrailingSignoff(
    s.split(/\n\s*\n+|\n/).map((p) => p.replace(/\s+/g, " ").trim()).filter(Boolean)
  );
  const body = paragraphs.join(" ");
  const words = body ? body.split(/\s+/).filter(Boolean).length : 0;
  const endsMidSentence = coverLetterEndsMidSentence(s);
  let reason = "";
  if (!words) reason = "empty";
  else if (endsMidSentence) reason = "ends mid-sentence";
  else if (words < minWords) reason = `only ${words} words`;
  return { ok: !reason, words, endsMidSentence, reason };
}

export function isCompleteCoverLetter(text, opts) {
  return coverLetterCompleteness(text, opts).ok;
}

function findBalancedObjectEnd(input, start) {
  if (input[start] !== "{") return -1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < input.length; i += 1) {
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
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Drop resume JSON objects so a following plain-text letter can be read. */
function stripResumeJsonObjects(raw) {
  let s = String(raw || "").replace(/```(?:json|JSON)?\s*[\s\S]*?```/g, (block) =>
    /"experience"\s*:|"technicalSummary"\s*:/.test(block) ? "\n" : block
  );
  let out = "";
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] !== "{") {
      out += s[i];
      continue;
    }
    const end = findBalancedObjectEnd(s, i);
    if (end < 0) {
      out += s[i];
      continue;
    }
    const slice = s.slice(i, end + 1);
    if (/"experience"\s*:/.test(slice) || /"technicalSummary"\s*:/.test(slice)) {
      out += "\n";
      i = end;
      continue;
    }
    out += s[i];
  }
  return out;
}

/** The cover prompt itself contains "Dear Hiring Manager" plus these instructions. */
function isCoverPromptEcho(text) {
  return /OUTPUT RULES|MASTER RESUME|Return PLAIN TEXT only|Do NOT return JSON|Ignore the resume JSON above/i.test(
    String(text || "")
  );
}

/**
 * The cover prompt says "Start with: Dear Hiring Manager" before the real letter.
 * Keep scanning later salutations instead of rejecting everything after that first Dear.
 */
function sliceFromDear(raw) {
  let rest = String(raw || "");
  let best = "";
  while (rest.length > 40) {
    const idx = rest.search(/\bDear\s+/i);
    if (idx < 0) break;
    const body = rest.slice(idx).trim();
    const later = body.slice(5).search(/\bDear\s+/i);
    const segment = (later >= 0 ? body.slice(0, later + 5) : body).trim();
    const cleaned = stripChatGptChrome(segment);
    if (!isCoverPromptEcho(cleaned) && looksLikeCoverLetterBody(cleaned) && cleaned.length >= best.length) {
      best = cleaned;
    }
    rest = rest.slice(idx + 5);
  }
  return best;
}

/** Drop instruction paragraphs so a letter that follows the cover prompt can be read. */
function dropPromptParagraphs(text) {
  const kept = [];
  for (const part of String(text || "").split(/\n\s*\n+/)) {
    const t = part.trim();
    if (!t) continue;
    if (
      isCoverPromptEcho(t) ||
      /^(IMPORTANT:|Stop\. Do NOT|You are an expert career writer|CANDIDATE\b|ROLE POSITIONING|JOB TITLE\b|COMPANY\b|- )/i.test(
        t
      )
    ) {
      kept.length = 0;
      continue;
    }
    kept.push(t);
  }
  return kept.join("\n\n").trim();
}

/** Pull a letter out of a turn that also contains the earlier resume JSON or the cover prompt. */
export function extractCoverLetterText(text) {
  const raw = String(text || "");
  const fromDear = sliceFromDear(raw);
  if (fromDear) return fromDear;
  const stripped = stripResumeJsonObjects(raw).trim();
  const fromStrippedDear = sliceFromDear(stripped);
  if (fromStrippedDear) return fromStrippedDear;
  const afterPrompt = stripChatGptChrome(dropPromptParagraphs(stripped));
  if (looksLikeCoverLetterBody(afterPrompt)) return afterPrompt;
  if (isCoverPromptEcho(stripped)) return "";
  return looksLikeCoverLetterBody(stripped) ? stripChatGptChrome(stripped) : "";
}

/**
 * Cover-letter Send rescue (2026-12-02: "never started a reply" 3/3 with the prompt left in
 * the composer). From the composer state ({ composerChars, generating, stuck }):
 * - "wait"    — a reply is streaming: keep polling, never re-paste;
 * - "nudge"   — prompt still in the box, nudges left (< maxNudges): press Send again;
 * - "final"   — prompt still in the box, nudges used up: one last Send click before failing;
 * - "give-up" — prompt still in the box after the final click;
 * - "empty"   — box empty and nothing streaming: no Send to press (re-paste is the caller's call).
 */
export function coverSendRescueStep(composer = {}, { nudges = 0, finalRescueDone = false, maxNudges = 3 } = {}) {
  if (composer?.generating) return "wait";
  const stuck = Boolean(composer?.stuck) || Number(composer?.composerChars || 0) >= 80;
  if (!stuck) return "empty";
  if (nudges < maxNudges) return "nudge";
  return finalRescueDone ? "give-up" : "final";
}

/**
 * Newest assistant prose on a ChatGPT/Claude page.
 * Delegates to chatgpt-dom-harvest.js (injected in the isolated world) so a
 * conversation turn that also contains the user prompt is still readable.
 * executeScript serializes this function alone; the harvest API must already be loaded.
 */
export function readNewestAssistantTurnInPage() {
  const api = globalThis.__brightstarDomHarvest;
  if (typeof api?.readNewestAssistantTurn === "function") {
    const fromApi = String(api.readNewestAssistantTurn(typeof document !== "undefined" ? document : undefined) || "").trim();
    if (fromApi) return fromApi;
  }
  const root =
    (typeof document !== "undefined" && (document.querySelector("main") || document.body)) || null;
  const text = String(root?.innerText || "");
  if (text.length <= 20000) return text;
  return text.slice(-60000);
}

export function readNewestAssistantProseInPage() {
  const api = globalThis.__brightstarDomHarvest;
  if (typeof api?.readNewestAssistantProse === "function") {
    const fromApi = String(api.readNewestAssistantProse(typeof document !== "undefined" ? document : undefined) || "").trim();
    if (fromApi) return fromApi;
  }
  const root =
    (typeof document !== "undefined" && (document.querySelector("main") || document.body)) || null;
  const text = String(root?.innerText || "");
  if (text.length <= 20000) return text;
  return text.slice(-60000);
}
