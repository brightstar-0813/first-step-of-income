/**
 * Generate application answers via LLM API (OpenAI or Anthropic).
 * Callers must try profile + Q&A bank first; this is last resort.
 */

import { chatCompletion as openAiChatCompletion, DEFAULT_OPENAI_MODEL } from "./openai.js";
import { isAiMessageLimitText, isAiServiceNoticeAnswer, isPageScriptAnswer } from "./autofill-junk.js";
import { extractMasterCertifications } from "./resume-text.js";

/** Default completer; callers may pass Anthropic chatCompletion via `complete`. */
const chatCompletion = openAiChatCompletion;

function parseJsonObject(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(raw.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

export function parseCertificationList(value) {
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (item == null) return "";
        if (typeof item === "string") return item.trim();
        if (typeof item === "object") {
          return String(
            item.name ||
              item.title ||
              item.certification ||
              item.label ||
              item.credential ||
              item.text ||
              ""
          ).trim();
        }
        return String(item).trim();
      })
      .filter(Boolean);
  }
  const raw = String(value || "").trim();
  if (!raw) return [];
  if (raw.length > 400) return certificationsFromText(raw);
  return raw
    .split(/\n|;/)
    .map((row) => row.replace(/^[-•*\d.)\s]+/, "").trim())
    .filter((row) => row.length >= 8);
}

const CERT_CREDENTIAL_RE =
  /\b(certified|certification|architect|administrator|developer|consultant|builder|designer|associate|professional|specialist|specialty|practitioner)\b/i;

function cleanCertificationLine(line) {
  return String(line || "")
    .replace(/^\s*[-•*\d.)]+\s*/, "")
    .replace(/\s*[|].*$/, "")
    .replace(/[",]+$/g, "")
    .trim();
}

function looksLikeCertificationLine(line) {
  const row = cleanCertificationLine(line);
  if (row.length < 8) return false;
  if (/^(none|n\/?a|no)\b/i.test(row)) return false;
  return CERT_CREDENTIAL_RE.test(row);
}

/**
 * Pull credential names out of a master resume or prompt blob.
 * Prefers the shared section parser (Markdown / Professional / Licenses headings)
 * so built-in and custom masters stay in sync with paste + restore.
 */
export function certificationsFromText(text) {
  const raw = String(text || "");
  if (!raw) return [];

  const extracted = extractMasterCertifications(raw);
  if (extracted.hasSection) return extracted.certifications;

  const jsonBlock = raw.match(/"certifications"\s*:\s*\[([\s\S]*?)\]/);
  if (jsonBlock) {
    const fromJson = [...jsonBlock[1].matchAll(/"([^"]+)"/g)]
      .map((m) => m[1].trim())
      .filter((row) => CERT_CREDENTIAL_RE.test(row));
    if (fromJson.length) return fromJson;
  }
  const found = [];
  const re =
    /(?:^|\n)\s*[-•*]?\s*((?:Salesforce|AWS|Google|Microsoft|SnowPro|Snowflake|Domo|Datorama|CompTIA)[^\n]{1,140}?(?:Certified|Certification|Architect|Administrator|Developer|Consultant|Builder|Designer|Associate|Professional|Specialist|Specialty|Practitioner)[^\n]{0,60})/gi;
  let match;
  while ((match = re.exec(raw))) {
    const row = cleanCertificationLine(match[1]);
    if (row && looksLikeCertificationLine(row)) found.push(row);
  }
  return found;
}

/**
 * Master resume certifications are authoritative.
 * - Master lists credentials → replace AI list with the full master list.
 * - Master has an explicit empty Certifications section (None / N/A) → clear AI inventions.
 * - Master has no Certifications section → leave AI list alone.
 */
export function enforceMasterCertifications(data, masterSource) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  if (Array.isArray(masterSource)) {
    const masterCerts = parseCertificationList(masterSource);
    if (!masterCerts.length) return data;
    return { ...data, certifications: masterCerts };
  }
  if (typeof masterSource === "string" && masterSource.trim()) {
    const extracted = extractMasterCertifications(masterSource);
    if (extracted.explicitEmpty) return { ...data, certifications: [] };
    if (extracted.certifications.length) return { ...data, certifications: extracted.certifications };
  }
  return data;
}

export function isCertificationQuestion(label) {
  const q = String(label || "");
  if (!q) return false;
  // Essay prompts often list "certifications" among skills/experience — not a cert yes/no.
  if (
    /\b(describe|explain|tell us about|summarize|outline|how (?:does|do|has|have) your)\b/i.test(q) &&
    /\b(qualifications?|background|experience|skills|training)\b/i.test(q)
  ) {
    return false;
  }
  return /\b(certif(?:ied|ication|ications)?|credentials you (currently )?hold)\b/i.test(q);
}

function certListHas(certs, pattern) {
  return (certs || []).some((row) => pattern.test(String(row || "")));
}

/**
 * Factual leftover answers for "which certs do you hold?" prompts.
 * Never invents credentials that are not in the supplied list.
 */
export function answerCertificationQuestion(label, certifications = []) {
  const certs = parseCertificationList(certifications);
  const q = String(label || "");
  if (!q || !isCertificationQuestion(q)) return "";

  // Require hold/do-you framing — bare "any" matches essay phrases like "any relevant skills".
  const yesNoHold =
    /\b(do you|have you|are you)\b/i.test(q) ||
    /\b(currently hold|current .{0,40}certif|hold any|any .{0,40}certif)\b/i.test(q);

  // Yes/No: "Do you hold any Salesforce Platform Developer certifications?"
  if (yesNoHold && isCertificationQuestion(q)) {
    const focusMatchers = [
      [/platform developer\s*i\b|pd1\b/i, /platform developer\s*i\b|pd1\b/i],
      [/platform developer\s*ii\b|pd2\b/i, /platform developer\s*ii\b|pd2\b/i],
      [/platform developer/i, /platform developer/i],
      [/app(?:lication)?\s*builder/i, /app(?:lication)?\s*builder/i],
      [/application architect/i, /application architect/i],
      [/system architect/i, /system architect/i],
      [/\badministrator\b/i, /certified administrator\b|\badministrator\b/i],
      [/javascript developer/i, /javascript developer/i],
      [/agentforce/i, /agentforce/i],
      [/data cloud/i, /data cloud/i],
      [/sales cloud/i, /sales cloud consultant|sales cloud/i],
      [/service cloud/i, /service cloud consultant|service cloud/i]
    ];
    for (const [askRe, certRe] of focusMatchers) {
      if (!askRe.test(q)) continue;
      const hit = certs.find((row) => certRe.test(String(row || "")));
      // Authoritative when we know the ask focus: Yes only if listed; else No (never invent).
      return hit ? "Yes" : "No";
    }
    if (/salesforce/i.test(q) && /\b(any|hold|have)\b/i.test(q)) {
      const sf = certs.filter((row) => /salesforce/i.test(String(row || "")));
      return sf.length ? "Yes" : "No";
    }
    // Generic "do you hold certifications?" with an inventory → Yes if any, else No.
    if (/\bcertif/i.test(q)) return certs.length ? "Yes" : "No";
  }

  if (!certs.length) return "";

  const asksAppArch = /application architect/i.test(q);
  const asksAdmin = /\badministrator\b/i.test(q);
  const hasAppArch = certListHas(certs, /application architect/i);
  const hasAdmin = certListHas(certs, /certified administrator\b|\badministrator\b/i);

  if (asksAppArch && asksAdmin) {
    if (hasAppArch && hasAdmin) {
      return "I currently hold both: Salesforce Certified Application Architect and Salesforce Certified Administrator.";
    }
    if (hasAppArch) return "I currently hold Salesforce Certified Application Architect.";
    if (hasAdmin) return "I currently hold Salesforce Certified Administrator.";
    return "No";
  }

  const relevant = /salesforce/i.test(q) ? certs.filter((row) => /salesforce/i.test(row)) : certs;
  const list = (relevant.length ? relevant : certs).slice(0, 12);
  if (!list.length) return "No";
  if (list.length === 1) return `I currently hold ${list[0]}.`;
  return `I currently hold: ${list.join("; ")}.`;
}

/** Reject bank/AI leftovers that do not actually answer the prompt (e.g. architecture blurbs on cert questions). */
export function bankAnswerFitsQuestion(questionLabel, answer) {
  const q = String(questionLabel || "");
  const a = String(answer || "").trim();
  if (!a) return false;
  if (isPageScriptAnswer(a)) return false;

  // Never bank/apply password-like values into unrelated questions.
  if (/\b(password|passcode|otp|ssn|social security)\b/i.test(q)) return false;

  if (isCertificationQuestion(q)) {
    // Yes/No hold-cert questions may legitimately be answered with Yes or No alone.
    if (
      /^(yes|no)$/i.test(a) &&
      (/\b(do you|have you|hold|any current|currently hold)\b/i.test(q) || /\bany\b.{0,40}\bcertif/i.test(q))
    ) {
      return true;
    }
    if (!/\b(certif|credential|administrator|architect|platform developer|app builder|consultant)\b/i.test(a)) {
      return false;
    }
    if (/stakeholder|business objectives|adaptable for future/i.test(a) && !/\bcertified\b/i.test(a)) {
      return false;
    }
    if (/application architect/i.test(q) && /\badministrator\b/i.test(q)) {
      const mentionsArch = /application architect/i.test(a);
      const mentionsAdmin = /\badministrator\b/i.test(a);
      const mentionsBoth = /\bboth\b/i.test(a);
      if (!(mentionsBoth || (mentionsArch && mentionsAdmin))) return false;
    }
    return true;
  }

  // Short generic answers are only valid for clear yes/no / decline prompts.
  if (/^(yes|no|y|n)$/i.test(a)) {
    if (
      /\b(are you|do you|have you|will you|can you|were you|is there|did you)\b/i.test(q) ||
      /\b(yes\/no|y\/n)\b/i.test(q) ||
      /\?/.test(q)
    ) {
      return true;
    }
    // Non-question labels (source lists, language pickers) should not eat bare Yes/No.
    return false;
  }
  if (/^(n\/?a|na|none|nil|-)$/i.test(a)) {
    return /\b(n\/?a|not applicable|if none|if not|optional|none)\b/i.test(q);
  }

  return true;
}

export function compactApplicantContext(applicantInfo = {}) {
  const keys = [
    "firstName",
    "lastName",
    "preferredName",
    "email",
    "phone",
    "city",
    "state",
    "country",
    "cityCountryOfResidence",
    "yearsExperience",
    "relevantExperience",
    "currentEmployer",
    "currentJobTitle",
    "englishLevel",
    "highestDegree",
    "schoolName",
    "fieldOfStudy",
    "graduationDate",
    "workAuthorized",
    "citizenship",
    "needsSponsorship",
    "postEmploymentRestrictions",
    "willingToRelocate",
    "salaryExpectation",
    "hourlyRate",
    "earliestStartDate",
    "whyInterested",
    "linkedinUrl",
    "githubUrl",
    "portfolioUrl",
    "gender",
    "hispanicLatino",
    "raceEthnicity",
    "veteranStatus",
    "disabilityStatus"
  ];
  const out = {};
  for (const key of keys) {
    const value = applicantInfo[key];
    if (value != null && String(value).trim()) out[key] = String(value).trim();
  }
  const certs = parseCertificationList(applicantInfo.certifications);
  if (certs.length) out.certifications = certs;
  const skills = normalizeSkillList(applicantInfo.skills);
  if (skills.length) out.skills = skills;
  const roles = normalizeRecentRoles(applicantInfo.recentRoles || applicantInfo.workHistory);
  if (roles.length) out.recentRoles = roles;
  return out;
}

/** Flatten resume.skills (string[] or {category,items}[]) into a short list. */
export function normalizeSkillList(value) {
  if (!value) return [];
  if (typeof value === "string") {
    return value
      .split(/[,;\n]/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2)
      .slice(0, 48);
  }
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const row of value) {
    if (typeof row === "string") {
      const t = row.trim();
      if (t) out.push(t);
      continue;
    }
    if (row && typeof row === "object") {
      const items = row.items ?? row.skills ?? row.values;
      if (Array.isArray(items)) {
        for (const item of items) {
          const t = String(item || "").trim();
          if (t) out.push(t);
        }
      } else {
        const t = String(row.name || row.title || row.skill || "").trim();
        if (t) out.push(t);
      }
    }
  }
  const seen = new Set();
  const uniq = [];
  for (const s of out) {
    const k = s.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    uniq.push(s);
    if (uniq.length >= 48) break;
  }
  return uniq;
}

/** Short recent-role cards for AI grounding (no long bullet essays). */
export function normalizeRecentRoles(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const row of value) {
    if (!row || typeof row !== "object") continue;
    const company = String(row.company || row.employer || row.organization || "").trim();
    const title = String(row.title || row.role || row.jobTitle || "").trim();
    if (!company && !title) continue;
    const dates = String(
      row.dates ||
        [row.startDate || row.start || row.startYear, row.endDate || row.end || row.endYear || (row.current ? "Present" : "")]
          .filter(Boolean)
          .join(" – ")
    ).trim();
    const bullets = Array.isArray(row.bullets)
      ? row.bullets.map((b) => String(b || "").trim()).filter(Boolean).slice(0, 3)
      : [];
    out.push({
      company,
      title,
      dates,
      current: Boolean(row.current),
      ...(bullets.length ? { sampleBullets: bullets } : {})
    });
    if (out.length >= 5) break;
  }
  return out;
}

const COMPLEX_RE =
  /\b(tell|describe|explain|share|summarize|walk)\b|\bwhy (are you|do you|this role|this company|this position|this job)\b|\b(most challenging|about yourself|motivation|cover letter|relevant experience)\b/i;

/** JD-specific essays — always AI per job, never stored in the Q&A bank. */
export function isComplexQuestion(q) {
  const label = String(q?.label || "");
  if (q?.multiline && COMPLEX_RE.test(label)) return true;
  if (label.length > 220 && COMPLEX_RE.test(label)) return true;
  if (q?.multiline && label.length > 160) return true;
  return false;
}

/** Store almost everything except long role-specific essays. */
export function shouldBankAnswer(q, answer, fieldType = "") {
  const a = String(answer || "").trim();
  if (!a) return false;
  const type = String(fieldType || q?.fieldType || "text").toLowerCase();
  if (["select", "combobox", "checkbox", "radio", "choice"].includes(type)) return true;
  if (a.length > 400) return false;
  if (isComplexQuestion(q) && a.length > 160) return false;
  return true;
}

function buildAutofillContext({
  jobMeta = {},
  resumeText = "",
  applicationBrief = null,
  certifications = [],
  skills = [],
  recentRoles = []
} = {}) {
  const certs = parseCertificationList(certifications);
  const skillList = normalizeSkillList(skills);
  const roles = normalizeRecentRoles(recentRoles);
  if (applicationBrief && typeof applicationBrief === "object") {
    return {
      jobTitle: jobMeta.jobTitle || applicationBrief.jobTitle || "",
      companyName: jobMeta.companyName || applicationBrief.companyName || "",
      certifications: certs,
      skills: skillList,
      recentRoles: roles,
      applicationBrief: {
        roleSummary: applicationBrief.roleSummary || "",
        topSkills: applicationBrief.topSkills || [],
        keyExperiences: applicationBrief.keyExperiences || [],
        workAuth: applicationBrief.workAuth || "",
        location: applicationBrief.location || ""
      }
    };
  }
  return {
    jobTitle: jobMeta.jobTitle || "",
    companyName: jobMeta.companyName || "",
    certifications: certs,
    skills: skillList,
    recentRoles: roles,
    jobDescriptionExcerpt: String(jobMeta.jdText || "").trim().slice(0, 3500),
    resumeExcerpt: String(resumeText || "").trim().slice(0, 5500)
  };
}

function answersFromJson(raw, list) {
  const text = typeof raw === "string" ? raw : raw?.content || "";
  const obj = parseJsonObject(text);
  const rows = Array.isArray(obj?.answers) ? obj.answers : [];
  const byId = new Map();
  for (const row of rows) {
    const id = String(row?.id || "").trim();
    const answer = String(row?.answer || "").trim();
    if (!id || !answer) continue;
    byId.set(id, answer);
  }
  return list
    .map((q) => ({ id: q.id, answer: byId.get(q.id) || "" }))
    .filter((row) => row.answer);
}

/**
 * @returns {Promise<{ answers: Array<{ id: string, answer: string }>, usage: object }>}
 */
export async function generateHumanizedApplicationAnswers({
  apiKey,
  model = DEFAULT_OPENAI_MODEL,
  complete = chatCompletion,
  questions,
  applicantInfo,
  jobMeta = {},
  resumeText = "",
  applicationBrief = null
}) {
  const list = (questions || []).filter((q) => q?.id && q?.label).slice(0, 10);
  if (!list.length) return { answers: [], usage: null };

  const profile = compactApplicantContext(applicantInfo);
  const certs = parseCertificationList(applicantInfo?.certifications);
  const preAnswers = [];
  const stillNeed = [];
  for (const q of list) {
    if (isCertificationQuestion(q.label)) {
      const factual = answerCertificationQuestion(q.label, certs);
      if (factual) {
        preAnswers.push({ id: q.id, answer: factual });
        continue;
      }
    }
    stillNeed.push(q);
  }
  if (!stillNeed.length) return { answers: preAnswers, usage: null };

  const hasCertQuestion = stillNeed.some((q) => isCertificationQuestion(q.label));
  const result = await complete({
    apiKey,
    model,
    jsonMode: true,
    temperature: hasCertQuestion ? 0.2 : 0.65,
    maxTokens: 1800,
    messages: [
      {
        role: "system",
        content:
          "You answer US job-application form questions for a real candidate. " +
          "Return ONLY valid JSON: {\"answers\":[{\"id\":\"...\",\"answer\":\"...\"}]}. " +
          "Keep each answer to 1-2 sentences max (a short phrase for tiny fields). " +
          "For yes/no style answers use Title Case exactly: \"Yes\" or \"No\" (never lowercase). " +
          "If the question requires a specific opening phrase, begin the answer with that phrase exactly. " +
          "Ground answers in candidateProfile, knownFacts, resume excerpt, and skills/recentRoles; prefer real roles, employers, tools, and skills. " +
          "Do not invent employers, degrees, visas, certifications, or tools that contradict the resume/profile. " +
          "Certification/credential questions must name only credentials listed in candidateProfile.certifications (or knownFacts.certifications). " +
          "If the asked certification is not in that list, answer \"No\" — never invent one. " +
          "If the prompt offers options such as \"Application Architect, Administrator, or both\", answer with those options from the listed credentials — never a generic architecture, stakeholder, or collaboration paragraph. " +
          "If the resume lacks a specific story the question asks for, give a cautious brief answer based on transferable experience — do not fabricate a detailed false project. " +
          "If the profile and resume do not support a confident answer (especially work authorization, sponsorship, or other compliance facts), OMIT that id from answers rather than guessing."
      },
      {
        role: "user",
        content: JSON.stringify(
          {
            ...buildAutofillContext({
              jobMeta,
              resumeText,
              applicationBrief,
              certifications: certs,
              skills: profile.skills || applicantInfo.skills,
              recentRoles: profile.recentRoles || applicantInfo.recentRoles
            }),
            knownFacts: {
              certifications: certs,
              workAuthorized: profile.workAuthorized || "",
              needsSponsorship: profile.needsSponsorship || "",
              currentRole: [profile.currentJobTitle, profile.currentEmployer].filter(Boolean).join(" at "),
              yearsExperience: profile.yearsExperience || ""
            },
            candidateProfile: profile,
            questions: stillNeed.map((q) => ({
              id: q.id,
              question: q.label,
              preferLonger: Boolean(q.multiline)
            }))
          },
          null,
          2
        )
      }
    ]
  });

  const drafted = answersFromJson(result.content, stillNeed).filter((row) => {
    const q = stillNeed.find((item) => item.id === row.id);
    return bankAnswerFitsQuestion(q?.label || "", row.answer);
  });

  return {
    answers: [...preAnswers, ...drafted],
    usage: result.usage
  };
}

function pickClosestOption(answer, options = []) {
  const want = String(answer || "").trim();
  if (!want || !options.length) return "";
  const wantNorm = want.toLowerCase();
  for (const opt of options) {
    if (String(opt).trim().toLowerCase() === wantNorm) return opt;
  }
  for (const opt of options) {
    const optNorm = String(opt).trim().toLowerCase();
    if (optNorm.includes(wantNorm) || wantNorm.includes(optNorm)) return opt;
  }
  if (/^yes\b/i.test(want)) {
    const yesOpt = options.find((o) => /^yes\b/i.test(String(o).trim()));
    if (yesOpt) return yesOpt;
  }
  if (/^no\b/i.test(want)) {
    const noOpt = options.find((o) => /^no\b/i.test(String(o).trim()));
    if (noOpt) return noOpt;
  }
  return "";
}

/**
 * @returns {Promise<{ answers: Array<{ id: string, answer: string }>, usage: object }>}
 */
export async function generateConstrainedChoiceAnswers({
  apiKey,
  model = DEFAULT_OPENAI_MODEL,
  complete = chatCompletion,
  questions,
  applicantInfo,
  jobMeta = {},
  resumeText = "",
  applicationBrief = null
}) {
  const list = (questions || [])
    .filter((q) => q?.id && q?.label && Array.isArray(q.options) && q.options.length)
    .slice(0, 12);
  if (!list.length) return { answers: [], usage: null };

  const profile = compactApplicantContext(applicantInfo);
  const result = await complete({
    apiKey,
    model,
    jsonMode: true,
    temperature: 0.2,
    maxTokens: 1200,
    messages: [
      {
        role: "system",
        content:
          "You answer US job-application CHOICE questions for a real candidate. " +
          "Each question includes an options array — you MUST set answer to EXACTLY one string from that question's options (character-for-character). " +
          "Never invent an option. For yes/no style questions prefer honest answers grounded in the profile/resume only. " +
          "If the profile and resume do not support a confident answer for a question, OMIT that id from answers — do not guess Yes/No or invent compliance facts. " +
          'Return ONLY JSON: {"answers":[{"id":"...","answer":"..."}]}.'
      },
      {
        role: "user",
        content: JSON.stringify(
          {
            ...buildAutofillContext({
              jobMeta,
              resumeText,
              applicationBrief,
              certifications: parseCertificationList(applicantInfo?.certifications)
            }),
            candidateProfile: profile,
            questions: list.map((q) => ({
              id: q.id,
              question: q.label,
              options: q.options
            }))
          },
          null,
          2
        )
      }
    ]
  });

  const drafted = answersFromJson(result.content, list);
  const answers = drafted
    .map((row) => {
      const q = list.find((item) => item.id === row.id);
      const matched = pickClosestOption(row.answer, q?.options || []);
      return { id: row.id, answer: matched };
    })
    .filter((row) => row.answer);

  return { answers, usage: result.usage };
}

/**
 * Classify inventory rows for a single mixed AI pass.
 * @param {Array<{ id: string, label: string, type?: string, options?: string[], required?: boolean, multiline?: boolean }>} fields
 */
export function partitionFormInventory(fields = []) {
  const list = (fields || []).filter((f) => f?.id && f?.label);
  const choice = [];
  const freeText = [];
  for (const f of list) {
    const type = String(f.type || f.fieldType || "").toLowerCase();
    const hasOptions = Array.isArray(f.options) && f.options.length > 0;
    if (
      hasOptions ||
      type === "select" ||
      type === "radio" ||
      type === "checkbox" ||
      type === "combobox" ||
      type === "choice"
    ) {
      choice.push({
        ...f,
        options: hasOptions ? f.options : f.options || []
      });
    } else {
      freeText.push(f);
    }
  }
  return { choice, freeText };
}

/**
 * Answer a full page form inventory in one constrained pass (choices + free text).
 * Prefer calling after profile aliases + Q&A bank; this is last resort for leftovers.
 *
 * @returns {Promise<{ answers: Array<{ id: string, answer: string, kind: "choice"|"text" }>, usage: object }>}
 */
export async function generateFormInventoryAnswers({
  apiKey,
  model = DEFAULT_OPENAI_MODEL,
  complete = chatCompletion,
  fields,
  applicantInfo,
  jobMeta = {},
  resumeText = "",
  applicationBrief = null
}) {
  const { choice, freeText } = partitionFormInventory(fields);
  const choiceReady = choice.filter((q) => Array.isArray(q.options) && q.options.length);
  const textReady = freeText.filter((q) => q?.id && q?.label).slice(0, 12);
  const choiceSlice = choiceReady.slice(0, 14);
  if (!choiceSlice.length && !textReady.length) return { answers: [], usage: null };

  const profile = compactApplicantContext(applicantInfo);
  const certs = parseCertificationList(applicantInfo?.certifications);
  const hasCertQuestion = textReady.some((q) => isCertificationQuestion(q.label));

  const result = await complete({
    apiKey,
    model,
    jsonMode: true,
    temperature: hasCertQuestion ? 0.2 : 0.45,
    maxTokens: 2200,
    messages: [
      {
        role: "system",
        content:
          "You fill a US job-application form inventory for a real candidate. " +
          'Return ONLY JSON: {"answers":[{"id":"...","answer":"..."}]}. ' +
          "For CHOICE fields you MUST set answer to EXACTLY one string from that field's options. " +
          "For free-text fields keep answers to 1-2 sentences (short phrase for tiny fields). " +
          'Yes/no free-text answers must be Title Case "Yes" or "No". ' +
          "Ground answers in candidateProfile / resume; do not invent employers, visas, or certifications. " +
          "Certification questions may only list credentials from candidateProfile.certifications. " +
          "If the profile and resume do not support a confident answer, OMIT that id from answers — do not guess Yes/No or invent compliance facts."
      },
      {
        role: "user",
        content: JSON.stringify(
          {
            ...buildAutofillContext({
              jobMeta,
              resumeText,
              applicationBrief,
              certifications: certs
            }),
            candidateProfile: profile,
            choiceFields: choiceSlice.map((q) => ({
              id: q.id,
              question: q.label,
              options: q.options,
              required: Boolean(q.required)
            })),
            textFields: textReady.map((q) => ({
              id: q.id,
              question: q.label,
              preferLonger: Boolean(q.multiline),
              required: Boolean(q.required)
            }))
          },
          null,
          2
        )
      }
    ]
  });

  const drafted = answersFromJson(result.content, [...choiceSlice, ...textReady]);
  const answers = [];
  for (const row of drafted) {
    const choiceQ = choiceSlice.find((q) => q.id === row.id);
    if (choiceQ) {
      const matched = pickClosestOption(row.answer, choiceQ.options || []);
      if (matched) answers.push({ id: row.id, answer: matched, kind: "choice" });
      continue;
    }
    const textQ = textReady.find((q) => q.id === row.id);
    if (textQ && bankAnswerFitsQuestion(textQ.label, row.answer)) {
      answers.push({ id: row.id, answer: row.answer, kind: "text" });
    }
  }

  return { answers, usage: result.usage };
}

/**
 * Humanized first-person summaries for repeating Work Experience form fields.
 * One short paragraph per role — not a bullet dump.
 */
export async function generateRoleSummaries({
  apiKey,
  model = DEFAULT_OPENAI_MODEL,
  complete = chatCompletion,
  jobs = [],
  jobMeta = {}
} = {}) {
  const list = (jobs || [])
    .map((job, index) => ({
      index: Number.isInteger(job?.index) ? job.index : index,
      company: String(job?.company || "").trim(),
      title: String(job?.title || "").trim(),
      dates: String(job?.dates || "").trim(),
      current: Boolean(job?.current),
      bullets: Array.isArray(job?.bullets) ? job.bullets.filter(Boolean).slice(0, 6) : [],
      existing: String(job?.summary || "").trim()
    }))
    .filter((job) => job.company || job.title);
  if (!list.length) return { summaries: [], usage: null };

  const result = await complete({
    apiKey,
    model,
    jsonMode: true,
    temperature: 0.55,
    maxTokens: 2200,
    messages: [
      {
        role: "system",
        content:
          "You write short human job-application role summaries. " +
          'Return ONLY JSON: {"summaries":[{"index":0,"summary":"..."}]}. ' +
          "Each summary is 2-4 sentences in first person, natural and specific, not a bullet list. " +
          "Use past tense for previous roles and present tense for the current role. " +
          "Ground every sentence in the provided bullets, tools, and employer. " +
          "Do not invent employers, titles, or technologies. Do not copy the job description. " +
          "Keep each summary under 700 characters."
      },
      {
        role: "user",
        content: JSON.stringify(
          {
            targetJobTitle: jobMeta.jobTitle || "",
            targetCompany: jobMeta.companyName || "",
            jobDescriptionExcerpt: String(jobMeta.jdText || "").trim().slice(0, 1800),
            roles: list.map((job) => ({
              index: job.index,
              company: job.company,
              title: job.title,
              dates: job.dates,
              current: job.current,
              bullets: job.bullets
            }))
          },
          null,
          2
        )
      }
    ]
  });

  const obj = parseJsonObject(result.content);
  const rows = Array.isArray(obj?.summaries) ? obj.summaries : [];
  const byIndex = new Map();
  for (const row of rows) {
    const index = Number(row?.index);
    const summary = String(row?.summary || "").trim();
    if (!Number.isInteger(index) || !summary) continue;
    byIndex.set(index, summary.slice(0, 900));
  }

  const summaries = list.map((job) => ({
    index: job.index,
    summary: byIndex.get(job.index) || job.existing
  }));

  return { summaries, usage: result.usage };
}

export const CUSTOM_QA_SYSTEM_PROMPT =
  "You answer one US job-application question for a real candidate. " +
  "Reply with ONLY the answer text — no preamble, no markdown, no quotes around the whole answer. " +
  "Keep it short: 1–3 sentences unless the question clearly needs a longer essay. " +
  "For yes/no use Title Case exactly: Yes or No. " +
  "Treat knownFacts and candidateProfile as ground truth. Prefer real roles, employers, tools, skills, and certifications from those fields and the resume excerpt. " +
  "Do not invent employers, degrees, visas, certifications, tools, metrics, or clearances that are not supported by knownFacts / candidateProfile / resume. " +
  "Certification questions: knownFacts.certifications (and candidateProfile.certifications) are authoritative. " +
  "If the asked credential is absent from that list, answer No (or omit naming it). Never invent a Salesforce or other certification. " +
  "If a fact is missing (especially work authorization, sponsorship, salary, or compliance), give a cautious brief answer based only on listed profile facts — do not fabricate. " +
  "When this conversation already includes a job description and resume/profile for one role, stay grounded in that same job — do not switch employers or invent a different posting.";

/**
 * Stable key for one job apply / batch row (profile + JD link or title/company).
 * Custom Q&A reuses one AI chat / OpenAI thread while this key stays the same.
 */
export function buildCustomQaJobKey(profileId = "", jobMeta = {}) {
  const id = String(profileId || "").trim() || "profile";
  const link = String(jobMeta.jdLink || jobMeta.jobLink || "")
    .trim()
    .toLowerCase()
    .replace(/\/+$/, "");
  if (link) return `${id}::${link}`;
  const company = String(jobMeta.companyName || jobMeta.company || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
  const title = String(jobMeta.jobTitle || jobMeta.title || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
  const jobPart = [company, title].filter(Boolean).join("|") || "no-job";
  return `${id}::${jobPart}`;
}

/**
 * Follow-up ask in an existing job chat.
 * Always re-attach a JD excerpt so answers stay grounded even when the long
 * resume/CL thread has pushed the original posting out of the model context.
 */
export function buildCustomQaFollowUpPrompt(question, jobMeta = {}) {
  const q = String(question || "").trim();
  const title = String(jobMeta.jobTitle || jobMeta.title || "").trim();
  const company = String(jobMeta.companyName || jobMeta.company || "").trim();
  const link = String(jobMeta.jdLink || jobMeta.jobLink || "").trim();
  const jd = String(jobMeta.jdText || "").trim().slice(0, 2800);
  const jobBits = [
    title && `Title: ${title}`,
    company && `Company: ${company}`,
    link && `Link: ${link}`
  ]
    .filter(Boolean)
    .join("\n");
  const jdBlock = jd
    ? `\n\nJOB DESCRIPTION (same role — ground the answer in this posting):\n${jd}`
    : "";
  const header = jobBits
    ? `Continue in this same conversation for this job application:\n${jobBits}${jdBlock}\n\n`
    : `Continue in this same conversation for the current job application.${jdBlock}\n\n`;
  return (
    header +
    `Use the job description above, plus resume/profile and prior answers already in this chat. ` +
    `Do not ask clarifying questions.\n\n` +
    `QUESTION:\n${q}\n\n` +
    `Reply with ONLY the answer text.`
  );
}

/** Drop zero-width characters ChatGPT inserts inside the "ChatGPT said" label. */
function stripInvisibleChars(text) {
  return String(text || "")
    // eslint-disable-next-line no-misleading-character-class -- strips zero-width / emoji code points on purpose
    .replace(/[\u200B\u200C\u200D\uFEFF\u2060]/g, "")
    .replace(/\u00A0/g, " ");
}

const SPEAKER_LABEL =
  /^(?:the\s+)?(?:chatgpt|claude|gpt(?:-\d+(?:\.\d+)?)?|assistant|you)\s+said\b\s*[:：\-–—.]?\s*/i;

/** Collapsed ChatGPT preview: "...Show more" or a leftover leading ellipsis. */
const SHOW_MORE_CHROME = /^(?:[.…]{2,}|…)\s*(?:show more|show less)?\s*/i;
const SHOW_MORE_WORDS = /^(?:show more|show less)\b\s*/i;
/** Claude message chrome: "just now" plus a one-line status such as "Drafting a …". */
const LEADING_TIME_CHROME =
  /^(?:just now|(?:a|\d+)\s+(?:second|minute|hour|day)s?\s+ago)(?=\s*(?:drafting|thinking|crafting|writing|preparing|searching|looking up|working|[A-Z]))/;
const ASSISTANT_STATUS_LINE =
  /^(?:drafting|thinking|crafting|writing|preparing|searching|looking up|working)\b[^.!?\n]{0,220}[.!?]?\s*/i;

function stripCustomQaWrappers(raw) {
  let t = stripInvisibleChars(raw).trim();
  if (!t) return "";
  t = t.replace(/^```(?:text|markdown|md)?\s*/i, "").replace(/```$/i, "").trim();
  let prev = "";
  while (t && t !== prev) {
    prev = t;
    t = t
      .replace(SPEAKER_LABEL, "")
      .replace(SHOW_MORE_CHROME, "")
      .replace(SHOW_MORE_WORDS, "")
      .replace(LEADING_TIME_CHROME, "")
      .replace(ASSISTANT_STATUS_LINE, "")
      .trim();
  }
  t = t.replace(/^(here(?:'s| is)|answer|response)\s*[:\-–]\s*/i, "").trim();
  if (
    (t.startsWith('"') && t.endsWith('"')) ||
    (t.startsWith("'") && t.endsWith("'"))
  ) {
    t = t.slice(1, -1).trim();
  }
  return t;
}

/**
 * Strip common LLM wrappers from a single-answer reply. Page source and a provider's
 * limit / outage notice are not answers → "".
 */
export function cleanCustomQaAnswer(raw) {
  const t = stripCustomQaWrappers(raw);
  if (!t || isPageScriptAnswer(t) || isAiServiceNoticeAnswer(t)) return "";
  return t.slice(0, 4000);
}

/**
 * The provider limit / outage notice the chat shows where the reply to `prompt` should be
 * ("You've reached our limit of messages per 24 hours. Please try again later."), else "".
 */
export function extractAiServiceNotice(raw, { prompt = "" } = {}) {
  let t = stripInvisibleChars(raw).trim();
  if (!t) return "";
  const promptTrim = String(prompt || "").trim();
  if (promptTrim.length >= 40) {
    const at = t.lastIndexOf(promptTrim);
    if (at >= 0) t = t.slice(at + promptTrim.length).trim();
  }
  for (const cut of ["Reply with ONLY the answer text.", "Show more", "Show less"]) {
    const idx = t.lastIndexOf(cut);
    if (idx >= 0) t = t.slice(idx + cut.length).trim();
  }
  t = stripCustomQaWrappers(t.replace(/ChatGPT can make mistakes[\s\S]*$/i, "")).replace(/\s+/g, " ").trim();
  return isAiServiceNoticeAnswer(t) ? t : "";
}

/** "Too many requests" / "sending messages too quickly": short-term, the rate-limit wait handles it. */
const AI_SHORT_TERM_LIMIT_RE = /^too many requests\b|\btoo (?:quickly|fast)\b/i;

/**
 * Build path (resume JSON / cover letter): the provider's message-limit notice the chat shows
 * where the reply to `prompt` should be, else "". An outage notice or a short-term "too many
 * requests" is not this limit, and a real reply (resume JSON, a letter) is never matched.
 */
export function extractAiMessageLimitNotice(raw, { prompt = "" } = {}) {
  const notice = extractAiServiceNotice(raw, { prompt });
  return notice && isAiMessageLimitText(notice) && !AI_SHORT_TERM_LIMIT_RE.test(notice) ? notice : "";
}

/**
 * Error for a build stopped by a message limit: `text` is the notice, the engine's whole reply
 * or its error text ("Codex error (HTTP 403): You've reached our limit…"). Null for anything
 * else. The message names a rate limit, so the batch keeps the row pending and counts the hit.
 */
export function aiMessageLimitError(providerLabel, text) {
  const raw = stripInvisibleChars(text).replace(/\s+/g, " ").trim();
  if (!isAiMessageLimitText(raw)) return null;
  const notice = raw
    .replace(/^(?:Codex|ChatGPT|Claude) (?:error \(HTTP \d+\)|request failed): /i, "")
    .replace(/^rate limit: /i, "");
  if (AI_SHORT_TERM_LIMIT_RE.test(notice)) return null;
  const err = new Error(
    `${String(providerLabel || "AI").trim() || "AI"} message limit (rate limit): "${notice.slice(0, 160)}"`
  );
  err.code = "ai_service_notice";
  err.messageLimit = true;
  return err;
}

/**
 * Pull the answer out of a ChatGPT turn that also contains the ask prompt
 * or an earlier resume JSON blob. A finished paragraph after the prompt is
 * the answer; the prompt itself is not.
 */
function compactQaText(text) {
  return stripInvisibleChars(text).replace(/\s+/g, " ").trim();
}

const QA_PROMPT_ECHO = /OUTPUT RULES|MASTER RESUME|Return PLAIN TEXT only|Do NOT return JSON|CONTEXT \(JSON\)/i;

/** Collapsed ask bubble ends in "Show more"; the reply is the text after that. */
function peelQaPromptEcho(text) {
  let t = String(text || "").trim();
  if (!t) return "";
  const cuts = ["Reply with ONLY the answer text.", "Show more", "Show less"];
  for (const cut of cuts) {
    const idx = t.lastIndexOf(cut);
    if (idx < 0) continue;
    const after = t.slice(idx + cut.length).trim();
    if (after.length >= 20 && !QA_PROMPT_ECHO.test(after)) return after;
  }
  return t;
}

export function extractFreshCustomQaAnswer(raw, { prompt = "", previous = "" } = {}) {
  let t = stripInvisibleChars(raw).trim();
  if (!t) return "";
  const promptTrim = String(prompt || "").trim();
  if (promptTrim.length >= 40) {
    const at = t.lastIndexOf(promptTrim);
    if (at >= 0) t = t.slice(at + promptTrim.length).trim();
    else {
      const marker = "Reply with ONLY the answer text.";
      const idx = t.lastIndexOf(marker);
      if (idx >= 0) t = t.slice(idx + marker.length).trim();
    }
  }
  t = peelQaPromptEcho(t);
  t = t
    .replace(/\bShow more\b/gi, " ")
    .replace(/ChatGPT can make mistakes[\s\S]*$/i, "")
    .replace(/Check important info\.?/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  t = cleanCustomQaAnswer(t);
  if (/^(yes|no)\.?$/i.test(t)) return t.replace(/\.$/, "");
  if (t.length < 20) return "";
  if (/"experience"\s*:/.test(t) && /"name"\s*:/.test(t)) return "";
  if (QA_PROMPT_ECHO.test(t)) return "";
  const answerCompact = compactQaText(t).replace(/(?:\s*[.…]{2,}|\s*…)+\s*$/g, "").trim();
  const promptCompact = compactQaText(promptTrim);
  // Collapsed user bubble ("This chat is for ONE job… Show more") is the ask, not the reply.
  // A real answer may repeat a resume sentence that also sits inside CONTEXT JSON — keep that.
  if (promptCompact.length >= 40 && answerCompact) {
    if (promptCompact.startsWith(answerCompact)) return "";
    if (
      answerCompact.length < 400 &&
      promptCompact.includes(answerCompact) &&
      /this chat is for one job application|keep using this same conversation|reply with only the answer text/i.test(
        answerCompact
      )
    ) {
      return "";
    }
  }
  const prevCompact = compactQaText(previous);
  if (prevCompact && answerCompact) {
    if (answerCompact === prevCompact) return "";
    if (
      answerCompact.length > 80 &&
      prevCompact.endsWith(answerCompact) &&
      answerCompact.length >= prevCompact.length * 0.8
    ) {
      return "";
    }
    // A new reply may quote a resume sentence that also sits in the prior turn.
    // Only the prior turn itself (equal, or nearly all of that snapshot) is stale.
  }
  return t;
}

export function buildCustomQaPayload({
  question,
  applicantInfo = {},
  jobMeta = {},
  resumeText = "",
  applicationBrief = null,
  skills = [],
  recentRoles = []
} = {}) {
  const profile = compactApplicantContext(applicantInfo);
  const certs = parseCertificationList(
    applicantInfo?.certifications?.length ? applicantInfo.certifications : profile.certifications
  );
  const skillList =
    normalizeSkillList(skills).length > 0
      ? normalizeSkillList(skills)
      : normalizeSkillList(applicantInfo.skills || profile.skills);
  const roles =
    normalizeRecentRoles(recentRoles).length > 0
      ? normalizeRecentRoles(recentRoles)
      : normalizeRecentRoles(applicantInfo.recentRoles || applicantInfo.workHistory || profile.recentRoles);

  if (certs.length) profile.certifications = certs;
  if (skillList.length) profile.skills = skillList;
  if (roles.length) profile.recentRoles = roles;

  const knownFacts = {
    certifications: certs,
    skills: skillList.slice(0, 24),
    recentRoles: roles,
    workAuthorized: profile.workAuthorized || "",
    needsSponsorship: profile.needsSponsorship || "",
    citizenship: profile.citizenship || "",
    yearsExperience: profile.yearsExperience || profile.relevantExperience || "",
    currentRole: [profile.currentJobTitle, profile.currentEmployer].filter(Boolean).join(" at "),
    location: [profile.city, profile.state, profile.country || profile.cityCountryOfResidence]
      .filter(Boolean)
      .join(", "),
    education: [profile.highestDegree, profile.fieldOfStudy, profile.schoolName].filter(Boolean).join(" · ")
  };

  return {
    ...buildAutofillContext({
      jobMeta,
      resumeText,
      applicationBrief,
      certifications: certs,
      skills: skillList,
      recentRoles: roles
    }),
    knownFacts,
    candidateProfile: profile,
    question: String(question || "").trim()
  };
}

/** Plain-text prompt for ChatGPT / Claude tab (subscription, no API cost). */
export function buildCustomQaAgentPrompt(opts = {}) {
  const payload = buildCustomQaPayload(opts);
  return (
    `${CUSTOM_QA_SYSTEM_PROMPT}\n\n` +
    `This chat is for ONE job application. Keep using this same conversation for follow-up screening questions.\n\n` +
    `CONTEXT (JSON):\n${JSON.stringify(payload, null, 2)}\n\n` +
    `QUESTION:\n${payload.question}\n\n` +
    `Reply with ONLY the answer text.`
  );
}

/**
 * One-shot profile-grounded answer via OpenAI or Anthropic Messages API.
 * Pass priorMessages (user/assistant turns for this job) to continue the same thread.
 * @returns {Promise<{ answer: string, usage: object|null, source?: string, messages?: object[] }>}
 */
export async function generateSingleProfileAnswer({
  apiKey,
  model = DEFAULT_OPENAI_MODEL,
  complete = chatCompletion,
  answerSource = "openai",
  question,
  applicantInfo,
  jobMeta = {},
  resumeText = "",
  applicationBrief = null,
  skills = [],
  recentRoles = [],
  priorMessages = null
}) {
  const q = String(question || "").trim();
  if (!q) return { answer: "", usage: null };

  // Prefer deterministic profile facts for certification yes/no / list questions.
  if (isCertificationQuestion(q)) {
    const factual = answerCertificationQuestion(q, applicantInfo?.certifications);
    if (factual) return { answer: factual, usage: null, source: "profile" };
  }

  const payload = buildCustomQaPayload({
    question: q,
    applicantInfo,
    jobMeta,
    resumeText,
    applicationBrief,
    skills,
    recentRoles
  });
  const certQ = isCertificationQuestion(q);
  const history = Array.isArray(priorMessages)
    ? priorMessages.filter((m) => m && (m.role === "user" || m.role === "assistant") && m.content)
    : [];
  const userContent =
    history.length > 0
      ? buildCustomQaFollowUpPrompt(q, jobMeta)
      : JSON.stringify(payload, null, 2);
  const messages = [
    { role: "system", content: CUSTOM_QA_SYSTEM_PROMPT },
    ...history.slice(-12),
    { role: "user", content: userContent }
  ];
  const result = await complete({
    apiKey,
    model,
    jsonMode: false,
    temperature: certQ ? 0.15 : 0.4,
    maxTokens: 700,
    messages
  });

  let answer = cleanCustomQaAnswer(result.content);
  if (answer && !bankAnswerFitsQuestion(q, answer)) {
    // Soft fail: still return; caller may choose to keep or discard.
  }
  const nextMessages = [
    ...history,
    { role: "user", content: userContent },
    { role: "assistant", content: answer || String(result.content || "").trim() }
  ].slice(-12);
  return {
    answer,
    usage: result.usage || null,
    source: answerSource || "openai",
    messages: nextMessages
  };
}
