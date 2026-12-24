/**
 * User-approved standard answers (2026-11-15) for questions the profile does not cover.
 * Never let AI or the Q&A bank invent these — compute them from this rule instead.
 *
 * Pay: posted range → its LOWEST value; no posted pay → $150,000/year.
 * Conversions: hourly = yearly / 2080 (rounded), monthly = yearly / 12.
 */

export const DEFAULT_YEARLY_SALARY = 150000;

/** Salary / compensation / rate / wage questions (not "rate your skill 1–5"). */
const COMP_QUESTION_RE =
  /\b(salary|compensation|desired pay|expected pay|pay expectation|pay requirement|wage|wages|(hourly|pay|bill|billing|expected|desired|target|contract|asking)\s+rate|rate\s+(expectation|requirement)s?|per hour|\/\s*(hr|hour)\b|rate\s*\(\s*(usd|\$))/i;

export function isCompensationQuestion(label) {
  return COMP_QUESTION_RE.test(String(label || ""));
}

/** Parse "$120,000–$130,000", "$55 - $65/hr", "120k-130k", "$90,000" → { min, max, unit }. */
export function parsePostedPay(text) {
  const t = String(text || "").replace(/,/g, "");
  if (!t.trim()) return null;
  const nums = [...t.matchAll(/\$?\s*(\d+(?:\.\d+)?)\s*(k)?/gi)]
    .map((m) => Number(m[1]) * (m[2] ? 1000 : 1))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (!nums.length) return null;
  const hourly = /\b(hr|hour|hourly)\b|\/\s*h\b/i.test(t) || Math.max(...nums) < 500;
  const monthly = /\b(mo|month|monthly)\b/i.test(t);
  const unit = hourly ? "hourly" : monthly ? "monthly" : "yearly";
  return { min: Math.min(...nums), max: Math.max(...nums), unit };
}

function toYearly(value, unit) {
  if (unit === "hourly") return value * 2080;
  if (unit === "monthly") return value * 12;
  return value;
}

/** What unit the question asks for (default yearly). */
export function askedPayUnit(label) {
  const l = String(label || "");
  if (/\b(hourly|per hour|\/\s*(hr|hour))\b|hourly rate|bill rate|contract rate/i.test(l)) return "hourly";
  if (/\b(monthly|per month)\b/i.test(l)) return "monthly";
  return "yearly";
}

/**
 * @param {{ label?: string, postedPay?: string, unit?: "yearly"|"hourly"|"monthly" }} opts
 * @returns {{ amount: number, unit: string, text: string }}
 */
export function standardPayAnswer({ label = "", postedPay = "", unit } = {}) {
  const want = unit || askedPayUnit(label);
  const posted = parsePostedPay(postedPay);
  const yearly = posted ? toYearly(posted.min, posted.unit) : DEFAULT_YEARLY_SALARY;
  const amount =
    want === "hourly" ? Math.round(yearly / 2080) : want === "monthly" ? Math.round(yearly / 12) : Math.round(yearly);
  const text =
    want === "hourly" ? `$${amount}/hour` : want === "monthly" ? `$${amount.toLocaleString("en-US")}/month` : `$${amount.toLocaleString("en-US")}/year`;
  return { amount, unit: want, text };
}

// @pure-begin screening-consent (same rule as content/autofill.js block screening-consent)
/**
 * Background-check / drug-screen CONSENT questions ("Are you willing to undergo a background
 * check, in accordance with local law/regulations?", "Do you consent to a drug screen?").
 * Standard answer (all profiles): Yes. History questions ("Have you ever failed a drug test?")
 * are not consent and stay with the profile / Q&A bank / user.
 * @returns {"" | "background" | "drug"}
 */
function screeningConsentKind(label) {
  const t = String(label || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return "";
  const background = /\b(background (check|checks|screening|screen|investigation)|criminal (background|record) check)\b/.test(t);
  const drug = /\b(drug (test|tests|testing|screen|screening)|substance (test|screening))\b/.test(t);
  if (!background && !drug) return "";
  if (/\b(ever|failed|fail|refused|denied|history|convicted|positive)\b/.test(t)) return "";
  const consent =
    /\b(willing|consent|consents|agree|agrees|authori[sz]e|authori[sz]ation|submit to|undergo|comply|acknowledge|subject to|permission|are you ok|okay with)\b/.test(t);
  if (!consent) return "";
  return background ? "background" : "drug";
}
// @pure-end screening-consent

export function isScreeningConsentQuestion(label) {
  return Boolean(screeningConsentKind(label));
}

export { screeningConsentKind };

/** Standard answer for background-check / drug-screen consent (user rule, all profiles). */
export const SCREENING_CONSENT_ANSWER = "Yes";

// @pure-begin prior-employment (same rule as content/autofill.js block prior-employment)
/**
 * "Have you previously worked for / with <company> (or its affiliates / subsidiaries)?",
 * "Are you a current or former employee of …?", "Have you worked here before?".
 * Standard answer (all profiles, user rule): No. Indeed SmartApply 2026-12-02 (Siemens #20):
 * "Have you previously worked with Varian / Siemens Healthineers / Siemens AG?" got Yes
 * ("worked with" was no alias, so the bank / AI answered) and a required dates box opened.
 * Skill questions ("Have you worked with Apex before?", "worked for a startup?") never match:
 * an employer target is required (this company / us / here / subsidiaries / affiliates /
 * a corporate suffix / the row's company for "for / at / by").
 * @param {string} label
 * @param {string} [company] the row's employer (optional)
 * @returns {boolean}
 */
function priorEmploymentQuestion(label, company = "") {
  const t = String(label || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return false;
  // Someone else's employment, government service, or a free-text list / count question.
  if (/\b(relative|relatives|family|spouse|related|relationship|friend|friends|referr\w*|government|federal|military|public sector)\b/.test(t)) {
    return false;
  }
  if (/^(which|what|list|name|describe|how many|how long|please (list|describe|name))\b/.test(t)) return false;
  if (/\b(current or former|former|previous|past|ex) (employee|employees|worker|contractor|intern)s? (of|at|with)\b/.test(t)) return true;
  if (/\b(worked|been employed|employed) (here|for us|with us)\b/.test(t)) return true;
  const verb = /\b(worked|work|been employed|employed|been an employee|interned|contracted) (\w+ ){0,3}?(for|at|with|by)\b/.exec(t);
  if (!verb) return false;
  if (!/\b(previously|formerly|ever|before|in the past|prior|past|already)\b/.test(t)) return false;
  const after = t.slice(verb.index + verb[0].length);
  const target =
    /^ (this|the|our) (company|organization|organisation|firm|employer|business)\b/.test(after) ||
    /^ us\b(?! (based|compan\w*|client\w*|citizen\w*|employer\w*))/.test(after) ||
    /\b(subsidiar\w*|affiliat\w*|parent company|sister compan\w*)\b/.test(after) ||
    /\b(inc|llc|ltd|ag|gmbh|corp|corporation|plc|llp)\b/.test(after);
  if (target) return true;
  const co = String(company || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\b(inc|llc|ltd|corp|corporation|co|company|the|group|plc|ag|gmbh)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!co || /\bwith\b/.test(verb[0].slice(-5))) return false;
  const first = co.split(" ")[0];
  return first.length >= 3 && new RegExp(`\\b${first}\\b`).test(after);
}
// @pure-end prior-employment

export function isPriorEmploymentQuestion(label, company = "") {
  return priorEmploymentQuestion(label, company);
}

/** Standard answer for "worked here / for this company before?" (user rule, all profiles). */
export const PRIOR_EMPLOYMENT_ANSWER = "No";

/**
 * The option that says "No" when a list has no plain No ("I have not previously been employed at X",
 * "Never worked here"). "" unless exactly one option denies it.
 */
export function priorEmploymentOption(options = []) {
  const opts = (Array.isArray(options) ? options : []).map((o) => String(o || "").trim()).filter(Boolean);
  const denies = opts.filter((o) =>
    /\b(never|not|haven['’]?t|no)\b/i.test(o) && /\b(employ\w*|work\w*)\b/i.test(o) && !/\b(prefer|sure|say|disclose|answer)\b/i.test(o)
  );
  return denies.length === 1 ? denies[0] : "";
}

// @pure-begin sms-consent (same rule as content/autofill.js block sms-consent)
/**
 * SMS / text-message opt-in questions ("I agree to receive text messages about my application",
 * "Do you consent to be contacted via SMS?", "Opt in to text alerts"). The answer is the person's
 * smsConsent field (profile, else the built-in profile with the same id, else No) — never a
 * model's or the Q&A bank's Yes. A bare phone / mobile number label is not a consent question.
 * @returns {boolean}
 */
function smsConsentQuestion(label) {
  const t = String(label || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return false;
  const sms =
    /\b(sms|text message|text messages|text messaging|texts|text alerts?|text notifications?|text updates?|via text|by text|through text|mobile messages?|mobile alerts?)\b/.test(t);
  if (!sms) return false;
  return /\b(consent|consents|opt in|opt into|optin|agree|agrees|authori[sz]e|permission|subscribe|sign up|wish to receive|want to receive|would like to receive|like to receive|ok to receive|okay to receive|agree to receive|contact(ed)? you|contact me|be contacted|reach (you|me)|may we)\b/.test(t);
}
// @pure-end sms-consent

export function isSmsConsentQuestion(label) {
  return smsConsentQuestion(label);
}

export { smsConsentQuestion };

/** Resolved applicantInfo.smsConsent ("yes" / "no") → the answer text. Anything else → No. */
export function smsConsentAnswer(info = {}) {
  return String(info?.smsConsent || "").trim().toLowerCase() === "yes" ? "Yes" : "No";
}

const US_STATE_NAMES = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado",
  CT: "Connecticut", DE: "Delaware", DC: "District of Columbia", FL: "Florida", GA: "Georgia",
  HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas",
  KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts",
  MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana",
  NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico",
  NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma",
  OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota",
  TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington",
  WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming"
};

/**
 * Short contact screeners (Indeed SmartApply questions/1, Pennant #43, Siemens #20): "Phone",
 * "Mobile phone number", "State", "City", "Postal code", "What is your zip code?". These are
 * identity data, so they are skipped for the bank / AI — but the profile has the exact value.
 * Only short labels match ("Which state are you willing to relocate to?" never does).
 * @returns {"" | "phone" | "state" | "city" | "zipCode"}
 */
export function contactScreenerKey(label) {
  let t = String(label || "")
    .toLowerCase()
    .replace(/\(\s*(required|optional)\s*\)/g, " ")
    .replace(/[*:?]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  t = t.replace(/^(what is|what's|please (enter|provide)|enter|provide) (your )?/, "").replace(/^your /, "").trim();
  if (/^((mobile|cell|primary|home) )?(phone|telephone)( number)?$|^(mobile|cell)( number)?$/.test(t)) return "phone";
  if (/^(state|state ?\/ ?province|state or province|province|state of residence)$/.test(t)) return "state";
  if (/^(city|town|city ?\/ ?town|city of residence)$/.test(t)) return "city";
  if (/^(postal code|postcode|post code|zip|zip code|zipcode|zip ?\/ ?postal( code)?|postal ?\/ ?zip( code)?)$/.test(t)) {
    return "zipCode";
  }
  return "";
}

const COUNTRY_RE = /^(us|usa|u\.s\.?(a\.?)?|united states( of america)?|america|canada)$/i;

/**
 * "City, State, Country" -> parts. With two parts the second may be the country ("New York, United
 * States"): it is never used as the state, and a first part that is a US state name is the state.
 */
export function splitPersonLocation(location) {
  const parts = String(location || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (parts.length === 2 && COUNTRY_RE.test(parts[1])) {
    const isState = Object.values(US_STATE_NAMES).some((n) => n.toLowerCase() === parts[0].toLowerCase());
    // New York is both a city and a state; any other bare state name is not a city.
    return { city: isState && !/^new york$/i.test(parts[0]) ? "" : parts[0], state: isState ? parts[0] : "", country: parts[1] };
  }
  return { city: parts[0] || "", state: parts[1] || "", country: parts.length >= 3 ? parts[parts.length - 1] : "" };
}

function normOpt(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/**
 * Exact profile value for a contact screener; for choice questions the matching option text
 * (state "VA" ↔ "Virginia"). "" when the profile has no value or no option fits.
 * @param {string} key from contactScreenerKey
 * @param {Record<string, string>} info applicantInfo (phone, state, city, zipCode)
 * @param {string[]} [options] choice options; empty → free text
 */
export function contactScreenerAnswer(key, info = {}, options = []) {
  const raw = String((info && info[key]) || (key === "zipCode" ? info?.zip : "") || "").trim();
  if (!raw) return "";
  const opts = (Array.isArray(options) ? options : []).map((o) => String(o?.label ?? o?.text ?? o ?? "").trim()).filter(Boolean);
  if (!opts.length) return raw;
  const wanted = new Set([normOpt(raw)]);
  if (key === "state") {
    const up = raw.toUpperCase().replace(/\./g, "");
    if (US_STATE_NAMES[up]) wanted.add(normOpt(US_STATE_NAMES[up]));
    const code = Object.keys(US_STATE_NAMES).find((c) => normOpt(US_STATE_NAMES[c]) === normOpt(raw));
    if (code) wanted.add(normOpt(code));
  }
  return opts.find((o) => wanted.has(normOpt(o))) || "";
}

// @pure-begin work-eligibility (tests/fix-pass-2026-12-04-safety.test.js)
/**
 * Work-eligibility screeners whose answer is a profile fact (control rule 5), never the Q&A
 * bank or a model. Gusto 2026-12-04 got "Yes" to "Will you now or in the future require
 * sponsorship?" for a US citizen and left "Will you be working from within the U.S.?" empty.
 * @returns {"" | "sponsorship" | "authorized" | "us_location"}
 */
function workEligibilityKind(label) {
  const t = String(label || "")
    .toLowerCase()
    .replace(/[‘’`]/g, "'")
    .replace(/\bu\.\s?s\.(\s?a\.)?/g, "us")
    .replace(/[^a-z0-9' ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!t || t.length > 300) return "";
  // Follow-ups ("If yes, please explain") are not the screener itself.
  if (/^(if (yes|no|so)|please (explain|describe|specify|add)|add (a )?note|notes?|comments?)\b/.test(t)) return "";
  const sponsor = /\bsponsor(ship|ed|ing)?\b|\bh ?1 ?b\b|\bvisa\b/.test(t);
  const without = /\bwithout\b[^?]{0,40}\bsponsor/.test(t);
  if (sponsor && !without && /\b(require|requires|required|need|needs|needed|will you|would you|do you|now or in the future)\b/.test(t)) {
    return "sponsorship";
  }
  if (/\b(legally )?(authori[sz]ed|eligible|entitled|permitted)\b[^?]{0,40}\bwork\b|\bwork authori[sz]ation\b|\bright to work\b/.test(t)) {
    return "authorized";
  }
  if (
    /\b(working|work|located|live|living|reside|residing|based)\b[^?]{0,25}\b(from |in |within |inside )(the )?(us|usa|united states)\b/.test(t) &&
    !/\b(outside|relocat)/.test(t)
  ) {
    return "us_location";
  }
  return "";
}

function isUsCitizenValue(v) {
  const t = String(v || "").toLowerCase();
  return /\b(us|u s|united states|american)\b[^,;]{0,12}\bcitizen\b/.test(t.replace(/\./g, " ")) || /^citizen$/.test(t.trim());
}

function yesNoValue(v) {
  const t = String(v || "").trim().toLowerCase();
  if (/^(yes|y|true)$/.test(t)) return "Yes";
  if (/^(no|n|false)$/.test(t)) return "No";
  return "";
}

function isUsCountry(v) {
  return /^(us|usa|u\.s\.?a?\.?|united states( of america)?|america)$/i.test(String(v || "").trim());
}

/**
 * Profile answer for a workEligibilityKind, or "" when the profile does not settle it (the
 * field stays empty and the row pauses — never a guess).
 * @param {string} kind
 * @param {Record<string, string>} info applicantInfo
 */
function workEligibilityAnswer(kind, info = {}) {
  const citizen = isUsCitizenValue(info?.citizenship);
  if (kind === "sponsorship") return yesNoValue(info?.needsSponsorship) || (citizen ? "No" : "");
  if (kind === "authorized") return yesNoValue(info?.workAuthorized) || (citizen ? "Yes" : "");
  if (kind === "us_location") {
    const hasPlace = Boolean(String(info?.state || "").trim() || String(info?.city || "").trim());
    return isUsCountry(info?.country) && hasPlace ? "Yes" : "";
  }
  return "";
}
// @pure-end work-eligibility

export { workEligibilityKind, workEligibilityAnswer };

/**
 * "Earliest start date" / "Date available" / "When can you start?" — standard answer: immediately
 * (today). Paylocity 12-04 got "To Be Confirmed" from a model. Follow-ups ("If you need notice,
 * explain") and end dates are not start-date questions.
 * @param {string} label
 */
export function isStartDateQuestion(label) {
  const t = String(label || "").replace(/\s+/g, " ").trim().toLowerCase();
  if (!t || t.length > 200) return false;
  if (/\b(end date|graduat|notice period|explain|describe|why|reason|shift|schedule|hours)\b/.test(t)) return false;
  return /\b((earliest|available|availability|desired|anticipated|possible|preferred|expected) (start|starting) date|start date|date (you are |you're )?available( to start)?|available (start )?date|availability date|when (can|could|would) you (start|begin|join)|when are you available to (start|begin|join)|how soon (can|could) you (start|begin|join))\b/.test(
    t
  );
}

/**
 * Start-date answer: today's date (MM/DD/YYYY) for text / date fields, or the "immediately /
 * ASAP / right away" option for choice fields ("" when no such option — then the field stays
 * for the user). @param {string[]} [options] @param {Date} [now]
 */
export function startDateAnswer(options = [], now = new Date()) {
  const opts = Array.isArray(options) ? options.map((o) => String(o || "").trim()).filter(Boolean) : [];
  if (opts.length) {
    return opts.find((o) => /\b(immediate(ly)?|asap|as soon as possible|right away|now|today)\b/i.test(o)) || "";
  }
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  return `${mm}/${dd}/${now.getFullYear()}`;
}

/**
 * US states a residence screener names: "Do you reside in New York?", "Are you a resident of
 * California or Colorado?" (Lever 12-04: the NY-residence Yes/No pair stayed empty). [] when the
 * label is no state-residence question (relocation, "willing to", "plan to" are not residence).
 * @param {string} label
 * @returns {string[]} state codes
 */
export function stateResidenceStates(label) {
  let t = String(label || "")
    .toLowerCase()
    .replace(/[‘’`]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  if (!t || t.length > 240) return [];
  if (/\b(relocat|willing|plan(ning)? to|intend|commute|travel|licens|regist|certif|ever|previously|work(ed)? in)\b/.test(t)) return [];
  if (!/\b(reside|residing|resident|residency|live|living|located|based|domiciled)\b/.test(t)) return [];
  const codes = [];
  if (/\b(washington,? d\.? ?c\.?|district of columbia)\b/.test(t)) {
    codes.push("DC");
    t = t.replace(/\b(washington,? d\.? ?c\.?|district of columbia)\b/g, " ");
  }
  const byLength = Object.entries(US_STATE_NAMES).sort((a, b) => b[1].length - a[1].length);
  for (const [code, name] of byLength) {
    const re = new RegExp(`\\b${name.toLowerCase()}\\b`, "g");
    if (re.test(t)) {
      codes.push(code);
      t = t.replace(re, " ");
    }
  }
  return codes;
}

/**
 * Yes when the profile's state is one the question names, No when the profile has a different
 * US state, "" when the profile has no state or the question narrows to a city of that state
 * ("New York City") the bot cannot settle.
 * @param {string} label @param {Record<string, string>} info applicantInfo (state, city, country)
 */
export function stateResidenceAnswer(label, info = {}) {
  const codes = stateResidenceStates(label);
  if (!codes.length) return "";
  const raw = String(info?.state || "").trim();
  if (!raw) return "";
  if (info?.country && !isUsCountry(info.country)) return "No";
  const up = raw.toUpperCase().replace(/\./g, "");
  const code = US_STATE_NAMES[up]
    ? up
    : Object.keys(US_STATE_NAMES).find((c) => US_STATE_NAMES[c].toLowerCase() === raw.toLowerCase()) || "";
  if (!code) return "";
  if (!codes.includes(code)) return "No";
  if (/\b(city|metro|county|area|borough|nyc)\b/i.test(String(label || ""))) return "";
  return "Yes";
}
