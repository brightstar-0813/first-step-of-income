import { isCoverLetterTextQuestion } from "./cover-letter-source.js";
import {
  isPriorEmploymentQuestion,
  isSmsConsentQuestion,
  isStartDateQuestion,
  stateResidenceStates,
  workEligibilityKind
} from "./standard-answers.js";

/**
 * Heuristics for rejecting polluted Q&A bank entries and learn-mode captures.
 */

const JUNK_ANSWER_RE =
  /format paragraph|heading dropdown|we want to hear from you|choose file|drag and drop|drop your resume|upload file|upload your resume|autofill from resume|parsing your resume|select type or paste your resume|remove file|bold|italic|underline|bullet list|numbered list|align left|align center|align right|insert link|insert image|undo|redo|strikethrough|subscript|superscript|clear formatting|paragraph style|font size|font family/i;

const JUNK_QUESTION_RE =
  /^(first name|last name|legal first name|legal last name|email|e mail|phone|mobile phone|name)\*?$/i;

const JUNK_QUESTION_CONTAINS_RE =
  /upload your resume|autofill from resume|drop your resume|choose file|drag and drop|upload file|select type or paste your resume|add resume|paste your resume here|format paragraph|heading dropdown|find any email|paste any linkedin profile url|embed content from social networks|parsing your resume|autofill completed|remove file|resume here to autofill/i;

/** Section blurbs / EEO disclaimers mistaken for fillable questions. */
const INSTRUCTIONAL_FIELD_LABEL_RE =
  /\b(we invite (you|applicants)|invite applicants to share|demographic background|voluntary (self[- ]?identification|survey)|equal employment opportunity|eeo statement|responses may be used|used to identify areas of improvement|choose not to (self[- ]?)?identify|prefer not to (self[- ]?)?identify|this information will not|will not affect (your|the) (application|candidacy))\b/i;

/** Meta / analytics / fingerprint param names that leak into field inventories. */
const TRACKING_NOISE_LABEL_RE =
  /^(id|ev|dl|rl|if|ts|iw|sw|sh|ec|fbp|ler|cdl|aems|uid|uuid|sid|cid|gid|pid|tid|rid)$/i;

const TRACKING_NOISE_CONTAINS_RE =
  /\b(udff|audff|ncudff|cudff|buttonfeatures|formfeatures|pagefeatures|buttontext|pixel|fbclid|gclid|fbp|fbc)\b/i;

const YES_NO_QUESTION_RE =
  /\b(yes or no|yes\/no|do you|are you|have you|will you|can you|did you|is this|agree|consent|authorized|eligible|willing)\b/i;

const PHONE_ANSWER_RE = /^[\d\s().+-]{7,20}$/;

/** Identity / PII / secrets — never store in the exportable Q&A bank. */
const SENSITIVE_PROFILE_QUESTION_RE =
  /\b(password|otp|captcha|ssn|social security|credit card|card number|cvv|routing|account number|search|first name|last name|full name|middle name|legal name|email|e-mail|phone|mobile|telephone|address|street|city|state|province|zip|postal|country|linkedin|github|portfolio|website|date of birth|dob|birthday|salary|compensation|desired pay|expected pay|disability|veteran|military|\brace\b|ethnic|gender|\bsex\b|hispanic|latino|felony|conviction|criminal)\b/i;

/** Strip char counters / required markers that ATS UIs glue onto labels. */
export function cleanAutofillLabelText(text) {
  return String(text || "")
    .replace(/\b\d+\s*\/\s*\d{2,5}\b/g, " ")
    .replace(/\bcharacters?\s*(remaining|left)?\b/gi, " ")
    .replace(/^\s*[\u2022*·•]+\s*/, "")
    .replace(/\s*\*\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Radio/checkbox option chrome mistaken for the question. */
export function isBareChoiceOptionLabel(label) {
  return /^(yes|no|y|n|true|false|agree|disagree|i agree|i do not agree)$/i.test(
    cleanAutofillLabelText(label)
  );
}

/** Tracking / pixel / fingerprint field names (not real application questions). */
export function isTrackingNoiseLabel(label) {
  const raw = cleanAutofillLabelText(label);
  if (!raw) return true;
  if (TRACKING_NOISE_LABEL_RE.test(raw)) return true;
  if (TRACKING_NOISE_CONTAINS_RE.test(raw)) return true;
  if (/^cd\s+\w+/i.test(raw) && raw.length < 48) return true;
  // Short tracker tokens only ("ev", "dl", "audff zp"). Multi-word labels such as
  // "First Name" / "Zip Code" are real fields (same rule as content/autofill.js).
  if (!/[?]/.test(raw) && raw.length <= 12) {
    const words = raw.split(/\s+/).filter(Boolean);
    const crumbs = words.length > 1 && words.every((word) => word.length <= 3);
    const token = words.length === 1 && words[0].length <= 5;
    if ((crumbs || token) && !/^(dob|ssn|url|zip|city|name|email|phone|race|sex)$/i.test(raw)) return true;
  }
  return false;
}

/** Rate / wage wording that SENSITIVE_PROFILE_QUESTION_RE misses (AI invented "$40/hour"). */
const PAY_RATE_QUESTION_RE =
  /\b(wage|wages|(hourly|pay|bill|billing|expected|desired|target|contract|asking)\s+rate|rate\s+(expectation|requirement)s?|per hour)\b/i;

/** @param {string} label */
export function isSensitiveProfileQuestion(label) {
  const l = String(label || "").trim();
  return SENSITIVE_PROFILE_QUESTION_RE.test(l) || PAY_RATE_QUESTION_RE.test(l);
}

/**
 * Identity / contact / profile-mapped questions must use exact applicantInfo only —
 * never Codex, AI tab, OpenAI leftovers, or Q&A-bank fiction.
 * Applies to Dice, Greenhouse, panel, and any future auto-apply board.
 */
export function shouldExcludeFromAiAndBank(label, options = []) {
  return (
    isSensitiveProfileQuestion(label) ||
    hasEeoChoiceOptions(options) ||
    // A cover letter is this row's own letter only (cover-letter-source.js), never bank / AI.
    isCoverLetterTextQuestion({ label, options: Array.isArray(options) ? options : [] }) ||
    // Sponsorship / work authorization / working from within the US: profile value only.
    Boolean(workEligibilityKind(label)) ||
    // "How many core values do we have?": a quiz about the employer, never AI / bank fiction.
    isCompanyCultureQuizQuestion(label) ||
    // "I have not used AI tools for this application": only the person can say that, never AI / bank.
    isAiUseStatement(label) ||
    // Twitter / GitHub / website / referral text fields: profile value or empty, never free
    // text. Choice questions ("Were you referred by an employee?") keep their normal path.
    (!(Array.isArray(options) && options.length) && isUrlSocialOrReferralQuestion(label))
  );
}

/**
 * Statements and questions about AI in the hiring process itself ("I have not, and I will not, use
 * AI tools during the application and interview process", 2026-12-25). This form is filled with
 * the help of AI, so a "Yes, I agree" from AI or the bank could be untrue: the person answers.
 * Questions about AI experience ("How have you used AI tools at work?") are not meant.
 */
export function isAiUseStatement(label) {
  const t = cleanAutofillLabelText(String(label || "")).toLowerCase();
  if (!/\b(a\.?i\.?|artificial intelligence|chat ?gpt|llms?|language models?)(?![a-z])/.test(t)) return false;
  if (!/\b(us(e|es|ed|ing)|usage|assist(ed|ance)?|help|generated?|written|rely|relied)\b/.test(t)) return false;
  return /\b(application (and|or|process|form|materials?|questions?)|(this|your|my|job) application|applying|interview(s|ing)?|hiring process|recruit(ing|ment)( process)?|candidacy|cover letter|(these|your|my) (answers?|responses?|resume)|own (words|work))\b/.test(t);
}

/**
 * Quiz questions about the employer's own culture ("How many core values do we have?", "Which
 * of our values resonates most with you?", 2026-12-04). The answer is a fact about the company
 * the bot cannot check, so AI and the bank never answer them; the field stays empty.
 * "Why our mission?" stays a motivation question.
 */
export function isCompanyCultureQuizQuestion(label) {
  const t = cleanAutofillLabelText(String(label || "")).toLowerCase().replace(/[‘’`]/g, "'");
  if (!t) return false;
  if (/\b(our|company|company's|core|corporate|cultural)\s+(core\s+)?(values|principles|tenets)\b/.test(t)) return true;
  if (/\bhow many\b[^?.]{0,30}\b(values|principles|tenets|pillars)\b/.test(t)) return true;
  return /\b(leadership principles|culture code|which of (our|the company's|these) (values|principles))\b/.test(t);
}

/**
 * URL / social / referral fields (Lever 2026-12-04: AI text in "Twitter URL", a resume bullet in
 * a referral box, "Job Board" in "Referral Name or URL"). Profile links fill them by key; nothing
 * else ever goes in, never AI or bank free text.
 */
export function isUrlSocialOrReferralQuestion(label) {
  const t = cleanAutofillLabelText(String(label || "")).toLowerCase();
  if (!t || t.length > 160) return false;
  if (
    /\b(twitter|facebook|instagram|github|gitlab|linkedin|dribbble|behance|stack ?overflow|portfolio|personal (website|site|blog)|website|web ?site|homepage|social media|social profile)\b/.test(t) ||
    /(^|\s)x(\.com)?( profile| handle| url)\b/.test(t)
  ) {
    return true;
  }
  if (/\b(url|urls|link|links)\b/.test(t) && !/\b(why|describe|explain|tell us)\b/.test(t)) return true;
  return /\b(referr(al|ed|er|ing)|refer(red)? by|who referred)\b/.test(t);
}

/**
 * "Years of software/data engineering experience", "How many years of Salesforce experience
 * do you have?", "Total years of relevant experience" — years-of-X is a backbone fact
 * (control rule 5): profile / Q&A bank only, never AI (#130 got an inferred "9").
 */
export function isYearsOfExperienceQuestion(label) {
  const t = cleanAutofillLabelText(String(label || "")).toLowerCase();
  if (!t) return false;
  if (/\byears? (old|of age)\b|\bage\b|\bover 18\b|\b18 years\b/.test(t)) return false;
  if (/\b(how many|number of|total|#)\s*(of\s+)?(years|yrs)\b/.test(t)) return true;
  if (/\b(years|yrs)\b[^?.]{0,80}\b(experience|exp|worked|working|hands[\s-]?on|professional(ly)?|using|in the field)\b/.test(t)) {
    return true;
  }
  return /\bexperience\b[^?.]{0,40}\b(in|\()\s*(years|yrs)\b/.test(t);
}

/** Answer sources that came from a model (Codex, ChatGPT/Claude tab, OpenAI, …). */
export function isAiAnswerSource(source) {
  return /^(ai|codex|chatgpt|claude|openai|openai-api|anthropic|llm|gpt|ai[-_ ]?tab)\b/i.test(
    String(source || "").trim()
  );
}

const MOTIVATION_QUESTION_RES = [
  /\bwhat (drew|draws|attracted|attracts|brought|brings|interests|interested|excites|excited|appeals to|motivates|motivated|inspired|inspires|led) you\b/,
  /\bwhy (are|were|do|did|would|have) you\b[^?.]{0,40}\b(interested in|appl(y|ying|ied)|want (to (work|join|be)|this|the)|like to (work|join)|joining|excited (about|to|by)|choos(e|ing)|chose)\b/,
  /\bwhy you\b[^?.]{0,40}\b(want to (work|join)|are interested|would like to (work|join)|applied|are applying)\b/,
  /\bwhy (this|our|the) (company|role|position|job|team|organi[sz]ation|opportunity|firm)\b/,
  /\b(role|position|company|job|opportunity|team)\b[^?.]{0,30}\b(interests|excites|appeals to|attracts) you\b/,
  /\byour interest in\b/,
  /\byour motivation (for|to|behind)\b/
];

/**
 * Open "why this company / what drew you here / why are you interested" questions. The answer
 * is about one employer and one job, so it never comes from a look-alike Q&A-bank row, a model
 * answer written for another job, a profile-extras key or a work-history summary: the AI
 * custom-answer step writes it for this job, or the field stays empty and the row pauses as
 * "required field unanswered". (A hosted-apply "What drew you to <company> and this role?" box
 * once got a block of resume text, 2026-12-01.)
 */
export function isMotivationQuestion(label) {
  const t = cleanAutofillLabelText(String(label || ""))
    .toLowerCase()
    .replace(/[‘’`]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return false;
  // "Why Acme?" / "Why us?"
  if (/^why( [a-z0-9&.'-]+){1,2}\s*\?$/.test(t)) return true;
  return MOTIVATION_QUESTION_RES.some((re) => re.test(t));
}

function motivationQuestionKey(text) {
  return cleanAutofillLabelText(String(text || ""))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * A Q&A-bank row may answer a motivation question only when it is that very question (same
 * words — so the same employer when the question names one) and a person wrote the answer.
 * Model answers were written for one job and are asked again for the next one.
 * @param {string} questionLabel question on the form
 * @param {{ question?: string, source?: string } | null} record bank row
 */
export function motivationBankRowAllowed(questionLabel, record) {
  if (!record || isAiAnswerSource(record.source)) return false;
  const want = motivationQuestionKey(questionLabel);
  return Boolean(want) && want === motivationQuestionKey(record.question);
}

/**
 * AI-only gate: everything shouldExcludeFromAiAndBank keeps off AI, plus years-of-experience
 * questions (the Q&A bank may still answer those from a user/profile record).
 */
export function shouldExcludeFromAi(label, options = []) {
  return (
    shouldExcludeFromAiAndBank(label, options) ||
    isYearsOfExperienceQuestion(label) ||
    // Standard answer No (worked for this company / its affiliates before) — never a model's Yes.
    isPriorEmploymentQuestion(label) ||
    // SMS / text opt-in: the person's smsConsent field only — never a model's Yes.
    isSmsConsentQuestion(label) ||
    // Start date: standard "immediately" (today / the ASAP option) — never a model's "To Be Confirmed".
    isStartDateQuestion(label) ||
    // "Do you reside in <state>?": the profile's state decides, never a model.
    stateResidenceStates(label).length > 0
  );
}

/** Option texts that only appear on EEO / self-ID questions (gender, race, veteran, disability). */
const EEO_OPTION_RE =
  /^(male|female|man|woman|man\s*\/\s*male|woman\s*\/\s*female|male\s*\/\s*man|female\s*\/\s*woman|non[\s-]?binary|cisgender (man|woman))$|\b(african american|pacific islander|alaska native|two or more races|hispanic or latino|protected veteran|have a disability|self[\s-]?identify)\b/i;

/**
 * EEO radios whose label lost its "Gender" / "Race" wording (Breezy 2026-11-29: AI/bank
 * proposed "Female" / "I don't wish to answer"). The options give them away; keep them
 * on the profile path (exact value or ask), never AI or bank.
 * @param {unknown} options
 */
export function hasEeoChoiceOptions(options) {
  if (!Array.isArray(options)) return false;
  return options.some((o) => {
    const text = typeof o === "string" ? o : o?.label ?? o?.text ?? o?.value ?? "";
    return EEO_OPTION_RE.test(cleanAutofillLabelText(String(text || "")));
  });
}

/** Decline-type wording ("Decline to self-identify", "Prefer not to say", "I don't wish to answer"). */
const EEO_DECLINE_ANSWER_RE =
  /\b(decline[ds]?|declining|prefer not|rather not|not wish|don'?t wish|do not want|don'?t want|choose not|chose not|elect not|opt out|not to (answer|disclose|say|self[\s-]?identify|identify|provide|specify|state)|not disclose|not specified|undisclosed|wish not)\b/i;

const EEO_CONTEXT_RE =
  /\b(self[\s-]?identif\w*|self[\s-]?id|voluntary|eeoc?|demographic\w*|pronouns?|gender|sex|race|racial|ethnicit\w*|hispanic|latin[oax]|veteran\w*|disabilit\w*|disabled)\b/i;

/**
 * True when an AI / bank answer would DECLINE a self-ID (EEO) question. EEO answers are the
 * person's real values only (control rule 5): such answers are dropped and the field stays
 * for the profile path or the user.
 * @param {string} label
 * @param {unknown[]} options
 * @param {string} answer
 */
export function isEeoDeclineAnswer(label, options = [], answer = "") {
  const a = cleanAutofillLabelText(String(answer || ""));
  if (!a || !EEO_DECLINE_ANSWER_RE.test(a)) return false;
  // The one allowed decline (user rule): sexual orientation / LGBTQ+ questions.
  if (/\b(sexual orientation|lgbt\w*|queer)\b/i.test(String(label || ""))) return false;
  if (EEO_CONTEXT_RE.test(a) || EEO_CONTEXT_RE.test(String(label || ""))) return true;
  return hasEeoChoiceOptions(options);
}

/**
 * Remove ChatGPT "canvas"/document wrappers and chat chrome from an AI answer before it is
 * typed into a form, e.g. `<WritingBlock id="5332" variant="document">Dear …</WritingBlock>`.
 */
export function stripAiMarkup(text) {
  let s = String(text || "");
  s = s.replace(/<\/?\s*(WritingBlock|Document|Canvas|textdoc|artifact)\b[^>]*>/gi, "");
  s = s.replace(/【[^】]*】/g, ""); // citation marks
  s = s.replace(/```[a-z]*\s*/gi, "").replace(/```/g, "");
  return s.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

// ---- Q&A bank gate (what may be saved / kept) ------------------------------------------
// Built from real junk found in the banks on 2026-11-15.

/** Empty dropdown / unanswered placeholders. */
const PLACEHOLDER_ANSWER_RE =
  /^(?:-+|—+|-+\s*no answer\s*-+|no answer|not answered|select(?: one| an option| an item| a value)?\.{0,3}|please select\.{0,3}|choose(?: one| an option)?\.{0,3}|none selected|open dropdown.*)$/i;

/** Page buttons / nav text captured as an "answer". */
const UI_TEXT_ANSWER_RE =
  /^(?:save(?: job)?|saved|create (?:job )?alert|apply(?: now)?|easy apply|quick apply|submit|next|back|continue|cancel|close|ok|learn more|view (?:all )?jobs?|share|report|sign in|sign up|log in)$/i;

/** Tracking / meta / script names captured as a "question". */
const NOISE_QUESTION_RE =
  /^(?:expv\d*\s*\d+|pmd\b|og[:\s]|twitter\b|fb[:\s]|meta\b|no section \d+ question \d+)|\b(?:navigator|nodetype|vendor search handler|leave this page|data-[a-z-]+)\b|=>|&&|\|\||function\s*\(/i;

/** Cookie banners, consent, generic widget chrome — never reusable answers. */
const CONSENT_WIDGET_QUESTION_RE =
  /\b(?:cookies?|cookie settings|targeting|strictly necessary|i agree|terms(?: of (?:use|service))?|privacy polic(?:y|ies)|consent to|permission to text)\b|^(?:checkbox label|switch label(?: label)?|toggle|radio|label|field|input|text|textbox)$/i;

/** Job-board "report this job" options (Jobgether) captured as questions. */
const REPORT_JOB_OPTION_RE =
  /\b(?:fake job|offer is expired|is an advertisement|offensive|discriminatory|it is inaccurate|not fully remote|remote location is not correct|don'?t show this again)\b/i;

/** Repeating employment-history fields: the first employer's value is wrong for the next one. */
const HISTORY_SECTION_QUESTION_RE =
  /^(?:company name|employer(?: name)?|position|job title|title|responsibilities|duties|start date|end date|from|to|reason for leaving|currently working here|supervisor|company (?:website|phone(?: number)?))\b/i;

function normForCompare(s) {
  return String(s || "").toLowerCase().replace(/\(required\)|\*/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
}

/**
 * May this question/answer pair be stored in (or kept in) the Q&A bank?
 * Central gate used by qa-store saveQa for every source (scraped, user, codex, AI).
 */
export function isBankableQa(question, answer) {
  const q = cleanAutofillLabelText(question);
  const a = String(answer || "").trim();
  if (!q || !a) return false;
  if (isJunkQuestionLabel(q) || isSensitiveProfileQuestion(q) || isTrackingNoiseLabel(q)) return false;
  // Job-specific: a banked letter names another employer (#92 Marlabs got Yoga Alliance's).
  if (isCoverLetterTextQuestion(q)) return false;
  if (isJunkAutofillAnswer(a, { questionLabel: q })) return false;
  if (NOISE_QUESTION_RE.test(q) || CONSENT_WIDGET_QUESTION_RE.test(q)) return false;
  if (REPORT_JOB_OPTION_RE.test(q) || REPORT_JOB_OPTION_RE.test(a)) return false;
  if (HISTORY_SECTION_QUESTION_RE.test(q)) return false;
  if (PLACEHOLDER_ANSWER_RE.test(a) || UI_TEXT_ANSWER_RE.test(a)) return false;
  if (/<\/?[a-z][^>]*>/i.test(a)) return false; // markup (e.g. <WritingBlock>)
  if (/^[a-z]{1,3}\d$/i.test(a)) return false; // cryptic tokens like "ah0", "bc1"
  if (normForCompare(q) === normForCompare(a)) return false; // option label echoed as answer
  if (EXTRA_NOISE_QUESTION_RE.test(q) || GLUED_SENSITIVE_RE.test(q)) return false;
  if (BROKEN_ANSWER_RE.test(a)) return false;
  if (/^https?:\/\//i.test(a)) return false; // links are profile data or page chrome
  // "Please specify" / "If other, please specify" have no context of their own — never reuse.
  if (/^(?:if (?:other|yes|no)[,.]?\s*)?(?:please )?(?:specify|explain|describe|other)\.?$/i.test(q)) return false;
  // Yes/No answer to an open "which / what / list" question = mis-filled control.
  if (/^(?:yes|no)$/i.test(a) && /^(?:which|what|list|name|describe)\b/i.test(q)) return false;
  // Pure numbers for non-numeric questions = dropdown option ids ("United States → 1").
  if (/^\d+$/.test(a) && !/\b(how many|years?|number|count|gpa|percent|%|rate|age|hours?)\b/i.test(q)) return false;
  // Answer that starts with the question text (label + option list glued together).
  if (normForCompare(a).startsWith(normForCompare(q)) && normForCompare(q).length > 6) return false;
  return true;
}

/** More page chrome / parser garbage / volatile fields seen in the banks. */
const EXTRA_NOISE_QUESTION_RE =
  /\b(?:\d+ results? (?:are|is) available|select (?:resume|file)|upload|link to this job|don['’]?t show this again|section \d+ question \d+|login|username|user name|person ?profile|gdpr|leg\.?\s*interest|consent|acknowledge note|county|date available|available to start|availability date)\b|\bv=[\w-]{8,}|(?:company|school|summary|field of study|degree|title) start date$/i;

/** Sensitive words glued to option text ("GenderDecline to answerFemaleMale"). */
const GLUED_SENSITIVE_RE = /gender|ethnic|veteran|disabilit|hispanic|latin[oa]/i;

/** Broken / empty-looking answers. */
const BROKEN_ANSWER_RE = /^\?|undefined|\bnull\b|^\[object |^NaN$/i;

/** ChatGPT/Codex page source mistaken for an application answer. */
export function isPageScriptAnswer(text) {
  const t = String(text || "").trim();
  if (!t) return false;
  if (/oai-epic-native-launch|sessionStorage\s*\.\s*(get|set)Item|localStorage\s*\.\s*(get|set)Item/i.test(t)) {
    return true;
  }
  if (/^\s*(?:\(\)\s*=>|function\s*\(|const\s+\w+\s*=|let\s+\w+\s*=|var\s+\w+\s*=)/.test(t) && /[{};]/.test(t)) {
    return true;
  }
  return false;
}

/** "You've reached our limit of messages per 24 hours." and its relatives (ChatGPT, Codex, Claude). */
const AI_MESSAGE_LIMIT_RE =
  /^you(?:['’]ve| have)? (?:reached|hit|exceeded) (?:our|your|the|a)\b[^.!?]{0,80}\b(?:limit|cap|quota)\b|\blimit of messages\b|^(?:message|usage|rate) (?:limit|cap) (?:reached|exceeded)\b|^you(?:['’]re| are) out of (?:free )?messages\b|^you(?:['’]re| are) (?:sending|making) (?:messages|requests) too (?:quickly|fast)\b|^too many requests\b/i;

/** Generic provider error bubbles; only counted on a short text that also asks to retry. */
const AI_ERROR_START_RE =
  /^(?:something went wrong|an error occurred|there was an error (?:generating|processing)|network error|request timed out|unable to (?:load|generate)|(?:chatgpt|claude|codex) is (?:at|over) capacity|we(?:['’]re| are) experiencing (?:exceptionally )?high demand)\b/i;

const AI_RETRY_HINT_RE = /\b(?:try again|retry|regenerate|refresh|reload|help\.openai\.com|come back later)\b/i;

/**
 * Message-limit wording of an AI provider, also behind an error prefix
 * ("Codex error (HTTP 429): You've reached…", "Codex request failed: Too many requests").
 */
export function isAiMessageLimitText(text) {
  let rest = String(text || "").replace(/\s+/g, " ").trim();
  if (!rest || rest.length > 400) return false;
  for (let i = 0; i < 3; i += 1) {
    if (AI_MESSAGE_LIMIT_RE.test(rest)) return true;
    const colon = rest.indexOf(": ");
    if (colon <= 0 || colon > 40) return false;
    rest = rest.slice(colon + 2).trim();
  }
  return false;
}

/**
 * An AI provider's limit / outage notice read from the chat where the reply should be
 * (12-01: "You've reached our limit of messages per 24 hours. Please try again later." was
 * filled into two form fields and saved to the bank). Short texts only, and the patterns are
 * anchored at the start, so a real answer that talks about limits (governor limits) is kept.
 */
export function isAiServiceNoticeAnswer(text) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (!t || t.length > 400) return false;
  if (AI_MESSAGE_LIMIT_RE.test(t)) return true;
  if (t.length > 200) return false;
  if (AI_ERROR_START_RE.test(t) && (AI_RETRY_HINT_RE.test(t) || t.length <= 80)) return true;
  // "Our systems are a bit busy at the moment, please try again later." — not a first-person answer.
  if (t.length > 160 || /\b(?:I|I['’](?:ve|m|d|ll)|[Mm]y|me)\b/.test(t)) return false;
  return /\bplease try again (?:later|in (?:a few|\d+) (?:minutes?|hours?))\.?$/i.test(t);
}

/** @param {string} text */
export function isJunkAutofillAnswer(text, { questionLabel = "" } = {}) {
  const t = String(text || "").trim();
  if (!t) return true;
  if (isPageScriptAnswer(t)) return true;
  if (isAiServiceNoticeAnswer(t)) return true;
  if (/^continue in this same conversation\b/i.test(t)) return true;
  if (JUNK_ANSWER_RE.test(t)) return true;
  // "To Be Confirmed" / "Not provided" / "TBD": a stand-in, never a real answer (Paylocity 12-04).
  if (isPlaceholderAnswerText(t)) return true;
  const q = String(questionLabel || "").trim();
  if (q && YES_NO_QUESTION_RE.test(q) && t.length > 500) return true;
  if (q && !/\b(phone|mobile|cell|telephone|contact number)\b/i.test(q) && PHONE_ANSWER_RE.test(t)) {
    return true;
  }
  // An education entry ("Bachelor of Science in ...") is no answer to a yes/no or years
  // screener (Indeed 12-04 routed education history into screener textareas).
  if (q && isEducationEntryText(t) && (YES_NO_QUESTION_RE.test(q) || isYearsCountQuestion(q) || isYearsOfExperienceQuestion(q))) {
    return true;
  }
  // "How many years ...": a count (or a range / "None") or nothing (Lever 12-04).
  if (q && isYearsCountQuestion(q) && !isYearsCountAnswer(t)) return true;
  // A bare "Skills" tag input takes short skill tokens, never a sentence (Paylocity 12-04).
  if (q && isSkillsTagQuestion(q) && !isSkillTokenList(t)) return true;
  return false;
}

/**
 * Stand-in text a model leaves when it has no value ("To Be Confirmed", "Not provided", "TBD",
 * "[Your answer]"). Writing it into a form is worse than leaving the field empty.
 * "N/A" stays allowed (a real answer to "if yes, please explain").
 */
export function isPlaceholderAnswerText(text) {
  const t = String(text || "")
    .trim()
    .replace(/[.!]+$/, "")
    .trim();
  if (!t) return false;
  if (/^\[[^\]]{1,60}\]$/.test(t) || /^<[^>]{1,60}>$/.test(t) || /^\{\{?[^}]{1,60}\}?\}$/.test(t)) return true;
  return /^(to be (confirmed|determined|decided|provided|advised|discussed|announced)|tbd|tbc|tba|not (provided|specified|available|known|given)|unknown|placeholder|insert [a-z ]{1,30}|your (answer|response) here|enter [a-z ]{1,30} here|x{3,}|lorem ipsum.*)$/i.test(
    t
  );
}

/** "Bachelor of Science in Computer Science, Some University" style education entries. */
export function isEducationEntryText(text) {
  const t = String(text || "").trim();
  if (!t || t.length > 300) return false;
  return /^(associate'?s?|bachelor'?s?|master'?s?|doctorate|doctor of|ph\.?\s?d\.?|b\.?\s?(s|a|sc|e|tech)\.?|m\.?\s?(s|a|sc|e|ba|tech)\.?|mba|diploma|certificate|high school|ged)(\s|,|$)[^?]{0,60}\b(of|in|degree|diploma|university|college|school)\b/i.test(
    t
  );
}

/** "How many years ..." / "Number of years ..." — the field wants a count. */
export function isYearsCountQuestion(label) {
  const t = cleanAutofillLabelText(String(label || "")).toLowerCase();
  if (!t) return false;
  if (/\byears? (old|of age)\b|\bover 18\b/.test(t)) return false;
  return /\b(how many|number of|total|#)\s*(of\s+)?(years|yrs)\b/.test(t);
}

/** A count answer: "5", "5+", "3-5 years", "10 yrs", "None", "Less than 1 year". */
export function isYearsCountAnswer(text) {
  const t = String(text || "").trim();
  if (!t || t.length > 30) return false;
  if (/^(none|zero|no experience|n\/a|0)$/i.test(t)) return true;
  const num = "(\\d+(\\.\\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty)";
  const re = new RegExp(
    `^((less|more|fewer) than |over |under |about |approximately |at least |~)?${num}\\+?(\\s*(-|to|–)\\s*${num}\\+?)?(\\s*(years?|yrs?)\\+?)?(\\s+of\\s+[a-z ]{1,24})?(\\s*(or more|plus))?$`,
    "i"
  );
  return re.test(t);
}

/** A bare "Skills" / "Key skills" field (Paylocity tag input), not a question about skills. */
export function isSkillsTagQuestion(label) {
  const t = cleanAutofillLabelText(String(label || ""))
    .replace(/[*:]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  return /^(add |your |key |top |technical |relevant |professional |core )?skills?( \(.{0,40}\))?$/.test(t);
}

/** Comma / semicolon separated short skill tokens ("Java, Python, AWS"). */
export function isSkillTokenList(text) {
  const t = String(text || "").trim();
  if (!t || t.length > 300 || /[\n\r]/.test(t)) return false;
  if (/[.!?]\s+\S/.test(t) || /[.!?]$/.test(t)) return false;
  const parts = t.split(/\s*[,;|]\s*/).filter(Boolean);
  return parts.length > 0 && parts.every((p) => p.length <= 40 && p.split(/\s+/).length <= 4);
}

/** Placeholder / search-chrome mistaken for the real field label. */
export function isPlaceholderFieldLabel(label) {
  const raw = cleanAutofillLabelText(label);
  if (!raw) return true;
  if (/^(search|select\.\.\.?|please select|choose|filter)$/i.test(raw)) return true;
  return /^(type here|type your response|enter text|write here|your answer)\b/i.test(raw);
}

/** Widget ids / CSS tokens scraped as if they were the question. */
export function isDomChromeQuestionLabel(label) {
  const raw = cleanAutofillLabelText(label);
  if (!raw) return true;
  if (isPlaceholderFieldLabel(raw)) return true;
  if (/\bfield\d+\b/i.test(raw) && /[a-f0-9]{8}/i.test(raw)) return true;
  if (/\b[a-f0-9]{8}\s+[a-f0-9]{4}\s+[a-f0-9]{4}\s+[a-f0-9]{4}\s+[a-f0-9]{8,12}\b/i.test(raw)) {
    return true;
  }
  if (
    /\b[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\b/i.test(raw) &&
    raw.length < 96
  ) {
    return true;
  }
  return false;
}

/** Survey intros and policy blurbs — not answerable fields. */
export function isInstructionalFieldLabel(label) {
  const raw = cleanAutofillLabelText(label);
  if (!raw) return true;
  if (INSTRUCTIONAL_FIELD_LABEL_RE.test(raw)) return true;
  // Long paragraph without a question mark and without a short field-name shape.
  if (raw.length > 140 && !/[?]/.test(raw) && !/^(gender|race|ethnicity|veteran|disability)\b/i.test(raw)) {
    if (/\b(applicant|hiring|survey|demographic|voluntary|opportunity)\b/i.test(raw)) return true;
  }
  return false;
}

/** @param {string} label */
export function isJunkQuestionLabel(label) {
  const raw = cleanAutofillLabelText(label);
  if (!raw || raw.length < 3) return true;
  if (isBareChoiceOptionLabel(raw)) return true;
  if (isTrackingNoiseLabel(raw)) return true;
  if (isPlaceholderFieldLabel(raw) || isDomChromeQuestionLabel(raw)) return true;
  if (isInstructionalFieldLabel(raw)) return true;
  const compact = raw.replace(/\s+/g, " ");
  if (JUNK_QUESTION_RE.test(compact)) return true;
  if (JUNK_QUESTION_CONTAINS_RE.test(compact)) return true;
  if (compact.length > 280 && /upload|resume|autofill|parsing|drop your/i.test(compact)) return true;
  // Script text, inbox chrome, and doubled widget labels are not application questions.
  if (/[{}<>]|https?:|\/mail\/|\.html\b|\.assign\(|function\s*\(/i.test(compact)) return true;
  if (/select a conversation|buy microsoft 365|olkerror/i.test(compact)) return true;
  if (/([A-Za-z]{4,})\1/.test(compact.replace(/\s+/g, ""))) return true;
  return false;
}

/** @param {object} record */
export function isJunkQaRecord(record) {
  if (!record) return true;
  return (
    isJunkQuestionLabel(record.question) ||
    isJunkAutofillAnswer(record.answer, { questionLabel: record.question })
  );
}

/** @param {string} answer */
export function normalizeChoiceAnswerValue(answer) {
  const t = String(answer || "").trim().toLowerCase();
  if (!t) return "";
  if (["y", "yes", "true", "1", "agree", "i agree", "accepted", "accept"].includes(t)) return "Yes";
  if (["n", "no", "false", "0", "decline", "disagree", "i do not agree"].includes(t)) return "No";
  return String(answer || "").trim();
}
