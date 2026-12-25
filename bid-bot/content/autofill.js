/**
 * Generic application-form autofill (content script).
 * Fills text, textarea, select, checkbox, and radio controls from applicant info.
 * For dropdowns/comboboxes: never types "yes"/"no" — opens the list and picks a matching option.
 */
(() => {
  // Ignored errors (best-effort catches) → ring buffer in this content-script world.
  // The service worker reads it with get_swallowed_errors { tabId }.
  if (typeof globalThis.__bbSwallow !== "function") {
    const swallowed = [];
    let swallowedTotal = 0;
    globalThis.__bbSwallow = (err) => {
      try {
        swallowedTotal += 1;
        const frame = String(new Error().stack || "").split("\n")[2] || "";
        const m = /([^/\\(\s]+\.js):(\d+)/.exec(frame);
        swallowed.push({
          at: Date.now(),
          site: m ? `${m[1]}:${m[2]}` : frame.trim().slice(0, 120),
          message: String(err?.message || err || "").slice(0, 300)
        });
        if (swallowed.length > 200) swallowed.shift();
      } catch (recorderErr) {
        void recorderErr; // the recorder must never throw
      }
    };
    globalThis.__bbSwallowed = ({ limit = 50 } = {}) => ({
      total: swallowedTotal,
      recent: swallowed.slice(-limit),
      href: location.href
    });
  }

  // Keyed by build, not a plain boolean: a tab that already ran an older copy of
  // this script would otherwise block the updated one from installing.
  // Scrape entry is always rebound via window.__brightstarScrapeJobPage so Manual
  // Bid keeps working after extension reload without requiring a LinkedIn refresh.
  const SCRIPT_BUILD = "2026-12-22.wait-until";
  const alreadyMsgBound = Boolean(window.__brightstarAutofillMsgBound);
  if (
    window.__brightstarAutofillBuild === SCRIPT_BUILD &&
    alreadyMsgBound &&
    typeof window.__brightstarScrapeJobPage === "function"
  ) {
    return;
  }
  window.__brightstarAutofillBuild = SCRIPT_BUILD;
  window.__brightstarAutofillInstalled = true;

  // Learn mode: capture answers the user types/selects. Suppressed briefly while
  // the extension autofills so we never re-store our own programmatic values.
  let learnEnabled = true;
  let learnSuppressUntil = 0;
  const learnSentByQuestion = new Map();
  const MAX_UNMATCHED_TEXT = 40;
  const MAX_UNMATCHED_CHOICE = 60;

  let autofillToastEl = null;
  let autofillToastTimer = null;

  function showAutofillToast(message, { variant = "info", ms = 4000 } = {}) {
    const text = String(message || "").trim();
    if (!text) return;
    if (!autofillToastEl) {
      autofillToastEl = document.createElement("div");
      autofillToastEl.setAttribute("data-brightstar-autofill-toast", "1");
      Object.assign(autofillToastEl.style, {
        position: "fixed",
        zIndex: "2147483646",
        top: "16px",
        right: "16px",
        maxWidth: "420px",
        padding: "12px 14px",
        background: variant === "warn" ? "#5c4a12" : variant === "err" ? "#5c1a1a" : "#1a2332",
        color: "#f5f7fa",
        font: "13px/1.45 system-ui, -apple-system, Segoe UI, sans-serif",
        borderRadius: "8px",
        boxShadow: "0 6px 18px rgba(0,0,0,0.28)",
        whiteSpace: "pre-wrap",
        pointerEvents: "none"
      });
      (document.body || document.documentElement).appendChild(autofillToastEl);
    }
    autofillToastEl.style.background =
      variant === "warn" ? "#5c4a12" : variant === "err" ? "#5c1a1a" : "#1a2332";
    autofillToastEl.textContent = text;
    if (autofillToastTimer) {
      clearTimeout(autofillToastTimer);
      autofillToastTimer = null;
    }
    autofillToastTimer = setTimeout(() => {
      if (autofillToastEl?.parentNode) autofillToastEl.parentNode.removeChild(autofillToastEl);
      autofillToastEl = null;
      autofillToastTimer = null;
    }, ms);
  }

  // Same regex as autofill-junk.js (tests/content-module-parity.test.js checks both).
  const INSTRUCTIONAL_FIELD_LABEL_RE =
    /\b(we invite (you|applicants)|invite applicants to share|demographic background|voluntary (self[- ]?identification|survey)|equal employment opportunity|eeo statement|responses may be used|used to identify areas of improvement|choose not to (self[- ]?)?identify|prefer not to (self[- ]?)?identify|this information will not|will not affect (your|the) (application|candidacy))\b/i;

  function isInstructionalFieldLabel(label) {
    const raw = cleanLabelText(label);
    if (!raw) return true;
    if (INSTRUCTIONAL_FIELD_LABEL_RE.test(raw)) return true;
    // Long paragraph without a question mark and without a short field-name shape.
    if (raw.length > 140 && !/[?]/.test(raw) && !/^(gender|race|ethnicity|veteran|disability)\b/i.test(raw)) {
      if (/\b(applicant|hiring|survey|demographic|voluntary|opportunity)\b/i.test(raw)) return true;
    }
    return false;
  }

  function isPlaceholderFieldLabel(label) {
    const raw = cleanLabelText(label);
    if (!raw) return true;
    if (/^(search|select\.\.\.?|please select|choose|filter)$/i.test(raw)) return true;
    return /^(type here|type your response|enter text|write here|your answer)\b/i.test(raw);
  }

  function isDomChromeQuestionLabel(label) {
    const raw = cleanLabelText(label);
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

  function isJunkLearnLabel(label) {
    const raw = String(label || "").trim();
    if (!raw) return true;
    if (/^(first name|last name|email|phone|name)\*?$/i.test(raw.replace(/\s+/g, " "))) return true;
    if (isPlaceholderFieldLabel(raw) || isDomChromeQuestionLabel(raw) || isInstructionalFieldLabel(raw)) {
      return true;
    }
    return /upload your resume|autofill from resume|drop your resume|choose file|drag and drop|upload file|add resume|paste your resume|format paragraph|heading dropdown|find any email|parsing your resume|autofill completed|remove file/i.test(
      raw
    );
  }

  function stableQuestionId(label, fieldType, el, prefix = "rbq") {
    const seed = `${String(label || "").slice(0, 500)}|${fieldType || "text"}|${el?.name || ""}|${el?.id || ""}`;
    const hash = Math.abs(
      Array.from(seed).reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) | 0, 7)
    );
    return `${prefix}_${hash.toString(36)}`;
  }

  function flashHighlightElement(el) {
    if (!el || el.nodeType !== 1) return false;
    try {
      el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
    } catch {
      try {
        el.scrollIntoView({ block: "nearest", inline: "nearest" });
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* ignore */
      }
    }
    // Outline only — do not focus (focus steals the caret from wherever the user was typing).
    const prevOutline = el.style.outline;
    const prevOffset = el.style.outlineOffset;
    const prevTransition = el.style.transition;
    el.style.transition = "outline-color 0.2s ease";
    el.style.outline = "3px solid #3dd06f";
    el.style.outlineOffset = "3px";
    setTimeout(() => {
      el.style.outline = prevOutline;
      el.style.outlineOffset = prevOffset;
      el.style.transition = prevTransition;
    }, 1800);
    return true;
  }

  function highlightAutofillField(fieldId) {
    const targetId = String(fieldId || "").trim();
    if (!targetId) return { ok: false, error: "Missing field id." };

    for (const el of collectFillableControls()) {
      const label = (displayQuestionLabel(el) || questionTextForAi(el) || labelTextForControl(el) || "").trim();
      if (!label || label.length < 2) continue;
      if (isTrackingNoiseLabel(label) || isBareChoiceOptionLabel(label)) continue;
      const fieldType = inferFieldType(el);
      if (stableQuestionId(label, fieldType, el) === targetId) {
        return { ok: flashHighlightElement(el), id: targetId };
      }
    }

    for (const group of collectChoiceChipGroups()) {
      if (group.kind === "start") continue;
      const label = group.question || "";
      if (!label) continue;
      const id = stableQuestionId(label, "select", group.buttons?.[0], "rbc");
      if (id !== targetId) continue;
      const focusEl = group.buttons?.[0] || group.root || null;
      return { ok: flashHighlightElement(focusEl), id: targetId };
    }

    return { ok: false, error: "Field not found on this step." };
  }

  function suppressLearn(ms = 2500) {
    learnSuppressUntil = Date.now() + ms;
  }

  function isJavascriptUrl(value) {
    return /^\s*javascript:/i.test(String(value || ""));
  }

  function javascriptUrlAttr(el) {
    if (!el?.getAttribute) return "";
    for (const attr of ["href", "formaction", "action"]) {
      const v = el.getAttribute(attr) || "";
      if (isJavascriptUrl(v)) return v;
    }
    return "";
  }

  function javascriptUrlNear(el) {
    let node = el;
    for (let i = 0; i < 8 && node && node !== document.body; i += 1) {
      const v = javascriptUrlAttr(node);
      if (v) return v;
      node = node.parentElement;
    }
    return "";
  }

  // composedPath() is the reliable chain: event.target is retargeted for clicks
  // that originate inside a shadow root, which hides the real <a href="javascript:">.
  function javascriptUrlOnPath(event) {
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    for (const node of path) {
      if (node === document || node === window) break;
      const v = javascriptUrlAttr(node);
      if (v) return v;
    }
    return javascriptUrlNear(event.target);
  }

  function parseDoPostBack(text) {
    const s = String(text || "").replace(/^\s*javascript:/i, "");
    const m = s.match(
      /__doPostBack\s*\(\s*(['"])((?:\\.|[^\\])*?)\1\s*,\s*(['"])((?:\\.|[^\\])*?)\3\s*\)/
    );
    if (!m) return null;
    const unquote = (x) => x.replace(/\\(.)/g, "$1");
    return { target: unquote(m[2]), argument: unquote(m[4]) };
  }

  const BRIDGE_READY_ATTR = "data-brightstar-bridge-ready";

  function bridgeReady() {
    return Boolean(document.documentElement?.hasAttribute(BRIDGE_READY_ATTR));
  }

  function injectPageBridge() {
    try {
      if (bridgeReady() || document.querySelector("script[data-brightstar-bridge]")) return;
      const s = document.createElement("script");
      s.src = chrome.runtime.getURL("content/page-bridge.js");
      s.dataset.brightstarBridge = "1";
      s.onload = () => {
        try {
          s.remove();
        } catch (err) {
          globalThis.__bbSwallow?.(err);
          /* ignore */
        }
      };
      (document.head || document.documentElement).appendChild(s);
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* CSP or missing web_accessible_resources */
    }
  }

  const pendingPostbacks = [];

  function flushPagePostbacks() {
    if (!bridgeReady()) return;
    while (pendingPostbacks.length) {
      const post = pendingPostbacks.shift();
      try {
        document.dispatchEvent(
          new CustomEvent("__brightstar_page_cmd", {
            bubbles: true,
            detail: { cmd: "postback", target: post.target, argument: post.argument }
          })
        );
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* ignore */
      }
    }
  }

  function invokePagePostback(post) {
    if (!post) return false;
    pendingPostbacks.push(post);
    if (bridgeReady()) {
      flushPagePostbacks();
      return true;
    }
    // The bridge <script> loads asynchronously — replay once it marks itself ready.
    injectPageBridge();
    for (const delay of [60, 200, 600, 1500]) setTimeout(flushPagePostbacks, delay);
    return true;
  }

  // iCIMS drives Next / dropdowns / ASP.NET postbacks through
  // <a href="javascript:__doPostBack(...)">. A javascript: navigation started from
  // our isolated world is checked against the extension CSP and blocked, so cancel
  // it and run the postback in the page instead. Only our own synthetic clicks are
  // intercepted; the user's real clicks are left completely alone.
  let syntheticClickDepth = 0;

  document.addEventListener(
    "click",
    (event) => {
      if (!syntheticClickDepth) return;
      const url = javascriptUrlOnPath(event);
      if (!url) return;
      event.preventDefault();
      invokePagePostback(parseDoPostBack(url));
    },
    true
  );
  injectPageBridge();

  function asSyntheticClick(fn) {
    syntheticClickDepth += 1;
    try {
      return fn();
    } finally {
      syntheticClickDepth -= 1;
    }
  }

  // Every programmatic click must go through here (or safeClick) so the guard
  // above can turn a javascript: href into a real postback.
  function nativeClick(el) {
    if (!el) return false;
    return asSyntheticClick(() => {
      try {
        el.click();
        return true;
      } catch {
        return false;
      }
    });
  }

  function safeClick(el) {
    if (!el) return false;
    try {
      el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
      el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
    nativeClick(el);
    try {
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
      el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true }));
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
    return true;
  }

  /**
   * <label for=id> of a control, looked up in the control's own (shadow) root first: ClearCompany
   * renders its form inside two nested shadow roots, where document.querySelector finds no label.
   */
  function labelByForId(el) {
    if (!el?.id) return null;
    const sel = `label[for="${CSS.escape(el.id)}"]`;
    try {
      const root = el.getRootNode?.();
      if (root && root !== document && typeof root.querySelector === "function") {
        const own = root.querySelector(sel);
        if (own) return own;
      }
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
    return document.querySelector(sel);
  }

  function queryAllDeep(selector, root = document) {
    const out = [];
    const seen = new Set();
    const visit = (node) => {
      if (!node || seen.has(node)) return;
      seen.add(node);
      let matches = [];
      try {
        if (node.querySelectorAll) matches = [...node.querySelectorAll(selector)];
      } catch {
        matches = [];
      }
      for (const el of matches) {
        if (!seen.has(el)) {
          seen.add(el);
          out.push(el);
        }
      }
      let all = [];
      try {
        if (node.querySelectorAll) all = [...node.querySelectorAll("*")];
      } catch {
        all = [];
      }
      if (node instanceof Element) all.unshift(node);
      for (const el of all) {
        if (el.shadowRoot) visit(el.shadowRoot);
      }
    };
    visit(root);
    return out;
  }

  let pendingUploadFile = null;
  let pendingUploadKind = "";

  function pendingFileFitsInput(input) {
    if (!pendingUploadFile || !input) return false;
    if (!pendingUploadKind) return true;
    const kind = classifyFileInput(input);
    return !kind || kind === pendingUploadKind;
  }

  function patchFileInputOpeners() {
    const proto = HTMLInputElement.prototype;
    if (proto.__brightstarFileOpenPatched) return;
    proto.__brightstarFileOpenPatched = true;
    const origClick = proto.click;
    proto.click = function (...args) {
      if (String(this.type || "").toLowerCase() === "file" && pendingFileFitsInput(this)) {
        setFileOnInput(this, pendingUploadFile);
        return;
      }
      return origClick.apply(this, args);
    };
    if (typeof proto.showPicker === "function") {
      const origPicker = proto.showPicker;
      proto.showPicker = function (...args) {
        if (String(this.type || "").toLowerCase() === "file" && pendingFileFitsInput(this)) {
          setFileOnInput(this, pendingUploadFile);
          return;
        }
        return origPicker.apply(this, args);
      };
    }
  }

  const FIELD_ALIASES = {
    firstName: ["first name", "firstname", "given name", "legal first name"],
    lastName: [
      "last name",
      "lastname",
      "surname",
      "family name",
      "legal last name",
      "preferred last name"
    ],
    middleName: ["middle name", "middle initial", "mi"],
    preferredName: ["preferred name", "preferred first name", "nickname", "what should we call you"],
    fullName: [
      "first and last name",
      "first last name",
      "full name",
      "legal name",
      "your name"
    ],
    email: ["email", "e-mail", "email address", "work email"],
    phone: [
      "phone number",
      "mobile phone",
      "cell phone",
      "telephone number",
      "primary phone",
      "home phone",
      "work phone",
      "mobile",
      "cell",
      "telephone",
      "phone"
    ],
    phoneDeviceType: ["phone device type", "device type"],
    phoneCountryCode: ["country phone code", "phone country code", "country code"],
    country: ["country", "country/region"],
    addressLine1: [
      "address line 1",
      "street address",
      "address 1",
      "home address",
      "street",
      "address",
      "legal address",
      "full mailing address",
      "mailing address",
      "complete mailing address",
      "postal address"
    ],
    addressLine2: ["address line 2", "address 2", "apartment", "suite", "unit", "apt"],
    city: ["city", "town", "municipality"],
    state: ["state", "province", "state/province"],
    zipCode: ["zip", "zip code", "postal", "postal code", "zip/postal", "post code"],
    cityCountryOfResidence: [
      "city, country of residence",
      "city country of residence",
      "city and country of residence",
      "country of residence"
    ],
    // Breezy "Current City, State" (2026-11-29): one box for both → "City, ST", not the state only.
    cityState: ["city state", "city and state", "city state of residence"],

    citizenship: [
      "are you a u.s. citizen",
      "are you a us citizen",
      "are you a united states citizen",
      "u.s. citizen",
      "us citizen",
      "citizenship status",
      "citizenship",
      "citizen status",
      "immigration status",
      "work authorization status"
    ],
    workAuthorized: [
      "eligible to work in the united states",
      "eligible to work in the us",
      "eligible to work",
      "authorized to work in the united states",
      "authorized to work in the us",
      "authorized to work",
      "legally authorized",
      "legally authorized to work",
      "authorized to work in the country",
      "country where the job is located",
      "work authorization",
      "right to work",
      "legally entitled to work"
    ],
    needsSponsorship: [
      "require sponsorship or assistance",
      "require sponsorship",
      "visa sponsorship",
      "need sponsorship",
      "will you now or in the future require",
      "maintain work eligibility",
      "sponsorship or assistance"
    ],
    postEmploymentRestrictions: [
      "continuing employment restrictions",
      "employment restrictions or obligations",
      "restrictions or obligations with your current or former employer",
      "non-solicitation",
      "non solicitation",
      "non-competition",
      "non competition",
      "non-compete",
      "non compete",
      "post-employment",
      "post employment",
      "restrictive covenant",
      "subject to any contract"
    ],
    workedForCompanyBefore: [
      "worked for",
      "worked at",
      "employed by",
      "previously employed",
      "worked in the past",
      "any subsidiary",
      // Standard answer "applied / worked here before = No" (Paylocity "Have you applied with us before?").
      "applied with us before",
      "applied with us",
      "applied here before",
      "applied to this company",
      "applied for a job with us",
      "applied before",
      "previously applied to"
    ],
    relatedToEmployee: [
      "closely related",
      "close personal relationship",
      "personal relationship with anyone who currently works",
      "related to anyone who works"
    ],
    governmentEmployee: [
      "current or former government employee",
      "government employee",
      "federal national state local or military"
    ],
    governmentEthicsRecusal: [
      "notified your ethics official",
      "recused yourself",
      "ethics official and recused"
    ],
    willingToRelocate: ["relocate", "willing to relocate", "relocation"],
    // Profile willingToTravel only (Lever 12-04 travel select); empty profile → left alone.
    willingToTravel: ["willing to travel", "able to travel", "travel required", "travel requirement", "travel up to", "require travel", "requires travel"],
    over18: ["over 18", "at least 18", "18 years of age", "age of majority"],
    felonyConviction: ["felony", "criminal conviction", "convicted of a crime", "criminal record"],
    felonyExplanation: ["please explain", "conviction explanation", "explain your"],

    yearsExperience: [
      "years of experience",
      "total years of relevant experience",
      "years of relevant experience",
      "total years of experience",
      "total years experience",
      "total experience",
      "years experience",
      "how many years",
      "years of professional experience",
      "years of work experience"
    ],
    relevantExperience: [
      "describe your experience",
      "describe your relevant experience",
      "summary of your experience",
      "tell us about your experience"
    ],
    currentEmployer: [
      "current employer",
      "current company",
      "present employer",
      "who is your current employer",
      "name of current employer"
    ],
    currentJobTitle: [
      "current job title",
      "current title",
      "current position",
      "present job title",
      "current role"
    ],
    englishLevel: [
      "english level",
      "english proficiency",
      "level of english",
      "language proficiency",
      "fluency in english"
    ],
    linkedinUrl: [
      "linkedin",
      "linkedin url",
      "linkedin profile",
      "linkedin profile link",
      "linkedin profile url",
      "linkedin link"
    ],
    portfolioUrl: ["portfolio", "website", "personal website", "portfolio url", "websites", "website url"],
    githubUrl: ["github", "github url", "github profile"],

    highestDegree: ["highest degree", "degree", "education level", "highest level of education"],
    schoolName: ["school", "university", "college", "institution", "school name", "school or university"],
    fieldOfStudy: ["field of study", "major", "concentration", "area of study"],
    graduationDate: [
      "graduation",
      "graduation date",
      "date graduated",
      "graduated",
      "graduation year"
    ],

    whyInterested: [
      "why are you interested",
      "why do you want",
      "why this role",
      "why this company",
      "additional information",
      "anything else"
    ],
    salaryExpectation: [
      "salary",
      "compensation",
      "desired compensation",
      "expected salary",
      "salary expectations",
      "desired salary",
      "pay expectation",
      "hourly rate",
      "hourly rate for this job"
    ],
    hourlyRate: ["hourly rate", "hourly pay", "pay rate", "rate per hour"],
    salaryType: ["salary type", "desired salary type", "pay type", "compensation type", "salary basis", "pay basis"],
    earliestStartDate: [
      "start date",
      "earliest start",
      "date available",
      "available start date",
      "availability date",
      "available to start",
      "when can you start",
      "when are you available to start"
    ],
    backgroundCheckConsent: ["background check", "background screening"],
    drugTestConsent: ["drug test", "drug screen", "drug screening"],
    termsConsent: [
      "read and consent",
      "consent to the terms",
      "terms and conditions",
      "i have read and consent",
      "yes i have read and consent",
      "privacy statement",
      "applicant privacy"
    ],
    howDidYouHear: [
      "how did you hear about us",
      "how did you hear",
      "how did you find",
      "general source",
      "source information",
      "where did you hear",
      "specific source",
      "referral name",
      "referral source",
      "please specify your specific source",
      "source/referral",
      "source / referral"
    ],
    signatureName: [
      "signature",
      "print name",
      "your name",
      "applicant name",
      "full legal name",
      "typed name",
      "name as it appears"
    ],
    signatureDate: ["today's date", "todays date", "signature date", "date signed"],
    selfIdentifyLanguage: [
      "language",
      "preferred language",
      "select a language",
      "english us",
      "english (us)",
      "application language",
      "language preference"
    ],

    gender: ["gender", "gender identity", "sex", "please select your gender"],
    hispanicLatino: [
      "hispanic/latino",
      "hispanic or latino",
      "are you hispanic",
      "hispanic latino",
      "latinx",
      "indicate whether you are hispanic"
    ],
    raceEthnicity: [
      "identify your race",
      "please identify your race",
      "please select the race",
      "racial/ethnic background",
      "race/ethnicity",
      "race ethnicity",
      "racial background",
      "ethnicity",
      "race",
      "how you identify yourself"
    ],
    veteranStatus: [
      "veteran",
      "military status",
      "protected veteran",
      "armed forces",
      "veteran status",
      "please select your veteran status"
    ],
    disabilityStatus: ["disability", "disabled", "chronic condition"],
    // Answered from the profile's state / city (usTimeZoneLabel); see asksOwnTimeZone.
    timeZone: ["time zone", "timezone"]
  };

  /** Prefer matching on the direct field label, not section headers like "Address". */
  const FIELD_MATCH_ORDER = [
    "addressLine2",
    "addressLine1",
    "cityState",
    "city",
    "state",
    "zipCode",
    "cityCountryOfResidence",
    "phoneCountryCode",
    "phoneDeviceType",
    "phone",
    "fullName",
    "firstName",
    "lastName",
    "middleName",
    "preferredName",
    "email",
    "country",
    "timeZone",
    "citizenship",
    "workAuthorized",
    "needsSponsorship",
    "postEmploymentRestrictions",
    "workedForCompanyBefore",
    "relatedToEmployee",
    "governmentEmployee",
    "governmentEthicsRecusal",
    "willingToRelocate",
    "willingToTravel",
    "over18",
    "felonyConviction",
    "felonyExplanation",
    "yearsExperience",
    "currentEmployer",
    "currentJobTitle",
    "relevantExperience",
    "englishLevel",
    "linkedinUrl",
    "portfolioUrl",
    "githubUrl",
    "highestDegree",
    "schoolName",
    "fieldOfStudy",
    "graduationDate",
    "salaryType",
    "salaryExpectation",
    "hourlyRate",
    "earliestStartDate",
    "whyInterested",
    "gender",
    "hispanicLatino",
    "raceEthnicity",
    "veteranStatus",
    "disabilityStatus",
    "backgroundCheckConsent",
    "drugTestConsent",
    "termsConsent",
    "howDidYouHear",
    "signatureName",
    "signatureDate",
    "selfIdentifyLanguage"
  ];

  const AUTOCOMPLETE_FIELD_MAP = {
    "given-name": "firstName",
    "family-name": "lastName",
    "additional-name": "middleName",
    nickname: "preferredName",
    name: "fullName",
    email: "email",
    tel: "phone",
    "tel-national": "phone",
    "tel-local": "phone",
    "street-address": "addressLine1",
    "address-line1": "addressLine1",
    "address-line2": "addressLine2",
    "address-level2": "city",
    "address-level1": "state",
    "postal-code": "zipCode",
    "country-name": "country",
    country: "country"
  };

  const US_STATE_LABELS = {
    AL: "Alabama",
    AK: "Alaska",
    AZ: "Arizona",
    AR: "Arkansas",
    CA: "California",
    CO: "Colorado",
    CT: "Connecticut",
    DE: "Delaware",
    DC: "District of Columbia",
    FL: "Florida",
    GA: "Georgia",
    HI: "Hawaii",
    ID: "Idaho",
    IL: "Illinois",
    IN: "Indiana",
    IA: "Iowa",
    KS: "Kansas",
    KY: "Kentucky",
    LA: "Louisiana",
    ME: "Maine",
    MD: "Maryland",
    MA: "Massachusetts",
    MI: "Michigan",
    MN: "Minnesota",
    MS: "Mississippi",
    MO: "Missouri",
    MT: "Montana",
    NE: "Nebraska",
    NV: "Nevada",
    NH: "New Hampshire",
    NJ: "New Jersey",
    NM: "New Mexico",
    NY: "New York",
    NC: "North Carolina",
    ND: "North Dakota",
    OH: "Ohio",
    OK: "Oklahoma",
    OR: "Oregon",
    PA: "Pennsylvania",
    RI: "Rhode Island",
    SC: "South Carolina",
    SD: "South Dakota",
    TN: "Tennessee",
    TX: "Texas",
    UT: "Utah",
    VT: "Vermont",
    VA: "Virginia",
    WA: "Washington",
    WV: "West Virginia",
    WI: "Wisconsin",
    WY: "Wyoming"
  };

  /** Fields whose answers should be chosen from a dropdown/list, not typed as free text. */
  const SELECT_LIKE_KEYS = new Set([
    "citizenship",
    "workAuthorized",
    "needsSponsorship",
    "postEmploymentRestrictions",
    "willingToRelocate",
    "willingToTravel",
    "over18",
    "felonyConviction",
    "backgroundCheckConsent",
    "drugTestConsent",
    "smsConsent",
    "termsConsent",
    "howDidYouHear",
    "selfIdentifyLanguage",
    "gender",
    "hispanicLatino",
    "raceEthnicity",
    "veteranStatus",
    "disabilityStatus",
    "englishLevel",
    "highestDegree",
    "state",
    "phoneDeviceType",
    "phoneCountryCode",
    "workedForCompanyBefore",
    "atWillAcknowledge",
    "relatedToEmployee",
    "governmentEmployee",
    "governmentEthicsRecusal",
    "salaryType"
  ]);

  const VALUE_LABELS = {
    citizenship: {
      us_citizen: [
        "U.S. Citizen",
        "US Citizen",
        "United States Citizen",
        "Citizen"
      ],
      permanent_resident: [
        "Lawful Permanent Resident",
        "Permanent Resident",
        "Permanent Resident (Green Card)",
        "Green Card",
        "LPR"
      ],
      work_auth: [
        "Employment Authorization Document (EAD)",
        "Employment Authorization Document",
        "EAD",
        "Non-citizen authorized to work",
        "Authorized to work"
      ],
      visa_holder: ["Visa Holder", "Work Visa", "H-1B", "Other Visa"],
      prefer_not: ["Prefer not to say", "Decline to self-identify", "I don't wish to answer"]
    },
    workAuthorized: { yes: ["Yes"], no: ["No"] },
    needsSponsorship: { yes: ["Yes"], no: ["No"] },
    willingToRelocate: { yes: ["Yes"], no: ["No"] },
    willingToTravel: { yes: ["Yes"], no: ["No"] },
    over18: { yes: ["Yes"], no: ["No"] },
    felonyConviction: { yes: ["Yes"], no: ["No"] },
    backgroundCheckConsent: { yes: ["Yes"], no: ["No"] },
    drugTestConsent: { yes: ["Yes"], no: ["No"] },
    smsConsent: { yes: ["Yes", "I agree", "I consent", "Opt in"], no: ["No", "I do not agree", "I do not consent", "Opt out"] },
    termsConsent: { yes: ["Yes"], no: ["No"] },
    postEmploymentRestrictions: { yes: ["Yes"], no: ["No"] },
    workedForCompanyBefore: { yes: ["Yes"], no: ["No"] },
    atWillAcknowledge: {
      yes: ["Yes", "I acknowledge", "I understand", "I agree", "Acknowledge", "Agree", "Yes, I acknowledge", "Yes, I understand"]
    },
    salaryType: {
      yearly: ["Yearly", "Annual", "Annually", "Annual Salary", "Salary", "Per Year", "Year"],
      hourly: ["Hourly", "Per Hour", "Hour"]
    },
    relatedToEmployee: { yes: ["Yes"], no: ["No"] },
    governmentEmployee: { yes: ["Yes"], no: ["No"] },
    governmentEthicsRecusal: { yes: ["Yes"], no: ["No"] },
    hispanicLatino: { yes: ["Yes"], no: ["No"] },
    gender: {
      female: ["Female", "Woman", "F"],
      male: ["Male", "Man", "M"],
      non_binary: ["Non-binary", "Nonbinary", "Non binary"],
      other: ["Other", "Self-describe", "Self describe"]
    },
    raceEthnicity: {
      american_indian: ["American Indian or Alaska Native", "American Indian", "Alaska Native"],
      asian: ["Asian"],
      black: ["Black or African American", "Black", "African American"],
      hispanic: [
        "Hispanic or Latino",
        "Hispanic, Latinx or of Spanish Origin",
        "Hispanic",
        "Latino",
        "Latinx",
        "Spanish Origin"
      ],
      native_hawaiian: [
        "Native Hawaiian or Other Pacific Islander",
        "Native Hawaiian",
        "Pacific Islander"
      ],
      white: ["White", "Caucasian"],
      two_or_more: ["Two or more races", "Two or more", "Multiracial"],
      not_specified: [
        "Not Specified (United States of America)",
        "Not Specified",
        "Prefer not to say",
        "Decline to self identify",
        "I decline to self-identify"
      ]
    },
    veteranStatus: {
      not_veteran: [
        "I am not a protected veteran",
        "I am not a veteran",
        "No, I am not a veteran or active member",
        "Not a veteran",
        "No"
      ],
      protected_veteran: [
        "I identify as a protected veteran",
        "Yes, I am a veteran",
        "Protected veteran",
        "Yes"
      ],
      decline: ["I decline to self-identify", "Prefer not to say", "I do not wish to answer"]
    },
    disabilityStatus: {
      yes: [
        "Yes, I have a disability, or have had one in the past",
        "Yes, I have a disability",
        "Yes"
      ],
      no: [
        "No, I do not have a disability and have not had one in the past",
        "No, I do not have a disability",
        "No"
      ],
      decline: ["I do not want to answer", "I do not wish to answer", "Prefer not to say"]
    },
    howDidYouHear: {
      "Job Board": [
        "Job Board",
        "Job board",
        "Online Job Board",
        "Indeed",
        "LinkedIn",
        "Internet Search",
        "Other Job Board",
        "External Job Board",
        "Careers Site",
        "Company Careers Site"
      ],
      LinkedIn: ["LinkedIn", "Linkedin", "LinkedIn.com"],
      Indeed: ["Indeed", "Indeed.com"],
      "Internet Search": ["Internet Search", "Search Engine", "Google", "Online Search"],
      "Company Website": [
        "Company Website",
        "Company Career Site",
        "Career Site",
        "Careers at dentsu",
        "Careers Website",
        "Employer Website"
      ],
      Referral: ["Employee Referral", "Referral", "Referred by Employee", "Friend or Family"],
      Recruiter: ["Recruiter", "Agency", "Staffing Agency", "Third Party"],
      Other: ["Other", "Other Source", "Prefer not to say"]
    },
    selfIdentifyLanguage: {
      English: ["English", "EN", "en"]
    },
    englishLevel: {
      A1: ["A1"],
      A2: ["A2"],
      B1: ["B1"],
      B2: ["B2"],
      C1: ["C1", "C1 Advanced", "Advanced"],
      C2: ["C2", "C2 Proficiency", "Proficient"],
      native: ["Native", "Native / bilingual", "Bilingual", "Fluent"]
    },
    highestDegree: {
      high_school: ["High School", "High School Diploma", "GED"],
      associate: ["Associate", "Associate's", "Associates"],
      bachelor: ["Bachelor", "Bachelor's", "Bachelors", "BS", "BA"],
      master: ["Master", "Master's", "Masters", "MS", "MA", "MBA"],
      doctorate: ["Doctorate", "PhD", "Ph.D.", "Doctoral"],
      other: ["Other"]
    },
    phoneDeviceType: {
      mobile: ["Mobile", "Cell", "Cell Phone", "Mobile Phone", "Smartphone"],
      home: ["Home", "Home Phone", "Landline"],
      work: ["Work", "Work Phone", "Business"]
    }
  };

  const YES_VALUES = new Set(["yes", "y", "true", "1"]);
  const NO_VALUES = new Set(["no", "n", "false", "0"]);

  function normalize(text) {
    return String(text || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  /** Collapse "u s citizen" ↔ "us citizen" so Greenhouse labels match profile values. */
  function normalizeLoose(text) {
    return normalize(text).replace(/\b([a-z]) (?=[a-z]\b)/g, "$1");
  }

  function citizenshipToken(value) {
    const v = normalizeLoose(value);
    if (!v) return "";
    if (/prefer not|decline|do not wish|don't wish/.test(v)) return "prefer_not";
    if (/permanent resident|green card|\blpr\b/.test(v)) return "permanent_resident";
    if (/visa holder|\bh ?1b\b|work visa|other visa/.test(v)) return "visa_holder";
    if (/ead|employment authorization|non citizen authorized|authorized to work/.test(v)) {
      return "work_auth";
    }
    if (/citizen/.test(v) && !/non citizen/.test(v)) return "us_citizen";
    if (/^(yes|y|true|1)$/.test(v)) return "us_citizen";
    return "";
  }

  function expandValueCandidates(key, value) {
    const raw = String(value ?? "").trim();
    if (!raw) return [];
    // EEO: a decline-type profile value is no answer at all (ask instead), and the
    // per-key label lists never offer decline wording to the matcher.
    if (EEO_FILL_KEYS.has(key)) {
      if (isEeoDeclineToken(raw)) return [];
      return expandValueCandidatesRaw(key, raw).filter((c) => !isEeoDeclineText(c));
    }
    return expandValueCandidatesRaw(key, raw);
  }

  // @pure-begin degree-level (tests/autofill-degree-level.test.js runs this block alone)
  const DEGREE_LEVEL_LABELS = {
    doctorate: ["Doctorate", "Doctoral Degree", "Doctorate Degree", "PhD", "Ph.D.", "Doctor of Philosophy"],
    master: ["Master's Degree", "Masters Degree", "Master's", "Masters", "Master", "Graduate Degree"],
    bachelor: ["Bachelor's Degree", "Bachelors Degree", "Bachelor's", "Bachelors", "Bachelor", "Bachelor Degree", "4 Year Degree", "Undergraduate Degree"],
    associate: ["Associate's Degree", "Associates Degree", "Associate's", "Associates", "Associate", "Associate Degree", "2 Year Degree"]
  };

  /** Degree-level option labels for a free-text degree ("B.S. in Computer Science" → Bachelor's …). */
  function degreeLevelCandidates(text) {
    const t = String(text || "")
      .toLowerCase()
      .replace(/[‘’`]/g, "'")
      .replace(/\s+/g, " ")
      .trim();
    if (!t) return [];
    const compact = t.replace(/\./g, "");
    let level = "";
    if (/\b(doctor(ate|al)?|ph ?d)\b/.test(compact) || /^(dsc|edd|dba)\b/.test(compact)) level = "doctorate";
    else if (/\bmaster'?s?\b/.test(t) || /^(ms|msc|ma|mba|meng|mtech|mca|mfa|mpa|mph|mis)\b/.test(compact)) level = "master";
    else if (/\bbachelor'?s?\b/.test(t) || /\bundergraduate degree\b/.test(t) || /^(bs|bsc|ba|be|btech|beng|bba|bca|bfa|bcom|bas)\b/.test(compact)) {
      level = "bachelor";
    } else if (/\bassociate'?s?\b/.test(t) || /^(aa|as|aas)\b/.test(compact)) level = "associate";
    return level ? [...DEGREE_LEVEL_LABELS[level]] : [];
  }
  // @pure-end degree-level

  function expandValueCandidatesRaw(key, raw) {
    const out = [raw];
    const map = VALUE_LABELS[key];
    if (map && map[raw]) {
      for (const label of map[raw]) {
        if (label && !out.includes(label)) out.push(label);
      }
    }
    if (key === "citizenship") {
      const token =
        citizenshipToken(raw) ||
        (YES_VALUES.has(normalize(raw)) ? "us_citizen" : "");
      if (token && map?.[token]) {
        for (const label of map[token]) {
          if (label && !out.includes(label)) out.push(label);
        }
      }
      // Also allow Yes on pure Yes/No citizenship questions (status labels still first).
      if (token === "us_citizen" && !out.some((c) => /^yes$/i.test(String(c).trim()))) {
        out.push("Yes");
      }
      out.sort((a, b) => {
        const aYn = /^(yes|no)$/i.test(String(a).trim()) ? 1 : 0;
        const bYn = /^(yes|no)$/i.test(String(b).trim()) ? 1 : 0;
        return aYn - bYn;
      });
    }
    if (key === "state") {
      const code = raw.toUpperCase();
      const full = US_STATE_LABELS[code];
      if (full && !out.includes(full)) out.push(full);
      const byName = Object.entries(US_STATE_LABELS).find(
        ([, label]) => normalize(label) === normalize(raw)
      );
      if (byName && !out.includes(byName[0])) out.push(byName[0]);
    }
    if (key === "earliestStartDate" && /^\d{2}\/\d{2}\/\d{4}$/.test(raw)) {
      // A start-date picker with choices ("Immediately", "2 weeks") takes the "immediately" option.
      for (const label of ["Immediately", "Immediate", "ASAP", "As soon as possible", "Now"]) {
        if (!out.includes(label)) out.push(label);
      }
    }
    if (key === "highestDegree") {
      // Level labels first: a degree picker matched "Other" for "Bachelor of Science in …".
      const levels = degreeLevelCandidates(raw);
      if (levels.length) {
        const rest = out.filter((c) => !levels.includes(c));
        out.length = 0;
        out.push(...levels, ...rest);
      }
    }
    if (key === "phoneCountryCode") {
      if (/united states|usa|\bus\b/i.test(raw)) {
        for (const label of [
          "United States of America (+1)",
          "United States (+1)",
          "US (+1)",
          "+1",
          "United States"
        ]) {
          if (!out.includes(label)) out.push(label);
        }
      }
    }
    if (/^(yes|no)$/i.test(raw) && key !== "citizenship") {
      const titled = raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase();
      if (!out.includes(titled)) out.push(titled);
    }
    return out;
  }

  function setNativeValue(el, value) {
    const proto =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
    try {
      if (descriptor?.set) descriptor.set.call(el, value);
      else el.value = value;
    } catch {
      return false;
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }

  /**
   * Workday (and similar React ATS) need focus + InputEvent + blur or the
   * controlled store ignores a silent value write.
   */
  function setReactFriendlyValue(el, value) {
    if (!el) return false;
    const str = String(value ?? "");
    try {
      el.focus?.({ preventScroll: true });
    } catch {
      try {
        el.focus?.();
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* ignore */
      }
    }
    const proto =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
    try {
      if (descriptor?.set) descriptor.set.call(el, str);
      else el.value = str;
    } catch {
      return false;
    }
    try {
      el.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          cancelable: true,
          composed: true,
          data: str,
          inputType: "insertText"
        })
      );
    } catch {
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
    el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    try {
      el.blur?.();
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
    return String(el.value || "") === str || Boolean(String(el.value || "").trim());
  }

  /** Keys that are free text even when Workday marks the control as combobox/typeahead. */
  const FREE_TEXT_FILL_KEYS = new Set([
    "firstName",
    "lastName",
    "middleName",
    "preferredName",
    "fullName",
    "email",
    "phone",
    "addressLine1",
    "addressLine2",
    "city",
    "cityState",
    "zipCode",
    "linkedinUrl",
    "portfolioUrl",
    "githubUrl",
    "currentEmployer",
    "currentJobTitle",
    "schoolName",
    "fieldOfStudy"
  ]);

  /**
   * Phone input with its own dial-code picker nearby (intl-tel-input flag, Greenhouse "Country +1"
   * react-select, a <select> of "+NN" codes): the number field wants national digits only.
   */
  function hasSeparateDialCodeControl(el) {
    if (!el) return false;
    if (el.closest?.(".iti, .intl-tel-input, [class*='PhoneInput'], [class*='phone-input']")) return true;
    let node = el.parentElement;
    for (let depth = 0; node && depth < 4; depth += 1, node = node.parentElement) {
      if (node.querySelector?.(".iti__selected-dial-code, .iti__flag-container, .selected-dial-code")) return true;
      for (const c of node.querySelectorAll?.("select, [role='combobox'], input, [class*='single-value']") || []) {
        if (c === el) continue;
        const text = c.tagName === "SELECT"
          ? [...c.options].slice(0, 40).map((o) => o.textContent).join(" ")
          : `${c.value || ""} ${c.textContent || ""} ${c.id || ""} ${c.getAttribute?.("aria-label") || ""}`;
        if (/(^|\s)\+\d{1,4}\b/.test(text) || /\b(country|dial)[ _-]?code\b/i.test(text)) return true;
      }
      if (node.matches?.("fieldset, form, [class*='field-wrapper'], [class*='application--question']")) break;
    }
    return false;
  }

  // @pure-begin gravity-name (tests/autofill-gravity-name.test.js runs this block alone)
  /**
   * Gravity Forms Name sub-input → profile key (Turnberry #140). The wrapper span carries
   * name_first / name_middle / name_last; the input name is input_<field>.<n> (3 first, 4 middle,
   * 6 last; 2 prefix, 8 suffix → no key). Called only for inputs inside a Gravity name container.
   */
  function gravityNameSubKey(d = {}) {
    const byClass = /\bname_(first|middle|last|prefix|suffix)\b/.exec(String(d.containerClass || ""));
    let part = byClass ? byClass[1] : "";
    if (!part) {
      const byName = /^input_\d+\.(\d)$/.exec(String(d.name || ""));
      part = byName ? { 2: "prefix", 3: "first", 4: "middle", 6: "last", 8: "suffix" }[byName[1]] || "" : "";
    }
    return { first: "firstName", middle: "middleName", last: "lastName" }[part] || null;
  }
  // @pure-end gravity-name

  /** DOM facts for looksLikeMaskedPhone (pure block phone-dial). */
  function maskedPhoneFacts(el) {
    const attrNames = el?.getAttributeNames?.() || [];
    return {
      placeholder: el?.getAttribute?.("placeholder") || "",
      dataMask: el?.getAttribute?.("data-mask") || el?.getAttribute?.("data-inputmask-mask") || "",
      maxLength: el?.maxLength > 0 ? el.maxLength : 0,
      className: typeof el?.className === "string" ? el.className : "",
      hasMaskAttr: attrNames.some((n) => /^(data-inputmask|data-imask|data-cleave|data-mask|x-mask)/i.test(n)),
      inGravityPhone: Boolean(el?.closest?.(".ginput_container_phone, .gfield--type-phone"))
    };
  }

  /**
   * After typing a US phone the digits read back must be the 10 we meant. A mask that shifted them
   * ("(170) 370-5218") → clear and type the formatted 10 digits, then the bare digits; still wrong →
   * not filled (the empty/required check flags it).
   */
  async function verifyPhoneReadBack(el, typed) {
    const national = usNationalPhone(typed);
    if (!national) return true;
    await sleep(60);
    if (phoneReadBackMatches(national, el.value)) return true;
    for (const attempt of [formatPhoneForWorkday(national), national]) {
      setReactFriendlyValue(el, "");
      setReactFriendlyValue(el, attempt);
      await sleep(60);
      if (phoneReadBackMatches(national, el.value)) return true;
    }
    setReactFriendlyValue(el, ""); // never leave shifted digits behind
    return false;
  }

  /** US national phone for Workday (country code is a separate control). */
  function formatPhoneForWorkday(raw) {
    const digits = String(raw || "").replace(/\D/g, "");
    if (!digits) return "";
    let national = digits;
    if (national.length === 11 && national.startsWith("1")) national = national.slice(1);
    if (national.length > 10) national = national.slice(-10);
    if (national.length !== 10) return national;
    return `(${national.slice(0, 3)}) ${national.slice(3, 6)}-${national.slice(6)}`;
  }

  /** US ZIP → ##### or #####-####; returns "" if unusable. */
  function formatZipForWorkday(raw, country = "") {
    const s = String(raw || "").trim();
    const isUs =
      !country ||
      /^(us|usa|united states|united states of america)$/i.test(String(country).trim());
    if (!isUs) return s;
    const digits = s.replace(/\D/g, "");
    if (digits.length === 5) return digits;
    if (digits.length === 9) return `${digits.slice(0, 5)}-${digits.slice(5)}`;
    if (/^\d{5}(-\d{4})?$/.test(s)) return s;
    return "";
  }

  function setNativeChecked(el, checked) {
    if (!el || el.disabled) return false;
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "checked");
    try {
      if (descriptor?.set) descriptor.set.call(el, Boolean(checked));
      else el.checked = Boolean(checked);
    } catch {
      el.checked = Boolean(checked);
    }
    el.dispatchEvent(new Event("click", { bubbles: true }));
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return Boolean(el.checked) === Boolean(checked);
  }

  const DATE_LIKE_TYPES = new Set(["date", "month", "week", "time", "datetime-local"]);

  function toDateParts(raw) {
    const s = String(raw || "").trim();

    let m = s.match(/^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/);
    if (m) {
      return { year: m[1], month: m[2].padStart(2, "0"), day: (m[3] || "01").padStart(2, "0") };
    }

    m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
    if (m) {
      return { year: m[3], month: m[1].padStart(2, "0"), day: m[2].padStart(2, "0") };
    }

    // Only attempt free-form parsing when a 4-digit year is present, so values
    // like "5" are not silently reinterpreted as a date by the Date constructor.
    if (/\b\d{4}\b/.test(s)) {
      const parsed = Date.parse(s);
      if (!Number.isNaN(parsed)) {
        const d = new Date(parsed);
        return {
          year: String(d.getFullYear()),
          month: String(d.getMonth() + 1).padStart(2, "0"),
          day: String(d.getDate()).padStart(2, "0")
        };
      }
    }

    return null;
  }

  function withinInputRange(el, type, value) {
    const min = el.getAttribute("min");
    const max = el.getAttribute("max");
    if (!min && !max) return true;

    if (type === "number" || type === "range") {
      const n = Number(value);
      if (!Number.isFinite(n)) return false;
      if (min && Number.isFinite(Number(min)) && n < Number(min)) return false;
      if (max && Number.isFinite(Number(max)) && n > Number(max)) return false;
      return true;
    }

    // ISO date/time strings compare correctly as plain strings.
    if (min && value < min) return false;
    if (max && value > max) return false;
    return true;
  }

  /**
   * Reshape a profile answer into something the input type can actually store.
   * Returns null when the value cannot be represented, so the caller skips the
   * field instead of asking the browser to parse an invalid value.
   */
  function coerceValueForInput(el, rawValue) {
    const type = (el.type || "text").toLowerCase();
    const raw = String(rawValue ?? "").trim();
    if (!raw) return null;

    let out = raw;

    if (DATE_LIKE_TYPES.has(type)) {
      if (type === "time") {
        const m = raw.match(/^(\d{1,2}):(\d{2})(:\d{2})?$/);
        out = m ? `${m[1].padStart(2, "0")}:${m[2]}${m[3] || ""}` : null;
      } else if (type === "week") {
        out = /^\d{4}-W\d{2}$/i.test(raw) ? raw.toUpperCase() : null;
      } else {
        const parts = toDateParts(raw);
        if (!parts) {
          out = null;
        } else if (type === "month") {
          out = `${parts.year}-${parts.month}`;
        } else if (type === "date") {
          out = `${parts.year}-${parts.month}-${parts.day}`;
        } else {
          out = `${parts.year}-${parts.month}-${parts.day}T09:00`;
        }
      }
    } else if (type === "number" || type === "range") {
      const m = raw.replace(/,/g, "").match(/-?\d+(\.\d+)?/);
      out = m ? m[0] : null;
    } else if (type === "color") {
      out = /^#[0-9a-f]{6}$/i.test(raw) ? raw : null;
    } else if (type === "email") {
      out = /\S+@\S+\.\S+/.test(raw) ? raw : null;
    } else if (type === "url") {
      if (/^https?:\/\/\S+$/i.test(raw)) out = raw;
      else if (/^[\w.-]+\.[a-z]{2,}(\/\S*)?$/i.test(raw)) out = `https://${raw}`;
      else out = null;
    }

    if (out == null) return null;
    if (!withinInputRange(el, type, out)) return null;
    return out;
  }

  function cleanLabelText(text) {
    return String(text || "")
      .replace(/\b\d+\s*\/\s*\d{2,5}\b/g, " ")
      .replace(/\bcharacters?\s*(remaining|left)?\b/gi, " ")
      .replace(/^\s*[\u2022*·•]+\s*/, "")
      .replace(/\s*\*\s*$/, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function isBareChoiceOptionLabel(text) {
    return /^(yes|no|y|n|true|false|agree|disagree|i agree|i do not agree)$/i.test(
      cleanLabelText(text)
    );
  }

  /** Follow-up multi-selects like "If Yes, select the government agency…" — leave blank is fine. */
  function isConditionalFollowUpLabel(text) {
    const t = normalize(text);
    if (!t) return false;
    if (/^if yes\b/.test(t)) return true;
    if (/\bselect the (government )?agency\b/.test(t)) return true;
    if (/\bcheck all that apply\b/.test(t) && /\b(agency|department|federal)\b/.test(t)) return true;
    return false;
  }

  function dismissOpenMenus() {
    // Soft dismiss only — never body.click()/mousedown. Those steal focus and make
    // the caret/pointer feel like it jumps while the user is typing on the form.
    try {
      const active = document.activeElement;
      if (
        active &&
        active !== document.body &&
        (isReactSelectInput(active) ||
          looksLikeCombobox(active) ||
          active.getAttribute?.("aria-expanded") === "true")
      ) {
        active.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true })
        );
      }
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
    try {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true })
      );
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
  }

  function readReactSelectValue(el) {
    if (!el) return "";
    const root =
      getReactSelectRoot(el) ||
      el.closest?.(".select__control")?.parentElement ||
      el.closest?.("[class*='select__control']")?.parentElement ||
      el.closest?.("[class*='select-container'], [class*='Select-control'], .select__value-container")?.parentElement;
    const selected = cleanLabelText(
      root?.querySelector?.(
        ".select__single-value, .select__multi-value__label, [class*='select__single-value'], [class*='Select-value-label'], [class*='singleValue']"
      )?.textContent || ""
    );
    if (!selected || /^select\.\.\.?$/i.test(selected) || /^please select$/i.test(selected)) {
      return "";
    }
    return selected;
  }

  /** Current answer for text / select / combobox (includes React-Select chips). */
  function readControlCurrentValue(el) {
    if (!el) return "";
    let currentValue = readFilledAnswer(el);
    if (!currentValue && (isReactSelectInput(el) || looksLikeCombobox(el) || inferFieldType(el) === "select")) {
      currentValue = readReactSelectValue(el);
    }
    // Greenhouse / custom selects sometimes mirror the chosen text in a sibling. Typed inputs
    // (phone beside a country-code select) never borrow it (Ashby 12-04).
    if (
      !currentValue &&
      selectMirrorAppliesTo({
        tag: el.tagName,
        type: el.type,
        role: el.getAttribute?.("role"),
        popup: el.getAttribute?.("aria-haspopup"),
        selectLike: isReactSelectInput(el) || looksLikeCombobox(el)
      })
    ) {
      const wrap =
        el.closest?.(".select, .select-shell, [data-provides='select'], [class*='select']") || el.parentElement;
      const mirror = cleanLabelText(
        wrap?.querySelector?.(
          ".select__single-value, [class*='select__single-value'], [aria-selected='true'], .selected-value"
        )?.textContent || ""
      );
      if (mirror && !/^select\.\.\.?$/i.test(mirror) && !isPlaceholderFieldLabel(mirror)) {
        currentValue = mirror;
      }
    }
    return currentValue;
  }

  /** Strip open-menu chrome ("Select... Yes No") from scanned question labels. */
  function sanitizeFieldLabel(label) {
    let t = cleanLabelText(label);
    if (!t) return "";
    t = t.replace(/\*?\s*Select\.\.\.?/gi, " ");
    t = t.replace(/\bYes\s*No\b/gi, " ");
    t = t.replace(/\s{2,}/g, " ").trim();
    return cleanLabelText(t);
  }

  /** Match-source priority when collapsing duplicate scan rows. */
  function matchSourceRank(src) {
    const order = {
      filled: 60,
      credential: 55,
      profile: 50,
      bank: 40,
      extra: 35,
      optional: 20,
      unmatched: 10
    };
    return order[src] || 0;
  }

  const OPTIONAL_EMPTY_PROFILE_KEYS = new Set([
    "addressLine2",
    "middleName",
    "preferredName",
    "selfIdentifyLanguage",
    "portfolioUrl",
    "githubUrl",
    "phoneDeviceType",
    "phoneCountryCode"
  ]);

  const REQUIRED_CONTACT_PROFILE_KEYS = new Set([
    "firstName",
    "lastName",
    "email",
    "phone",
    "addressLine1",
    "city",
    "state",
    "zipCode",
    "country"
  ]);

  function isPasswordFieldLabel(label) {
    return /\b(password|passcode|retype password|confirm password|choose password|new password|current password)\b/i.test(
      String(label || "")
    );
  }

  function isPasswordLikeControl(type, label) {
    const t = String(type || "").toLowerCase();
    if (t === "password") return true;
    return isPasswordFieldLabel(label);
  }

  function classifyEmptyProfileKey(profileKey, { required = false } = {}) {
    const key = String(profileKey || "").trim();
    if (!key) return "unmatched";
    if (OPTIONAL_EMPTY_PROFILE_KEYS.has(key)) return "optional";
    if (!required && !REQUIRED_CONTACT_PROFILE_KEYS.has(key)) return "optional";
    return "unmatched";
  }

  function dedupeScanFields(fields = []) {
    const bestByLabel = new Map();
    for (const row of fields) {
      if (!row) continue;
      const label = sanitizeFieldLabel(row.label || "");
      if (!label || label.length < 2) continue;
      const norm = normalize(label);
      if (!norm) continue;
      const next = { ...row, label: label.slice(0, 200) };
      const prev = bestByLabel.get(norm);
      if (!prev) {
        bestByLabel.set(norm, next);
        continue;
      }
      const prevRank = matchSourceRank(prev.matchSource);
      const nextRank = matchSourceRank(next.matchSource);
      if (nextRank > prevRank) bestByLabel.set(norm, next);
      else if (nextRank === prevRank && (next.options?.length || 0) > (prev.options?.length || 0)) {
        bestByLabel.set(norm, next);
      }
    }
    return [...bestByLabel.values()];
  }

  /** Option labels for a multi-checkbox question that shares one parent label. */
  function collectCheckboxGroupOptionLabels(questionNorm) {
    if (!questionNorm) return [];
    const out = [];
    const seen = new Set();
    for (const el of document.querySelectorAll('input[type="checkbox"]')) {
      try {
        const style = window.getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden") continue;
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* ignore */
      }
      if (el.disabled) continue;
      const q = normalize(displayQuestionLabel(el) || labelTextForControl(el) || "");
      if (q !== questionNorm) continue;
      const opt = cleanLabelText(radioOptionLabel(el) || el.value || "");
      if (!opt || isBareChoiceOptionLabel(opt)) continue;
      // Skip if option text is basically the whole question repeated.
      if (normalize(opt) === questionNorm) continue;
      const n = normalize(opt);
      if (!n || seen.has(n)) continue;
      seen.add(n);
      out.push(opt);
      if (out.length >= 40) break;
    }
    return out;
  }

  function isTrackingNoiseLabel(text) {
    const raw = cleanLabelText(text);
    if (!raw) return true;
    if (
      /^(id|ev|dl|rl|if|ts|iw|sw|sh|ec|fbp|ler|cdl|aems|uid|uuid|sid|cid|gid|pid|tid|rid)$/i.test(raw)
    ) {
      return true;
    }
    if (
      /\b(udff|audff|ncudff|cudff|buttonfeatures|formfeatures|pagefeatures|buttontext|pixel|fbclid|gclid|fbp|fbc)\b/i.test(
        raw
      )
    ) {
      return true;
    }
    if (/^cd\s+\w+/i.test(raw) && raw.length < 48) return true;
    // Short tracker tokens only. Multi-word labels such as "First Name" are real fields.
    if (!/[?]/.test(raw) && raw.length <= 12) {
      const words = raw.split(/\s+/).filter(Boolean);
      const crumbs = words.length > 1 && words.every((word) => word.length <= 3);
      const token = words.length === 1 && words[0].length <= 5;
      if (
        (crumbs || token) &&
        !/^(dob|ssn|url|zip|city|name|email|phone|race|sex)$/i.test(raw)
      ) {
        return true;
      }
    }
    return false;
  }

  // @pure-begin phone-widget-search (tests/autofill-phone-widget-search.test.js runs this block alone)
  /**
   * intl-tel-input's country search box ("#iti-0__search-input", Greenhouse 2026-12-02 Strata
   * #181): never a form field. The phone number was typed into it, and its open country list
   * (role=option) then answered every later react-select (Country, Location, EEO left empty).
   */
  function isPhoneWidgetSearchAttrs({ id = "", className = "", ariaControls = "" } = {}) {
    if (/^iti-\d+__search-input$/i.test(String(id || ""))) return true;
    if (/(^|\s)iti__search-input(\s|$)/.test(String(className || ""))) return true;
    return /^iti-\d+__country-listbox$/i.test(String(ariaControls || "").trim());
  }

  /** intl-tel-input country-list option ids / classes. */
  function isPhoneWidgetOptionAttrs({ id = "", className = "" } = {}) {
    if (/^iti-\d+__item-/i.test(String(id || ""))) return true;
    return /(^|\s)iti__country(\s|$)/.test(String(className || ""));
  }
  // @pure-end phone-widget-search

  const PHONE_WIDGET_DROPDOWN_SEL = ".iti__dropdown-content, .iti__country-list, .iti__search-input";

  function isPhoneWidgetSearchInput(el) {
    if (!el) return false;
    if (
      isPhoneWidgetSearchAttrs({
        id: el.id,
        className: typeof el.className === "string" ? el.className : "",
        ariaControls: el.getAttribute?.("aria-controls") || ""
      })
    ) {
      return true;
    }
    try {
      return Boolean(el.closest?.(PHONE_WIDGET_DROPDOWN_SEL));
    } catch {
      return false;
    }
  }

  function isPhoneWidgetOption(node) {
    if (!node) return false;
    if (isPhoneWidgetOptionAttrs({ id: node.id, className: typeof node.className === "string" ? node.className : "" })) {
      return true;
    }
    try {
      return Boolean(node.closest?.(".iti__country-list, .iti__dropdown-content, [id^='iti-'][id$='__country-listbox']"));
    } catch {
      return false;
    }
  }

  function isTrackingNoiseControl(el, label = "") {
    if (isPhoneWidgetSearchInput(el)) return true;
    // Only treat a non-empty label as noise — empty string must NOT blacklist real inputs.
    if (label && isTrackingNoiseLabel(label)) return true;
    const nameId = `${el?.name || ""} ${el?.id || ""} ${el?.getAttribute?.("autocomplete") || ""}`
      .replace(/[\[\]_.-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    // Breezy names its placeholder-only Full Name input "cName" (a short token that reads as a
    // tracker id). A placeholder that names an identity field wins over the name/id check.
    const identityPlaceholder = placeholderIdentityKey(el?.getAttribute?.("placeholder") || "");
    if (nameId && !identityPlaceholder && isTrackingNoiseLabel(nameId)) return true;
    if (el?.getAttribute?.("aria-hidden") === "true") return true;
    if (el?.closest?.('[aria-hidden="true"], [hidden], noscript, template')) return true;
    // React-Select keeps a tiny absolute input inside a visible control — never drop those.
    if (el?.closest?.(".select__control, [class*='select__control'], [class*='react-select']")) {
      return false;
    }
    try {
      const style = window.getComputedStyle(el);
      if (Number(style.opacity) === 0 && !isReactSelectInput(el) && !looksLikeCombobox(el)) {
        return true;
      }
      if (style.position === "absolute" || style.position === "fixed") {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 1 && rect.height <= 1) return true;
        if (rect.bottom < 0 || rect.right < 0 || rect.top > window.innerHeight + 800) return true;
      }
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
    return false;
  }

  function labelTextForControl(el) {
    const parts = [];
    if (el.id) {
      try {
        const byFor = labelByForId(el);
        if (byFor) parts.push(byFor.textContent || "");
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* ignore invalid id */
      }
    }
    const wrapping = el.closest("label");
    if (wrapping) parts.push(wrapping.textContent || "");
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      for (const id of labelledBy.split(/\s+/)) {
        const node = document.getElementById(id);
        if (node) parts.push(node.textContent || "");
      }
    }
    parts.push(el.getAttribute("aria-label") || "");
    parts.push(el.getAttribute("placeholder") || "");
    parts.push(el.getAttribute("name") || "");
    parts.push(el.getAttribute("autocomplete") || "");
    const prev = el.previousElementSibling;
    if (prev && /LABEL|SPAN|DIV|P|LEGEND/i.test(prev.tagName)) {
      parts.push(prev.textContent || "");
    }
    // Walk up a few parents for ATS question wrappers (Ashby / Greenhouse).
    let parent = el.parentElement;
    for (let i = 0; i < 4 && parent; i += 1) {
      const heading = parent.querySelector(
        ":scope > label, :scope > legend, :scope > p, :scope > span, :scope > div > label"
      );
      if (heading && heading !== el) parts.push(heading.textContent || "");
      const q = parent.getAttribute?.("data-question") || parent.getAttribute?.("aria-label");
      if (q) parts.push(q);
      parent = parent.parentElement;
    }
    const fieldset = el.closest("fieldset");
    if (fieldset) {
      const legend = fieldset.querySelector("legend");
      if (legend) parts.push(legend.textContent || "");
    }
    return normalize(parts.join(" "));
  }

  function aliasMatchesLabel(aliasNorm, labelNorm) {
    if (!aliasNorm || !labelNorm) return false;
    const escaped = aliasNorm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Whole words only. "state" must not match "states" inside "United States".
    return new RegExp(`(^|\\s)${escaped}(\\s|$)`).test(labelNorm);
  }

  function textFromLabelElement(labelEl) {
    if (!labelEl) return "";
    const clone = labelEl.cloneNode(true);
    clone
      .querySelectorAll(
        "input, select, textarea, [role='radio'], [role='checkbox'], [role='radiogroup'], [data-automation-id='radioGroup'], [data-automation-id='radioBtn']"
      )
      .forEach((node) => node.remove());
    return cleanLabelText(String(clone.textContent || "").replace(/[*✱]/g, " ")).replace(
      /\s+yes\s+no\s*$/i,
      ""
    );
  }

  function isPageChromeLabel(text) {
    const t = cleanLabelText(text).replace(/^\*\s*/, "");
    if (!t) return true;
    if (/^indicates a required field$/i.test(t)) return true;
    if (/\b(completed step|current step|step \d+ of \d+)\b/i.test(t)) return true;
    if (/\b(search for jobs|candidate home|job alerts)\b/i.test(t)) return true;
    // Header account menu: "English" + "Settings" + the signed-in email, often glued together.
    if (/english/i.test(t) && /settings/i.test(t)) return true;
    if (/@/.test(t) && !/^(e-?mail|email address)\b/i.test(t)) return true;
    return false;
  }

  function isPageChromeControl(el) {
    if (!el?.closest) return false;
    return Boolean(
      el.closest(
        "header, nav, [role='banner'], [role='navigation'], [data-automation-id*='progress'], [data-automation-id*='Progress'], [data-automation-id*='wizard'], [data-automation-id*='Wizard']"
      )
    );
  }

  /**
   * Extract the question/field label above a control (Workday legend/label, fieldset,
   * formField containers, aria-labelledby, etc.).
   */
  function questionLabelForControl(el) {
    // Unlabeled address sub-fields (JazzHR: City / State/Province / Postal under one "Address" label)
    // are named only by their placeholder; otherwise nearestOwnFieldLabel returns the group's
    // "Address" and all three get the street. Checked before the nearest-label walk.
    const ph = cleanLabelText(el.getAttribute?.("placeholder") || "");
    if (
      ph &&
      ph.length <= 30 &&
      /^(city|town|state|province|state ?\/ ?province|postal|postal code|zip|zip ?code|zip ?\/ ?postal code|county|country)$/i.test(ph) &&
      !el.getAttribute("aria-label") &&
      !el.getAttribute("aria-labelledby")
    ) {
      let hasForLabel = false;
      try {
        hasForLabel = Boolean(el.id && labelByForId(el));
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* ignore */
      }
      if (!hasForLabel && !el.closest?.("label")) return ph;
    }

    // Gravity Forms radio groups (Gender / Race, `input_6` / `input_8`): each radio's sibling
    // <label> is the OPTION ("Male", "Two or more races"); the question is the field's
    // `.gfield_label` (legend or label), so gender / race never mapped.
    if (String(el.type || "").toLowerCase() === "radio") {
      const gfield = el.closest?.(".gfield");
      const gLabel = gfield?.querySelector?.(".gfield_label");
      if (gLabel && !gLabel.contains(el)) {
        const q = gravityChoiceQuestion(textFromLabelElement(gLabel));
        if (q) return q;
      }
    }

    const own = nearestOwnFieldLabel(el) || longOwnLabelFor(el);
    if (own) return own;

    const candidates = [];

    if (el.id) {
      try {
        const byFor = labelByForId(el);
        if (byFor) candidates.push(cleanLabelText(byFor.textContent));
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* ignore */
      }
    }

    const fieldset = el.closest("fieldset");
    if (fieldset) {
      const legend = fieldset.querySelector(":scope > legend");
      if (legend) candidates.push(cleanLabelText(legend.textContent));
    }

    // Workday / generic ATS: label or legend inside the same form-field wrapper.
    let container = el.parentElement;
    for (let i = 0; i < 8 && container; i += 1) {
      const autoId = String(container.getAttribute?.("data-automation-id") || "");
      const isFormBlock =
        /formfield|form-field|formField|question|applicationquestion|multiselect/i.test(autoId) ||
        container.tagName === "FIELDSET";

      if (isFormBlock) {
        for (const labelEl of container.querySelectorAll(
          ':scope > label, :scope > legend, [data-automation-id="formLabel"], [data-automation-id*="formLabel"], label[data-automation-id]'
        )) {
          const t = textFromLabelElement(labelEl);
          if (t.length >= 8 && !isPageChromeLabel(t) && !isBareChoiceOptionLabel(t)) return t;
        }
      }

      const prev = container.previousElementSibling;
      if (prev && /^(LABEL|LEGEND|P|SPAN|DIV|H\d)$/i.test(prev.tagName)) {
        const t = cleanLabelText(prev.textContent);
        const isLabelTag = /^(LABEL|LEGEND)$/i.test(prev.tagName);
        if (t.length >= 8 && t.length <= (isLabelTag ? 400 : 80) && t.length <= 900) candidates.push(t);
      }
      container = container.parentElement;
    }

    // Walk up: direct-child label/legend in each ancestor.
    let node = el.parentElement;
    for (let i = 0; i < 6 && node; i += 1) {
      for (const labelEl of node.querySelectorAll(":scope > label, :scope > legend")) {
        if (labelEl.contains(el)) continue;
        candidates.push(cleanLabelText(labelEl.textContent));
      }
      const prev = el.previousElementSibling;
      if (prev && /^(LABEL|LEGEND|P|SPAN|DIV|H\d)$/i.test(prev.tagName)) {
        candidates.push(cleanLabelText(prev.textContent));
      }
      node = node.parentElement;
    }

    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      for (const id of labelledBy.split(/\s+/)) {
        const labelNode = document.getElementById(id);
        if (labelNode) candidates.push(cleanLabelText(labelNode.textContent));
      }
    }
    const aria = cleanLabelText(el.getAttribute("aria-label") || "");
    if (aria) candidates.push(aria);

    const short = [];
    const rest = [];
    for (const c of candidates) {
      const t = cleanLabelText(c);
      if (!t || t.length < 3 || t.length > 220) continue;
      if (isPageChromeLabel(t) || isBareChoiceOptionLabel(t)) continue;
      if (/^(select one|select|please select|choose|--)(\.{3}|…)?$/i.test(t)) continue;
      if (t.length <= 80) short.push(t);
      else rest.push(t);
    }
    if (short.length) return short[0];
    return rest[0] || "";
  }

  /**
   * A long question in the control's own <label for> (Affirm / Greenhouse 2026-12-24: the 123-character
   * future-sponsorship question lost to the "Select..." placeholder and the field was never filled).
   * Radio / checkbox labels are options, not questions.
   */
  function longOwnLabelFor(el) {
    if (!el?.id || /^(radio|checkbox)$/i.test(el.type || "")) return "";
    let t = "";
    try {
      t = textFromLabelElement(labelByForId(el));
    } catch (err) {
      globalThis.__bbSwallow?.(err);
    }
    return t.length > 80 && t.length <= 400 && !isPageChromeLabel(t) ? t : "";
  }

  /** Label that belongs to this control, not a later question on the same page. */
  function nearestOwnFieldLabel(el) {
    const wrapping = el.closest?.("label");
    if (wrapping) {
      const wrapText = textFromLabelElement(wrapping);
      if (
        wrapText &&
        wrapText.length >= 2 &&
        wrapText.length <= 120 &&
        !isPageChromeLabel(wrapText) &&
        !isBareChoiceOptionLabel(wrapText)
      ) {
        return wrapText;
      }
    }
    let node = el.parentElement;
    for (let i = 0; i < 5 && node; i += 1) {
      const controls = node.querySelectorAll("input, textarea, select");
      if (controls.length > 4) break;
      const labels = node.querySelectorAll(":scope > label, :scope > legend");
      for (const labelEl of labels) {
        if (labelEl.contains(el)) continue;
        const t = textFromLabelElement(labelEl);
        if (
          t &&
          t.length >= 2 &&
          t.length <= 120 &&
          !isPageChromeLabel(t) &&
          !isBareChoiceOptionLabel(t)
        ) {
          return t;
        }
      }
      const sib = i === 0 ? el.previousElementSibling : null;
      if (sib && /^(LABEL|LEGEND|P|SPAN|DIV|H[1-6])$/i.test(sib.tagName)) {
        const t = textFromLabelElement(sib);
        if (
          t &&
          t.length >= 2 &&
          t.length <= 80 &&
          !isPageChromeLabel(t) &&
          !isBareChoiceOptionLabel(t)
        ) {
          return t;
        }
      }
      node = node.parentElement;
    }
    return "";
  }

    function matchApplicantKey(labelNorm, primaryLabelNorm = "") {
    const primary = primaryLabelNorm || labelNorm;
    if (!primary && !labelNorm) return null;
    // "Previously worked for / with <company> or its affiliates?" → standard No (Indeed #20 got Yes).
    if (priorEmploymentQuestion(primary)) {
      return workdayPolicyAllowsKey("workedForCompanyBefore") ? "workedForCompanyBefore" : null;
    }
    // At-will employment acknowledgement → the affirmative option (standard answer).
    if (atWillAcknowledgementQuestion(primary)) return "atWillAcknowledge";
    // SMS / text opt-in: the person's smsConsent ("yes" only when the resolved profile says Yes).
    if (smsConsentQuestion(primary)) {
      return workdayPolicyAllowsKey("smsConsent") ? "smsConsent" : null;
    }

    let best = null;
    let bestScore = 0;

    for (const key of FIELD_MATCH_ORDER) {
      const aliases = FIELD_ALIASES[key];
      if (!aliases) continue;
      for (const alias of aliases) {
        const a = normalize(alias);
        if (!a) continue;
        const onPrimary = primary && aliasMatchesLabel(a, primary);
        const onFull = labelNorm && aliasMatchesLabel(a, labelNorm);
        if (!onPrimary && !onFull) continue;

        // Prefer matches on the direct field label over section headers.
        let score = a.length + (onPrimary ? 1000 : 0);

        // City/state/zip must win over a short "Address" label, not over a long question.
        if (["city", "state", "zipCode", "addressLine2"].includes(key)) {
          const words = String(primary || "").split(" ").filter(Boolean).length;
          if (words > 0 && words <= 6) score += 200;
        }
        // "Current City, State" names both: the combined key beats city / state alone.
        if (key === "cityState" && onPrimary) score += 400;
        if (key === "addressLine1" && /\b(line 1|street|address 1|home address)\b/.test(primary)) {
          score += 150;
        }
        if (key === "phone" && /\b(extension|device type|country phone code|phone code)\b/.test(primary)) {
          continue;
        }
        if (
          (key === "lastName" || key === "firstName") &&
          /\bfirst\b/.test(primary) &&
          /\blast name\b/.test(primary)
        ) {
          continue;
        }
        // "Who referred you? Enter their first and last name" asks for someone else's name.
        if (
          ["fullName", "firstName", "lastName", "middleName", "preferredName", "signatureName"].includes(key) &&
          /\b(referred|referrer|referral|referring)\b/.test(primary)
        ) {
          continue;
        }
        // "Referral Name or URL" / "Who referred you?" asks for a person or a link, not the source
        // ("Job Board" went into Lever's optional referral box, 2026-12-04).
        if (key === "howDidYouHear" && isReferralPersonOrLinkLabel(primary)) continue;
        if (key === "workAuthorized" && /\bsponsorship\b/.test(primary) && !isAuthorizedWithoutSponsorship(primary)) continue;
        if (key === "needsSponsorship" && isAuthorizedWithoutSponsorship(primary)) continue;
        if (key === "workAuthorized" && /\bcitizen/.test(primary)) continue;
        if (key === "citizenship" && asksSponsorshipNotCitizenship(primary)) continue;
        if (key === "citizenship" && /\b(authorized|eligible)\b/.test(primary) && /\bwork\b/.test(primary) && !/\bcitizen/.test(primary)) {
          continue;
        }
        if (key === "needsSponsorship" && /\beligible to work\b/.test(primary) && !/\bsponsorship\b/.test(primary)) {
          continue;
        }
        // Background / drug: only CONSENT questions (standard answer Yes), never history ones.
        if (
          (key === "backgroundCheckConsent" || key === "drugTestConsent") &&
          !screeningConsentKind(primary || labelNorm)
        ) {
          continue;
        }
        if (key === "relevantExperience" && /\byears?\b/.test(primary)) continue;
        // "Bachelor's degree + 5 years …?" / "Do you have a degree in …" are screeners, not the
        // education entry (Indeed 2026-12-03 typed the degree history into one).
        if (EDUCATION_ENTRY_KEYS.has(key) && isScreenerQuestionNorm(primary)) continue;
        // "Mobile carrier" / "Wireless provider" is not the number (Lever 12-04 typed the phone).
        if ((key === "phone" || key === "phoneDeviceType") && isPhoneCarrierLabel(primary)) continue;
        if (key === "yearsExperience" && /\b(describe|summary|tell us|detail)\b/.test(primary)) {
          continue;
        }
        if (key === "portfolioUrl" && /\blinkedin\b/.test(primary)) continue;
        if (key === "workedForCompanyBefore" && !/\b(worked|employed|subsidiary|past|before|applied)\b/.test(primary)) {
          continue;
        }
        if (key === "relatedToEmployee" && !/\b(related|relationship)\b/.test(primary)) continue;
        if (key === "timeZone" && !asksOwnTimeZone(primary || labelNorm)) continue;
        if (key === "governmentEmployee" && !/\bgovernment\b/.test(primary)) continue;
        if (key === "governmentEthicsRecusal" && !/\b(ethics|recused)\b/.test(primary)) continue;

        if (score > bestScore) {
          best = key;
          bestScore = score;
        }
      }
    }
    return workdayPolicyAllowsKey(best) ? best : null;
  }

  // @pure-begin screening-consent (same rule as standard-answers.js; tests/standard-answers-screening.test.js)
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

  // @pure-begin prior-employment (same rule as standard-answers.js; tests/standard-answers-prior-employment.test.js)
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

  // @pure-begin sms-consent (same rule as standard-answers.js; tests/sms-consent.test.js)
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

  // @pure-begin at-will-ack (tests/autofill-at-will-ack.test.js runs this block alone)
  /**
   * "I acknowledge that employment is at-will" style selects (Greenhouse Strata #181 left it
   * empty). Standard answer: the affirmative option ("Yes", "I acknowledge", "I understand").
   */
  function atWillAcknowledgementQuestion(label) {
    const t = String(label || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!/\b(at will|employment at will)\b/.test(t)) return false;
    return /\b(acknowledge|acknowledges|understand|understands|agree|agrees|aware|accept|accepts|confirm|confirms|read|employment|employee|position|basis)\b/.test(t);
  }

  /** Index of the affirmative acknowledgement option; -1 when none fits. */
  function pickAffirmativeAckIndex(optionTexts = []) {
    const norm = (s) =>
      String(s || "")
        .toLowerCase()
        .replace(/[\u2019']/g, "")
        .replace(/[^a-z0-9]+/g, " ")
        .trim();
    const neg = /\b(not|dont|do not|no|decline|disagree|refuse|cannot|cant)\b/;
    const yes = /^(yes|i acknowledge|acknowledge|acknowledged|i understand|understand|understood|i agree|agree|i accept|accept|i have read|i confirm|confirm|confirmed)\b/;
    return optionTexts.findIndex((text) => {
      const t = norm(text);
      return Boolean(t) && !neg.test(t) && yes.test(t);
    });
  }
  // @pure-end at-will-ack

  /** Workday: never auto-fill consequential/sensitive keys — leave for Q&A / user. */
  function workdayPolicyAllowsKey(key) {
    if (!key || !isWorkdayPage()) return true;
    const eng = globalThis.BrightstarWorkdayEngine;
    if (!eng?.evaluatePolicy) return true;
    const categoryByKey = {
      workAuthorized: "WORK_AUTHORIZATION",
      needsSponsorship: "SPONSORSHIP",
      citizenship: "WORK_AUTHORIZATION",
      salaryExpectation: "SALARY",
      hourlyRate: "SALARY",
      gender: "DEMOGRAPHIC",
      hispanicLatino: "DEMOGRAPHIC",
      raceEthnicity: "DEMOGRAPHIC",
      veteranStatus: "VOLUNTARY_DISCLOSURE",
      disabilityStatus: "VOLUNTARY_DISCLOSURE",
      felonyConviction: "LEGAL_ATTESTATION",
      felonyExplanation: "LEGAL_ATTESTATION",
      postEmploymentRestrictions: "LEGAL_ATTESTATION",
      // workedForCompanyBefore: allow autofill when profile has Yes/No (user-supplied).
      relatedToEmployee: "CONFLICT_OF_INTEREST",
      governmentEmployee: "CONFLICT_OF_INTEREST",
      governmentEthicsRecusal: "LEGAL_ATTESTATION"
    };
    const category = categoryByKey[key];
    if (!category) return true;
    const decision = eng.evaluatePolicy(
      { type: "FILL", category, confidence: 1, requiresApproval: true },
      { submissionAuthorized: false, demographicPreference: "always_ask" }
    );
    return decision === "ALLOW";
  }

  // @pure-begin placeholder-identity (tests/autofill-placeholder-identity.test.js runs this block alone)
  /**
   * Unlabeled contact inputs named only by placeholder (Breezy 2026-11-29:
   * `<input name="cName" placeholder="Full Name">`, no <label>). The nearest-label walk
   * picked up a section heading instead, so "Full Name" never mapped. The name attribute
   * ("cName") is noise and is ignored. Returns a profile key or null.
   */
  function placeholderIdentityKey(placeholder) {
    const ph = String(placeholder || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
    if (!ph) return null;
    if (/^(your )?(full( legal)?|legal|complete) name$|^(your )?first (and|&)? ?last name$|^your name$/.test(ph)) {
      return "fullName";
    }
    if (/^(your )?(legal )?(first|given) name$/.test(ph)) return "firstName";
    if (/^(your )?(legal )?(last|family) name$|^surname$/.test(ph)) return "lastName";
    if (/^(your )?e ?mail( address)?$/.test(ph)) return "email";
    if (/^(your )?(phone|mobile|cell|telephone)( phone)?( number)?$/.test(ph)) return "phone";
    return null;
  }
  // @pure-end placeholder-identity

  // @pure-begin city-state (tests/autofill-city-state.test.js runs this block alone)
  /**
   * One "Current City, State" box (Breezy 2026-11-29 got only "MI") → "Muskegon, MI".
   * A full state name becomes its USPS code via `stateLabels` ({ MI: "Michigan", … }).
   */
  function cityStateValue(city, state, stateLabels = {}) {
    const c = String(city || "").trim();
    let s = String(state || "").trim();
    if (/^[a-z]{2}$/i.test(s)) {
      s = s.toUpperCase();
    } else if (s) {
      const want = s.toLowerCase();
      const code = Object.keys(stateLabels || {}).find(
        (k) => String(stateLabels[k] || "").toLowerCase() === want
      );
      if (code) s = code;
    }
    if (c && s) return `${c}, ${s}`;
    return c || s;
  }
  // @pure-end city-state

  // @pure-begin gravity-choice (tests/autofill-gravity-choice.test.js runs this block alone)
  /** Gravity Forms `.gfield_label` text → question ("Gender*", "Race (Required)" → "Gender", "Race"). */
  function gravityChoiceQuestion(labelText) {
    const t = String(labelText || "")
      .replace(/\(\s*required\s*\)/gi, " ")
      .replace(/[*✱]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (t.length < 2 || t.length > 220) return "";
    return t;
  }
  // @pure-end gravity-choice

  // @pure-begin username-fit (tests/autofill-username-fit.test.js runs this block alone)
  /**
   * Sign-up "Username" boxes with rules (AppOne: 8–18 chars, letters / digits, no "@") got the
   * full email. When the field can't take the email (maxlength, pattern, or hint text), use the
   * email's local part with non-alphanumerics stripped, clamped to maxlength. Same input → same
   * username, so a later sign-in fills it again.
   */
  function fitUsernameToField(value, field = {}) {
    const v = String(value || "").trim();
    if (!v || !v.includes("@")) return v;
    if (String(field.type || "").toLowerCase() === "email") return v;
    const hint = String(field.hint || "").toLowerCase();
    // "8-18 characters" / "between 8 and 18 characters" in the hint text.
    const range = /(\d{1,2})\s*(?:-|–|—|to|and)\s*(\d{1,3})\s*(?:characters|chars)/.exec(hint);
    let max = Number(field.maxLength) > 0 ? Number(field.maxLength) : 0;
    let min = Number(field.minLength) > 0 ? Number(field.minLength) : 0;
    if (range) {
      if (!min) min = Number(range[1]);
      if (!max) max = Number(range[2]);
    }
    const pattern = String(field.pattern || "");
    const matchesPattern = (s) => {
      if (!pattern) return true;
      try {
        return new RegExp(`^(?:${pattern})$`, "u").test(s);
      } catch {
        return true;
      }
    };
    const hintRejectsEmail =
      /\bno\s+(?:special characters|symbols|@)|letters\s+(?:and|&|or)\s+(?:numbers|digits)|alphanumeric|(?:only|just)\s+letters|cannot contain\s+(?:an?\s+)?(?:@|email|special)|not\s+(?:be\s+)?(?:an?\s+)?e-?mail/.test(
        hint
      );
    const emailFits = (!max || v.length <= max) && matchesPattern(v) && !hintRejectsEmail;
    if (emailFits) return v;
    const [local, domain = ""] = v.split("@");
    let user = local.replace(/[^A-Za-z0-9]/g, "");
    if (!user) return v;
    // Too short for the minimum: add the mail domain's name ("jordan" + "gmail").
    if (min && user.length < min) user += domain.split(".")[0].replace(/[^A-Za-z0-9]/g, "");
    if (max && user.length > max) user = user.slice(0, max);
    return user;
  }
  // @pure-end username-fit

  /** True when the control has a label of its own (for= / wrapping label / aria). */
  function hasOwnLabelElement(el) {
    if (el.getAttribute?.("aria-label") || el.getAttribute?.("aria-labelledby")) return true;
    if (el.closest?.("label")) return true;
    try {
      return Boolean(el.id && labelByForId(el));
    } catch {
      return false;
    }
  }

  function matchApplicantKeyFromControl(el) {
    const inputType = String(el.type || "").toLowerCase();
    // A carrier / provider box never takes the phone, even when typed "tel" (Lever 12-04).
    if (isPhoneCarrierLabel(labelTextForControl(el) || el.getAttribute?.("aria-label") || el.name || "")) return null;
    if (inputType === "email") {
      return workdayPolicyAllowsKey("email") ? "email" : null;
    }
    if (inputType === "tel") {
      return workdayPolicyAllowsKey("phone") ? "phone" : null;
    }

    // Gravity Forms Name field: sub-inputs labelled only "First" / "Last" under a "Name" legend.
    if (el.closest?.(".ginput_container_name, .gfield--type-name")) {
      const gfKey = gravityNameSubKey({
        name: el.getAttribute?.("name") || "",
        containerClass: typeof el.parentElement?.className === "string" ? el.parentElement.className : ""
      });
      if (gfKey) return gfKey;
    }

    const autocomplete = normalize(el.getAttribute("autocomplete") || "");
    if (autocomplete === "tel-extension") return null;
    if (AUTOCOMPLETE_FIELD_MAP[autocomplete]) {
      const acKey = AUTOCOMPLETE_FIELD_MAP[autocomplete];
      const questionHint = normalize(questionLabelForControl(el));
      const acLooksWrong =
        ["state", "city", "zipCode", "addressLine1", "addressLine2"].includes(acKey) &&
        questionHint &&
        !aliasMatchesLabel(normalize(acKey === "zipCode" ? "zip" : acKey), questionHint) &&
        (aliasMatchesLabel("email", questionHint) ||
          aliasMatchesLabel("phone number", questionHint) ||
          aliasMatchesLabel("phone", questionHint) ||
          aliasMatchesLabel("first last name", questionHint) ||
          aliasMatchesLabel("first name", questionHint) ||
          aliasMatchesLabel("last name", questionHint) ||
          aliasMatchesLabel("middle name", questionHint) ||
          aliasMatchesLabel("preferred name", questionHint) ||
          aliasMatchesLabel("full name", questionHint));
      if (!acLooksWrong) {
        return workdayPolicyAllowsKey(acKey) ? acKey : null;
      }
    }

    // Placeholder-only contact inputs: the placeholder is the field's label (Breezy "Full Name").
    if (inputType !== "radio" && inputType !== "checkbox" && !hasOwnLabelElement(el)) {
      const phKey = placeholderIdentityKey(el.getAttribute?.("placeholder"));
      if (phKey) return workdayPolicyAllowsKey(phKey) ? phKey : null;
    }

    const question = questionLabelForControl(el);
    const primary = normalize(question);
    const full = primary || labelTextForControl(el);

    // Bare Workday "Address" label → street line (not section header noise).
    if (/^address$/.test(primary)) {
      return workdayPolicyAllowsKey("addressLine1") ? "addressLine1" : null;
    }

    if (/\bextension\b/.test(primary)) return null;
    if (/\bdevice type\b/.test(primary)) {
      return workdayPolicyAllowsKey("phoneDeviceType") ? "phoneDeviceType" : null;
    }
    if (/\b(country phone code|phone country code|phone code)\b/.test(primary)) {
      return workdayPolicyAllowsKey("phoneCountryCode") ? "phoneCountryCode" : null;
    }

    // High-confidence Workday / ATS compliance questions (company name varies).
    if (
      /\byears?\b/.test(primary) &&
      /\b(experience|exp)\b/.test(primary) &&
      !/\b(describe|summary|tell us|detail|list)\b/.test(primary)
    ) {
      return workdayPolicyAllowsKey("yearsExperience") ? "yearsExperience" : null;
    }
    if (/\bcurrent employer\b/.test(primary) || /\bpresent employer\b/.test(primary)) {
      return workdayPolicyAllowsKey("currentEmployer") ? "currentEmployer" : null;
    }
    if (/\bcurrent (job )?title\b/.test(primary) || /\bcurrent position\b/.test(primary)) {
      return workdayPolicyAllowsKey("currentJobTitle") ? "currentJobTitle" : null;
    }
    if (asksSponsorshipNotCitizenship(primary)) {
      return workdayPolicyAllowsKey("needsSponsorship") ? "needsSponsorship" : null;
    }
    if (/\bcitizen/.test(primary) || /\bcitizenship\b/.test(primary) || /\bimmigration status\b/.test(primary)) {
      return workdayPolicyAllowsKey("citizenship") ? "citizenship" : null;
    }
    if (isAuthorizedWithoutSponsorship(primary)) {
      return workdayPolicyAllowsKey("workAuthorized") ? "workAuthorized" : null;
    }
    if (/\b(require|need)\b/.test(primary) && /\bsponsorship\b/.test(primary)) {
      return workdayPolicyAllowsKey("needsSponsorship") ? "needsSponsorship" : null;
    }
    if (/\b(eligible|legally authorized|authorized)\b/.test(primary) && /\bwork\b/.test(primary)) {
      return workdayPolicyAllowsKey("workAuthorized") ? "workAuthorized" : null;
    }
    if (/\bcontinuing employment restrictions\b/.test(primary) || /\bemployment restrictions or obligations\b/.test(primary)) {
      return workdayPolicyAllowsKey("postEmploymentRestrictions") ? "postEmploymentRestrictions" : null;
    }
    if (/\bhave you worked for\b/.test(primary) && /\b(past|before|previously|subsidiary)\b/.test(primary)) {
      return workdayPolicyAllowsKey("workedForCompanyBefore") ? "workedForCompanyBefore" : null;
    }
    if (/\bclosely related\b/.test(primary) || /\bpersonal relationship\b/.test(primary)) {
      return workdayPolicyAllowsKey("relatedToEmployee") ? "relatedToEmployee" : null;
    }
    if (/\bgovernment employee\b/.test(primary)) {
      return workdayPolicyAllowsKey("governmentEmployee") ? "governmentEmployee" : null;
    }
    if (/\bethics official\b/.test(primary) || /\brecused yourself\b/.test(primary)) {
      return workdayPolicyAllowsKey("governmentEthicsRecusal") ? "governmentEthicsRecusal" : null;
    }

    let mapped = matchApplicantKey(full, primary);
    // Ashby puts the text-message consent wording under the phone question itself (Vanta 12-25).
    if (mapped === "smsConsent" && String(el?.type || "").toLowerCase() === "tel") mapped = "phone";
    return workdayPolicyAllowsKey(mapped) ? mapped : null;
  }

  /**
   * Clearest question text for OpenAI — prefers real labels / previous sibling,
   * skips placeholder noise like "Type here...".
   */
  function questionTextForAi(el) {
    const candidates = [];
    if (el.id) {
      try {
        const byFor = labelByForId(el);
        if (byFor) candidates.push(cleanLabelText(byFor.textContent));
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* ignore */
      }
    }
    const wrapping = el.closest("label");
    if (wrapping) {
      const clone = wrapping.cloneNode(true);
      clone.querySelectorAll("input, textarea, select, button").forEach((n) => n.remove());
      candidates.push(cleanLabelText(clone.textContent));
    }
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      for (const id of labelledBy.split(/\s+/)) {
        const node = document.getElementById(id);
        if (node) candidates.push(cleanLabelText(node.textContent));
      }
    }
    const aria = cleanLabelText(el.getAttribute("aria-label"));
    if (aria && !looksLikeEditorChromeValue(aria)) candidates.push(aria);

    const prev = el.previousElementSibling;
    if (prev && /LABEL|SPAN|DIV|P|LEGEND|H1|H2|H3|H4|H5|H6/i.test(prev.tagName)) {
      candidates.push(cleanLabelText(prev.textContent));
    }

    let best = "";
    for (const c of candidates) {
      if (!c) continue;
      if (looksLikeEditorChromeValue(c)) continue;
      if (isBareChoiceOptionLabel(c)) continue;
      if (isTrackingNoiseLabel(c)) continue;
      if (isPlaceholderFieldLabel(c)) continue;
      if (isDomChromeQuestionLabel(c)) continue;
      if (isInstructionalFieldLabel(c)) continue;
      if (/^(type here|enter text|write here|your answer)\.?$/i.test(c)) continue;
      // Prefer real field labels over long section blurbs (EEO intros, etc.).
      const score =
        Math.min(c.length, 160) +
        (looksLikeQuestionLabel(c) ? 400 : 0) +
        (/[?]/.test(c) ? 200 : 0) +
        (c.length <= 80 ? 80 : 0) -
        (c.length > 140 && !/[?]/.test(c) ? 300 : 0);
      const bestScore =
        Math.min(best.length, 160) +
        (looksLikeQuestionLabel(best) ? 400 : 0) +
        (/[?]/.test(best) ? 200 : 0) +
        (best.length <= 80 ? 80 : 0) -
        (best.length > 140 && !/[?]/.test(best) ? 300 : 0);
      if (score > bestScore) best = c;
    }
    if (best) return best.slice(0, 1000);

    const dumped = cleanLabelText(labelTextForControl(el));
    if (
      !dumped ||
      isPlaceholderFieldLabel(dumped) ||
      isDomChromeQuestionLabel(dumped) ||
      isTrackingNoiseLabel(dumped)
    ) {
      return "";
    }
    return dumped.slice(0, 1000);
  }

  /**
   * Panel / AI display label: for radios use the group question, never Yes/No alone.
   */
  function displayQuestionLabel(el) {
    if (!el) return "";
    const type = (el.type || "").toLowerCase();
    if (type === "radio" || type === "checkbox") {
      const options = type === "radio" ? collectControlOptions(el) : ["Yes", "No"];
      const root =
        el.closest?.('[role="radiogroup"], [role="group"], fieldset') ||
        el.closest?.("fieldset") ||
        el.parentElement;
      const near = questionTextNearNode(root || el, options);
      if (
        near &&
        !isBareChoiceOptionLabel(near) &&
        !isTrackingNoiseLabel(near) &&
        !isDomChromeQuestionLabel(near)
      ) {
        return near.slice(0, 1000);
      }
      const fromQuestion = questionLabelForControl(el);
      if (
        fromQuestion &&
        !isBareChoiceOptionLabel(fromQuestion) &&
        !isTrackingNoiseLabel(fromQuestion) &&
        !isDomChromeQuestionLabel(fromQuestion)
      ) {
        return fromQuestion.slice(0, 1000);
      }
      const fromAi = questionTextForAi(el);
      if (
        fromAi &&
        !isBareChoiceOptionLabel(fromAi) &&
        !isTrackingNoiseLabel(fromAi) &&
        !isDomChromeQuestionLabel(fromAi)
      ) {
        return fromAi.slice(0, 1000);
      }
      return "";
    }

    let label = questionTextForAi(el) || questionLabelForControl(el) || "";
    label = cleanLabelText(label);
    if (
      isBareChoiceOptionLabel(label) ||
      isTrackingNoiseLabel(label) ||
      isDomChromeQuestionLabel(label)
    ) {
      const near = questionTextNearNode(el, []);
      if (near && !isDomChromeQuestionLabel(near)) return near.slice(0, 1000);
      return "";
    }
    return label.slice(0, 1000);
  }

  function isYesNoValue(value) {
    const v = normalize(value);
    return YES_VALUES.has(v) || NO_VALUES.has(v);
  }

  // @pure-begin eeo-guard (tests/autofill-eeo-guard.test.js runs this block alone)
  /**
   * EEO / self-ID answers are the person's real values — never "Decline", "Prefer not to say",
   * "I don't wish to answer" or a ticked "decline to self-identify" box (control rule 5).
   * ADP Workforce Now #130 (2026-11-29): Self-ID page with "--Select One--" selects and a
   * decline CHECKBOX moved on unseen. These helpers decide; the DOM code only collects.
   */
  const EEO_FILL_KEYS = new Set([
    "gender",
    "hispanicLatino",
    "raceEthnicity",
    "veteranStatus",
    "disabilityStatus"
  ]);

  function eeoNorm(text) {
    return String(text || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  const EEO_DECLINE_RE =
    /\b(decline|declines|declined|declining|prefer not|rather not|not wish|don t wish|dont wish|do not want|don t want|dont want|choose not|chose not|elect not|opt out|not to (answer|disclose|say|self identify|identify|provide|specify|state)|not disclose|not specified|undisclosed|no answer|wish not)\b/;

  /** Option / checkbox / answer text that declines to give the value. */
  function isEeoDeclineText(text) {
    return EEO_DECLINE_RE.test(eeoNorm(text));
  }

  /** Profile tokens that mean "decline" (old profiles, raceToken "not_specified"). */
  function isEeoDeclineToken(value) {
    const v = String(value || "").trim().toLowerCase();
    if (!v) return false;
    if (/^(decline|not_specified|prefer_not)$/.test(v)) return true;
    return isEeoDeclineText(v);
  }

  const EEO_CONTEXT_RE =
    /\b(self identif\w*|self id|voluntary|eeo|eeoc|demographic\w*|gender|sex|race|racial|ethnicit\w*|hispanic|latin[oax]|veteran\w*|disabilit\w*|disabled)\b/;

  function isEeoContextText(text) {
    return EEO_CONTEXT_RE.test(eeoNorm(text));
  }

  /** The one allowed decline (user rule): sexual orientation / LGBTQ+ questions. */
  function isDeclineAllowedQuestion(text) {
    return /\b(sexual orientation|lgbt\w*|queer)\b/.test(eeoNorm(text));
  }

  /** ADP / OFCCP race options: "Asian (Not Hispanic or Latino)" — the qualifier is not a "No". */
  function stripEeoQualifier(text) {
    const raw = String(text || "");
    const out = raw.replace(/\(\s*not\s+hispanic(\s+or\s+latin[oax])?\s*\)/gi, " ").replace(/\s+/g, " ").trim();
    return out || raw.trim();
  }

  /** "--Select One--", "Select...", "Please select", "" — nothing chosen yet. */
  function isEeoPlaceholderText(text) {
    const t = eeoNorm(text);
    if (!t) return true;
    if (/^(none selected|no selection|nothing selected)$/.test(t)) return true;
    return /^(please )?(select|choose)( one| an option| an item| a value| option| your [a-z ]+)?$/.test(t);
  }

  /**
   * @param {{ fields?: Array<{ key: string, label?: string, required?: boolean, current?: string, profileValue?: string }>,
   *           checked?: Array<{ label?: string, context?: string }> }} state
   *   fields = visible EEO controls (by profile key) with their shown value;
   *   checked = ticked checkboxes / radios whose own label declines.
   * @returns {string} reason to stop before Next/Submit, or "" when the page is fine.
   */
  function eeoSelfIdVerdict({ fields = [], checked = [] } = {}) {
    for (const box of checked || []) {
      const label = String(box?.label || "").trim();
      if (!isEeoDeclineText(label)) continue;
      if (isDeclineAllowedQuestion(box?.question || "")) continue;
      if (!isEeoContextText(label) && !isEeoContextText(box?.context || "")) continue;
      return `Self-ID: "${label.slice(0, 80)}" is ticked — EEO answers must be the person's real values (needs review).`;
    }
    for (const f of fields || []) {
      if (!f || !EEO_FILL_KEYS.has(f.key)) continue;
      const label = String(f.label || f.key).trim().slice(0, 80);
      const current = String(f.current || "").trim();
      if (current && isEeoDeclineText(current)) {
        return `Self-ID: "${label}" is set to "${current.slice(0, 60)}" — needs the person's real value (needs review).`;
      }
      const hasProfile = Boolean(String(f.profileValue || "").trim()) && !isEeoDeclineToken(f.profileValue);
      if (isEeoPlaceholderText(current) && (f.required || hasProfile)) {
        return `Self-ID: "${label}" could not be matched to the profile value${hasProfile ? ` (${String(f.profileValue).slice(0, 40)})` : ""} — left unanswered (needs review).`;
      }
    }
    return "";
  }
  // @pure-end eeo-guard

  // @pure-begin option-group-pick (tests/autofill-option-group-pick.test.js runs this block alone)
  /**
   * Picks that need the whole option list instead of "the first option that matches".
   * Race / ethnicity (Greenhouse custom self-ID, 2026-12-01): a list that splits the profile's
   * category ("East Asian (…)", "South Asian (…)", "Southeast Asian (…)") got the first one.
   * It is answered only when the profile's own, more specific wording names one of them;
   * otherwise nothing is picked and the self-ID gate pauses the row.
   * Time zone: derived from the profile's US state / city; unknown → nothing is picked.
   */
  const GROUP_PICK_KEYS = new Set(["raceEthnicity", "timeZone"]);

  function groupPickNorm(text) {
    return String(text || "")
      .toLowerCase()
      .replace(/\(\s*not\s+hispanic(\s+or\s+latin[oax])?\s*\)/g, " ")
      .replace(/[^a-z0-9]+/g, " ")
      .replace(/\bsouth east\b/g, "southeast")
      .replace(/\s+/g, " ")
      .trim();
  }

  const SUBGROUP_FILLER_WORDS = new Set(
    "or and of the for with from such including include includes example other origin descent heritage ancestry background american people person please specify etc not hispanic latino latina latinx islander".split(
      " "
    )
  );

  /** Same word, or country / demonym pair ("korea" / "korean", "vietnam" / "vietnamese"). */
  function subgroupWordsAgree(a, b) {
    if (a === b) return true;
    const [short, long] = a.length <= b.length ? [a, b] : [b, a];
    return short.length >= 4 && long.length - short.length <= 3 && long.startsWith(short);
  }

  /**
   * @param {string[]} optionTexts every option of the control
   * @param {number[]} matched indexes the plain matcher accepted for the profile value
   * @param {string[]} candidates labels of the profile value ("asian", "Asian")
   * @param {string} detail the person's own wider wording (profile ethnicity text, origin, nationality)
   * @returns {number} index to pick, or -1 = leave unanswered
   */
  function pickSubgroupOption(optionTexts, matched, candidates, detail) {
    const candNorms = [];
    const candWords = new Set();
    for (const c of candidates || []) {
      const n = groupPickNorm(c);
      if (!n) continue;
      candNorms.push(n);
      for (const w of n.split(" ")) if (w.length >= 4) candWords.add(w);
    }
    const hasWord = (hay, needle) => ` ${hay} `.includes(` ${needle} `);
    // One entry per distinct label (menus repeat nodes); a hit inside another word
    // ("asian" in "Caucasian") is no match at all.
    const byText = new Map();
    for (const i of matched || []) {
      const o = groupPickNorm(optionTexts[i]);
      if (!o || byText.has(o)) continue;
      if (candNorms.some((c) => hasWord(o, c)) || o.split(" ").some((w) => candWords.has(w))) byText.set(o, i);
    }
    const live = [...byText.values()];
    if (live.length <= 1) return live.length ? live[0] : -1;

    const detailNorm = groupPickNorm(detail);
    const detailWords = detailNorm ? detailNorm.split(" ").filter((w) => w.length >= 4) : [];
    const support = live.map((i) => {
      const raw = String(optionTexts[i] || "");
      const head = groupPickNorm(raw.split(/[(:;,–—]| - | e\.g\.| such as | including /i)[0]);
      if (detailNorm && head.includes(" ") && hasWord(detailNorm, head)) return 2;
      const own = groupPickNorm(raw)
        .split(" ")
        .filter(
          (w) =>
            w.length >= 4 &&
            !SUBGROUP_FILLER_WORDS.has(w) &&
            ![...candWords].some((c) => subgroupWordsAgree(w, c))
        );
      return own.some((w) => detailWords.some((d) => subgroupWordsAgree(w, d))) ? 1 : 0;
    });
    const top = Math.max(...support);
    if (top > 0) {
      const winners = live.filter((_, k) => support[k] === top);
      return winners.length === 1 ? winners[0] : -1;
    }
    // The profile says no more than the category: only the plain category option is safe.
    const exact = live.filter((i) => candNorms.includes(groupPickNorm(optionTexts[i])));
    return exact.length === 1 ? exact[0] : -1;
  }

  const US_TIME_ZONES = {
    eastern: { label: "Eastern Time (ET)", abbr: ["et", "est", "edt"], offset: 5, places: ["new york"] },
    central: { label: "Central Time (CT)", abbr: ["ct", "cst", "cdt"], offset: 6, places: ["chicago"] },
    mountain: { label: "Mountain Time (MT)", abbr: ["mt", "mst", "mdt"], offset: 7, places: ["denver"] },
    pacific: { label: "Pacific Time (PT)", abbr: ["pt", "pst", "pdt"], offset: 8, places: ["los angeles"] },
    alaska: { label: "Alaska Time (AKT)", abbr: ["akt", "akst", "akdt"], offset: 9, places: ["anchorage"] },
    hawaii: { label: "Hawaii Time (HST)", abbr: ["hst", "hast"], offset: 10, places: ["honolulu"] }
  };

  // Main zone per state. Tennessee and Kentucky are split down the middle: the city decides.
  const US_STATE_ZONE = {};
  for (const [zone, codes] of Object.entries({
    eastern: "CT DC DE FL GA IN MA MD ME MI NC NH NJ NY OH PA RI SC VA VT WV",
    central: "AL AR IA IL KS LA MN MO MS ND NE OK SD TX WI",
    mountain: "AZ CO ID MT NM UT WY",
    pacific: "CA NV OR WA",
    alaska: "AK",
    hawaii: "HI"
  })) {
    for (const code of codes.split(" ")) US_STATE_ZONE[code] = zone;
  }

  // Cities that are not on their state's main zone (and the cities that decide TN / KY).
  const US_CITY_ZONE = {
    FL: { central: "pensacola|panama city|destin|fort walton beach|crestview|navarre" },
    IN: { central: "gary|hammond|evansville|merrillville|valparaiso|michigan city|portage|crown point" },
    MI: { central: "iron mountain|menominee|ironwood|kingsford" },
    TX: { mountain: "el paso" },
    KS: { mountain: "goodland" },
    NE: { mountain: "scottsbluff|gering|alliance|sidney|chadron" },
    SD: { mountain: "rapid city|spearfish|sturgis|box elder" },
    ND: { mountain: "dickinson" },
    ID: { pacific: "coeur d alene|lewiston|moscow|post falls|sandpoint|hayden" },
    OR: { mountain: "ontario" },
    NV: { mountain: "west wendover" },
    TN: {
      eastern: "knoxville|chattanooga|johnson city|kingsport|bristol|maryville|oak ridge|cleveland|morristown",
      central:
        "nashville|memphis|clarksville|murfreesboro|franklin|jackson|hendersonville|smyrna|brentwood|bartlett|collierville|germantown|gallatin|spring hill|mount juliet|mt juliet|cookeville|lebanon|columbia"
    },
    KY: {
      eastern: "louisville|lexington|covington|frankfort|florence|georgetown|richmond|elizabethtown|nicholasville|ashland",
      central: "bowling green|owensboro|paducah|hopkinsville|henderson|murray|madisonville"
    }
  };

  /** US zone ("eastern" …) of a state (code or name) + city; "" when it cannot be told. */
  function usTimeZoneOf(state, city, stateLabels = {}) {
    const s = String(state || "").trim();
    if (!s) return "";
    let code = s.toUpperCase().replace(/\./g, "");
    if (code.length !== 2) {
      const name = s.toLowerCase().replace(/[^a-z]+/g, " ").trim();
      const hit = Object.entries(stateLabels || {}).find(([, label]) => String(label).toLowerCase() === name);
      code = hit ? hit[0] : /^(district of columbia|washington d ?c)$/.test(name) ? "DC" : "";
    }
    if (!code) return "";
    const cityNorm = String(city || "").toLowerCase().replace(/[^a-z]+/g, " ").trim();
    if (cityNorm) {
      for (const [zone, names] of Object.entries(US_CITY_ZONE[code] || {})) {
        if (names.split("|").includes(cityNorm)) return zone;
      }
    }
    return US_STATE_ZONE[code] || "";
  }

  /** Answer text for a "time zone" field ("Eastern Time (ET)"); "" when unknown. */
  function usTimeZoneLabel(state, city, stateLabels = {}) {
    const zone = usTimeZoneOf(state, city, stateLabels);
    return zone ? US_TIME_ZONES[zone].label : "";
  }

  function usTimeZoneFromText(text) {
    const t = ` ${String(text || "").toLowerCase().replace(/[^a-z]+/g, " ").trim()} `;
    const zones = Object.keys(US_TIME_ZONES);
    return (
      zones.find((zone) => t.includes(` ${zone} `)) ||
      zones.find((zone) => US_TIME_ZONES[zone].abbr.some((a) => t.includes(` ${a} `))) ||
      ""
    );
  }

  const FOREIGN_ZONE_RE =
    /\b(europe\w*|africa\w*|australia\w*|indonesia\w*|brazil\w*|asia\w*|greenland|kazakhstan|mexico|china|cuba|canada central|central america|central pacific|west pacific|south pacific|pacific sa|pacific islands?)\b/;

  /** 3 = the zone by name, 2 = its abbreviation, 1 = a bare UTC offset, 0 = not this zone. */
  function timeZoneOptionRank(optionText, zone) {
    const z = US_TIME_ZONES[zone];
    const raw = String(optionText || "").trim();
    const t = raw.toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
    if (!z || !t || FOREIGN_ZONE_RE.test(t)) return 0;
    const hasWord = (w) => ` ${t} `.includes(` ${w} `);
    // "America/New_York", "US/Eastern" — "Pacific/Honolulu" is not the Pacific zone.
    if (/^[A-Za-z_]+\/[A-Za-z_/]+$/.test(raw)) return z.places.some(hasWord) || hasWord(`us ${zone}`) ? 3 : 0;
    // "Alaskan Standard Time", "Hawaiian Standard Time".
    if (hasWord(zone) || hasWord(`${zone}n`) || hasWord(`${zone}an`) || z.places.some(hasWord)) return 3;
    if (z.abbr.some(hasWord)) return 2;
    const m = /\b(?:utc|gmt)\s*([+\-−–])\s*0?(\d{1,2})(?::?(\d{2}))?/i.exec(raw);
    if (m && m[1] !== "+" && Number(m[2]) === z.offset && (!m[3] || m[3] === "00")) {
      if (!raw.replace(m[0], "").replace(/[()[\]\s.]/g, "")) return 1;
    }
    return 0;
  }

  /** Index of the option for the zone named in `value` ("Eastern Time (ET)"), best tier wins; -1 = none. */
  function pickTimeZoneOption(optionTexts, value) {
    const zone = usTimeZoneFromText(value);
    if (!zone) return -1;
    let best = -1;
    let bestRank = 0;
    (optionTexts || []).forEach((text, i) => {
      const rank = timeZoneOptionRank(text, zone);
      if (rank > bestRank) {
        best = i;
        bestRank = rank;
      }
    });
    return best;
  }

  /** The label asks which zone the person is in — not "can you work Eastern hours?". */
  function asksOwnTimeZone(label) {
    const t = String(label || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (!/\btime ?zone\b/.test(t)) return false;
    if (/^(are|do|does|can|could|will|would|have|is|if)\b/.test(t)) return false;
    return !/\b(able|willing|comfortable|overlap\w*|hours|availab\w*|commit\w*|flexib\w*|outside|other than|schedule|shift)\b/.test(t);
  }
  // @pure-end option-group-pick

  /**
   * Match a dropdown option against a desired answer.
   * For yes/no, prefer options that start with Yes/No — never use naive substring
   * matching (avoids "no" matching "Non-binary" / "non-hispanic").
   */
  // @pure-begin option-polarity (tests/autofill-option-polarity.test.js runs this block alone)
  /**
   * True when an option clearly answers the opposite way to the desired text:
   * leading Yes vs No, or a negated answer ("No, I do not have a disability") vs an option
   * with no negation ("Yes, I have a disability, or have had one in the past").
   * Inputs are normalized lower-case strings (punctuation already stripped).
   * MongoDB Greenhouse 2026-11-16: token overlap picked "Yes, I have a disability".
   */
  function optionPolarityConflict(optLoose, wantLoose) {
    const lead = (s) => {
      const m = /^(yes|no)\b/.exec(String(s || "").trim());
      return m ? m[1] : "";
    };
    const wl = lead(wantLoose);
    const ol = lead(optLoose);
    if (wl && ol && wl !== ol) return true;
    const negated = (s) => /\b(no|not|don t|dont|do not|never|none|without)\b/.test(String(s || ""));
    return negated(wantLoose) !== negated(optLoose);
  }
  // @pure-end option-polarity

  // @pure-begin phone-dial (tests/autofill-phone-dial.test.js runs this block alone)
  /**
   * Phone country pickers label options "United States +1" / "Albania+355" (Greenhouse 2026-11-16).
   * Drop the dial code so "United States" matches and "+1" never fuzzy-hits "+1268".
   */
  function stripDialCode(text) {
    const raw = String(text || "").trim();
    const out = raw
      .replace(/\s*\(?\+\d{1,4}\)?\s*$/, "")
      .replace(/^\s*\(?\+\d{1,4}\)?\s+/, "")
      .trim();
    return out || raw;
  }

  /** US number as 10 national digits ("+1 (555) 013-0280" → "5550130280"); "" if not US-shaped. */
  function usNationalPhone(raw) {
    let digits = String(raw || "").replace(/\D/g, "");
    if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
    return digits.length === 10 ? digits : "";
  }

  /**
   * Phone input with an input mask (Gravity Forms "(###) ###-####", jQuery maskedinput, inputmask,
   * imask, cleave): typing "+1 (555) 013-0280" lets the mask eat the "1" → "(170) 370-5218"
   * (Turnberry #140, 2026-11-29). `d` = plain facts read from the DOM (maskedPhoneFacts).
   */
  function looksLikeMaskedPhone(d = {}) {
    if (d.inGravityPhone || d.hasMaskAttr) return true;
    const ph = String(d.placeholder || "");
    if (/[_#9x]{3}\)?[\s.-]*[_#9x]{3}[\s.-]*[_#9x]{4}/i.test(ph)) return true;
    if (/[_#9x]{3}/i.test(String(d.dataMask || ""))) return true;
    if (Number(d.maxLength) === 14) return true;
    return /\b(inputmask|imask|cleave|masked|phone-mask|mask-phone)\b/i.test(String(d.className || ""));
  }

  /** Read-back digits equal the 10 US digits (a leading 1 country code is ignored). */
  function phoneReadBackMatches(wantNational, readBack) {
    if (!wantNational) return true;
    const digits = String(readBack || "").replace(/\D/g, "");
    return digits === wantNational || digits === `1${wantNational}`;
  }
  // @pure-end phone-dial

  // @pure-begin auth-without-sponsorship (tests/autofill-auth-sponsorship.test.js runs this block alone)
  /**
   * "Are you legally authorized to work in the US without the need for sponsorship?"
   * asks about authorization (answer Yes for a citizen), not about needing a visa.
   * The words "need" + "sponsorship" must not route it to needsSponsorship (PanCAN #86).
   */
  function isAuthorizedWithoutSponsorship(primary) {
    const s = String(primary || "").toLowerCase();
    return (
      /\b(eligible|authorized|authorised|permitted|able)\b/.test(s) &&
      /\bwork\b/.test(s) &&
      /\bwithout\b[^.?]{0,40}\bsponsor/.test(s)
    );
  }

  /**
   * "Will you now or in the future require sponsorship for employment visa status?" is the
   * sponsorship question even when its label text also carries "citizen" (Gusto 2026-12-04:
   * routed to citizenship, the US-citizen value became "Yes"). A question that itself asks
   * "Are you a US citizen …?" stays citizenship.
   */
  function asksSponsorshipNotCitizenship(primary) {
    const s = String(primary || "").toLowerCase();
    if (!/\b(require|requires|need|needs)\b/.test(s) || !/\bsponsor/.test(s)) return false;
    if (isAuthorizedWithoutSponsorship(s)) return false;
    return !/^(are you|is your|what is your|please (select|indicate) your)\b[^?]{0,40}\bcitizen/.test(s.trim());
  }
  // @pure-end auth-without-sponsorship

  // @pure-begin us-country-option (tests/autofill-us-country-option.test.js runs this block alone)
  /**
   * Country pickers list "United States Minor Outlying Islands" (and "United States Virgin
   * Islands") before / next to "United States": a prefix / substring match took the Outlying
   * Islands one on Indeed SmartApply (Siemens #20, 2026-12-02) and State / City / ZIP stayed
   * hidden. A US answer never matches a US territory option; an exact US option wins.
   */
  function countryKeyText(text) {
    return String(text || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function isUsCountryName(text) {
    const t = countryKeyText(text).replace(/^the /, "");
    return /^(us|usa|u s|u s a|united states|united states of america|america|united states us|united states usa|usa united states|us united states)$/.test(t);
  }

  /** true = `optionText` is a US territory / islands option while the answer is the US itself. */
  function usCountryOptionConflict(optionText, desired) {
    if (!isUsCountryName(desired)) return false;
    if (isUsCountryName(optionText)) return false;
    return /\b(outlying|minor|virgin|islands?|territor\w*|samoa|guam|puerto|mariana)\b/.test(countryKeyText(optionText));
  }

  /** Index of the option whose text equals one of the answers (dial code / case / punctuation ignored); -1 = none. */
  function exactOptionIndex(optionTexts, candidates) {
    const keyOf = (s) => countryKeyText(String(s || "").replace(/\s*\(?\+\d{1,4}\)?\s*$/, ""));
    const wants = new Set(candidates.map(keyOf).filter(Boolean));
    if (!wants.size) return -1;
    return optionTexts.findIndex((text) => wants.has(keyOf(text)));
  }
  // @pure-end us-country-option

  // @pure-begin required-marker (tests/fix-pass-2026-12-03b.test.js runs this block alone)
  /**
   * Option texts carry the form's required marker: Paylocity's SMS consent options read "Yes*"
   * (2026-12-03), others "Yes (required)" / "Yes [required]" / "Yes (*)". The marker is not part
   * of the answer; a text that is only a marker stays as it is.
   */
  const REQUIRED_MARKER_TAIL_RE = /\s*(?:\*+|\(\s*\*\s*\)|\(\s*required\s*\)|\[\s*required\s*\])\s*$/i;
  function stripRequiredMarker(text) {
    let t = String(text ?? "").trim();
    for (let i = 0; i < 3; i += 1) {
      const cut = t.replace(REQUIRED_MARKER_TAIL_RE, "").trim();
      if (!cut || cut === t) break;
      t = cut;
    }
    return t;
  }
  // @pure-end required-marker

  function optionMatches(optionText, desired) {
    optionText = stripRequiredMarker(optionText);
    desired = stripRequiredMarker(desired);
    optionText = stripEeoQualifier(optionText);
    const dialStripped = stripDialCode(optionText);
    if (dialStripped && dialStripped !== String(optionText || "").trim()) optionText = dialStripped;
    const opt = normalize(optionText);
    const want = normalize(desired);
    if (!opt || !want) return false;
    if (opt === want) return true;

    const optLoose = normalizeLoose(optionText);
    const wantLoose = normalizeLoose(desired);
    if (optLoose && wantLoose && optLoose === wantLoose) return true;
    // "United States" never fuzzy-matches "United States Minor Outlying Islands" (Indeed #20).
    if (usCountryOptionConflict(optionText, desired)) return false;

    if (isYesNoValue(want)) {
      const yes = YES_VALUES.has(want);
      // Status dropdowns (U.S. Citizen / LPR / EAD) are not Yes/No — never match via yes/no.
      if (
        /\b(citizen|permanent resident|green card|ead|visa holder|lawful)\b/.test(optLoose) &&
        !/^(yes|no|y|n)$/.test(optLoose)
      ) {
        return false;
      }
      if (yes) {
        return opt === "yes" || opt === "y" || opt.startsWith("yes ") || opt.startsWith("yes,");
      }
      return opt === "no" || opt === "n" || opt.startsWith("no ") || opt.startsWith("no,");
    }

    // Short answers ("Male", "Man", "M", "Asian") must match whole words: "female" contains "male"
    // (Yoga Alliance JazzHR 2026-11-15 picked Female for a Male profile).
    if (wantLoose.length <= 4 || optLoose.length <= 4) {
      const hasWord = (hay, needle) => Boolean(needle) && ` ${hay} `.includes(` ${needle} `);
      return hasWord(optLoose, wantLoose) || hasWord(wantLoose, optLoose);
    }
    // Fuzzy paths below must never cross Yes/No or negated/affirmative answers.
    if (optionPolarityConflict(optLoose, wantLoose)) return false;
    if (opt.includes(want) || want.includes(opt) || optLoose.includes(wantLoose) || wantLoose.includes(optLoose)) {
      return true;
    }

    // Token overlap for longer labels (e.g. disability / veteran phrasing).
    const wantTokens = wantLoose.split(" ").filter((t) => t.length > 2);
    if (wantTokens.length >= 3) {
      const hit = wantTokens.filter((t) => optLoose.includes(t)).length;
      if (hit / wantTokens.length >= 0.6) return true;
    }
    return false;
  }

  function optionMatchesAny(optionText, candidates, key = null) {
    // EEO keys never pick a decline-type option, whatever the candidate list says.
    if (key && EEO_FILL_KEYS.has(key) && isEeoDeclineText(optionText)) return false;
    return candidates.some((c) => optionMatches(optionText, c));
  }

  /** The person's own wider ethnicity wording, set when the profile value is resolved. */
  let raceEthnicityDetailText = "";

  /**
   * Which option of a whole list to take: the first match, except for GROUP_PICK_KEYS, where
   * the list is judged as a whole (see option-group-pick). -1 = none, leave the control alone.
   */
  function pickOptionIndex(optionTexts, candidates, key = null) {
    if (key === "timeZone") return pickTimeZoneOption(optionTexts, candidates[0]);
    if (key === "atWillAcknowledge") return pickAffirmativeAckIndex(optionTexts);
    if (key === "raceEthnicity") {
      const matched = [];
      optionTexts.forEach((text, i) => {
        if (optionMatchesAny(text, candidates, key)) matched.push(i);
      });
      return pickSubgroupOption(optionTexts, matched, candidates, raceEthnicityDetailText);
    }
    // An option equal to the answer beats an earlier fuzzy hit ("United States" vs "United
    // States Minor Outlying Islands", "Virginia" vs "West Virginia").
    const exact = exactOptionIndex(optionTexts.map(stripRequiredMarker), candidates.map(stripRequiredMarker));
    if (exact >= 0 && optionMatchesAny(optionTexts[exact], candidates, key)) return exact;
    return optionTexts.findIndex((text) => optionMatchesAny(text, candidates, key));
  }

  function pickOptionNode(nodes, candidates, key = null) {
    const i = pickOptionIndex(
      nodes.map((n) => n.textContent),
      candidates,
      key
    );
    return i >= 0 ? nodes[i] : undefined;
  }

  /** Radios / checkboxes that belong to the same question as `el`. */
  function choiceGroupOf(el) {
    const type = String(el?.type || "").toLowerCase();
    if (el?.name) {
      const scope = el.form || document;
      const sameName = [...scope.querySelectorAll(`input[type="${type}"]`)].filter((n) => n.name === el.name);
      if (sameName.length > 1) return sameName;
    }
    const box = el?.closest?.("fieldset, [role='radiogroup'], [role='group']");
    const inBox = box ? [...box.querySelectorAll(`input[type="${type}"]`)] : [];
    return inBox.length > 1 ? inBox : [el];
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Poll predicate every intervalMs until it returns truthy or timeoutMs passes.
   * Returns the truthy value, or null on timeout. Use instead of a fixed sleep only when
   * the code after the sleep checks one specific signal — never as a generic "settle".
   */
  async function waitUntil(predicate, timeoutMs, intervalMs = 100) {
    const end = Date.now() + Math.max(0, Number(timeoutMs) || 0);
    for (;;) {
      try {
        const v = predicate();
        if (v) return v;
      } catch (err) {
        globalThis.__bbSwallow?.(err);
      }
      const left = end - Date.now();
      if (left <= 0) return null;
      await sleep(Math.min(intervalMs, left));
    }
  }

  function fillSelect(select, value, key = null) {
    if (value == null || value === "") return false;
    const candidates = key ? expandValueCandidates(key, value) : [String(value)];
    const selectOptions = [...select.options];
    const match =
      selectOptions[
        pickOptionIndex(
          selectOptions.map((o) => o.textContent || o.value),
          candidates,
          key
        )
      ];
    if (!match) return false;
    // Never pick the "Select a country" prompt row, and never re-set a choice that already
    // fits: Deloitte (Avature) 2026-12-04 reset a selected Country to "Select a country".
    const current = selectOptions[select.selectedIndex];
    const currentEmpty = selectedOptionIsEmpty(select);
    const matchEmpty = selectOptionIsEmpty({
      text: cleanLabelText(match.textContent || match.value || ""),
      value: match.value,
      index: match.index
    });
    if (selectKeepsCurrentChoice({ currentEmpty, matchEmpty, sameOption: current === match })) {
      return !currentEmpty;
    }
    select.value = match.value;
    select.dispatchEvent(new Event("input", { bubbles: true }));
    select.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }

  /** Greenhouse / Ashby / generic React-Select control detection. */
  function getReactSelectRoot(el) {
    if (!el) return null;
    return (
      el.closest(".select__control") ||
      el.closest("[class*='select__control']") ||
      el.closest(".select__container") ||
      el.closest("[class*='react-select']") ||
      null
    );
  }

  function isReactSelectInput(el) {
    if (!el) return false;
    if (el.classList?.contains("select__input")) return true;
    if (/^react-select-\d+-input$/i.test(el.id || "")) return true;
    if (el.closest?.(".select__input-container, [class*='select__input']")) return true;
    return Boolean(getReactSelectRoot(el));
  }

  const EDITOR_STYLE_OPTION_RE =
    /^(heading\s*[1-6]|paragraph|normal(\s+text)?|body(\s+text)?|title|subtitle|blockquote|code block)$/i;

  function isEditorChrome(el) {
    if (!el?.closest) return false;
    if (
      el.closest(
        "[role='toolbar'], [role='menubar'], .ql-toolbar, .ql-formats, .ProseMirror-menubar, .tox-toolbar, .tox-editor-header, .tox-menubar"
      )
    ) {
      return true;
    }
    const cls = String(el.className || "");
    if (/\b(ql-|tox-|ProseMirror-menu|tiptap-toolbar|editor-toolbar|rich-text-toolbar)\b/i.test(cls)) {
      return true;
    }
    const t = buttonChoiceText(el);
    if (EDITOR_STYLE_OPTION_RE.test(t)) return true;
    const aria = `${el.getAttribute?.("aria-label") || ""} ${el.getAttribute?.("title") || ""}`;
    if (
      /\b(text style|heading style|paragraph format|font family|font size|text align|align (left|center|right|justify)|bold|italic|underline)\b/i.test(
        aria
      )
    ) {
      return true;
    }
    if (el.closest("[contenteditable='true'], .ProseMirror, .ql-editor") && !isRichTextEditor(el)) {
      return true;
    }
    return Boolean(nearestEssayEditor(el));
  }

  function isLikelyEssayEditor(el) {
    if (!el) return false;
    const role = (el.getAttribute("role") || "").toLowerCase();
    if (role === "combobox" || role === "listbox" || el.getAttribute("aria-haspopup") === "listbox") {
      return false;
    }
    try {
      const rect = el.getBoundingClientRect();
      return rect.width >= 120 && rect.height >= 48;
    } catch {
      return false;
    }
  }

  function nearestEssayEditor(el) {
    if (!el?.closest) return null;
    let node = el.parentElement;
    for (let i = 0; i < 6 && node && node !== document.body; i += 1) {
      const editors = [
        ...node.querySelectorAll("[contenteditable='true'], .ProseMirror, .ql-editor")
      ].filter(isLikelyEssayEditor);
      if (editors.length > 1) return null;
      if (editors.length === 1 && editors[0] !== el && !editors[0].contains(el)) {
        const rect = node.getBoundingClientRect();
        if (rect.height > 0 && rect.height < 520) return editors[0];
      }
      node = node.parentElement;
    }
    return null;
  }

  function looksLikeCombobox(el) {
    if (!el) return false;
    if (isRichTextEditor(el) || el.isContentEditable) return false;
    if (isEditorChrome(el)) return false;
    if (isReactSelectInput(el)) return true;
    const role = (el.getAttribute("role") || "").toLowerCase();
    if (role === "combobox" || role === "listbox") return true;
    if (el.getAttribute("aria-haspopup") === "listbox") return true;
    if (el.getAttribute("aria-haspopup") === "true" && el.getAttribute("aria-autocomplete")) {
      return true;
    }
    if (el.getAttribute("aria-autocomplete") === "list") return true;
    if (el.closest?.(".select__control, [class*='select__control']")) return true;
    const combo = el.closest?.('[role="combobox"]');
    if (combo && !isEditorChrome(combo) && !isRichTextEditor(combo)) return true;
    return false;
  }

  function collectVisibleOptions(root = document) {
    const selectors = [
      ".select__option",
      "[class*='select__option']",
      '[id*="react-select-"][id*="-option-"]',
      '[role="option"]',
      '[role="menuitem"]',
      '[role="menuitemradio"]',
      '[role="treeitem"]',
      "li[data-value]",
      ".select-option",
      '[data-automation-id="promptOption"]',
      '[data-automation-id*="promptOption"]',
      '[data-automation-id="menuItem"]',
      '[data-automation-id*="menuItem"]'
    ];
    const nodes = [];
    for (const sel of selectors) {
      try {
        nodes.push(...root.querySelectorAll(sel));
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* ignore */
      }
    }
    const seen = new Set();
    const out = [];
    for (const node of nodes) {
      if (seen.has(node)) continue;
      seen.add(node);
      // intl-tel-input's country list is never another control's menu.
      if (isPhoneWidgetOption(node)) continue;
      // Skip disabled / placeholder options.
      if (node.getAttribute("aria-disabled") === "true") continue;
      if (node.classList?.contains("select__option--is-disabled")) continue;
      const text = cleanLabelText(node.textContent);
      if (!text || text.length > 300) continue;
      if (/^select\.\.\.?$/i.test(text)) continue;
      if (isEditorChrome(node) || EDITOR_STYLE_OPTION_RE.test(text)) continue;
      const style = window.getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") continue;
      out.push(node);
    }
    return out;
  }

  function clickOptionNode(node) {
    if (!node) return false;
    const clickable =
      node.closest("[role='option'], .select__option, [class*='select__option'], li, button") ||
      node;
    // React-Select listens to mousedown more reliably than click alone.
    clickable.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, cancelable: true, view: window })
    );
    clickable.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window })
    );
    clickable.dispatchEvent(
      new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window })
    );
    asSyntheticClick(() =>
      clickable.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, view: window })
      )
    );
    return true;
  }

  function openReactSelect(el) {
    if (isEditorChrome(el) || isRichTextEditor(el) || nearestEssayEditor(el)) return el;
    const control =
      getReactSelectRoot(el) ||
      el.closest?.("[class*='select__control']") ||
      el.closest?.('[role="combobox"]') ||
      el;
    const indicator =
      control.querySelector?.(
        ".select__dropdown-indicator, [class*='select__dropdown-indicator'], button[aria-label*='flyout'], button[aria-label*='Toggle']"
      ) || null;

    const target = indicator || control;
    target.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window })
    );
    target.dispatchEvent(
      new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window })
    );
    nativeClick(target);

    // Focus the real search input so filtering / keyboard works.
    const input =
      (el.tagName === "INPUT" ? el : null) ||
      control.querySelector?.("input.select__input, input[role='combobox'], input") ||
      el;
    try {
      input.focus?.();
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
    return input;
  }

  function setReactSelectFilter(input, text) {
    if (!input || input.tagName !== "INPUT") return;
    setNativeValue(input, text);
    // React-Select also watches InputEvent / keyup.
    input.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
    input.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: text.slice(-1) || "a" }));
    input.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: text.slice(-1) || "a" }));
  }

  function clearReactSelectFilter(input) {
    if (!input || input.tagName !== "INPUT") return;
    setNativeValue(input, "");
    input.dispatchEvent(new InputEvent("input", { bubbles: true, data: "", inputType: "deleteContentBackward" }));
  }

  /** The listbox a combobox names in aria-controls / aria-owns (same document or shadow root). */
  function ownListboxOf(el) {
    const ids = [el?.getAttribute?.("aria-controls"), el?.getAttribute?.("aria-owns")]
      .join(" ")
      .split(/\s+/)
      .filter(Boolean);
    if (!ids.length) return null;
    let rootNode = document;
    try {
      rootNode = el.getRootNode?.() || document;
    } catch {
      rootNode = document;
    }
    for (const id of ids) {
      const lb = (typeof rootNode.getElementById === "function" ? rootNode.getElementById(id) : null) || document.getElementById(id);
      if (lb) return lb;
    }
    return null;
  }

  /** Options of this control's own open menu ([] when it names none or it is closed). */
  function ownVisibleOptions(el) {
    const lb = ownListboxOf(el);
    return lb ? collectVisibleOptions(lb) : [];
  }

  /** An option in a list that another control names as its own (a menu still open from the last field). */
  function isOtherControlsOption(node, ownerEl) {
    const id = node.closest?.('[role="listbox"]')?.id;
    if (!id) return false;
    const q = CSS.escape(id);
    return [...document.querySelectorAll(`[aria-controls~="${q}"], [aria-owns~="${q}"]`)].some(
      (el) => el !== ownerEl && !el.contains(ownerEl) && !ownerEl.contains?.(el)
    );
  }

  /** Close one react-select's menu (Escape on its own input), so the next field starts clean. */
  function closeOwnMenu(el) {
    if (el?.getAttribute?.("aria-expanded") !== "true") return;
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
  }

  async function waitForOptions(attempts = 8, delayMs = 80, ownerEl = null) {
    for (let i = 0; i < attempts; i += 1) {
      const own = ownerEl ? ownVisibleOptions(ownerEl) : [];
      const options = own.length
        ? own
        : collectVisibleOptions(document).filter((node) => !ownerEl || !isOtherControlsOption(node, ownerEl));
      if (options.length) return options;
      await sleep(delayMs);
    }
    return [];
  }

  /** Click Workday select / combobox chrome so promptOption list renders. */
  function openWorkdaySelect(el) {
    if (!el) return null;
    const widget =
      el.closest?.(
        '[data-automation-id*="selectWidget"], [data-automation-id*="SelectWidget"], [data-automation-id*="dropdown"], [data-automation-id*="Dropdown"]'
      ) ||
      el.closest?.('[role="combobox"]') ||
      el;
    const clickTarget =
      widget.querySelector?.(
        '[data-automation-id*="selectInput"], [data-automation-id*="multiSelectContainer"], button, [aria-haspopup="listbox"]'
      ) ||
      widget;
    try {
      scrollElIntoView(clickTarget);
      safeClick(clickTarget);
    } catch {
      try {
        el.click?.();
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* ignore */
      }
    }
    return el.tagName === "INPUT" || el.tagName === "TEXTAREA" ? el : widget.querySelector?.("input") || el;
  }

  async function fillCustomDropdown(el, value, key = null) {
    if (value == null || String(value).trim() === "") return false;
    if (isEditorChrome(el) || isRichTextEditor(el) || nearestEssayEditor(el)) return false;
    const candidates = key ? expandValueCandidates(key, value) : [String(value).trim()];
    const reactSelect = isReactSelectInput(el);
    const onWorkday = typeof isWorkdayPage === "function" ? isWorkdayPage() : false;

    // Prefer already-open menu options. A react-select only takes its own menu's options: another
    // control's open list (e.g. a phone country list) must not answer it (Greenhouse #181).
    let options = reactSelect ? ownVisibleOptions(el) : collectVisibleOptions(document);
    let match = pickOptionNode(options, candidates, key);
    if (match) return clickOptionNode(match);

    const input = onWorkday ? openWorkdaySelect(el) : openReactSelect(el);
    const ownerEl = reactSelect ? input || el : null;
    options = await waitForOptions(
      onWorkday ? 16 : reactSelect ? 10 : 6,
      onWorkday ? 120 : reactSelect ? 100 : 80,
      ownerEl
    );
    if (
      nearestEssayEditor(el) ||
      (options.length > 0 &&
        options.every((n) => EDITOR_STYLE_OPTION_RE.test(cleanLabelText(n.textContent))))
    ) {
      try {
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true })
        );
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* ignore */
      }
      return false;
    }
    match = pickOptionNode(options, candidates, key);
    if (match) {
      const ok = clickOptionNode(match);
      if (reactSelect) clearReactSelectFilter(input);
      return ok;
    }

    // Filter the menu (Greenhouse React-Select / Workday searchable), then pick.
    const filterText =
      candidates.find((c) => String(c).trim().length > 3 && !isYesNoValue(c)) ||
      candidates.find((c) => String(c).trim().length >= 1 && !isYesNoValue(c)) ||
      candidates.find((c) => /^(Yes|No)$/i.test(String(c).trim())) ||
      candidates[0];

    if (input && input.tagName === "INPUT") {
      if (reactSelect) setReactSelectFilter(input, filterText);
      else setReactFriendlyValue(input, filterText);
      options = await waitForOptions(onWorkday ? 16 : reactSelect ? 10 : 6, onWorkday ? 120 : 100, ownerEl);
      match = pickOptionNode(options, candidates, key);
      // Async react-selects (Greenhouse Location geocoder) show the old list / "Loading…" first.
      for (let i = 0; !match && reactSelect && i < 12; i += 1) {
        await sleep(150);
        options = await waitForOptions(1, 0, ownerEl);
        match = pickOptionNode(options, candidates, key);
      }
      if (match) {
        const ok = clickOptionNode(match);
        if (reactSelect) clearReactSelectFilter(input);
        return ok;
      }

      // Keyboard fallback: highlight the first filtered option and confirm — but only when the
      // highlighted option is the one we want. A blind Enter on an unfiltered / virtualised list
      // picked "Albania +355" for a US phone country (Greenhouse FormativGroup 2026-11-16).
      input.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "ArrowDown", code: "ArrowDown" })
      );
      await sleep(60);
      const focusedOpt = document.querySelector(
        ".select__option--is-focused, [class*='option--is-focused'], [role='option'][aria-selected='true']"
      );
      // GROUP_PICK_KEYS are decided on the whole list above, never by the highlighted row.
      if (!focusedOpt || GROUP_PICK_KEYS.has(key) || !optionMatchesAny(focusedOpt.textContent, candidates, key)) {
        if (reactSelect) clearReactSelectFilter(input);
        input.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape", code: "Escape" }));
        return false;
      }
      input.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Enter", code: "Enter" })
      );
      await sleep(80);

      const root = getReactSelectRoot(el) || el.closest?.(".select__control")?.parentElement;
      const selected = root?.querySelector?.(
        ".select__single-value, .select__multi-value__label, [class*='select__single-value']"
      );
      if (selected && optionMatchesAny(selected.textContent, candidates, key)) {
        if (reactSelect) clearReactSelectFilter(input);
        return true;
      }

      if (reactSelect) clearReactSelectFilter(input);
      input.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape", code: "Escape" }));
    }

    return false;
  }

  function fillCheckboxOrRadio(el, value, key = null) {
    if (value == null || value === "") return false;
    const candidates = key ? expandValueCandidates(key, value) : [String(value)];
    const wantYes = YES_VALUES.has(normalize(value));
    const label = labelTextForControl(el);
    const optionSide = normalize(el.value || "") || label;

    // Never tick / pick a "decline to self-identify" style choice (control rule 5). A box the
    // page ticked earlier is cleared when the profile has the real EEO value for this key.
    const ownChoiceText = eeoChoiceOwnText(el) || label;
    if (
      (el.type === "checkbox" || el.type === "radio") &&
      isEeoDeclineText(ownChoiceText) &&
      ((key && EEO_FILL_KEYS.has(key)) || isEeoContextText(ownChoiceText) || isEeoContextText(eeoContextTextForControl(el)))
    ) {
      if (el.type === "checkbox" && el.checked && key && EEO_FILL_KEYS.has(key) && candidates.length) {
        nativeClick(el);
        return true;
      }
      return false;
    }

    // Race / ethnicity and time zone: judge the whole group, not each choice on its own
    // (three "… Asian (…)" choices all contain the profile's category).
    if (key && GROUP_PICK_KEYS.has(key) && (el.type === "checkbox" || el.type === "radio")) {
      const group = choiceGroupOf(el);
      if (group.length > 1) {
        const texts = group.map((n) => radioOptionLabel(n) || labelTextForControl(n) || String(n.value || ""));
        const picked = group[pickOptionIndex(texts, candidates, key)];
        if (!picked) return false;
        if (picked !== el) {
          // Same as the single-choice path below: a box that is not the answer is not left ticked.
          if (el.type === "checkbox" && el.checked) nativeClick(el);
          return el.type === "checkbox";
        }
        if (el.type === "radio") clickChip(el);
        else if (!el.checked) nativeClick(el);
        return true;
      }
    }

    if (el.type === "checkbox") {
      // Greenhouse "question_<id>[]" groups: the value is a number, the option text is the sibling label.
      const ownLabel = isYesNoValue(value) ? "" : choiceLabelByFor(el);
      // A Yes / No checkbox pair (Lever state-residence question, 2026-12-04): tick only the box
      // whose own text is the answer — "Yes" used to tick both boxes, "No" left both empty.
      const pairPick = isYesNoValue(value)
        ? yesNoPairBoxShouldCheck(
            [radioOptionLabel(el), choiceLabelByFor(el), String(el.value || "")],
            wantYes
          )
        : null;
      const shouldCheck = pairPick !== null
        ? pairPick
        : isYesNoValue(value)
        ? wantYes
        : optionMatchesAny(optionSide, candidates, key) ||
          optionMatchesAny(label, candidates, key) ||
          Boolean(ownLabel && optionMatchesAny(ownLabel, candidates, key));
      if (el.checked !== shouldCheck) nativeClick(el);
      return true;
    }

    if (el.type === "radio") {
      const optionLabel = radioOptionLabel(el) || optionSide;
      const matchesOption =
        optionMatchesAny(el.value, candidates, key) ||
        optionMatchesAny(optionSide, candidates, key) ||
        optionMatchesAny(optionLabel, candidates, key);
      const bareLabel = stripRequiredMarker(optionLabel);
      const yesNoOnGroup =
        isYesNoValue(value) &&
        ((wantYes && /^(yes|y)$/i.test(bareLabel)) ||
          (!wantYes && /^(no|n)$/i.test(bareLabel)) ||
          (wantYes && (optionSide.startsWith("yes") || optionSide === "y")) ||
          (!wantYes &&
            (optionSide === "no" ||
              optionSide.startsWith("no ") ||
              optionSide.startsWith("no,") ||
              optionSide === "n")));
      if (matchesOption || yesNoOnGroup) {
        clickChip(el);
        return true;
      }
    }
    return false;
  }

  function stripEmoji(text) {
    return String(text || "")
      // eslint-disable-next-line no-misleading-character-class -- strips zero-width / emoji code points on purpose
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function buttonChoiceText(el) {
    const raw = stripEmoji(
      cleanLabelText(el?.textContent || el?.innerText || el?.getAttribute?.("aria-label") || el?.value || "")
    );
    return stripRequiredMarker(raw);
  }

  function isNavOrSubmitChip(el) {
    const t = normalize(buttonChoiceText(el));
    return /\b(send application|go back|submit|sign up|log in|next|continue)\b/.test(t);
  }

  const RATE_CHIP_RE = /^\$?\s*\d+(\.\d+)?$/;
  const YES_NO_CHIP_RE = /^(yes|no|y|n)$/i;

  function isYesNoChoiceButton(el) {
    if (!el || el.disabled) return false;
    return YES_NO_CHIP_RE.test(buttonChoiceText(el));
  }

  function isChoiceChip(el) {
    if (!el || el.disabled || isNavOrSubmitChip(el) || isEditorChrome(el)) return false;
    // A react-select's own "Clear selections" / "Toggle flyout" buttons and upload-source buttons are no answers.
    if (el.closest?.(".select__control, [class*='select__control'], [class*='select__indicator']")) return false;
    if (/^(attach|dropbox|google drive|enter manually)$/i.test(buttonChoiceText(el))) return false;
    const tag = el.tagName.toLowerCase();
    const t = buttonChoiceText(el);
    if (!t || t.length > 60) return false;
    if (el.querySelector?.("textarea, select, [contenteditable='true']")) return false;
    const extraInput = el.querySelector?.(
      'input:not([type="radio"]):not([type="checkbox"]):not([type="hidden"])'
    );
    if (extraInput) return false;
    const rect = el.getBoundingClientRect();
    const hasHiddenChoice = Boolean(el.querySelector?.('input[type="radio"], input[type="checkbox"]'));
    if (!hasHiddenChoice && (rect.width < 24 || rect.height < 18 || rect.width > 640)) return false;
    if (YES_NO_CHIP_RE.test(t) || RATE_CHIP_RE.test(t) || /^custom$/i.test(t)) return true;
    if (/right away|two weeks after offer|after a specific date|prefer not/i.test(t)) return true;
    if (tag === "button" || el.getAttribute("role") === "button" || el.getAttribute("role") === "radio") {
      return t.split(/\s+/).length <= 8;
    }
    if (tag === "label" && hasHiddenChoice) return YES_NO_CHIP_RE.test(t) || t.split(/\s+/).length <= 8;
    return false;
  }

  function isChoiceButtonSelected(el) {
    if (!el) return false;
    const pressed = el.getAttribute("aria-pressed");
    const checked = el.getAttribute("aria-checked");
    if (pressed === "true" || checked === "true") return true;
    if (el.getAttribute("data-state") === "on" || el.getAttribute("data-selected") === "true") {
      return true;
    }
    return /\b(selected|active|checked|pressed)\b/i.test(el.className || "");
  }

  function questionTextNearNode(el, optionLabels = []) {
    const labelledBy = el?.getAttribute?.("aria-labelledby") || "";
    if (labelledBy) {
      const fromIds = labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent || "")
        .join(" ");
      const t = stripEmoji(cleanLabelText(fromIds));
      if (
        t.length >= 8 &&
        !looksLikeEditorChromeValue(t) &&
        !isInstructionalFieldLabel(t) &&
        !isPlaceholderFieldLabel(t)
      ) {
        return t.slice(0, 1000);
      }
    }
    const legend = el?.matches?.("fieldset, [role='radiogroup'], [role='group']")
      ? el.querySelector(":scope > legend")
      : el?.closest?.("fieldset")?.querySelector("legend");
    if (legend) {
      const t = stripEmoji(cleanLabelText(legend.textContent));
      if (
        t.length >= 8 &&
        !looksLikeEditorChromeValue(t) &&
        !isInstructionalFieldLabel(t) &&
        !isPlaceholderFieldLabel(t)
      ) {
        return t.slice(0, 1000);
      }
    }

    let walk = el;
    for (let up = 0; up < 5 && walk; up += 1) {
      let sib = walk.previousElementSibling;
      while (sib) {
        const t = stripEmoji(cleanLabelText(sib.innerText || sib.textContent || ""));
        if (
          t.length >= 24 &&
          !looksLikeEditorChromeValue(t) &&
          !isInstructionalFieldLabel(t) &&
          (/[?]/.test(t) ||
            /\b(please (describe|share|answer|explain)|share an example|describe your|tell us about)\b/i.test(
              t
            ))
        ) {
          const qs = t.match(/[^?]*\?/g);
          return (qs?.[qs.length - 1] || t).trim().slice(0, 1000);
        }
        sib = sib.previousElementSibling;
      }
      walk = walk.parentElement;
    }

    let node = el;
    for (let i = 0; i < 6 && node; i += 1) {
      let stripped = stripEmoji(cleanLabelText(node.innerText || node.textContent || ""));
      for (const opt of optionLabels) {
        if (opt) stripped = stripped.replace(new RegExp(opt.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "ig"), " ");
      }
      stripped = stripped
        .replace(/\brequired\b/gi, " ")
        .replace(/\bthe client has input a budget of\b[^.?\n]*/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (isInstructionalFieldLabel(stripped) || isPlaceholderFieldLabel(stripped)) {
        node = node.parentElement;
        continue;
      }
      if (
        stripped.length >= 12 &&
        stripped.length <= 220 &&
        /[?]|\b(authorized|sponsorship|eligible|require|confirm|available|hourly rate|start|describe|share an example|gender|race|ethnicity|orientation|veteran|disability)\b/i.test(
          stripped
        )
      ) {
        const qs = stripped.match(/[^?]*\?/g);
        if (qs?.length) {
          const last = qs[qs.length - 1].trim();
          if (last.length >= 12 && !isInstructionalFieldLabel(last)) return last.slice(0, 1000);
        }
        return stripped.slice(0, 1000);
      }
      node = node.parentElement;
    }
    const prev = el.previousElementSibling || el.parentElement?.previousElementSibling;
    if (prev) {
      const t = stripEmoji(cleanLabelText(prev.textContent));
      if (
        t.length >= 12 &&
        t.length <= 160 &&
        !isInstructionalFieldLabel(t) &&
        !isPlaceholderFieldLabel(t) &&
        !looksLikeEditorChromeValue(t)
      ) {
        return t.slice(0, 1000);
      }
    }
    return "";
  }

  function siblingContainsOtherEssay(sib, self) {
    if (!sib?.querySelector) return false;
    return [...sib.querySelectorAll("[contenteditable='true'], .ProseMirror, .ql-editor")].some(
      (ed) => ed !== self && isLikelyEssayEditor(ed)
    );
  }

  function essayQuestionForEditor(el) {
    const promptRe =
      /[?]|\b(please (describe|share|answer|explain|confirm)|share an example|describe your|tell us about|what did you|which .+ (do you|you currently) hold|certif(?:ied|ication|ications)? you currently hold)\b/i;
    let node = el;
    for (let up = 0; up < 6 && node; up += 1) {
      let sib = node.previousElementSibling;
      while (sib) {
        if (siblingContainsOtherEssay(sib, el)) break;
        const t = stripEmoji(cleanLabelText(sib.innerText || sib.textContent || ""));
        if (t.length >= 24 && promptRe.test(t) && !looksLikeEditorChromeValue(t)) {
          const parts = t.split(/(?=please answer this question from the client)/i).filter((p) => p.trim());
          const chunk = (parts.length ? parts[parts.length - 1] : t)
            .replace(/please answer this question from the client\s*(required)?/gi, " ")
            .replace(/\s+/g, " ")
            .trim();
          if (chunk.length >= 24 && !looksLikeEditorChromeValue(chunk)) return chunk.slice(0, 1000);
        }
        sib = sib.previousElementSibling;
      }
      node = node.parentElement;
    }
    const near = questionTextNearNode(el);
    return looksLikeEditorChromeValue(near) ? "" : near;
  }

  function collectChipCandidates() {
    const seen = new Set();
    const out = [];
    const push = (el) => {
      if (!el || seen.has(el) || !isChoiceChip(el)) return;
      seen.add(el);
      out.push(el);
    };
    for (const el of document.querySelectorAll(
      'button, [role="button"], [role="radio"], [aria-pressed], [tabindex="0"]'
    )) {
      push(el);
    }
    for (const el of document.querySelectorAll("div, span, label")) {
      if (el.childElementCount > 3) continue;
      const raw = el.innerText || el.textContent || "";
      if (raw.length > 80) continue;
      const t = buttonChoiceText(el);
      if (
        YES_NO_CHIP_RE.test(t) ||
        RATE_CHIP_RE.test(t) ||
        /^custom$/i.test(t) ||
        /^(right away|two weeks after offer|after a specific date)$/i.test(t)
      ) {
        push(el);
      }
    }
    return out;
  }

  function classifyChipGroup(buttons) {
    const labels = buttons.map((b) => buttonChoiceText(b));
    const styles = labels.filter((l) => EDITOR_STYLE_OPTION_RE.test(l)).length;
    if (styles >= 2) return "";
    const yesNo = labels.filter((l) => YES_NO_CHIP_RE.test(l)).length;
    const rates = labels.filter((l) => RATE_CHIP_RE.test(l)).length;
    const starts = labels.filter((l) =>
      /^(right away|two weeks after offer|after a specific date)$/i.test(l)
    ).length;
    if (yesNo === 2 && buttons.length <= 3) return "yesno";
    if (rates >= 2 && rates >= buttons.length - 1 && buttons.length <= 8) return "rate";
    if (starts >= 2 && starts >= buttons.length - 1 && buttons.length <= 5) return "start";
    if (buttons.length >= 2 && buttons.length <= 8 && yesNo < 2 && rates < 2) return "option";
    return "";
  }

  function collectNamedRadioGroups() {
    const radios = [...document.querySelectorAll('input[type="radio"]')].filter(
      (el) => !el.disabled && !isEditorChrome(el)
    );
    const byKey = new Map();
    for (const el of radios) {
      const key = el.name || `id:${el.id || ""}`;
      if (!key || key === "id:") continue;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(el);
    }
    const groups = [];
    for (const [, buttons] of byKey) {
      if (buttons.length < 2 || buttons.length > 8) continue;
      const labels = buttons.map((b) => radioOptionLabel(b));
      const yesNo = labels.filter((l) => YES_NO_CHIP_RE.test(l)).length;
      const rates = labels.filter((l) => RATE_CHIP_RE.test(l)).length;
      const starts = labels.filter((l) =>
        /^(right away|two weeks after offer|after a specific date)$/i.test(l)
      ).length;
      let kind = "";
      if (yesNo === 2 && labels.length <= 3) kind = "yesno";
      else if (rates >= 2 && rates >= labels.length - 1) kind = "rate";
      else if (starts >= 2 && starts >= labels.length - 1) kind = "start";
      else if (labels.length >= 2 && yesNo < 2 && rates < 2) kind = "option";
      if (!kind) continue;
      const root =
        buttons[0].closest("fieldset, [role='radiogroup'], [role='group']") ||
        (() => {
          let node = buttons[0].parentElement;
          while (node) {
            if (buttons.every((b) => node.contains(b))) {
              const tighter = [...node.children].find((k) => buttons.every((b) => k.contains(b)));
              if (tighter) {
                node = tighter;
                continue;
              }
              return node;
            }
            node = node.parentElement;
          }
          return buttons[0].parentElement;
        })();
      groups.push({
        root,
        buttons,
        kind,
        labels,
        question: questionTextNearNode(root || buttons[0].parentElement, labels),
        selected: buttons.some((b) => b.checked)
      });
    }
    return groups;
  }

  function collectChoiceChipGroups() {
    const used = new WeakSet();
    const groups = [];

    for (const group of collectNamedRadioGroups()) {
      group.buttons.forEach((b) => {
        used.add(b);
        const lab = b.closest("label");
        if (lab) used.add(lab);
      });
      groups.push(group);
    }

    const candidates = collectChipCandidates();
    for (const start of candidates) {
      if (used.has(start)) continue;
      let root = start.parentElement;
      let chosen = null;
      for (let i = 0; i < 5 && root; i += 1) {
        const found = candidates.filter((el) => root.contains(el) && !used.has(el));
        const kind = classifyChipGroup(found);
        if (kind) {
          chosen = { root, buttons: found, kind };
          break;
        }
        root = root.parentElement;
      }
      if (!chosen && isYesNoChoiceButton(start)) {
        const oppositeRe = /^(yes|y)$/i.test(buttonChoiceText(start)) ? /^(no|n)$/i : /^(yes|y)$/i;
        let node = start.parentElement;
        for (let i = 0; i < 4 && node && !chosen; i += 1) {
          const partner = candidates.find(
            (el) =>
              el !== start &&
              !used.has(el) &&
              node.contains(el) &&
              oppositeRe.test(buttonChoiceText(el))
          );
          if (partner) chosen = { root: node, buttons: [start, partner], kind: "yesno" };
          node = node.parentElement;
        }
      }
      if (!chosen) continue;
      chosen.buttons.forEach((b) => used.add(b));
      const labels = chosen.buttons.map((b) => buttonChoiceText(b));
      groups.push({
        root: chosen.root,
        buttons: chosen.buttons,
        kind: chosen.kind,
        labels,
        question: questionTextNearNode(chosen.root || start, labels),
        selected: chosen.buttons.some((b) => isChoiceButtonSelected(b) || b.checked)
      });
    }
    return groups;
  }

    function radioOptionLabel(el) {
    if (!el) return "";
    if (el.id) {
      try {
        const byFor = labelByForId(el);
        if (byFor) {
          const clone = byFor.cloneNode(true);
          clone.querySelectorAll("input").forEach((n) => n.remove());
          const t = stripEmoji(cleanLabelText(clone.textContent));
          if (t) return t;
        }
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* ignore */
      }
    }
    const wrap = el.closest?.("label");
    if (wrap) {
      const clone = wrap.cloneNode(true);
      clone.querySelectorAll("input").forEach((n) => n.remove());
      const t = stripEmoji(cleanLabelText(clone.textContent));
      if (t) return t;
    }
    return buttonChoiceText(el) || String(el.value || "").trim();
  }

  function matchYesNoGroupKey(question) {
    const primary = normalize(question);
    if (!primary) return null;
    if (asksSponsorshipNotCitizenship(primary)) return "needsSponsorship";
    if (/\bcitizen/.test(primary) || /\bcitizenship\b/.test(primary)) return "citizenship";
    if (isAuthorizedWithoutSponsorship(primary)) return "workAuthorized";
    if (/\b(require|need)\b/.test(primary) && /\bsponsorship\b/.test(primary)) {
      return "needsSponsorship";
    }
    if (/\b(eligible|legally authorized|authorized)\b/.test(primary) && /\bwork\b/.test(primary)) {
      return "workAuthorized";
    }
    if (/\bcountry where the job is located\b/.test(primary)) return "workAuthorized";
    if (/\brelocate\b/.test(primary)) return "willingToRelocate";
    if (/\b(willing|able|open) to travel\b/.test(primary)) return "willingToTravel";
    if (/\bover 18\b|\bat least 18\b/.test(primary)) return "over18";
    return matchApplicantKey(primary, primary);
  }

  function parseDollarAmount(text) {
    const m = String(text || "").replace(/,/g, "").match(/\$?\s*(\d+(?:\.\d+)?)/);
    return m ? Number(m[1]) : NaN;
  }

  function pickRateOption(labels, applicantInfo, question) {
    const nums = labels
      .map((label) => ({ label, n: parseDollarAmount(label) }))
      .filter((row) => Number.isFinite(row.n));
    if (!nums.length) return "";
    const want = parseDollarAmount(
      applicantInfo?.salaryExpectation || applicantInfo?.desiredSalary || applicantInfo?.hourlyRate || ""
    );
    if (Number.isFinite(want)) {
      nums.sort((a, b) => Math.abs(a.n - want) - Math.abs(b.n - want));
      return nums[0].label;
    }
    const range = String(question || "").match(/\$\s*(\d+(?:\.\d+)?).{0,24}\$\s*(\d+(?:\.\d+)?)/);
    if (range) {
      const max = Number(range[2]);
      const hit = nums.find((row) => row.n === max);
      if (hit) return hit.label;
    }
    return nums[nums.length - 1].label;
  }

  function pickStartOption(labels, applicantInfo) {
    const want = normalize(applicantInfo?.earliestStartDate || applicantInfo?.availableToStart || "");
    const opts = labels.filter(Boolean);
    const find = (re) => opts.find((o) => re.test(normalize(o)));
    if (/two week|2 week|14 day/.test(want)) {
      return find(/two week|2 week/) || find(/right away|immediate|asap/) || "";
    }
    if (/specific date/.test(want) && !/right away|immediate|asap|now|today/.test(want)) {
      return find(/specific date/) || find(/right away|immediate|asap/) || "";
    }
    return find(/right away|immediate|asap/) || "";
  }

  function visibleChipTarget(el) {
    if (!el) return null;
    if (el.tagName !== "INPUT") return el;
    const wrap = el.closest("label");
    if (wrap) return wrap;
    if (el.id) {
      try {
        const byFor = labelByForId(el);
        if (byFor) return byFor;
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* ignore */
      }
    }
    return el.parentElement || el;
  }

  function hiddenChoiceInput(el) {
    if (!el) return null;
    if (el.tagName === "INPUT" && (el.type === "radio" || el.type === "checkbox")) return el;
    return el.querySelector?.('input[type="radio"], input[type="checkbox"]') || null;
  }

  function clickChip(el) {
    if (!el) return false;
    const radio = hiddenChoiceInput(el);
    const target = visibleChipTarget(el);
    try {
      (target || el).scrollIntoView({ block: "center", inline: "nearest" });
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
    const fire = (node) => {
      if (!node) return;
      try {
        node.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
        node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* ignore */
      }
      nativeClick(node);
      try {
        node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
        node.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true }));
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* ignore */
      }
    };
    fire(target);
    if (radio && target !== radio) fire(radio);
    if (radio && !radio.checked) setNativeChecked(radio, true);
    return true;
  }

  function chipChoiceText(el, fallback = "") {
    if (!el) return fallback;
    if (el.tagName === "INPUT") return radioOptionLabel(el) || fallback;
    const nested = hiddenChoiceInput(el);
    if (nested) return radioOptionLabel(nested) || buttonChoiceText(el) || fallback;
    return buttonChoiceText(el) || fallback;
  }

  function clickChipValue(group, value, key = null) {
    const want = String(value || "").trim();
    if (!want || !group?.buttons?.length) return false;
    const labels = group.buttons.map((b, i) => group.labels?.[i] || chipChoiceText(b));
    const wantNum = parseDollarAmount(want);
    const skipSpecificDate = !/specific date/.test(normalize(want));
    const usable = (label) =>
      !(skipSpecificDate && /specific date/.test(normalize(label))) &&
      !(key && EEO_FILL_KEYS.has(key) && isEeoDeclineText(label));
    // EEO / self-ID chips and pills (Oracle HCM, Ashby 12-04 left gender, race and veteran
    // empty): the profile token ("not_veteran", "asian") never equals the option text, so match
    // through the per-key option lists like selects do. A decline-type value is no answer.
    if (key && EEO_FILL_KEYS.has(key)) {
      const candidates = expandValueCandidates(key, want);
      if (!candidates.length) return false;
      const eeoIdx = pickOptionIndex(labels, candidates, key);
      if (eeoIdx >= 0 && usable(labels[eeoIdx])) return clickChip(group.buttons[eeoIdx]);
      return false;
    }
    let idx = labels.findIndex((label) => usable(label) && optionMatches(label, want));
    if (idx < 0 && Number.isFinite(wantNum)) {
      idx = labels.findIndex((label) => parseDollarAmount(label) === wantNum);
    }
    if (idx < 0 && YES_VALUES.has(normalize(want))) {
      idx = labels.findIndex((label) => /^(yes|y)$/i.test(stripRequiredMarker(label)));
    }
    if (idx < 0 && NO_VALUES.has(normalize(want))) {
      idx = labels.findIndex((label) => /^(no|n)$/i.test(stripRequiredMarker(label)));
    }
    if (idx < 0) return false;
    return clickChip(group.buttons[idx]);
  }

  function fillChoiceChipGroups(applicantInfo = {}) {
    const filled = [];
    for (const group of collectChoiceChipGroups()) {
      if (group.selected) continue;
      let key = group.kind;
      let value = "";
      if (group.kind === "yesno") {
        key = matchYesNoGroupKey(group.question);
        value = key ? resolveApplicantValue(applicantInfo, key) : "";
      } else if (group.kind === "rate") {
        key = "salaryExpectation";
        value = pickRateOption(group.labels, applicantInfo, group.question);
      } else if (
        group.kind === "start" ||
        /available to start|when can you start|when are you available/i.test(group.question)
      ) {
        key = "earliestStartDate";
        value = pickStartOption(group.labels, applicantInfo);
      } else {
        const mapped = matchApplicantKey(normalize(group.question), normalize(group.question));
        if (mapped) {
          key = mapped;
          value = resolveApplicantValue(applicantInfo, mapped);
        }
      }
      if (!value) continue;
      if (clickChipValue(group, value, key)) {
        filled.push({ key, label: (group.question || value).slice(0, 80) });
      }
    }
    return filled;
  }

  function fillYesNoButtonGroups(applicantInfo = {}) {
    return fillChoiceChipGroups(applicantInfo);
  }

  function isRichTextEditor(el) {
    if (!el) return false;
    if (el.getAttribute("contenteditable") === "false") return false;
    const role = (el.getAttribute("role") || "").toLowerCase();
    if (role === "combobox" || role === "listbox" || el.getAttribute("aria-haspopup") === "listbox") {
      return false;
    }
    if (el.closest("nav, header, [role='toolbar'], .ql-toolbar, [class*='toolbar']")) return false;
    if (el.getAttribute("contenteditable") === "true") return true;
    if (el.classList?.contains("ProseMirror") || el.classList?.contains("ql-editor")) return true;
    if (el.getAttribute("role") === "textbox" && el.isContentEditable) return true;
    return false;
  }

  function collectRichTextEditors() {
    const nodes = [
      ...document.querySelectorAll(
        '[contenteditable="true"], .ProseMirror, .ql-editor, [role="textbox"][contenteditable="true"]'
      )
    ];
    return nodes.filter((el) => {
      if (!isRichTextEditor(el) || !isLikelyEssayEditor(el)) return false;
      const nested = el.parentElement?.closest("[contenteditable='true']");
      if (nested && nested !== el) return false;
      const style = window.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") return false;
      return true;
    });
  }

  function isEditorPlaceholderText(text) {
    const t = normalize(text);
    if (!t) return true;
    if (t.length > 240) return false;
    return (
      /format paragraph/.test(t) ||
      /heading dropdown/.test(t) ||
      /we want to hear from/.test(t) ||
      /authentic answer/.test(t) ||
      /communication style/.test(t) ||
      /fit for the role/.test(t) ||
      /on your own experience/.test(t) ||
      /^type (here|your answer|something)/.test(t) ||
      /^enter (text|your answer|a response)/.test(t) ||
      /^start typing/.test(t) ||
      /^write (your|an) answer/.test(t)
    );
  }

  function looksLikeEditorChromeValue(text) {
    const t = normalize(text);
    if (!t) return true;
    if (isEditorPlaceholderText(t)) return true;
    if (EDITOR_STYLE_OPTION_RE.test(t)) return true;
    if (/heading dropdown|text style|paragraph format|format paragraph/.test(t)) return true;
    return t.split(" ").length <= 8 && /\b(dropdown|toolbar|heading|placeholder)\b/.test(t);
  }

  function editorVisibleText(el) {
    const t = cleanLabelText(el?.innerText || el?.textContent || "");
    if (looksLikeEditorChromeValue(t)) return "";
    const ph = cleanLabelText(
      el?.getAttribute("data-placeholder") || el?.getAttribute("aria-placeholder") || ""
    );
    if (ph && (normalize(t) === normalize(ph) || t.startsWith(ph.slice(0, 16)))) return "";
    return t;
  }

  function isRichTextEmpty(el) {
    if (!el) return true;
    if (el.classList?.contains("is-editor-empty") || el.classList?.contains("ProseMirror-empty")) {
      return true;
    }
    if (el.querySelector?.(".is-editor-empty, .ProseMirror-empty, p.is-empty")) {
      const raw = cleanLabelText(el.innerText || el.textContent || "");
      if (isEditorPlaceholderText(raw) || looksLikeEditorChromeValue(raw) || raw.length < 8) {
        return true;
      }
    }
    return !editorVisibleText(el);
  }

  function rawEditorText(el) {
    return cleanLabelText(el?.innerText || el?.textContent || "");
  }

  function answerPresentInEditor(el, text) {
    const want = normalize(text).slice(0, 32);
    if (!want) return false;
    return normalize(rawEditorText(el)).includes(want);
  }

  function writeEditorPlainText(el, text) {
    el.innerHTML = "";
    const p = document.createElement("p");
    p.textContent = text;
    el.appendChild(p);
    try {
      el.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          cancelable: true,
          inputType: "insertText",
          data: text
        })
      );
    } catch {
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function collapseDuplicatedAnswer(el, text) {
    const raw = rawEditorText(el);
    const t = String(text || "").trim();
    if (!t) return;
    const nRaw = normalize(raw);
    const nT = normalize(t);
    const rest = nRaw.startsWith(nT) ? nRaw.slice(nT.length) : "";
    const duplicated = rest && rest.includes(nT.slice(0, Math.min(40, nT.length)));
    const hasPlaceholder = /we want to hear from|format paragraph|heading dropdown/i.test(raw);
    if (duplicated || (hasPlaceholder && nRaw.includes(nT.slice(0, 32)))) {
      writeEditorPlainText(el, t);
    }
  }

  async function fillContentEditable(el, value) {
    const text = String(value || "").trim();
    if (!el || !text || looksLikeEditorChromeValue(text)) return false;

    if (answerPresentInEditor(el, text)) {
      collapseDuplicatedAnswer(el, text);
      return true;
    }

    try {
      const rect = el.getBoundingClientRect();
      const x = rect.left + Math.min(48, Math.max(12, rect.width / 2));
      const y = rect.top + Math.min(rect.height - 10, Math.max(56, rect.height * 0.4));
      const opts = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y };
      el.dispatchEvent(new MouseEvent("mousedown", opts));
      el.dispatchEvent(new MouseEvent("mouseup", opts));
      el.dispatchEvent(new MouseEvent("click", opts));
      el.focus();
    } catch {
      try {
        el.focus();
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* ignore */
      }
    }

    const selectAll = () => {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
      return sel;
    };

    try {
      const sel = selectAll();
      document.execCommand("selectAll", false, null);
      document.execCommand("delete", false, null);
      document.execCommand("insertText", false, text);
      sel.collapseToEnd();
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* try other methods below */
    }
    await sleep(40);

    if (answerPresentInEditor(el, text)) {
      collapseDuplicatedAnswer(el, text);
      return true;
    }

    try {
      const dt = new DataTransfer();
      dt.setData("text/plain", text);
      const ev = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(ev, "clipboardData", { value: dt });
      selectAll();
      document.execCommand("delete", false, null);
      el.dispatchEvent(ev);
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
    await sleep(40);

    if (answerPresentInEditor(el, text)) {
      collapseDuplicatedAnswer(el, text);
      return true;
    }

    writeEditorPlainText(el, text);
    collapseDuplicatedAnswer(el, text);
    return answerPresentInEditor(el, text);
  }

  function detectCompensationStyle(context = "") {
    const t = String(context || "").toLowerCase();
    if (!t.trim()) return "unknown";
    if (
      /\b(hour|hourly|\/\s*hr|per\s*hr|per\s*hour|\$\/hr|rate)\b/.test(t) &&
      !/\b(year|annual|salary|\/\s*yr|per\s*year)\b/.test(t)
    ) {
      return "hourly";
    }
    if (/\b(year|yearly|annual|annually|salary|\/\s*yr|per\s*year|\/\s*annum)\b/.test(t)) {
      return "annual";
    }
    if (/\b(number only|numeric|amount only|enter (a )?number|digits only)\b/.test(t)) {
      return "number";
    }
    if (/\b(compensation|desired\s+pay|expected\s+pay|salary\s+expectation|desired\s+salary)\b/.test(t)) {
      return "annual";
    }
    return "unknown";
  }

  function formatCompensationForField(raw, fieldContext = "", key = "") {
    const hourlyDefault = "$60 per hour";
    const annualDefault = "$120000/yr";
    const style =
      key === "hourlyRate" ? "hourly" : detectCompensationStyle(fieldContext);
    const rawStr = String(raw || "").trim();
    const amountMatch = rawStr.replace(/,/g, "").match(/(\d+(?:\.\d+)?)/);
    const amount = amountMatch ? Number(amountMatch[1]) : NaN;
    const rawLower = rawStr.toLowerCase();
    const rawIsHourly =
      /\b(hour|hourly|\/\s*hr|per\s*hr|per\s*hour)\b/.test(rawLower) ||
      (Number.isFinite(amount) && amount > 0 && amount < 500);
    const rawIsAnnual =
      /\b(year|yearly|annual|\/\s*yr|per\s*year|salary)\b/.test(rawLower) ||
      (Number.isFinite(amount) && amount >= 1000);
    const hourlyAmount =
      Number.isFinite(amount) && rawIsHourly ? amount : 60;
    const annualAmount =
      Number.isFinite(amount) && rawIsAnnual ? Math.round(amount) : 120000;

    if (style === "hourly") {
      if (/\d/.test(rawStr) && rawIsHourly) {
        if (/hour|hr/i.test(rawStr)) return rawStr;
        return `$${hourlyAmount} per hour`;
      }
      return hourlyDefault;
    }
    if (style === "annual") {
      if (/\d/.test(rawStr) && rawIsAnnual) {
        if (/\/\s*yr|per\s*year|annual/i.test(rawStr)) return rawStr.replace(/,/g, "");
        return `$${annualAmount}/yr`;
      }
      return annualDefault;
    }
    if (style === "number") {
      if (/\bhour|hourly|\/\s*hr\b/.test(String(fieldContext || "").toLowerCase())) {
        return String(hourlyAmount);
      }
      return String(annualAmount);
    }
    if (rawStr) return rawStr.replace(/,/g, "");
    return annualDefault;
  }

  async function fillControl(el, value, key = null) {
    if (value == null || String(value).trim() === "") return false;
    // A "decline" EEO profile value is no answer: leave the field for the self-ID gate / user.
    if (key && EEO_FILL_KEYS.has(key) && isEeoDeclineToken(value)) return false;
    // "To Be Confirmed" / "Not provided" / "TBD" are never written (Paylocity 12-04).
    if (isPlaceholderValueText(value)) return false;
    if (el.disabled || el.readOnly) return false;
    if (isEditorChrome(el) && !isRichTextEditor(el)) return false;
    const tag = el.tagName.toLowerCase();
    const onWorkday = typeof isWorkdayPage === "function" && isWorkdayPage();

    let fillValue = value;
    if (key === "salaryExpectation" || key === "hourlyRate" || key === "desiredSalary") {
      const ctx = [
        questionLabelForControl(el),
        labelTextForControl(el),
        el.getAttribute?.("aria-label") || "",
        el.getAttribute?.("placeholder") || "",
        el.name || "",
        el.id || ""
      ].join(" ");
      fillValue = formatCompensationForField(value, ctx, key);
    }

    if (key === "phone" && onWorkday) {
      const formatted = formatPhoneForWorkday(fillValue);
      if (formatted) fillValue = formatted;
    } else if (key === "phone" && hasSeparateDialCodeControl(el)) {
      // Country picker already supplies +1 — "+1 (703)…" here reads as too long (Greenhouse).
      const national = usNationalPhone(fillValue);
      if (national) fillValue = national;
    } else if (key === "phone" && looksLikeMaskedPhone(maskedPhoneFacts(el))) {
      // Masked "(___) ___-____" field: the mask would swallow the +1 — type the 10 digits, formatted.
      const formatted = formatPhoneForWorkday(fillValue);
      if (usNationalPhone(fillValue) && formatted) fillValue = formatted;
    }
    if (key === "zipCode" && onWorkday) {
      const countryHint =
        document.body?.innerText?.match(/\bUnited States\b/i) ? "United States" : "";
      const formatted = formatZipForWorkday(fillValue, countryHint);
      if (formatted) fillValue = formatted;
      else if (formatZipForWorkday(fillValue, "US") === "") {
        // Invalid US ZIP — skip rather than trip Workday validation.
        return false;
      }
    }

    if (tag === "select") return fillSelect(el, fillValue, key);

    if (tag === "input") {
      const type = (el.type || "text").toLowerCase();
      if (type === "checkbox" || type === "radio") return fillCheckboxOrRadio(el, fillValue, key);
      if (["hidden", "file", "submit", "button", "image", "reset"].includes(type)) return false;

      const freeTextKey = key && FREE_TEXT_FILL_KEYS.has(key);

      // React-Select / combobox: pick from the list — but free-text Workday fields
      // (name, address, city, zip, phone) must type when the menu has no match.
      if (isReactSelectInput(el) || looksLikeCombobox(el)) {
        const ok = await fillCustomDropdown(el, fillValue, key);
        if (ok) return true;
        if (!freeTextKey && (SELECT_LIKE_KEYS.has(key) || GROUP_PICK_KEYS.has(key) || isYesNoValue(fillValue))) {
          return false;
        }
        if (!freeTextKey && !onWorkday) return false;
        // Fall through to type for free-text / Workday typeaheads.
      } else if (SELECT_LIKE_KEYS.has(key) || isYesNoValue(fillValue)) {
        const ok = await fillCustomDropdown(el, fillValue, key);
        if (ok) return true;
        if (isYesNoValue(fillValue) || SELECT_LIKE_KEYS.has(key)) return false;
      }

      const coerced = coerceValueForInput(el, fillValue);
      if (coerced == null) return false;
      const writer = onWorkday || freeTextKey ? setReactFriendlyValue : setNativeValue;
      if (!writer(el, coerced)) return false;
      await sleep(onWorkday ? 40 : 0);
      const committed = String(el.value || "").trim();
      if (!committed) {
        // One more attempt with React-friendly events.
        if (!setReactFriendlyValue(el, coerced)) return false;
        return Boolean(String(el.value || "").trim());
      }
      if (key === "phone") return await verifyPhoneReadBack(el, fillValue);
      return true;
    }

    if (tag === "textarea") {
      if (SELECT_LIKE_KEYS.has(key) || isYesNoValue(fillValue) || looksLikeCombobox(el)) {
        const ok = await fillCustomDropdown(el, fillValue, key);
        if (ok) return true;
        if (isYesNoValue(fillValue) || SELECT_LIKE_KEYS.has(key)) {
          // Plain free-text box asking a yes/no screener ("Are you a US citizen?"): type the
          // profile's own Yes / No (Indeed 2026-12-03 left it empty; the AI step skips known keys).
          // An "Add note" box under the question is not the answer box (Gusto 2026-12-04).
          const typed = looksLikeCombobox(el) || isNoteBoxControl(el)
            ? ""
            : freeTextYesNoAnswer(key, fillValue, questionLabelForControl(el) || labelTextForControl(el));
          if (!typed) return false;
          const yesNoWriter = onWorkday ? setReactFriendlyValue : setNativeValue;
          yesNoWriter(el, typed);
          return Boolean(String(el.value || "").trim());
        }
        if (looksLikeCombobox(el) && !(key && FREE_TEXT_FILL_KEYS.has(key))) return false;
      }
      const writer = onWorkday ? setReactFriendlyValue : setNativeValue;
      writer(el, String(fillValue));
      return Boolean(String(el.value || "").trim());
    }

    if (isRichTextEditor(el) || el.isContentEditable) {
      return await fillContentEditable(el, fillValue);
    }

    if (
      tag === "button" ||
      el.getAttribute("role") === "button" ||
      el.getAttribute("role") === "radio"
    ) {
      const t = buttonChoiceText(el);
      if (optionMatches(t, fillValue) || (isYesNoValue(fillValue) && optionMatches(t, fillValue))) {
        clickChip(el);
        return true;
      }
      return false;
    }

    // Non-input combobox buttons / divs / react-select controls
    if (nearestEssayEditor(el)) return false;
    if (looksLikeCombobox(el) || isReactSelectInput(el) || el.getAttribute("role") === "combobox") {
      return fillCustomDropdown(el, fillValue, key);
    }

    return false;
  }

  function base64ToFile(base64, fileName, mimeType) {
    const binary = atob(String(base64 || ""));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new File([bytes], fileName || "upload.pdf", {
      type: mimeType || "application/pdf",
      lastModified: Date.now()
    });
  }

  function localUploadText(el) {
    const parts = [
      labelTextForControl(el),
      el?.getAttribute?.("name"),
      el?.getAttribute?.("id"),
      el?.getAttribute?.("aria-label"),
      el?.getAttribute?.("accept")
    ];
    const zone =
      el.closest?.(
        "[class*='dropzone' i], [class*='Dropzone'], [class*='file-upload' i], [class*='FileUpload'], [data-testid*='upload'], label"
      ) || el.parentElement;
    if (zone && zone !== document.body) {
      const t = cleanLabelText(zone.innerText || zone.textContent || "");
      if (t && t.length <= 420) parts.push(t);
      const heading = zone.previousElementSibling;
      if (heading) {
        const ht = cleanLabelText(heading.innerText || heading.textContent || "");
        if (ht && ht.length <= 160) parts.push(ht);
      }
    }
    return cleanLabelText(parts.filter(Boolean).join(" "));
  }

  function isOptionalExtraAttachmentText(text) {
    const n = normalize(text);
    if (!n) return false;
    if (/cover letter (is )?not required/.test(n)) return true;
    if (/attach up to \d+\s+files/.test(n) && !/\b(resume|cv|curriculum vitae)\b/.test(n)) {
      return true;
    }
    if (
      /\b(additional|optional|supporting)\b/.test(n) &&
      /\b(files?|documents?|attachments?)\b/.test(n) &&
      !/\b(resume|cv|curriculum vitae|cover letter)\b/.test(n)
    ) {
      return true;
    }
    return false;
  }

  function uploadAttrBlob(el) {
    if (!el?.getAttribute) return "";
    return [
      el.getAttribute("name"),
      el.id,
      el.getAttribute("for"),
      el.getAttribute("data-field"),
      el.getAttribute("data-name"),
      el.getAttribute("data-testid"),
      el.getAttribute("aria-label"),
      el.className
    ]
      .filter(Boolean)
      .join(" ");
  }

  function mentionsCoverLetter(n) {
    return /cover\s*letter|covering\s*letter|coverletter|cover_letter/.test(n);
  }

  function mentionsResume(n) {
    return /\b(resume|curriculum vitae)\b/.test(n) || /(?:^|[^a-z])cv(?:[^a-z]|$)/.test(n);
  }

  function uploadKindFromText(text) {
    const n = normalize(text);
    if (!n || isOptionalExtraAttachmentText(text)) return "";
    const cover = mentionsCoverLetter(n);
    const resume = mentionsResume(n);
    if (cover && resume) {
      if (/use (your |my )?resume (as|for) (a |my )?cover/.test(n)) return "coverLetter";
      if (/cover letter (is )?(optional|not required)/.test(n)) return "resume";
      // Prefer the section label: "Cover Letter" + leftover "Name_Resume.pdf" is still cover.
      if (/^cover\s*letter\b/.test(n) || /\bcover\s*letter\b/.test(n.slice(0, 40))) return "coverLetter";
      if (/^resume\b/.test(n) || /\bresume\b/.test(n.slice(0, 40))) return "resume";
      return "";
    }
    if (cover && !/not required/.test(n)) return "coverLetter";
    if (resume) return "resume";
    return "";
  }

  function classifyFileInput(el) {
    let node = el;
    for (let i = 0; i < 8 && node && node !== document.body; i += 1) {
      // A wrapper around several upload fields is not this field's section: its first heading
      // belongs to the first field (Oracle HCM 2026-12-04 put the resume into the cover-letter
      // slot because the shared wrapper's first heading read "Resume").
      if (node !== el && sharesUploadWrapper(node)) {
        const kind = uploadKindFromNearestHeadingBefore(node, el);
        if (kind) return kind;
        break;
      }
      const fromAttrs = uploadKindFromText(uploadAttrBlob(node));
      if (fromAttrs) return fromAttrs;
      // Dice / ATS section headings often sit as siblings above the dropzone.
      const heading = node.querySelector?.(
        "h1, h2, h3, h4, legend, label, [class*='title'], [class*='label'], [data-cy*='label']"
      );
      const headingKind = uploadKindFromText(heading?.textContent || "");
      if (headingKind) return headingKind;
      const prev = node.previousElementSibling;
      const prevKind = uploadKindFromText(prev?.textContent || "");
      if (prevKind) return prevKind;
      node = node.parentElement || node.host || node.getRootNode?.()?.host || null;
    }
    const nearby = localUploadText(el).replace(/a cover letter is not required/gi, " ");
    const nearKind = uploadKindFromText(nearby);
    if (nearKind) return nearKind;
    // Last resort: if the nearest section text clearly says Cover Letter, prefer that
    // even when a leftover resume filename is also shown in the same card.
    if (/cover\s*letter/i.test(nearby) && !/\bresume\b/i.test(nearby.replace(/[a-z0-9._-]*resume\.pdf/gi, ""))) {
      return "coverLetter";
    }
    if (/cover\s*letter/i.test(nearby) && /\.pdf\b/i.test(nearby)) {
      // Card titled Cover Letter that still shows a prior resume file name.
      return "coverLetter";
    }
    return "";
  }

  /** True when `node` holds more than one file input (a shared wrapper of several upload fields). */
  function sharesUploadWrapper(node) {
    try {
      return (node?.querySelectorAll?.('input[type="file"]')?.length || 0) > 1;
    } catch {
      return false;
    }
  }

  /** Upload kind of the last heading / label inside `wrapper` that comes before `el`. */
  function uploadKindFromNearestHeadingBefore(wrapper, el) {
    let kind = "";
    try {
      const nodes = wrapper.querySelectorAll(
        "h1, h2, h3, h4, h5, legend, label, [class*='title'], [class*='label'], [data-cy*='label']"
      );
      for (const n of nodes) {
        if (n.contains(el)) continue;
        // Node.DOCUMENT_POSITION_FOLLOWING (4): el comes after this heading.
        if (!(n.compareDocumentPosition(el) & 4)) break;
        const k = uploadKindFromText(n.textContent || "");
        if (k) kind = k;
      }
    } catch {
      return "";
    }
    return kind;
  }

  function setFileOnInput(input, file) {
    if (!input || !file) return false;
    try {
      const dt = new DataTransfer();
      dt.items.add(file);
      const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "files");
      if (desc?.set) desc.set.call(input, dt.files);
      else input.files = dt.files;
      const fire = (target, type) => {
        try {
          target.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
        } catch {
          target.dispatchEvent(new Event(type, { bubbles: true }));
        }
      };
      fire(input, "input");
      fire(input, "change");
      const host = input.getRootNode?.()?.host;
      if (host) {
        fire(host, "input");
        fire(host, "change");
      }
      input.dispatchEvent(
        new CustomEvent("file-upload-success", { bubbles: true, composed: true, detail: { fileName: file.name } })
      );
      return Boolean(input.files && input.files.length > 0);
    } catch {
      return false;
    }
  }

  function collectFileInputs() {
    return queryAllDeep('input[type="file"]').filter((el) => {
      if (el.disabled) return false;
      if (el.getAttribute("data-brightstar-uploaded") === "1") return false;
      if (isOptionalExtraAttachmentText(localUploadText(el))) return false;
      return true;
    });
  }

  function findUploadCards() {
    const scored = [];
    for (const el of queryAllDeep("div, section, article, li, label, aside")) {
      const raw = el.innerText || "";
      if (raw.length < 8 || raw.length > 700) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 60 || rect.height < 18) continue;
      const kind = uploadKindFromText(raw);
      if (!kind) continue;
      scored.push({ el, kind, len: raw.length });
    }
    scored.sort((a, b) => a.len - b.len);
    const best = {};
    for (const row of scored) {
      if (!best[row.kind]) best[row.kind] = row.el;
    }
    return Object.entries(best).map(([kind, el]) => ({ kind, el }));
  }

  function zoneLooksOccupied(el) {
    const t = normalize(el?.innerText || "");
    if (!t) return false;
    // Dice Easy Apply often pre-selects the profile resume and only shows the filename.
    if (/\buploaded to profile\b/.test(t)) return true;
    if (/\b(use my (dice )?profile|profile resume|from (your )?profile|saved resume)\b/.test(t)) {
      return true;
    }
    if (/\.(pdf|docx?|txt)\b/.test(t)) return true;
    return /\b(replace|remove|delete|attached|uploaded)\b/.test(t);
  }

  function zoneShowsExpectedFile(el, fileName) {
    const expected = String(fileName || "").trim().toLowerCase();
    if (!expected || !el) return false;
    const t = String(el.innerText || el.textContent || "").toLowerCase();
    if (t.includes(expected)) return true;
    const stem = expected.replace(/\.(pdf|docx?|txt)$/i, "");
    return Boolean(stem) && t.includes(stem);
  }

  function clickTextIn(el, re) {
    const nodes = queryAllDeep('button, a, [role="button"], [role="menuitem"], li, span', el || document);
    const hit = nodes.find((node) => {
      const label = `${elActionText(node) || ""} ${node.getAttribute?.("aria-label") || ""} ${node.textContent || ""}`;
      return re.test(cleanLabelText(label));
    });
    if (!hit) return false;
    safeClick(hit);
    return true;
  }

  async function clickReplaceInZone(zone) {
    if (!zone) return false;
    // Prefer an explicit Replace / Upload new control (Dice profile prefill).
    if (
      clickTextIn(
        zone,
        /^(replace|change|update|re-?upload|upload new|upload different|choose (a )?different|use (a )?different|remove|delete)$/i
      )
    ) {
      await sleep(400);
      return true;
    }
    if (
      clickTextIn(
        zone,
        /\b(replace|change file|upload new|re-?upload|remove file|delete file|use a different)\b/i
      )
    ) {
      await sleep(400);
      return true;
    }
    const menuBtn = queryAllDeep("button, [role='button'], [aria-haspopup]", zone).find((el) => {
      const popup = String(el.getAttribute("aria-haspopup") || "").toLowerCase();
      const label = `${el.getAttribute("aria-label") || ""} ${elActionText(el) || ""}`;
      return popup === "menu" || popup === "true" || /\b(more|options|actions|menu)\b/i.test(label);
    });
    if (menuBtn) {
      safeClick(menuBtn);
      await sleep(280);
    } else if (
      clickTextIn(
        zone,
        /\b(more|more options|more actions|open menu|actions menu|options)\b/i
      )
    ) {
      await sleep(280);
    }
    const items = queryAllDeep('[role="menuitem"], button, a, li, span').filter((el) => isElVisible(el));
    const replace = items.find((el) =>
      /\b(replace|change|update|remove|delete|upload new|re-?upload)\b/i.test(
        cleanLabelText(el.textContent || elActionText(el))
      )
    );
    if (replace) {
      safeClick(replace);
      await sleep(400);
      return true;
    }
    return Boolean(menuBtn);
  }

  function fieldContainer(el) {
    let node = el;
    for (let i = 0; i < 8 && node && node !== document.body; i += 1) {
      if (
        node.matches?.(
          "label, fieldset, .field, [data-field], [class*='field'], [class*='upload'], [class*='dropzone' i], [class*='Dropzone']"
        )
      ) {
        return node;
      }
      node = node.parentElement;
    }
    return el;
  }

  function rectDistance(a, b) {
    const ra = a.getBoundingClientRect();
    const rb = b.getBoundingClientRect();
    const dx = ra.left + ra.width / 2 - (rb.left + rb.width / 2);
    const dy = ra.top + ra.height / 2 - (rb.top + rb.height / 2);
    return dx * dx + dy * dy;
  }

  function findFileInputNear(zone, kind = "") {
    const marked = (el) => el?.getAttribute?.("data-brightstar-uploaded") === "1";
    const usable = (el) => el && !el.disabled && !marked(el);
    const fitsKind = (el) => {
      if (!kind) return true;
      const k = classifyFileInput(el);
      return !k || k === kind;
    };
    const pick = (list) => {
      const rows = (list || []).filter(usable);
      if (!rows.length) return null;
      const matched = rows.filter((el) => classifyFileInput(el) === kind);
      if (kind && matched.length) return matched[0];
      const ok = rows.filter(fitsKind);
      return ok.length === 1 || (kind && ok.length) ? ok[0] : rows.length === 1 ? rows[0] : null;
    };

    const inZone = pick(queryAllDeep('input[type="file"]', zone || document));
    if (inZone && zone && zone !== document) return inZone;

    const container = fieldContainer(zone);
    if (container && container !== document.body && container !== document.documentElement) {
      const inField = pick(queryAllDeep('input[type="file"]', container));
      if (inField) return inField;
    }

    const parent = zone?.parentElement;
    if (parent && parent !== document.body) {
      const inParent = pick(queryAllDeep('input[type="file"]', parent));
      if (inParent) return inParent;
    }

    const all = queryAllDeep('input[type="file"]').filter(usable);
    const kinded = kind ? all.filter((el) => classifyFileInput(el) === kind) : [];
    if (kinded.length === 1) return kinded[0];
    if (kinded.length > 1) {
      kinded.sort((a, b) => rectDistance(zone, a) - rectDistance(zone, b));
      return kinded[0];
    }
    const unknown = all.filter((el) => !classifyFileInput(el));
    if (unknown.length === 1) return unknown[0];
    if (all.length === 1) return all[0];
    if (zone && all.length) {
      const near = all
        .filter(fitsKind)
        .sort((a, b) => rectDistance(zone, a) - rectDistance(zone, b));
      if (near[0] && rectDistance(zone, near[0]) < 220 * 220) return near[0];
    }
    return null;
  }

  function looksLikeUploadDropzone(el) {
    const raw = el.innerText || el.textContent || "";
    const t = normalize(raw);
    if (!t || t.length > 500) return false;
    if (isOptionalExtraAttachmentText(raw)) return false;
    return /\b(drag|drop file|drop your|browse|upload (a |your )?(resume|cv|cover)|include your resume|attach (a |your )?(resume|cv|file))\b/.test(
      t
    );
  }

  function zoneIsBusy(el) {
    if (!el?.querySelector) return false;
    if (el.getAttribute("aria-busy") === "true") return true;
    if (el.querySelector("[aria-busy='true'], [role='progressbar']")) return true;
    if (
      el.querySelector(
        "[class*='CircularProgress'], [class*='circular-progress'], [class*='MuiCircularProgress'], [class*='animate-spin']"
      )
    ) {
      return true;
    }
    return /\b(uploading|processing|please wait)\b/i.test(el.innerText || "");
  }

    function markUploaded(el) {
    try {
      el?.setAttribute?.("data-brightstar-uploaded", "1");
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
  }

  function findUploadDropzones() {
    return queryAllDeep("div, section, label, aside, form")
      .filter(looksLikeUploadDropzone)
      .filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 80 && rect.height > 24;
      })
      .slice(0, 10);
  }

  function dispatchFileDrop(target, file) {
    if (!target || !file) return false;
    const dt = new DataTransfer();
    try {
      dt.items.add(file);
    } catch {
      return false;
    }
    for (const type of ["dragenter", "dragover", "drop"]) {
      let event;
      try {
        event = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt });
      } catch {
        event = new Event(type, { bubbles: true, cancelable: true });
      }
      try {
        Object.defineProperty(event, "dataTransfer", { value: dt, configurable: true });
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* some browsers freeze dataTransfer */
      }
      target.dispatchEvent(event);
    }
    return true;
  }

  async function revealFileDropzones() {
    if (findUploadDropzones().length && !collectFileInputs().length) {
      await waitUntil(() => collectFileInputs().length > 0, 500);
    }
  }

  /** Upload card / dropzone text marks the file as required ("Cover Letter *", "required"). */
  function uploadTextLooksRequired(text) {
    const t = String(text || "").slice(0, 200);
    if (/optional|not required/i.test(t)) return false;
    return /\*|\brequired\b/i.test(t);
  }

  async function uploadApplicationFiles(uploadFiles = {}) {
    const uploaded = [];
    const skipped = [];
    const resumeDoc = uploadFiles.resume;
    const coverDoc = uploadFiles.coverLetter;

    const resumeFile =
      resumeDoc?.base64 &&
      base64ToFile(resumeDoc.base64, resumeDoc.fileName || "Resume.pdf", resumeDoc.mimeType);
    const coverFile =
      coverDoc?.base64 &&
      base64ToFile(
        coverDoc.base64,
        coverDoc.fileName || "Cover_Letter.pdf",
        coverDoc.mimeType
      );

    if (!resumeFile && !coverFile) {
      return { uploadedCount: 0, uploaded, skipped: [{ reason: "no-docs" }] };
    }

    patchFileInputOpeners();
    try {
    pendingUploadFile = null;
    pendingUploadKind = "";
    await revealFileDropzones();

    const used = new WeakSet();

    async function attachToZone(kind, file, zone) {
      if (!file || !zone || used.has(zone) || zoneIsBusy(zone)) return false;
      pendingUploadFile = file;
      pendingUploadKind = kind || "";

      // Dice / ATS often preselect profile or prior-job files — Replace first for resume AND cover.
      if (zoneLooksOccupied(zone) && !zoneShowsExpectedFile(zone, file.name)) {
        await clickReplaceInZone(zone);
        await sleep(450);
        try {
          zone.removeAttribute?.("data-brightstar-uploaded");
        } catch (err) {
          globalThis.__bbSwallow?.(err);
          /* ignore */
        }
      }

      let input = findFileInputNear(zone, kind);
      if (input && setFileOnInput(input, file)) {
        await sleep(500);
        if (zoneShowsExpectedFile(zone, file.name) || input.files?.[0]?.name === file.name) {
          used.add(zone);
          used.add(input);
          markUploaded(input);
          markUploaded(zone);
          return true;
        }
        // UI still shows the old profile file — force Replace and retry once.
        await clickReplaceInZone(zone);
        await sleep(450);
        input = findFileInputNear(zone, kind);
        if (input && setFileOnInput(input, file)) {
          await sleep(500);
          used.add(zone);
          used.add(input);
          markUploaded(input);
          markUploaded(zone);
          return zoneShowsExpectedFile(zone, file.name) || input.files?.[0]?.name === file.name;
        }
      }
      if (dispatchFileDrop(zone, file)) {
        // Slow sites render the dropped file late — wait for it (was a fixed 500 ms).
        if (await waitUntil(() => zoneShowsExpectedFile(zone, file.name), 1500)) {
          used.add(zone);
          markUploaded(zone);
          return true;
        }
      }
      if (clickTextIn(zone, /^(browse|upload|select file|choose file|attach)$/i)) {
        await sleep(250);
        input = findFileInputNear(zone, kind);
        if (input && setFileOnInput(input, file)) {
          await sleep(500);
          used.add(zone);
          used.add(input);
          markUploaded(input);
          markUploaded(zone);
          return zoneShowsExpectedFile(zone, file.name) || input.files?.[0]?.name === file.name;
        }
      }
      return false;
    }

    const inputs = collectFileInputs();
    for (const input of inputs) {
      if (used.has(input) || input.getAttribute("data-brightstar-uploaded") === "1") continue;
      const kind = classifyFileInput(input);
      let file = null;
      if (!kind) continue;
      if (kind === "coverLetter" && coverFile) file = coverFile;
      else if (kind === "resume" && resumeFile) file = resumeFile;
      else if (kind === "coverLetter" && !coverFile && resumeFile) {
        skipped.push({
          reason: "no-cover-letter-doc",
          label: labelTextForControl(input),
          required: isControlRequired(input)
        });
        continue;
      }
      if (!file) continue;
      pendingUploadFile = file;
      pendingUploadKind = kind;
      const zone = input.closest("div, section, label, form, article, aside") || input.parentElement;
      if (used.has(zone) || zoneIsBusy(zone)) continue;
      if (zoneLooksOccupied(zone) && !zoneShowsExpectedFile(zone, file.name)) {
        await clickReplaceInZone(zone);
        await sleep(450);
      }
      const ok = setFileOnInput(input, file);
      if (ok) {
        await sleep(500);
        if (!zoneShowsExpectedFile(zone, file.name) && input.files?.[0]?.name !== file.name) {
          await clickReplaceInZone(zone);
          await sleep(450);
          const again = findFileInputNear(zone, kind) || input;
          setFileOnInput(again, file);
          await sleep(500);
        }
        used.add(input);
        markUploaded(input);
        markUploaded(zone);
        uploaded.push({
          kind,
          fileName: file.name,
          label: labelTextForControl(input),
          verified: zoneShowsExpectedFile(zone, file.name) || input.files?.[0]?.name === file.name
        });
      }
    }

    for (const { kind, el } of findUploadCards()) {
      if (kind === "coverLetter" && !coverFile) {
        skipped.push({
          reason: "no-cover-letter-doc",
          label: cleanLabelText(el.innerText || "").slice(0, 80),
          required: uploadTextLooksRequired(el.innerText || "")
        });
        continue;
      }
      // Never attach the resume PDF into a cover-letter card.
      const file =
        kind === "coverLetter" ? coverFile : kind === "resume" ? resumeFile : null;
      if (!file) continue;
      if (uploaded.some((row) => row.kind === kind && row.verified !== false)) continue;
      // Always try occupied Dice/profile cards — even if a prior unverified attempt exists.
      const ok = await attachToZone(kind, file, el);
      if (ok) {
        uploaded.push({
          kind,
          fileName: file.name,
          label: cleanLabelText(el.innerText || "").slice(0, 80),
          verified: zoneShowsExpectedFile(el, file.name)
        });
      } else if (zoneLooksOccupied(el) && !zoneShowsExpectedFile(el, file.name)) {
        skipped.push({
          reason: "could-not-replace-profile-file",
          kind,
          label: cleanLabelText(el.innerText || "").slice(0, 80),
          expected: file.name
        });
      }
    }

    if (!uploaded.some((row) => row.kind === "coverLetter") || !uploaded.some((row) => row.kind === "resume")) {
      for (const zone of findUploadDropzones()) {
        if (isOptionalExtraAttachmentText(zone.innerText || "")) continue;
        if (used.has(zone) || zoneIsBusy(zone)) continue;
        let kind = classifyFileInput(zone) || uploadKindFromText(zone.innerText || "");
        if (!kind) continue;
        if (uploaded.some((row) => row.kind === kind && row.verified !== false)) continue;
        if (kind === "coverLetter" && !coverFile) {
          skipped.push({
            reason: "no-cover-letter-doc",
            label: cleanLabelText(zone.innerText || "").slice(0, 80),
            required: uploadTextLooksRequired(zone.innerText || "")
          });
          continue;
        }
        const file =
          kind === "coverLetter" ? coverFile : kind === "resume" ? resumeFile : null;
        if (!file) continue;
        const ok = await attachToZone(kind, file, zone);
        if (ok) {
          uploaded.push({
            kind,
            fileName: file.name,
            label: cleanLabelText(zone.innerText || "").slice(0, 80),
            via: "dropzone",
            verified: zoneShowsExpectedFile(zone, file.name)
          });
        }
      }
    }

    // Prefer verified uploads when summarizing — drop stale unverified duplicates.
    const preferred = [];
    for (const kind of ["resume", "coverLetter"]) {
      const rows = uploaded.filter((r) => r.kind === kind);
      const verified = rows.find((r) => r.verified);
      if (verified) preferred.push(verified);
      else if (rows[0]) preferred.push(rows[0]);
    }
    for (const row of uploaded) {
      if (!preferred.includes(row) && row.kind !== "resume" && row.kind !== "coverLetter") {
        preferred.push(row);
      }
    }

    if (!inputs.length && !preferred.length) {
      skipped.push({ reason: "no-file-inputs" });
    }

    return { uploadedCount: preferred.length, uploaded: preferred, skipped };
    } finally {
      pendingUploadFile = null;
      pendingUploadKind = "";
    }
  }

  function looksLikeQuestionLabel(label) {
    const t = String(label || "").trim();
    if (t.length < 12) return false;
    if (t.length > 1200) return false;
    if (/[?]/.test(t)) return true;
    if (
      /^(tell|describe|explain|share|what|why|how|please|list|provide|summarize|walk)\b/i.test(t)
    ) {
      return true;
    }
    if (
      /\b(experience|interested|motivation|challenge|strength|weakness|about yourself|additional|comment|approach|follow.?up)\b/i.test(
        t
      )
    ) {
      return true;
    }
    return false;
  }

  function isMultilineControl(el) {
    return el.tagName === "TEXTAREA" || Number(el.rows || 0) > 1;
  }

  function shouldSkipAiField(el, label) {
    const type = (el.type || "text").toLowerCase();
    if (
      ["password", "email", "tel", "url", "number", "date", "month", "week", "time", "color", "range"].includes(
        type
      )
    ) {
      return true;
    }
    // Never send React-Select / Greenhouse dropdowns to AI text fill.
    if (!isRichTextEditor(el)) {
      if (isReactSelectInput(el) || looksLikeCombobox(el) || isEditorChrome(el)) return true;
      if (el.getAttribute("role") === "combobox") return true;
      if (el.getAttribute("aria-autocomplete") === "list") return true;
      if (el.classList?.contains("select__input")) return true;
      if (/^react-select-/i.test(el.id || "")) return true;
    }

    const blob = normalize(
      [label, el.name, el.id, el.getAttribute("autocomplete"), el.getAttribute("placeholder")].join(
        " "
      )
    );
    if (
      /\b(password|otp|captcha|ssn|social security|credit card|card number|cvv|routing|account number|search)\b/.test(
        blob
      )
    ) {
      return true;
    }
    if (String(el.value || "").trim()) return true;
    return false;
  }

  const SKIP_AI_KNOWN_KEYS = new Set([
    "atWillAcknowledge",
    "firstName",
    "lastName",
    "fullName",
    "email",
    "phone",
    "zipCode",
    "city",
    "state",
    "country",
    "cityCountryOfResidence",
    "cityState",
    "citizenship",
    "workAuthorized",
    "needsSponsorship",
    "postEmploymentRestrictions",
    "workedForCompanyBefore",
    "relatedToEmployee",
    "governmentEmployee",
    "governmentEthicsRecusal",
    "gender",
    "hispanicLatino",
    "raceEthnicity",
    "veteranStatus",
    "disabilityStatus",
    "yearsExperience",
    "currentEmployer",
    "currentJobTitle",
    "englishLevel",
    "over18",
    "willingToRelocate",
    "felonyConviction",
    "backgroundCheckConsent",
    "drugTestConsent",
    "smsConsent"
  ]);

  function isCertificationQuestion(label) {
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

  function essayNeedsRewrite(el, questionLabel) {
    const current = editorVisibleText(el);
    if (!current) return false;
    if (!isCertificationQuestion(questionLabel)) return false;
    if (/stakeholder|business objectives|adaptable for future/i.test(current) && !/\bcertified\b/i.test(current)) {
      return true;
    }
    if (!/\b(certif|credential|administrator|architect|platform developer|app builder|consultant)\b/i.test(current)) {
      return true;
    }
    if (/application architect/i.test(questionLabel) && /\badministrator\b/i.test(questionLabel)) {
      const mentionsArch = /application architect/i.test(current);
      const mentionsAdmin = /\badministrator\b/i.test(current);
      const mentionsBoth = /\bboth\b/i.test(current);
      if (!(mentionsBoth || (mentionsArch && mentionsAdmin))) return true;
    }
    return false;
  }

  function collectUnmatchedQuestions(applicantInfo = {}) {
    const questions = [];
    // Dice/DHI (and similar) put screening inputs inside shadow roots — must walk deep.
    const nodes = queryAllDeep("input, textarea").filter((el) => {
      const type = (el.type || "text").toLowerCase();
      if (el.tagName === "TEXTAREA") return true;
      if (el.tagName === "INPUT" && ["text", "search", ""].includes(type)) return true;
      return false;
    });

    for (const el of nodes) {
      // Hard skip Greenhouse / React-Select — never AI-fill dropdown search inputs.
      if (isReactSelectInput(el) || looksLikeCombobox(el)) continue;

      const style = window.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") continue;
      if (el.disabled || el.readOnly) continue;

      if (isHistoryFilled(el)) continue;
      const labelNorm = labelTextForControl(el);
      const questionLabel = displayQuestionLabel(el) || questionTextForAi(el);
      if (!labelNorm && !questionLabel) continue;
      // Employer / school facts the profile lacks (reason for leaving, GPA, supervisor,
      // employer address, graduation) stay blank — never AI text.
      if (isInsideFilledHistoryBlock(el)) continue;
      if (isHistoryFactLabel(questionLabel, { text: true }) || isHistoryFactLabel(labelNorm, { text: true })) continue;
      if (isTrackingNoiseLabel(questionLabel) || isTrackingNoiseControl(el, questionLabel)) continue;
      if (isBareChoiceOptionLabel(questionLabel)) continue;
      if (isPlaceholderFieldLabel(questionLabel) || isDomChromeQuestionLabel(questionLabel)) continue;
      if (isJunkLearnLabel(questionLabel) || isScanNoiseLabel(questionLabel)) continue;
      if (shouldSkipAiField(el, labelNorm || questionLabel)) continue;
      // Optional "Add note" boxes and Line 2 boxes: never bank / AI text (2026-12-04).
      if (isNoteBoxControl(el) || isAddressLineTwoControl(el)) continue;
      // Twitter / website / referral text fields take a profile link or nothing — never AI or
      // bank free text (Lever 2026-12-04). Their own hints decide, not the question above.
      if (ownFieldHints(el).some(isUrlSocialOrReferralHint) || isUrlSocialOrReferralHint(questionLabel)) continue;

      const multiline = isMultilineControl(el);
      const key = matchApplicantKeyFromControl(el);
      if (key) {
        const known = applicantInfo[key];
        if (known != null && String(known).trim()) continue;
        if (SKIP_AI_KNOWN_KEYS.has(key) || SELECT_LIKE_KEYS.has(key)) continue;
      }

      const labelForCheck = normalize(questionLabel || labelNorm);
      if (
        /\b(extension|device type|country phone code|phone code|password|captcha|search)\b/.test(
          labelForCheck
        )
      ) {
        continue;
      }

      const questionLike =
        looksLikeQuestionLabel(questionLabel) || looksLikeQuestionLabel(labelNorm);
      const hasUsefulLabel = String(questionLabel || labelNorm).trim().length >= 3;
      if (!questionLike && !multiline && !hasUsefulLabel) continue;
      if (multiline && !questionLike && String(questionLabel || labelNorm).trim().length < 8) {
        continue;
      }

      if (questions.length >= MAX_UNMATCHED_TEXT) break;

      const labelForAi = (questionLabel || labelNorm).slice(0, 1000);
      const fieldType = el.tagName === "TEXTAREA" ? "textarea" : "text";
      const id = stableQuestionId(labelForAi, fieldType, el);
      el.setAttribute("data-resume-bot-qid", id);
      questions.push({
        id,
        label: labelForAi,
        multiline,
        fieldType
      });
    }

    for (const el of collectRichTextEditors()) {
      if (questions.length >= MAX_UNMATCHED_TEXT) break;
      const near = essayQuestionForEditor(el);
      const fromAi = questionTextForAi(el);
      let questionLabel = near || fromAi;
      if (looksLikeEditorChromeValue(questionLabel)) {
        questionLabel = looksLikeEditorChromeValue(near) ? fromAi : near;
      }
      if (!isRichTextEmpty(el) && !essayNeedsRewrite(el, questionLabel)) continue;
      if (el.getAttribute("data-resume-bot-qid") && !essayNeedsRewrite(el, questionLabel)) continue;
      if (!questionLabel || looksLikeEditorChromeValue(questionLabel)) continue;
      if (isPlaceholderFieldLabel(questionLabel) || isDomChromeQuestionLabel(questionLabel)) continue;
      if (shouldSkipAiField(el, questionLabel)) continue;
      if (matchApplicantKeyFromControl(el) && SKIP_AI_KNOWN_KEYS.has(matchApplicantKeyFromControl(el))) {
        continue;
      }
      const labelForAi = questionLabel.slice(0, 1000);
      const id = stableQuestionId(labelForAi, "textarea", el);
      el.setAttribute("data-resume-bot-qid", id);
      questions.push({
        id,
        label: labelForAi,
        multiline: true,
        fieldType: "textarea"
      });
    }

    return questions;
  }

  async function fillAiAnswers(answers = []) {
    suppressLearn();
    const filled = [];
    for (const row of answers) {
      const id = String(row?.id || "").trim();
      let answer = String(row?.answer || "").trim();
      if (!id || !answer) continue;
      const el = queryAllDeep(`[data-resume-bot-qid="${CSS.escape(id)}"]`)[0];
      if (!el) continue;
      // Combobox / React-Select must never receive free-text AI answers.
      // Rich-text editors can look combobox-adjacent because of their toolbars.
      if (!isRichTextEditor(el) && (isReactSelectInput(el) || looksLikeCombobox(el) || isEditorChrome(el))) {
        el.removeAttribute("data-resume-bot-qid");
        continue;
      }
      if (/^(yes|no)([.,!]|$)/i.test(answer)) {
        answer = answer.charAt(0).toUpperCase() + answer.slice(1);
      }
      if (looksLikeEditorChromeValue(answer)) continue;
      if (await fillControl(el, answer, null)) {
        filled.push({ id, label: labelTextForControl(el), preview: answer.slice(0, 80) });
      }
    }
    return { filledCount: filled.length, filled };
  }

  /**
   * Collect novel CHOICE questions (native select / radio / checkbox / combobox) that are
   * NOT mapped to a known profile field. These get answered from the Q&A bank
   * (stable, reusable selections) — never free-text AI into combobox search boxes.
   */
  async function collectUnmatchedChoiceQuestions({ openMenus = true } = {}) {
    const out = [];
    const groupIds = new Map(); // labelNorm -> id (radio/checkbox groups share one)
    const nodes = queryAllDeep('select, input[type="radio"], input[type="checkbox"]');

    for (const el of nodes) {
      if (out.length >= MAX_UNMATCHED_CHOICE) break;
      const style = window.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") continue;
      if (el.disabled) continue;
      if (isHistoryFilled(el)) continue;
      if (isReactSelectInput(el)) continue;

      // Known profile / rule fields are handled by the deterministic autofill loop.
      if (matchApplicantKeyFromControl(el)) continue;
      if (!isChoiceControlEmpty(el)) continue;

      const label = sanitizeFieldLabel(captureQuestionText(el));
      if (!label) continue;
      if (LEARN_SENSITIVE_RE.test(label)) continue;
      if (isHistoryFactLabel(label)) continue;
      if (isPlaceholderFieldLabel(label) || isDomChromeQuestionLabel(label) || isInstructionalFieldLabel(label)) continue;
      const labelNorm = normalize(label);
      if (!labelNorm || labelNorm.length < 6) continue;

      const options = collectControlOptions(el);
      if (!options.length) continue;

      const isGroup = el.type === "radio" || el.type === "checkbox";
      if (isGroup && groupIds.has(labelNorm)) {
        el.setAttribute("data-resume-bot-choice-qid", groupIds.get(labelNorm));
        continue;
      }
      // Conditional multi-select follow-ups ("If Yes, select agency…") — leave blank; no AI.
      if (el.type === "checkbox" && isConditionalFollowUpLabel(label)) {
        const id = stableQuestionId(label, "checkbox", { name: labelNorm.slice(0, 80), id: "" }, "rbc");
        el.setAttribute("data-resume-bot-choice-qid", id);
        if (isGroup) groupIds.set(labelNorm, id);
        continue;
      }

      const fieldType =
        el.tagName === "SELECT"
          ? "select"
          : el.type === "checkbox"
            ? "checkbox"
            : el.type === "radio"
              ? "radio"
              : "select";
      const id = stableQuestionId(label, fieldType, el, "rbc");
      el.setAttribute("data-resume-bot-choice-qid", id);
      if (isGroup) groupIds.set(labelNorm, id);
      out.push({ id, label: label.slice(0, 1000), options, fieldType, required: isControlRequired(el) });
    }

    for (const group of collectChoiceChipGroups()) {
      if (out.length >= MAX_UNMATCHED_CHOICE) break;
      if (group.selected) continue;
      if (group.buttons.some(isEditorChrome)) continue;
      if ((group.labels || []).some((l) => EDITOR_STYLE_OPTION_RE.test(l))) continue;
      if (group.kind === "start") continue;
      const label = sanitizeFieldLabel(group.question);
      if (!label || LEARN_SENSITIVE_RE.test(label)) continue;
      if (isPlaceholderFieldLabel(label) || isDomChromeQuestionLabel(label) || isInstructionalFieldLabel(label)) continue;
      const labelNorm = normalize(label);
      if (!labelNorm || labelNorm.length < 6) continue;
      const chipFieldType = group.kind === "yesno" ? "radio" : "select";
      const id = stableQuestionId(label, chipFieldType, group.buttons[0], "rbc");
      for (const btn of group.buttons) {
        btn.setAttribute("data-resume-bot-choice-qid", id);
      }
      out.push({
        id,
        label: label.slice(0, 1000),
        options: group.labels.filter(Boolean).slice(0, 20),
        fieldType: chipFieldType,
        required: false
      });
    }

    const seenLabels = new Set(out.map((q) => normalize(q.label)));
    const comboNodes = queryAllDeep(
      '[role="combobox"], input.select__input, [aria-haspopup="listbox"]'
    );
    for (const el of comboNodes) {
      if (out.length >= MAX_UNMATCHED_CHOICE) break;
      if (isEditorChrome(el) || isRichTextEditor(el) || nearestEssayEditor(el)) continue;
      if (!looksLikeCombobox(el) && !isReactSelectInput(el)) continue;
      const style = window.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") continue;
      if (el.disabled) continue;
      if (isHistoryFilled(el)) continue;
      if (matchApplicantKeyFromControl(el)) continue;
      if (String(el.value || "").trim() && !isPlaceholderChoiceValue(el.value)) continue;
      // Already answered in the React-Select UI — do not list as needing AI.
      if (readReactSelectValue(el) || readControlCurrentValue(el)) continue;

      const label = sanitizeFieldLabel(captureQuestionText(el));
      if (!label || LEARN_SENSITIVE_RE.test(label)) continue;
      if (isPlaceholderFieldLabel(label) || isDomChromeQuestionLabel(label) || isInstructionalFieldLabel(label)) continue;
      const labelNorm = normalize(label);
      if (!labelNorm || labelNorm.length < 6 || seenLabels.has(labelNorm)) continue;

      let options = [];
      const expanded = el.getAttribute("aria-expanded") === "true";
      if (expanded) {
        const own = ownVisibleOptions(el);
        options = (own.length ? own : collectVisibleOptions(document).filter((n) => !isOtherControlsOption(n, el)))
          .map((node) => cleanLabelText(node.textContent))
          .filter(Boolean)
          .slice(0, 40);
      } else if (openMenus) {
        // Open briefly so choice AI / bank get real options — never free-text into the search box.
        try {
          openReactSelect(el);
          const nodes = await waitForOptions(8, 80, el);
          options = nodes
            .map((node) => cleanLabelText(node.textContent))
            .filter((t) => t && !EDITOR_STYLE_OPTION_RE.test(t))
            .slice(0, 40);
        } catch {
          options = [];
        } finally {
          dismissOpenMenus();
          closeOwnMenu(el);
          await sleep(40);
        }
      }
      // Panel inventory: still list the field without opening menus (avoids scroll fights).
      if (!options.length && !openMenus) {
        const id = stableQuestionId(label, "combobox", el, "rbc");
        el.setAttribute("data-resume-bot-choice-qid", id);
        seenLabels.add(labelNorm);
        out.push({
          id,
          label: label.slice(0, 1000),
          options: [],
          fieldType: "combobox",
          required: isControlRequired(el)
        });
        continue;
      }
      if (!options.length) continue;

      const id = stableQuestionId(label, "combobox", el, "rbc");
      el.setAttribute("data-resume-bot-choice-qid", id);
      seenLabels.add(labelNorm);
      out.push({
        id,
        label: label.slice(0, 1000),
        options,
        fieldType: "combobox",
        required: isControlRequired(el)
      });
    }

    return out;
  }

  /** Last applicant info the bot filled with (EEO gate compares the page to it). */
  let lastEeoApplicantInfo = null;

  /** Label + nearby heading text, for "is this a self-ID control?" checks. */
  function eeoContextTextForControl(el) {
    if (!el) return "";
    const parts = [];
    try {
      parts.push(questionLabelForControl(el) || "");
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
    let node = el.parentElement;
    for (let i = 0; i < 5 && node && node !== document.body; i += 1) {
      const aria = node.getAttribute?.("aria-label") || "";
      if (aria) parts.push(aria);
      const head = node.querySelector?.(":scope > legend, :scope > h2, :scope > h3, :scope > h4, :scope > label");
      if (head) parts.push(String(head.textContent || "").slice(0, 160));
      node = node.parentElement;
    }
    return parts.filter(Boolean).join(" ").slice(0, 800);
  }

  /**
   * A checkbox / radio's own text. Web-component wrappers (ADP sdf-checkbox) keep the input in a
   * shadow root and the words on the host (label attribute or slotted text).
   */
  function eeoChoiceOwnText(el) {
    const own =
      (String(el?.type || "").toLowerCase() === "radio" ? radioOptionLabel(el) : "") ||
      labelTextForControl(el) ||
      "";
    if (own && isEeoDeclineText(own)) return own;
    const root = el?.getRootNode?.();
    const host = root && root !== document && root.host ? root.host : null;
    if (host) {
      const hostText = cleanLabelText(
        host.getAttribute?.("label") || host.getAttribute?.("aria-label") || host.textContent || ""
      );
      if (hostText) return hostText.slice(0, 200);
    }
    return own;
  }

  /** What an EEO control currently shows (selected option, combobox value, react-select text). */
  function eeoControlShownText(el) {
    if (!el) return "";
    if (el.tagName === "SELECT") {
      const opt = el.options?.[el.selectedIndex];
      return opt ? cleanLabelText(opt.textContent || opt.value || "") : "";
    }
    const rsRoot = getReactSelectRoot(el);
    if (rsRoot) {
      const single = rsRoot.querySelector?.(
        "[class*='single-value'], [class*='singleValue'], [class*='multi-value__label']"
      );
      if (single) return cleanLabelText(single.textContent || "");
      return cleanLabelText(el.value || "");
    }
    if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") return cleanLabelText(el.value || "");
    return cleanLabelText(el.getAttribute?.("aria-valuetext") || el.textContent || "");
  }

  /**
   * Self-ID gate before Next / Submit: a ticked decline box, a decline option, or an EEO
   * control still on "--Select One--" while the profile has a value (or it is required)
   * → reason string (the run stops for review). "" when fine.
   */
  function detectEeoSelfIdIssue() {
    const info = lastEeoApplicantInfo || {};
    const fields = [];
    const checked = [];
    let nodes = [];
    try {
      nodes = queryAllDeep('select, input, [role="combobox"], [aria-haspopup="listbox"]');
    } catch {
      nodes = [];
    }
    for (const el of nodes) {
      const type = String(el.type || "").toLowerCase();
      if (["hidden", "file", "submit", "button", "image", "reset", "password"].includes(type)) continue;
      if (type === "checkbox" || type === "radio") {
        if (!el.checked) continue;
        const own = eeoChoiceOwnText(el);
        if (!isEeoDeclineText(own)) continue;
        let question = "";
        try {
          question = questionLabelForControl(el) || "";
        } catch {
          question = "";
        }
        checked.push({ label: own, question, context: eeoContextTextForControl(el) });
        continue;
      }
      if (el.disabled || !isElVisible(el)) continue;
      if (isEditorChrome(el) || isRichTextEditor(el)) continue;
      // Choice controls only: a free-text "please specify" box next to Gender is not a pick.
      if (
        (el.tagName === "INPUT" || el.tagName === "TEXTAREA") &&
        !isReactSelectInput(el) &&
        !looksLikeCombobox(el)
      ) {
        continue;
      }
      let key = null;
      try {
        key = matchApplicantKeyFromControl(el);
      } catch {
        key = null;
      }
      if (!key || !EEO_FILL_KEYS.has(key)) continue;
      fields.push({
        key,
        label: cleanLabelText(labelTextForControl(el) || questionLabelForControl(el) || key),
        required: isControlRequired(el),
        current: eeoControlShownText(el),
        profileValue: String(info[key] || "")
      });
    }
    return eeoSelfIdVerdict({ fields, checked });
  }

  function isControlRequired(el) {
    if (!el) return false;
    if (el.required || el.getAttribute?.("aria-required") === "true") return true;
    const label = cleanLabelText(labelTextForControl(el) || questionTextForAi(el) || "");
    return /\*\s*$|^\*|required/i.test(label);
  }

  async function fillChoiceAnswers(answers = []) {
    suppressLearn();
    const filled = [];
    for (const row of answers) {
      const id = String(row?.id || "").trim();
      let answer = String(row?.answer || "").trim();
      if (!id || !answer) continue;
      if (/^(y|yes|true|1|agree|i agree)$/i.test(answer)) answer = "Yes";
      else if (/^(n|no|false|0|disagree)$/i.test(answer)) answer = "No";
      const els = queryAllDeep(`[data-resume-bot-choice-qid="${CSS.escape(id)}"]`);
      if (!els.length) continue;
      // Bank / AI never decline a self-ID question for the person (control rule 5).
      if (
        isEeoDeclineText(answer) &&
        !isDeclineAllowedQuestion(questionLabelForControl(els[0]) || "") &&
        (isEeoContextText(answer) ||
          (Array.isArray(row.options) && row.options.some((o) => isEeoContextText(o))) ||
          isEeoContextText(eeoContextTextForControl(els[0])))
      ) {
        continue;
      }

      // When the inventory listed concrete options, refuse answers that match none.
      const declared = Array.isArray(row.options) ? row.options.filter(Boolean) : [];
      if (declared.length) {
        const hit = declared.some((opt) => optionMatches(opt, answer));
        if (!hit) continue;
      }

      let ok = false;
      for (const el of els) {
        if (isEditorChrome(el) || nearestEssayEditor(el)) continue;
        if (await fillControl(el, answer, null)) {
          ok = true;
          if (el.tagName === "SELECT") break; // one select is enough
        }
      }
      if (ok) filled.push({ id, preview: answer.slice(0, 80) });
    }
    return { filledCount: filled.length, filled };
  }

  /**
   * Fill a single field by stable panel id (in-panel blocker answers).
   */
  async function fillPanelFieldAnswer({ fieldId = "", label = "", answer = "", fieldType = "" } = {}) {
    suppressLearn();
    const targetId = String(fieldId || "").trim();
    const value = String(answer || "").trim();
    if (!targetId || !value) return { ok: false, error: "Missing field or answer." };
    if (isPasswordLikeControl(fieldType, label) || isPasswordFieldLabel(label)) {
      return { ok: false, error: "Password fields are not filled from the panel." };
    }

    // Prefer elements already stamped during unmatched collection (incl. shadow DOM).
    let el =
      queryAllDeep(`[data-resume-bot-qid="${CSS.escape(targetId)}"]`)[0] ||
      queryAllDeep(`[data-resume-bot-choice-qid="${CSS.escape(targetId)}"]`)[0];

    if (!el) {
      for (const node of collectFillableControls()) {
        const lbl = sanitizeFieldLabel(
          displayQuestionLabel(node) || questionTextForAi(node) || labelTextForControl(node) || ""
        );
        if (!lbl) continue;
        const ft = inferFieldType(node);
        if (stableQuestionId(lbl, ft, node) === targetId) {
          el = node;
          break;
        }
      }
    }

    if (!el) {
      for (const group of collectChoiceChipGroups()) {
        if (group.kind === "start") continue;
        const q = group.question || "";
        if (!q) continue;
        const id = stableQuestionId(q, "select", group.buttons?.[0], "rbc");
        if (id !== targetId) continue;
        const btn = (group.buttons || []).find((b, i) =>
          optionMatches(group.labels?.[i] || chipChoiceText(b), value)
        );
        if (btn) {
          btn.click?.();
          return { ok: true, filled: true, id: targetId, preview: value.slice(0, 80) };
        }
        return { ok: false, error: "No matching choice option." };
      }
      return { ok: false, error: "Field not found on this step." };
    }

    const type = (el.type || "").toLowerCase();
    if (type === "password") {
      return { ok: false, error: "Password fields are not filled from the panel." };
    }

    const ok = await fillControl(el, value, null);
    if (!ok) return { ok: false, error: "Could not fill this field." };
    return { ok: true, filled: true, id: targetId, preview: value.slice(0, 80) };
  }

  function collectFillableControls() {
    const nodes = queryAllDeep(
      'input, textarea, select, [role="combobox"], [aria-haspopup="listbox"], .select__control, [class*="select__control"]'
    );
    return nodes.filter((el) => {
      if (isEditorChrome(el) || isRichTextEditor(el) || nearestEssayEditor(el)) return false;
      const type = (el.type || "").toLowerCase();
      if (type === "file") return false;
      if (type === "hidden" || type === "submit" || type === "button") return false;
      // Prefer the inner input over the outer .select__control wrapper when both match.
      if (
        el.classList?.contains("select__control") ||
        /select__control/.test(el.className || "")
      ) {
        const inner = el.querySelector("input.select__input, input[role='combobox'], input");
        if (inner) return false;
      }
      const style = window.getComputedStyle(el);
      const hiddenChoice = type === "radio" || type === "checkbox";
      if (!hiddenChoice && (style.display === "none" || style.visibility === "hidden")) return false;
      if (!hiddenChoice && isTrackingNoiseControl(el)) return false;
      return true;
    });
  }

  function isFieldFillable(el) {
    if (!el || el.disabled || el.readOnly) return false;
    if (typeof el.value === "undefined") return false;
    const type = (el.type || "").toLowerCase();
    const hiddenChoice = type === "radio" || type === "checkbox";
    try {
      const style = window.getComputedStyle(el);
      if (!hiddenChoice && (style.display === "none" || style.visibility === "hidden")) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        if (type !== "file" && !hiddenChoice) return false;
      }
    } catch {
      return hiddenChoice;
    }
    return true;
  }

  function setCredentialValue(el, value) {
    if (!el || value == null || String(value) === "") return false;
    try {
      el.focus?.();
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* focus is best-effort */
    }
    const ok = setNativeValue(el, String(value));
    try {
      el.blur?.();
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* blur is best-effort */
    }
    return ok;
  }

  function firstCredentialField(selectors, used) {
    for (const sel of selectors) {
      let nodes;
      try {
        nodes = document.querySelectorAll(sel);
      } catch {
        continue;
      }
      for (const el of nodes) {
        if (used.has(el)) continue;
        if (isFieldFillable(el)) return el;
      }
    }
    return null;
  }

  /**
   * Fill saved login / sign-up credentials (email, username, password) on an
   * auth / "create a login" section. Only acts when a password field is present,
   * so plain contact-email fields stay with profile autofill. Never submits.
   *
   * iCIMS uses a bare "Login*" field (not always name=username) — match by label too.
   */
  function fillLoginCredentials(credentials = {}) {
    const email = String(credentials.email || "").trim();
    const username = String(credentials.username || "").trim();
    const password = String(credentials.password || "").trim();
    if (!email && !username && !password) return { filledCount: 0, filled: [] };

    const passwordFields = Array.from(
      document.querySelectorAll('input[type="password"]')
    ).filter(isFieldFillable);
    // No password field ⇒ this is not a login/register form; don't touch it.
    if (!passwordFields.length) return { filledCount: 0, filled: [] };

    suppressLearn();
    const filled = [];
    const used = new Set();

    if (password) {
      // Fill the primary password and any confirm-password field with the same value.
      for (const el of passwordFields) {
        if (setCredentialValue(el, password)) {
          used.add(el);
          filled.push("password");
        }
      }
    }

    const loginValue = username || email;

    // Prefer an explicit Login / Username field (iCIMS "Login*") over the contact Email.
    if (loginValue) {
      let loginEl = firstCredentialField(
        [
          'input[autocomplete="username"]',
          'input[name*="login" i]',
          'input[id*="login" i]',
          'input[name*="user" i]',
          'input[id*="user" i]',
          'input[placeholder*="user" i]',
          'input[aria-label*="user" i]',
          'input[placeholder*="login" i]',
          'input[aria-label*="login" i]'
        ],
        used
      );
      if (!loginEl) {
        for (const el of document.querySelectorAll("input")) {
          if (used.has(el) || !isFieldFillable(el)) continue;
          const type = (el.type || "text").toLowerCase();
          if (["password", "hidden", "file", "submit", "button", "checkbox", "radio"].includes(type)) {
            continue;
          }
          const label = normalize(labelTextForControl(el));
          if (!label) continue;
          // Exact-ish "login" / "username" — avoid matching "LinkedIn" etc.
          if (
            label === "login" ||
            label === "username" ||
            label === "user name" ||
            label.startsWith("login ") ||
            /\b(login|username|user name)\b/.test(label)
          ) {
            if (/linkedin|email|password|phone/.test(label)) continue;
            loginEl = el;
            break;
          }
        }
      }
      const fittedLogin = loginEl
        ? fitUsernameToField(loginValue, {
            type: loginEl.type,
            maxLength: loginEl.maxLength,
            minLength: loginEl.minLength,
            pattern: loginEl.getAttribute?.("pattern") || "",
            hint: [
              labelTextForControl(loginEl),
              loginEl.getAttribute?.("placeholder") || "",
              loginEl.getAttribute?.("title") || ""
            ].join(" ")
          })
        : loginValue;
      if (loginEl && setCredentialValue(loginEl, fittedLogin)) {
        used.add(loginEl);
        filled.push(username ? "username" : "login");
      }
    }

    if (email) {
      const el = firstCredentialField(
        [
          'input[type="email"]',
          'input[autocomplete="email"]',
          'input[name*="email" i]',
          'input[id*="email" i]',
          'input[placeholder*="email" i]',
          'input[aria-label*="email" i]'
        ],
        used
      );
      if (el && setCredentialValue(el, email)) {
        used.add(el);
        filled.push("email");
      }
    }

    return { filledCount: filled.length, filled };
  }

  /** Prefer the profile field; fall back preferredName → firstName. */
  function resolveApplicantValue(applicantInfo, key) {
    if (key === "raceEthnicity") raceEthnicityDetailText = String(applicantInfo?.raceEthnicityDetail || "");
    const direct = applicantInfo?.[key];
    if (direct != null && String(direct).trim() && !isPlaceholderValueText(direct)) return String(direct).trim();
    if (key === "timeZone") {
      // US profiles only; a state the table does not know stays unanswered.
      const country = String(applicantInfo?.country || "").trim();
      if (!country || /united states|usa|\bus\b|u\.s\./i.test(country)) {
        return usTimeZoneLabel(applicantInfo?.state, applicantInfo?.city, US_STATE_LABELS);
      }
      return "";
    }
    if (key === "preferredName") {
      const first = applicantInfo?.firstName;
      if (first != null && String(first).trim()) return String(first).trim();
    }
    if (key === "fullName") {
      const first = String(applicantInfo?.firstName || "").trim();
      const middle = String(applicantInfo?.middleName || "").trim();
      const last = String(applicantInfo?.lastName || "").trim();
      const joined = [first, middle, last].filter(Boolean).join(" ");
      if (joined) return joined;
      const signature = String(applicantInfo?.signatureName || applicantInfo?.name || "").trim();
      if (signature) return signature;
    }
    if (key === "phoneDeviceType") return "mobile";
    if (key === "phoneCountryCode") {
      const country = String(applicantInfo?.country || "").trim();
      if (/united states|usa|\bus\b/i.test(country)) return "United States of America (+1)";
    }
    if (key === "cityState") {
      const joined = cityStateValue(applicantInfo?.city, applicantInfo?.state, US_STATE_LABELS);
      if (joined) return joined;
    }
    if (key === "cityCountryOfResidence") {
      const city = String(applicantInfo?.city || "").trim();
      const state = String(applicantInfo?.state || "").trim();
      const country = String(applicantInfo?.country || "").trim();
      const stateLabel = US_STATE_LABELS[state.toUpperCase()] || state;
      const parts = [city, stateLabel, country].filter(Boolean);
      if (parts.length) return parts.join(", ");
    }
    if (key === "signatureName") {
      const first = String(applicantInfo?.firstName || "").trim();
      const last = String(applicantInfo?.lastName || "").trim();
      return [first, last].filter(Boolean).join(" ");
    }
    if (key === "signatureDate" || key === "earliestStartDate") {
      // Standard answer (all profiles): start date = immediately (today).
      const d = new Date();
      return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}/${d.getFullYear()}`;
    }
    // Standard answers (all profiles): applied / worked here before = No; salary is asked per year.
    if (key === "workedForCompanyBefore") return "no";
    if (key === "atWillAcknowledge") return "yes";
    if (key === "salaryType") return "yearly";
    // Do NOT invent compliance / EEO / how-heard answers when the profile is blank.
    // Those specific questions are answered by the Q&A bank or OpenAI leftovers instead.
    return "";
  }

  // @pure-begin select-placeholder (tests/autofill-select-placeholder.test.js runs this block alone)
  /**
   * Placeholder wording of a native <select>'s "nothing chosen" option. Breezy 2026-12-02
   * (`section_*_question_N` selects) shows "Select an option…": the old short lists
   * (select one / please select / choose) read it as an answer, so the select was neither
   * filled nor reported as a blank required field.
   */
  function isSelectPlaceholderText(text) {
    const t = String(text || "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/[\s*:.…]+$/u, "")
      .trim()
      .toLowerCase();
    if (!t) return true;
    if (/^[-–—_\s]+$/.test(t)) return true;
    if (/^[-–—\s]*(select|choose|pick)[-–—\s]*$/.test(t)) return true;
    return /^(please |click to )?(select|choose|pick)( (one|an? (option|answer|response|value|item|choice)|your (answer|response|option|choice)|from (the )?list|below|here|all that apply|one option))?$/.test(
      t
    ) ||
      /^(none selected|no selection|nothing selected|not selected|make a selection|-- ?select ?--)$/.test(t);
  }

  /** True when a native <select> option is its empty / placeholder choice. */
  function selectOptionIsEmpty(option) {
    if (!option) return true;
    const text = String(option.text ?? option.textContent ?? "").trim();
    const value = String(option.value ?? "");
    if (isSelectPlaceholderText(text)) return true;
    // A blank-valued first option whose text trails off ("Select…") is the prompt row.
    return option.index === 0 && value === "" && /(\.\.\.|…)\s*$/u.test(text);
  }

  /** Visible text of a custom select's value box counts as a choice (not a prompt, not long help text). */
  function customSelectChoiceText(text) {
    const t = String(text || "").replace(/\s+/g, " ").trim();
    if (!t || t.length > 80) return false;
    if (isSelectPlaceholderText(t)) return false;
    return !/^(no results( found)?|loading|required|this field is required)\b/i.test(t);
  }
  // @pure-end select-placeholder

  function selectedOptionIsEmpty(select) {
    const opt = select?.options?.[select.selectedIndex];
    if (!opt) return true;
    return selectOptionIsEmpty({
      text: cleanLabelText(opt.textContent || opt.value || ""),
      value: opt.value,
      index: select.selectedIndex
    });
  }

  function isPlaceholderChoiceValue(text) {
    const t = cleanLabelText(text);
    return !t || /^(select one|please select|choose|--|-)$/i.test(t) || isSelectPlaceholderText(t);
  }

  function isChoiceControlEmpty(el) {
    if (!el) return false;
    const tag = el.tagName.toLowerCase();
    if (tag === "select") {
      return selectedOptionIsEmpty(el);
    }
    if (el.type === "radio" && el.name) {
      const checked = document.querySelector(
        `input[type="radio"][name="${CSS.escape(el.name)}"]:checked`
      );
      return !checked;
    }
    if (el.type === "checkbox") return !el.checked;
    return false;
  }

  // @pure-begin choice-label-for (tests/autofill-choice-label-for.test.js runs this block alone)
  /**
   * Text of a choice's own sibling <label for="id">. Greenhouse job boards render checkbox
   * groups as <input id="question_<id>[]_<n>" name="question_<id>[]" value="<n>"> next to
   * <label for="…">Option</label>: without this the option list was the numeric values, no
   * Q&A answer matched and a required group stayed unticked (2026-12-01).
   */
  function choiceLabelByFor(el) {
    const id = String(el?.id || "");
    if (!id) return "";
    try {
      const root = el.getRootNode?.() || document;
      const byFor = root.querySelector?.(`label[for="${CSS.escape(id)}"]`);
      if (!byFor) return "";
      const clone = byFor.cloneNode(true);
      clone.querySelectorAll("input, select, textarea").forEach((node) => node.remove());
      return cleanLabelText(clone.textContent);
    } catch {
      return "";
    }
  }
  // @pure-end choice-label-for

  function optionLabelFromChoice(el) {
    const alt = el?.parentElement?.querySelector?.(".application-answer-alternative");
    const fromAlt = cleanLabelText(alt?.textContent || "");
    if (fromAlt) return fromAlt;
    const wrap = el?.closest?.("label");
    if (wrap) {
      const clone = wrap.cloneNode(true);
      clone.querySelectorAll("input, select, textarea").forEach((node) => node.remove());
      const text = cleanLabelText(clone.textContent);
      if (text) return readableChoiceLabel(el, text);
    }
    // Several choices under one question: each one's sibling label is its option text. A lone
    // checkbox keeps the old reading (its label is often the question itself).
    if (el && choiceGroupOf(el).length > 1) {
      const own = choiceLabelByFor(el);
      if (own) return readableChoiceLabel(el, own);
    }
    return readableChoiceLabel(el, el?.getAttribute?.("aria-label") || el?.value || "");
  }

  /** Prefer the visible Yes/No text over raw values such as true, false, or on. */
  function readableChoiceLabel(el, text) {
    const raw = cleanLabelText(text);
    if (raw && !/^(true|false|on|off)$/i.test(raw)) return raw;
    const host =
      el?.closest?.("[data-automation-id='radioBtn'], [role='radio'], [role='checkbox'], label") ||
      el?.parentElement;
    if (host && host !== el) {
      const clone = host.cloneNode(true);
      clone.querySelectorAll("input, select, textarea").forEach((node) => node.remove());
      const visible = cleanLabelText(clone.textContent);
      if (visible && !/^(true|false|on|off)$/i.test(visible)) return visible;
    }
    if (/^(true|on)$/i.test(raw)) return "Yes";
    if (/^(false|off)$/i.test(raw)) return "No";
    return raw;
  }

  function collectControlOptions(el) {
    const tag = el.tagName.toLowerCase();
    if (tag === "select") {
      return [...el.options]
        .map((o) => cleanLabelText(o.textContent || o.value || ""))
        .filter((t) => !isPlaceholderChoiceValue(t));
    }
    if (el.type === "radio" && el.name) {
      const opts = [];
      const seen = new Set();
      for (const r of document.querySelectorAll(
        `input[type="radio"][name="${CSS.escape(el.name)}"]`
      )) {
        const wrap = r.closest("label");
        let t = wrap ? cleanLabelText(wrap.textContent) : cleanLabelText(r.value || "");
        if (wrap) {
          const clone = wrap.cloneNode(true);
          clone.querySelectorAll("input").forEach((n) => n.remove());
          t = cleanLabelText(clone.textContent);
        }
        if (!t) t = cleanLabelText(r.getAttribute("aria-label") || r.value || "");
        t = readableChoiceLabel(r, t);
        const norm = normalize(t);
        if (!norm || seen.has(norm)) continue;
        seen.add(norm);
        opts.push(t);
      }
      return opts;
    }
    if (el.type === "checkbox") {
      if (el.name) {
        let peers = [];
        try {
          peers = [
            ...document.querySelectorAll(`input[type="checkbox"][name="${CSS.escape(el.name)}"]`)
          ];
        } catch {
          peers = [];
        }
        const labels = [];
        const seen = new Set();
        for (const peer of peers) {
          const text = optionLabelFromChoice(peer);
          const key = normalize(text);
          if (!text || !key || seen.has(key)) continue;
          seen.add(key);
          labels.push(text);
        }
        if (labels.length >= 2) return labels.slice(0, 20);
      }
      return ["Yes", "No"];
    }
    return [];
  }

  // @pure-begin data-consent (tests/set-aside.test.js runs this block alone)
  /**
   * A box that lets the employer process or keep the application's data (Greenhouse
   * "gdpr_demographic_data_consent_given_1"). Never SMS, marketing, screening or legal terms.
   */
  function isDataConsentText(text) {
    const t = String(text || "").toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
    if (/\b(sms|text messages?|marketing|newsletter|promotional|background|drug|arbitrat\w*|non ?compete|certify|at will)\b/.test(t)) return false;
    if (/\bgdpr\b.*\bconsent\b/.test(t)) return true;
    return (
      /\b(consent|agree|authori[sz]e|allow)\b/.test(t) &&
      /\b(demographic|personal|applicant|candidate|my|survey) (data|information|details)\b|\bdata (processing|protection|retention)\b/.test(t) &&
      /\b(process\w*|stor(e|ing|age)|retain\w*|retention|collect\w*|us(e|ing)|keep\w*|handl\w*)\b/.test(t)
    );
  }
  // @pure-end data-consent

  /** Tick required, single, still empty data-consent boxes (the person's setting, on by default). */
  function tickRequiredDataConsent(applicantInfo = {}) {
    const filled = [];
    if (applicantInfo.requiredDataConsent !== "yes") return filled;
    for (const el of queryAllDeep('input[type="checkbox"]')) {
      if (el.disabled || el.checked || !isControlRequired(el)) continue;
      if (el.name && document.querySelectorAll(`input[type="checkbox"][name="${CSS.escape(el.name)}"]`).length > 1) continue;
      const label = labelTextForControl(el) || "";
      if (!isDataConsentText(`${el.id || ""} ${el.name || ""}`) && !isDataConsentText(label)) continue;
      nativeClick(el);
      if (el.checked) filled.push({ key: "requiredDataConsent", label });
    }
    return filled;
  }

  /** Second pass: fill empty dropdowns/radios using profile defaults + rule-based keys. */
  async function fillRemainingChoiceControls(applicantInfo = {}) {
    const filled = [];
    const handledRadioGroups = new Set();

    const yesNoFilled = fillYesNoButtonGroups(applicantInfo);
    for (const row of yesNoFilled) filled.push(row);

    const nodes = [
      ...document.querySelectorAll('select, input[type="radio"], input[type="checkbox"]')
    ];

    for (const el of nodes) {
      if (el.disabled) continue;
      if (isHistoryFilled(el)) continue;
      const type = (el.type || "").toLowerCase();
      const style = window.getComputedStyle(el);
      const hiddenChoice = type === "radio" || type === "checkbox";
      if (!hiddenChoice && (style.display === "none" || style.visibility === "hidden")) continue;
      if (el.type === "radio" && el.name) {
        if (handledRadioGroups.has(el.name)) continue;
        handledRadioGroups.add(el.name);
        if (!isChoiceControlEmpty(el)) continue;
        const key = matchApplicantKeyFromControl(el);
        if (!key) continue;
        const value = resolveApplicantValue(applicantInfo, key);
        if (!value) continue;
        const group = [
          ...document.querySelectorAll(`input[type="radio"][name="${CSS.escape(el.name)}"]`)
        ];
        let ok = false;
        for (const radio of group) {
          if (await fillControl(radio, value, key)) {
            ok = true;
            break;
          }
        }
        if (ok) filled.push({ key, label: questionLabelForControl(el) });
        continue;
      }

      if (!isChoiceControlEmpty(el)) continue;
      const key = matchApplicantKeyFromControl(el);
      if (!key) continue;
      if (HISTORY_BLOCK_SKIP_KEYS.has(key) && isInsideFilledHistoryBlock(el)) continue;
      const value = resolveApplicantValue(applicantInfo, key);
      if (!value) continue;
      if (await fillControl(el, value, key)) {
        filled.push({ key, label: questionLabelForControl(el) });
      }
    }

    return { filledCount: filled.length, filled };
  }

  function markHistoryFilled(el) {
    if (!el) return;
    el.setAttribute("data-resume-bot-history", "1");
  }

  function isHistoryFilled(el) {
    return el?.getAttribute?.("data-resume-bot-history") === "1";
  }

  // @pure-begin history-block (tests/autofill-history-block.test.js runs this block alone)
  /** name / id of a control that belongs to a work / education history entry (Paylocity: workHistory.companyPhone.0). */
  function isHistoryBlockId(text) {
    return /(work|employment|education|job|employer)[-_ .]?(history|experience)/i.test(String(text || ""));
  }

  /**
   * Fields inside a history entry that the profile does not hold: reason for leaving,
   * supervisor, employer address / phone, GPA. They are left blank (a Paylocity run put the
   * HOME address in every employer block and AI text in "Reason for Leaving", 2026-11-18).
   * opts.text: also count free-text graduation fields (filled by the history step or left blank).
   */
  function isHistoryFactLabel(label, opts = {}) {
    const t = String(label || "")
      .toLowerCase()
      .replace(/[‘’`]/g, "'")
      .replace(/\s+/g, " ")
      .trim();
    if (!t) return false;
    if (/\breasons? (for|of) (leaving|departure|separation)\b|\bwhy did you leave\b|\breason you left\b|\bleaving reason\b/.test(t)) return true;
    if (/\bgpa\b|\bgrade point\b|\bcumulative grade\b/.test(t)) return true;
    if (/\bsupervisor\b|\bmanager'?s? (name|phone|title|email)\b|\breports? to\b|\bmay we contact\b|\bcontact (this|your) (employer|supervisor)\b/.test(t)) return true;
    if (/\b(employer|company)('s)? (address|street|phone|telephone|city|state|zip|postal|county)\b/.test(t)) return true;
    if (opts.text && /\bgraduat/.test(t)) return true;
    return false;
  }

  /**
   * Values for a single "Start date" / "End date" box (text MM/YYYY first; Paylocity's
   * txt-workHistory-startDate-0 got "April" when month names led the list). Month names come
   * last for a month-only picker that is labelled "Start date".
   */
  function historyFullDateValues(bundle = {}, opts = {}) {
    const mmYyyy = bundle.monthNum && bundle.year ? `${bundle.monthNum}/${bundle.year}` : "";
    const ordered = opts.native
      ? [bundle.isoMonth, bundle.isoDate, mmYyyy]
      : [mmYyyy, bundle.isoMonth, bundle.isoDate];
    const out = [];
    for (const v of [
      ...ordered,
      bundle.display,
      bundle.year,
      ...(Array.isArray(bundle.candidates) ? bundle.candidates : [])
    ]) {
      const s = String(v || "").trim();
      if (s && !out.includes(s)) out.push(s);
    }
    return out;
  }

  /** "Graduation date" / "Year graduated" style labels → "year" | "date" | "". */
  function graduationFieldKind(label) {
    const t = String(label || "").toLowerCase().replace(/\s+/g, " ").trim();
    if (!t) return "";
    const grad =
      /\b(graduation|completion) (date|year|month)\b|\b(date|year|month) (of )?(graduation|completion|graduated|completed)\b|\b(expected|anticipated) graduation\b|\bgraduated on\b|\bgraduation\b$/.test(
        t
      );
    if (!grad) return "";
    return /\byear\b/.test(t) && !/\bdate\b/.test(t) ? "year" : "date";
  }
  // @pure-end history-block

  /**
   * True for a control inside a work / education entry the history step filled (or whose
   * name / id says history), never for the person's own contact block.
   */
  function isInsideFilledHistoryBlock(el) {
    if (!el) return false;
    if (isHistoryBlockId(`${el.name || ""} ${el.id || ""}`)) return true;
    let node = el.parentElement;
    for (let i = 0; i < 6 && node; i += 1, node = node.parentElement) {
      if (!node.querySelector?.('[data-resume-bot-history="1"]')) continue;
      if (node.querySelectorAll("input, select, textarea, [role='combobox']").length > 25) return false;
      if (
        node.querySelector(
          'input[type="email"], input[autocomplete="email"], input[autocomplete="given-name"], input[name*="email" i], input[id*="email" i]'
        )
      ) {
        return false;
      }
      return true;
    }
    return false;
  }

  /**
   * Standard yes/no defaults (applied / worked here before = No, salary type = Yearly) are
   * choice answers: never typed into a free-text box ("Which companies have you worked for?").
   */
  const STANDARD_CHOICE_DEFAULT_KEYS = new Set(["workedForCompanyBefore", "atWillAcknowledge", "salaryType"]);
  function standardChoiceDefaultBlocked(el, key, applicantInfo = {}) {
    if (!STANDARD_CHOICE_DEFAULT_KEYS.has(key)) return false;
    if (String(applicantInfo?.[key] ?? "").trim()) return false;
    const tag = String(el?.tagName || "").toLowerCase();
    if (tag === "select") return false;
    const type = String(el?.type || "").toLowerCase();
    if (type === "radio" || type === "checkbox") return false;
    if (String(el?.getAttribute?.("role") || "").toLowerCase() === "combobox" || looksLikeCombobox(el)) return false;
    return true;
  }

  /** Applicant keys that belong to the person, never to an employer / school block. */
  const HISTORY_BLOCK_SKIP_KEYS = new Set([
    "addressLine1",
    "addressLine2",
    "city",
    "state",
    "zipCode",
    "country",
    "cityState",
    "cityCountryOfResidence",
    "phone",
    "email",
    "phoneDeviceType",
    "phoneCountryCode",
    "salaryExpectation",
    "hourlyRate",
    "earliestStartDate",
    "graduationDate"
  ]);

  function historyContext(el) {
    const parts = [
      questionLabelForControl(el),
      el.getAttribute?.("aria-label") || "",
      el.getAttribute?.("placeholder") || "",
      el.name || "",
      el.id || ""
    ];
    let node = el.parentElement;
    for (let i = 0; i < 4 && node; i += 1) {
      const aria = node.getAttribute?.("aria-label") || "";
      if (aria) parts.push(aria);
      const kid = node.querySelector(
        ":scope > legend, :scope > label, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > p, :scope > span"
      );
      if (kid) parts.push(String(kid.textContent || "").slice(0, 120));
      node = node.parentElement;
    }
    return normalize(parts.filter(Boolean).join(" "));
  }

  // @pure-begin history-question-guard (tests/autofill-history-question-guard.test.js runs this block alone)
  const HISTORY_MOTIVATION_QUESTION_RES = [
    /\bwhat (drew|draws|attracted|attracts|brought|brings|interests|interested|excites|excited|appeals to|motivates|motivated|inspired|inspires|led) you\b/,
    /\bwhy (are|were|do|did|would|have) you\b[^?.]{0,40}\b(interested in|appl(y|ying|ied)|want (to (work|join|be)|this|the)|like to (work|join)|joining|excited (about|to|by)|choos(e|ing)|chose)\b/,
    /\bwhy you\b[^?.]{0,40}\b(want to (work|join)|are interested|would like to (work|join)|applied|are applying)\b/,
    /\bwhy (this|our|the) (company|role|position|job|team|organi[sz]ation|opportunity|firm)\b/,
    /\b(role|position|company|job|opportunity|team)\b[^?.]{0,30}\b(interests|excites|appeals to|attracts) you\b/,
    /\byour interest in\b/,
    /\byour motivation (for|to|behind)\b/
  ];

  /** Same rule as autofill-junk.js isMotivationQuestion ("why this company / what drew you"). */
  function isMotivationQuestionLabel(label) {
    const t = String(label || "")
      .toLowerCase()
      .replace(/[‘’`]/g, "'")
      .replace(/\s*\*\s*$/, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!t) return false;
    if (/^why( [a-z0-9&.'-]+){1,2}\s*\?$/.test(t)) return true;
    return HISTORY_MOTIVATION_QUESTION_RES.some((re) => re.test(t));
  }

  /**
   * Work / education history blocks have short field labels ("Company", "Job title",
   * "Description", "Responsibilities"). An employer question is never one of their fields: a
   * hosted-apply "What drew you to <company> and this role?" text box was taken for a job
   * "summary" (every textarea counted) and got that job's resume text (2026-12-01).
   * - motivation questions: any text control;
   * - other open questions ("…?", "What / Why / How / Describe / Tell us …"): text areas, unless
   *   the label asks for the job's own description (responsibilities, duties, accomplishments).
   */
  function isHistoryQuestionLabel(label, isTextArea) {
    if (isMotivationQuestionLabel(label)) return true;
    if (!isTextArea) return false;
    const t = String(label || "").toLowerCase().replace(/\s+/g, " ").trim();
    if (!t) return false;
    if (
      /\b(responsibilit(y|ies)|duties|accomplishments|key achievements|job description|role description|description of (your|the|this) (role|job|position|duties))\b/.test(
        t
      )
    ) {
      return false;
    }
    if (t.includes("?")) return true;
    return /^(what|why|how|when|where|which|who|tell (us|me)|describe|explain|share|please)\b/.test(t);
  }
  // @pure-end history-question-guard

  // @pure-begin screener-question-guard (tests/autofill-screener-question-guard.test.js runs this block alone)
  /**
   * Indeed screener 2026-12-03: "Bachelor's degree + 5 years … Salesforce development?" (free
   * text) got an education entry ("Certificate of Professional Studies…") because the label said
   * "degree". A question-shaped label (ends in "?", starts Do / Are / Have / Will / Can …, or asks
   * about "years") is a screener for the profile yes/no keys / Q&A bank / AI step, never an
   * education or work history entry field.
   */
  const SCREENER_AUX_START_RE = /^(do|does|did|are|is|was|were|have|has|had|will|would|can|could|should|shall|may)\b/;

  function screenerLabelText(label) {
    return String(label || "")
      .toLowerCase()
      .replace(/[‘’`]/g, "'")
      .replace(/\(\s*(required|optional)\s*\)/g, " ")
      .replace(/[*✱]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  /** Raw label (keeps "?"): question-shaped screener, not an entry field label. */
  function isScreenerQuestionLabel(label) {
    const t = screenerLabelText(label);
    if (!t) return false;
    if (/\?\s*$/.test(t)) return true;
    return isScreenerQuestionNorm(t.replace(/[^a-z0-9]+/g, " ").trim());
  }

  /** Normalized label (no punctuation): yes/no-shaped or a "years" question. */
  function isScreenerQuestionNorm(norm) {
    const t = String(norm || "").trim();
    if (!t) return false;
    if (SCREENER_AUX_START_RE.test(t)) return true;
    return /\byears\b/.test(t) && !/\byears? (attended|of attendance)\b/.test(t);
  }

  /** History entry kinds that take entry TEXT (school / degree / employer names …). */
  const HISTORY_ENTRY_TEXT_KINDS = new Set(["school", "degree", "fieldOfStudy", "company", "title", "location", "summary"]);

  /** Education keys that hold degree-history text, never an answer to a screener question. */
  const EDUCATION_ENTRY_KEYS = new Set(["highestDegree", "schoolName", "fieldOfStudy"]);

  /**
   * Free-text box (textarea) asking a yes/no screener ("Are you a US citizen?") whose profile
   * key is a choice: the profile's own Yes / No, never a status token ("us_citizen") or a guess.
   * "" = leave it (no clear profile answer, or not a yes/no question).
   */
  function freeTextYesNoAnswer(key, value, label) {
    const t = screenerLabelText(label);
    if (!t || !SCREENER_AUX_START_RE.test(t)) return "";
    const v = String(value ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
    if (!v) return "";
    if (key === "citizenship") {
      if (!/\b(u ?s|united states|american) citizen/.test(t.replace(/\./g, ""))) return "";
      if (/\b(prefer not|decline|not wish)\b/.test(v)) return "";
      if (/^(yes|y|true)$/.test(v)) return "Yes";
      if (/\b(permanent resident|green card|lpr|visa|h ?1b|ead|employment authorization|non citizen)\b/.test(v)) return "No";
      if (/^(no|n|false)$/.test(v)) return "No";
      if (/\b(not|non)\b/.test(v)) return "No";
      if (/citizen/.test(v)) return "Yes";
      return "";
    }
    if (/^(yes|y|true)$/.test(v)) return "Yes";
    if (/^(no|n|false)$/.test(v)) return "No";
    return "";
  }
  // @pure-end screener-question-guard

  function classifyHistoryField(el, sectionKind) {
    const kind = classifyHistoryFieldKind(el, sectionKind);
    if (!kind || !HISTORY_ENTRY_TEXT_KINDS.has(kind)) return kind;
    const type = (el.type || "").toLowerCase();
    if (type === "checkbox" || type === "radio") return kind;
    // Screener questions go to the profile / Q&A bank / AI step, never get entry text.
    const rawLabel = questionLabelForControl(el) || labelTextForControl(el);
    return isScreenerQuestionLabel(rawLabel) ? null : kind;
  }

  function classifyHistoryFieldKind(el, sectionKind) {
    const type = (el.type || "").toLowerCase();
    const rawLabel = questionLabelForControl(el) || labelTextForControl(el);
    const label = normalize(rawLabel);
    const ctx = `${label} ${historyContext(el)}`;
    const isCheck = type === "checkbox" || type === "radio";

    // An employer question is answered by the profile / Q&A bank / AI step, never by history data.
    if (!isCheck && isHistoryQuestionLabel(rawLabel, el.tagName === "TEXTAREA")) return null;

    if (/\b(street|address line|zip|postal|ssn|password|salary|compensation)\b/.test(ctx)) {
      return null;
    }

    if (
      isCheck &&
      /\b(currently (work|employed)|i currently work|current (job|position|role|employer)|still work here)\b/.test(
        ctx
      )
    ) {
      return "current";
    }

    if (sectionKind === "education") {
      // Graduation date / year: the entry's end (a year or a full date, never free text).
      const grad = graduationFieldKind(label);
      if (grad && !isCheck) return grad === "year" ? "gradYear" : "gradDate";
      if (/\b(school|university|college|institution)\b/.test(ctx) && !/\b(email|phone)\b/.test(ctx)) {
        return "school";
      }
      if (/\b(field of study|major|concentration|area of study)\b/.test(ctx)) return "fieldOfStudy";
      if (/\b(degree|diploma)\b/.test(ctx)) return "degree";
    }

    if (sectionKind === "work") {
      if (/\b(company|employer|organization|organisation)\b/.test(ctx) && !/\b(email|phone|website)\b/.test(ctx)) {
        return "company";
      }
      if (
        /^(title|role|position)$/.test(label) ||
        /\b(job title|position title|role title|title of (the )?(job|role|position)|position held)\b/.test(ctx)
      ) {
        return "title";
      }
      if (
        /\b(job location|work location|employment location)\b/.test(ctx) ||
        (/^(location|city)$/.test(label) && !/\b(address|street|home)\b/.test(ctx))
      ) {
        return "location";
      }
    }

    const startish = /\b(start|from|begin|beginning|date from)\b/.test(ctx);
    const endish = /\b(end|to|through|until|till|date to|finish)\b/.test(ctx) && !/\b(together|today)\b/.test(ctx);
    const monthish =
      /^(month)$/.test(label) ||
      /\b(start month|end month|from month|to month|month)\b/.test(ctx);
    const yearish =
      /^(year)$/.test(label) ||
      /\b(start year|end year|from year|to year|year)\b/.test(ctx);

    if (monthish && startish && !endish) return "startMonth";
    if (monthish && endish && !startish) return "endMonth";
    if (yearish && startish && !endish) return "startYear";
    if (yearish && endish && !startish) return "endYear";
    if (monthish) return "month";
    if (yearish) return "year";

    if (/\b(start date|from date|begin date|date from|starting date)\b/.test(ctx)) return "startDate";
    if (/\b(end date|to date|through date|date to|ending date|finish date)\b/.test(ctx)) return "endDate";

    if (
      el.tagName === "TEXTAREA" ||
      /\b(description|summary|responsibilities|highlights|duties|role overview|job details)\b/.test(ctx)
    ) {
      if (sectionKind === "work" || /\b(job|role|position|experience|employment)\b/.test(ctx)) {
        return "summary";
      }
    }

    return null;
  }

  function assignDateSlots(slot, kind, el) {
    if (kind === "month") {
      if (!slot.startMonth) slot.startMonth = el;
      else if (!slot.endMonth) slot.endMonth = el;
      return;
    }
    if (kind === "year") {
      if (!slot.startYear) slot.startYear = el;
      else if (!slot.endYear) slot.endYear = el;
      return;
    }
    if (!slot[kind]) slot[kind] = el;
  }

  function collectHistoryGroups(scope, sectionKind) {
    const root = scope && scope.querySelectorAll ? scope : document;
    const controls = collectFillableControls().filter((el) => root === document || root.contains(el));
    const fields = [];
    for (const el of controls) {
      const kind = classifyHistoryField(el, sectionKind);
      if (!kind) continue;
      fields.push({ el, kind });
    }
    if (!fields.length) return [];

    const identity = sectionKind === "education" ? "school" : "company";
    const groups = [];
    let slot = {};
    for (const field of fields) {
      const startsNew =
        (field.kind === identity && slot[identity]) ||
        (field.kind === "title" && slot.title && (slot.company || slot.school));
      if (startsNew) {
        groups.push(slot);
        slot = {};
      }
      assignDateSlots(slot, field.kind, field.el);
    }
    if (Object.keys(slot).length) groups.push(slot);
    return groups.filter((g) =>
      sectionKind === "education" ? g.school || g.degree : g.company || g.title
    );
  }

  function findHistorySectionScope(sectionKind) {
    const re =
      sectionKind === "education"
        ? /\b(education|academic|school history|schools)\b/i
        : /\b(work (history|experience)|employment( history)?|professional experience|experience)\b/i;
    const nodes = [
      ...document.querySelectorAll("h1, h2, h3, h4, h5, legend, [role='heading'], label, p, span, div")
    ];
    for (const node of nodes) {
      if (!isElVisible(node)) continue;
      const text = cleanLabelText(node.textContent || "");
      if (!text || text.length > 80) continue;
      if (!re.test(text)) continue;
      const section = node.closest("section, fieldset, form, [role='group'], [class*='section'], [class*='experience'], [class*='education']");
      if (section && section.querySelectorAll("input, select, textarea").length >= 2) return section;
      const parent = node.parentElement;
      if (parent && parent.querySelectorAll("input, select, textarea").length >= 2) return parent;
    }
    return null;
  }

  function findAddHistoryButton(scope, sectionKind) {
    const root = scope && scope.querySelectorAll ? scope : document;
    const re =
      sectionKind === "education"
        ? /\badd(\s+(another|an|a))?\s*(education|school|degree|institution)\b|\badd another\b/i
        : /\badd(\s+(another|an|a))?\s*(job|position|role|experience|employer|work)\b|\badd another\b|\badd an? (item|entry)\b/i;
    const buttons = [
      ...root.querySelectorAll('button, a, [role="button"], input[type="button"]')
    ].filter((el) => isElVisible(el) && isElEnabled(el));
    return (
      buttons.find((el) => re.test(elActionText(el))) ||
      buttons.find((el) => /^add$/i.test(elActionText(el)) && /experience|education|employment|history/i.test(historyContext(el)))
    );
  }

  async function ensureHistoryGroups(sectionKind, needed) {
    const headingScope = findHistorySectionScope(sectionKind);
    const scope = headingScope || document;
    let groups = collectHistoryGroups(scope, sectionKind);
    if (!groups.length) return groups;
    const want = Math.min(Math.max(1, Number(needed) || 1), 8);
    if (!headingScope) return groups;
    for (let i = 0; i < 8 && groups.length < want; i += 1) {
      const btn = findAddHistoryButton(headingScope, sectionKind);
      if (!btn) break;
      scrollElIntoView(btn);
      const before = groups.length;
      safeClick(btn);
      // New entry block rendered → short settle for its inputs; else the old 550 ms.
      if (await waitUntil(() => collectHistoryGroups(headingScope, sectionKind).length > before, 550)) {
        await sleep(100);
      }
      groups = collectHistoryGroups(headingScope, sectionKind);
    }
    return groups;
  }

  function historyDateValues(bundle = {}, extra = []) {
    const out = [];
    const mmYyyy =
      bundle.monthNum && bundle.year ? `${bundle.monthNum}/${bundle.year}` : "";
    const yyyyMm = bundle.isoMonth || "";
    for (const v of [
      ...(Array.isArray(bundle.candidates) ? bundle.candidates : []),
      mmYyyy,
      yyyyMm,
      bundle.month,
      bundle.monthShort,
      bundle.monthNum,
      bundle.year,
      bundle.isoMonth,
      bundle.isoDate,
      bundle.display,
      ...extra
    ]) {
      const s = String(v || "").trim();
      if (s && !out.includes(s)) out.push(s);
    }
    return out;
  }

  async function fillHistoryValue(el, values) {
    if (!el) return false;
    const list = Array.isArray(values) ? values : [values];
    for (const value of list) {
      if (value == null || String(value).trim() === "") continue;
      if (await fillControl(el, String(value).trim(), null)) {
        markHistoryFilled(el);
        return true;
      }
    }
    return false;
  }

  async function fillOneHistoryGroup(slot, entry, sectionKind) {
    const filled = [];
    const tryFill = async (kind, values) => {
      const el = slot[kind];
      if (!el || isHistoryFilled(el)) return;
      if (await fillHistoryValue(el, values)) filled.push(kind);
    };

    const isNativeDate = (el) => /^(month|date)$/i.test(String(el?.type || ""));
    const fullDate = (kind, bundle) => historyFullDateValues(bundle, { native: isNativeDate(slot[kind]) });

    if (sectionKind === "education") {
      await tryFill("school", [entry.school]);
      // Degree pickers list levels ("Bachelor's Degree"); "Other" matched the free-text degree.
      const degreeEl = slot.degree;
      const degreeIsPicker =
        degreeEl &&
        (degreeEl.tagName === "SELECT" ||
          String(degreeEl.getAttribute?.("role") || "").toLowerCase() === "combobox" ||
          looksLikeCombobox(degreeEl));
      const levels = degreeLevelCandidates(entry.degree);
      await tryFill("degree", degreeIsPicker ? [...levels, entry.degree] : [entry.degree]);
      await tryFill("fieldOfStudy", [entry.fieldOfStudy, entry.degree]);
      // Graduation: year only, or a full date only when the month is real (not the May default).
      await tryFill("gradYear", [entry.end?.year]);
      if (entry.endMonthKnown !== false) await tryFill("gradDate", fullDate("gradDate", entry.end));
    } else {
      await tryFill("company", [entry.company]);
      await tryFill("title", [entry.title]);
      await tryFill("location", [entry.location]);
      await tryFill("summary", [entry.summary]);
    }

    await tryFill("startMonth", historyDateValues(entry.start));
    await tryFill("startYear", [entry.start?.year, entry.start?.display]);
    await tryFill("startDate", fullDate("startDate", entry.start));
    await tryFill("month", historyDateValues(entry.start));
    await tryFill("year", [entry.start?.year]);

    if (entry.current && slot.current) {
      const el = slot.current;
      if (el.type === "checkbox" && !el.checked) nativeClick(el);
      else await fillHistoryValue(el, ["yes", "Yes", "Present"]);
      markHistoryFilled(el);
      filled.push("current");
      await tryFill("endDate", ["Present", "Current"]);
    } else {
      await tryFill("endMonth", historyDateValues(entry.end));
      await tryFill("endYear", [entry.end?.year, entry.end?.display]);
      await tryFill("endDate", fullDate("endDate", entry.end));
    }

    return filled;
  }

  async function fillHistorySections(workHistory = [], educationHistory = []) {
    const filled = [];
    const jobs = Array.isArray(workHistory) ? workHistory : [];
    const schools = Array.isArray(educationHistory) ? educationHistory : [];

    if (jobs.length) {
      const groups = await ensureHistoryGroups("work", jobs.length);
      const count = Math.min(groups.length, jobs.length);
      for (let i = 0; i < count; i += 1) {
        const kinds = await fillOneHistoryGroup(groups[i], jobs[i], "work");
        if (kinds.length) filled.push({ key: `workHistory[${i}]`, label: jobs[i].company || jobs[i].title });
      }
    }

    if (schools.length) {
      const groups = await ensureHistoryGroups("education", schools.length);
      const use = groups.length ? groups : collectHistoryGroups(document, "education");
      const count = Math.min(use.length, schools.length);
      for (let i = 0; i < count; i += 1) {
        const kinds = await fillOneHistoryGroup(use[i], schools[i], "education");
        if (kinds.length) filled.push({ key: `education[${i}]`, label: schools[i].school || schools[i].degree });
      }
    }

    return filled;
  }

  function looksLikeHistoryForm() {
    const work = collectHistoryGroups(document, "work");
    const edu = collectHistoryGroups(document, "education");
    return work.length > 0 || edu.length > 0;
  }

  // @pure-begin greenhouse-phone-country (tests/autofill-greenhouse-phone-country.test.js runs this block alone)
  /**
   * Greenhouse phone "Country" react-select (instance "country": input#country,
   * react-select-country-listbox / -option-N, next to the intl-tel-input number) was left
   * empty (2026-11-29). US profiles get "United States +1".
   */
  function isUsDialProfile(info = {}) {
    const country = String(info.country || "").trim();
    if (country) {
      return /^(us|usa|u\.?s\.?a?\.?|united states( of america)?|america)$/i.test(country);
    }
    return /^\s*\+1(\D|$)/.test(String(info.phone || ""));
  }

  /** id / aria-controls / aria-owns of the Greenhouse phone-country react-select. */
  function isPhoneCountrySelectId(text) {
    return String(text || "")
      .split(/\s+/)
      .some((t) => /^(country|phone[-_]?country([-_]?code)?|react-select-country(-[a-z0-9-]+)?)$/i.test(t));
  }
  // @pure-end greenhouse-phone-country

  /** Greenhouse: pick "United States +1" in an empty phone-country react-select (US profiles). */
  async function fillGreenhousePhoneCountry(applicantInfo = {}) {
    if (!isGreenhousePage() || !isUsDialProfile(applicantInfo)) return [];
    const out = [];
    const inputs = queryAllDeep("input").filter((el) => {
      if (!isReactSelectInput(el) || el.disabled || isPhoneWidgetSearchInput(el)) return false;
      const ids = [el.id, el.getAttribute("aria-controls"), el.getAttribute("aria-owns")].join(" ");
      const inPhoneWidget = Boolean(
        el.closest?.(".phone-input, .iti, .intl-tel-input, [class*='phone-input'], [class*='PhoneInput']")
      );
      if (inPhoneWidget) return true;
      if (!isPhoneCountrySelectId(ids)) return false;
      // Bare "country" id: only when a phone number input sits next to it.
      let node = el.parentElement;
      for (let depth = 0; node && depth < 7; depth += 1, node = node.parentElement) {
        if (node.querySelector?.("input[type='tel'], input#phone, input[name='phone'], .iti")) return true;
      }
      return false;
    });
    for (const el of inputs) {
      if (readControlCurrentValue(el)) continue;
      const ok =
        (await fillCustomDropdown(el, "United States +1", null)) ||
        (await fillCustomDropdown(el, "United States", null));
      if (ok) out.push({ key: "phoneCountryCode", label: labelTextForControl(el) || "Country" });
    }
    return out;
  }

  // @pure-begin ukg-fixups (tests/autofill-ukg-fixups.test.js runs this block alone)
  /**
   * UKG / UltiPro quirks (Guild Mortgage #43, 2026-11-29):
   * - the "Almost there!" register page got the full name in both First and Last;
   * - work-experience Location is capped at 20 chars and the Application Summary at 500
   *   (no maxlength; the error only shows after Submit).
   */
  function isUkgHost(hostname) {
    return /(^|\.)(ultipro|ukg)\.com$/i.test(String(hostname || ""));
  }

  /** First / last from the exact profile fields; split the full name only when one is missing. */
  function ukgNameParts(info = {}) {
    let first = String(info.firstName || "").trim();
    let last = String(info.lastName || "").trim();
    if (!first || !last) {
      const words = String(info.fullName || info.name || info.signatureName || "")
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      if (!first && !last) {
        first = words[0] || "";
        last = words.slice(1).join(" ");
      }
    }
    return { first, last };
  }

  /** "first" | "last" | "" from a field's own id / name / autocomplete / placeholder / label. */
  function nameFieldKind(blob) {
    const b = String(blob || "")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .replace(/[^a-z]+/g, " ");
    const first = /\b(first|given|fname)\b/.test(b);
    const last = /\b(last|family|surname|lname)\b/.test(b);
    if (!/\b(name|fname|lname|surname)\b/.test(b)) return "";
    if (/\b(middle|preferred|nick|company|employer|user)\b/.test(b)) return "";
    if (first && !last) return "first";
    if (last && !first) return "last";
    return "";
  }

  /** New value for a First / Last field, or null to leave it (only empty or full-name values change). */
  function ukgNameFixValue(kind, current, parts) {
    const want = kind === "first" ? parts.first : kind === "last" ? parts.last : "";
    if (!want) return null;
    const cur = String(current || "").trim();
    if (cur === want) return null;
    if (!cur) return want;
    const norm = (s) => String(s || "").trim().replace(/\s+/g, " ").toLowerCase();
    const full = [parts.first, parts.last].filter(Boolean).join(" ");
    return norm(cur) === norm(full) ? want : null;
  }

  /** Cut to max chars at a sentence end (when it keeps ≥ half), else at a word boundary. */
  function truncateAtBoundary(text, max) {
    const t = String(text || "").trim();
    if (!(max > 0) || t.length <= max) return t;
    const cut = t.slice(0, max);
    let sentenceEnd = -1;
    const re = /[.!?](?=\s|$)/g;
    let m;
    while ((m = re.exec(cut))) sentenceEnd = m.index + 1;
    if (sentenceEnd >= max * 0.5) return cut.slice(0, sentenceEnd).trim();
    let out = cut;
    if (!/\s/.test(t[max])) {
      const ws = cut.search(/\s\S*$/);
      if (ws > 0) out = cut.slice(0, ws);
    }
    return out.replace(/[\s,;:\-–—]+$/, "");
  }

  /** Char limit for a UltiPro field, or 0. `sectionText` is read lazily (work-experience check). */
  function ukgFieldLimit(label, sectionText = () => "") {
    const l = String(label || "")
      .toLowerCase()
      .replace(/[^a-z]+/g, " ")
      .trim();
    if (/\bapplication summary\b/.test(l)) return 500;
    if (/^(job |work |employer |company )?location$/.test(l)) {
      const ctx = String(sectionText() || "").toLowerCase();
      if (/\b(work experience|experience|employer|company|job title|position title)\b/.test(ctx)) return 20;
    }
    return 0;
  }
  // @pure-end ukg-fixups

  /** Nearby section text for a control (work-experience card detection). */
  function ukgSectionText(el) {
    let node = el?.parentElement;
    for (let depth = 0; node && depth < 8; depth += 1, node = node.parentElement) {
      const text = String(node.textContent || "");
      if (text.length > 4000) break;
      if (/experience|employer|company|job title/i.test(text)) return text.slice(0, 4000);
    }
    return "";
  }

  /** UKG / UltiPro: split First / Last name, cap Location (20) and Application Summary (500). */
  function applyUkgFieldFixups(applicantInfo = {}) {
    if (!isUkgHost(location.hostname)) return [];
    const out = [];
    const parts = ukgNameParts(applicantInfo);
    for (const el of document.querySelectorAll("input, textarea")) {
      if (el.disabled || el.readOnly) continue;
      const isTextarea = el.tagName === "TEXTAREA";
      const type = String(el.type || "text").toLowerCase();
      if (!isTextarea && !["text", "search", ""].includes(type)) continue;
      const label = labelTextForControl(el) || "";
      if (!isTextarea && isElVisible(el)) {
        const kind = nameFieldKind(
          [
            el.id,
            el.name,
            el.getAttribute("autocomplete"),
            el.getAttribute("placeholder"),
            el.getAttribute("aria-label"),
            label
          ].join(" ")
        );
        if (kind) {
          const v = ukgNameFixValue(kind, el.value, parts);
          if (v != null && setReactFriendlyValue(el, v)) {
            out.push({ key: kind === "first" ? "firstName" : "lastName", label });
          }
          continue;
        }
      }
      const value = String(el.value || "");
      if (!value) continue;
      const max = ukgFieldLimit(label, () => ukgSectionText(el));
      if (max && value.length > max) {
        const v = truncateAtBoundary(value, max);
        if (v && setReactFriendlyValue(el, v)) out.push({ key: `maxLength${max}`, label });
      }
    }
    return out;
  }

  // @pure-begin contact-reassert (tests/autofill-contact-reassert.test.js runs this block alone)
  /**
   * Resume parsers (Paylocity, Breezy, Workable, …) overwrite email / phone / name with what
   * they read from the PDF text layer — sometimes split words ("Jane Do e",
   * "jane@ex ample.com"). After an upload, a contact field is refilled from the profile
   * unless it already holds exactly the profile value (phone: same digits). A value that only
   * matches once whitespace is removed is exactly the split-word case, so it is refilled.
   */
  function contactNeedsReassert(key, current, want) {
    const w = String(want ?? "").trim();
    if (!w) return false;
    const c = String(current ?? "").trim();
    if (!c) return true;
    if (key === "phone") {
      const cd = c.replace(/\D/g, "");
      const wd = w.replace(/\D/g, "");
      if (!wd) return false;
      if (cd === wd) return false;
      // Country code on one side only: "+1 (231) 555-0100" vs "2315550100".
      if (cd.length >= 10 && wd.length >= 10 && (cd.endsWith(wd) || wd.endsWith(cd))) return false;
      return true;
    }
    if (key === "email") return c.toLowerCase() !== w.toLowerCase();
    return c.replace(/\s+/g, " ") !== w.replace(/\s+/g, " ");
  }
  // @pure-end contact-reassert

  const CONTACT_REASSERT_KEYS = new Set(["email", "phone", "firstName", "lastName", "fullName"]);

  /** Refill contact inputs a resume parser changed after the upload (see contactNeedsReassert). */
  async function reassertContactFieldsAfterUpload(applicantInfo = {}) {
    const out = [];
    await sleep(1500);
    for (const el of collectFillableControls()) {
      const tag = String(el.tagName || "").toLowerCase();
      if (tag !== "input") continue;
      const type = String(el.type || "text").toLowerCase();
      if (!["text", "email", "tel", ""].includes(type)) continue;
      if (isHistoryFilled(el) || isInsideFilledHistoryBlock(el)) continue;
      const key = matchApplicantKeyFromControl(el);
      if (!CONTACT_REASSERT_KEYS.has(key)) continue;
      const want = resolveApplicantValue(applicantInfo, key);
      if (!contactNeedsReassert(key, el.value, want)) continue;
      if (await fillControl(el, want, key)) {
        out.push({ key, label: labelTextForControl(el), reassertedAfterUpload: true });
      }
    }
    return out;
  }

  // @pure-begin address-suggestion (tests/autofill-address-suggestion.test.js runs this block alone)
  /** Street-number + first street word of an address line ("123 Main St" → ["123", "main"]). */
  function addressSuggestionTokens(street) {
    const words = String(street || "")
      .toLowerCase()
      .replace(/[^a-z0-9 ]+/g, " ")
      .split(/\s+/)
      .filter(Boolean);
    return words.slice(0, 2);
  }

  /** Does a suggestion row ("123 Main St, Springfield, IL, USA") belong to this street? */
  function addressSuggestionMatches(optionText, street) {
    const tokens = addressSuggestionTokens(street);
    if (!tokens.length) return false;
    const text = ` ${String(optionText || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ")} `;
    // House numbers match whole; street words may be abbreviated ("Main" in "Mainview" is fine).
    return tokens.every((t) => text.includes(` ${t} `) || (!/^\d+$/.test(t) && text.includes(` ${t}`)));
  }

  /**
   * Index of the best suggestion row for this street: rows that match the street, ranked by the
   * person's ZIP (first 5 digits) and city appearing in the row; ties keep list order.
   * -1 when no row matches the street.
   */
  function pickAddressSuggestionIndex(optionTexts, street, city = "", zip = "") {
    const norm = (s) => ` ${String(s || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim()} `;
    const zip5 = String(zip || "").replace(/\D/g, "").slice(0, 5);
    const cityN = norm(city).trim();
    let best = -1;
    let bestScore = -1;
    (optionTexts || []).forEach((raw, i) => {
      if (!addressSuggestionMatches(raw, street)) return;
      const text = norm(raw);
      let score = 0;
      if (zip5.length === 5 && new RegExp(` ${zip5}( |\\d)`).test(text)) score += 2;
      if (cityN && text.includes(` ${cityN} `)) score += 1;
      if (score > bestScore) {
        best = i;
        bestScore = score;
      }
    });
    return best;
  }
  // @pure-end address-suggestion

  /** Type one character with real key events (address autocompletes ignore a value write). */
  function typeCharWithKeyEvents(el, ch) {
    const opts = { key: ch, bubbles: true, cancelable: true };
    el.dispatchEvent(new KeyboardEvent("keydown", opts));
    el.dispatchEvent(new KeyboardEvent("keypress", opts));
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
    const next = `${el.value || ""}${ch}`;
    if (descriptor?.set) descriptor.set.call(el, next);
    else el.value = next;
    try {
      el.dispatchEvent(new InputEvent("input", { bubbles: true, data: ch, inputType: "insertText" }));
    } catch {
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
    el.dispatchEvent(new KeyboardEvent("keyup", opts));
  }

  /** Paylocity "Available to Start" keeps only typed text (a value write does not persist). */
  function retypeWithKeyEventsOnPaylocity(el, value) {
    if (!/(^|\.)paylocity\.com$/i.test(location.hostname)) return false;
    if (String(el?.tagName || "").toLowerCase() !== "input") return false;
    try {
      el.focus?.();
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
    setNativeValue(el, "");
    for (const ch of String(value)) typeCharWithKeyEvents(el, ch);
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.dispatchEvent(new FocusEvent("blur", { bubbles: false }));
    el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    return true;
  }

  const ADDRESS_PICK_FILLED_KEYS = new Set(["city", "state", "zipCode", "county"]);

  function isAddressAutocompleteInput(el) {
    if (!el) return false;
    if (/(^|\.)paylocity\.com$/i.test(location.hostname)) return true;
    // Google Places inputs; other comboboxes already went through fillCustomDropdown.
    return Boolean(el.classList?.contains("pac-target-input"));
  }

  /**
   * Address Line 1 with a suggestion list (Paylocity: "Address is required" until a suggestion is
   * picked; the pick also fills City / State / ZIP): retype with key events and click the
   * suggestion that matches the street. No match → the typed value stays.
   */
  async function pickAddressSuggestion(el, street, applicantInfo = {}) {
    if (!isAddressAutocompleteInput(el) || !String(street || "").trim()) return false;
    const city = String(resolveApplicantValue(applicantInfo, "city") || applicantInfo.city || "").trim();
    const zip = String(resolveApplicantValue(applicantInfo, "zipCode") || applicantInfo.zipCode || applicantInfo.zip || "").trim();
    const attempts = [String(street).trim()];
    if (city) attempts.push(`${String(street).trim()} ${city}`);
    const listSelector =
      "[role='option'], .pac-item, [role='listbox'] li, [class*='suggestion' i] li, [class*='autocomplete' i] li";
    for (const text of attempts) {
      try {
        el.focus?.();
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* ignore */
      }
      setNativeValue(el, "");
      for (const ch of text) typeCharWithKeyEvents(el, ch);
      // Paylocity's address lookup answers after ~1-2 s; poll up to ~5 s.
      for (let waited = 0; waited < 5000; waited += 400) {
        await sleep(400);
        const options = queryAllDeep(listSelector).filter((node) => isElVisible(node) && !el.contains(node));
        if (!options.length) continue;
        const idx = pickAddressSuggestionIndex(
          options.map((node) => node.textContent || ""),
          street,
          city,
          zip
        );
        if (idx < 0) break;
        safeClick(options[idx]);
        await sleep(1200);
        return true;
      }
    }
    // Leave the plain street in the box (the form shows its own error if a pick is required).
    if (String(el.value || "") !== String(street)) setNativeValue(el, String(street));
    return false;
  }

  // @pure-begin field-safety-hints (tests/fix-pass-2026-12-04-safety.test.js runs this block alone)
  /**
   * An optional note / comment box under a question (Gusto "Add note", 2026-12-04: both got
   * "yes" because the box inherited the Yes/No question's label). Hints are the box's own
   * placeholder / aria-label / label / name / id and the "Add note" toggle's text.
   */
  function isNoteBoxHint(text) {
    const t = String(text || "")
      .toLowerCase()
      .replace(/[_\-[\].]+/g, " ")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/\(\s*optional\s*\)/g, " ")
      .replace(/[*:]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!t) return false;
    return /^(\+ ?)?((add|leave|write|enter|type) (a |an |your )?)?(optional )?(note|notes|comment|comments|additional (notes?|comments?))( here)?( \.\.\.|…)?$/.test(t) ||
      /(^| )(note|notes|comment|comments)$/.test(t) && t.split(" ").length <= 3;
  }

  /**
   * Address Line 2 / apartment / suite boxes (Oracle HCM and Deloitte Avature 2026-12-04 got a
   * copy of Line 1). Hints are label, name, id or autocomplete.
   */
  function addressLineTwoHint(text) {
    const t = String(text || "")
      .toLowerCase()
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/[_\-[\].]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!t) return false;
    return /\b(address ?line ?2|address ?2|addr ?(line)? ?2|line ?2|street ?2|address line two|line two|address2|addressline2|address line2)\b/.test(t) ||
      /\b(apt|apartment|suite|unit)\b/.test(t) && !/\b(line ?1|address ?1|street|po box|p o box)\b/.test(t);
  }

  /**
   * URL / social / referral text fields (Lever 2026-12-04: AI text in "Twitter URL", a resume
   * bullet in a referral box). Same rule as autofill-junk.js isUrlSocialOrReferralQuestion.
   */
  function isUrlSocialOrReferralHint(text) {
    const t = String(text || "")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .replace(/[_\-[\]]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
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

  /** "Referral Name or URL" / "Who referred you?" — a person or a link, not a source list. */
  function isReferralPersonOrLinkLabel(text) {
    const t = String(text || "").toLowerCase();
    if (!/\brefer/.test(t)) return false;
    if (/\b(how|where) did you (hear|find|learn)\b|\bsource\b/.test(t)) return false;
    return /\b(name|url|link|who|person|employee'?s?|email|contact)\b/.test(t);
  }

  /**
   * One box of a Yes / No checkbox pair: true / false when its own option text is a bare Yes or
   * No, null when it is a single consent-style box (then the old wantYes rule applies).
   * @param {string[]} ownTexts the box's own option texts (label, label[for], value)
   */
  function yesNoPairBoxShouldCheck(ownTexts, wantYes) {
    for (const raw of ownTexts || []) {
      const t = String(raw || "").replace(/[*\s.]+$/g, "").trim().toLowerCase();
      if (/^(yes|y)$/.test(t)) return Boolean(wantYes);
      if (/^(no|n)$/.test(t)) return !wantYes;
    }
    return null;
  }

  /**
   * fillSelect guard: keep the current choice when the pick is the empty prompt row or the very
   * option already selected (no change event that a site could answer with a reset).
   */
  function selectKeepsCurrentChoice({ currentEmpty, matchEmpty, sameOption }) {
    if (matchEmpty) return true;
    return Boolean(sameOption && !currentEmpty);
  }

  /** Same street text (case / punctuation / spaces ignored). */
  function sameStreetText(a, b) {
    const n = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    return Boolean(n(a)) && n(a) === n(b);
  }
  // @pure-end field-safety-hints

  // @pure-begin fill-value-sanity (tests/fix-pass-2026-12-05-safety.test.js runs this block alone)
  /**
   * Only select-like controls may borrow a "chosen value" mirror from their wrapper. A phone input
   * beside a country-code select read the country chip as its own value (Ashby 12-04: phone
   * counted as filled and skipped).
   * @param {{ tag?: string, type?: string, role?: string, popup?: string, selectLike?: boolean }} c
   */
  function selectMirrorAppliesTo(c = {}) {
    const tag = String(c.tag || "").toLowerCase();
    const type = String(c.type || "text").toLowerCase();
    const role = String(c.role || "").toLowerCase();
    if (c.selectLike || tag === "select" || role === "combobox" || role === "listbox") return true;
    if (String(c.popup || "").toLowerCase() === "listbox") return true;
    if (tag === "textarea") return false;
    if (tag === "input" && /^(text|tel|email|number|url|search|date|password)$/.test(type)) return false;
    return tag !== "input";
  }

  /** A value that is only the field's own placeholder ("(555) 555-5555", "Type here") is empty. */
  function valueEchoesPlaceholder(value, placeholder) {
    const n = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
    return Boolean(n(value)) && n(value) === n(placeholder);
  }

  /** "Mobile carrier" / "Wireless provider": not the phone number itself (Lever 12-04). */
  function isPhoneCarrierLabel(text) {
    // Short labels only: SMS consent blurbs ("rates from your carrier may apply") are not labels.
    if (String(text || "").length > 80) return false;
    return /\b(carrier|wireless provider|mobile provider|cell(ular)? provider|phone provider|service provider|network provider)\b/i.test(
      String(text || "")
    );
  }

  /** Stand-in values ("To Be Confirmed", "Not provided", "TBD") are never typed (Paylocity 12-04). */
  function isPlaceholderValueText(text) {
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
  // @pure-end fill-value-sanity

  /** Own hint texts of a control (never the question it sits under). */
  function ownFieldHints(el) {
    if (!el) return [];
    return [
      el.getAttribute?.("placeholder"),
      el.getAttribute?.("aria-label"),
      el.getAttribute?.("name"),
      el.id,
      el.getAttribute?.("autocomplete"),
      el.getAttribute?.("data-automation-id"),
      nearestOwnFieldLabel(el)
    ]
      .map((s) => String(s || "").trim())
      .filter(Boolean);
  }

  /** Text box behind an "Add note" / "Comments" toggle: never filled by the bot. */
  function isNoteBoxControl(el) {
    if (!el || !(el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && /^(text|search|)$/i.test(el.type || "")))) {
      return false;
    }
    if (ownFieldHints(el).some(isNoteBoxHint)) return true;
    // The toggle link / button right before the box (or its wrapper) reads "Add note".
    let node = el;
    for (let i = 0; i < 3 && node; i += 1) {
      const prev = node.previousElementSibling;
      if (prev && /^(A|BUTTON|SPAN|LABEL|DIV)$/i.test(prev.tagName) && isNoteBoxHint(prev.textContent || "")) return true;
      node = node.parentElement;
      if (node && node.querySelectorAll("input, textarea, select").length > 1) break;
    }
    return false;
  }

  /** Address Line 2 / apartment / suite box (own hints only). */
  function isAddressLineTwoControl(el) {
    return ownFieldHints(el).some(addressLineTwoHint);
  }

  async function autofillApplication(
    applicantInfo = {},
    uploadFiles = {},
    credentials = {},
    history = {}
  ) {
    suppressLearn();
    if (applicantInfo && typeof applicantInfo === "object") lastEeoApplicantInfo = applicantInfo;
    const filled = [];
    const wd = isWorkdayPage() ? detectWorkdayWizardState() : null;
    // Only run experience/education fillers on pages that actually have them.
    // Short Workday flows (My Info → Questions → Review) must not hunt for Add Job.
    const shouldFillHistory =
      !wd ||
      wd.isExperience ||
      wd.isEducation ||
      looksLikeHistoryForm();
    const historyFilled = shouldFillHistory
      ? await fillHistorySections(history.workHistory, history.educationHistory)
      : [];
    for (const row of historyFilled) filled.push(row);

    const controls = collectFillableControls();
    // A picked address suggestion already set City / County / State / ZIP (ZIP+4, the State
    // dropdown's own value); refilling them would undo the pick's values.
    let addressPicked = false;
    let addressLine1El = null;

    for (const el of controls) {
      if (isHistoryFilled(el)) continue;
      const label = labelTextForControl(el);
      const key = matchApplicantKeyFromControl(el);
      if (!key) continue;
      // The person's own address / phone / salary never go into an employer or school block.
      if (HISTORY_BLOCK_SKIP_KEYS.has(key) && isInsideFilledHistoryBlock(el)) continue;
      if (addressPicked && ADDRESS_PICK_FILLED_KEYS.has(key)) continue;
      if (standardChoiceDefaultBlocked(el, key, applicantInfo)) continue;
      // "Add note" boxes under a question stay empty (Gusto typed "yes" in both, 2026-12-04).
      if (isNoteBoxControl(el)) continue;
      // Address Line 2 never gets the street (Oracle / Deloitte copied Line 1 into it).
      if (key === "addressLine1" && isAddressLineTwoControl(el)) continue;
      const value = resolveApplicantValue(applicantInfo, key);
      if (!value) continue;
      if (key === "addressLine2" && sameStreetText(value, resolveApplicantValue(applicantInfo, "addressLine1"))) continue;
      if (await fillControl(el, value, key)) {
        filled.push({ key, label });
        if (key === "addressLine1") {
          addressLine1El = el;
          addressPicked = await pickAddressSuggestion(el, value, applicantInfo);
        }
        if (key === "earliestStartDate") retypeWithKeyEventsOnPaylocity(el, value);
      }
    }

    const choicePass = await fillRemainingChoiceControls(applicantInfo);
    for (const row of choicePass.filled || []) filled.push(row);
    for (const row of tickRequiredDataConsent(applicantInfo)) filled.push(row);

    for (const row of applyUkgFieldFixups(applicantInfo)) filled.push(row);
    for (const row of await fillGreenhousePhoneCountry(applicantInfo)) filled.push(row);

    // Fill saved login/sign-up credentials when this page has a Create Login section.
    const creds = {
      email: String(credentials.email || applicantInfo.email || "").trim(),
      username: String(credentials.username || "").trim(),
      password: String(credentials.password || "")
    };
    const credResult = fillLoginCredentials(creds);
    if ((isWorkdayPage() || isEmployerAtsAuthPage()) && credResult.filledCount > 0) {
      const authSubmit = pickAuthSubmitControl();
      if (authSubmit) {
        scrollElIntoView(authSubmit);
        safeClick(authSubmit);
        await sleep(1600);
      }
    }

    // Review pages rarely need uploads; skip file UI hunting there.
    const uploadResult =
      wd?.isReview && !collectFileInputs().length && !findUploadCards().length
        ? { uploadedCount: 0, uploaded: [], skipped: [] }
        : await uploadApplicationFiles(uploadFiles);
    if (uploadResult.uploadedCount > 0) {
      for (const row of await reassertContactFieldsAfterUpload(applicantInfo)) filled.push(row);
      // Paylocity's resume parse resets an address that was not picked from the list; pick again.
      const street = resolveApplicantValue(applicantInfo, "addressLine1");
      const line1 =
        addressLine1El?.isConnected ? addressLine1El : document.getElementById("public-site-address-address-1");
      if (street && line1 && /(^|\.)paylocity\.com$/i.test(location.hostname)) {
        // The parse lands a few seconds after the upload call returns: wait up to ~10 s for it
        // to blank Address Line 1 / ZIP (a resume without the street does that), then pick again.
        const zipEl = document.getElementById("public-site-address-zip");
        let cleared = false;
        for (let waited = 0; waited <= 10000; waited += 500) {
          const cur = line1.isConnected ? line1 : document.getElementById("public-site-address-address-1");
          if (!cur) break;
          if (!String(cur.value || "").trim() || (zipEl?.isConnected && !String(zipEl.value || "").trim())) {
            cleared = true;
            break;
          }
          await sleep(500);
        }
        const target = line1.isConnected ? line1 : document.getElementById("public-site-address-address-1");
        if (cleared && target && (await pickAddressSuggestion(target, street, applicantInfo))) {
          filled.push({ key: "addressLine1", label: labelTextForControl(line1), repickedAfterUpload: true });
        }
      }
    }
    const unmatchedQuestions = collectUnmatchedQuestions(applicantInfo);
    const unmatchedChoiceQuestions = await collectUnmatchedChoiceQuestions();

    const toastParts = [`Filled ${filled.length} field${filled.length === 1 ? "" : "s"}`];
    if (uploadResult.uploadedCount) {
      toastParts.push(`uploaded ${uploadResult.uploadedCount} file${uploadResult.uploadedCount === 1 ? "" : "s"}`);
    }
    const unmatchedCount = unmatchedQuestions.length + unmatchedChoiceQuestions.length;
    if (unmatchedCount) toastParts.push(`${unmatchedCount} need Q&A bank / OpenAI`);
    showAutofillToast(toastParts.join(" · "), {
      variant: unmatchedCount ? "warn" : "ok"
    });

    return {
      ok: true,
      filledCount: filled.length,
      fillableCount: controls.length,
      filled,
      credentialFilledCount: credResult.filledCount,
      credentialFilled: credResult.filled,
      uploadedCount: uploadResult.uploadedCount,
      uploaded: uploadResult.uploaded,
      uploadSkipped: uploadResult.skipped,
      unmatchedQuestions,
      unmatchedChoiceQuestions,
      workdayWizard: wd
    };
  }

  function collectApplyUrlCandidates() {
    const applyUrls = [];
    const seen = new Set();

    const applyRe =
      /\bapply\b|\bstart application\b|\bbegin application\b|\bcontinue\b|\bget started\b|\bsubmit\b|\bnext\b/i;

    function pushUrl(href) {
      const url = String(href || "").trim();
      if (!url) return;
      if (!/^https?:\/\//i.test(url)) return;
      if (seen.has(url)) return;
      seen.add(url);
      applyUrls.push(url);
    }

    const diceId = String(location.href || "").match(
      /dice\.com\/(?:job-detail|job-applications)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
    );
    if (diceId && !/\/job-applications\//i.test(location.href || "")) {
      pushUrl(`https://www.dice.com/job-applications/${diceId[1]}/wizard`);
    }

    for (const a of queryAllDeep("a[href]")) {
      try {
        const text = String(a.textContent || a.getAttribute("aria-label") || "").trim();
        if (applyRe.test(text)) pushUrl(a.href);
        // Jobgether: also collect off-site APPLY hrefs even when label is just an icon.
        if (
          isJobgetherPage() &&
          a.href &&
          !isSameSiteApplyUrl(a.href, "jobgether") &&
          isKnownAtsLinkHost(new URL(a.href, location.href).hostname)
        ) {
          pushUrl(a.href);
        }
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* ignore */
      }
      if (applyUrls.length >= 8) break;
    }

    // Prefer employer ATS URLs when starting from Jobgether.
    if (isJobgetherPage() && applyUrls.length > 1) {
      applyUrls.sort((a, b) => {
        const score = (u) => {
          try {
            return isKnownAtsLinkHost(new URL(u).hostname) ? 0 : 1;
          } catch {
            return 2;
          }
        };
        return score(a) - score(b);
      });
    }

    if (applyUrls.length < 5) {
      for (const el of document.querySelectorAll("button[formaction], input[type='submit'][formaction]")) {
        try {
          const href = el.getAttribute("formaction");
          if (href) pushUrl(href);
        } catch (err) {
          globalThis.__bbSwallow?.(err);
          /* ignore */
        }
        if (applyUrls.length >= 5) break;
      }
    }

    if (applyUrls.length < 5) {
      for (const btn of document.querySelectorAll("button, input[type='button']")) {
        try {
          const text = String(btn.textContent || btn.getAttribute("aria-label") || "").trim();
          if (!applyRe.test(text)) continue;
          const href = btn.getAttribute("data-href") || btn.getAttribute("data-url") || "";
          if (href) pushUrl(href);
        } catch (err) {
          globalThis.__bbSwallow?.(err);
          /* ignore */
        }
        if (applyUrls.length >= 5) break;
      }
    }

    return applyUrls;
  }

  function isIndeedPage(url = location.href) {
    try {
      return /(^|\.)indeed\.com$/i.test(new URL(String(url || location.href)).hostname);
    } catch {
      return false;
    }
  }

  function isDicePage(url = location.href) {
    try {
      return /(^|\.)dice\.com$/i.test(new URL(String(url || location.href)).hostname);
    } catch {
      return false;
    }
  }

  function isWorkdayPage(url = location.href) {
    try {
      const host = new URL(String(url || location.href)).hostname.toLowerCase();
      return /(^|\.)myworkdayjobs\.com$/.test(host) || /(^|\.)workdayjobs\.com$/.test(host);
    } catch {
      return false;
    }
  }

  /**
   * Employer ATS sign-in / sign-up page (not Workday, which has its own path) with a
   * visible password field. Host list lives in content/ats-auth-hosts.js (Q35).
   */
  const AUTH_SUBMIT_RE = /^(create account|create an account|sign in|log in|register|continue)$/i;

  /** Texts a control may be known by (Auth0's submit is `<button value="default">Continue</button>`,
   *  so elActionText alone returns "default"). */
  function authControlTexts(el) {
    return [elActionText(el), cleanLabelText(el.innerText || ""), cleanLabelText(el.value || "")]
      .map((t) => String(t || "").trim())
      .filter(Boolean);
  }

  function isAuthSubmitCandidate(el) {
    if (!isElVisible(el) || !isElEnabled(el)) return false;
    const texts = authControlTexts(el);
    if (texts.some((t) => isSocialSignInLabel(t)) || isSocialSignInLabel(el.textContent || "")) return false;
    if (el.closest?.('form[data-provider], [data-provider], [class*="social" i]')) return false;
    return texts.some((t) => AUTH_SUBMIT_RE.test(t));
  }

  /**
   * Submit control for a login / sign-up form. Prefers the submit inside the form that holds
   * the password field, so a sign-up page's "Already have an account? Log in" link is never
   * clicked instead of "Continue" (UKG / Auth0, Guild Mortgage 2026-11-29). Then buttons, then links.
   */
  function pickAuthSubmitControl() {
    const pw = queryAllDeep('input[type="password"]').find((el) => isElVisible(el));
    const form = pw?.closest?.("form");
    if (form) {
      const inForm = Array.from(
        form.querySelectorAll("button, [role='button'], input[type='submit']")
      ).find(isAuthSubmitCandidate);
      if (inForm) return inForm;
    }
    const all = queryAllDeep("button, a, [role='button'], input[type='submit']").filter(isAuthSubmitCandidate);
    return all.find((el) => el.tagName !== "A") || all[0] || null;
  }

  function isEmployerAtsAuthPage(url = location.href) {
    try {
      const host = new URL(String(url || location.href)).hostname;
      if (isWorkdayPage(url)) return false;
      if (globalThis.BrightstarAtsAuthHosts?.isEmployerAtsAuthHost?.(host) !== true) return false;
      return Array.from(document.querySelectorAll('input[type="password"]')).some((el) => isFieldFillable(el));
    } catch {
      return false;
    }
  }

  function isGreenhousePage(url = location.href) {
    try {
      return /(^|\.)greenhouse\.io$/i.test(new URL(String(url || location.href)).hostname);
    } catch {
      return false;
    }
  }

  function isAshbyPage(url = location.href) {
    try {
      return /(^|\.)ashbyhq\.com$/i.test(new URL(String(url || location.href)).hostname);
    } catch {
      return false;
    }
  }

  function isLeverPage(url = location.href) {
    try {
      return /(^|\.)lever\.co$/i.test(new URL(String(url || location.href)).hostname);
    } catch {
      return false;
    }
  }

  function isJobgetherPage(url = location.href) {
    try {
      return /(^|\.)jobgether\.com$/i.test(new URL(String(url || location.href)).hostname);
    } catch {
      return false;
    }
  }

  /** Apply-link ranking only (not submit policy — that is ats/adapters.js isEmployerAtsHost). */
  function isKnownAtsLinkHost(hostname = "") {
    const host = String(hostname || "").toLowerCase();
    return (
      /(^|\.)myworkdayjobs\.com$/.test(host) ||
      /(^|\.)workdayjobs\.com$/.test(host) ||
      /(^|\.)greenhouse\.io$/.test(host) ||
      /(^|\.)lever\.co$/.test(host) ||
      /(^|\.)ashbyhq\.com$/.test(host) ||
      /(^|\.)icims\.com$/.test(host) ||
      /(^|\.)smartrecruiters\.com$/.test(host)
    );
  }

  /**
   * Workday wizards vary by employer: some are My Info → Review → Submit;
   * others add Experience, Questions, Voluntary Disclosures, Self Identify.
   * Detect whatever progress/heading is actually on screen — never assume a fixed path.
   */
  function detectWorkdayWizardState() {
    if (!isWorkdayPage()) return null;

    const STEP_NAME_RE =
      /\b(my information|personal information|contact information|my experience|work experience|experience|education|application questions|questions|voluntary disclosures?|self[- ]?identify|review|account information|create account|sign in)\b/i;

    const normalizeStep = (raw) => {
      const t = cleanLabelText(raw || "");
      if (!t || t.length > 90) return "";
      const m = t.match(STEP_NAME_RE);
      if (!m) return "";
      const key = m[1].toLowerCase();
      if (/create account|sign in|account information/.test(key)) return "Account";
      if (/my information|personal information|contact information/.test(key)) return "My Information";
      if (/my experience|work experience|^experience$/.test(key)) return "My Experience";
      if (/^education$/.test(key)) return "Education";
      if (/application questions|^questions$/.test(key)) return "Application Questions";
      if (/voluntary/.test(key)) return "Voluntary Disclosures";
      if (/self/.test(key)) return "Self Identify";
      if (/review/.test(key)) return "Review";
      return m[1];
    };

    const steps = [];
    const seen = new Set();
    const pushStep = (label) => {
      const n = normalizeStep(label);
      if (!n || seen.has(n)) return;
      seen.add(n);
      steps.push(n);
    };

    for (const el of queryAllDeep(
      [
        '[data-automation-id*="progress"]',
        '[data-automation-id*="Progress"]',
        '[data-automation-id*="wizard"]',
        '[data-automation-id*="step"]',
        '[aria-current="step"]',
        '[aria-current="page"]',
        'nav li',
        '[role="listitem"]',
        '[role="navigation"] button',
        '[role="navigation"] a'
      ].join(", ")
    )) {
      if (!isElVisible(el) && el.getAttribute?.("aria-current") == null) continue;
      pushStep(el.textContent || el.getAttribute?.("aria-label") || "");
    }

    const headingEl =
      document.querySelector('[data-automation-id="pageHeaderTitleText"]') ||
      document.querySelector('[data-automation-id*="pageHeader"]') ||
      document.querySelector("h1, h2, [role='heading']");
    const heading = cleanLabelText(headingEl?.textContent || "");
    const headingStep = normalizeStep(heading);

    let current = "";
    const currentEl = queryAllDeep('[aria-current="step"], [aria-current="page"]').find((el) =>
      STEP_NAME_RE.test(el.textContent || el.getAttribute?.("aria-label") || "")
    );
    if (currentEl) current = normalizeStep(currentEl.textContent || currentEl.getAttribute("aria-label"));
    if (!current && headingStep) current = headingStep;
    if (!current) {
      const path = String(location.pathname || "");
      if (/\/review/i.test(path)) current = "Review";
      else if (/\/experience/i.test(path)) current = "My Experience";
      else if (/\/education/i.test(path)) current = "Education";
      else if (/\/questions?/i.test(path)) current = "Application Questions";
      else if (/\/voluntary/i.test(path)) current = "Voluntary Disclosures";
      else if (/\/self.?ident/i.test(path)) current = "Self Identify";
      else if (/\/(myInfo|my.?information|personal)/i.test(path)) current = "My Information";
    }
    if (headingStep && !seen.has(headingStep)) pushStep(headingStep);
    if (current && !seen.has(current)) pushStep(current);

    const isReview =
      current === "Review" ||
      /review/i.test(heading) ||
      /\/review(?:\/|$|\?)/i.test(location.pathname);
    const isAuth =
      current === "Account" ||
      /create account|sign in|log in|register/i.test(heading) ||
      (Boolean(
        document.querySelector(
          'input[type="password"], [data-automation-id*="password"], [name*="password" i]'
        )
      ) &&
        /create account|sign in|log in|register|account/i.test(
          document.body?.innerText?.slice(0, 2000) || ""
        ));
    const isExperience = current === "My Experience" || /experience/i.test(current || "");
    const isEducation = current === "Education";
    const isMyInfo = current === "My Information";

    const engine = globalThis.BrightstarWorkdayEngine;
    let engineDetection = null;
    if (engine?.classifyPageFromText) {
      engineDetection = engine.classifyPageFromText({
        url: location.href,
        heading,
        bodyText: (document.body?.innerText || "").slice(0, 2500),
        progressLabels: steps
      });
    }

    return {
      current: current || headingStep || "",
      heading,
      steps,
      stepCount: steps.length || (current ? 1 : 0),
      isReview,
      isAuth,
      isExperience,
      isEducation,
      isMyInfo,
      // Short flows often jump to Review after My Information / Questions only.
      isSimpleFlow: steps.length > 0 && steps.length <= 4,
      enginePageType: engineDetection?.pageType || null,
      engineState: engineDetection?.applicationState || null,
      engineConfidence: engineDetection?.confidence ?? null
    };
  }

  function applyPageSite(url = location.href) {
    if (isIndeedPage(url)) return "indeed";
    if (isDicePage(url)) return "dice";
    if (isWorkdayPage(url)) return "workday";
    if (isGreenhousePage(url)) return "greenhouse";
    if (isAshbyPage(url)) return "ashby";
    if (isLeverPage(url)) return "lever";
    if (isJobgetherPage(url)) return "jobgether";
    return "generic";
  }

  function isSameSiteApplyUrl(url, site = "") {
    try {
      const target = new URL(String(url || ""), location.href);
      if (!/^https?:$/i.test(target.protocol)) return false;
      if (site === "indeed") return /(^|\.)indeed\.com$/i.test(target.hostname);
      if (site === "dice") return /(^|\.)dice\.com$/i.test(target.hostname);
      if (site === "jobgether") return /(^|\.)jobgether\.com$/i.test(target.hostname);
      if (site === "workday") {
        return (
          /(^|\.)myworkdayjobs\.com$/i.test(target.hostname) ||
          /(^|\.)workdayjobs\.com$/i.test(target.hostname)
        );
      }
      if (site === "greenhouse") return /(^|\.)greenhouse\.io$/i.test(target.hostname);
      if (site === "ashby") return /(^|\.)ashbyhq\.com$/i.test(target.hostname);
      if (site === "lever") return /(^|\.)lever\.co$/i.test(target.hostname);
      return target.origin === location.origin;
    } catch {
      return false;
    }
  }

  function detectPageBlocker() {
    const href = String(location.href || "");
    // Cloudflare / bot-protection interstitial (Indeed viewjob "Just a moment...", 2026-12-04): its
    // Turnstile sits in a closed shadow root and its hidden token input made the page look like a
    // form, so the row was "filled" and finished. Pause before any autofill.
    const botWall = botProtectionPageReason({
      title: document.title || "",
      text: document.body?.innerText || ""
    });
    if (botWall) return botWall;
    // Workday create-account / sign-in is handled by credential autofill — do not
    // treat login forms as blockers. Only pause on a real visible CAPTCHA challenge.
    if (isWorkdayPage()) {
      if (hasActiveCaptchaChallenge()) {
        return "A CAPTCHA is on the page. Solve it, then retry.";
      }
      const eng = globalThis.BrightstarWorkdayEngine;
      const sample = (document.body?.innerText || "").slice(0, 4000);
      if (eng?.isSecurityChallengeText?.(sample) && /captcha|robot|verify you are human/i.test(sample)) {
        return "A security challenge is on the page. Complete it, then retry.";
      }
      if (eng?.isSecurityChallengeText?.(sample) && /\bmfa\b|two[- ]factor|verification email|enter (the )?code/i.test(sample)) {
        return "MFA or email verification is required. Complete it in this tab, then retry.";
      }
      return "";
    }
    // Employer ATS sign-in / sign-up (UKG, iCIMS, Taleo, …): credential autofill handles it
    // (Q35, 2026-11-18). Job boards / aggregators keep the sign-in blocker.
    if (isEmployerAtsAuthPage()) {
      if (hasActiveCaptchaChallenge()) {
        return "A CAPTCHA is on the page. Solve it, then retry.";
      }
      const sample = (document.body?.innerText || "").slice(0, 4000);
      if (/\bmfa\b|two[- ]factor|verification code|enter (the )?code|check your email|verify your email/i.test(sample)) {
        return "MFA or email verification is required. Complete it in this tab, then retry.";
      }
      return "";
    }
    // Only a *visible* sign-in control counts: Dice's apply wizard keeps a hidden
    // (display:none) login modal in the DOM while the user is signed in (2026-11-18).
    const loginForm = Array.from(
      document.querySelectorAll(
        'input[type="password"], form[action*="login" i], form[action*="signin" i], [data-testid*="login" i] input'
      )
    ).find((el) => isElVisible(el));
    if (loginForm || (isIndeedPage() && /\/account\/login|\/auth|\/m\/basecamp/i.test(href))) {
      return "A sign-in form is on the page. Log in, then retry.";
    }
    // Greenhouse / Ashby / etc. often embed invisible reCAPTCHA + the corner badge.
    // Only pause when a real interactive challenge is visible.
    if (hasActiveCaptchaChallenge()) {
      return "A CAPTCHA is on the page. Solve it, then retry.";
    }
    return "";
  }

  // @pure-begin bot-protection (tests/autofill-bot-protection.test.js runs this block alone)
  /**
   * Bot-protection / block page (Cloudflare "Just a moment...", "Additional Verification
   * Required", "Sorry, you have been blocked"), else "". A title of its own counts; body phrases
   * count only on a short page, so a job description that mentions "verify you are human" does
   * not. Detection only — nothing here answers or skips the challenge.
   * @param {{ title?: string, text?: string }} page
   */
  function botProtectionPageReason(page = {}) {
    const title = String(page.title || "").replace(/\s+/g, " ").trim();
    const text = String(page.text || "").replace(/\s+/g, " ").trim();
    const REASON = "CAPTCHA / bot protection: the site shows a bot-check page";
    const TITLE_RE =
      /^(?:just a moment|attention required!?(?: \| cloudflare)?|additional verification required|access denied|please verify you are (?:a )?human|security check|one more step|are you a robot\??)\b|\| cloudflare$/i;
    if (TITLE_RE.test(title)) return `${REASON} ("${title.slice(0, 60)}"). Solve it in this tab, then retry.`;
    const BODY_RE =
      /\b(?:verify(?:ing)? (?:that )?you are (?:a )?human|additional verification required|you have been blocked|checking (?:if the site connection is secure|your browser)|needs to review the security of your connection|enable javascript and cookies to continue|performance (?:&|and) security by cloudflare|press (?:&|and) hold to confirm)\b/i;
    const m = BODY_RE.exec(text);
    if (m && text.length <= 1500) return `${REASON} ("${m[0]}"). Solve it in this tab, then retry.`;
    return "";
  }
  // @pure-end bot-protection

  // @pure-begin captcha-widget (tests/autofill-captcha-widget.test.js runs this block alone)
  /**
   * An invisible reCAPTCHA (v2 invisible, v3, Enterprise) shows only its badge: there is nothing
   * to solve, so it is not a CAPTCHA blocker. The ADP Workforce Now guest step paused on the
   * badge alone (2026-12-01). A checkbox widget or an open challenge frame still is one.
   * Detection only — nothing here answers, hides or skips a challenge.
   * @param {{ tag?: string, dataSize?: string, hasBadge?: boolean, pageHasBadge?: boolean,
   *   frameCount?: number, otherVendor?: boolean,
   *   anchors?: Array<{ src?: string, inBadge?: boolean }> }} widget what the widget host holds
   */
  function isInvisibleCaptchaWidget(widget = {}) {
    if (String(widget.dataSize || "").trim().toLowerCase() === "invisible") return true;
    // Bound to a control: <button class="g-recaptcha" data-sitekey data-callback>.
    if (/^(button|input|a)$/i.test(String(widget.tag || ""))) return true;
    const anchors = widget.anchors || [];
    const badgeOnly = (a) => Boolean(a?.inBadge) || /[?&]size=invisible(&|$)/i.test(String(a?.src || ""));
    if (anchors.length) return anchors.every(badgeOnly);
    if (widget.hasBadge) return true;
    // Nothing rendered in the host while the page shows the reCAPTCHA badge: a score-based key.
    return Boolean(widget.pageHasBadge) && !widget.frameCount && !widget.otherVendor;
  }
  // @pure-end captcha-widget

  /**
   * True only for an interactive CAPTCHA the user must solve — not the Google
   * privacy badge or invisible reCAPTCHA tokens Greenhouse embeds by default.
   */
  function hasActiveCaptchaChallenge() {
    // Explicit challenge iframes (image picker / puzzle) that are actually shown.
    for (const iframe of queryAllDeep(
      'iframe[src*="recaptcha"][src*="bframe"], iframe[src*="hcaptcha.com"][src*="challenge"], iframe[src*="challenges.cloudflare.com"], iframe[title*="challenge" i]'
    )) {
      if (!isElVisible(iframe)) continue;
      const w = iframe.offsetWidth || 0;
      const h = iframe.offsetHeight || 0;
      if (w >= 120 && h >= 80) return true;
    }

    // Visible "I'm not a robot" checkbox widget (not the tiny corner badge).
    for (const host of queryAllDeep(
      '.g-recaptcha, #g-recaptcha, [data-sitekey], .h-captcha, .cf-turnstile'
    )) {
      if (!isElVisible(host)) continue;
      if (host.classList?.contains("grecaptcha-badge")) continue;
      if (host.closest?.(".grecaptcha-badge")) continue;
      // Invisible widget: only the badge (inline badges are 256×60, so size alone is no proof).
      const anchorFrames = [...(host.querySelectorAll?.('iframe[src*="anchor"]') || [])];
      const inBadge = (frame) => Boolean(frame.closest?.(".grecaptcha-badge"));
      if (
        isInvisibleCaptchaWidget({
          tag: host.tagName,
          dataSize: host.getAttribute?.("data-size") || "",
          hasBadge: Boolean(host.querySelector?.(".grecaptcha-badge")),
          pageHasBadge: Boolean(document.querySelector(".grecaptcha-badge")),
          frameCount: host.querySelectorAll?.("iframe").length || 0,
          otherVendor: Boolean(host.matches?.(".h-captcha, .cf-turnstile")),
          anchors: anchorFrames.map((frame) => ({ src: frame.getAttribute("src") || "", inBadge: inBadge(frame) }))
        })
      ) {
        continue;
      }
      // Invisible widgets are 0×0 or tiny; checkbox is ~300×70+.
      const w = host.offsetWidth || 0;
      const h = host.offsetHeight || 0;
      if (w >= 100 && h >= 40) return true;
      const anchor = anchorFrames.find((frame) => !inBadge(frame));
      if (anchor && isElVisible(anchor) && (anchor.offsetWidth || 0) >= 100) return true;
    }

    // Challenge overlay / modal copy.
    const bodyText = cleanLabelText(document.body?.innerText || "").slice(0, 4000);
    if (
      /\b(select all (?:images|squares)|i'?m not a robot|verify you are human|complete the captcha)\b/i.test(
        bodyText
      )
    ) {
      // Only if a sizable captcha frame/widget is also present — avoid JD copy false hits.
      // The badge's own frame (256×60) is not a challenge.
      const frame = [
        ...document.querySelectorAll('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"]')
      ].find((f) => !f.closest(".grecaptcha-badge") && isElVisible(f) && (f.offsetWidth || 0) >= 100);
      if (frame) return true;
    }

    return false;
  }

  function requiredControlIsEmpty(el) {
    if (!el || el.disabled || !isElVisible(el)) return false;
    const type = String(el.type || "").toLowerCase();
    if (type === "checkbox" || type === "radio") {
      const name = el.name;
      if (name) {
        const group = queryAllDeep(`input[name="${CSS.escape(name)}"]`);
        return !group.some((item) => item.checked);
      }
      return !el.checked;
    }
    if (el.tagName?.toLowerCase() === "select") {
      const value = cleanLabelText(el.value || "");
      return !value || /^(select|choose|please select|--)$/i.test(value) || selectedOptionIsEmpty(el);
    }
    return !String(el.value || "").trim();
  }

  /**
   * An empty inner <input required> of a custom select whose wrapper already shows a choice
   * (Paylocity Country: the box shows "United States" while the input stays "" → input:invalid,
   * paused as "countryunited states", 2026-11-18). Not a real gap.
   */
  function isCustomSelectShowingChoice(el) {
    if (!el || String(el.tagName || "").toLowerCase() !== "input") return false;
    if (String(el.value || "").trim()) return false;
    const type = String(el.type || "text").toLowerCase();
    if (!["text", "search", "hidden", ""].includes(type)) return false;
    // react-select (Greenhouse "Location (City)", 2026-12-25): the input itself is the combobox and
    // the choice sits beside it, so closest() below would stop at the input and see nothing.
    const control = el.closest?.("[class*='select__control']");
    for (const node of control?.querySelectorAll?.("[class*='single-value'], [class*='multi-value__label']") || []) {
      if (customSelectChoiceText(node.textContent || "")) return true;
    }
    const wrapper =
      el.closest?.(
        "[role='combobox'], [aria-haspopup], [class*='select' i], [class*='dropdown' i], [class*='combobox' i]"
      ) || null;
    if (!wrapper || wrapper === document.body) return false;
    const sel = wrapper.querySelector?.("select");
    if (sel && sel !== el && !selectedOptionIsEmpty(sel) && String(sel.value || "").trim()) return true;
    for (const node of wrapper.querySelectorAll?.(
      "[class*='selected' i], [class*='value' i], [class*='single' i], [aria-selected='true']"
    ) || []) {
      if (node === el || node.contains?.(el)) continue;
      if (customSelectChoiceText(node.textContent || "")) return true;
    }
    return false;
  }

  /**
   * Field name for a gap message: the label or question, never the placeholder ("(555) 555-5555"
   * was reported as if it were the field, Ashby 12-04).
   */
  function gapLabelForControl(el) {
    const ph = el?.getAttribute?.("placeholder") || "";
    let label = cleanLabelText(labelTextForControl(el) || "");
    if (!label || valueEchoesPlaceholder(label, ph)) label = cleanLabelText(questionTextForAi(el) || "");
    return valueEchoesPlaceholder(label, ph) ? "" : label;
  }

  function detectValidationIssue() {
    const invalid = queryAllDeep(
      'input:invalid, textarea:invalid, select:invalid, [aria-invalid="true"]'
    ).find((el) => isElVisible(el) && !isCustomSelectShowingChoice(el));
    if (invalid) {
      const label = gapLabelForControl(invalid);
      return label
        ? `Required or invalid answer needs review: ${label.slice(0, 120)}`
        : "A required or invalid answer needs review.";
    }

    const required = collectFillableControls().find(
      (el) => isControlRequired(el) && requiredControlIsEmpty(el) && !isCustomSelectShowingChoice(el)
    );
    if (required) {
      const label = gapLabelForControl(required);
      return label
        ? `Required answer is missing: ${label.slice(0, 120)}`
        : "A required answer is missing.";
    }

    const error = queryAllDeep(
      [
        '[role="alert"]',
        '[aria-live="assertive"]',
        '[data-testid*="error" i]',
        '[data-automation-id*="error" i]',
        '[data-automation-id*="Error"]',
        '[class*="field-error" i]',
        '[class*="validation" i]',
        '[class*="errorMessage" i]',
        '.icl-Input-errorText',
        '.ia-Input-error'
      ].join(", ")
    ).find((el) => {
      if (!isElVisible(el)) return false;
      const text = cleanLabelText(el.textContent || "");
      return (
        text &&
        text.length <= 400 &&
        /required|invalid|select|enter|answer|missing|errors?\s+found|must have a value|does not match|postal code|zip/i.test(
          text
        )
      );
    });
    return error ? cleanLabelText(error.textContent).slice(0, 180) : "";
  }

    function inferFieldType(el) {
    const type = (el.type || "").toLowerCase();
    if (type === "file") return "file";
    if (el.tagName === "SELECT") return "select";
    if (type === "radio") return "radio";
    if (type === "checkbox") return "checkbox";
    if (isReactSelectInput(el) || looksLikeCombobox(el)) return "select";
    if (el.tagName === "TEXTAREA") return "textarea";
    if (type === "date" || type === "month") return "date";
    return "text";
  }

  function detectStepLabel() {
    const wd = isWorkdayPage() ? detectWorkdayWizardState() : null;
    if (wd?.current) return wd.current;
    const currentEl = queryAllDeep('[aria-current="step"], [aria-current="page"]').find((el) => {
      const t = cleanLabelText(el.textContent || el.getAttribute?.("aria-label") || "");
      return t && t.length <= 48;
    });
    if (currentEl) {
      return cleanLabelText(currentEl.textContent || currentEl.getAttribute("aria-label") || "").slice(
        0,
        60
      );
    }
    const heading = document.querySelector("h1, h2, [role='heading']");
    return cleanLabelText(heading?.textContent || "").slice(0, 60);
  }

  function matchExtraForScan(label, extras = {}, options = []) {
    const qNorm = normalize(label);
    if (!qNorm) return null;
    let best = null;
    for (const [key, value] of Object.entries(extras || {})) {
      const v = String(value || "").trim();
      if (!v) continue;
      const kNorm = normalize(key);
      if (!kNorm) continue;
      let score = 0;
      if (qNorm === kNorm) score = 1;
      else if (qNorm.includes(kNorm) || kNorm.includes(qNorm)) score = 0.86;
      else if (
        (kNorm === "citizenship" || kNorm === "citizen") &&
        /\bcitizen/.test(qNorm)
      ) {
        score = 0.92;
      } else continue;
      if (!best || score > best.score) best = { score, key };
    }
    if (!best || best.score < 0.78) return null;
    if (Array.isArray(options) && options.length) {
      const want = normalizeLoose(String(extras[best.key] || ""));
      const hit = options.some((opt) => {
        const o = normalizeLoose(opt);
        return (
          o === want ||
          o.includes(want) ||
          want.includes(o) ||
          (/\bcitizen/.test(want) && /\bcitizen/.test(o) && !/non citizen/.test(o))
        );
      });
      if (!hit && !options.some((opt) => normalize(opt).includes(qNorm))) return null;
    }
    return "extra";
  }

  /** Read the user's current answer from a control (for scrape → Q&A bank). */
  function readFilledAnswer(el) {
    if (!el) return "";
    const tag = el.tagName.toLowerCase();
    if (tag === "select") {
      const opt = el.options?.[el.selectedIndex];
      const t = cleanLabelText(opt?.textContent || opt?.value || "");
      return /^(select\.\.\.?|please select|choose|--)$/i.test(t) || selectedOptionIsEmpty(el) ? "" : t;
    }
    const type = (el.type || "text").toLowerCase();
    if (type === "checkbox") return el.checked ? "Yes" : "";
    if (type === "radio") {
      if (!el.checked) return "";
      return cleanLabelText(radioOptionLabel(el) || el.value);
    }
    const v = String(el.value ?? "").trim();
    // A value equal to the placeholder (masked phone widgets) is no answer (Ashby 12-04).
    return valueEchoesPlaceholder(v, el.getAttribute?.("placeholder")) ? "" : v;
  }

  /**
   * Dry-run inventory of fillable fields for the autofill panel (no values written).
   * @param {object} applicantInfo
   * @param {object} extras
   * @param {{ inventoryOnly?: boolean, hasCredentials?: boolean, credentials?: object }} [opts]
   */
  async function scanApplicationFields(applicantInfo = {}, extras = {}, opts = {}) {
    const inventoryOnly = opts.inventoryOnly !== false;
    const hasCredentials = Boolean(
      opts.hasCredentials ||
        String(opts.credentials?.password || "").trim() ||
        String(opts.credentials?.username || "").trim()
    );
    const probe = probeApplicationForm();
    if (!probe.isApplicationForm && !probe.hasFormFields) {
      return {
        ok: false,
        error: "No application form detected",
        isApplicationForm: false,
        fillableCount: probe.fillableCount || 0
      };
    }

    const fields = [];
    const seen = new Set();
    const seenLabelNorms = new Set();
    const seenRadioGroups = new Set();
    const seenCheckboxQuestions = new Set();

    const pushField = (row) => {
      if (!row) return;
      const label = sanitizeFieldLabel(row.label || "");
      if (!label || label.length < 2) return;
      if (isPageChromeLabel(label) || isPlaceholderFieldLabel(label) || isDomChromeQuestionLabel(label) || isInstructionalFieldLabel(label)) return;
      const next = { ...row, label: label.slice(0, 200) };
      const labelNorm = normalize(label);
      const key = `${labelNorm}|${next.type}|${next.id}`;
      if (seen.has(key)) return;
      // One row per question label — later sources must not re-list the same field.
      if (labelNorm && seenLabelNorms.has(labelNorm)) return;
      seen.add(key);
      if (labelNorm) seenLabelNorms.add(labelNorm);
      fields.push(next);
    };

    for (const el of collectFillableControls()) {
      if (isHistoryFilled(el) || isPageChromeControl(el)) continue;
      const type = (el.type || "").toLowerCase();
      if (type === "radio") {
        const groupKey = String(el.name || el.id || "").trim();
        if (groupKey) {
          if (seenRadioGroups.has(groupKey)) continue;
          seenRadioGroups.add(groupKey);
        }
      }

      const label = sanitizeFieldLabel(displayQuestionLabel(el) || labelTextForControl(el) || "");
      if (!label || label.length < 2) continue;
      if (isTrackingNoiseLabel(label) || isTrackingNoiseControl(el, label)) continue;
      if (isPlaceholderFieldLabel(label) || isDomChromeQuestionLabel(label) || isInstructionalFieldLabel(label)) continue;
      if (isBareChoiceOptionLabel(label) && (type === "radio" || type === "checkbox")) continue;

      // Multi-checkbox lists (agency DOC/DOD/…) share one parent question — emit once.
      if (type === "checkbox") {
        const qNorm = normalize(label);
        if (qNorm && seenCheckboxQuestions.has(qNorm)) continue;
        if (qNorm) seenCheckboxQuestions.add(qNorm);
      }

      const profileKey = matchApplicantKeyFromControl(el);
      const fieldType = inferFieldType(el);
      let currentValue = readControlCurrentValue(el);
      const hasValue =
        type === "radio"
          ? Boolean(
              el.name
                ? document.querySelector(
                    `input[type="radio"][name="${CSS.escape(el.name)}"]:checked`
                  )
                : el.checked
            )
          : type === "checkbox"
            ? Boolean(
                [...document.querySelectorAll('input[type="checkbox"]')].some((cb) => {
                  if (!cb.checked) return false;
                  const q = normalize(
                    sanitizeFieldLabel(displayQuestionLabel(cb) || labelTextForControl(cb) || "")
                  );
                  return q === normalize(label);
                })
              )
            : Boolean(currentValue);

      let options =
        fieldType === "select" || fieldType === "radio" ? collectControlOptions(el).slice(0, 24) : [];
      if (type === "checkbox") {
        const groupOpts = collectCheckboxGroupOptionLabels(normalize(label));
        if (groupOpts.length >= 2) options = groupOpts.slice(0, 40);
      }

      const required = isControlRequired(el) && !isConditionalFollowUpLabel(label);
      let matchSource = "unmatched";
      if (hasValue) {
        matchSource = "filled";
      } else if (isPasswordLikeControl(type, label)) {
        matchSource = hasCredentials ? "credential" : "optional";
      } else if (isConditionalFollowUpLabel(label) && type === "checkbox") {
        // "If Yes, select agency…" — leaving all unchecked is the normal answer.
        matchSource = "optional";
      } else if (profileKey) {
        const val = resolveApplicantValue(applicantInfo, profileKey);
        matchSource = val ? "profile" : classifyEmptyProfileKey(profileKey, { required });
      } else if (matchExtraForScan(label, extras, options)) {
        matchSource = "extra";
      }

      const idSeed =
        type === "checkbox" && options.length >= 2
          ? { name: normalize(label).slice(0, 80), id: "" }
          : el;

      pushField({
        id: stableQuestionId(label, fieldType, idSeed),
        label,
        type: fieldType,
        required: required && matchSource !== "optional",
        matchSource,
        profileKey: profileKey || null,
        currentValue: currentValue.slice(0, 100),
        options
      });
    }

    for (const group of collectChoiceChipGroups()) {
      if (group.kind === "start") continue;
      const label = sanitizeFieldLabel(group.question || "");
      if (!label || LEARN_SENSITIVE_RE.test(label)) continue;
      if (isTrackingNoiseLabel(label) || isBareChoiceOptionLabel(label)) continue;
      if (isPlaceholderFieldLabel(label) || isDomChromeQuestionLabel(label) || isInstructionalFieldLabel(label)) continue;
      const options = (group.labels || []).slice(0, 24);
      const profileKey = matchApplicantKey(normalize(label), normalize(label));

      if (group.selected) {
        if (profileKey) continue;
        let selectedValue = "";
        for (let i = 0; i < (group.buttons || []).length; i += 1) {
          const btn = group.buttons[i];
          if (isChoiceButtonSelected(btn) || btn.checked) {
            selectedValue = group.labels?.[i] || chipChoiceText(btn);
            break;
          }
        }
        if (!selectedValue) continue;
        pushField({
          id: stableQuestionId(label, "select", group.buttons?.[0], "rbc"),
          label,
          type: "select",
          required: true,
          matchSource: "filled",
          profileKey: null,
          currentValue: selectedValue.slice(0, 200),
          options
        });
        continue;
      }

      let matchSource = "unmatched";
      if (profileKey && resolveApplicantValue(applicantInfo, profileKey)) matchSource = "profile";
      else if (profileKey) matchSource = classifyEmptyProfileKey(profileKey, { required: true });
      else if (matchExtraForScan(label, extras, options)) matchSource = "extra";
      pushField({
        id: stableQuestionId(label, "select", group.buttons?.[0], "rbc"),
        label,
        type: "select",
        required: matchSource !== "optional",
        matchSource,
        profileKey: profileKey || null,
        currentValue: "",
        options
      });
    }

    for (const el of collectFileInputs()) {
      const label = sanitizeFieldLabel(labelTextForControl(el) || "Resume upload");
      pushField({
        id: stableQuestionId(label, "file", el),
        label,
        type: "file",
        required: isControlRequired(el),
        matchSource: "profile",
        profileKey: "resumeUpload",
        currentValue: "",
        options: []
      });
    }

    // Panel inventory: do not re-list via unmatched collectors (causes duplicates + menu opens).
    if (!inventoryOnly) {
      const unmatchedText = collectUnmatchedQuestions(applicantInfo);
      for (const q of unmatchedText) {
        pushField({
          id: q.id,
          label: q.label,
          type: q.fieldType || "text",
          required: true,
          matchSource: "unmatched",
          profileKey: null,
          currentValue: "",
          options: []
        });
      }

      const unmatchedChoice = await collectUnmatchedChoiceQuestions({ openMenus: true });
      for (const q of unmatchedChoice) {
        pushField({
          id: q.id,
          label: q.label,
          type: q.fieldType || "select",
          required: q.required !== false,
          matchSource: isConditionalFollowUpLabel(q.label) ? "optional" : "unmatched",
          profileKey: null,
          currentValue: "",
          options: (q.options || []).slice(0, 24)
        });
      }
    } else {
      // Still discover closed comboboxes without opening them.
      const unmatchedChoice = await collectUnmatchedChoiceQuestions({ openMenus: false });
      for (const q of unmatchedChoice) {
        pushField({
          id: q.id,
          label: q.label,
          type: q.fieldType || "select",
          required: q.required !== false,
          matchSource: isConditionalFollowUpLabel(q.label) ? "optional" : "unmatched",
          profileKey: null,
          currentValue: "",
          options: (q.options || []).slice(0, 24)
        });
      }
    }

    // Never click the page during inventory scans — that steals caret/focus from the user.
    if (!inventoryOnly) dismissOpenMenus();

    const snapshot = getApplyActionSnapshot();
    const actionButton = snapshot.action
      ? { type: snapshot.action.type, label: snapshot.action.text || snapshot.action.type }
      : null;

    return {
      ok: true,
      stepLabel: detectStepLabel(),
      fields: dedupeScanFields(fields),
      fillableCount: probe.fillableCount,
      isApplicationForm: probe.isApplicationForm,
      actionButton,
      validationReason: probe.validationReason || ""
    };
  }

  /**
   * Re-collect still-empty unmatched fields for a second bank/AI/inventory pass.
   */
  function isScanNoiseLabel(label) {
    const raw = cleanLabelText(String(label || "").replace(/✱/g, " "));
    if (!raw || raw.length < 8 || raw.length > 400) return true;
    if (/[{}<>]|https?:|javascript:|\.html\b|\.assign\s*\(|function\s*\(/i.test(raw)) return true;
    if (/([A-Za-z]{4,})\1/.test(raw.replace(/\s+/g, ""))) return true;
    if (/\b(select a conversation|olkerror|microsoft 365|cookie settings)\b/i.test(raw)) return true;
    if (isPageChromeLabel(raw)) return true;
    if (isJunkLearnLabel(raw) || isPlaceholderFieldLabel(raw) || isDomChromeQuestionLabel(raw) || isInstructionalFieldLabel(raw)) return true;
    if (isTrackingNoiseLabel(raw)) return true;
    return false;
  }

  function cleanScanOptions(options = []) {
    const out = [];
    const seen = new Set();
    for (const option of options) {
      const text = cleanLabelText(option);
      if (!text || text.length > 160) continue;
      if (/[{}<>]|https?:|\.html\b/.test(text)) continue;
      if (/^[\s.□☐☑\-]+$/.test(text)) continue;
      const key = normalize(text);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(text);
      if (out.length >= 8) break;
    }
    return out;
  }

  function questionLabelFromCard(block) {
    if (!block) return "";
    const labelEl =
      block.querySelector(".application-label .text") ||
      block.querySelector(".application-label") ||
      block.querySelector("legend");
    return cleanLabelText(String(labelEl?.innerText || labelEl?.textContent || "").replace(/✱/g, " "));
  }

  function pushScanQuestion(out, seen, { label, fieldType, options }) {
    const clean = cleanLabelText(String(label || "").replace(/✱/g, " "));
    const key = normalize(clean);
    if (!clean || !key || seen.has(key) || isScanNoiseLabel(clean)) return false;
    seen.add(key);
    out.push({
      label: clean.slice(0, 400),
      fieldType: fieldType || "text",
      options: cleanScanOptions(options)
    });
    return out.length >= 12;
  }

  function describeChoiceGroup(els) {
    const checks = els.filter((el) => el.type === "checkbox");
    const radios = els.filter((el) => el.type === "radio");
    const area = els.find((el) => el.tagName === "TEXTAREA");
    const select = els.find((el) => el.tagName === "SELECT");
    const text = els.find(
      (el) =>
        el.tagName === "INPUT" &&
        !["radio", "checkbox", "hidden", "file", "submit", "button"].includes((el.type || "").toLowerCase())
    );
    if (checks.length) {
      if (checks.some((el) => el.checked)) return null;
      return { fieldType: "checkbox", options: checks.map(optionLabelFromChoice) };
    }
    if (radios.length) {
      if (radios.some((el) => el.checked)) return null;
      return { fieldType: "radio", options: radios.map(optionLabelFromChoice) };
    }
    if (area) {
      if (String(area.value || "").trim()) return null;
      return { fieldType: "textarea", options: [] };
    }
    if (select) {
      if (!isChoiceControlEmpty(select)) return null;
      return { fieldType: "select", options: collectControlOptions(select) };
    }
    if (text) {
      if (String(text.value || "").trim()) return null;
      return { fieldType: "text", options: [] };
    }
    return null;
  }

  function workdayChoiceText(el) {
    const fromAria = cleanLabelText(el.getAttribute?.("aria-label") || el.getAttribute?.("title") || "");
    if (fromAria && fromAria.length <= 80 && !isPageChromeLabel(fromAria)) return fromAria;
    const input = el.matches?.("input") ? el : el.querySelector?.("input[type='radio'], input[type='checkbox']");
    if (input) {
      const option = optionLabelFromChoice(input);
      if (option) return option;
    }
    return textFromLabelElement(el);
  }

  function workdayChoiceSelected(el) {
    if (el.getAttribute?.("aria-checked") === "true" || el.getAttribute?.("aria-pressed") === "true") return true;
    if (el.checked) return true;
    const input = el.matches?.("input") ? el : el.querySelector?.("input");
    return Boolean(input?.checked);
  }

  function controlsOwnedByField(block, selector) {
    return [...block.querySelectorAll(selector)].filter((el) => {
      const owner = el.closest("[data-automation-id^='formField']");
      return !owner || owner === block;
    });
  }

  /** Workday My Information / apply steps: one question per formField, including Yes/No radios. */
  function collectWorkdayFormQuestions() {
    const blocks = [...document.querySelectorAll("[data-automation-id^='formField']")].filter(
      (block) => !block.querySelector("[data-automation-id^='formField']")
    );
    if (!blocks.length) return [];
    const out = [];
    const seen = new Set();
    for (const block of blocks) {
      if (block.closest("[data-brightstar-autofill-panel], header, nav")) continue;
      const labelEl = [...block.querySelectorAll("[data-automation-id='formLabel'], [data-automation-id*='formLabel'], label")].find(
        (el) => {
          const owner = el.closest("[data-automation-id^='formField']");
          return !owner || owner === block;
        }
      );
      const label = textFromLabelElement(labelEl) || questionLabelFromCard(block);
      const radios = controlsOwnedByField(block, "[data-automation-id='radioBtn'], input[type='radio'], [role='radio']");
      const checks = controlsOwnedByField(block, "[data-automation-id='checkbox'], input[type='checkbox'], [role='checkbox']");
      let fieldType = "";
      let options = [];
      if (radios.length) {
        if (radios.some(workdayChoiceSelected)) continue;
        fieldType = "radio";
        options = radios.map(workdayChoiceText);
      } else if (checks.length) {
        if (checks.some(workdayChoiceSelected)) continue;
        fieldType = "checkbox";
        options = checks.map(workdayChoiceText);
      } else if (/[?]/.test(label)) {
        const text = controlsOwnedByField(block, "textarea, input[type='text'], select")[0];
        if (text && String(text.value || "").trim() && text.tagName !== "SELECT") continue;
        if (text?.tagName === "SELECT" && !isChoiceControlEmpty(text)) continue;
        fieldType = text?.tagName === "SELECT" ? "select" : "text";
        options = text?.tagName === "SELECT" ? collectControlOptions(text) : [];
      } else {
        continue;
      }
      const done = pushScanQuestion(out, seen, { label, fieldType, options });
      if (done) break;
    }
    return out;
  }

  /** Lever custom cards: one question per cards[id][fieldN], including visually hidden inputs. */
  function collectLeverCardQuestions() {
    const groups = new Map();
    const nodes = document.querySelectorAll(
      'input[name^="cards["], textarea[name^="cards["], select[name^="cards["]'
    );
    for (const el of nodes) {
      const type = (el.type || "").toLowerCase();
      if (["hidden", "file", "submit", "button"].includes(type)) continue;
      const key = String(el.name || "").match(/^cards\[[^\]]+\]\[field\d+\]/)?.[0] || "";
      if (!key) continue;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(el);
    }
    const out = [];
    const seen = new Set();
    for (const els of groups.values()) {
      const block =
        els[0].closest(".custom-question, .application-question, fieldset") || els[0].parentElement;
      const described = describeChoiceGroup(els);
      if (!described) continue;
      const done = pushScanQuestion(out, seen, {
        label: questionLabelFromCard(block) || captureQuestionText(els[0]),
        fieldType: described.fieldType,
        options: described.options
      });
      if (done) break;
    }
    return out;
  }

  function collectStructuredCardQuestions() {
    const out = [];
    const seen = new Set();
    for (const block of document.querySelectorAll(".custom-question")) {
      if (block.closest("[data-brightstar-autofill-panel]")) continue;
      const controls = [
        ...block.querySelectorAll('input, textarea, select')
      ].filter((el) => !["hidden", "file", "submit", "button"].includes((el.type || "").toLowerCase()));
      const described = describeChoiceGroup(controls);
      if (!described) continue;
      const done = pushScanQuestion(out, seen, {
        label: questionLabelFromCard(block),
        fieldType: described.fieldType,
        options: described.options
      });
      if (done) break;
    }
    return out;
  }

  async function collectCustomQaQuestions(applicantInfo = {}) {
    if (document.querySelector("[data-automation-id^='formField']")) {
      return { ok: true, questions: collectWorkdayFormQuestions() };
    }
    const lever = collectLeverCardQuestions();
    if (lever.length) return { ok: true, questions: lever };
    const structured = collectStructuredCardQuestions();
    if (structured.length) return { ok: true, questions: structured };
    const payload = await collectUnmatchedFieldsPayload(applicantInfo, { openMenus: false });
    const rows = [
      ...(payload.unmatchedChoiceQuestions || []),
      ...(payload.unmatchedQuestions || [])
    ];
    const out = [];
    const seen = new Set();
    for (const row of rows) {
      const done = pushScanQuestion(out, seen, {
        label: row?.label,
        fieldType: row?.fieldType || "text",
        options: row?.options
      });
      if (done) break;
    }
    return { ok: true, questions: out };
  }

  async function collectUnmatchedFieldsPayload(applicantInfo = {}, { openMenus = true } = {}) {
    const unmatchedQuestions = collectUnmatchedQuestions(applicantInfo);
    const unmatchedChoiceQuestions = await collectUnmatchedChoiceQuestions({ openMenus });
    return {
      ok: true,
      fillableCount: collectFillableControls().length,
      unmatchedQuestions,
      unmatchedChoiceQuestions,
      validationReason: detectValidationIssue()
    };
  }

  // Phrases that mean the posting is gone (expired / filled / removed / 404).
  const JOB_GONE_RE = new RegExp(
    [
      "sorry[, ]*this job is no longer available",
      "no longer (available|accepting applications|active|open|exists)",
      "(job|position|posting|listing|role|opening|opportunity) (is |has been )?(no longer|not) (available|active|open)",
      "(position|role|job) (has been |is )?(filled|closed)",
      "(posting|job posting|application|applications|listing) (has |have )?(now )?(expired|closed|ended)",
      "we (are|'re) no longer accepting",
      "this (job|position|posting|listing) (has expired|is closed|was removed|has been removed|no longer exists)",
      "(job|page) not found",
      "this listing has been removed",
      "404 error|error 404",
      "couldn'?t find (this|that|the) (job|page|posting)",
      "the (job|position) you(?:'| a)?re looking for",
      "\\binactive job\\b",
      "\\bjob (is )?inactive\\b"
    ].join("|"),
    "i"
  );

  function unavailableTextSnippet() {
    const parts = [];
    const title = String(document.title || "");
    if (title) parts.push(title);
    const nodes = document.querySelectorAll(
      [
        "h1",
        "h2",
        "[role='heading']",
        "[role='alert']",
        ".error",
        "[class*='error']",
        "[class*='alert']",
        "[class*='Alert']",
        "[class*='banner']",
        "[class*='Banner']",
        "[class*='not-found']",
        "[class*='notFound']",
        "[class*='expired']",
        "[class*='unavailable']",
        "[class*='empty-state']",
        "[data-testid*='unavailable']",
        "[data-cy*='unavailable']"
      ].join(", ")
    );
    let count = 0;
    for (const el of nodes) {
      const t = cleanLabelText(el.textContent);
      if (t && t.length <= 400) parts.push(t);
      if (++count > 60) break;
    }
    // Dice inactive jobs put the message in a plain alert div — also scan body.
    const body = cleanLabelText(document.body?.innerText || document.body?.textContent || "");
    if (body) parts.push(body.slice(0, 6000));
    return parts.join("  ").slice(0, 8000);
  }

  // @pure-begin job-gone-url (tests/autofill-job-gone-url.test.js runs this block alone)
  /**
   * Closed postings that only say so in the URL: Workable redirects a dead job to the
   * company board with ?not_found=true (Hunt St via Jobgether, 2026-11-16); Greenhouse
   * redirects to the board with ?error=true.
   */
  function jobGoneFromUrl(href) {
    let u;
    try {
      u = new URL(String(href || ""));
    } catch {
      return false;
    }
    const q = u.searchParams;
    const on = (k) => /^(true|1)$/i.test(q.get(k) || "");
    if (on("not_found") || on("job_not_found") || on("notfound")) return true;
    if (/(^|\.)greenhouse\.io$/i.test(u.hostname) && on("error")) return true;
    // Himalayas sends a removed listing to the board root (/jobs), never a job page
    // (Humana #105, 2026-11-16: the bot "filled" the board and paused).
    if (/(^|\.)himalayas\.app$/i.test(u.hostname) && /^\/jobs\/?$/i.test(u.pathname)) return true;
    return false;
  }
  // @pure-end job-gone-url

  // @pure-begin indeed-smartapply (tests/autofill-indeed-smartapply.test.js runs this block alone)
  /**
   * Indeed page of ONE job — /viewjob, /m/viewjob or /job/<slug> (2026-12-02: the anchor was
   * missed there) — not the hosted smartapply form itself, and never a search, company or
   * account page (those show other jobs).
   */
  function isIndeedViewJobUrl(href) {
    let u;
    try {
      u = new URL(String(href || ""));
    } catch {
      return false;
    }
    if (!/^https?:$/i.test(u.protocol)) return false;
    if (!/(^|\.)indeed\.com$/i.test(u.hostname)) return false;
    if (/^(smartapply|apply|m\.apply|secure|employers)\./i.test(u.hostname)) return false;
    return /^\/(m\/)?viewjob\/?$/i.test(u.pathname) || /^\/job\/[^/]+\/?$/i.test(u.pathname);
  }

  /**
   * The viewjob "Apply with Indeed" control is a React Native Web <a href="https://smartapply.
   * indeed.com/…"> with no button role, so the action finder never sees it and hosted rows
   * paused "No Next/Submit button detected" (2026-11-29). Returns the first hosted smartapply
   * href, else "".
   */
  function pickIndeedSmartApplyHref(hrefs) {
    for (const raw of hrefs || []) {
      let u;
      try {
        u = new URL(String(raw || ""));
      } catch {
        continue;
      }
      if (u.protocol === "https:" && /^smartapply\.indeed\.com$/i.test(u.hostname)) {
        return u.toString();
      }
    }
    return "";
  }
  // @pure-end indeed-smartapply

  // @pure-begin form-opener (tests/autofill-form-opener.test.js runs this block alone)
  /**
   * Known job pages whose application form needs one fixed step to open; rows paused
   * "No application form found on this page" (2026-11-29). Narrow host rules only:
   * - Workable job page apply.workable.com/<co>/j/<code>/ → navigate to …/apply/
   * - Zoho Recruit (*.zohorecruit.*) → click "I'm interested"
   * - Himalayas listing (/companies/<co>/jobs/<slug>) → the Apply-now modal's
   *   "I'm ready to apply" link (himalayas.app/apply/<id>)
   * @returns {{kind: "navigate", url: string} | {kind: "zoho-interested"} | {kind: "himalayas-apply"} | null}
   */
  function knownFormOpener(href) {
    let u;
    try {
      u = new URL(String(href || ""));
    } catch {
      return null;
    }
    if (!/^https?:$/i.test(u.protocol)) return null;
    const host = u.hostname.toLowerCase();
    if (host === "apply.workable.com") {
      const m = /^\/([^/]+)\/j\/([A-Za-z0-9]+)\/?$/.exec(u.pathname);
      if (m) return { kind: "navigate", url: `${u.origin}/${m[1]}/j/${m[2]}/apply/` };
      return null;
    }
    // Indeed SmartApply preflight check (…/form/preflight-check, 2026-12-05): an info step with
    // "Continue to employer questions" and no fields — paused "No application form found".
    if (host === "smartapply.indeed.com" && /\/preflight(?:-check)?(?:[/-]|$)/i.test(u.pathname)) {
      return { kind: "indeed-preflight" };
    }
    if (/(^|\.)zohorecruit\.(com|eu|in|jp|ca|sa|com\.au|com\.cn)$/.test(host)) return { kind: "zoho-interested" };
    if (/(^|\.)himalayas\.app$/.test(host) && /^\/companies\/[^/]+\/jobs\/[^/]+\/?$/i.test(u.pathname)) {
      return { kind: "himalayas-apply" };
    }
    return null;
  }

  function isZohoInterestedText(text) {
    return /^\s*i\s*['’]?\s*a?m\s+interested\b/i.test(String(text || ""));
  }

  /** SmartApply preflight "Continue to employer questions" (also "Continue to questions" / "Continue"). */
  function isIndeedPreflightContinueText(text) {
    return /^\s*continue(?:\s+to\s+(?:the\s+)?(?:employer(?:['’]s)?\s+)?(?:questions|application))?\s*$/i.test(
      String(text || "")
    );
  }

  /** First himalayas.app/apply/<id> href, else "". */
  function pickHimalayasApplyHref(hrefs) {
    for (const raw of hrefs || []) {
      let u;
      try {
        u = new URL(String(raw || ""));
      } catch {
        continue;
      }
      if (
        /^https?:$/i.test(u.protocol) &&
        /(^|\.)himalayas\.app$/i.test(u.hostname) &&
        /^\/apply\/[^/]+/i.test(u.pathname)
      ) {
        return u.toString();
      }
    }
    return "";
  }

  /**
   * Signed out, Himalayas' "Apply now" is a link to its own sign-up / login page
   * (himalayas.app/signup/talent?redirect=…), not the application: the bot paused with
   * "Reached Submit (Apply now)" (2026-12-03). Such a control is never a Submit / entry step.
   */
  const HIMALAYAS_SIGNIN_REASON =
    "Himalayas Apply now needs a Himalayas sign-in — open the employer's site from the company page";
  function isHimalayasSignInHref(href) {
    let u;
    try {
      u = new URL(String(href || ""));
    } catch {
      return false;
    }
    if (!/^https?:$/i.test(u.protocol) || !/(^|\.)himalayas\.app$/i.test(u.hostname)) return false;
    return /^\/(?:sign-?up|sign-?in|log-?in|register|auth|join)(?:\/|$)/i.test(u.pathname);
  }
  // @pure-end form-opener

  // @pure-begin listing-apply-link (tests/listing-apply-link.test.js runs this block alone)
  const LISTING_APPLY_RE =
    /^(?:apply(?:\s+(?:now|here|online))?|apply\s+(?:for|to)\s+(?:this\s+|the\s+)?(?:job|position|role)|apply\s+(?:on|at)\s+(?:the\s+)?(?:company|employer)(?:['\u2019]?s)?\s+(?:web)?site)$/i;
  // Boards with their own flow in this file, and sites that never hold the employer's form.
  const LISTING_OWN_FLOW_RE = /(^|\.)(indeed\.[a-z.]+|jobgether\.com|himalayas\.app|dice\.com|linkedin\.com)$/i;
  const LISTING_NOT_EMPLOYER_RE =
    /(^|\.)(linkedin\.com|indeed\.[a-z.]+|facebook\.com|twitter\.com|x\.com|google\.com|aiapply\.co)$/i;
  const LISTING_ATS_RE =
    /(^|\.)(greenhouse\.io|ashbyhq\.com|lever\.co|myworkdayjobs\.com|workable\.com|applytojob\.com|icims\.com|smartrecruiters\.com|bamboohr\.com|jobvite\.com)$/i;
  /**
   * A job board page whose Apply is a plain link to the employer's site (Remote Rocketship, Jobspresso):
   * that address, else "". Rows stopped at "Reached Submit (Apply Now)" (2026-12-25). Two different
   * targets are ambiguous unless exactly one is a known ATS.
   * @param {string} pageHref
   * @param {{text: string, href: string}[]} links visible links of this job (not of other jobs)
   */
  function pickListingApplyUrl(pageHref, links) {
    const parse = (raw) => {
      try {
        const u = new URL(String(raw || ""));
        return /^https?:$/i.test(u.protocol) ? u : null;
      } catch {
        return null;
      }
    };
    const site = (host) => host.toLowerCase().split(".").slice(-2).join(".");
    const page = parse(pageHref);
    if (!page || LISTING_OWN_FLOW_RE.test(page.hostname) || LISTING_ATS_RE.test(page.hostname)) return "";
    const found = new Map();
    for (const link of links || []) {
      const text = String(link?.text || "").replace(/[^\w\s'\u2019]/g, " ").replace(/\s+/g, " ").trim();
      const u = LISTING_APPLY_RE.test(text) ? parse(link.href) : null;
      if (!u || site(u.hostname) === site(page.hostname) || LISTING_NOT_EMPLOYER_RE.test(u.hostname)) continue;
      found.set(u.origin + u.pathname, u);
    }
    const all = [...found.values()];
    const ats = all.filter((u) => LISTING_ATS_RE.test(u.hostname));
    const pick = all.length === 1 ? all[0] : ats.length === 1 ? ats[0] : null;
    return pick ? pick.toString() : "";
  }
  // @pure-end listing-apply-link

  // @pure-begin indeed-apply-entry (tests/autofill-indeed-smartapply.test.js runs this block on a stubbed page)
  /** Visible "Apply with Indeed" smartapply anchor on an Indeed job page, else null. */
  function findIndeedSmartApplyAnchor() {
    if (!isIndeedViewJobUrl(location.href)) return null;
    const anchors = queryAllDeep('a[href*="smartapply.indeed.com"]').filter((el) => isElVisible(el));
    for (const el of anchors) {
      const href = pickIndeedSmartApplyHref([el.href || el.getAttribute("href") || ""]);
      if (href) return { el, href };
    }
    return null;
  }

  /**
   * Open that anchor's smartapply href in this same tab: first step of clickEasyApplyEntry and
   * the runner message open_indeed_smartapply (SimplyHired Quick Apply landing on the Indeed
   * job page, #150, 2026-12-01). Clicks nothing else; no hosted anchor → clicked: false.
   */
  function openIndeedSmartApply() {
    const smartApply = findIndeedSmartApplyAnchor();
    if (!smartApply) return { ok: false, clicked: false };
    const text = elActionText(smartApply.el) || "Apply with Indeed";
    setTimeout(() => location.assign(smartApply.href), 150);
    return { ok: true, clicked: true, text, navigateUrl: smartApply.href };
  }
  // @pure-end indeed-apply-entry

  /** @returns {string} a short reason when the job is gone, else "" */
  function detectJobUnavailable() {
    if (jobGoneFromUrl(location.href)) return "inactive job";
    const match = unavailableTextSnippet().match(JOB_GONE_RE);
    if (match) {
      return "inactive job";
    }
    return "";
  }

  // @pure-begin already-applied (tests/autofill-already-applied.test.js runs this block alone)
  // Already applied (Dice / ATS) — distinct from inactive; do not mark as gone.
  const ALREADY_APPLIED_RE = new RegExp(
    [
      "you(?:'|’)?(?:ve| have) already applied",
      "already applied to (this|the) (job|position|role|posting|listing)",
      "you previously applied (to|for) (this|the) (job|position|role)",
      "we have your application on file",
      "application (is )?already on file",
      "you(?:'|’)?(?:ve| have) already submitted (an |your )?application",
      // Lever /already-received page (2026-11-29).
      "your application was already submitted",
      "we received your previous application",
      "application already received"
    ].join("|"),
    "i"
  );

  /** Lever sends a duplicate submit to /<company>/<id>/already-received. */
  function alreadyAppliedFromUrl(href) {
    let u;
    try {
      u = new URL(String(href || ""));
    } catch {
      return false;
    }
    return /(^|\.)lever\.co$/i.test(u.hostname) && /\/already-received\/?$/i.test(u.pathname);
  }
  // @pure-end already-applied

  /** @returns {string} short reason when the page says already applied, else "" */
  function detectAlreadyApplied() {
    if (alreadyAppliedFromUrl(location.href)) return "Application already received";
    // Prefer headings / alerts before the long body scan.
    const headings = queryAllDeep("h1, h2, [role='heading'], [role='alert']")
      .map((el) => cleanLabelText(el.textContent))
      .filter(Boolean);
    for (const t of headings) {
      const m = t.match(ALREADY_APPLIED_RE);
      if (m) return (m[0] || "You've already applied").slice(0, 160);
    }
    const match = unavailableTextSnippet().match(ALREADY_APPLIED_RE);
    if (match) return (match[0] || "You've already applied").slice(0, 160);
    return "";
  }

  // Dice confirmation after successful Easy Apply submit.
  const DICE_APPLY_SUCCESS_RE =
    /hooray!\s*your application is on its way|your application is on its way|find the job listing for this role in your\s+applied jobs/i;

  /**
   * @returns {{ ok: boolean, text?: string, alreadyApplied?: boolean }}
   */
  function detectDiceApplySuccess() {
    const already = detectAlreadyApplied();
    if (already) return { ok: true, text: already, alreadyApplied: true };

    const bodyText = cleanLabelText(document.body?.innerText || document.body?.textContent || "");
    if (isDiceSuccessUrl(location.href)) {
      const hit = bodyText.match(DICE_APPLY_SUCCESS_RE);
      return { ok: true, text: (hit?.[0] || "Your application is on its way").slice(0, 160) };
    }
    if (!bodyText) return { ok: false };
    const match = bodyText.match(DICE_APPLY_SUCCESS_RE);
    if (!match) return { ok: false };
    // Prefer heading text when present.
    const headings = queryAllDeep("h1, h2, [role='heading']")
      .map((el) => cleanLabelText(el.textContent))
      .filter(Boolean);
    const headingHit = headings.find((t) => DICE_APPLY_SUCCESS_RE.test(t));
    return {
      ok: true,
      text: (headingHit || match[0] || "Your application is on its way").slice(0, 160)
    };
  }

  const INDEED_APPLY_SUCCESS_RE =
    /\b(application submitted|your application (?:has been )?(?:submitted|sent)|application (?:has been )?(?:sent|received)|you(?:'|’)ve applied|successfully applied)\b/i;

  /**
   * Indeed can confirm inline in the apply modal or navigate to a post-apply page.
   * Keep this detector separate from Dice so generic page copy cannot mark a job submitted.
   */
  function detectIndeedApplySuccess() {
    if (!isIndeedPage()) return { ok: false };
    const href = String(location.href || "");
    const successUrl = /\/apply\/(?:complete|success|submitted)|applicationSubmitted/i.test(href);
    const candidates = queryAllDeep(
      [
        '[data-testid*="success" i]',
        '[data-testid*="confirmation" i]',
        '[class*="application-success" i]',
        '[class*="confirmation" i]',
        '[role="status"]',
        '[role="alert"]',
        "h1",
        "h2",
        '[role="heading"]'
      ].join(", ")
    )
      .map((el) => cleanLabelText(el.textContent || ""))
      .filter((text) => text && text.length <= 500);
    const hit = candidates.find((text) => INDEED_APPLY_SUCCESS_RE.test(text));
    if (!successUrl && !hit) return { ok: false };
    return {
      ok: true,
      text: (hit || "Application submitted").slice(0, 160)
    };
  }

  const WORKDAY_APPLY_SUCCESS_RE =
    /\b(application\s+(?:has\s+been\s+)?(?:submitted|received|sent)|thank you for (?:applying|your application)|you(?:'|’)ve successfully applied|successfully submitted your application)\b/i;

  function detectWorkdayApplySuccess() {
    if (!isWorkdayPage()) return { ok: false };
    const href = String(location.href || "");
    const successUrl = /\/apply\/(?:complete|submitted|success)|applicationSubmitted|\/submitted/i.test(href);
    const bodyText = cleanLabelText(document.body?.innerText || document.body?.textContent || "");
    const headings = queryAllDeep("h1, h2, [role='heading']")
      .map((el) => cleanLabelText(el.textContent))
      .filter(Boolean);
    const headingHit = headings.find((t) => WORKDAY_APPLY_SUCCESS_RE.test(t));
    const bodyHit = bodyText ? bodyText.match(WORKDAY_APPLY_SUCCESS_RE) : null;
    if (!successUrl && !headingHit && !bodyHit) return { ok: false };
    return {
      ok: true,
      text: (headingHit || (bodyHit && bodyHit[0]) || "Application submitted").slice(0, 160)
    };
  }

  const GREENHOUSE_APPLY_SUCCESS_RE =
    /\b(you(?:'|’)re in the race|your application has been received|application has been received|thank you for applying|successfully submitted|application (?:was |has been )?submitted)\b/i;

  function detectGreenhouseApplySuccess() {
    if (!isGreenhousePage()) return { ok: false };
    const bodyText = cleanLabelText(document.body?.innerText || document.body?.textContent || "");
    const headings = queryAllDeep("h1, h2, [role='heading']")
      .map((el) => cleanLabelText(el.textContent))
      .filter(Boolean);
    const headingHit = headings.find((t) => GREENHOUSE_APPLY_SUCCESS_RE.test(t));
    const bodyHit = bodyText ? bodyText.match(GREENHOUSE_APPLY_SUCCESS_RE) : null;
    const myGh = /mygreenhouse|track your application/i.test(bodyText);
    if (!headingHit && !bodyHit && !myGh) return { ok: false };
    // OTP page also mentions application — require success cues, not security-code UI.
    if (detectGreenhouseEmailVerification().ok) return { ok: false };
    return {
      ok: true,
      text: (headingHit || (bodyHit && bodyHit[0]) || "Your application has been received").slice(0, 160)
    };
  }

  // @pure-begin apply-success-cues (tests/autofill-apply-success.test.js runs this block alone)
  // Ashby #129 / #145 (2026-11-29): "Your application was successfully submitted".
  const ASHBY_APPLY_SUCCESS_RE =
    /\b(thanks for applying|thank you for (?:applying|your application)|application (?:has been |was )?(?:successfully )?submitted|successfully submitted|we(?:'|’)ve received your application|your application has been received)\b/i;

  /** Dice Easy Apply lands on `/job-detail/<id>/wizard/success` after a real submit. */
  function isDiceSuccessUrl(href) {
    return /\/wizard\/success(?:[/?#]|$)/i.test(String(href || ""));
  }
  // @pure-end apply-success-cues

  function detectAshbyApplySuccess() {
    if (!isAshbyPage()) return { ok: false };
    const href = String(location.href || "");
    const successUrl = /\/application-submitted|\/thanks|confirmation/i.test(href);
    const bodyText = cleanLabelText(document.body?.innerText || document.body?.textContent || "");
    const headings = queryAllDeep("h1, h2, [role='heading']")
      .map((el) => cleanLabelText(el.textContent))
      .filter(Boolean);
    const headingHit = headings.find((t) => ASHBY_APPLY_SUCCESS_RE.test(t));
    const bodyHit = bodyText ? bodyText.match(ASHBY_APPLY_SUCCESS_RE) : null;
    if (!successUrl && !headingHit && !bodyHit) return { ok: false };
    return {
      ok: true,
      text: (headingHit || (bodyHit && bodyHit[0]) || "Application submitted").slice(0, 160)
    };
  }

  const LEVER_APPLY_SUCCESS_RE =
    /\b(thanks for applying|thank you for (?:applying|your application)|application (?:has been |was )?submitted|we(?:'|’)ve received your application|your application has been received)\b/i;

  function detectLeverApplySuccess() {
    if (!isLeverPage()) return { ok: false };
    const href = String(location.href || "");
    const successUrl = /\/thanks|application-submitted|confirmation/i.test(href);
    const bodyText = cleanLabelText(document.body?.innerText || document.body?.textContent || "");
    const headings = queryAllDeep("h1, h2, [role='heading']")
      .map((el) => cleanLabelText(el.textContent))
      .filter(Boolean);
    const headingHit = headings.find((t) => LEVER_APPLY_SUCCESS_RE.test(t));
    const bodyHit = bodyText ? bodyText.match(LEVER_APPLY_SUCCESS_RE) : null;
    if (!successUrl && !headingHit && !bodyHit) return { ok: false };
    return {
      ok: true,
      text: (headingHit || (bodyHit && bodyHit[0]) || "Application submitted").slice(0, 160)
    };
  }

  function detectGreenhouseEmailVerification() {
    if (!isGreenhousePage()) return { ok: false };
    const bodyText = cleanLabelText(document.body?.innerText || document.body?.textContent || "");
    const hasCopy =
      /\b(security\s*code|verification\s*code|enter\s+(?:the\s+)?(?:\d+[-\s]?)?character\s+code|confirm you(?:'|’)re a human|copy\s+and\s+paste\s+this\s+code|resubmit your application)\b/i.test(
        bodyText
      );
    const boxes = findGreenhouseSecurityCodeBoxes();
    const codeInput = boxes[0] || findGreenhouseSecurityCodeInput();
    if (!hasCopy && !codeInput && !boxes.length) return { ok: false };
    if (!codeInput && !boxes.length && !/\bsecurity\s*code\b/i.test(bodyText)) return { ok: false };
    return {
      ok: true,
      text: "Greenhouse security code verification"
    };
  }

  /**
   * Greenhouse often uses 6–8 single-character inputs under "Security code".
   * @returns {HTMLInputElement[]}
   */
  function findGreenhouseSecurityCodeBoxes() {
    const inputs = queryAllDeep('input:not([type="hidden"]):not([type="file"]):not([type="submit"]):not([type="button"])')
      .filter((el) => isElVisible(el) && !el.disabled);

    const isOtpCharInput = (el) => {
      const maxLen = Number(el.getAttribute("maxlength") || el.maxLength || 0);
      const pattern = String(el.getAttribute("pattern") || "");
      const auto = String(el.getAttribute("autocomplete") || "").toLowerCase();
      const inputMode = String(el.getAttribute("inputmode") || "").toLowerCase();
      const name = normalize([el.name || "", el.id || "", el.getAttribute("aria-label") || ""].join(" "));
      if (/email|phone|password|search|first|last|name|linkedin/i.test(name)) return false;
      if (auto.includes("one-time-code")) return true;
      if (maxLen === 1) return true;
      if (/^\.?[a-z0-9]$/i.test(pattern) || pattern.includes("{1}")) return true;
      if (inputMode === "numeric" || inputMode === "text") {
        if (maxLen > 0 && maxLen <= 2) return true;
      }
      return false;
    };

    // Prefer a contiguous group near the Security code label.
    const labeled = inputs.filter((el) => {
      const blob = normalize(
        [
          questionLabelForControl(el),
          labelTextForControl(el),
          el.getAttribute?.("aria-label") || "",
          el.closest?.("fieldset")?.querySelector?.("legend")?.textContent || ""
        ].join(" ")
      );
      return /\b(security\s*code|verification\s*code|one[- ]time|otp)\b/.test(blob);
    });
    const labeledBoxes = labeled.filter(isOtpCharInput);
    if (labeledBoxes.length >= 4) return labeledBoxes.slice(0, 12);

    // Sibling group: several maxlength=1 inputs sharing a parent.
    const singles = inputs.filter(isOtpCharInput);
    if (singles.length >= 4) {
      const byParent = new Map();
      for (const el of singles) {
        const parent = el.parentElement;
        if (!parent) continue;
        if (!byParent.has(parent)) byParent.set(parent, []);
        byParent.get(parent).push(el);
      }
      let best = [];
      for (const group of byParent.values()) {
        if (group.length >= 4 && group.length > best.length) best = group;
      }
      if (best.length >= 4) return best.slice(0, 12);
      // Also try grandparent grouping (each input wrapped in its own div).
      const byGrand = new Map();
      for (const el of singles) {
        const grand = el.parentElement?.parentElement;
        if (!grand) continue;
        if (!byGrand.has(grand)) byGrand.set(grand, []);
        byGrand.get(grand).push(el);
      }
      best = [];
      for (const group of byGrand.values()) {
        if (group.length >= 4 && group.length > best.length) best = group;
      }
      if (best.length >= 4) return best.slice(0, 12);
      if (singles.length >= 6 && singles.length <= 10) return singles.slice(0, 12);
    }
    return [];
  }

  function findGreenhouseSecurityCodeInput() {
    const boxes = findGreenhouseSecurityCodeBoxes();
    if (boxes.length === 1) return boxes[0];

    const inputs = queryAllDeep('input:not([type="hidden"]):not([type="file"]), textarea');
    for (const el of inputs) {
      if (!isElVisible(el) || el.disabled) continue;
      if (boxes.includes(el)) continue;
      const blob = normalize(
        [
          questionLabelForControl(el),
          labelTextForControl(el),
          el.getAttribute?.("aria-label") || "",
          el.getAttribute?.("placeholder") || "",
          el.name || "",
          el.id || "",
          el.getAttribute?.("autocomplete") || ""
        ].join(" ")
      );
      if (/\b(security\s*code|verification\s*code|one[- ]time|otp|email\s*code)\b/.test(blob)) {
        const maxLen = Number(el.getAttribute("maxlength") || el.maxLength || 0);
        if (!maxLen || maxLen >= 4) return el;
      }
    }
    // Fallback: single short text input on a page that mentions security code.
    const bodyText = cleanLabelText(document.body?.innerText || "");
    if (!/\bsecurity\s*code\b/i.test(bodyText)) return null;
    if (boxes.length >= 4) return null;
    const candidates = inputs.filter(
      (el) =>
        isElVisible(el) &&
        !el.disabled &&
        /^(text|tel|search|)$/i.test(String(el.type || "text")) &&
        !/email|phone|name|password/i.test(
          normalize([el.name, el.id, el.getAttribute?.("autocomplete") || ""].join(" "))
        )
    );
    const full = candidates.find((el) => {
      const maxLen = Number(el.getAttribute("maxlength") || el.maxLength || 0);
      return !maxLen || maxLen >= 4;
    });
    return full || null;
  }

  async function fillGreenhouseSecurityCode(code) {
    const value = String(code || "").trim().replace(/\s+/g, "");
    if (!value) return { ok: false, error: "Empty security code" };
    suppressLearn(4000);

    const boxes = findGreenhouseSecurityCodeBoxes();
    if (boxes.length >= 4) {
      const chars = value.slice(0, boxes.length).split("");
      for (let i = 0; i < boxes.length; i += 1) {
        const ch = chars[i] || "";
        const el = boxes[i];
        el.focus();
        if (!setNativeValue(el, ch)) {
          // Fallback for stubborn React controlled inputs
          el.value = ch;
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
        }
        el.dispatchEvent(
          new KeyboardEvent("keyup", { bubbles: true, key: ch, code: ch ? `Key${ch.toUpperCase()}` : "Backspace" })
        );
        await sleep(40);
      }
      const joined = boxes.map((el) => String(el.value || "").slice(0, 1)).join("");
      if (joined.toLowerCase() !== value.slice(0, boxes.length).toLowerCase()) {
        // Try paste into the first box — many OTP widgets distribute paste.
        const first = boxes[0];
        first.focus();
        try {
          const dt = new DataTransfer();
          dt.setData("text/plain", value);
          first.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData: dt }));
          await sleep(120);
        } catch (err) {
          globalThis.__bbSwallow?.(err);
          /* ignore */
        }
      }
      const after = boxes.map((el) => String(el.value || "").slice(0, 1)).join("");
      if (!after || after.replace(/\s/g, "").length < Math.min(4, value.length)) {
        return { ok: false, error: "Could not fill multi-box security code fields" };
      }
    } else {
      const el = findGreenhouseSecurityCodeInput();
      if (!el) return { ok: false, error: "Security code field not found" };
      const filled = await fillControl(el, value, null);
      if (!filled) return { ok: false, error: "Could not fill security code field" };
    }

    // Prefer Submit / Resubmit on the verification step.
    await sleep(200);
    const action = findActionButton();
    if (action?.el && (action.type === "submit" || /submit|resubmit|verify|continue/i.test(action.text || ""))) {
      scrollElIntoView(action.el);
      safeClick(action.el);
      await sleep(900);
      return { ok: true, filled: true, submitted: true, text: action.text || "Submit" };
    }
    return { ok: true, filled: true, submitted: false };
  }

  function detectApplySuccess() {
    if (isIndeedPage()) {
      const indeed = detectIndeedApplySuccess();
      if (indeed.ok) return indeed;
    }
    if (isDicePage()) {
      const dice = detectDiceApplySuccess();
      if (dice.ok) return dice;
    }
    if (isWorkdayPage()) {
      const wd = detectWorkdayApplySuccess();
      if (wd.ok) return wd;
    }
    if (isGreenhousePage()) {
      const gh = detectGreenhouseApplySuccess();
      if (gh.ok) return gh;
    }
    if (isAshbyPage()) {
      const ashby = detectAshbyApplySuccess();
      if (ashby.ok) return ashby;
    }
    if (isLeverPage()) {
      const lever = detectLeverApplySuccess();
      if (lever.ok) return lever;
    }
    // Generic ATS / Dice-like banners when site heuristics miss.
    const already = detectAlreadyApplied();
    if (already) return { ok: true, text: already, alreadyApplied: true };
    return { ok: false };
  }

  /**
   * Decide whether this page is really an application form. Job search / listing
   * pages also contain inputs (search boxes, filters), so field count alone is
   * not enough to justify autofilling.
   */
  function probeApplicationForm() {
    const controls = collectFillableControls();
    const fillableCount = controls.length;

    const hasFileInput = collectFileInputs().length > 0;
    const hasUploadUi = findUploadCards().length > 0 || findUploadDropzones().length > 0;

    let identityFields = 0;
    let filterFields = 0;
    for (const el of controls) {
      const key = matchApplicantKeyFromControl(el);
      if (!key) continue;
      if (["firstName", "lastName", "email", "phone", "linkedinUrl", "addressLine1"].includes(key)) {
        identityFields += 1;
      } else {
        filterFields += 1;
      }
    }

    const hasApplyForm = [...document.querySelectorAll("form")].some((form) => {
      const blob = normalize(
        [form.getAttribute("action"), form.getAttribute("id"), form.className].join(" ")
      );
      return /appl(y|ication)|candidate|submission/.test(blob);
    });
    const hasIndeedApplyUi =
      isIndeedPage() &&
      Boolean(
        document.querySelector(
          [
            "#indeedApplyButton",
            "[data-testid='indeedApplyButton']",
            "[data-testid*='ApplyForm']",
            "[class*='ia-ApplyForm']",
            "[class*='ia-BasePage']",
            "[data-indeed-apply-joburl]"
          ].join(", ")
        )
      );

    const isApplicationForm =
      hasFileInput ||
      hasUploadUi ||
      identityFields >= 2 ||
      (hasApplyForm && fillableCount >= 2) ||
      (hasIndeedApplyUi && fillableCount >= 1) ||
      looksLikeHistoryForm() ||
      (isWorkdayPage() &&
        (/\/apply\//i.test(location.href) ||
          Boolean(
            document.querySelector(
              '[data-automation-id*="formField"], [data-automation-id="applyManual"], [data-automation-id*="apply"]'
            )
          )));

    return {
      ok: true,
      hasFormFields: fillableCount >= 1,
      isApplicationForm,
      fillableCount,
      identityFields,
      filterFields,
      hasFileInput,
      blockedReason: detectPageBlocker(),
      validationReason: detectValidationIssue(),
      jobUnavailable: detectJobUnavailable(),
      applyUrls: collectApplyUrlCandidates()
    };
  }

  // ---- Multi-step Auto Apply (any ATS / Dice / Jobright) ---------------------

  const EASY_NEXT_RE =
    /\b(next(\s+step)?|continue|save\s*(and|&)\s*continue|save\s*(and|&)\s*next|agree\s*(and|&)\s*continue|proceed|(go|move)\s+forward|^\s*forward\s*$)\b/i;
  // "forward" alone (or "go/move forward") only: "Forward Deployed Engineer" is a job title —
  // a SimplyHired similar-job card with that text was clicked as Next (#83, 2026-11-29).
  const EASY_REVIEW_RE = /\b(review(\s+(application|answers|info|information))?|preview)\b/i;
  const EASY_SUBMIT_RE =
    /\b(submit(\s+application)?|send(\s+application)?|finish(\s+application)?|complete(\s+application)?|apply\s+now|confirm\s+(and\s+)?submit)\b/i;
  const EASY_BACK_RE = /\b(back|previous|cancel|close|dismiss|return)\b/i;
  const EASY_ENTRY_RE =
    /\b(easy apply|1-?click apply|one-?click apply|quick apply|continue(\s+your)?\s+application|apply with|apply now|apply)\b/i;

  const ACTION_CONTROL_SEL =
    'button, [role="button"], input[type="submit"], input[type="button"], a[role="button"], a[class*="btn"], a[class*="button"], [class*="btn"][class*="submit"], [data-testid*="submit"], [data-testid*="continue"], [data-testid*="apply"], [data-cy*="submit"], [data-qa*="submit"], #indeedApplyButton, [data-automation-id*="next"], [data-automation-id*="Next"], [data-automation-id*="submit"], [data-automation-id*="Submit"], [data-automation-id*="bottom-navigation"]';

  function workdayAutomationAction(el) {
    if (!(el instanceof Element)) return null;
    const autoId = String(el.getAttribute?.("data-automation-id") || "");
    if (!autoId) return null;
    if (/submit/i.test(autoId)) return "submit";
    if (/next|continue|saveAndContinue|bottom-navigation-next/i.test(autoId)) return "next";
    return null;
  }

  function elActionText(el) {
    if (!el) return "";
    const aria = cleanLabelText(
      el.getAttribute?.("aria-label") || el.getAttribute?.("title") || ""
    );
    const value = cleanLabelText(el.value || "");
    // innerText prefers visible text; textContent alone often is whitespace/SVG junk
    // which blocked falling through to aria-label ( falsy "" after trim never ran).
    const inner = cleanLabelText(el.innerText || "");
    const raw = cleanLabelText(el.textContent || "");
    const testId = cleanLabelText(
      el.getAttribute?.("data-testid") ||
        el.getAttribute?.("data-cy") ||
        el.getAttribute?.("data-qa") ||
        ""
    );
    if (aria && aria.length <= 100) return aria;
    if (value && value.length <= 100) return value;
    if (inner && inner.length <= 140) return inner;
    if (raw && raw.length <= 140) return raw;
    if (/submit|next|continue|apply|review/i.test(testId)) return testId.replace(/[-_]/g, " ");
    return aria || value || inner || raw.slice(0, 80) || "";
  }

  function looksLikeSubmitControl(el, text = "") {
    const t = text || elActionText(el);
    if (EASY_SUBMIT_RE.test(t)) return true;
    if (String(el?.getAttribute?.("type") || "").toLowerCase() === "submit") return true;
    const blob = [
      el?.getAttribute?.("aria-label"),
      el?.getAttribute?.("data-testid"),
      el?.getAttribute?.("data-cy"),
      el?.getAttribute?.("data-qa"),
      el?.id,
      el?.className
    ]
      .map((x) => String(x || ""))
      .join(" ");
    return /\bsubmit\b/i.test(blob);
  }

  function isElVisible(el) {
    if (!el) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    // Sticky footers can briefly report 0 height while painting; allow type=submit / aria Submit.
    if (rect.width > 0 && rect.height > 0) return true;
    return looksLikeSubmitControl(el);
  }

  function isElEnabled(el) {
    return !el.disabled && el.getAttribute?.("aria-disabled") !== "true";
  }

  function scrollElIntoView(el) {
    try {
      el.scrollIntoView({ block: "center", inline: "center" });
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
  }

  /** The most form-dense visible dialog/modal, or the document when none. */
  function getApplyScope() {
    const sel =
      '[role="dialog"], dialog[open], dialog, [aria-modal="true"], .modal, [class*="modal"], [class*="apply"], [id*="apply"], [data-testid*="ApplyForm"], [class*="ia-ApplyForm"], [class*="ia-BasePage"]';
    let best = null;
    let bestCount = -1;
    for (const node of queryAllDeep(sel)) {
      if (!isElVisible(node)) continue;
      const count = queryAllDeep("input, textarea, select, button", node).length;
      if (count > bestCount) {
        best = node;
        bestCount = count;
      }
    }
    return best || document;
  }

  // Action labels are short ("Next", "Save and Continue") or start with the action verb.
  // A job title such as "Salesforce Marketing Cloud Next Developer" must not count as Next —
  // on Dice that title is a link to the job page, and clicking it opened a new tab per step.
  const ACTION_LEAD_RE =
    /^(next|continue|save|submit|send|finish|complete|review|preview|proceed|forward|agree|confirm|apply)\b/i;
  function looksLikeActionLabel(text) {
    const t = String(text || "")
      .replace(/[→›»>←‹«<]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!t) return false;
    return t.split(" ").length <= 4 || ACTION_LEAD_RE.test(t);
  }

  // @pure-begin bookmark-label (tests/autofill-bookmark-label.test.js runs this block alone)
  /**
   * Job-board bookmark buttons ("Save", "Saved", "Save job") are never a form Submit, even when
   * they are type=submit (Himalayas listing: "Reached Submit (Save)", 2026-11-15/16).
   */
  function isBookmarkSaveLabel(text) {
    const t = String(text || "")
      .replace(/[^\p{L}\p{N} ]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
    return /^(un)?(save|saved|bookmark|bookmarked)( (this )?(job|role|position|listing|for later))?$/i.test(t);
  }
  // @pure-end bookmark-label

  // @pure-begin search-label (tests/autofill-search-label.test.js runs this block alone)
  /**
   * Site job-search buttons ("Search", "Find jobs") are never a form Submit. Indeed job pages
   * ended with "Reached Submit (Search)" and the batch paused on the listing (#60–#62, 2026-11-23).
   */
  function isSiteSearchLabel(text) {
    const t = String(text || "")
      .replace(/[^\p{L}\p{N} ]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
    return /^(search|find|go|find jobs|search jobs|search all jobs|find a job)$/i.test(t);
  }
  // @pure-end search-label

  // @pure-begin non-form-action (tests/autofill-non-form-action.test.js runs this block alone)
  /**
   * Labels that look like Submit but are never the application's Submit:
   * - notification / feed items with a relative time ("Your profile is complete! 3 months ago",
   *   Himalayas header dropdown → false "Reached Submit", #11/#57/#82/#85, 2026-12-01);
   * - referral links ("Submit a Referral", iCIMS job page, #124, 2026-12-01).
   */
  function isNonFormActionLabel(text) {
    const t = String(text || "").replace(/\s+/g, " ").trim();
    if (!t) return false;
    if (/\b(\d+|an?|one)\s+(second|minute|hour|day|week|month|year)s?\s+ago\b/i.test(t)) return true;
    if (/\b(just now|yesterday)\s*$/i.test(t) && t.split(" ").length > 2) return true;
    if (/\brefer(ral|rals|\s+a\s+friend|\s+someone)?\b/i.test(t) && !/\bappl(y|ication)\b/i.test(t)) return true;
    return false;
  }
  // @pure-end non-form-action

  // @pure-begin share-send (tests/autofill-share-send.test.js runs this block alone)
  /**
   * A bare "Send" is the Submit of share / email-this-job / job-alert widgets far more often than
   * of an application (Phenom: false "Reached Submit (send)" with no form open, 2026-12-02).
   */
  function isBareSendLabel(text) {
    const t = String(text || "").replace(/\s+/g, " ").trim().toLowerCase();
    return /^send( (email|e-mail|job|link|it|now|message|to (a )?friend|to me|to my email|me jobs))?$/.test(t);
  }

  /** Class / id / aria text of a share, email-a-job, job-alert or talent-community widget. */
  function shareWidgetHint(attrText) {
    return /(share|e-?mail[-_ ]?(this|a|the)?[-_ ]?job|job[-_ ]?alert|jobalert|subscribe|newsletter|talent[-_ ]?(community|network)|join[-_ ]?(our)?[-_ ]?(community|network)|social|send[-_ ]?to[-_ ]?(a[-_ ]?)?friend)/i.test(
      String(attrText || "")
    );
  }
  // @pure-end share-send

  // @pure-begin payment-cue (tests/autofill-payment-cue.test.js runs this block alone)
  /**
   * "Pay Now" / "Make a payment" / "Pay my bill" controls. Page-wide nav / header / footer
   * links of that kind (a firm's client bill-pay link on its iCIMS careers page) were taken
   * for the application's Submit: "Reached Submit (Pay Now)" (BerryDunn #19, 2026-12-03).
   */
  function isPaymentCueLabel(text) {
    const t = String(text || "").replace(/\s+/g, " ").trim();
    if (!t || t.length > 60) return false;
    return /\b(pay\s+(now|online|here|today|in\s+full|(my|your|a|an|the)\s+(bill|invoice|balance)|bills?|invoices?)|make\s+(a\s+)?payments?|bill\s*pay|online\s+payments?|payment\s+portal|checkout)\b/i.test(
      t
    );
  }

  /**
   * A payment cue counts as a form step (and so still stops the run as "Reached Submit") only
   * inside the application form or the iCIMS content iframe, never in page nav / header / footer.
   */
  function paymentCueCounts({ inChrome = false, inForm = false, inIcimsFrame = false } = {}) {
    if (inChrome) return false;
    return Boolean(inForm || inIcimsFrame);
  }

  /** iCIMS content iframe (#icims_content_iframe; its URL carries in_iframe=1). */
  function isIcimsContentFrameInfo({ frameId = "", frameName = "", href = "" } = {}) {
    if (frameId === "icims_content_iframe" || frameName === "icims_content_iframe") return true;
    try {
      const u = new URL(String(href || ""));
      return /(^|\.)icims\.com$/i.test(u.hostname) && u.searchParams.get("in_iframe") === "1";
    } catch {
      return false;
    }
  }
  // @pure-end payment-cue

  /** Bare "Send" of a share / alert widget, or one with no application form around it. */
  function isShareOrAlertSendControl(btn, text) {
    if (!isBareSendLabel(text)) return false;
    try {
      let node = btn;
      for (let depth = 0; node && depth < 8; depth += 1, node = node.parentElement) {
        const attrs = [
          typeof node.className === "string" ? node.className : "",
          node.id || "",
          node.getAttribute?.("aria-label") || "",
          node.getAttribute?.("data-ph-at-id") || "",
          node.getAttribute?.("data-testid") || ""
        ].join(" ");
        if (shareWidgetHint(attrs)) return true;
      }
      const scope = btn.form || document;
      const fields = [
        ...scope.querySelectorAll(
          "input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=search]), textarea, select"
        )
      ].filter((f) => isElVisible(f));
      return fields.length < 3;
    } catch {
      return false;
    }
  }

  /** Payment-cue control outside the application form / iCIMS content iframe (never a form step). */
  function isPaymentCueOutsideForm(btn, text) {
    if (!isPaymentCueLabel(text)) return false;
    try {
      const inChrome = Boolean(
        btn.closest?.('footer, nav, header, [role="contentinfo"], [role="navigation"], [role="banner"]')
      );
      let inIcimsFrame = false;
      try {
        inIcimsFrame = isIcimsContentFrameInfo({
          frameId: window.frameElement?.id || "",
          frameName: window.name || "",
          href: location.href
        });
      } catch {
        inIcimsFrame = isIcimsContentFrameInfo({ frameName: window.name || "", href: location.href });
      }
      let inForm = false;
      const form = btn.form || btn.closest?.("form");
      if (form && !isSiteSearchControl(btn)) {
        inForm = [
          ...form.querySelectorAll(
            "input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=search]), textarea, select"
          )
        ].some((f) => isElVisible(f));
      }
      return !paymentCueCounts({ inChrome, inForm, inIcimsFrame });
    } catch {
      return false;
    }
  }

  /** Control inside a notification panel, dropdown menu or alert feed (never a form step). */
  function isNotificationOrMenuControl(el) {
    try {
      return Boolean(
        el?.closest?.(
          '[role="menu"], [role="menuitem"], [role="feed"], [aria-label*="notification" i]'
        )
      );
    } catch {
      return false;
    }
  }

  /** Button inside a site search box (role=search, or a form whose only text fields are search queries). */
  function isSiteSearchControl(el) {
    try {
      if (el?.closest?.('[role="search"]')) return true;
      const form = el?.form || el?.closest?.("form");
      if (!form) return false;
      const fields = [...form.querySelectorAll("input:not([type=hidden]):not([type=submit]):not([type=button]), textarea, select")];
      return (
        fields.length > 0 &&
        fields.length <= 2 &&
        fields.every((f) => f.type === "search" || /^(q|what|where|l|keywords?|query|search)$/i.test(f.name || ""))
      );
    } catch {
      return false;
    }
  }

  // @pure-begin pager-control (tests/autofill-pager-control.test.js runs this block alone)
  /**
   * List pagination ("next" / "previous" / "page 3" inside a pagination nav) is never a form
   * step. Workday's job search (<nav aria-label="pagination"> with a "next" button) was clicked
   * as the wizard's Next, so the run paged through the job list (Leidos, 2026-11-19).
   */
  const PAGER_ANCESTOR_SEL =
    'nav[aria-label*="pagination" i], [role="navigation"][aria-label*="pagination" i], ul.pagination, nav.pagination, [data-uxi-widget-type="paginationControl"]';
  function isPagerControl(el) {
    try {
      return Boolean(el?.closest?.(PAGER_ANCESTOR_SEL));
    } catch {
      return false;
    }
  }
  // @pure-end pager-control

  // @pure-begin other-job-link (tests/job-listing-guard.test.js runs this block alone)
  /**
   * Job-detail ("listing") URL → {board, id}. A link to a DIFFERENT listing on the same board is
   * never a form step: SimplyHired's "similar jobs" card "Forward Deployed Engineer" (another
   * employer) was clicked as Next and the run applied on that job's page (#83, 2026-11-29).
   * Apply hops (SimplyHired /out?r=, Indeed /applystart, Built In ?handler=ApplyRedirect on the
   * same /job/…/<id>) are not listings, or carry the same id.
   * Keep in sync with job-board-apply.js (tests/job-listing-guard.test.js checks both).
   */
  const JOB_LISTING_BOARDS = [
    {
      board: "simplyhired",
      host: /(^|\.)simplyhired\.(com|ca|co\.uk|com\.au)$/i,
      id: (u) => /^\/job\/([A-Za-z0-9_-]+)/i.exec(u.pathname)?.[1] || ""
    },
    {
      board: "indeed",
      host: /(^|\.)indeed\.(com|ca|co\.uk|com\.au|co\.in|de|fr|ie|nl)$/i,
      id: (u) =>
        /^(smartapply|apply|employers|secure)\./i.test(u.hostname) || /\/applystart\b/i.test(u.pathname)
          ? ""
          : u.searchParams.get("jk") || u.searchParams.get("vjk") || ""
    },
    {
      board: "builtin",
      host: /(^|\.)builtin[a-z]*\.com$/i,
      id: (u) => /^\/job\/(?:[^/]+\/)*(\d+)\/?$/i.exec(u.pathname)?.[1] || ""
    },
    {
      board: "skipthedrive",
      host: /(^|\.)skipthedrive\.com$/i,
      id: (u) => /^\/job\/([^/]+)/i.exec(u.pathname)?.[1] || ""
    },
    {
      board: "himalayas",
      host: /(^|\.)himalayas\.app$/i,
      id: (u) => {
        const m = /^\/companies\/([^/]+)\/jobs\/([^/]+)/i.exec(u.pathname);
        return m ? `${m[1]}/${m[2]}` : "";
      }
    },
    {
      board: "jobgether",
      host: /(^|\.)jobgether\.com$/i,
      id: (u) => /^\/(?:[a-z]{2}\/)?offer\/([^/]+)/i.exec(u.pathname)?.[1] || ""
    },
    {
      board: "jobright",
      host: /(^|\.)jobright\.ai$/i,
      id: (u) => /^\/jobs\/info\/([^/]+)/i.exec(u.pathname)?.[1] || ""
    },
    {
      board: "dice",
      host: /(^|\.)dice\.com$/i,
      id: (u) => /^\/job-detail\/([^/]+)/i.exec(u.pathname)?.[1] || ""
    },
    {
      board: "ziprecruiter",
      host: /(^|\.)ziprecruiter\.(com|ca|co\.uk)$/i,
      id: (u) =>
        u.searchParams.get("jid") ||
        u.searchParams.get("lvk") ||
        /^\/c\/[^/]+\/job\/(.+?)\/?$/i.exec(u.pathname)?.[1] ||
        /^\/jobs\/[^/]+\/([^/]+)/i.exec(u.pathname)?.[1] ||
        ""
    },
    {
      board: "glassdoor",
      host: /(^|\.)glassdoor\.(com|ca|co\.uk|com\.au|co\.in|de|fr|ie)$/i,
      id: (u) =>
        u.searchParams.get("jl") ||
        u.searchParams.get("jobListingId") ||
        /^\/job-listing\/([^/?#]+)/i.exec(u.pathname)?.[1] ||
        ""
    }
  ];

  function jobListingKey(url, base) {
    let u;
    try {
      u = base ? new URL(String(url || ""), base) : new URL(String(url || ""));
    } catch {
      return null;
    }
    if (!/^https?:$/i.test(u.protocol)) return null;
    const entry = JOB_LISTING_BOARDS.find((b) => b.host.test(u.hostname));
    if (!entry) return null;
    const id = String(entry.id(u) || "").trim();
    return id ? { board: entry.board, id: id.toLowerCase() } : null;
  }

  /** href opens a job listing other than the one on pageUrl (any board listing when pageUrl is none). */
  function isOtherJobListingHref(href, pageUrl) {
    const target = jobListingKey(href, pageUrl || undefined);
    if (!target) return false;
    const page = jobListingKey(pageUrl);
    return !(page && page.board === target.board && page.id === target.id);
  }

  /** Tab moved from the row's listing to a different listing on the same board. */
  // eslint-disable-next-line no-unused-vars -- mirrored module copy, loaded by the parity / unit tests
  function landedOnOtherJobListing(expectedUrl, currentUrl) {
    const want = jobListingKey(expectedUrl);
    const now = jobListingKey(currentUrl);
    return Boolean(want && now && want.board === now.board && want.id !== now.id);
  }

  /** "Similar jobs" / "Recommended" / "People also viewed" lists: other employers' jobs. */
  const OTHER_JOBS_TEXT_RE =
    /\b(similar|related|recommended|suggested|more|other|nearby)\s+(jobs?|roles?|positions?|openings?|listings?|opportunities)\b|\bpeople\s+(also\s+)?(viewed|searched|applied)\b|\bjobs?\s+(you\s+)?(may|might)\s+(also\s+)?(like|be\s+interested)\b|\byou\s+(may|might)\s+also\s+like\b|\brecommended\s+for\s+you\b|\bmore\s+(jobs|roles)\s+(at|from|like)\b/i;
  const OTHER_JOBS_ATTR_RE = /similar|recommend|related[-_ ]?jobs?|more[-_ ]?jobs|also[-_ ]?viewed|suggested[-_ ]?jobs?/i;
  const OTHER_JOBS_HEADING_SEL = 'h1, h2, h3, h4, h5, [role="heading"]';

  function otherJobsAttrBlob(node) {
    return ["class", "id", "data-testid", "data-test", "data-qa", "aria-label"]
      .map((a) => {
        try {
          return String(node.getAttribute?.(a) || "");
        } catch {
          return "";
        }
      })
      .join(" ");
  }

  function headingTextOf(node) {
    try {
      if (!node?.matches?.(OTHER_JOBS_HEADING_SEL)) return "";
      return String(node.textContent || "").replace(/\s+/g, " ").trim().slice(0, 120);
    } catch {
      return "";
    }
  }

  /**
   * Control sits inside an "other jobs" section: an ancestor (up to 10 levels) whose class / id /
   * test id / aria-label names one, or (up to 5 levels) whose own heading (a direct-child heading,
   * or the heading right before it) reads "Similar jobs", "Recommended jobs", "People also viewed", …
   */
  function isInOtherJobsSection(el) {
    let node = el;
    for (let depth = 0; node && depth < 10; depth += 1) {
      const tag = String(node.tagName || "").toUpperCase();
      if (tag === "BODY" || tag === "HTML" || tag === "MAIN") break;
      if (OTHER_JOBS_ATTR_RE.test(otherJobsAttrBlob(node))) return true;
      if (depth <= 5) {
        for (const child of depth > 0 ? Array.from(node.children || []) : []) {
          if (OTHER_JOBS_TEXT_RE.test(headingTextOf(child))) return true;
        }
        if (OTHER_JOBS_TEXT_RE.test(headingTextOf(node.previousElementSibling))) return true;
      }
      node = node.parentElement;
    }
    return false;
  }

  /** Never a form step: a control in an "other jobs" section or a link to another listing. */
  function isOtherJobControl(el) {
    if (!el) return false;
    if (isInOtherJobsSection(el)) return true;
    let href = "";
    try {
      href = el.href || el.closest?.("a[href]")?.href || "";
    } catch {
      href = "";
    }
    return typeof href === "string" && Boolean(href) && isOtherJobListingHref(href, location.href);
  }
  // @pure-end other-job-link

  function isSocialSignInLabel(text) {
    return /\b(continue|sign in|sign up|log in|login|apply|register)\s+(with|using|via)\s+(google|microsoft|apple|linkedin|facebook|github|indeed|outlook|yahoo|seek|x)\b/i.test(
      String(text || "")
    );
  }

  function classifyActionButton(text) {
    const t = String(text || "").trim();
    if (!t || t.length > 80) return null;
    if (!looksLikeActionLabel(t)) return null;
    // "AI CV Review" / "Review my CV" / "Resume review" are upsell tools, not a form step.
    if (/\b(cv|resume|résumé|profile)\b/i.test(t) && /\breview\b/i.test(t)) return null;
    // Social sign-in ("Continue with Google" on UKG/Auth0) is never a form step: it leaves
    // the employer ATS for a third-party login.
    if (isSocialSignInLabel(t)) return null;
    // A skill tag, not a step: "Next.js" on a Himalayas job page was clicked as Next (2026-12-25).
    if (/^next\.?\s?js\b/i.test(t)) return null;
    if (EASY_NEXT_RE.test(t)) return "next";
    if (EASY_REVIEW_RE.test(t)) return "review";
    if (EASY_SUBMIT_RE.test(t)) return "submit";
    return null;
  }

  /**
   * Pick the forward action.
   * If Next/Continue exists, advance; only treat Submit/Apply as final when
   * there is no Next button (final page of a multi-step form).
   * Workday Review (including short My-Info→Review flows): prefer Submit.
   *
   * Dice keeps Submit in a sticky footer outside the densest form card.
   * getApplyScope() often picks that card (lots of inputs/buttons) and excludes
   * the footer — so we ALWAYS also scan document unless the caller already
   * passed document as the scope.
   */
  function findActionButton(scope) {
    function collectFrom(scopeEl) {
      const seen = new Set();
      const buttons = [];
      for (const el of queryAllDeep(ACTION_CONTROL_SEL, scopeEl)) {
        if (seen.has(el) || !isElVisible(el)) continue;
        seen.add(el);
        buttons.push(el);
      }
      // Catch plain links labeled Submit/Next that lack role=button / btn classes.
      // Site navigation / footer links are never form steps (Jobgether footer "AI CV Review"
      // was taken for a Review step and led to a sign-in page instead of the employer ATS).
      for (const el of queryAllDeep("a", scopeEl)) {
        if (seen.has(el) || !isElVisible(el)) continue;
        if (el.closest?.('footer, nav, header, [role="contentinfo"], [role="navigation"], [role="banner"]')) {
          continue;
        }
        const text = elActionText(el);
        if (
          !classifyActionButton(text) &&
          !looksLikeSubmitControl(el, text) &&
          !workdayAutomationAction(el)
        ) {
          continue;
        }
        seen.add(el);
        buttons.push(el);
      }

      let next = null;
      let review = null;
      let submit = null;
      for (const btn of buttons) {
        if (isPagerControl(btn)) continue;
        // Similar-job cards / links to another listing are never a form step (#83 SimplyHired).
        if (isOtherJobControl(btn)) continue;
        const text = elActionText(btn);
        const autoCls = workdayAutomationAction(btn);
        // Keep disabled Submit visible in the snapshot (Dice enables it late);
        // skip other disabled controls.
        if (!isElEnabled(btn) && !looksLikeSubmitControl(btn, text) && autoCls !== "submit") {
          continue;
        }
        if (!text && looksLikeSubmitControl(btn, text)) {
          if (!submit) submit = { type: "submit", el: btn, text: "Submit" };
          continue;
        }
        if (EASY_BACK_RE.test(text) && !EASY_NEXT_RE.test(text) && !EASY_SUBMIT_RE.test(text)) {
          continue;
        }
        if (!autoCls && isBookmarkSaveLabel(text)) continue;
        if (!autoCls && (isSiteSearchLabel(text) || isSiteSearchControl(btn))) continue;
        if (!autoCls && (isNonFormActionLabel(text) || isNotificationOrMenuControl(btn))) continue;
        if (!autoCls && isShareOrAlertSendControl(btn, text)) continue;
        if (!autoCls && isPaymentCueOutsideForm(btn, text)) continue;
        if (isBoardSignInControl(btn)) continue;
        const cls = autoCls || classifyActionButton(text);
        if (cls === "next" && !next) next = { type: "next", el: btn, text: text || "Next" };
        else if (cls === "review" && !review) review = { type: "review", el: btn, text };
        else if ((cls === "submit" || looksLikeSubmitControl(btn, text)) && !submit) {
          submit = { type: "submit", el: btn, text: text || "Submit" };
        }
      }
      return { next, review, submit };
    }

    const scopedRoot = scope || getApplyScope();
    const primary = collectFrom(scopedRoot);
    const docWide = scopedRoot === document ? primary : collectFrom(document);
    const wd = isWorkdayPage() ? detectWorkdayWizardState() : null;

    // Short / review Workday flows: Submit is the real forward action.
    if (wd?.isReview) {
      if (primary.submit) return primary.submit;
      if (docWide.submit) return docWide.submit;
    }

    // Indeed SmartApply review-module: the "Submit your application" control can be missing
    // from the button / role=button set (absent from the a11y tree, 2026-12-02), so the step
    // loop kept clicking other controls until "Reached the step limit". Find it by its text and
    // take it before any Next / Continue on that page.
    if (isIndeedSmartApplyReviewPage(location.hostname, location.pathname)) {
      const byText = primary.submit || docWide.submit || findSubmitApplicationByText(document);
      if (byText) return byText;
    }

    // Prefer scoped Next/Continue, but never miss a document-level Submit on Dice.
    if (primary.next) return primary.next;
    if (docWide.next) return docWide.next;
    if (primary.review) return primary.review;
    if (docWide.review) return docWide.review;
    if (primary.submit) return primary.submit;
    if (docWide.submit) return docWide.submit;
    return findSubmitApplicationByText(document);
  }

  // @pure-begin indeed-review-submit (tests/autofill-indeed-review-submit.test.js runs this block alone)
  /** smartapply.indeed.com …/review-module… (the last SmartApply step before submit). */
  function isIndeedSmartApplyReviewPage(hostname, pathname) {
    const host = String(hostname || "").toLowerCase();
    const path = String(pathname || "").toLowerCase();
    return /(^|\.)smartapply\.indeed\.com$/.test(host) && /\/review-module(\/|$)/.test(path);
  }

  /** Exact final-submit wording ("Submit your application", "Submit application"). */
  function isSubmitApplicationText(text) {
    const t = String(text || "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
    return /^submit( your| my)? application$/.test(t);
  }
  // @pure-end indeed-review-submit

  /**
   * Last resort for a final Submit that is not a button / role=button / input (plain div or
   * span with a click handler): the deepest visible element whose own text is exactly
   * "Submit your application", lifted to its nearest clickable ancestor.
   */
  function findSubmitApplicationByText(root = document) {
    let best = null;
    for (const el of queryAllDeep("div, span, [tabindex], button, a, [role='button']", root)) {
      const text = cleanLabelText(el.innerText || el.textContent || "");
      if (!isSubmitApplicationText(text)) continue;
      if (!isElVisible(el)) continue;
      // Keep the deepest match (an outer wrapper repeats the same text).
      if (!best || best.contains(el)) best = el;
    }
    if (!best) return null;
    const target =
      best.closest?.("button, a, [role='button'], [tabindex]:not([tabindex='-1']), [onclick]") || best;
    return { type: "submit", el: target, text: cleanLabelText(best.textContent || "") || "Submit your application" };
  }

  function describeAction(action) {
    if (!action) return null;
    return { type: action.type, text: action.text || elActionText(action.el) };
  }

  /** Workday "Start Your Application" modal's Apply Manually choice. */
  function isWorkdayApplyManuallyControl(el) {
    const autoId = String(el?.getAttribute?.("data-automation-id") || "");
    return /^applyManual(ly)?$/i.test(autoId) || /^apply manually$/i.test(elActionText(el).trim());
  }

  async function clickWorkdayApplyEntry() {
    // Prefer Autofill with Resume inside the Start Your Application modal.
    const modalBtns = queryAllDeep(
      'button, a, [role="button"], [data-automation-id]'
    ).filter((el) => isElVisible(el) && isElEnabled(el));
    const autofillResume = modalBtns.find((el) =>
      /autofill with resume|apply with resume|upload (a )?resume/i.test(elActionText(el))
    );
    if (autofillResume) {
      scrollElIntoView(autofillResume);
      safeClick(autofillResume);
      await sleep(1400);
      return { ok: true, clicked: true, text: elActionText(autofillResume) || "Autofill with Resume" };
    }

    // Modal without Autofill with Resume (Intermountain imh.wd108, 2026-12-02): Apply Manually.
    const manual = modalBtns.find(isWorkdayApplyManuallyControl);
    if (manual) {
      scrollElIntoView(manual);
      safeClick(manual);
      await sleep(1400);
      return { ok: true, clicked: true, text: elActionText(manual) || "Apply Manually" };
    }

    // Create Account / Sign In CTAs on auth gate.
    const authCta = modalBtns.find((el) =>
      /^(create account|create an account|sign in|log in|register)$/i.test(elActionText(el).trim())
    );
    if (authCta) {
      scrollElIntoView(authCta);
      safeClick(authCta);
      await sleep(1200);
      return { ok: true, clicked: true, text: elActionText(authCta) };
    }

    // Listing-page Apply button (opens Start Your Application modal).
    const applyBtn = modalBtns.find((el) => {
      const t = elActionText(el);
      const autoId = String(el.getAttribute?.("data-automation-id") || "");
      return (
        /^(apply|apply now)$/i.test(t.trim()) ||
        /jobPostingApplyButton|applyButton/i.test(autoId)
      );
    });
    if (applyBtn) {
      scrollElIntoView(applyBtn);
      safeClick(applyBtn);
      // Wait (max 1.4 s, as before) for the start modal's Autofill with Resume / Apply Manually.
      const modalOptShown = await waitUntil(
        () =>
          queryAllDeep("button, a, [role='button']").some(
            (el) =>
              isElVisible(el) &&
              isElEnabled(el) &&
              (/autofill with resume|apply with resume/i.test(elActionText(el)) || isWorkdayApplyManuallyControl(el))
          ),
        1400
      );
      if (modalOptShown) await sleep(150);
      // Modal may now show Autofill with Resume — click it immediately.
      const after = queryAllDeep("button, a, [role='button']").filter(
        (el) => isElVisible(el) && isElEnabled(el)
      );
      const resumeOpt = after.find((el) =>
        /autofill with resume|apply with resume/i.test(elActionText(el))
      );
      if (resumeOpt) {
        scrollElIntoView(resumeOpt);
        safeClick(resumeOpt);
        await sleep(1400);
        return { ok: true, clicked: true, text: elActionText(resumeOpt) || "Autofill with Resume" };
      }
      const manualOpt = after.find(isWorkdayApplyManuallyControl);
      if (manualOpt) {
        scrollElIntoView(manualOpt);
        safeClick(manualOpt);
        await sleep(1400);
        return { ok: true, clicked: true, text: elActionText(manualOpt) || "Apply Manually" };
      }
      return { ok: true, clicked: true, text: elActionText(applyBtn) || "Apply" };
    }

    // Already inside the application wizard.
    if (/\/apply\//i.test(location.href) || probeApplicationForm().isApplicationForm) {
      return { ok: true, clicked: false, alreadyOpen: true, text: "workday apply" };
    }
    return { ok: false, clicked: false };
  }

  async function clickGreenhouseApplyEntry() {
    const controls = queryAllDeep("a, button, [role='button'], input[type='button'], input[type='submit']").filter(
      (el) => isElVisible(el) && isElEnabled(el)
    );
    const applyBtn = controls.find((el) => {
      const t = elActionText(el).trim();
      return /^(apply|apply now|apply for this job)$/i.test(t);
    });
    if (applyBtn) {
      scrollElIntoView(applyBtn);
      safeClick(applyBtn);
      await sleep(1200);
      return { ok: true, clicked: true, text: elActionText(applyBtn) || "Apply" };
    }
    if (probeApplicationForm().isApplicationForm || /job_app|\/apply/i.test(location.href)) {
      return { ok: true, clicked: false, alreadyOpen: true, text: "greenhouse apply" };
    }
    return { ok: false, clicked: false };
  }

  /**
   * Jobgether: click the external APPLY (opens Workday / Greenhouse), never Auto-Apply.
   */
  async function clickJobgetherApplyEntry() {
    const controls = queryAllDeep("a, button, [role='button']").filter(
      (el) => isElVisible(el) && isElEnabled(el)
    );

    const isInternalOnly = (el) => {
      const t = elActionText(el);
      return /auto[-\s]?apply|easy apply|1-?click|save job|bookmark|share|not a fit|match score/i.test(
        t
      );
    };

    const scored = [];
    for (const el of controls) {
      if (isInternalOnly(el)) continue;
      const t = elActionText(el).trim();
      // Exact APPLY / Apply now — not "Apply with profile" style internals.
      if (!/^(apply|apply now)$/i.test(t)) continue;
      let score = 10;
      const href = String(el.href || el.getAttribute?.("href") || "").trim();
      const target = String(el.getAttribute?.("target") || "");
      if (/_blank/i.test(target)) score += 8;
      if (href && !isSameSiteApplyUrl(href, "jobgether")) {
        score += 20;
        try {
          if (isKnownAtsLinkHost(new URL(href, location.href).hostname)) score += 25;
        } catch (err) {
          globalThis.__bbSwallow?.(err);
          /* ignore */
        }
      }
      const hasExternalIcon = Boolean(
        el.querySelector?.(
          'svg, img[alt*="external" i], [class*="external" i], [data-testid*="external" i], [aria-label*="external" i]'
        )
      );
      if (hasExternalIcon) score += 12;
      // Prefer header/primary blue APPLY over buried text links.
      const classBlob = String(el.className || "");
      if (/btn|button|primary|cta/i.test(classBlob)) score += 4;
      scored.push({ el, score, href });
    }
    scored.sort((a, b) => b.score - a.score);

    const best = scored[0];
    // Never click an off-site APPLY: when signed out, Jobgether intercepts the click with its
    // "Create your Jobgether account" wall (which autofill then mistook for an application and
    // filled — name, email, password). Hand the employer URL to the runner to open directly.
    if (best?.href && !isSameSiteApplyUrl(best.href, "jobgether")) {
      let externalUrl = best.href;
      try {
        externalUrl = new URL(best.href, location.href).toString();
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* keep raw */
      }
      return {
        ok: true,
        clicked: true,
        noClick: true,
        text: elActionText(best.el) || "APPLY",
        followExternal: true,
        externalUrl
      };
    }
    if (best) {
      scrollElIntoView(best.el);
      safeClick(best.el);
      await sleep(1500);
      const out = {
        ok: true,
        clicked: true,
        text: elActionText(best.el) || "APPLY",
        // Jobgether APPLY always leaves for the employer ATS — follow it.
        followExternal: true
      };
      if (best.href && !isSameSiteApplyUrl(best.href, "jobgether")) {
        try {
          out.externalUrl = new URL(best.href, location.href).toString();
        } catch {
          out.externalUrl = best.href;
        }
      }
      return out;
    }

    // Fallback: any visible APPLY-ish control that is not Auto-Apply.
    const fallback = controls.find((el) => {
      if (isInternalOnly(el)) return false;
      return /\bapply\b/i.test(elActionText(el)) && !/auto/i.test(elActionText(el));
    });
    if (fallback) {
      scrollElIntoView(fallback);
      safeClick(fallback);
      await sleep(1500);
      return {
        ok: true,
        clicked: true,
        text: elActionText(fallback) || "APPLY",
        followExternal: true
      };
    }
    return { ok: false, clicked: false };
  }

  async function clickAshbyApplyEntry() {
    const controls = queryAllDeep(
      "a, button, [role='button'], input[type='button'], input[type='submit']"
    ).filter((el) => isElVisible(el) && isElEnabled(el));
    const applyBtn = controls.find((el) => {
      const t = elActionText(el).trim();
      return /^(apply|apply now|apply for this job|start application)$/i.test(t);
    });
    if (applyBtn) {
      scrollElIntoView(applyBtn);
      safeClick(applyBtn);
      await sleep(1200);
      return { ok: true, clicked: true, text: elActionText(applyBtn) || "Apply" };
    }
    if (probeApplicationForm().isApplicationForm || /\/application|\/apply/i.test(location.href)) {
      return { ok: true, clicked: false, alreadyOpen: true, text: "ashby apply" };
    }
    return { ok: false, clicked: false };
  }

  async function clickLeverApplyEntry() {
    const controls = queryAllDeep(
      "a, button, [role='button'], input[type='button'], input[type='submit']"
    ).filter((el) => isElVisible(el) && isElEnabled(el));
    const applyBtn = controls.find((el) => {
      const t = elActionText(el).trim();
      return /^(apply|apply now|apply for this job)$/i.test(t);
    });
    if (applyBtn) {
      scrollElIntoView(applyBtn);
      safeClick(applyBtn);
      await sleep(1200);
      return { ok: true, clicked: true, text: elActionText(applyBtn) || "Apply" };
    }
    if (
      probeApplicationForm().isApplicationForm ||
      /\/apply|application-form/i.test(location.href) ||
      document.querySelector("form#application-form, .application-form, form[action*='apply']")
    ) {
      return { ok: true, clicked: false, alreadyOpen: true, text: "lever apply" };
    }
    return { ok: false, clicked: false };
  }

  /**
   * One fixed step that opens the application form on a known job page (knownFormOpener).
   * Never submits. @returns {{ok: boolean, opened: boolean, text?: string, navigateUrl?: string}}
   */
  /**
   * Apply-labelled anchors on a job-board listing (SkipTheDrive / SimplyHired / Built In) —
   * the runner picks the employer URL from these (job-board-apply.js). Read-only, no clicks.
   */
  function listApplyAnchors() {
    const out = [];
    for (const el of queryAllDeep("a[href]")) {
      const text = elActionText(el);
      if (!/apply/i.test(text)) continue;
      out.push({ text: text.slice(0, 80), href: String(el.href || ""), visible: isElVisible(el) });
      if (out.length >= 60) break;
    }
    return out;
  }

  /**
   * Every http(s) <a href> of this frame (text, absolute href, visible) for the Himalayas
   * employer route (himalayas-employer-route.js: company website, careers link, posting by
   * title). Read-only, no clicks.
   */
  function listPageLinks() {
    const out = [];
    for (const el of queryAllDeep("a[href]")) {
      const href = String(el.href || "");
      if (!/^https?:/i.test(href)) continue;
      const text = elActionText(el) || cleanLabelText(el.textContent || "");
      out.push({ text: String(text || "").slice(0, 160), href, visible: isElVisible(el) });
      if (out.length >= 600) break;
    }
    return out;
  }

  // @pure-begin job-location-read (tests/job-location-read.test.js runs this block alone)
  /**
   * Employer job page location (2026-11-29, rows #82 Everway "Remote- UK", #128 Instacart
   * "Canada - Remote"): short location lines under the title / in the header, the title and
   * the visible text, from this document and its same-origin iframes (Greenhouse embeds on the
   * employer's careers site). Cross-origin frames answer for themselves. Read-only, no clicks.
   * The runner classifies it (job-prefilter.js detectNonUsEmployerPage) before the first fill.
   */
  const JOB_LOCATION_SELECTORS = [
    "[data-automation-id='locations']", // Workday
    ".posting-categories .location", // Lever
    ".posting-headline .location",
    ".job__location", // Greenhouse job-boards
    ".location", // Greenhouse classic #header .location
    "[class*='location' i]", // Ashby, generic
    "[data-testid*='location' i]",
    "[data-qa*='location' i]",
    "[itemprop='jobLocation']",
    "[data-ui='job-location']"
  ];
  const LOCATION_HEADING_SELECTOR = "h2, h3, h4, h5, dt, strong, b";
  const LOCATION_SKIP_ANCESTORS =
    "form, select, option, datalist, label, button, nav, footer, [role='listbox'], [role='option'], [role='combobox']";

  function locationLineText(el) {
    let t = "";
    try {
      t = String(el?.innerText || el?.textContent || "");
    } catch {
      t = "";
    }
    return t.replace(/\s+/g, " ").replace(/^\s*(?:job\s+)?locations?\s*:?\s*/i, "").trim();
  }

  function usableLocationEl(el, isOtherJobs) {
    if (!el) return false;
    try {
      if (el.closest?.(LOCATION_SKIP_ANCESTORS)) return false;
      if (el.querySelector?.("input, select, textarea")) return false;
      if (typeof el.getClientRects === "function" && el.getClientRects().length === 0) return false;
      if (typeof isOtherJobs === "function" && isOtherJobs(el)) return false;
    } catch {
      return false;
    }
    return true;
  }

  function readJobLocation(doc, { isOtherJobs = null, depth = 0 } = {}) {
    const out = { locations: [], title: "", text: "" };
    if (!doc) return out;
    const seenEls = new Set();
    const add = (line) => {
      const s = String(line || "").trim();
      if (s.length < 2 || s.length > 160 || out.locations.includes(s)) return;
      if (out.locations.length < 8) out.locations.push(s);
    };
    for (const sel of JOB_LOCATION_SELECTORS) {
      let els = [];
      try {
        els = Array.from(doc.querySelectorAll(sel) || []);
      } catch {
        els = [];
      }
      for (const el of els.slice(0, 20)) {
        if (seenEls.has(el)) continue;
        seenEls.add(el);
        if (!usableLocationEl(el, isOtherJobs)) continue;
        add(locationLineText(el));
      }
    }
    // Ashby / generic: a "Location" heading followed by the value.
    let heads = [];
    try {
      heads = Array.from(doc.querySelectorAll(LOCATION_HEADING_SELECTOR) || []);
    } catch {
      heads = [];
    }
    for (const h of heads.slice(0, 200)) {
      const ht = String(h?.textContent || "").replace(/\s+/g, " ").trim();
      if (!/^(?:job\s+)?locations?\s*:?$/i.test(ht)) continue;
      const next = h.nextElementSibling;
      if (next && usableLocationEl(next, isOtherJobs)) add(locationLineText(next));
    }
    try {
      const h1 = doc.querySelector?.("h1");
      out.title = [String(h1?.textContent || "").replace(/\s+/g, " ").trim(), String(doc.title || "").trim()]
        .filter(Boolean)
        .join(" | ")
        .slice(0, 300);
    } catch {
      out.title = "";
    }
    try {
      out.text = String(doc.body?.innerText || doc.body?.textContent || "").slice(0, 40000);
    } catch {
      out.text = "";
    }
    if (depth < 2) {
      let frames = [];
      try {
        frames = Array.from(doc.querySelectorAll("iframe") || []);
      } catch {
        frames = [];
      }
      for (const f of frames.slice(0, 10)) {
        let inner = null;
        try {
          inner = f.contentDocument; // null / throws when cross-origin
        } catch {
          inner = null;
        }
        if (!inner || inner === doc) continue;
        const sub = readJobLocation(inner, { isOtherJobs, depth: depth + 1 });
        for (const l of sub.locations) add(l);
        if (sub.text) out.text = `${out.text}\n${sub.text}`.slice(0, 60000);
        if (!out.title && sub.title) out.title = sub.title;
      }
    }
    return out;
  }
  // @pure-end job-location-read

  // @pure-begin simplyhired-quick-apply (tests/simplyhired-quick-apply.test.js runs this block alone)
  /**
   * SimplyHired listing → hosted Indeed Apply (row #83, 2026-11-29). "Quick Apply" / "Apply Now"
   * are <a href="https://www.simplyhired.com/out?r=…">; the r= token is per render, so the live
   * link is clicked (a stored /out URL lands on the homepage). Signed out, a modal "Ready to take
   * the next step? Create account or sign in before applying. We are partnering with Indeed…"
   * offers "Sign In or Sign Up", which signs in silently through the Indeed session; then Quick
   * Apply goes to smartapply.indeed.com (hosted Indeed Apply).
   */
  const SH_SIGNIN_PROMPT_RE =
    /ready to take the next step|create (an )?account or sign in before applying|partnering with indeed/i;
  const SH_SIGNIN_BUTTON_RE = /^sign\s*in\s*(or|\/|&)\s*sign\s*up$/i;
  const SH_APPLY_LABELS = [/^quick\s*apply$/i, /^apply\s*now$/i, /^apply$/i];

  function shText(text) {
    return String(text || "").replace(/\s+/g, " ").trim();
  }

  function isSimplyHiredSignInPrompt(text) {
    return SH_SIGNIN_PROMPT_RE.test(shText(text));
  }

  function isSimplyHiredSignInButton(text) {
    return SH_SIGNIN_BUTTON_RE.test(shText(text));
  }

  /** SimplyHired's own outbound apply hop (/out?r=…). */
  function isSimplyHiredOutHref(href) {
    try {
      const u = new URL(String(href || ""));
      return (
        /^https?:$/i.test(u.protocol) &&
        /(^|\.)simplyhired\.(com|ca|co\.uk|com\.au)$/i.test(u.hostname) &&
        /^\/out\/?$/i.test(u.pathname)
      );
    } catch {
      return false;
    }
  }

  /**
   * Index of the listing's own Quick Apply / Apply Now link, or -1.
   * @param {{text?: string, href?: string, visible?: boolean, otherJob?: boolean}[]} cands
   */
  function pickSimplyHiredQuickApply(cands) {
    const list = Array.isArray(cands) ? cands : [];
    for (const label of SH_APPLY_LABELS) {
      const i = list.findIndex(
        (c) => c && c.visible !== false && !c.otherJob && label.test(shText(c.text)) && isSimplyHiredOutHref(c.href)
      );
      if (i >= 0) return i;
    }
    return -1;
  }
  // @pure-end simplyhired-quick-apply

  /**
   * One SimplyHired step (runner message simplyhired_quick_apply): the sign-in modal's
   * "Sign In or Sign Up" (only when allowSignIn), else the live Quick Apply link. Never types
   * credentials: a visible password field returns login_form for the runner to stop on.
   */
  function simplyHiredQuickApplyStep({ allowSignIn = true } = {}) {
    if (!/(^|\.)simplyhired\./i.test(location.hostname)) return { ok: false, action: "none" };
    const bodyText = String(document.body?.innerText || "");
    const dialogs = queryAllDeep('[role="dialog"], [aria-modal="true"], dialog[open], [class*="modal" i]').filter(
      (d) => isElVisible(d) && isSimplyHiredSignInPrompt(d.innerText || d.textContent || "")
    );
    const promptRoots = dialogs.length ? dialogs : isSimplyHiredSignInPrompt(bodyText) ? [document] : [];
    for (const rootEl of promptRoots) {
      const btn = queryAllDeep("button, a, [role='button']", rootEl).find(
        (el) => isElVisible(el) && isElEnabled(el) && isSimplyHiredSignInButton(elActionText(el))
      );
      if (!btn) continue;
      if (!allowSignIn) return { ok: true, action: "signin_again", text: elActionText(btn) };
      scrollElIntoView(btn);
      safeClick(btn);
      return { ok: true, action: "signin", clicked: true, text: elActionText(btn) };
    }
    if (queryAllDeep('input[type="password"]').some((el) => isElVisible(el))) {
      return { ok: true, action: "login_form" };
    }
    const anchors = queryAllDeep("a[href]");
    const cands = anchors.map((el) => ({
      text: elActionText(el),
      href: typeof el.href === "string" ? el.href : "",
      visible: isElVisible(el),
      otherJob: isOtherJobControl(el)
    }));
    const i = pickSimplyHiredQuickApply(cands);
    if (i < 0) return { ok: true, action: "none" };
    const el = anchors[i];
    try {
      el.setAttribute("target", "_self"); // keep the hop in the apply tab
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
    scrollElIntoView(el);
    safeClick(el);
    return { ok: true, action: "quick_apply", clicked: true, text: cands[i].text || "Quick Apply" };
  }

  // @pure-begin indeed-resume-swap (tests/indeed-resume-swap.test.js runs this block alone)
  /**
   * SmartApply resume swap (row #83, 2026-11-29): Review may show an OLD stored resume. Path:
   * Review "Edit resume" → resume-selection "Resume options" → "Upload a different file" (file
   * input) → Continue → Review. The runner decides (indeed-resume.js); these read the page.
   */
  const IR_EDIT_RESUME_RE = /^(edit\s+(your\s+)?(resume|cv|résumé)|(resume|cv)\s*[-–:]?\s*edit|change\s+(your\s+)?(resume|cv))$/i;
  const IR_RESUME_OPTIONS_RE = /^(resume|cv)\s+options$/i;
  const IR_UPLOAD_DIFFERENT_RE = /^(upload\s+(a\s+)?(different|new|another)\s+(file|resume|cv)|replace\s+(file|resume))$/i;
  const IR_REVIEW_TEXT_RE = /please review your application|review your application/i;
  const IR_SELECTION_TEXT_RE = /resume options|upload a different file|add a resume for the employer/i;

  function irText(text) {
    return String(text || "").replace(/\s+/g, " ").trim();
  }

  /** Resume-like file names in page text ("Jordan Avery_Resume.pdf"). */
  function fileNamesInText(text) {
    const out = [];
    const re = /([^\n\r\t"<>|\/:*?]{1,160}?\.(?:pdf|docx?|rtf|txt))(?![a-z0-9])/gi;
    let m;
    while ((m = re.exec(String(text || "")))) {
      const name = irText(m[1]);
      if (name && !out.includes(name)) out.push(name);
    }
    return out;
  }

  // eslint-disable-next-line no-unused-vars -- mirrored module copy, loaded by the parity / unit tests
  function isEditResumeLabel(text) {
    return IR_EDIT_RESUME_RE.test(irText(text));
  }

  /** "review" | "selection" | "" from the frame's own URL path and text. */
  function indeedResumeFrameKind(pathname, text) {
    const p = String(pathname || "");
    const t = irText(text);
    if (/\/resume-selection-module\b/i.test(p) || IR_SELECTION_TEXT_RE.test(t)) return "selection";
    if (/\/review-module\b/i.test(p) || IR_REVIEW_TEXT_RE.test(t)) return "review";
    return "";
  }
  // @pure-end indeed-resume-swap

  function irClickFirst(re) {
    const el = queryAllDeep('button, a, [role="button"], [role="menuitem"], label').find(
      (node) => isElVisible(node) && isElEnabled(node) && re.test(irText(elActionText(node)))
    );
    if (!el) return "";
    scrollElIntoView(el);
    safeClick(el);
    return irText(elActionText(el)) || "clicked";
  }

  /**
   * One SmartApply resume step in this frame (runner message indeed_resume_step).
   * op "read" → {kind, names}; "open_edit" → click Edit resume on Review; "upload" → set the
   * row's resume on the selection page's file input (opening Resume options / Upload a
   * different file first when needed); "continue" → click Continue on the selection page.
   */
  async function indeedResumeStep(op, resumeDoc) {
    if (!/(^|\.)indeed\.com$/i.test(location.hostname)) return { ok: false, kind: "" };
    const text = String(document.body?.innerText || "");
    const kind = indeedResumeFrameKind(location.pathname, text);
    if (op === "read") return { ok: true, kind, names: fileNamesInText(text) };
    if (op === "open_edit") {
      if (kind !== "review") return { ok: true, kind };
      const clicked = irClickFirst(IR_EDIT_RESUME_RE);
      return { ok: true, kind, clicked: Boolean(clicked), text: clicked };
    }
    if (op === "continue") {
      if (kind !== "selection") return { ok: true, kind };
      const btn = queryAllDeep(ACTION_CONTROL_SEL).find(
        (el) => isElVisible(el) && isElEnabled(el) && classifyActionButton(elActionText(el)) === "next"
      );
      if (!btn) return { ok: true, kind, clicked: false };
      scrollElIntoView(btn);
      safeClick(btn);
      return { ok: true, kind, clicked: true, text: elActionText(btn) };
    }
    if (op === "upload") {
      if (kind !== "selection") return { ok: true, kind };
      const file =
        resumeDoc?.base64 && base64ToFile(resumeDoc.base64, resumeDoc.fileName || "Resume.pdf", resumeDoc.mimeType);
      if (!file) return { ok: false, kind, error: "no resume file" };
      const input = queryAllDeep('input[type="file"]').find((el) => !el.disabled);
      if (input) {
        pendingUploadFile = file;
        pendingUploadKind = "resume";
        const set = setFileOnInput(input, file);
        await sleep(2500);
        const uploaded = Boolean(set) && input.files?.[0]?.name === file.name;
        const shown = String(document.body?.innerText || "").toLowerCase().includes(file.name.toLowerCase());
        return { ok: true, kind, uploaded, shown, fileName: file.name };
      }
      const different = irClickFirst(IR_UPLOAD_DIFFERENT_RE);
      if (different) return { ok: true, kind, clicked: "upload_different" };
      const options = irClickFirst(IR_RESUME_OPTIONS_RE);
      if (options) return { ok: true, kind, clicked: "options" };
      return { ok: true, kind, clicked: "" };
    }
    return { ok: false, kind };
  }

  /** Href of a control or of its link ancestor ("" when none). */
  function controlHref(el) {
    const a = el?.closest?.("a[href]") || (el?.tagName === "A" ? el : null);
    return a ? a.href || a.getAttribute("href") || "" : "";
  }

  /** A control that only leads to Himalayas' sign-up / login page (signed-out Apply now). */
  function isBoardSignInControl(el) {
    return /(^|\.)himalayas\.app$/i.test(location.hostname) && isHimalayasSignInHref(controlHref(el));
  }

  /**
   * Himalayas listing whose Apply now is the signed-out sign-up link (no /apply/<id> link on the
   * page): that control, else null.
   */
  function himalayasSignInApplyControl() {
    if (knownFormOpener(location.href)?.kind !== "himalayas-apply") return null;
    const applyHrefs = queryAllDeep('a[href*="/apply/"]').map((a) => a.href || a.getAttribute("href") || "");
    if (pickHimalayasApplyHref(applyHrefs)) return null;
    return (
      queryAllDeep("a[href], button, [role='button']").find(
        (el) =>
          isElVisible(el) &&
          /^\s*apply(\s+now)?\b/i.test(elActionText(el) || "") &&
          isHimalayasSignInHref(controlHref(el))
      ) || null
    );
  }

  /** The employer's address behind this board page's Apply link, else "". */
  function listingApplyUrl() {
    if (window.top !== window) return "";
    const links = queryAllDeep("a[href]")
      .filter((el) => isElVisible(el) && !isOtherJobControl(el))
      .map((el) => ({ text: elActionText(el), href: el.href || "" }));
    return pickListingApplyUrl(location.href, links);
  }

  async function openKnownApplicationForm() {
    const opener = knownFormOpener(location.href);
    if (!opener) return { ok: false, opened: false };
    const navigate = (url, text) => {
      setTimeout(() => location.assign(url), 150);
      return { ok: true, opened: true, text, navigateUrl: url };
    };
    const visibleControls = () =>
      queryAllDeep("button, a, [role='button'], input[type='button']").filter(
        (el) => isElVisible(el) && isElEnabled(el)
      );
    if (opener.kind === "navigate") return navigate(opener.url, "Workable apply form");
    if (opener.kind === "indeed-preflight") {
      // Prefer the explicit "Continue to employer questions" label over a bare "Continue".
      const controls = visibleControls();
      const label = (el) => elActionText(el) || el.value || "";
      const btn =
        controls.find((el) => /employer|questions/i.test(label(el)) && isIndeedPreflightContinueText(label(el))) ||
        controls.find((el) => isIndeedPreflightContinueText(label(el)));
      if (!btn) return { ok: false, opened: false };
      scrollElIntoView(btn);
      safeClick(btn);
      await sleep(1200);
      return { ok: true, opened: true, clicked: true, text: label(btn) || "Continue to employer questions" };
    }
    if (opener.kind === "zoho-interested") {
      const btn = visibleControls().find((el) =>
        isZohoInterestedText(elActionText(el) || el.value || "")
      );
      if (!btn) return { ok: false, opened: false };
      scrollElIntoView(btn);
      safeClick(btn);
      await sleep(1200);
      return { ok: true, opened: true, text: elActionText(btn) || "I'm interested" };
    }
    if (opener.kind === "himalayas-apply") {
      const readHref = () =>
        pickHimalayasApplyHref(
          queryAllDeep('a[href*="/apply/"]').map((a) => a.href || a.getAttribute("href") || "")
        );
      let href = readHref();
      // Signed out: Apply now only opens Himalayas' sign-up page — do not click it.
      if (!href && himalayasSignInApplyControl()) {
        return { ok: false, opened: false, blockedReason: HIMALAYAS_SIGNIN_REASON };
      }
      if (!href) {
        const applyNow = visibleControls().find((el) =>
          /^\s*apply(\s+now)?\s*$/i.test(elActionText(el) || "")
        );
        if (applyNow) {
          scrollElIntoView(applyNow);
          safeClick(applyNow);
          for (let i = 0; i < 10 && !href; i += 1) {
            await sleep(400);
            href = readHref();
          }
        }
      }
      if (href) return navigate(href, "I'm ready to apply");
      return { ok: false, opened: false };
    }
    return { ok: false, opened: false };
  }

  async function clickEasyApplyEntry() {
    // Hosted "Apply with Indeed" on viewjob (React Native Web anchor, no button role): open its
    // smartapply href in this same tab, before any generic apply-host matching.
    const smartApply = openIndeedSmartApply();
    if (smartApply.clicked) return smartApply;
    // SmartApply preflight check: "Continue to employer questions" opens the questions modules.
    if (knownFormOpener(location.href)?.kind === "indeed-preflight") {
      const preflight = await openKnownApplicationForm();
      if (preflight.clicked) return preflight;
    }
    // A board page that links to the employer's form: the runner opens that address in this tab.
    const listingUrl = Number(probeApplicationForm().identityFields || 0) < 2 ? listingApplyUrl() : "";
    if (listingUrl) {
      return { ok: true, clicked: true, noClick: true, text: "Apply", followExternal: true, externalUrl: listingUrl };
    }
    if (isWorkdayPage()) {
      return clickWorkdayApplyEntry();
    }
    if (isGreenhousePage()) {
      return clickGreenhouseApplyEntry();
    }
    if (isAshbyPage()) {
      return clickAshbyApplyEntry();
    }
    if (isLeverPage()) {
      return clickLeverApplyEntry();
    }
    if (isJobgetherPage()) {
      return clickJobgetherApplyEntry();
    }
    // Dice / DHI web components first (stable hosts), then generic Easy Apply labels.
    const hosts = [
      ...queryAllDeep("apply-button-wc, dhi-apply-button, dice-apply-button"),
      ...queryAllDeep(
        "[class*='apply-button-wc'], [class*='easy-apply'], [data-cy*='apply'], [data-testid*='apply']"
      )
    ];
    const seenHosts = new Set();
    for (const host of hosts) {
      if (!host || seenHosts.has(host)) continue;
      seenHosts.add(host);
      const root = host.shadowRoot;
      const shadowButtons = root
        ? [...root.querySelectorAll("button, a, [role='button']")]
        : [];
      const target =
        shadowButtons.find((el) => /apply/i.test(elActionText(el) || host.textContent || "")) ||
        shadowButtons[0];
      if (target && (isElVisible(target) || isElVisible(host))) {
        scrollElIntoView(host);
        safeClick(target);
        await sleep(1200);
        return { ok: true, clicked: true, text: elActionText(target) || "Easy Apply" };
      }
      if (isElVisible(host) && /apply/i.test(elActionText(host) || host.textContent || "")) {
        scrollElIntoView(host);
        safeClick(host);
        await sleep(1200);
        return { ok: true, clicked: true, text: "Easy Apply" };
      }
    }
    // On Dice wizard pages, a primary CTA may already be Next/Continue rather than Apply.
    if (/dice\.com\/job-applications\//i.test(location.href)) {
      const wizardAction = findActionButton();
      if (wizardAction && wizardAction.type !== "submit") {
        return { ok: true, clicked: false, text: wizardAction.text || "", alreadyOpen: true };
      }
      if (probeApplicationForm().isApplicationForm) {
        return { ok: true, clicked: false, text: "wizard", alreadyOpen: true };
      }
    }
    const controls = queryAllDeep("button, a, [role='button']").filter(
      (el) => isElVisible(el) && isElEnabled(el) && !isOtherJobControl(el) && !isBoardSignInControl(el)
    );
    if (isIndeedPage()) {
      const indeedTarget = controls.find((el) => {
        const blob = [
          el.id,
          el.getAttribute?.("data-testid"),
          el.getAttribute?.("aria-label"),
          elActionText(el)
        ].join(" ");
        return /indeedApplyButton|apply now|easily apply|continue to apply|apply on indeed/i.test(blob);
      });
      if (indeedTarget) {
        const href = indeedTarget.href || indeedTarget.getAttribute?.("formaction") || "";
        if (href && !isSameSiteApplyUrl(href, "indeed")) {
          return {
            ok: false,
            clicked: false,
            externalRedirect: true,
            externalUrl: new URL(href, location.href).toString()
          };
        }
        scrollElIntoView(indeedTarget);
        safeClick(indeedTarget);
        await sleep(1200);
        return { ok: true, clicked: true, text: elActionText(indeedTarget) || "Apply now" };
      }
    }
    const preferred = controls.find((el) =>
      /easy apply|1-?click apply|one-?click apply|quick apply/i.test(elActionText(el))
    );
    const target = preferred || controls.find((el) => EASY_ENTRY_RE.test(elActionText(el)));
    if (!target) return { ok: false, clicked: false };
    scrollElIntoView(target);
    safeClick(target);
    await sleep(1200);
    return { ok: true, clicked: true, text: elActionText(target) };
  }

  function stepSignature() {
    const scope = getApplyScope();
    const heading = cleanLabelText(
      scope.querySelector?.('h1, h2, h3, [role="heading"], legend')?.textContent || ""
    );
    const fields = queryAllDeep("input, textarea, select", scope).length || 0;
    const wd = isWorkdayPage() ? detectWorkdayWizardState()?.current || "" : "";
    return `${location.href}|${wd}|${heading}|${fields}`;
  }

  function getApplyActionSnapshot() {
    const probe = probeApplicationForm();
    const success = detectApplySuccess();
    const alreadyText = detectAlreadyApplied();
    const alreadyApplied = Boolean(success.alreadyApplied) || Boolean(alreadyText);
    const emailVerification = detectGreenhouseEmailVerification();
    const workdayWizard = isWorkdayPage() ? detectWorkdayWizardState() : null;
    let action = findActionButton();
    // Jobgether job page (/offer/…): the only valid step is the external APPLY link to the
    // employer ATS. Its hidden "report this job" modal (expired / fake / advertisement radios)
    // must never be treated as an application form or submitted.
    if (isJobgetherPage() && /\/offer\//i.test(location.pathname)) {
      probe.isApplicationForm = false;
      probe.fillableCount = 0;
      action = { type: "entry", el: null, text: "APPLY" };
    }
    // Himalayas job page: never the form itself. Signed in, Apply now opens a dialog ("Generate resume /
    // cover letter with AI", "I'm ready to apply") that looked like an upload form with a Submit (2026-12-25).
    if (knownFormOpener(location.href)?.kind === "himalayas-apply") {
      probe.isApplicationForm = false;
      probe.fillableCount = 0;
      if (action && action.type !== "entry") action = { type: "entry", el: action.el, text: "Apply now" };
    }
    // Any other board page whose Apply is a link to the employer: an entry, never a form or a Submit.
    if (Number(probe.identityFields || 0) < 2 && listingApplyUrl()) {
      probe.isApplicationForm = false;
      probe.fillableCount = 0;
      action = { type: "entry", el: null, text: "Apply" };
    }
    // Indeed viewjob: the hosted "Apply with Indeed" anchor (smartapply) is the entry; the
    // page's search / alert inputs are not the application form.
    const indeedSmartApply = findIndeedSmartApplyAnchor();
    if (indeedSmartApply) {
      probe.isApplicationForm = false;
      probe.fillableCount = 0;
      action = {
        type: "entry",
        el: indeedSmartApply.el,
        text: elActionText(indeedSmartApply.el) || "Apply with Indeed"
      };
    }
    // Himalayas signed out: Apply now is a sign-up link, not a Submit / entry (2026-12-03).
    if (himalayasSignInApplyControl()) {
      probe.isApplicationForm = false;
      probe.fillableCount = 0;
      probe.blockedReason = probe.blockedReason || HIMALAYAS_SIGNIN_REASON;
      if (action && isBoardSignInControl(action.el)) action = null;
    }
    // On a job listing (not the form yet), "Apply" / "Apply now" is an entry
    // control — not the final submit. Remap so the SW can click through.
    if (action?.type === "submit" && !probe.isApplicationForm) {
      const t = action.text || elActionText(action.el);
      if (EASY_ENTRY_RE.test(t)) {
        action = { type: "entry", el: action.el, text: t };
      }
    }
    return {
      ok: true,
      href: location.href,
      signature: stepSignature(),
      isApplicationForm: Boolean(probe.isApplicationForm),
      site: applyPageSite(),
      workdayWizard,
      fillableCount: Number(probe.fillableCount || 0),
      blockedReason: probe.blockedReason || "",
      validationReason: probe.validationReason || "",
      jobUnavailable: probe.jobUnavailable || "",
      applySuccess: Boolean(success.ok) || alreadyApplied,
      applySuccessText: success.text || alreadyText || "",
      alreadyApplied,
      emailVerification: Boolean(emailVerification.ok),
      emailVerificationText: emailVerification.text || "",
      action: describeAction(action),
      applyUrls: probe.applyUrls || []
    };
  }

  async function clickApplyAction(preferredType = "", { autoSubmit = false } = {}) {
    const before = getApplyActionSnapshot();
    let action = findActionButton();
    if (preferredType === "entry") {
      const entryRes = await clickEasyApplyEntry();
      await sleep(400);
      return {
        ok: Boolean(entryRes?.clicked || entryRes?.alreadyOpen),
        clicked: Boolean(entryRes?.clicked),
        isSubmit: false,
        externalRedirect: Boolean(entryRes?.externalRedirect),
        followExternal: Boolean(entryRes?.followExternal),
        externalUrl: entryRes?.externalUrl || "",
        action: entryRes?.clicked || entryRes?.alreadyOpen
          ? { type: "entry", text: entryRes.text || "" }
          : null,
        before,
        after: getApplyActionSnapshot()
      };
    }
    if (preferredType) {
      // Search dense scope first, then full document (Dice footer Submit).
      const roots = [];
      const scopeEl = getApplyScope();
      if (scopeEl) roots.push(scopeEl);
      if (scopeEl !== document) roots.push(document);
      let match = null;
      for (const root of roots) {
        const buttons = queryAllDeep(ACTION_CONTROL_SEL, root).filter((el) => {
          if (isPagerControl(el)) return false;
          if (isOtherJobControl(el)) return false;
          const text = elActionText(el);
          if (preferredType === "submit" && looksLikeSubmitControl(el, text)) return isElVisible(el);
          return isElVisible(el) && isElEnabled(el);
        });
        match = buttons.find((btn) => {
          const text = elActionText(btn);
          const cls = classifyActionButton(text);
          if (preferredType === "entry") return EASY_ENTRY_RE.test(text);
          if (preferredType === "submit") return cls === "submit" || looksLikeSubmitControl(btn, text);
          return cls === preferredType;
        });
        if (match) break;
      }
      if (match) {
        action = {
          type: preferredType,
          el: match,
          text: elActionText(match)
        };
      }
    }
    // Remap listing-page Apply → entry (same as snapshot).
    if (action?.type === "submit" && !before.isApplicationForm) {
      const t = action.text || elActionText(action.el);
      if (EASY_ENTRY_RE.test(t)) {
        action = { type: "entry", el: action.el, text: t };
      }
    }
    if (!action) {
      return { ok: false, clicked: false, before, after: before };
    }
    if (action.el && isOtherJobControl(action.el)) {
      return {
        ok: false,
        clicked: false,
        blockedReason: "That control opens another job listing, so it was not clicked.",
        action: describeAction(action),
        before,
        after: before
      };
    }
    const actionHref =
      action.el?.href ||
      action.el?.getAttribute?.("formaction") ||
      action.el?.closest?.("form")?.getAttribute?.("action") ||
      "";
    const pageSite = applyPageSite();
    if (pageSite === "indeed" && actionHref && !isSameSiteApplyUrl(actionHref, "indeed")) {
      return {
        ok: false,
        clicked: false,
        externalRedirect: true,
        externalUrl: new URL(actionHref, location.href).toString(),
        action: describeAction(action),
        before,
        after: before
      };
    }
    // Self-ID: never move on with a decline box ticked or an EEO pick left unmatched.
    if (action.type === "next" || action.type === "review" || action.type === "submit") {
      const eeoReason = detectEeoSelfIdIssue();
      if (eeoReason) {
        return {
          ok: false,
          clicked: false,
          isSubmit: action.type === "submit",
          submitted: false,
          eeoBlocked: true,
          blockedReason: eeoReason,
          action: describeAction(action),
          before,
          after: before
        };
      }
    }
    // Final submit: only click when autoSubmit is explicitly enabled.
    if (action.type === "submit") {
      if (!autoSubmit) {
        return {
          ok: true,
          clicked: false,
          isSubmit: true,
          submitted: false,
          action: describeAction(action),
          before,
          after: before
        };
      }
      // Adapter-covered boards may auto-submit. Generic / off-host stops before Submit.
      if (
        pageSite === "generic" ||
        (pageSite === "indeed" && !isIndeedPage()) ||
        (pageSite === "workday" && !isWorkdayPage()) ||
        (pageSite === "greenhouse" && !isGreenhousePage()) ||
        (pageSite === "ashby" && !isAshbyPage()) ||
        (pageSite === "lever" && !isLeverPage()) ||
        (actionHref && !isSameSiteApplyUrl(actionHref, pageSite))
      ) {
        return {
          ok: false,
          clicked: false,
          isSubmit: true,
          submitted: false,
          blockedReason: "Automatic submission is not allowed on this page.",
          action: describeAction(action),
          before,
          after: before
        };
      }
      const blockedReason = detectPageBlocker();
      if (blockedReason) {
        return {
          ok: false,
          clicked: false,
          isSubmit: true,
          submitted: false,
          blockedReason,
          action: describeAction(action),
          before,
          after: before
        };
      }
      const validationReason = detectValidationIssue();
      if (validationReason) {
        return {
          ok: false,
          clicked: false,
          isSubmit: true,
          submitted: false,
          validationReason,
          action: describeAction(action),
          before,
          after: before
        };
      }
      scrollElIntoView(action.el);
      safeClick(action.el);
      await sleep(800);
      return {
        ok: true,
        clicked: true,
        isSubmit: true,
        submitted: true,
        action: describeAction(action),
        before,
        after: getApplyActionSnapshot()
      };
    }
    scrollElIntoView(action.el);
    safeClick(action.el);
    await sleep(400);
    return {
      ok: true,
      clicked: true,
      isSubmit: false,
      action: describeAction(action),
      before,
      after: getApplyActionSnapshot()
    };
  }

  async function waitForStepChange(prevSig, timeoutMs = 12000) {
    const start = Date.now();
    const prevHref = location.href;
    while (Date.now() - start < timeoutMs) {
      await sleep(350);
      if (location.href !== prevHref) {
        await sleep(500);
        return true;
      }
      if (stepSignature() !== prevSig) {
        await sleep(300);
        return true;
      }
    }
    return false;
  }

  async function requestAnswersFromSw(questions, profileId, jobMeta, site) {
    try {
      const res = await chrome.runtime.sendMessage({
        type: "easy_apply_answer_questions",
        questions,
        profileId,
        jobMeta,
        site
      });
      return Array.isArray(res?.answers) ? res.answers : [];
    } catch {
      return [];
    }
  }

  async function requestChoiceAnswersFromSw(questions, profileId, site = "") {
    try {
      const res = await chrome.runtime.sendMessage({
        type: "easy_apply_choice_answers",
        questions,
        profileId,
        site
      });
      return Array.isArray(res?.answers) ? res.answers : [];
    } catch {
      return [];
    }
  }

  async function runEasyApply({
    applicantInfo = {},
    uploadFiles = {},
    credentials = {},
    profileId = "",
    jobMeta = {},
    site = "generic",
    autoSubmit = false,
    maxSteps = 12,
    workHistory = [],
    educationHistory = []
  } = {}) {
    const summary = {
      ok: true,
      site,
      steps: 0,
      filled: 0,
      uploaded: 0,
      aiFilled: 0,
      answered: 0,
      status: "",
      detail: ""
    };

    const goneAtStart = detectJobUnavailable();
    if (goneAtStart) {
      summary.status = "unavailable";
      summary.detail = goneAtStart;
      return summary;
    }

    if (isWorkdayPage() || site === "workday") {
      showAutofillToast(
        autoSubmit
          ? "Workday: filling known fields, then Submit (Allow auto submit is on)."
          : "Workday: filling known fields; stops before Submit until you enable Allow auto submit.",
        { variant: "info", ms: 4500 }
      );
    }
    const successAtStart = detectApplySuccess();
    if (successAtStart.ok) {
      summary.status = "submitted";
      summary.detail = successAtStart.text || "Your application is on its way";
      return summary;
    }
    if (detectPageBlocker()) {
      summary.status = "needs_review";
      summary.detail = detectPageBlocker();
      return summary;
    }

    // Open the apply modal if we're still on the job listing view.
    let probe = probeApplicationForm();
    if (!probe.isApplicationForm) {
      await clickEasyApplyEntry();
      probe = probeApplicationForm();
      if (detectPageBlocker()) {
        summary.status = "needs_review";
        summary.detail = detectPageBlocker();
        return summary;
      }
    }

    let noAdvance = 0;
    for (let step = 0; step < maxSteps; step += 1) {
      const goneNow = detectJobUnavailable();
      if (goneNow) {
        summary.status = "unavailable";
        summary.detail = goneNow;
        return summary;
      }
      if (detectPageBlocker()) {
        summary.status = "needs_review";
        summary.detail = detectPageBlocker();
        return summary;
      }

      const fillRes = await autofillApplication(applicantInfo, uploadFiles, credentials, {
        workHistory,
        educationHistory
      });
      summary.filled += Number(fillRes.filledCount || 0);
      summary.uploaded += Number(fillRes.uploadedCount || 0);

      // Reuse stored answers for novel dropdown/checkbox/radio questions.
      const choiceQuestions = Array.isArray(fillRes.unmatchedChoiceQuestions)
        ? fillRes.unmatchedChoiceQuestions
        : [];
      if (choiceQuestions.length) {
        const choiceAnswers = await requestChoiceAnswersFromSw(choiceQuestions, profileId, site);
        if (choiceAnswers.length) {
          const r = await fillChoiceAnswers(choiceAnswers);
          summary.filled += Number(r.filledCount || 0);
        }
      }

      // Free-text questions are always answered fresh by AI (role/JD specific).
      const questions = Array.isArray(fillRes.unmatchedQuestions) ? fillRes.unmatchedQuestions : [];
      if (questions.length) {
        const answers = await requestAnswersFromSw(questions, profileId, jobMeta, site);
        if (answers.length) {
          const r = await fillAiAnswers(answers);
          summary.aiFilled += Number(r.filledCount || 0);
          summary.answered += answers.length;
        }
      }
      summary.steps = step + 1;

      const action = findActionButton();
      if (!action) {
        const stillForm = probeApplicationForm().isApplicationForm;
        summary.status = stillForm ? "ready_for_review" : "needs_review";
        summary.detail = stillForm
          ? "Filled the form. No Next/Submit button detected — please review and submit."
          : "No application form or action button found on this page.";
        return summary;
      }

      if (action.type !== "entry") {
        const eeoReason = detectEeoSelfIdIssue();
        if (eeoReason) {
          summary.status = "needs_review";
          summary.detail = eeoReason;
          summary.pauseKind = "eeo_self_id";
          return summary;
        }
      }

      if (action.type === "submit") {
        if (autoSubmit) {
          const liveSite = applyPageSite();
          const actionHref =
            action.el?.href ||
            action.el?.getAttribute?.("formaction") ||
            action.el?.closest?.("form")?.getAttribute?.("action") ||
            "";
          if (
            liveSite === "generic" ||
            (site === "indeed" && liveSite !== "indeed") ||
            (site === "workday" && liveSite !== "workday") ||
            (actionHref && !isSameSiteApplyUrl(actionHref, liveSite))
          ) {
            summary.status = liveSite === "indeed" ? "skipped" : "needs_review";
            summary.detail =
              "Automatic submission stopped because the application leaves the supported job site.";
            return summary;
          }
          const validationReason = detectValidationIssue();
          if (validationReason) {
            summary.status = "needs_review";
            summary.detail = validationReason;
            return summary;
          }
          scrollElIntoView(action.el);
          safeClick(action.el);
          await sleep(800);
          const start = Date.now();
          while (Date.now() - start < 20000) {
            const success = detectApplySuccess();
            if (success.ok) {
              summary.status = "submitted";
              summary.detail = success.text || "Your application is on its way";
              return summary;
            }
            await sleep(400);
          }
          summary.status = "needs_review";
          summary.detail =
            "Submit was clicked but the site-specific success screen was not detected. Confirm in the tab, then retry.";
          return summary;
        }
        summary.status = "ready_for_review";
        summary.detail = "Reached the final Submit step. Stopped so you can review and submit.";
        return summary;
      }

      const sigBefore = stepSignature();
      scrollElIntoView(action.el);
      safeClick(action.el);
      const advanced = await waitForStepChange(sigBefore);
      if (advanced) {
        noAdvance = 0;
      } else {
        noAdvance += 1;
        if (noAdvance >= 2) {
          summary.status = "needs_review";
          summary.detail =
            "Could not advance past this step (a required field or validation likely needs your input).";
          return summary;
        }
      }
    }

    summary.status = "ready_for_review";
    summary.detail = "Reached the step limit; please review the remaining steps.";
    return summary;
  }

  // ---- Learn mode: passively grow the Q&A bank from real user answers -------

  // Skip identity / PII / secrets / protected-class fields — those are handled by
  // deterministic profile fields and must never be persisted to an exportable bank.
  const LEARN_SENSITIVE_RE =
    /\b(password|otp|captcha|ssn|social security|credit card|card number|cvv|routing|account number|search|first name|last name|full name|middle name|legal name|email|e-mail|phone|mobile|telephone|address|street|city|state|province|zip|postal|country|linkedin|github|portfolio|website|date of birth|dob|birthday|salary|compensation|desired pay|expected pay|disability|veteran|military|\brace\b|ethnic|gender|\bsex\b|hispanic|latino|felony|conviction|criminal)\b/i;

  /** Profile keys that stay on the person record only — never the exportable Q&A bank. */
  const PROFILE_ONLY_LEARN_KEYS = new Set([
    "firstName",
    "lastName",
    "fullName",
    "middleName",
    "preferredName",
    "email",
    "phone",
    "phoneDeviceType",
    "phoneCountryCode",
    "addressLine1",
    "addressLine2",
    "city",
    "state",
    "zipCode",
    "country",
    "cityCountryOfResidence",
    "cityState",
    "linkedinUrl",
    "githubUrl",
    "portfolioUrl",
    "gender",
    "hispanicLatino",
    "raceEthnicity",
    "veteranStatus",
    "disabilityStatus",
    "salaryExpectation",
    "hourlyRate",
    "signatureName",
    "signatureDate"
  ]);

  function captureQuestionText(el) {
    const q = questionLabelForControl(el);
    if (q) return q;
    const fieldset = el.closest("fieldset");
    const legend = fieldset?.querySelector(":scope > legend");
    if (legend) {
      const t = cleanLabelText(legend.textContent);
      if (t) return t;
    }
    const group = el.closest('[role="radiogroup"], [role="group"]');
    const aria = group?.getAttribute?.("aria-label");
    if (aria) return cleanLabelText(aria);
    return questionTextForAi(el);
  }

  function readControlAnswer(el) {
    const tag = el.tagName.toLowerCase();
    if (tag === "select") {
      const opt = el.options?.[el.selectedIndex];
      const t = cleanLabelText(opt?.textContent || opt?.value || "");
      return /^(select\.\.\.?|please select|choose|--)$/i.test(t) || selectedOptionIsEmpty(el) ? "" : t;
    }
    const type = (el.type || "text").toLowerCase();
    if (type === "checkbox") return el.checked ? "Yes" : "No";
    if (type === "radio") {
      if (!el.checked) return "";
      return cleanLabelText(radioOptionLabel(el) || el.value);
    }
    return cleanLabelText(el.value || "");
  }

  /** Map a chosen option/answer back to the profile's canonical stored value. */
  function canonicalValueForKey(key, text) {
    const t = normalize(text);
    if (!t) return String(text || "").trim();
    const map = VALUE_LABELS[key];
    if (map) {
      for (const canon of Object.keys(map)) {
        if (normalize(canon) === t) return canon;
        for (const label of map[canon]) {
          if (normalize(label) === t) return canon;
        }
      }
    }
    if (YES_VALUES.has(t)) return "yes";
    if (NO_VALUES.has(t)) return "no";
    return String(text || "").trim();
  }

  /** Persist a user-filled screening answer into the per-person Q&A bank. */
  function sendQaLearnCapture(label, answer, fieldType = "text") {
    if (!learnEnabled) return false;
    const clean = sanitizeFieldLabel(label);
    const ans = String(answer || "").trim();
    if (!clean || !ans || ans.length > 2000) return false;
    if (LEARN_SENSITIVE_RE.test(clean) || isJunkLearnLabel(clean)) return false;
    if (isInstructionalFieldLabel(clean) || isPlaceholderFieldLabel(clean)) return false;
    if (/^(select\.\.\.?|please select|choose|--)$/i.test(ans)) return false;
    const labelNorm = normalize(clean);
    const choiceType = ["select", "combobox", "checkbox", "radio", "choice"].includes(
      String(fieldType || "").toLowerCase()
    );
    // Choice labels can be shorter ("Source"); free-text needs a real question.
    if (!labelNorm || labelNorm.length < (choiceType ? 3 : 6)) return false;
    if (learnSentByQuestion.get(`qa:${labelNorm}`) === ans) return false;
    learnSentByQuestion.set(`qa:${labelNorm}`, ans);
    try {
      chrome.runtime.sendMessage({
        type: "qa_learn_capture",
        question: clean.slice(0, 1000),
        answer: ans.slice(0, 2000),
        fieldType: fieldType || "text",
        site: location.hostname || ""
      });
      return true;
    } catch {
      return false;
    }
  }

  function sendProfileLearnCapture(profileKey, value) {
    if (!profileKey || !value) return false;
    const sig = `k:${profileKey}`;
    if (learnSentByQuestion.get(sig) === value) return false;
    learnSentByQuestion.set(sig, value);
    try {
      chrome.runtime.sendMessage({ type: "profile_learn_capture", key: profileKey, value });
      return true;
    } catch {
      return false;
    }
  }

  function fieldTypeForLearn(el, type = "") {
    if (el?.tagName === "SELECT") return "select";
    if (el?.tagName === "TEXTAREA") return "textarea";
    if (type === "checkbox") return "checkbox";
    if (type === "radio") return "radio";
    if (isReactSelectInput(el) || looksLikeCombobox(el)) return "select";
    return "text";
  }

  function maybeCaptureLearn(el) {
    if (!learnEnabled) return;
    if (Date.now() < learnSuppressUntil) return;
    if (!el || typeof el.matches !== "function") return;
    if (!el.matches("input, textarea, select")) return;

    const type = (el.type || "text").toLowerCase();
    if (["hidden", "file", "submit", "button", "image", "reset", "password"].includes(type)) return;

    // Combobox: learn the selected chip value, not the transient search text.
    if (isReactSelectInput(el) || looksLikeCombobox(el)) {
      const selected = readReactSelectValue(el) || readControlCurrentValue(el);
      if (!selected || /^select\.\.\.?$/i.test(selected)) return;
      const label = sanitizeFieldLabel(
        displayQuestionLabel(el) || captureQuestionText(el) || labelTextForControl(el) || ""
      );
      const profileKey = matchApplicantKeyFromControl(el);
      if (profileKey) {
        const value = canonicalValueForKey(profileKey, selected);
        if (value) sendProfileLearnCapture(profileKey, value);
      }
      // Always bank screening dropdown answers Autofill could not map/fill.
      if (!profileKey || !PROFILE_ONLY_LEARN_KEYS.has(profileKey)) {
        sendQaLearnCapture(label, selected, "select");
      }
      return;
    }

    const answer =
      el.tagName === "SELECT" || type === "radio" || type === "checkbox"
        ? readControlAnswer(el) || readControlCurrentValue(el)
        : readControlAnswer(el);
    if (!answer || answer.length > 2000) return;
    if (looksLikeEditorChromeValue(answer)) return;

    const profileKey = matchApplicantKeyFromControl(el);
    if (profileKey) {
      const value = canonicalValueForKey(profileKey, answer);
      if (value) sendProfileLearnCapture(profileKey, value);
      // Contact / EEO / salary stay on the person profile only.
      if (PROFILE_ONLY_LEARN_KEYS.has(profileKey)) return;
    }

    // Novel + screening questions (dropdown / checkbox / radio / short text) → Q&A bank.
    const isChoice = el.tagName === "SELECT" || type === "radio" || type === "checkbox";
    if (!isChoice) {
      if (el.tagName === "TEXTAREA" && answer.length > 160) return;
      if (answer.length > 400) return;
    }

    const label = sanitizeFieldLabel(
      displayQuestionLabel(el) || captureQuestionText(el) || labelTextForControl(el) || ""
    );
    sendQaLearnCapture(label, answer, fieldTypeForLearn(el, type));
  }

  /** After a menu pick, bank every newly filled combobox/select (Greenhouse React-Select). */
  function bankFilledChoicesAfterUserPick() {
    if (!learnEnabled || Date.now() < learnSuppressUntil) return;
    try {
      for (const el of collectFillableControls()) {
        const type = (el.type || "").toLowerCase();
        if (type === "hidden" || type === "file" || type === "password") continue;
        if (
          el.tagName === "SELECT" ||
          type === "radio" ||
          type === "checkbox" ||
          isReactSelectInput(el) ||
          looksLikeCombobox(el)
        ) {
          maybeCaptureLearn(el);
        }
      }
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
  }

  function onLearnEvent(event) {
    try {
      maybeCaptureLearn(event.target);
      // Delayed sweep so React-Select chips / referral text settle before banking.
      const type = event?.type || "";
      if (type === "change" || type === "focusout") {
        setTimeout(() => {
          try {
            maybeCaptureLearn(event.target);
            bankFilledChoicesAfterUserPick();
          } catch (err) {
            globalThis.__bbSwallow?.(err);
            /* ignore */
          }
        }, 350);
      }
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* never let capture break the page */
    }
  }

  function onLearnOptionClick(event) {
    try {
      const opt = event.target?.closest?.(
        '[role="option"], .select__option, [class*="select__option"], [id*="-option-"], li[class*="option"]'
      );
      if (!opt) return;
      const picked = cleanLabelText(opt.textContent || "");
      // Capture from the active combobox, then sweep filled selects so we do not miss the chip.
      setTimeout(() => {
        try {
          const active = document.activeElement;
          if (active && (isReactSelectInput(active) || looksLikeCombobox(active))) {
            maybeCaptureLearn(active);
          } else {
            const combo = document.querySelector(
              'input.select__input, [role="combobox"], .select__input, [aria-expanded="true"]'
            );
            if (combo && (isReactSelectInput(combo) || looksLikeCombobox(combo))) {
              maybeCaptureLearn(combo);
            }
          }
          // If we know the option text, also try banking against the focused field's label.
          if (picked && !/^(select\.\.\.?|please select)$/i.test(picked)) {
            const focused =
              document.querySelector(
                ".select__control--is-focused, [class*='select__control--is-focused'], [class*='select__control--menu-is']"
              ) || document.activeElement;
            const input =
              focused?.matches?.("input, select, textarea")
                ? focused
                : focused?.querySelector?.("input, select, textarea");
            if (input) {
              const label = sanitizeFieldLabel(
                displayQuestionLabel(input) || captureQuestionText(input) || ""
              );
              sendQaLearnCapture(label, picked, "select");
            }
          }
          bankFilledChoicesAfterUserPick();
        } catch (err) {
          globalThis.__bbSwallow?.(err);
          /* ignore */
        }
      }, 180);
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
  }

  function initLearnMode() {
    chrome.storage.local
      .get("qa_learn_enabled")
      .then((data) => {
        learnEnabled = data.qa_learn_enabled !== false;
      })
      .catch(() => {});

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes.qa_learn_enabled) {
        learnEnabled = changes.qa_learn_enabled.newValue !== false;
      }
    });

    document.addEventListener("change", onLearnEvent, true);
    document.addEventListener("focusout", onLearnEvent, true);
    document.addEventListener("click", onLearnOptionClick, true);
  }

  initLearnMode();

  // ---- Job page scraping (site-specific, extensible) ------------------------
  //
  // Each site posts its job data in a slightly different shape. We keep a small
  // registry of site scrapers keyed by hostname, and always fall back to the
  // schema.org JobPosting JSON-LD block that most boards/ATS embed. To add a new
  // site, append an entry to JOB_SCRAPERS with a host matcher and a scrape().

  function htmlToPlainText(html) {
    let s = String(html || "");
    if (!s) return "";
    s = s
      .replace(/<\s*br\s*\/?>/gi, "\n")
      .replace(/<\s*li[^>]*>/gi, "- ")
      .replace(/<\/\s*li\s*>/gi, "\n")
      .replace(/<\/\s*(p|div|h[1-6]|ul|ol|section|article|tr|table)\s*>/gi, "\n\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/&#x27;/gi, "'")
      .replace(/&rsquo;/gi, "\u2019");
    return s
      .split("\n")
      .map((line) => line.replace(/[ \t]+/g, " ").trim())
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function readJsonScript(id, root = document) {
    const el =
      typeof root.getElementById === "function"
        ? root.getElementById(id)
        : root.querySelector(`#${CSS.escape(id)}`);
    if (!el) return null;
    try {
      return JSON.parse(el.textContent || el.innerText || "");
    } catch {
      return null;
    }
  }

  function jobrightIdFromUrl() {
    const m = String(location.pathname || "").match(/\/jobs\/info\/([A-Za-z0-9]+)/);
    return m ? m[1] : "";
  }

  function canonicalPageUrl() {
    const link = document.querySelector('link[rel="canonical"]');
    const href = link?.getAttribute("href");
    if (href && /^https?:\/\//i.test(href)) return href;
    try {
      const u = new URL(location.href);
      u.hash = "";
      return u.toString();
    } catch {
      return location.href;
    }
  }

  function normalizeEmploymentType(value) {
    const v = String(Array.isArray(value) ? value[0] : value || "").trim();
    if (!v) return "";
    const map = {
      FULL_TIME: "Full-time",
      PART_TIME: "Part-time",
      CONTRACTOR: "Contract",
      CONTRACT: "Contract",
      TEMPORARY: "Temporary",
      INTERN: "Internship",
      INTERNSHIP: "Internship",
      VOLUNTEER: "Volunteer",
      PER_DIEM: "Per diem",
      OTHER: "Other"
    };
    return map[v.toUpperCase().replace(/[\s-]+/g, "_")] || v;
  }

  function sectionLines(title, arr) {
    const items = (Array.isArray(arr) ? arr : [])
      .map((x) => String(x || "").trim())
      .filter(Boolean);
    if (!items.length) return [];
    return [`${title}:`, ...items.map((it) => `- ${it}`), ""];
  }

  function buildJobrightJdText(jr = {}, cr = {}) {
    const lines = [];
    const summary = String(jr.jobSummary || "").trim();
    if (summary) lines.push(summary, "");
    lines.push(...sectionLines("Responsibilities", jr.coreResponsibilities));
    lines.push(...sectionLines("Qualifications / Skills", jr.skillSummaries));
    lines.push(...sectionLines("Education", jr.educationSummaries));
    lines.push(...sectionLines("Benefits", jr.benefitsSummaries));
    const companyDesc = String(cr.companyDesc || "").trim();
    if (companyDesc) lines.push("Company Overview:", companyDesc);
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  function companyFromJobrightChrome(doc = document) {
    const title = String(
      doc.querySelector?.("title")?.textContent || doc.title || ""
    ).trim();
    // e.g. "Sr Applications Developer (Salesforce) @ HealthEquity | Jobright.ai"
    let m = title.match(/\s@\s(.+?)\s*\|\s*Jobright/i);
    if (m?.[1]) return m[1].trim();

    const og = doc.querySelector?.('meta[property="og:title"], meta[name="title"]');
    const ogTitle = String(og?.getAttribute?.("content") || "").trim();
    m = ogTitle.match(/\s@\s(.+?)\s*\|\s*Jobright/i);
    if (m?.[1]) return m[1].trim();

    return "";
  }

  /**
   * Pull the job/company/posting payloads out of a document, keeping only the
   * ones that belong to `urlId`. Jobright is a Next.js SPA: `__NEXT_DATA__` is
   * baked in at the FIRST server render and is NOT updated on client-side
   * navigation, so it can describe a previously viewed job. Matching on the job
   * id in the URL is what prevents returning the wrong (stale) job.
   */
  function pickJobrightSources(doc, urlId) {
    const nextDs = readJsonScript("__NEXT_DATA__", doc)?.props?.pageProps?.dataSource || null;
    const helper = readJsonScript("jobright-helper-job-detail-info", doc);
    const posting = readJsonScript("job-posting", doc);

    const candidates = [];
    // Prefer sources that include companyResult (helper is the head-managed
    // payload that updates on SPA navigation; __NEXT_DATA__ can be stale).
    if (helper?.jobResult) {
      candidates.push([helper.jobResult, helper.companyResult || {}]);
    }
    if (nextDs?.jobResult) {
      candidates.push([nextDs.jobResult, nextDs.companyResult || {}]);
    }

    let jr = null;
    let cr = {};
    for (const [cjr, ccr] of candidates) {
      if (urlId && String(cjr.jobId || "") !== urlId) continue;
      if (!jr) jr = cjr;
      if (ccr?.companyName) {
        cr = ccr;
        break;
      }
      if (!cr?.companyName && ccr && Object.keys(ccr).length) cr = ccr;
    }

    // If we matched a job without company, steal companyResult from any
    // same-id candidate (e.g. helper job + nextData company, or vice versa).
    if (jr && !cr?.companyName) {
      for (const [cjr, ccr] of candidates) {
        if (String(cjr.jobId || "") === String(jr.jobId || "") && ccr?.companyName) {
          cr = ccr;
          break;
        }
      }
      if (!cr?.companyName && helper?.companyResult?.companyName) {
        const helperJobId = String(helper?.jobResult?.jobId || "");
        if (!urlId || !helperJobId || helperJobId === urlId) {
          cr = helper.companyResult;
        }
      }
    }

    let validPosting = null;
    if (posting) {
      const pid = String(posting?.identifier?.value || "");
      // Accept posting when id matches, or when id is absent (SPA-updated head
      // scripts sometimes omit identifier while still describing the open job).
      if (!urlId || !pid || pid === urlId) validPosting = posting;
    }

    return {
      jr,
      cr,
      posting: validPosting,
      pageCompany: companyFromJobrightChrome(doc)
    };
  }

  function assembleJobright({ jr, cr, posting, pageCompany }) {
    if (!jr && !posting) return null;
    jr = jr || {};
    cr = cr || {};

    const jobTitle = String(jr.jobTitle || jr.jobNlpTitle || posting?.title || "")
      .replace(/^\[Remote\]\s*/i, "")
      .trim();
    const socialCompany = Array.isArray(jr.socialConnections)
      ? String(
          jr.socialConnections.find((c) => c?.companyName)?.companyName || ""
        ).trim()
      : "";
    const companyName = String(
      cr.companyName ||
        jr.companyName ||
        socialCompany ||
        posting?.hiringOrganization?.name ||
        pageCompany ||
        ""
    ).trim();

    // Prefer the full schema.org JobPosting description (richest, includes
    // responsibilities/skills/benefits/company overview), then fall back to
    // rebuilding the JD from the structured jobResult fields.
    let jdText = htmlToPlainText(posting?.description || "");
    if (!jdText) jdText = buildJobrightJdText(jr, cr);

    const sal = posting?.baseSalary?.value || {};
    const remoteFromPosting =
      String(posting?.jobLocationType || "").toUpperCase() === "TELECOMMUTE" ? "Remote" : "";

    return {
      jobId: String(jr.jobId || posting?.identifier?.value || ""),
      jobTitle,
      companyName,
      jdLink: canonicalPageUrl(),
      jdText,
      applyLink: String(jr.applyLink || jr.originalUrl || posting?.url || "").trim(),
      workArrangement: String(
        jr.workModel || (jr.isRemote ? "Remote" : "") || remoteFromPosting
      ).trim(),
      employmentType: normalizeEmploymentType(jr.employmentType || posting?.employmentType),
      salaryMin:
        jr.minSalary != null && jr.minSalary !== ""
          ? String(jr.minSalary)
          : sal.minValue != null
            ? String(sal.minValue)
            : "",
      salaryMax:
        jr.maxSalary != null && jr.maxSalary !== ""
          ? String(jr.maxSalary)
          : sal.maxValue != null
            ? String(sal.maxValue)
            : "",
      datePosted: String(jr.publishTime || posting?.datePosted || "").trim(),
      jobLocation: String(jr.jobLocation || "").trim()
    };
  }

  async function scrapeJobright() {
    const urlId = jobrightIdFromUrl();

    // 1) Use the in-page data, but only if it belongs to the job in the URL.
    let data = assembleJobright(pickJobrightSources(document, urlId));
    // Prefer a complete scrape (company included). If company is missing, keep
    // going to the fresh HTML fetch — SPA pages often have job text but no
    // companyResult until the server render is re-fetched.
    if (
      data &&
      (!urlId || data.jobId === urlId) &&
      (data.jobTitle || data.jdText) &&
      data.companyName
    ) {
      return data;
    }

    // 2) The embedded payload was stale (SPA navigation) or missing company —
    //    re-fetch the current URL's server-rendered HTML and parse it.
    try {
      const res = await fetch(location.href, {
        credentials: "include",
        headers: { Accept: "text/html" },
        cache: "no-store"
      });
      if (res.ok) {
        const html = await res.text();
        const doc = new DOMParser().parseFromString(html, "text/html");
        const fetched = assembleJobright(pickJobrightSources(doc, urlId));
        if (fetched && (fetched.jobTitle || fetched.jdText)) {
          // Merge: prefer fetched company/title, keep any richer in-page JD.
          if (data) {
            return {
              ...data,
              ...fetched,
              companyName: fetched.companyName || data.companyName || "",
              jobTitle: fetched.jobTitle || data.jobTitle || "",
              jdText: fetched.jdText || data.jdText || ""
            };
          }
          return fetched;
        }
      }
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* network/parse failure — fall back to whatever we had */
    }

    return data && (data.jobTitle || data.jdText) ? data : null;
  }

  function findJobPostingLdJson(root = document) {
    const scripts = root.querySelectorAll('script[type="application/ld+json"]');
    for (const s of scripts) {
      let data;
      try {
        data = JSON.parse(s.textContent || "");
      } catch {
        continue;
      }
      const nodes = Array.isArray(data)
        ? data
        : Array.isArray(data?.["@graph"])
          ? data["@graph"]
          : [data];
      for (const node of nodes) {
        const type = node?.["@type"];
        const isJob =
          type === "JobPosting" || (Array.isArray(type) && type.includes("JobPosting"));
        if (isJob) return node;
      }
    }
    return null;
  }

  function extractSchemaLocation(node) {
    const loc = Array.isArray(node?.jobLocation) ? node.jobLocation[0] : node?.jobLocation;
    const addr = loc?.address || {};
    return [addr.addressLocality, addr.addressRegion, addr.addressCountry]
      .map((x) => String(x || "").trim())
      .filter(Boolean)
      .join(", ");
  }

  function scrapeSchemaOrgJobPosting() {
    const node = findJobPostingLdJson();
    if (!node) return null;

    const jobTitle = String(node.title || node.name || "").trim();
    const org = node.hiringOrganization;
    const companyName = String(
      (org && (org.name || org.legalName)) || (typeof org === "string" ? org : "") || ""
    ).trim();
    const jdText = htmlToPlainText(node.description || "");
    if (!jobTitle && !jdText) return null;

    const salaryValue = node.baseSalary?.value || node.estimatedSalary?.value || {};
    const remote =
      String(node.jobLocationType || "").toUpperCase() === "TELECOMMUTE" ? "Remote" : "";

    return {
      jobTitle,
      companyName,
      jdLink: canonicalPageUrl(),
      jdText,
      applyLink: String(node.url || "").trim(),
      workArrangement: remote,
      employmentType: normalizeEmploymentType(node.employmentType),
      salaryMin: salaryValue.minValue != null ? String(salaryValue.minValue) : "",
      salaryMax: salaryValue.maxValue != null ? String(salaryValue.maxValue) : "",
      datePosted: String(node.datePosted || "").trim(),
      jobLocation: extractSchemaLocation(node)
    };
  }

  /** True when text looks like header meta only (no real description body). */
  function isThinJobDescription(text) {
    const t = String(text || "").trim();
    if (!t) return true;
    if (t.length < 160) return true;
    const lines = t
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length <= 5) {
      const metaOnly = lines.every((line) =>
        /^(role|title|location|employment(\s*type)?|job\s*type|type|company|posted|salary|compensation|workplace|work\s*arrangement|remote|hybrid|on-?site)\b/i.test(
          line
        )
      );
      if (metaOnly) return true;
    }
    return false;
  }

  function isTruncatedJobDescription(text) {
    const t = String(text || "").trim();
    if (!t) return false;
    if (/\b(show more|see more|see full description|ver mais|mostrar mais)\b/i.test(t)) return true;
    // AI Search inline expander: "Functional overview... more" / "… more"
    if (/(?:\u2026|\.{2,3})\s*more\b/i.test(t)) return true;
    if (/\bshow less\b/i.test(t) && t.length < 1200) return true;
    if (t.length < 900 && /\u2026|\.\.\.\s*$/.test(t)) return true;
    return false;
  }

  function cleanJobDescriptionChrome(text) {
    return String(text || "")
      .replace(/\r\n/g, "\n")
      .replace(
        /\b(show more|show less|see more|see less|see full description|ver mais|mostrar mais|ver menos|mostrar menos)\b/gi,
        ""
      )
      .replace(/(?:\u2026|\.{2,3})\s*more\b/gi, "")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .replace(/[ \t]{2,}/g, " ")
      .trim();
  }

  function pickLongestText(...values) {
    let best = "";
    for (const v of values) {
      const s = String(v || "").trim();
      if (s.length > best.length) best = s;
    }
    return best;
  }

  function textFromDescEl(el) {
    if (!el) return "";
    return String(el.innerText || el.textContent || "")
      .replace(/\r\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  /**
   * Prefer the longest matching description node — first-match selectors often hit
   * a short overview / meta block instead of the full JD body.
   */
  function queryLongestDescription(root, selectors) {
    if (!root?.querySelectorAll) return "";
    let best = "";
    for (const sel of selectors) {
      let nodes;
      try {
        nodes = root.querySelectorAll(sel);
      } catch {
        continue;
      }
      for (const el of nodes) {
        const t = textFromDescEl(el);
        if (t.length > best.length) best = t;
      }
    }
    return best;
  }

  const GENERIC_JD_SELECTORS = [
    '[itemprop="description"]',
    '[data-automation-id="jobPostingDescription"]',
    '[data-qa="job-description"]',
    '[data-testid="job-description"]',
    '[data-testid="jobDescriptionText"]',
    "#jobDescriptionText",
    "#jobDescription",
    "#job-description",
    ".jobsearch-JobComponent-description",
    ".job__description",
    ".posting-page .content",
    ".section-wrapper",
    ".jobs-description",
    ".description__text",
    ".job-description",
    '[class*="jobDescription"]',
    '[class*="job-description"]',
    '[class*="JobDescription"]',
    '[class*="job_description"]',
    "article .content",
    "main article"
  ];

  function scrapeGenericJobDom(doc = document) {
    const root =
      doc.querySelector("main") ||
      doc.querySelector('[role="main"]') ||
      doc.querySelector("article") ||
      doc.body ||
      doc;
    const text = (sel) => elementText(root.querySelector?.(sel));
    const junkTitle = (t) => {
      const s = String(t || "").trim();
      if (!s || s.length < 3) return true;
      if (/\d+\s+jobs?\s+in\b/i.test(s)) return true;
      return /^(jobs?|search|careers?|home|sign\s*in|log\s*in|apply|filter)\b/i.test(s);
    };

    let jobTitle =
      text("h1") ||
      text('[data-testid*="job-title"]') ||
      text('[data-testid*="jobTitle"]') ||
      text('[data-automation-id*="jobTitle"]') ||
      text('[class*="job-title"]') ||
      text('[class*="jobTitle"]') ||
      text('[itemprop="title"]');
    if (junkTitle(jobTitle)) {
      const og = doc.querySelector?.('meta[property="og:title"]')?.getAttribute("content");
      jobTitle = String(og || doc.title || "")
        .replace(/\s*[|\-–—]\s*(Dice|Indeed|LinkedIn|ZipRecruiter|Greenhouse|Lever|Workday|Jobright).*$/i, "")
        .trim();
      if (junkTitle(jobTitle)) jobTitle = "";
    }

    let companyName =
      text('[itemprop="hiringOrganization"]') ||
      text('[data-company-name]') ||
      text('[data-testid*="company"]') ||
      text('a[href*="/company"]') ||
      text('[class*="companyName"]') ||
      text('[class*="company-name"]') ||
      text('[class*="CompanyName"]') ||
      "";

    const jdText = queryLongestDescription(root, GENERIC_JD_SELECTORS);
    if (!jobTitle && !jdText) return null;

    const pageText = elementText(root);
    const location =
      text('[itemprop="jobLocation"]') ||
      text('[data-testid*="location"]') ||
      text('[class*="location"]') ||
      "";

    return {
      jobTitle,
      companyName,
      jdLink: canonicalPageUrl(),
      jdText,
      applyLink: "",
      workArrangement: /\bremote\b/i.test(`${location} ${pageText}`)
        ? "Remote"
        : /\bhybrid\b/i.test(`${location} ${pageText}`)
          ? "Hybrid"
          : "",
      employmentType: "",
      salaryMin: "",
      salaryMax: "",
      datePosted: "",
      jobLocation: location
    };
  }

  function mergeJobScrapes(schema, dom) {
    schema = schema || {};
    dom = dom || {};
    const jobTitle = String(dom.jobTitle || schema.jobTitle || "").trim();
    const companyName = String(dom.companyName || schema.companyName || "").trim();
    const jdText = pickLongestText(dom.jdText, schema.jdText);
    if (!jobTitle && !jdText) return null;
    return {
      ...schema,
      ...dom,
      jobTitle,
      companyName,
      jdText,
      jdLink: dom.jdLink || schema.jdLink || canonicalPageUrl(),
      applyLink: schema.applyLink || dom.applyLink || "",
      workArrangement: dom.workArrangement || schema.workArrangement || "",
      employmentType: dom.employmentType || schema.employmentType || "",
      salaryMin: schema.salaryMin || dom.salaryMin || "",
      salaryMax: schema.salaryMax || dom.salaryMax || "",
      datePosted: schema.datePosted || dom.datePosted || "",
      jobLocation: dom.jobLocation || schema.jobLocation || ""
    };
  }

  async function scrapeGenericJobPage() {
    let data = mergeJobScrapes(scrapeSchemaOrgJobPosting(), scrapeGenericJobDom(document));
    if (data?.jobTitle && !isThinJobDescription(data.jdText)) return data;
    for (const waitMs of [500, 1000, 1600]) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      const next = mergeJobScrapes(scrapeSchemaOrgJobPosting(), scrapeGenericJobDom(document));
      data = mergeJobScrapes(data, next);
      if (data?.jobTitle && !isThinJobDescription(data.jdText)) return data;
    }
    return data && (data.jobTitle || data.jdText) ? data : null;
  }

  function indeedJobKey(url = location.href) {
    try {
      const u = new URL(String(url || location.href));
      return (
        u.searchParams.get("jk") ||
        u.searchParams.get("vjk") ||
        u.pathname.match(/\/viewjob\/([A-Za-z0-9]+)/i)?.[1] ||
        ""
      );
    } catch {
      return "";
    }
  }

  function indeedCanonicalLink(jobKey = indeedJobKey()) {
    if (jobKey) {
      try {
        const u = new URL(location.href);
        return `${u.protocol}//${u.hostname}/viewjob?jk=${encodeURIComponent(jobKey)}`;
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* fall through */
      }
    }
    // Prefer the live SERP/viewjob URL over <link rel=canonical> (often a
    // generic /q-*-jobs.html landing page that is not the selected posting).
    try {
      const u = new URL(location.href);
      u.hash = "";
      return u.toString();
    } catch {
      return location.href;
    }
  }

  /** Keep in sync with indeed.js isIndeedSearchChromeTitle. */
  function isIndeedSearchChromeTitle(title) {
    const t = String(title || "").trim();
    if (!t || t.length < 3) return true;
    if (/\d+\s+jobs?\s+in\b/i.test(t)) return true;
    if (/^job\s*post\s*details\b/i.test(t)) return true;
    if (/^hiring\b/i.test(t) && /\bjobs?\b/i.test(t) && t.length < 80) return true;
    if (
      /^[\w +"'\-/&]+ jobs$/i.test(t) &&
      !/\b(developer|engineer|administrator|architect|consultant|analyst|manager|specialist)\b/i.test(
        t
      )
    ) {
      return true;
    }
    if (/^(jobs?|search|results?|indeed|filter|sign\s*in|log\s*in)\b/i.test(t)) return true;
    return false;
  }

  function pickIndeedJobTitle(...candidates) {
    for (const raw of candidates) {
      const t = String(raw || "").trim();
      if (t && !isIndeedSearchChromeTitle(t)) return t;
    }
    return "";
  }

  function indeedSelectedCardTitle(doc, jobKey) {
    const key = String(jobKey || "").trim();
    if (!key || !doc?.querySelector) return "";
    const card =
      doc.querySelector(`[data-jk="${CSS.escape(key)}"]`) ||
      doc.querySelector(`a[data-jk="${CSS.escape(key)}"]`)?.closest("[data-jk], li, article, div");
    if (!card) return "";
    return (
      elementText(card.querySelector("h2 a, a.jcs-JobTitle, h2.jobTitle, [class*='jobTitle'] a")) ||
      elementText(card.querySelector("h2, a[id*='jobTitle']")) ||
      ""
    );
  }

  function scrapeIndeedDom(doc = document) {
    const pane =
      doc.querySelector("#jobsearch-ViewjobPaneWrapper") ||
      doc.querySelector(".jobsearch-JobComponent") ||
      doc.querySelector('[data-testid="desktop-job-header"]')?.closest("main, section, div") ||
      null;
    const root = pane || doc.querySelector("main") || doc.body || doc;
    const text = (selector, scope = root) => elementText(scope.querySelector?.(selector));
    const desc = queryLongestDescription(root, [
      "#jobDescriptionText",
      '[data-testid="jobDescriptionText"]',
      '[class*="jobsearch-JobComponent-description"]',
      '[class*="jobsearch-jobDescriptionText"]',
      '[itemprop="description"]'
    ]);
    const meta = Array.from(
      root.querySelectorAll(
        '#jobDetailsSection li, [data-testid="job-details-section"] li, [class*="jobsearch-JobDescriptionSection"] li, [class*="jobsearch-JobDescriptionSection"] div'
      )
    )
      .map((el) => elementText(el))
      .filter(Boolean);
    const pageText = elementText(root);
    const employmentType = meta.find((item) =>
      /\b(full[- ]time|part[- ]time|contract|temporary|internship|per diem)\b/i.test(item)
    );
    const salaryText =
      meta.find((item) => /\$|₱|php|salary|hour|year|compensation|a month/i.test(item)) ||
      text('[data-testid="attribute_snippet_testid"]') ||
      "";
    const location =
      text('[data-testid="job-location"]') ||
      text('[data-testid="inlineHeader-companyLocation"]') ||
      text(".jobsearch-JobInfoHeader-subtitle > div:nth-child(2)");
    const applyOnIndeed = Boolean(
      root.querySelector(
        '#indeedApplyButton, button[id*="indeedApply"], a[id*="indeedApply"], [data-testid*="indeedApply"], [data-testid*="indeed-apply"]'
      )
    ) || /\bapply with indeed\b|\beasily apply\b|\bapply on indeed\b|\bapply now\b/i.test(pageText);

    const jobKey = indeedJobKey();
    // New Aurora SERP uses vj-job-title; classic SERP uses JobInfoHeader-title.
    // Never accept the left-rail search H1 ("Salesforce jobs").
    const jobTitle = pickIndeedJobTitle(
      text('[data-testid="vj-job-title"]'),
      text('[data-testid="vj-job-title-compact"]'),
      text('[data-testid="jobsearch-JobInfoHeader-title"]'),
      text(".jobsearch-JobInfoHeader-title"),
      text('[data-testid="jobsearch-JobInfoHeader-title"] span'),
      indeedSelectedCardTitle(doc, jobKey),
      pane ? "" : text("h1"),
      text('[itemprop="title"]')
    );

    let companyName =
      text('[data-testid="inlineHeader-companyName"]') ||
      text('[data-company-name="true"]') ||
      text(".jobsearch-InlineCompanyRating-companyHeader") ||
      "";
    if (!companyName) {
      const cmpLinks = Array.from(
        root.querySelectorAll('a[href*="/cmp/"], [data-testid="company-info-title-row"] a')
      );
      for (const a of cmpLinks) {
        const label = elementText(a);
        if (label && label.length < 120 && !isIndeedSearchChromeTitle(label)) {
          companyName = label;
          break;
        }
      }
    }

    return {
      jobTitle,
      companyName,
      jdText: desc || "",
      jobLocation: location,
      employmentType: employmentType || "",
      salaryRaw: salaryText,
      applyOnIndeed,
      indeedApplyOnSite: applyOnIndeed,
      hostedApply: applyOnIndeed,
      datePosted:
        text('[data-testid="myJobsStateDate"]') ||
        text(".jobsearch-JobMetadataFooter") ||
        "",
      workArrangement: /\bremote\b/i.test(`${location} ${pageText}`) ? "Remote" : ""
    };
  }

  function mergeIndeedScrape(schema, dom) {
    schema = schema || {};
    dom = dom || {};
    const jobKey = indeedJobKey();
    const jobTitle = dom.jobTitle || schema.jobTitle || "";
    const jdText = dom.jdText || schema.jdText || "";
    if (!jobTitle && !jdText) return null;
    const applyOnIndeed = Boolean(
      dom.applyOnIndeed || dom.indeedApplyOnSite || dom.hostedApply
    );
    const salaryRaw =
      dom.salaryRaw ||
      [schema.salaryMin, schema.salaryMax].filter(Boolean).join(" - ") ||
      "";
    return {
      ...schema,
      ...dom,
      jobId: jobKey,
      jobTitle,
      companyName: dom.companyName || schema.companyName || "",
      jdLink: indeedCanonicalLink(jobKey),
      jdText,
      applyLink: indeedCanonicalLink(jobKey),
      workArrangement: dom.workArrangement || schema.workArrangement || "",
      employmentType: dom.employmentType || schema.employmentType || "",
      salaryMin: schema.salaryMin || "",
      salaryMax: schema.salaryMax || "",
      salaryRaw,
      applyOnIndeed,
      indeedApplyOnSite: applyOnIndeed,
      hostedApply: applyOnIndeed,
      datePosted: schema.datePosted || dom.datePosted || "",
      jobLocation: dom.jobLocation || schema.jobLocation || ""
    };
  }

  async function scrapeIndeed() {
    let data = mergeIndeedScrape(scrapeSchemaOrgJobPosting(), scrapeIndeedDom(document));
    if (data?.jobTitle && data?.companyName && !isThinJobDescription(data?.jdText)) return data;
    for (const waitMs of [400, 900, 1400]) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      const next = mergeIndeedScrape(scrapeSchemaOrgJobPosting(), scrapeIndeedDom(document));
      data = {
        ...(data || {}),
        ...(next || {}),
        jobTitle: next?.jobTitle || data?.jobTitle || "",
        companyName: next?.companyName || data?.companyName || "",
        jdText: pickLongestText(data?.jdText, next?.jdText)
      };
      if (data.jobTitle && data.companyName && !isThinJobDescription(data.jdText)) return data;
    }
    return data && (data.jobTitle || data.jdText) ? data : null;
  }

  /** JD openers like "WE ARE HIRING: SALESFORCE DATA ARCHITECT…" are not titles.
   * Heuristics also live in zip-title.js (unit tests). */
  function isZipHiringBanner(title) {
    const t = String(title || "").trim();
    if (!t) return false;
    if (/^(we(?:\s+are|'re)|now|currently)\s+hiring\b/i.test(t)) return true;
    if (/^hiring\s*[:\-–]/i.test(t)) return true;
    return false;
  }

  function zipJunkTitle(title) {
    const t = String(title || "").trim();
    if (!t || t.length < 3) return true;
    if (isZipHiringBanner(t)) return true;
    if (/\d+\s+jobs?\s+in\b/i.test(t)) return true;
    if (/^job\s*description\b/i.test(t)) return true;
    if (/^(see more jobs|find your next|1[- ]?click apply|quick apply|easy apply)\b/i.test(t)) {
      return true;
    }
    if (/^(jobs?|search|results?|ziprecruiter|filter|sign\s*in|log\s*in)\b/i.test(t)) return true;
    return false;
  }

  /** Short tokens like "NVS" are companies, not job titles. */
  function zipLooksLikeJobTitle(title) {
    const t = String(title || "").trim();
    if (zipJunkTitle(t)) return false;
    if (t.length < 8) return false;
    if (t.length <= 8 && !/\s/.test(t)) return false;
    if (
      /\b(developer|engineer|administrator|manager|analyst|architect|lead|consultant|specialist|director|coordinator|designer|scientist|technician|recruiter|salesforce|remote|hybrid)\b/i.test(
        t
      )
    ) {
      return true;
    }
    return t.length >= 16 && /\s/.test(t) && !/\b(must|eligible|investigation|candidates)\b/i.test(t);
  }

  function zipCleanDocumentTitle(raw) {
    return String(raw || "")
      .replace(/\s*[|\-–—]\s*ZipRecruiter\b.*$/i, "")
      .trim();
  }

  function zipCompanyFromCueText(raw) {
    let s = String(raw || "").replace(/\s+/g, " ").trim();
    if (!s) return "";
    const cue = s.match(
      /^(?:see more jobs(?:\s+at)?|learn more about|more jobs at|jobs at)\s+(.+)$/i
    );
    if (cue) s = cue[1].trim();
    return s.replace(/[\s↗→➥‣•·|]+$/g, "").trim();
  }

  function zipLooksLikeCompanyName(name) {
    const t = zipCompanyFromCueText(name);
    if (!t || t.length > 80) return false;
    if (!/[A-Za-z]{2}/.test(t)) return false;
    if (zipLooksLikeJobTitle(t) && t.length > 24) return false;
    if (
      /^(view|company|about|apply|save|remote|hybrid|on-?site|full[- ]?time|part[- ]?time|new|hot|featured|easy apply|1[- ]?click apply|quick apply|be seen first|learn more|see more|posted|estimated|people enjoy|learn new)\b/i.test(
        t
      )
    ) {
      return false;
    }
    if (/\d+\s+jobs?\b/i.test(t)) return false;
    // Pay rows ("$101K - $132K/yr", "$90/hr") and "Posted 4 days ago" are never companies.
    if (/[$\u20ac\u00a3]|\b(\d+\s*(k|hr|yr)\b|per\s+(hour|year)|an\s+hour)/i.test(t)) return false;
    if (/^\d/.test(t)) return false;
    if (/\bago$/i.test(t)) return false;
    if (/,\s*[A-Z]{2}\b/.test(t) && t.length < 48) return false;
    if (/^[A-Z]{2}\s*[-\u2013\u00b7\u2022]\s*(remote|hybrid|on-?site)\b/i.test(t)) return false;
    return true;
  }

  /**
   * Confidence of a company candidate by where it was found. ZipRecruiter repeats
   * company-ish text all over the panel, so the poster cue above the JD has to beat
   * the "Learn more about <other company>" widget that sits below it.
   */
  const ZIP_COMPANY_SCORE = {
    cardCue: 96,
    headerCue: 92,
    headerLearn: 84,
    card: 80,
    headerLink: 76,
    headerEmployees: 60,
    headerLine: 48,
    schema: 30,
    bodyCue: 26,
    bodyLearn: 18,
    bodyLink: 12
  };

  function zipSplitDetailText(pageText) {
    const blob = String(pageText || "");
    const m = blob.match(/\bjob\s*description\b/i);
    if (!m || m.index === undefined) {
      return { header: blob.slice(0, 2000), body: blob.slice(2000) };
    }
    return { header: blob.slice(0, m.index), body: blob.slice(m.index) };
  }

  /** Every company name the text offers, tagged with where it came from. */
  function zipCompanyCandidatesFromText(pageText, jobTitle = "") {
    const { header, body } = zipSplitDetailText(pageText);
    const title = String(jobTitle || "").trim().toLowerCase();
    const out = [];
    const add = (raw, score, source) => {
      const name = zipCompanyFromCueText(raw);
      if (!name || !zipLooksLikeCompanyName(name)) return;
      if (title && name.toLowerCase() === title) return;
      out.push({ name, score, source });
    };
    const cues = (text, cueScore, learnScore, where) => {
      for (const m of String(text).matchAll(/(?:see more jobs at|more jobs at)\s+([^\n]+)/gi)) {
        add(m[1], cueScore, `${where}:cue`);
      }
      for (const m of String(text).matchAll(/learn more about\s+([^\n]+)/gi)) {
        add(m[1], learnScore, `${where}:learn`);
      }
    };

    cues(header, ZIP_COMPANY_SCORE.headerCue, ZIP_COMPANY_SCORE.headerLearn, "header");
    cues(body, ZIP_COMPANY_SCORE.bodyCue, ZIP_COMPANY_SCORE.bodyLearn, "body");

    const emp = header.match(
      /([A-Za-z0-9][A-Za-z0-9 .,&'\u2019-]{1,70}?)\s*[\u2022\u00b7]\s*[^\n\u2022\u00b7]{2,120}?\s*[\u2022\u00b7]\s*\d+\s*[-\u2013]\s*\d+\s+employees/i
    );
    if (emp?.[1]) add(emp[1], ZIP_COMPANY_SCORE.headerEmployees, "header:employees");
    const stacked = header.match(
      /(?:^|\n)\s*([A-Za-z0-9][A-Za-z0-9 .,&'\u2019-]{1,70})\s*\n\s*[\u2022\u00b7]\s*[^\n]{8,160}?employees/i
    );
    if (stacked?.[1]) add(stacked[1], ZIP_COMPANY_SCORE.headerEmployees, "header:employees");

    for (const line of header.split(/\n+/).map((l) => l.trim()).filter(Boolean)) {
      if (line.length > 60) continue;
      if (zipLooksLikeJobTitle(line) || zipJunkTitle(line)) continue;
      if (/^(or|remote|hybrid|full[- ]?time|part[- ]?time|contract|posted)\b/i.test(line)) continue;
      add(line, ZIP_COMPANY_SCORE.headerLine, "header:line");
    }

    return out;
  }

  /** Highest-confidence candidate; ties keep the one found first (closest to the title). */
  function zipBestCompanyCandidate(candidates) {
    let best = null;
    for (const c of candidates || []) {
      if (!c?.name) continue;
      if (!best || c.score > best.score) best = c;
    }
    return best;
  }

  function zipListingKeyFromUrl(href = location.href) {
    try {
      const u = new URL(String(href || ""), location.origin);
      return (
        u.searchParams.get("lvk") ||
        u.searchParams.get("lk") ||
        u.searchParams.get("job_id") ||
        u.searchParams.get("jobId") ||
        u.pathname.match(/\/jobs?\/([A-Za-z0-9_-]+)/i)?.[1] ||
        ""
      );
    } catch {
      return "";
    }
  }

  function zipRecruiterCanonicalLink(extraHref = "") {
    const fromKey = (href) => {
      const key = zipListingKeyFromUrl(href);
      if (!key) return "";
      try {
        return `${new URL(String(href || location.href), location.origin).origin}/jobs/${encodeURIComponent(key)}`;
      } catch {
        return `${location.origin}/jobs/${encodeURIComponent(key)}`;
      }
    };

    const clean = (href) => {
      if (!href) return "";
      try {
        const u = new URL(String(href), location.origin);
        if (!/(^|\.)ziprecruiter\.com$/i.test(u.hostname)) return "";
        const keyed = fromKey(u.toString());
        if (keyed) return keyed;
        if (/jobs-search/i.test(u.pathname)) return "";
        u.hash = "";
        ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "fbclid", "gclid"].forEach(
          (k) => u.searchParams.delete(k)
        );
        if (/\/jobs?\//i.test(u.pathname)) return u.toString();
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* ignore */
      }
      return "";
    };

    return clean(extraHref) || clean(location.href) || fromKey(location.href) || "";
  }

  function zipSelectedCard(doc = document, titleHint = "") {
    const cards = Array.from(
      doc.querySelectorAll(
        'article, [data-testid*="job-card"], [class*="job_result"], [class*="JobCard"], [class*="jobList"] li, a[href*="/jobs/"], a[href*="lvk="], a[href*="lk="]'
      )
    );
    const selected = cards.find((el) => {
      if (el.matches?.('[aria-selected="true"], [aria-current="true"], [data-selected="true"]')) {
        return true;
      }
      const cls = String(el.className || "");
      if (/\b(selected|active|isSelected|is-active|current)\b/i.test(cls)) return true;
      if (el.getAttribute?.("aria-pressed") === "true") return true;
      return false;
    });
    if (selected) return selected;

    const hint = String(titleHint || "")
      .trim()
      .slice(0, 48)
      .toLowerCase();
    if (hint.length >= 12) {
      const match = cards.find((el) => elementText(el).toLowerCase().includes(hint));
      if (match) return match;
    }
    return null;
  }

  function zipHrefFromEl(el) {
    if (!el) return "";
    const anchors = [];
    if (el.tagName === "A") anchors.push(el);
    if (el.closest) {
      const c = el.closest("a[href]");
      if (c) anchors.push(c);
    }
    if (el.querySelectorAll) {
      anchors.push(
        ...el.querySelectorAll('a[href*="/jobs/"], a[href*="lvk="], a[href*="lk="], a[href*="job_id="]')
      );
    }
    for (const a of anchors) {
      const href = a?.getAttribute?.("href") || "";
      const link = zipRecruiterCanonicalLink(href);
      if (link) return link;
    }
    return "";
  }

  function zipDetailRoot(doc = document) {
    const scored = [];
    const push = (el, score) => {
      if (!el || scored.some((x) => x.el === el)) return;
      scored.push({ el, score });
    };

    for (const sel of [
      '[data-testid="job-details"]',
      '[data-testid*="job-detail"]',
      '[data-testid*="JobDetail"]',
      '[class*="job_details"]',
      '[class*="JobDetails"]',
      '[class*="job-details"]',
      '[class*="jobDetails"]',
      'aside[class*="job"]',
      '[role="complementary"]'
    ]) {
      for (const el of doc.querySelectorAll(sel)) push(el, 10);
    }

    for (const h of doc.querySelectorAll("h1, h2, h3, h4, h5, p, div, span, strong")) {
      const label = elementText(h);
      if (!/^job\s*description$/i.test(label)) continue;
      let p = h.parentElement;
      for (let i = 0; i < 12 && p; i++) {
        const t = elementText(p);
        if (t.length > 350 && /job\s*description/i.test(t)) {
          let score = 40 + Math.min(20, Math.floor(t.length / 500));
          const hasTitleHeading = Array.from(
            p.querySelectorAll(
              "h1, h2, h3, [data-testid*='job-title'], [data-testid*='jobTitle'], [class*='job_title'], [class*='jobTitle']"
            )
          ).some((el) => {
            if (el === h) return false;
            const ht = elementText(el);
            return zipLooksLikeJobTitle(ht) && ht.length < 180;
          });
          if (hasTitleHeading) score += 80;
          push(p, score);
        }
        p = p.parentElement;
      }
    }

    scored.sort((a, b) => b.score - a.score);
    for (const { el } of scored) {
      const t = elementText(el);
      if (t.length < 180) continue;
      if (/\d+\s+jobs?\s+in\b/i.test(t) && t.length < 400) continue;
      if (/job\s*description/i.test(t) || /\b(1[- ]?click\s*apply|quick\s*apply|apply\s*now)\b/i.test(t)) {
        return el;
      }
    }
    if (scored[0]?.el) return scored[0].el;

    const articles = Array.from(doc.querySelectorAll("article")).filter((el) => {
      const t = elementText(el);
      return t.length > 300 && !/\d+\s+jobs?\s+in\b/i.test(t.slice(0, 120));
    });
    articles.sort((a, b) => elementText(b).length - elementText(a).length);
    return articles[0] || null;
  }

  function zipTitleScore(text) {
    const t = String(text || "").trim();
    if (!t || zipJunkTitle(t)) return -1000;
    let score = Math.min(t.length, 80);
    if (zipLooksLikeJobTitle(t)) score += 80;
    if (t.length <= 8 && !/\s/.test(t)) score -= 120;
    if (t === t.toUpperCase() && t.length >= 20) score -= 25;
    if (/[•·|]/.test(t)) {
      const first = t.split(/\s*[•·|]\s*/)[0] || "";
      // ZipRecruiter listing titles: "Role | Remote USA | Federal Program | …"
      if (zipLooksLikeJobTitle(first)) score += 20;
      else score -= 40;
    }
    if (/^\d/.test(t)) score -= 20;
    return score;
  }

  function zipHeadingBeforeJobDescription(doc, root) {
    const labels = [];
    const collect = (scope) => {
      if (!scope?.querySelectorAll) return;
      for (const el of scope.querySelectorAll("h1, h2, h3, h4, h5, p, div, span, strong")) {
        if (/^job\s*description$/i.test(elementText(el))) labels.push(el);
      }
    };
    collect(root);
    if (!labels.length) collect(doc);

    const titleSels =
      "h1, h2, h3, [data-testid*='job-title'], [data-testid*='jobTitle'], [class*='job_title'], [class*='jobTitle'], [class*='JobTitle'], [itemprop='title']";

    for (const label of labels) {
      let node = label;
      for (let up = 0; up < 8 && node; up++) {
        let prev = node.previousElementSibling;
        while (prev) {
          const prevText = elementText(prev);
          const listLike =
            /\d+\s+jobs?\s+in\b/i.test(prevText.slice(0, 200)) ||
            (prev.querySelectorAll?.('article, [class*="job_result"], [class*="JobCard"]').length || 0) >= 3;
          if (listLike) {
            prev = prev.previousElementSibling;
            continue;
          }
          const headings = [];
          if (/^H[1-4]$/i.test(prev.tagName || "")) headings.push(prev);
          try {
            if (prev.matches?.(titleSels)) headings.push(prev);
          } catch (err) {
            globalThis.__bbSwallow?.(err);
            /* invalid for this node */
          }
          if (prev.querySelectorAll) headings.push(...prev.querySelectorAll(titleSels));
          for (const h of headings) {
            const t = elementText(h);
            if (zipLooksLikeJobTitle(t) && t.length < 180) return t;
          }
          const attr =
            prev.getAttribute?.("title") ||
            prev.getAttribute?.("aria-label") ||
            "";
          if (zipLooksLikeJobTitle(attr) && attr.length < 180) return attr.trim();
          prev = prev.previousElementSibling;
        }
        node = node.parentElement;
      }
    }
    return "";
  }

  function zipCardTitle(card) {
    if (!card) return "";
    const nodes = [];
    if (card.matches?.("a, h1, h2, h3")) nodes.push(card);
    if (card.querySelectorAll) {
      nodes.push(
        ...card.querySelectorAll(
          "h2, h3, a[href*='/jobs/'], a[href*='lvk='], a[href*='lk='], [class*='title'], [data-testid*='job-title']"
        )
      );
    }
    for (const el of nodes) {
      const attr = String(el.getAttribute?.("title") || el.getAttribute?.("aria-label") || "").trim();
      if (zipLooksLikeJobTitle(attr) && attr.length < 180) return attr;
      const t = elementText(el);
      if (zipLooksLikeJobTitle(t) && t.length < 180) return t;
    }
    const line = String(elementText(card) || "")
      .split("\n")
      .map((x) => x.trim())
      .find((x) => zipLooksLikeJobTitle(x) && x.length < 160);
    return line || "";
  }

  function zipTitleFromRoot(root, doc = document) {
    const h1s = Array.from(doc.querySelectorAll("h1"))
      .map((el) => elementText(el))
      .filter((t) => zipLooksLikeJobTitle(t) && t.length < 180);
    if (h1s.length === 1) return h1s[0];

    const pool = [];
    const push = (t) => {
      const s = String(t || "").trim();
      if (s && s.length < 180) pool.push(s);
    };

    for (const t of h1s) push(t);
    push(zipHeadingBeforeJobDescription(doc, root));

    const titleSels =
      'h1, h2, h3, [data-testid*="job-title"], [data-testid*="jobTitle"], [class*="job_title"], [class*="jobTitle"], [class*="JobTitle"], [itemprop="title"]';
    if (root) {
      for (const el of root.querySelectorAll(titleSels)) push(elementText(el));
    }

    const card = zipSelectedCard(doc);
    push(zipCardTitle(card));

    const og = doc.querySelector?.('meta[property="og:title"]')?.getAttribute("content");
    push(zipCleanDocumentTitle(og || doc.title || ""));

    pool.sort((a, b) => zipTitleScore(b) - zipTitleScore(a));
    return pool.find((t) => zipTitleScore(t) > 0 && zipLooksLikeJobTitle(t)) || "";
  }

  /** The "Job description" heading that separates the poster header from related widgets. */
  function zipJdBoundary(root) {
    if (!root?.querySelectorAll) return null;
    for (const el of root.querySelectorAll("h1, h2, h3, h4, h5, p, div, span, strong")) {
      if (/^job\s*description$/i.test(elementText(el))) return el;
    }
    return null;
  }

  /** True when el sits above the JD heading (the poster block), not in the trailing widgets. */
  function zipAboveJd(el, boundary) {
    if (!el || !boundary) return true;
    try {
      const pos = boundary.compareDocumentPosition(el);
      // A wrapper that contains the heading spans both halves: treat it as below.
      if (pos & Node.DOCUMENT_POSITION_CONTAINS) return false;
      return Boolean(pos & Node.DOCUMENT_POSITION_PRECEDING);
    } catch {
      return true;
    }
  }

  const ZIP_COMPANY_SELECTORS = [
    '[data-testid*="company"]',
    '[class*="company_name"]',
    '[class*="companyName"]',
    '[class*="CompanyName"]',
    '[class*="hiringOrganization"]',
    '[class*="company"] a',
    '[itemprop="hiringOrganization"]',
    'a[href*="/co/"]',
    'a[href*="/c/"]',
    'a[href*="/company/"]',
    'a[href*="learn-more"]'
  ];

  /** Does this listing card belong to the job the detail panel is showing? */
  function zipCardMatchesTitle(card, jobTitle = "") {
    const hint = String(jobTitle || "").trim().slice(0, 18).toLowerCase();
    if (!card) return false;
    if (hint.length < 8) return true;
    return String(card.innerText || card.textContent || "")
      .toLowerCase()
      .includes(hint);
  }

  /**
   * Collect every company candidate the page offers with a confidence score, so the
   * visible poster ("See more jobs at TMS LLC") outranks the related-company card
   * ("Learn more about NVS") that ZipRecruiter renders below the job description.
   */
  function zipCompanyCandidatesFromRoot(root, doc = document, jobTitle = "") {
    const title = String(jobTitle || "").trim().toLowerCase();
    const cands = [];
    const addEl = (el, score, source) => {
      const name = zipCompanyFromCueText(elementText(el));
      if (!name || name.length > 80) return;
      if (!zipLooksLikeCompanyName(name)) return;
      if (title && name.toLowerCase() === title) return;
      cands.push({ name, score, source });
    };

    if (root) {
      cands.push(
        ...zipCompanyCandidatesFromText(
          String(root.innerText || root.textContent || ""),
          jobTitle
        )
      );

      const boundary = zipJdBoundary(root);
      for (const sel of ZIP_COMPANY_SELECTORS) {
        for (const el of root.querySelectorAll(sel)) {
          const above = zipAboveJd(el, boundary);
          addEl(el, above ? ZIP_COMPANY_SCORE.headerLink : ZIP_COMPANY_SCORE.bodyLink, "el");
        }
      }

      const labels = Array.from(root.querySelectorAll("div, span, dt, th, p")).filter((el) =>
        /^company(\s*name)?$/i.test(elementText(el))
      );
      for (const label of labels) {
        const sib =
          label.nextElementSibling ||
          label.parentElement?.nextElementSibling ||
          label.parentElement?.querySelector("dd, span, a, p");
        addEl(sib, ZIP_COMPANY_SCORE.headerLink, "label");
      }
    }

    const card = zipSelectedCard(doc, jobTitle);
    if (card && zipCardMatchesTitle(card, jobTitle)) {
      const cardText = String(card.innerText || card.textContent || "");
      for (const c of zipCompanyCandidatesFromText(cardText, jobTitle)) {
        cands.push({
          name: c.name,
          score: /:cue$/.test(c.source) ? ZIP_COMPANY_SCORE.cardCue : ZIP_COMPANY_SCORE.card,
          source: `card:${c.source}`
        });
      }
      const el = card.querySelector(
        '[class*="company"], [data-testid*="company"], a[href*="/co/"], a[href*="/c/"]'
      );
      addEl(el, ZIP_COMPANY_SCORE.card, "card:el");
    }

    if (!cands.length) {
      cands.push(
        ...zipCompanyCandidatesFromText(
          String(doc?.body?.innerText || doc?.body?.textContent || ""),
          jobTitle
        )
      );
    }
    return cands;
  }

  function zipCompanyFromRoot(root, doc = document, jobTitle = "") {
    return zipBestCompanyCandidate(zipCompanyCandidatesFromRoot(root, doc, jobTitle));
  }

  function zipTitleFromJd(jdText) {
    const lines = String(jdText || "")
      .split(/\n+/)
      .map((l) => l.trim())
      .filter(Boolean);
    for (const line of lines.slice(0, 10)) {
      if (/^job\s*description$/i.test(line)) continue;
      if (isZipHiringBanner(line)) continue;
      if (/^(location|eligibility|project|about|company|salary|compensation|posted)\s*:/i.test(line)) {
        continue;
      }
      if (/\b(must|should|eligible|investigation|looking for|we are seeking)\b/i.test(line)) {
        continue;
      }
      if (line.split(/\s+/).length > 14) continue;
      if (
        zipLooksLikeJobTitle(line) &&
        line.length < 120 &&
        /\b(developer|engineer|administrator|manager|analyst|architect|lead|consultant|specialist|director)\b/i.test(
          line
        )
      ) {
        return line;
      }
    }
    return "";
  }

  function zipJdFromRoot(root) {
    if (!root) return "";
    const headings = Array.from(root.querySelectorAll("h1, h2, h3, h4, h5, p, div, span, strong"));
    for (const h of headings) {
      if (!/^job\s*description$/i.test(elementText(h))) continue;
      let container = h.parentElement;
      for (let i = 0; i < 5 && container; i++) {
        const raw = String(container.innerText || container.textContent || "")
          .replace(/\r\n/g, "\n")
          .replace(/\n{3,}/g, "\n\n")
          .trim();
        const stripped = raw.replace(/^job\s*description\s*/i, "").trim();
        if (stripped.length > 200 && !isThinJobDescription(stripped)) {
          const cut = stripped.search(
            /\n\s*(scope of work|responsibilities|requirements|about (the )?role|what you.?ll|position overview)\b/i
          );
          if (cut > 40 && /^(source by ziprecruiter|industry:|company size:|location:)/i.test(stripped)) {
            return stripped.slice(cut).trim();
          }
          return stripped;
        }
        container = container.parentElement;
      }
      const parts = [];
      let n = h.nextElementSibling;
      while (n && parts.join("\n").length < 12000) {
        const t = String(n.innerText || n.textContent || "").trim();
        if (t && !/^job\s*description$/i.test(t)) parts.push(t);
        n = n.nextElementSibling;
      }
      const joined = parts.join("\n\n").trim();
      if (joined.length > 200) return joined;
    }

    const longest = queryLongestDescription(root, [
      '[data-testid="job-description"]',
      '[data-testid*="description"]',
      '[class*="job_description"]',
      '[class*="JobDescription"]',
      '[class*="job-description"]',
      "#job_description",
      '[itemprop="description"]'
    ]);
    if (
      longest &&
      /^(source by ziprecruiter|industry:|company size:)/i.test(longest) &&
      longest.length < 500
    ) {
      return "";
    }
    return longest;
  }

  function scrapeZipRecruiterDom(doc = document) {
    const root = zipDetailRoot(doc);
    const jdText = zipJdFromRoot(root);
    let jobTitle = zipTitleFromRoot(root, doc);
    // If we grabbed a company acronym as title, recover from a real heading — never the JD banner.
    if (!zipLooksLikeJobTitle(jobTitle)) {
      const fromJd = zipTitleFromJd(jdText);
      if (fromJd) jobTitle = fromJd;
    }

    const best = zipCompanyFromRoot(root, doc, jobTitle);
    let companyName = best?.name || "";
    let companyScore = companyName ? best.score : 0;
    // Mis-assigned short title → company (e.g. title was "NVS").
    if (!companyName && jobTitle && !zipLooksLikeJobTitle(jobTitle) && zipLooksLikeCompanyName(jobTitle)) {
      companyName = jobTitle;
      companyScore = ZIP_COMPANY_SCORE.headerLine;
      jobTitle = zipTitleFromJd(jdText) || zipTitleFromRoot(root, doc) || "";
      if (companyName && companyName.toLowerCase() === String(jobTitle).toLowerCase()) {
        companyName = "";
        companyScore = 0;
      }
    }
    const card = zipSelectedCard(doc, jobTitle);

    const text = (selector) => (root ? elementText(root.querySelector(selector)) : "");
    const link =
      zipHrefFromEl(card) ||
      zipHrefFromEl(root) ||
      zipRecruiterCanonicalLink() ||
      "";

    const pageText = root ? elementText(root) : "";
    const location =
      text('[data-testid*="location"]') ||
      text('[class*="location"]') ||
      text('[itemprop="jobLocation"]') ||
      (pageText.match(
        /([A-Za-z .'-]+,\s*[A-Z]{2})(?:\s*[•·|-]\s*(Remote|Hybrid|On-?site))?/i
      ) || [])[0] ||
      "";

    const oneClick = /\b(1[- ]?click\s*apply|quick\s*apply)\b/i.test(pageText);

    return {
      jobTitle: zipLooksLikeJobTitle(jobTitle) ? jobTitle : "",
      companyName,
      companyScore,
      jobLocation: location,
      jdText,
      jdLink: link,
      applyLink: link,
      salaryRaw: "",
      workArrangement: /\bremote\b/i.test(`${location} ${pageText}`)
        ? "Remote"
        : /\bhybrid\b/i.test(`${location} ${pageText}`)
          ? "Hybrid"
          : "",
      hostedApply: oneClick,
      datePosted:
        text('[data-testid*="posted"]') ||
        text('[class*="posted"]') ||
        (pageText.match(/posted\s+\d+\s+(day|hour|week|month)s?\s+ago/i) || [])[0] ||
        ""
    };
  }

  function mergeZipRecruiterScrape(schema, dom) {
    schema = schema || {};
    dom = dom || {};
    const onSearch = /jobs-search/i.test(location.pathname || "");
    // On SERP, schema.org / first-card metadata is often the wrong job — prefer panel DOM.
    const domTitle = String(dom.jobTitle || "").trim();
    const schemaTitle = String(schema.jobTitle || "").trim();
    const jobTitle = zipLooksLikeJobTitle(domTitle)
      ? domTitle
      : onSearch
        ? ""
        : zipLooksLikeJobTitle(schemaTitle)
          ? schemaTitle
          : "";
    const jdText = pickLongestText(
      isThinJobDescription(dom.jdText) ? "" : dom.jdText,
      onSearch ? "" : schema.jdText
    );
    if (!jobTitle && !jdText) return null;
    const link =
      zipRecruiterCanonicalLink(dom.jdLink || dom.applyLink || "") ||
      (!onSearch ? zipRecruiterCanonicalLink(schema.jdLink || schema.applyLink || "") : "") ||
      zipRecruiterCanonicalLink() ||
      "";
    const salaryRaw =
      dom.salaryRaw ||
      [schema.salaryMin, schema.salaryMax].filter(Boolean).join(" - ") ||
      "";
    const domCompany = String(dom.companyName || "").trim();
    const schemaCompany = String((!onSearch ? schema.companyName : "") || "").trim();
    const companyName = domCompany || schemaCompany;
    // Keep the confidence so a later canonical-page fetch cannot overwrite the visible poster.
    const companyScore = domCompany
      ? Number(dom.companyScore) || ZIP_COMPANY_SCORE.headerLine
      : companyName
        ? ZIP_COMPANY_SCORE.schema
        : 0;
    return {
      ...(!onSearch ? schema : {}),
      ...dom,
      jobTitle,
      companyName:
        companyName && companyName.toLowerCase() !== jobTitle.toLowerCase() ? companyName : "",
      companyScore:
        companyName && companyName.toLowerCase() !== jobTitle.toLowerCase() ? companyScore : 0,
      jdLink: link || (!onSearch ? String(schema.jdLink || "").trim() : "") || "",
      jdText,
      applyLink: link || (!onSearch ? String(schema.applyLink || "").trim() : "") || link,
      workArrangement: dom.workArrangement || (!onSearch ? schema.workArrangement : "") || "",
      employmentType: dom.employmentType || (!onSearch ? schema.employmentType : "") || "",
      salaryMin: (!onSearch ? schema.salaryMin : "") || "",
      salaryMax: (!onSearch ? schema.salaryMax : "") || "",
      salaryRaw,
      hostedApply: Boolean(dom.hostedApply),
      datePosted: dom.datePosted || (!onSearch ? schema.datePosted : "") || "",
      jobLocation: dom.jobLocation || (!onSearch ? schema.jobLocation : "") || ""
    };
  }

  /** Keep the higher-confidence company when two scrapes of the same job disagree. */
  function zipPickCompany(current, next) {
    const a = { name: String(current?.companyName || "").trim(), score: Number(current?.companyScore) || 0 };
    const b = { name: String(next?.companyName || "").trim(), score: Number(next?.companyScore) || 0 };
    if (!b.name) return a;
    if (!a.name) return b;
    return b.score > a.score ? b : a;
  }

  function zipScrapeComplete(data) {
    if (!data) return false;
    const title = String(data.jobTitle || "").trim();
    const company = String(data.companyName || "").trim();
    const jd = String(data.jdText || "").trim();
    const link = String(data.jdLink || "").trim();
    if (!zipLooksLikeJobTitle(title)) return false;
    if (isThinJobDescription(jd)) return false;
    if (!link || /jobs-search/i.test(link)) return false;
    if (!company) return false;
    return true;
  }

  async function scrapeZipRecruiter() {
    let data = mergeZipRecruiterScrape(scrapeSchemaOrgJobPosting(), scrapeZipRecruiterDom(document));
    if (zipScrapeComplete(data)) return data;

    for (const waitMs of [400, 900, 1400, 2000]) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      const next = mergeZipRecruiterScrape(
        scrapeSchemaOrgJobPosting(),
        scrapeZipRecruiterDom(document)
      );
      data = {
        ...(data || {}),
        ...(next || {}),
        jobTitle:
          next?.jobTitle && zipLooksLikeJobTitle(next.jobTitle)
            ? next.jobTitle
            : data?.jobTitle && zipLooksLikeJobTitle(data.jobTitle)
              ? data.jobTitle
              : next?.jobTitle || data?.jobTitle || "",
        companyName: zipPickCompany(data, next).name,
        companyScore: zipPickCompany(data, next).score,
        jdText: pickLongestText(data?.jdText, next?.jdText),
        jdLink:
          (next?.jdLink && !/jobs-search/i.test(next.jdLink) ? next.jdLink : "") ||
          (data?.jdLink && !/jobs-search/i.test(data.jdLink) ? data.jdLink : "") ||
          next?.jdLink ||
          data?.jdLink ||
          ""
      };
      if (zipScrapeComplete(data)) return data;
    }

    // If still incomplete but we have a job link, fetch the canonical detail page.
    const jobLink = String(data?.jdLink || zipRecruiterCanonicalLink() || "").trim();
    if (jobLink && !/jobs-search/i.test(jobLink)) {
      try {
        const res = await fetch(jobLink, {
          credentials: "include",
          headers: { Accept: "text/html" },
          cache: "no-store"
        });
        if (res.ok) {
          const html = await res.text();
          const detailDoc = new DOMParser().parseFromString(html, "text/html");
          const detail = mergeZipRecruiterScrape(
            (() => {
              // Temporarily read LD from fetched doc.
              const scripts = detailDoc.querySelectorAll('script[type="application/ld+json"]');
              for (const s of scripts) {
                try {
                  const parsed = JSON.parse(s.textContent || "");
                  const nodes = Array.isArray(parsed)
                    ? parsed
                    : Array.isArray(parsed?.["@graph"])
                      ? parsed["@graph"]
                      : [parsed];
                  for (const node of nodes) {
                    const type = node?.["@type"];
                    const isJob =
                      type === "JobPosting" ||
                      (Array.isArray(type) && type.includes("JobPosting"));
                    if (!isJob) continue;
                    return {
                      jobTitle: String(node.title || node.name || "").trim(),
                      companyName: String(
                        node.hiringOrganization?.name ||
                          node.hiringOrganization?.legalName ||
                          ""
                      ).trim(),
                      jdText: htmlToPlainText(node.description || ""),
                      jdLink: jobLink,
                      employmentType: normalizeEmploymentType(node.employmentType),
                      datePosted: String(node.datePosted || "").trim(),
                      jobLocation: extractSchemaLocation(node)
                    };
                  }
                } catch (err) {
                  globalThis.__bbSwallow?.(err);
                  /* continue */
                }
              }
              return null;
            })(),
            scrapeZipRecruiterDom(detailDoc)
          );
          data = {
            ...(data || {}),
            ...(detail || {}),
            jobTitle:
              detail?.jobTitle && !zipJunkTitle(detail.jobTitle)
                ? detail.jobTitle
                : data?.jobTitle || "",
            companyName: zipPickCompany(data, detail).name,
            companyScore: zipPickCompany(data, detail).score,
            jdText: pickLongestText(data?.jdText, detail?.jdText),
            jdLink: jobLink
          };
        }
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* keep DOM result */
      }
    }

    return data && (data.jobTitle || data.jdText) && (!data.jobTitle || !zipJunkTitle(data.jobTitle))
      ? data
      : null;
  }

  function diceIdFromUrl(url = location.href) {
    try {
      const u = new URL(String(url || ""), "https://www.dice.com");
      const selected = u.searchParams.get("selectedJobId");
      if (selected) return selected;
      const parts = u.pathname.split("/").filter(Boolean);
      const detailIdx = parts.findIndex((p) => p === "job-detail" || p === "detail");
      if (detailIdx >= 0 && parts[detailIdx + 1]) {
        const a = parts[detailIdx + 1];
        const b = parts[detailIdx + 2] || "";
        // Modern: /job-detail/{uuid}. Legacy: /job-detail/{slug}/{id}.
        if (parts[detailIdx] === "job-detail" && b && !/^[0-9a-f-]{36}$/i.test(a)) {
          return b;
        }
        return a;
      }
      return u.searchParams.get("jobId") || u.searchParams.get("id") || "";
    } catch {
      return "";
    }
  }

  function elementText(el) {
    return el ? String(el.textContent || "").replace(/\s+/g, " ").trim() : "";
  }

  function locationFromLd(ld) {
    if (!ld) return "";
    if (ld.applicantLocationRequirements?.name) {
      return String(ld.applicantLocationRequirements.name).trim();
    }
    const loc = ld.jobLocation;
    if (typeof loc === "string") return loc.trim();
    const first = Array.isArray(loc) ? loc[0] : loc;
    if (!first) return "";
    if (typeof first === "string") return first.trim();
    const addr = first.address || {};
    return (
      [addr.addressLocality, addr.addressRegion, addr.addressCountry]
        .map((x) => String(x || "").trim())
        .filter(Boolean)
        .join(", ") ||
      String(first.name || "").trim()
    );
  }

  function salaryBoundsFromLd(ld) {
    const raw = ld?.baseSalary?.value ?? ld?.estimatedSalary?.value;
    if (raw == null || raw === "") return { min: "", max: "" };
    if (typeof raw === "number" || typeof raw === "string") {
      const n = String(raw).trim();
      return { min: n, max: n };
    }
    return {
      min: raw.minValue != null ? String(raw.minValue) : "",
      max: raw.maxValue != null ? String(raw.maxValue) : ""
    };
  }

  function diceJunkTitle(title) {
    const t = String(title || "").trim();
    if (!t) return true;
    if (t.length < 3) return true;
    return /^(jobs?|search|results?|dice|filter|sign\s*in|log\s*in)\b/i.test(t);
  }

  function diceDetailRoot(doc = document) {
    // Prefer a panel that already has a job description (SERP side panel or detail page).
    const candidates = Array.from(
      doc.querySelectorAll(
        '[class*="@container/job-detail"], [data-testid*="job-detail"], [data-testid*="JobDetail"], [class*="job-detail"], aside[class*="job"], [role="main"], main'
      )
    );
    for (const el of candidates) {
      if (
        el.querySelector(
          '[class*="jobDescription"], #jobDescription, [data-cy="jobDescription"], [class*="job-description"]'
        )
      ) {
        return el;
      }
    }
    for (const el of candidates) {
      if (el.querySelector("h1, [class*='jobTitle']")) return el;
    }
    return candidates[0] || doc.body || doc;
  }

  function diceCompanyFromDom(root) {
    const hrefs = [
      'a[href*="/company-profile/"]',
      'a[href*="/company/"]',
      'a[href*="companyProfile"]'
    ];
    for (const sel of hrefs) {
      for (const a of root.querySelectorAll(sel)) {
        const t = elementText(a);
        if (t && t.length < 120 && !/^view\b/i.test(t)) return t;
      }
    }
    return (
      elementText(root.querySelector('[data-cy="companyNameLink"]')) ||
      elementText(root.querySelector('[data-cy="companyName"]')) ||
      elementText(root.querySelector('[data-testid*="company"]')) ||
      elementText(root.querySelector("[class*='companyName']")) ||
      elementText(root.querySelector("[class*='CompanyName']")) ||
      elementText(root.querySelector("[class*='employerName']")) ||
      ""
    );
  }

  function diceIdFromDom(doc = document) {
    const fromUrl = diceIdFromUrl(doc.defaultView?.location?.href || location.href);
    if (fromUrl) return fromUrl;
    // Only trust a job-detail link inside the detail panel — never the first SERP card.
    const root = diceDetailRoot(doc);
    const href = root.querySelector('a[href*="/job-detail/"]')?.getAttribute("href") || "";
    return diceIdFromUrl(href) || "";
  }

  function diceCanonicalLink(jobId) {
    if (jobId) return `https://www.dice.com/job-detail/${jobId}`;
    try {
      if (/\/job-detail\//i.test(location.pathname)) {
        const u = new URL(location.href);
        u.hash = "";
        u.search = "";
        return u.toString();
      }
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
    return canonicalPageUrl();
  }

  function diceJobPostingFromNextData(doc = document) {
    const next = readJsonScript("__NEXT_DATA__", doc);
    if (!next) return null;
    const stack = [next];
    const seen = new Set();
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== "object") continue;
      if (seen.has(node)) continue;
      seen.add(node);
      const type = node["@type"];
      if (type === "JobPosting" || (Array.isArray(type) && type.includes("JobPosting"))) {
        return node;
      }
      if (node.title && (node.description || node.jobDescription) && node.hiringOrganization) {
        return {
          "@type": "JobPosting",
          title: node.title,
          description: node.description || node.jobDescription,
          hiringOrganization: node.hiringOrganization,
          url: node.url || node.detailUrl || "",
          datePosted: node.datePosted || node.postedDate || "",
          employmentType: node.employmentType || "",
          jobLocationType: node.jobLocationType || "",
          jobLocation: node.jobLocation
        };
      }
      if (Array.isArray(node)) {
        for (const item of node) stack.push(item);
      } else {
        for (const v of Object.values(node)) {
          if (v && typeof v === "object") stack.push(v);
        }
      }
      if (seen.size > 4000) break;
    }
    return null;
  }

  function assembleDiceFromLd(ld, { jobId = "", dom = null } = {}) {
    if (!ld && !dom) return null;
    ld = ld || {};
    dom = dom || {};

    const ldOrg = ld.hiringOrganization;
    const ldCompany =
      (ldOrg && (ldOrg.name || ldOrg.legalName)) ||
      (typeof ldOrg === "string" ? ldOrg : "") ||
      "";
    const salary = salaryBoundsFromLd(ld);
    const remoteFromLd =
      String(ld.jobLocationType || "").toUpperCase() === "TELECOMMUTE" ? "Remote" : "";

    let jdText = String(dom.jdText || "").trim();
    if (!jdText && ld.description) jdText = htmlToPlainText(ld.description);

    const skills = Array.isArray(dom.skills) ? dom.skills.filter(Boolean) : [];
    if (skills.length && jdText && !/^Key skills:/i.test(jdText)) {
      jdText = `Key skills:\n${skills.join("; ")}\n\n${jdText}`;
    } else if (skills.length && !jdText) {
      jdText = `Key skills:\n${skills.join("; ")}`;
    }

    const id =
      jobId ||
      String(ld.identifier?.value || "") ||
      diceIdFromUrl(String(ld.url || "")) ||
      "";
    const domTitle = String(dom.jobTitle || "").trim();
    const ldTitle = String(ld.title || ld.name || "").trim();
    const jobTitle = !diceJunkTitle(domTitle)
      ? domTitle
      : ldTitle || (diceJunkTitle(domTitle) ? "" : domTitle);
    const companyName = String(dom.companyName || "").trim() || String(ldCompany).trim();

    if (!jobTitle && !jdText) return null;

    return {
      jobId: id,
      jobTitle,
      companyName,
      jdLink: diceCanonicalLink(id),
      jdText,
      applyLink: String(ld.url || "").trim(),
      workArrangement: String(dom.workArrangement || "").trim() || remoteFromLd,
      employmentType: normalizeEmploymentType(
        dom.employmentType || ld.employmentType
      ),
      salaryMin: salary.min,
      salaryMax: salary.max,
      datePosted:
        String(dom.datePosted || "").trim() || String(ld.datePosted || "").trim(),
      jobLocation: String(dom.jobLocation || "").trim() || locationFromLd(ld)
    };
  }

  /**
   * Dice scrape for the current redesigned UI:
   * - Dedicated /job-detail/{uuid} pages embed schema.org JobPosting JSON-LD.
   * - Search SERP uses a side panel (`?selectedJobId=`) with NO JSON-LD and no
   *   legacy data-cy hooks; JD lives in a CSS-module class containing
   *   "jobDescription". When the panel is incomplete we fetch the detail URL.
   */
  function scrapeDiceDom(doc = document) {
    const root = diceDetailRoot(doc);
    const text = elementText;

    const titleEl =
      root.querySelector('[data-cy="jobTitle"]') ||
      root.querySelector('[data-testid*="jobTitle"]') ||
      root.querySelector('[class*="jobTitle"]') ||
      root.querySelector("h1") ||
      root.querySelector("h2");

    const locationEl =
      root.querySelector('[data-cy="location"]') ||
      root.querySelector('[data-cy="jobLocation"]') ||
      root.querySelector('[data-testid*="location"]') ||
      root.querySelector('[class*="jobLocation"]') ||
      root.querySelector('[class*="Location"]');

    const jdText = queryLongestDescription(root, [
      '[class*="jobDescription"]',
      '[class*="job-detail-description"]',
      "#jobDescription",
      '[data-cy="jobDescription"]',
      '[class*="job-description"]',
      '[data-testid*="description"]',
      '[id*="description"]',
      '[itemprop="description"]'
    ]);

    const skills = Array.from(
      root.querySelectorAll(
        '[data-cy="skillsList"] li, [data-cy="chip"], [class*="SkillChip"], [class*="SkillBadge"], [class*="skillsList"] li'
      )
    )
      .map((el) => text(el))
      .filter(Boolean)
      .slice(0, 40);

    let workArrangement = "";
    let datePosted = "";
    const headerBits = Array.from(root.querySelectorAll("span, div, p, li, time"))
      .map((el) => text(el))
      .filter((t) => t && t.length < 80);
    for (const t of headerBits) {
      if (!workArrangement && /\b(Remote|Hybrid|On-?site)\b/i.test(t)) {
        if (/remote/i.test(t)) workArrangement = "Remote";
        else if (/hybrid/i.test(t)) workArrangement = "Hybrid";
        else workArrangement = "On-site";
      }
      if (!datePosted && /^(today|yesterday|\d+\s*(day|hour|week|month)s?\s*ago)$/i.test(t)) {
        datePosted = t;
      }
    }
    datePosted =
      datePosted ||
      text(root.querySelector('[data-cy="postedDate"]')) ||
      text(root.querySelector("time")) ||
      "";

    const rawTitle = text(titleEl);
    return {
      jobTitle: diceJunkTitle(rawTitle) ? "" : rawTitle,
      companyName: diceCompanyFromDom(root),
      jobLocation: text(locationEl),
      jdText,
      workArrangement:
        workArrangement ||
        text(root.querySelector('[data-cy="workplaceType"]')) ||
        text(root.querySelector('[data-cy="workSettings"]')) ||
        "",
      employmentType:
        text(root.querySelector('[data-cy="employmentDetails"]')) ||
        text(root.querySelector('[data-cy="employmentType"]')) ||
        "",
      datePosted,
      skills
    };
  }

  function scrapeDiceOnce(doc = document) {
    const jobId = diceIdFromDom(doc);
    const dom = scrapeDiceDom(doc);
    const ld = findJobPostingLdJson(doc) || diceJobPostingFromNextData(doc);
    return assembleDiceFromLd(ld, { jobId, dom });
  }

  async function fetchDiceDetailDocument(jobId) {
    if (!jobId) return null;
    try {
      const res = await fetch(`https://www.dice.com/job-detail/${jobId}`, {
        credentials: "include",
        headers: { Accept: "text/html" },
        cache: "no-store"
      });
      if (!res.ok) return null;
      const html = await res.text();
      return new DOMParser().parseFromString(html, "text/html");
    } catch {
      return null;
    }
  }

  function mergeDiceScrapes(base, next) {
    if (!base) return next;
    if (!next) return base;
    const pickLonger = (a, b) => (String(b || "").length > String(a || "").length ? b : a);
    const pickTitle = () => {
      const n = String(next.jobTitle || "").trim();
      const b = String(base.jobTitle || "").trim();
      if (n && !diceJunkTitle(n)) return n;
      if (b && !diceJunkTitle(b)) return b;
      return n || b || "";
    };
    return {
      ...base,
      ...next,
      companyName: next.companyName || base.companyName || "",
      jobTitle: pickTitle(),
      jdText: pickLonger(base.jdText, next.jdText) || "",
      workArrangement: next.workArrangement || base.workArrangement || "",
      employmentType: next.employmentType || base.employmentType || "",
      salaryMin: next.salaryMin || base.salaryMin || "",
      salaryMax: next.salaryMax || base.salaryMax || "",
      datePosted: next.datePosted || base.datePosted || "",
      jobLocation: next.jobLocation || base.jobLocation || "",
      jobId: next.jobId || base.jobId || "",
      jdLink: next.jdLink || base.jdLink || ""
    };
  }

  function diceScrapeComplete(data) {
    if (!data) return false;
    const title = String(data.jobTitle || "").trim();
    const jd = String(data.jdText || "").trim();
    return Boolean(title && !diceJunkTitle(title) && !isThinJobDescription(jd));
  }

  async function scrapeDice() {
    let data = scrapeDiceOnce(document);
    if (diceScrapeComplete(data) && data.companyName) return data;

    // SERP side panel: fetch canonical /job-detail/{id} (JSON-LD / __NEXT_DATA__).
    const jobId = data?.jobId || diceIdFromDom(document);
    if (jobId) {
      const detailDoc = await fetchDiceDetailDocument(jobId);
      if (detailDoc) {
        data = mergeDiceScrapes(data, scrapeDiceOnce(detailDoc));
        if (diceScrapeComplete(data) && data.companyName) return data;
      }
    }

    // Poll live tab while the SPA hydrates the selected job panel.
    for (const waitMs of [400, 800, 1200, 2000]) {
      await new Promise((r) => setTimeout(r, waitMs));
      data = mergeDiceScrapes(data, scrapeDiceOnce(document));
      if (diceScrapeComplete(data) && data.companyName) return data;
      if (diceScrapeComplete(data)) return data;
    }

    return data && (data.jobTitle || data.jdText) ? data : null;
  }

  /**
   * LinkedIn jobs scrape (classic /jobs/view + search split-pane + AI Search).
   * Prefer the right-hand detail pane — never the left results list alone.
   * Skip AI match / BETA summary cards so they are not treated as the JD body.
   *
   * AI Search (/jobs/search-results/) often uses hashed class names, lazy-loads
   * the description until the detail pane scrolls, and may omit the English
   * "About the job" heading (or localize it). Guest HTML also has no heading —
   * only `.show-more-less-html__markup` / `.description__text`.
   */
  const LINKEDIN_ABOUT_JOB_RE =
    /\b(about the job|about this job|job description|job details|sobre a vaga|descri[cç][aã]o(?:\s+da)?\s+vaga|acerca del empleo|descripci[oó]n del (?:empleo|puesto)|stellenbeschreibung|à propos du poste)\b/i;
  const LINKEDIN_ABOUT_JOB_HEADING_RE =
    /^(about the job|about this job|job description|job details|sobre a vaga|descri[cç][aã]o(?:\s+da)?\s+vaga|acerca del empleo|descripci[oó]n del (?:empleo|puesto)|stellenbeschreibung|à propos du poste)$/i;

  function linkedInJunkTitle(title) {
    const t = String(title || "").trim();
    if (!t || t.length < 3) return true;
    if (/\d+\s+jobs?\s+in\b/i.test(t)) return true;
    return /^(jobs?|search|results?|linkedin|filter|sign\s*in|log\s*in|home|feed|notifications?)\b/i.test(
      t
    );
  }

  function linkedInIdFromUrl(url = location.href) {
    const raw = String(url || location.href || "");
    try {
      const u = new URL(raw, location.origin);
      const queryId =
        u.searchParams.get("currentJobId") ||
        u.searchParams.get("jobId") ||
        u.searchParams.get("trkJobId") ||
        "";
      if (/^\d{6,}$/.test(queryId)) return queryId;
      const path =
        u.pathname.match(/\/jobs\/view\/(\d+)/i)?.[1] ||
        u.pathname.match(/\/jobs\/collections\/[^/]+\/(\d+)/i)?.[1] ||
        u.pathname.match(/\/jobs\/search-results\/(\d+)/i)?.[1] ||
        "";
      if (path) return path;
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* fall through to regex */
    }
    return (
      raw.match(/[?&#]currentJobId=(\d{6,})/i)?.[1] ||
      raw.match(/\/jobs\/view\/(\d{6,})/i)?.[1] ||
      raw.match(/urn:li:jobPosting:(\d{6,})/i)?.[1] ||
      ""
    );
  }

  function linkedInIdFromUrn(value) {
    const m = String(value || "").match(/urn:li:(?:fsd_)?jobPosting:(\d+)/i);
    return m ? m[1] : "";
  }

  function linkedInIsAiSearchPath(url = location.href) {
    try {
      return /\/jobs\/search-results\b/i.test(new URL(String(url || ""), location.origin).pathname);
    } catch {
      return /\/jobs\/search-results\b/i.test(String(url || ""));
    }
  }

  function linkedInCsrfToken() {
    const fromCookie =
      document.cookie.match(/(?:^|;\s*)JSESSIONID="?([^";]+)"?/)?.[1] ||
      document.cookie.match(/(?:^|;\s*)csrf-token="?([^";]+)"?/)?.[1] ||
      "";
    if (fromCookie) return fromCookie;
    return (
      document.querySelector('meta[name="csrf-token"]')?.getAttribute("content") ||
      document.querySelector('input[name="csrfToken"]')?.value ||
      ""
    );
  }

  function linkedInIsSearchChromeUrl(url) {
    try {
      const u = new URL(String(url || ""), location.origin);
      return /\/jobs\/(search-results|search|collections)\b/i.test(u.pathname);
    } catch {
      return /\/jobs\/(search-results|search|collections)\b/i.test(String(url || ""));
    }
  }

  /** Always prefer a clean /jobs/view/{id} permalink — never bare search-results. */
  function linkedInCanonicalLink(jobId) {
    const id = String(jobId || "").trim() || linkedInIdFromUrl(location.href);
    if (/^\d{6,}$/.test(id)) return `https://www.linkedin.com/jobs/view/${id}`;
    try {
      if (/\/jobs\/view\//i.test(location.pathname)) {
        const fromPath = linkedInIdFromUrl(location.href);
        if (fromPath) return `https://www.linkedin.com/jobs/view/${fromPath}`;
      }
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
    // Avoid returning https://www.linkedin.com/jobs/search-results (canonical tag).
    const page = canonicalPageUrl();
    if (page && !linkedInIsSearchChromeUrl(page) && /\/jobs\/view\//i.test(page)) {
      return page.split("?")[0].replace(/\/$/, "");
    }
    return "";
  }

  function linkedInIsAiMatchNoise(el) {
    // null ancestor from closest() means "not inside an AI card" — not noise.
    if (!el) return false;
    const cls = String(el.className || "").toLowerCase();
    const label = `${el.getAttribute?.("aria-label") || ""} ${el.getAttribute?.("data-test-id") || ""}`.toLowerCase();
    // Keep class checks specific. Do NOT match bare "ai-search" — that string appears
    // on real JD chrome for LinkedIn AI Search (/jobs/search-results/).
    if (
      /(jobs-ai-match|jobs-ai-ask|ai-match-card|job-match-card|hiring-assistant|profile-match|jobs-premium-match)/i.test(
        `${cls} ${label}`
      )
    ) {
      return true;
    }
    const preview = String(el.innerText || el.textContent || "")
      .trim()
      .slice(0, 220)
      .toLowerCase();
    return (
      /show match details/.test(preview) ||
      /your profile and resume match/.test(preview) ||
      /how ai search works/.test(preview) ||
      (/^\s*beta\b/.test(preview) && /match/.test(preview))
    );
  }

  const LINKEDIN_JD_SELECTORS = [
    "#job-details",
    ".jobs-description__content",
    ".jobs-box__html-content",
    ".jobs-description-content__text--stretch",
    ".jobs-description-content__text",
    ".jobs-description__text",
    ".jobs-description__container",
    ".show-more-less-html__markup",
    ".description__text",
    ".jobs-description",
    '[data-testid="job-description"]',
    '[data-testid="job-description-text"]',
    '[data-testid="expandable-text-box"]',
    '[data-test-expandable-text-box]',
    '[class*="jobs-description__content"]',
    '[class*="jobs-box__html-content"]',
    '[class*="expandable-text"]'
  ];

  function linkedInNodeHasJd(el) {
    if (!el) return false;
    try {
      if (el.querySelector?.(LINKEDIN_JD_SELECTORS.join(", "))) return true;
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
    // Semantic / AI search often uses hashed class names with no #job-details.
    const sample = String(el.innerText || el.textContent || "").slice(0, 8000);
    if (LINKEDIN_ABOUT_JOB_RE.test(sample) && sample.length > 220) return true;
    // No localized heading: treat a long detail body (minus AI match chrome) as JD-bearing.
    if (sample.length < 500) return false;
    if (linkedInIsAiMatchNoise(el) && sample.length < 900) return false;
    const stripped = linkedInDescriptionFromPlainText(sample);
    return stripped.length > 280 && !isThinJobDescription(stripped);
  }

  function linkedInNodeHasTitle(el) {
    if (!el?.querySelector) return false;
    try {
      return Boolean(
        el.querySelector(
          [
            ".job-details-jobs-unified-top-card__job-title",
            ".jobs-unified-top-card__job-title",
            ".top-card-layout__title",
            ".topcard__title",
            "h1",
            "h2"
          ].join(", ")
        )
      );
    } catch {
      return false;
    }
  }

  function linkedInDetailRoot(doc = document) {
    const selectors = [
      ".jobs-search__job-details--container",
      ".jobs-details",
      ".scaffold-layout__detail",
      ".jobs-search__job-details",
      '[class*="jobs-search__job-details"]',
      ".jobs-search-results-list__list-detail",
      '[class*="job-details-page"]',
      ".jobs-details__main-content",
      "#job-details",
      // Top-card selectors are last on purpose — title-only nodes must not win
      // over a parent that also wraps About the job.
      '[class*="job-details-jobs-unified-top-card"]',
      '[data-job-id]',
      "main",
      '[role="main"]'
    ];
    const candidates = [];
    for (const sel of selectors) {
      try {
        candidates.push(...doc.querySelectorAll(sel));
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* invalid selector */
      }
    }
    const scored = [];
    for (const el of candidates) {
      if (!el || scored.includes(el)) continue;
      const hasJd = linkedInNodeHasJd(el);
      const hasTitle = linkedInNodeHasTitle(el);
      if (!hasJd && !hasTitle) continue;
      scored.push(el);
      if (hasJd && hasTitle) return el;
    }
    for (const el of scored) {
      if (linkedInNodeHasJd(el)) return el;
    }
    // AI Search / search-results often mounts the unified top card as a sibling of
    // the description. Walk up from a title-only hit until About the job is inside.
    for (const el of scored) {
      let node = el?.parentElement || null;
      for (let depth = 0; node && depth < 10; depth += 1) {
        if (linkedInNodeHasJd(node)) return node;
        node = node.parentElement;
      }
    }
    if (linkedInNodeHasJd(doc)) return doc.body || doc;
    return scored[0] || doc.body || doc;
  }

  /** AI Search lazy-loads the JD until the detail pane is scrolled. */
  function linkedInRevealDetailPane(root) {
    const scopes = [];
    const push = (el) => {
      if (el && !scopes.includes(el)) scopes.push(el);
    };
    push(root);
    push(root?.closest?.(".scaffold-layout__detail, .jobs-search__job-details, .jobs-details, [class*='job-details']"));
    try {
      document
        .querySelectorAll(
          ".scaffold-layout__detail, .jobs-search__job-details--container, .jobs-search__job-details, .jobs-details__main-content"
        )
        .forEach(push);
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }
    for (const scope of scopes) {
      if (!scope) continue;
      try {
        if (typeof scope.scrollTop === "number" && scope.scrollHeight > scope.clientHeight + 40) {
          const prev = scope.scrollTop;
          scope.scrollTop = Math.min(scope.scrollHeight, prev + Math.max(480, scope.clientHeight));
          scope.scrollTop = Math.min(scope.scrollHeight, scope.scrollTop + 480);
        }
        scope.querySelectorAll?.("*").forEach((el) => {
          if (!(el instanceof HTMLElement)) return;
          if (el.scrollHeight > el.clientHeight + 80 && el.clientHeight > 120) {
            try {
              el.scrollTop = Math.min(el.scrollHeight, el.scrollTop + 600);
            } catch (err) {
              globalThis.__bbSwallow?.(err);
              /* ignore */
            }
          }
        });
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* ignore */
      }
    }
  }

  function linkedInExpandDescription(root) {
    if (!root?.querySelectorAll) return false;
    // Unclamp CSS-collapsed markup even when the Show more control is a no-op.
    try {
      root
        .querySelectorAll(
          ".show-more-less-html__markup--clamp-after-5, [class*='markup--clamp'], [class*='line-clamp'], [data-testid='expandable-text-box']"
        )
        .forEach((el) => {
          el.classList.remove("show-more-less-html__markup--clamp-after-5");
          if (el.style) {
            el.style.maxHeight = "none";
            el.style.webkitLineClamp = "unset";
            el.style.display = "block";
            el.style.overflow = "visible";
            el.style.webkitBoxOrient = "unset";
          }
          if (el.hasAttribute?.("aria-expanded")) el.setAttribute("aria-expanded", "true");
        });
      root.querySelectorAll("section.show-more-less-html").forEach((sec) => {
        sec.removeAttribute("data-max-lines");
      });
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }

    let clicked = false;
    const clickEl = (el) => {
      if (!el) return;
      try {
        el.click();
        clicked = true;
      } catch {
        try {
          el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
          clicked = true;
        } catch (err) {
          globalThis.__bbSwallow?.(err);
          /* ignore */
        }
      }
    };

    // AI Search: expandable-text-box with inline "… more" / "... more"
    for (const box of root.querySelectorAll(
      '[data-testid="expandable-text-box"], [data-test-expandable-text-box], [class*="expandable-text"], [class*="ExpandableText"]'
    )) {
      const t = elementText(box);
      if (/(?:\u2026|\.{2,3})\s*more\b|\bmore\b\s*$/i.test(t) || box.getAttribute("aria-expanded") === "false") {
        clickEl(box);
        clickEl(box.parentElement);
        for (const near of box.querySelectorAll?.(
          'button, [role="button"], a, span[tabindex], [aria-expanded="false"], span, div'
        ) || []) {
          const nearLabel = elementText(near);
          if (
            nearLabel &&
            nearLabel.length <= 28 &&
            /^(?:\u2026|\.{0,3})\s*more$|^more$|^see more$|^show more$/i.test(nearLabel)
          ) {
            clickEl(near);
          }
        }
        const collapsed = box.parentElement?.querySelector?.(
          'button, [role="button"], a, span[tabindex], [aria-expanded="false"]'
        );
        clickEl(collapsed);
      }
    }

    // Text-node walk: LinkedIn often puts only "more" / "… more" in a leaf span.
    try {
      const doc = root.ownerDocument || document;
      const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let textNode = walker.nextNode();
      while (textNode) {
        const raw = String(textNode.textContent || "").replace(/\u00a0/g, " ").trim();
        if (raw && raw.length <= 28 && /^(?:\u2026|\.{0,3})\s*more$|^more$|^see more$|^show more$/i.test(raw)) {
          const el = textNode.parentElement;
          const nearAbout =
            el?.closest?.(
              "section, article, .jobs-description, #job-details, [class*='description'], [class*='about'], [data-testid='expandable-text-box'], [class*='expandable']"
            ) || LINKEDIN_ABOUT_JOB_RE.test(String(root?.innerText || "").slice(0, 2500));
          if (nearAbout) {
            clickEl(el);
            clickEl(el?.closest?.('button, a, [role="button"], [tabindex]'));
          }
        }
        textNode = walker.nextNode();
      }
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }

    // Bare "more" / "… more" controls next to About the job.
    for (const el of root.querySelectorAll("button, a, span, div, [role='button']")) {
      const label = elementText(el);
      if (!label || label.length > 28) continue;
      if (
        !/^(?:\u2026|\.{0,3})\s*more$/i.test(label) &&
        !/^see more$/i.test(label) &&
        !/^show more$/i.test(label) &&
        !/^more$/i.test(label)
      ) {
        continue;
      }
      const nearAbout =
        el.closest?.(
          "section, article, .jobs-description, #job-details, [class*='description'], [class*='about'], [data-testid='expandable-text-box'], [class*='expandable']"
        ) || LINKEDIN_ABOUT_JOB_RE.test(String(root?.innerText || "").slice(0, 2500));
      if (!nearAbout) continue;
      clickEl(el);
    }

    // Any collapsed expander in the detail pane.
    for (const el of root.querySelectorAll('[aria-expanded="false"]')) {
      const label = `${elementText(el)} ${el.getAttribute("aria-label") || ""}`;
      if (/more|expand|description|about/i.test(label) || label.trim().length < 40) {
        const nearAbout = el.closest?.(
          "section, article, .jobs-description, #job-details, [class*='description'], [class*='about'], [data-testid='expandable-text-box']"
        );
        if (nearAbout || /more|expand/i.test(label)) clickEl(el);
      }
    }

    const buttons = Array.from(
      root.querySelectorAll(
        [
          ".jobs-description__footer button",
          ".jobs-description button",
          "#job-details ~ button",
          "button.show-more-less-html__button--more",
          "button.show-more-less-html__button",
          "button[aria-expanded='false']",
          "button[aria-label*='more']",
          "button[aria-label*='More']",
          "button[aria-label*='See more']",
          "button[aria-label*='Show more']",
          "button[aria-label*='Ver mais']",
          "button[aria-label*='Mostrar mais']",
          "button",
          "[role='button']"
        ].join(", ")
      )
    );
    for (const btn of buttons) {
      const label = `${elementText(btn)} ${btn.getAttribute("aria-label") || ""}`.toLowerCase();
      if (/see less|show less|collapse|ver menos|mostrar menos/i.test(label)) continue;
      const isMore =
        /(see more|show more|see full|expand|more about|ver mais|mostrar mais|^\s*more\s*$|^\.{0,3}\s*more\s*$)/i.test(
          label
        ) ||
        (btn.getAttribute("aria-expanded") === "false" &&
          /show-more-less|description|job-details|expandable/i.test(String(btn.className || "")));
      if (!isMore) continue;
      // Avoid clicking unrelated "More" menus (share / overflow) in the top card.
      if (/^more$/i.test(elementText(btn)) && !/description|about|job|vaga|expandable/i.test(label)) {
        const inDesc = btn.closest?.(
          ".jobs-description, #job-details, .jobs-box, .show-more-less-html, [data-testid='expandable-text-box'], [class*='jobs-description'], [class*='description']"
        );
        if (!inDesc && !LINKEDIN_ABOUT_JOB_RE.test(String(root?.innerText || "").slice(0, 2000))) {
          continue;
        }
      }
      clickEl(btn);
    }
    return clicked;
  }

  async function linkedInExpandDescriptionFully(root) {
    for (let i = 0; i < 5; i += 1) {
      const clicked = linkedInExpandDescription(root);
      // Always pause once so SPA can hydrate after the first expand pass.
      await new Promise((r) => setTimeout(r, clicked ? 450 : i === 0 ? 200 : 0));
      if (!clicked && i > 0) break;
      // Stop early once the collapsed stub is gone.
      const sample = String(root?.innerText || "").slice(0, 4000);
      if (sample && !isTruncatedJobDescription(sample) && !/(?:\u2026|\.{2,3})\s*more\b/i.test(sample)) {
        break;
      }
    }
  }

  function linkedInIdFromAttributes(el) {
    if (!el?.getAttribute) return "";
    const direct =
      el.getAttribute("data-job-id") ||
      el.getAttribute("data-occludable-job-id") ||
      el.getAttribute("data-entity-urn") ||
      el.getAttribute("data-urn") ||
      el.getAttribute("data-job-posting-id") ||
      el.getAttribute("componentkey") ||
      el.getAttribute("data-test-job-id") ||
      "";
    const fromDirect =
      (/^\d{6,}$/.test(direct) ? direct : "") ||
      linkedInIdFromUrn(direct) ||
      linkedInIdFromUrl(direct);
    if (fromDirect) return fromDirect;
    const attrs = el.getAttributeNames?.() || [];
    for (const name of attrs) {
      const val = el.getAttribute(name) || "";
      const hit =
        linkedInIdFromUrn(val) ||
        val.match(/(?:fsd_)?jobPosting[=:]?(\d{6,})/i)?.[1] ||
        val.match(/(?:jobId|currentJobId)[=:]?(\d{6,})/i)?.[1] ||
        "";
      if (/^\d{6,}$/.test(hit)) return hit;
    }
    return "";
  }

  function linkedInSelectedResultCard(doc = document) {
    const selectors = [
      '.jobs-search-results-list [aria-current="page"]',
      '.jobs-search-results-list .job-card-list--selected',
      ".jobs-search-results__list-item--active",
      '.scaffold-layout__list [aria-current="true"]',
      "li.jobs-search-results__list-item--active",
      '[aria-current="page"][data-occludable-job-id]',
      '[aria-current="true"][data-occludable-job-id]',
      'li[data-occludable-job-id][aria-current="page"]',
      'div[role="listitem"][aria-current="true"]',
      'div[role="button"][aria-pressed="true"]',
      'div[role="button"][aria-current="true"]',
      'div[role="button"][componentkey*="jobPosting"]',
      'div[role="button"][componentkey*="JobPosting"]',
      ".jobs-search-results-list__list-item--active",
      ".scaffold-layout__list-item--active"
    ];
    for (const sel of selectors) {
      const el = doc.querySelector(sel);
      if (el) return el;
    }
    // Semantic search cards are often role=button without classic selected classes —
    // pick the card whose visible title matches the detail pane title.
    const detailTitle = linkedInTitleFromDom(linkedInDetailRoot(doc));
    if (!detailTitle) return null;
    const needle = detailTitle.toLowerCase().slice(0, 28);
    const cards = doc.querySelectorAll(
      [
        "li[data-occludable-job-id]",
        "div[data-occludable-job-id]",
        "div[role='button'][componentkey]",
        "div[role='listitem']",
        ".scaffold-layout__list div[role='button']",
        ".scaffold-layout__list li",
        "[class*='job-card']",
        "[class*='JobCard']"
      ].join(", ")
    );
    for (const card of cards) {
      const cardText = elementText(card).slice(0, 220);
      if (cardText && cardText.toLowerCase().includes(needle)) {
        return card;
      }
    }
    return null;
  }

  function linkedInIdFromPerformance(doc = document) {
    const win = doc.defaultView || (doc === document ? window : null);
    if (!win?.performance?.getEntriesByType) return "";
    let best = "";
    let bestTs = -1;
    try {
      for (const entry of win.performance.getEntriesByType("resource")) {
        const name = String(entry?.name || "");
        const id =
          name.match(/jobPostings?\/(\d{6,})/i)?.[1] ||
          name.match(/[?&]currentJobId=(\d{6,})/i)?.[1] ||
          name.match(/urn:li:jobPosting:(\d{6,})/i)?.[1] ||
          "";
        if (!id) continue;
        const ts = Number(entry.responseEnd || entry.startTime || 0);
        if (ts >= bestTs) {
          bestTs = ts;
          best = id;
        }
      }
    } catch {
      return "";
    }
    return best;
  }

  function linkedInIdFromDom(doc = document) {
    // Live URL is authoritative on /jobs/search-results/?currentJobId=…
    const liveHref =
      (doc.defaultView && doc.defaultView.location && doc.defaultView.location.href) ||
      (doc === document ? location.href : "") ||
      "";
    const fromUrl = linkedInIdFromUrl(liveHref) || linkedInIdFromUrl(location.href);
    if (fromUrl) return fromUrl;

    try {
      const stateId =
        linkedInIdFromUrl(String(history.state?.asPath || history.state?.url || "")) ||
        linkedInIdFromStringish(history.state);
      if (stateId) return stateId;
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore */
    }

    const root = linkedInDetailRoot(doc);
    const attrSelectors = [
      "[data-job-id]",
      "[data-occludable-job-id]",
      "[data-job-posting-id]",
      "[data-entity-urn*='jobPosting']",
      "[data-urn*='jobPosting']",
      "[componentkey*='jobPosting']",
      "[componentkey*='JobPosting']"
    ];
    for (const sel of attrSelectors) {
      for (const el of root.querySelectorAll(sel)) {
        const id = linkedInIdFromAttributes(el);
        if (/^\d{6,}$/.test(id)) return id;
      }
    }

    const selectedCard = linkedInSelectedResultCard(doc);
    if (selectedCard) {
      const id =
        linkedInIdFromAttributes(selectedCard) ||
        linkedInIdFromAttributes(
          selectedCard.querySelector?.(
            "[data-entity-urn],[data-occludable-job-id],[data-job-id],[componentkey]"
          )
        ) ||
        linkedInIdFromUrl(
          selectedCard.querySelector?.('a[href*="/jobs/view/"], a[href*="currentJobId="]')?.getAttribute(
            "href"
          ) || ""
        );
      if (/^\d{6,}$/.test(id)) return id;
    }

    // Detail pane / share controls sometimes embed /jobs/view/{id} without updating the bar yet.
    for (const a of root.querySelectorAll('a[href*="/jobs/view/"], a[href*="currentJobId="]')) {
      const id = linkedInIdFromUrl(a.getAttribute("href") || "");
      if (/^\d{6,}$/.test(id)) return id;
    }
    for (const a of doc.querySelectorAll('a[href*="/jobs/view/"], a[href*="currentJobId="]')) {
      const id = linkedInIdFromUrl(a.getAttribute("href") || "");
      if (/^\d{6,}$/.test(id)) return id;
    }

    const fromPerf = linkedInIdFromPerformance(doc);
    if (fromPerf) return fromPerf;

    // Last resort: urn:li:jobPosting in page HTML near the open detail.
    const urnHit = String(root.innerHTML || doc.body?.innerHTML || "")
      .slice(0, 500000)
      .match(/urn:li:jobPosting:(\d{6,})/i);
    if (urnHit) return urnHit[1];

    const href = doc.querySelector('link[rel="canonical"]')?.getAttribute("href") || "";
    return linkedInIdFromUrl(href);
  }

  function linkedInIdFromStringish(value) {
    if (value == null) return "";
    if (typeof value === "string" || typeof value === "number") {
      return linkedInIdFromUrl(String(value)) || linkedInIdFromUrn(String(value));
    }
    if (typeof value !== "object") return "";
    try {
      const raw = JSON.stringify(value);
      return (
        raw.match(/urn:li:jobPosting:(\d{6,})/i)?.[1] ||
        raw.match(/"currentJobId"\s*:\s*"?(\d{6,})"?/i)?.[1] ||
        raw.match(/"jobPosting(?:Id)?"\s*:\s*"?(\d{6,})"?/i)?.[1] ||
        ""
      );
    } catch {
      return "";
    }
  }

  function linkedInCompanyFromDom(root) {
    const selectors = [
      ".job-details-jobs-unified-top-card__company-name a",
      ".job-details-jobs-unified-top-card__company-name",
      ".jobs-unified-top-card__company-name a",
      ".jobs-unified-top-card__company-name",
      ".topcard__org-name-link",
      ".top-card-layout__card a[href*='/company/']",
      ".job-details-jobs-unified-top-card__primary-description-container a[href*='/company/']",
      "a.topcard__org-name-link",
      'a[data-tracking-control-name*="topcard-org-name"]',
      'a[href*="/company/"]'
    ];
    for (const sel of selectors) {
      for (const el of root.querySelectorAll(sel)) {
        const t = elementText(el);
        if (!t || t.length > 120) continue;
        if (/^(view|see|follow|about|jobs?|people|home)\b/i.test(t)) continue;
        if (/linkedin\.com\/company\//i.test(t)) continue;
        return t;
      }
    }
    return "";
  }

  function linkedInTitleFromDom(root) {
    const selectors = [
      ".job-details-jobs-unified-top-card__job-title a",
      ".job-details-jobs-unified-top-card__job-title h1",
      ".job-details-jobs-unified-top-card__job-title",
      ".jobs-unified-top-card__job-title a",
      ".jobs-unified-top-card__job-title h1",
      ".jobs-unified-top-card__job-title",
      ".top-card-layout__title",
      ".topcard__title",
      "h1.t-24",
      "h1.job-title",
      "h1"
    ];
    for (const sel of selectors) {
      const el = root.querySelector(sel);
      const t = elementText(el);
      if (t && !linkedInJunkTitle(t)) return t;
    }
    // Some AI layouts put the active title only on the selected list card.
    const ownerDoc = root.ownerDocument || document;
    const selected =
      ownerDoc.querySelector(
        '.jobs-search-results-list [aria-current="page"] a strong, .jobs-search-results-list .job-card-list--selected a strong, .jobs-search-results__list-item--active a strong, .scaffold-layout__list [aria-current="true"] strong'
      ) || null;
    const selectedTitle = elementText(selected);
    if (selectedTitle && !linkedInJunkTitle(selectedTitle)) return selectedTitle;
    return "";
  }

  function linkedInLocationFromDom(root) {
    const selectors = [
      ".job-details-jobs-unified-top-card__bullet",
      ".job-details-jobs-unified-top-card__tertiary-description-container",
      ".jobs-unified-top-card__bullet",
      ".topcard__flavor--bullet",
      ".job-details-jobs-unified-top-card__primary-description-container",
      '[class*="top-card"] [class*="bullet"]'
    ];
    for (const sel of selectors) {
      for (const el of root.querySelectorAll(sel)) {
        const t = elementText(el);
        if (!t || t.length > 120) continue;
        if (/^(remote|hybrid|on-?site)\b/i.test(t)) return t;
        if (/,/.test(t) || /\b(remote|hybrid|united|states|brazil|canada|uk|india)\b/i.test(t)) {
          return t;
        }
      }
    }
    return "";
  }

  function linkedInDescriptionFromPlainText(text) {
    let body = String(text || "")
      .replace(/\r\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (!body) return "";
    const about = body.search(LINKEDIN_ABOUT_JOB_RE);
    if (about >= 0) {
      body = body
        .slice(about)
        .replace(LINKEDIN_ABOUT_JOB_RE, "")
        .replace(/^\s*[:\-–]?\s*/, "")
        .trim();
    }
    body = body
      .split(
        /\n(?=\s*(Seniority level|Employment type|Job function|Industries|About the company|Similar jobs|Show more jobs|People also viewed|Report this job|N[ií]vel de experi[eê]ncia|Tipo de emprego|Setores|Sobre a empresa|Vagas semelhantes)\b)/i
      )[0]
      .trim();
    if (
      /show match details/i.test(body) ||
      /your profile and resume match/i.test(body) ||
      (/^\s*beta\b/i.test(body) && /helpful/i.test(body))
    ) {
      const cut = body.search(LINKEDIN_ABOUT_JOB_RE);
      if (cut >= 0) {
        body = body
          .slice(cut)
          .replace(LINKEDIN_ABOUT_JOB_RE, "")
          .replace(/^\s*[:\-–]?\s*/, "")
          .trim();
      } else {
        // AI Search: match card sits above the JD with no "About the job" label.
        body = body
          .replace(
            /^[\s\S]*?(?:show match details|is this information helpful\?)\s*/i,
            ""
          )
          .replace(/^beta\b[\s\S]{0,80}?\n+/i, "")
          .trim();
      }
    }
    // Remember collapse chrome before clean strips "… more" / Show more.
    const wasTruncated = isTruncatedJobDescription(body);
    body = cleanJobDescriptionChrome(body);
    // Re-attach a sentinel so downstream thin/truncated checks still force guest enrich.
    if (wasTruncated && body && !isTruncatedJobDescription(body)) {
      body = `${body}\n… more`;
    }
    return body;
  }

  function linkedInDescriptionFromAboutHeading(root) {
    if (!root?.querySelectorAll) return "";
    const headings = root.querySelectorAll(
      "h1, h2, h3, h4, h5, p, span, div, .jobs-box__title, .t-16, .t-20"
    );
    for (const h of headings) {
      const label = elementText(h);
      if (!label || label.length > 48) continue;
      if (!LINKEDIN_ABOUT_JOB_HEADING_RE.test(label)) continue;
      const block =
        h.closest?.(
          "section, article, .jobs-description, .jobs-box, .jobs-description__container, [class*='jobs-description'], [class*='description']"
        ) || h.parentElement;
      let text = linkedInDescriptionFromPlainText(textFromDescEl(block));
      // Accept short / truncated stubs ("Functional overview… more") so enrich can run.
      if (text.length > 40 && !linkedInIsAiMatchNoise(block)) return text;
      const parts = [];
      let sib = h.nextElementSibling;
      for (let i = 0; sib && i < 16; i += 1) {
        const piece = textFromDescEl(sib);
        if (piece) parts.push(piece);
        sib = sib.nextElementSibling;
      }
      const joined = linkedInDescriptionFromPlainText(parts.join("\n\n"));
      if (joined.length > 40) return joined;
    }
    return "";
  }

  /** Class-agnostic backup for semantic search hashed DOM. */
  function linkedInDescriptionFromAboutTreeWalker(root) {
    const scope = root?.nodeType === 9 ? root.body || root : root;
    if (!scope?.ownerDocument && scope?.nodeType !== 1 && scope?.nodeType !== 9) return "";
    const doc = scope.ownerDocument || (scope.nodeType === 9 ? scope : document);
    if (!doc?.createTreeWalker) return "";
    const walker = doc.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT);
    let node = walker.currentNode;
    while (node) {
      if (node.nodeType === 1) {
        const label = elementText(node);
        if (label && label.length <= 48 && LINKEDIN_ABOUT_JOB_HEADING_RE.test(label)) {
          const block =
            node.closest?.(
              "section, article, .jobs-description, .jobs-box, [class*='description']"
            ) || node.parentElement;
          const fromBlock = linkedInDescriptionFromPlainText(textFromDescEl(block));
          if (fromBlock.length > 40) return fromBlock;
          const parts = [];
          let sib = node.nextElementSibling;
          for (let i = 0; sib && i < 20; i += 1) {
            const piece = textFromDescEl(sib);
            if (piece) parts.push(piece);
            sib = sib.nextElementSibling;
          }
          const joined = linkedInDescriptionFromPlainText(parts.join("\n\n"));
          if (joined.length > 40) return joined;
        }
      }
      node = walker.nextNode();
    }
    return "";
  }

  /**
   * AI Search hashed DOM: drop match/BETA chrome, keep the longest remaining
   * text block in the detail pane (no classic #job-details / About heading).
   */
  function linkedInDescriptionFromDetailMinusNoise(root) {
    const scope = root?.nodeType === 9 ? root.body || root : root;
    if (!scope?.querySelectorAll) return "";
    const clone = scope.cloneNode(true);
    try {
      clone
        .querySelectorAll(
          [
            '[class*="jobs-ai-match"]',
            '[class*="ai-match-card"]',
            '[class*="job-match-card"]',
            '[class*="hiring-assistant"]',
            '[class*="profile-match"]',
            '[class*="jobs-premium-match"]',
            "aside"
          ].join(", ")
        )
        .forEach((el) => el.remove());
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore selector failures — text-preview strip below still runs */
    }
    for (const el of Array.from(clone.querySelectorAll("*"))) {
      if (linkedInIsAiMatchNoise(el)) {
        try {
          el.remove();
        } catch (err) {
          globalThis.__bbSwallow?.(err);
          /* ignore */
        }
      }
    }
    let best = "";
    const candidates = clone.querySelectorAll("section, article, div, p");
    for (const el of candidates) {
      const t = textFromDescEl(el);
      if (t.length < 280) continue;
      if (linkedInJunkTitle(t.split("\n")[0] || "")) continue;
      if (/show match details|your profile and resume match/i.test(t) && t.length < 900) continue;
      if (t.length > best.length) best = t;
    }
    if (!best) best = textFromDescEl(clone);
    return linkedInDescriptionFromPlainText(best) || best;
  }

  function linkedInDescriptionFromScope(root) {
    if (!root?.querySelectorAll && root?.nodeType !== 9) return "";
    let best = "";
    for (const sel of LINKEDIN_JD_SELECTORS) {
      let nodes;
      try {
        nodes = root.querySelectorAll(sel);
      } catch {
        continue;
      }
      for (const el of nodes) {
        if (linkedInIsAiMatchNoise(el)) continue;
        // Skip nodes nested inside AI match / BETA cards (null closest = not nested).
        const noiseRoot = el.closest?.(
          '[class*="jobs-ai-match"], [class*="ai-match-card"], [class*="job-match-card"], [class*="hiring-assistant"], [class*="profile-match"]'
        );
        if (noiseRoot && linkedInIsAiMatchNoise(noiseRoot)) continue;
        const t = textFromDescEl(el);
        if (t.length > best.length) best = t;
      }
    }
    if (!best || isThinJobDescription(best)) {
      const fromHeading = linkedInDescriptionFromAboutHeading(root);
      if (fromHeading.length > best.length) best = fromHeading;
    }
    if (!best || isThinJobDescription(best)) {
      const fromWalker = linkedInDescriptionFromAboutTreeWalker(root);
      if (fromWalker.length > best.length) best = fromWalker;
    }
    if (!best || isThinJobDescription(best)) {
      const fromMinusNoise = linkedInDescriptionFromDetailMinusNoise(root);
      if (fromMinusNoise.length > best.length) best = fromMinusNoise;
    }
    if (!best || isThinJobDescription(best)) {
      // Hashed-class semantic search: slice visible detail text at About the job.
      const fromPlain = linkedInDescriptionFromPlainText(textFromDescEl(root));
      if (fromPlain.length > best.length) best = fromPlain;
    }
    return linkedInDescriptionFromPlainText(best) || best;
  }

  function linkedInDescriptionFromDom(root) {
    let best = linkedInDescriptionFromScope(root);
    if (!isThinJobDescription(best)) return best;
    // Title-only roots (unified top card) are common on /jobs/search-results/ —
    // fall back to the full document so About the job is still captured.
    const ownerDoc = root?.ownerDocument || (root?.nodeType === 9 ? root : document);
    if (ownerDoc && root !== ownerDoc && root !== ownerDoc.body) {
      const fromDoc = linkedInDescriptionFromScope(ownerDoc.body || ownerDoc);
      if (fromDoc.length > best.length) best = fromDoc;
    }
    return best;
  }

  function scrapeLinkedInDom(doc = document) {
    const root = linkedInDetailRoot(doc);
    linkedInRevealDetailPane(root);
    linkedInExpandDescription(root);
    const jobTitle = linkedInTitleFromDom(root);
    const companyName = linkedInCompanyFromDom(root);
    const jobLocation = linkedInLocationFromDom(root);
    const jdText = linkedInDescriptionFromDom(root);
    const pageText = `${jobLocation} ${elementText(root)}`;
    return {
      jobTitle,
      companyName,
      jobLocation,
      jdText,
      workArrangement: /\bremote\b/i.test(pageText)
        ? "Remote"
        : /\bhybrid\b/i.test(pageText)
          ? "Hybrid"
          : /\bon-?site\b/i.test(pageText)
            ? "On-site"
            : "",
      employmentType: "",
      datePosted: elementText(root.querySelector("time")) || ""
    };
  }

  function assembleLinkedInScrape(ld, { jobId = "", dom = null } = {}) {
    ld = ld || {};
    dom = dom || {};
    const ldOrg = ld.hiringOrganization;
    const ldCompany =
      (ldOrg && (ldOrg.name || ldOrg.legalName)) ||
      (typeof ldOrg === "string" ? ldOrg : "") ||
      "";
    const salary = salaryBoundsFromLd(ld);
    const remoteFromLd =
      String(ld.jobLocationType || "").toUpperCase() === "TELECOMMUTE" ? "Remote" : "";

    const domTitle = String(dom.jobTitle || "").trim();
    const ldTitle = String(ld.title || ld.name || "").trim();
    const jobTitle = !linkedInJunkTitle(domTitle)
      ? domTitle
      : !linkedInJunkTitle(ldTitle)
        ? ldTitle
        : "";

    let jdText = linkedInDescriptionFromPlainText(String(dom.jdText || "").trim());
    if ((!jdText || isThinJobDescription(jdText)) && ld.description) {
      jdText = pickLongestText(jdText, htmlToPlainText(ld.description));
      jdText = linkedInDescriptionFromPlainText(jdText) || jdText;
    }

    const companyName = String(dom.companyName || "").trim() || String(ldCompany).trim();
    const id =
      String(jobId || "").trim() ||
      linkedInIdFromUrl(location.href) ||
      String(ld.identifier?.value || "").replace(/\D+/g, "") ||
      linkedInIdFromUrl(String(ld.url || "")) ||
      "";
    const cleanId = /^\d{6,}$/.test(id) ? id : "";
    const jdLink = linkedInCanonicalLink(cleanId);

    if (!jobTitle && !jdText) return null;

    return {
      jobId: cleanId,
      jobTitle,
      companyName,
      jdLink,
      jdText,
      applyLink: jdLink || String(ld.url || "").trim(),
      workArrangement: String(dom.workArrangement || "").trim() || remoteFromLd,
      employmentType: normalizeEmploymentType(dom.employmentType || ld.employmentType),
      salaryMin: salary.min,
      salaryMax: salary.max,
      datePosted:
        String(dom.datePosted || "").trim() || String(ld.datePosted || "").trim(),
      jobLocation: String(dom.jobLocation || "").trim() || locationFromLd(ld)
    };
  }

  function scrapeLinkedInOnce(doc = document) {
    const jobId = linkedInIdFromDom(doc);
    const dom = scrapeLinkedInDom(doc);
    const ld = findJobPostingLdJson(doc);
    return assembleLinkedInScrape(ld, { jobId, dom });
  }

    /**
   * AI Search often never puts currentJobId in the bar until the card is
   * (re)activated. Only re-click when the id is truly missing — never when
   * currentJobId is already in the URL (re-click can hang the SPA).
   */
  async function linkedInEnsureJobId(doc = document) {
    let id = linkedInIdFromDom(doc);
    if (id) return id;

    const onSearch =
      linkedInIsAiSearchPath(location.href) ||
      /\/jobs\/(search|collections)\b/i.test(location.pathname);
    if (!onSearch) return "";

    // Prefer share/view hrefs over clicking — click can remount the detail pane
    // and leave the content-script scrape hanging.
    const root = linkedInDetailRoot(doc);
    for (const a of root.querySelectorAll('a[href*="/jobs/view/"], a[href*="currentJobId="]')) {
      id = linkedInIdFromUrl(a.getAttribute("href") || "");
      if (id) return id;
    }
    return linkedInIdFromDom(document);
  }

  function linkedInPlainFromVoyagerPayload(data) {
    if (!data || typeof data !== "object") return null;
    const pickDesc = (node) => {
      if (!node || typeof node !== "object") return "";
      const d = node.description;
      if (typeof d === "string") return d.trim();
      if (d && typeof d.text === "string") return d.text.trim();
      if (d && typeof d.text?.text === "string") return d.text.text.trim();
      return "";
    };
    const pickTitle = (node) =>
      String(node?.title?.text || node?.title || node?.name || "").trim();
    const pickCompany = (node) => {
      const details = node?.companyDetails || {};
      for (const v of Object.values(details)) {
        const name =
          v?.companyResolutionResult?.name ||
          v?.company?.name ||
          v?.name ||
          "";
        if (name) return String(name).trim();
      }
      return String(
        node?.companyName ||
          node?.primaryDescription?.text ||
          node?.company?.name ||
          ""
      ).trim();
    };

    let jdText = pickDesc(data) || pickDesc(data.data);
    let jobTitle = pickTitle(data) || pickTitle(data.data);
    let companyName = pickCompany(data) || pickCompany(data.data);

    const included = Array.isArray(data.included)
      ? data.included
      : Array.isArray(data.data?.included)
        ? data.data.included
        : [];
    for (const node of included) {
      const type = String(node?.$type || node?.type || "").toLowerCase();
      if (!jdText && /jobposting|job.?description/i.test(type)) {
        jdText = pickDesc(node) || jdText;
      }
      if (!jdText) jdText = pickDesc(node) || jdText;
      if (!jobTitle && /jobposting/i.test(type)) jobTitle = pickTitle(node) || jobTitle;
      if (!companyName) companyName = pickCompany(node) || companyName;
    }

    jdText = linkedInDescriptionFromPlainText(jdText) || jdText;
    if (!jdText || jdText.length < 160) return null;
    return {
      jobTitle: jobTitle && !linkedInJunkTitle(jobTitle) ? jobTitle : "",
      companyName: companyName || "",
      jdText,
      jobLocation: String(data.formattedLocation || data.data?.formattedLocation || "").trim()
    };
  }

  async function linkedInTimedFetch(url, opts = {}, ms = 8000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    try {
      return await fetch(url, { ...opts, signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Logged-in Voyager JSON — reliable JD source when AI Search DOM is hashed/empty.
   */
  async function fetchLinkedInVoyagerJob(jobId) {
    if (!jobId) return null;
    const csrf = linkedInCsrfToken();
    // One decoration URL is enough — more variants just burn the scrape budget.
    const urls = [
      `https://www.linkedin.com/voyager/api/jobs/jobPostings/${jobId}?decorationId=com.linkedin.voyager.deco.jobs.web.shared.WebLightJobPosting-23`,
      `https://www.linkedin.com/voyager/api/jobs/jobPostings/${jobId}`
    ];
    for (const url of urls) {
      try {
        const headers = {
          Accept: "application/vnd.linkedin.normalized+json+2.1",
          "x-restli-protocol-version": "2.0.0"
        };
        if (csrf) headers["csrf-token"] = csrf;
        const res = await linkedInTimedFetch(
          url,
          { credentials: "include", headers, cache: "no-store" },
          7000
        );
        if (!res.ok) continue;
        const json = await res.json();
        const parsed = linkedInPlainFromVoyagerPayload(json);
        if (parsed?.jdText) {
          return {
            jobId,
            jobTitle: parsed.jobTitle,
            companyName: parsed.companyName,
            jdText: parsed.jdText,
            jdLink: linkedInCanonicalLink(jobId),
            applyLink: linkedInCanonicalLink(jobId),
            jobLocation: parsed.jobLocation,
            workArrangement: "",
            employmentType: "",
            salaryMin: "",
            salaryMax: "",
            datePosted: ""
          };
        }
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* try next */
      }
    }
    return null;
  }

  async function fetchLinkedInGuestJobDocument(jobId) {
    if (!jobId) return null;
    const urls = [
      `https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${jobId}`,
      `https://www.linkedin.com/jobs/view/${jobId}`
    ];
    // Prefer omit first — logged-in cookies sometimes break the guest HTML.
    for (const url of urls) {
      for (const credentials of ["omit", "include"]) {
        try {
          const res = await linkedInTimedFetch(
            url,
            { credentials, headers: { Accept: "text/html" }, cache: "no-store" },
            8000
          );
          if (!res.ok) continue;
          const html = await res.text();
          if (!html || html.length < 200) continue;
          if (
            !/(show-more-less-html__markup|description__text|jobs-description|about the job|sobre a vaga)/i.test(
              html
            )
          ) {
            continue;
          }
          return new DOMParser().parseFromString(html, "text/html");
        } catch (err) {
          globalThis.__bbSwallow?.(err);
          /* try next */
        }
      }
    }
    return null;
  }

  function mergeLinkedInScrapes(base, next) {
    if (!base) return next;
    if (!next) return base;
    const pickLonger = (a, b) => (String(b || "").length > String(a || "").length ? b : a);
    const pickTitle = () => {
      const n = String(next.jobTitle || "").trim();
      const b = String(base.jobTitle || "").trim();
      if (n && !linkedInJunkTitle(n)) return n;
      if (b && !linkedInJunkTitle(b)) return b;
      return n || b || "";
    };
    const jobId = next.jobId || base.jobId || linkedInIdFromUrl(location.href) || "";
    const jdLink =
      linkedInCanonicalLink(jobId) ||
      (!linkedInIsSearchChromeUrl(next.jdLink) ? next.jdLink : "") ||
      (!linkedInIsSearchChromeUrl(base.jdLink) ? base.jdLink : "") ||
      "";
    return {
      ...base,
      ...next,
      companyName: next.companyName || base.companyName || "",
      jobTitle: pickTitle(),
      jdText: pickLonger(base.jdText, next.jdText) || "",
      workArrangement: next.workArrangement || base.workArrangement || "",
      employmentType: next.employmentType || base.employmentType || "",
      salaryMin: next.salaryMin || base.salaryMin || "",
      salaryMax: next.salaryMax || base.salaryMax || "",
      datePosted: next.datePosted || base.datePosted || "",
      jobLocation: next.jobLocation || base.jobLocation || "",
      jobId,
      jdLink
    };
  }

  function linkedInScrapeComplete(data) {
    if (!data) return false;
    const title = String(data.jobTitle || "").trim();
    const jd = cleanJobDescriptionChrome(data.jdText || "");
    return Boolean(
      title &&
        !linkedInJunkTitle(title) &&
        !isThinJobDescription(jd) &&
        !isTruncatedJobDescription(jd)
    );
  }

  async function linkedInEnrichFromApis(data, jobId) {
    let out = data;
    const id = String(jobId || out?.jobId || "").trim();
    if (!/^\d{6,}$/.test(id)) return out;

    // Guest HTML first (no CSRF, proven JD source). Voyager is a short backup.
    const detailDoc = await fetchLinkedInGuestJobDocument(id);
    if (detailDoc) {
      linkedInExpandDescription(detailDoc.body || detailDoc);
      out = mergeLinkedInScrapes(out, scrapeLinkedInOnce(detailDoc));
      if (out?.jdText) out.jdText = cleanJobDescriptionChrome(out.jdText);
      if (linkedInScrapeComplete(out)) return out;
    }

    const voyager = await fetchLinkedInVoyagerJob(id);
    if (voyager) {
      if (voyager.jdText) voyager.jdText = cleanJobDescriptionChrome(voyager.jdText);
      out = mergeLinkedInScrapes(out, voyager);
    }
    if (out?.jdText) out.jdText = cleanJobDescriptionChrome(out.jdText);
    return out;
  }

  async function scrapeLinkedIn() {
    const aiSearch = linkedInIsAiSearchPath(location.href);
    const root = linkedInDetailRoot(document);
    linkedInRevealDetailPane(root);
    await linkedInExpandDescriptionFully(root);

    let data = scrapeLinkedInOnce(document);
    // Second expand pass after scrape selectors touch expandable-text-box nodes.
    if (isTruncatedJobDescription(data?.jdText) || aiSearch) {
      await linkedInExpandDescriptionFully(linkedInDetailRoot(document));
      data = mergeLinkedInScrapes(data, scrapeLinkedInOnce(document));
    }
    const stillTruncated = isTruncatedJobDescription(data?.jdText);
    if (data?.jdText) data.jdText = cleanJobDescriptionChrome(data.jdText);
    let jobId =
      data?.jobId ||
      linkedInIdFromUrl(location.href) ||
      linkedInIdFromDom(document);
    // Only re-click a card when the id is still unknown (re-click can hang/reload the SPA).
    if (!jobId) jobId = await linkedInEnsureJobId(document);
    if (jobId) {
      data = data || {
        jobTitle: "",
        companyName: "",
        jdText: "",
        jdLink: "",
        workArrangement: "",
        employmentType: "",
        salaryMin: "",
        salaryMax: "",
        datePosted: "",
        jobLocation: ""
      };
      data.jobId = jobId;
      data.jdLink = linkedInCanonicalLink(jobId) || data.jdLink || "";
    }

    // Always prefer guest/Voyager when DOM JD is thin OR still has Show more chrome.
    // AI Search collapsed "… more" almost always needs guest even after expand attempts.
    if (jobId && (aiSearch || stillTruncated || !linkedInScrapeComplete(data))) {
      data = await linkedInEnrichFromApis(data, jobId);
      if (linkedInScrapeComplete(data)) return data;
    }

    if (linkedInScrapeComplete(data) && data.companyName) return data;

    // Short DOM-only retry when there is still no job id (classic /jobs/view hydrate).
    if (!jobId) {
      for (const waitMs of [400, 900]) {
        await new Promise((r) => setTimeout(r, waitMs));
        const nextRoot = linkedInDetailRoot(document);
        linkedInRevealDetailPane(nextRoot);
        await linkedInExpandDescriptionFully(nextRoot);
        data = mergeLinkedInScrapes(data, scrapeLinkedInOnce(document));
        if (data?.jdText) data.jdText = cleanJobDescriptionChrome(data.jdText);
        jobId = data?.jobId || linkedInIdFromDom(document);
        if (jobId) {
          data.jobId = jobId;
          data.jdLink = linkedInCanonicalLink(jobId) || data.jdLink || "";
          data = await linkedInEnrichFromApis(data, jobId);
        }
        if (linkedInScrapeComplete(data)) return data;
      }
    }

    if (data?.jdText) data.jdText = cleanJobDescriptionChrome(data.jdText);
    return data && (data.jobTitle || data.jdText) ? data : null;
  }

  // Registry of site-specific scrapers. Extend this as new sites are supported.
  const JOB_SCRAPERS = [
    { id: "jobright", host: /(^|\.)jobright\.ai$/i, scrape: scrapeJobright },
    { id: "dice", host: /(^|\.)dice\.com$/i, scrape: scrapeDice },
    { id: "indeed", host: /(^|\.)indeed\.com$/i, scrape: scrapeIndeed },
    { id: "ziprecruiter", host: /(^|\.)ziprecruiter\.com$/i, scrape: scrapeZipRecruiter },
    { id: "linkedin", host: /(^|\.)linkedin\.com$/i, scrape: scrapeLinkedIn }
  ];

  async function scrapeJobPage() {
    const host = location.hostname || "";

    for (const scraper of JOB_SCRAPERS) {
      if (!scraper.host.test(host)) continue;
      try {
        const data = await scraper.scrape();
        const title = String(data?.jobTitle || "").trim();
        const jd = String(data?.jdText || "").trim();
        if (!data || (!title && !jd)) continue;
        // Reject obvious search-chrome titles (e.g. "213 jobs in United States…",
        // or Indeed SERP H1 "Salesforce jobs").
        if (title && /\d+\s+jobs?\s+in\b/i.test(title)) continue;
        if (scraper.id === "indeed" && title && isIndeedSearchChromeTitle(title)) {
          if (!jd) continue;
          data.jobTitle = "";
        }
        return { ok: true, site: scraper.id, jobData: data, build: SCRIPT_BUILD };
      } catch (err) {
        globalThis.__bbSwallow?.(err);
        /* fall through to the generic scraper */
      }
    }

    // Generic fallback: schema.org JobPosting + common ATS DOM description blocks.
    try {
      const data = await scrapeGenericJobPage();
      if (data && (data.jobTitle || data.jdText)) {
        return { ok: true, site: "generic", jobData: data, build: SCRIPT_BUILD };
      }
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      /* ignore and report not-found below */
    }

    return {
      ok: false,
      error:
        "Could not detect job details on this page yet. Wait for it to finish loading, or paste the JD manually."
    };
  }

  // Always publish the latest scrape entry so background executeScript / message
  // handlers call this build even when an older listener is still registered.
  window.__brightstarScrapeJobPage = scrapeJobPage;

  // Upgrading an already-injected tab: rebind scrape only — do not stack listeners.
  if (alreadyMsgBound) return;
  window.__brightstarAutofillMsgBound = true;

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "autofill_ping") {
      sendResponse({ ok: true, build: SCRIPT_BUILD });
      return false;
    }
    if (message?.type === "scrape_job_page") {
      const run =
        typeof window.__brightstarScrapeJobPage === "function"
          ? window.__brightstarScrapeJobPage
          : scrapeJobPage;
      run()
        .then((result) => sendResponse(result))
        .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
      return true;
    }
    if (message?.type === "probe_application_form") {
      try {
        sendResponse(probeApplicationForm());
      } catch (err) {
        sendResponse({ ok: false, error: String(err?.message || err) });
      }
      return true;
    }
    if (message?.type === "collect_custom_qa_questions") {
      collectCustomQaQuestions(message.applicantInfo || {})
        .then((result) => sendResponse(result))
        .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
      return true;
    }
    if (message?.type === "collect_unmatched_fields") {
      collectUnmatchedFieldsPayload(message.applicantInfo || {})
        .then((result) => sendResponse(result))
        .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
      return true;
    }
    if (message?.type === "scan_application_fields") {
      scanApplicationFields(message.applicantInfo || {}, message.extras || {}, {
        inventoryOnly: message.inventoryOnly !== false,
        hasCredentials: Boolean(message.hasCredentials),
        credentials: message.credentials || {}
      })
        .then((result) => sendResponse(result))
        .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
      return true;
    }
    if (message?.type === "highlight_autofill_field") {
      try {
        sendResponse(highlightAutofillField(message.fieldId || message.id || ""));
      } catch (err) {
        sendResponse({ ok: false, error: String(err?.message || err) });
      }
      return false;
    }
    if (message?.type === "autofill_ai_answers") {
      fillAiAnswers(message.answers || [])
        .then((result) => sendResponse({ ok: true, ...result }))
        .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
      return true;
    }
    if (message?.type === "autofill_choice_answers") {
      fillChoiceAnswers(message.answers || [])
        .then((result) => sendResponse({ ok: true, ...result }))
        .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
      return true;
    }
    if (message?.type === "autofill_panel_field_answer") {
      fillPanelFieldAnswer({
        fieldId: message.fieldId || message.id || "",
        label: message.label || "",
        answer: message.answer || "",
        fieldType: message.fieldType || ""
      })
        .then((result) => sendResponse(result))
        .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
      return true;
    }
    if (message?.type === "autofill_credentials") {
      try {
        sendResponse({ ok: true, ...fillLoginCredentials(message.credentials || {}) });
      } catch (err) {
        sendResponse({ ok: false, error: String(err?.message || err) });
      }
      return true;
    }
    if (message?.type === "get_apply_action") {
      try {
        sendResponse(getApplyActionSnapshot());
      } catch (err) {
        sendResponse({ ok: false, error: String(err?.message || err) });
      }
      return true;
    }
    if (message?.type === "fill_greenhouse_security_code") {
      fillGreenhouseSecurityCode(message.code || "")
        .then((result) => sendResponse(result))
        .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
      return true;
    }
    if (message?.type === "click_apply_action") {
      clickApplyAction(message.preferredType || "", { autoSubmit: Boolean(message.autoSubmit) })
        .then((result) => sendResponse(result))
        .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
      return true;
    }
    if (message?.type === "indeed_resume_step") {
      indeedResumeStep(String(message.op || ""), message.resume || null)
        .then((result) => sendResponse(result))
        .catch((err) => sendResponse({ ok: false, kind: "", error: String(err?.message || err) }));
      return true;
    }
    if (message?.type === "simplyhired_quick_apply") {
      try {
        sendResponse(simplyHiredQuickApplyStep({ allowSignIn: message.allowSignIn !== false }));
      } catch (err) {
        sendResponse({ ok: false, action: "error", error: String(err?.message || err) });
      }
      return false;
    }
    if (message?.type === "open_indeed_smartapply") {
      try {
        sendResponse(openIndeedSmartApply());
      } catch (err) {
        sendResponse({ ok: false, clicked: false, error: String(err?.message || err) });
      }
      return false;
    }
    if (message?.type === "list_apply_anchors") {
      try {
        sendResponse({ ok: true, anchors: listApplyAnchors() });
      } catch (err) {
        sendResponse({ ok: false, anchors: [], error: String(err?.message || err) });
      }
      return false;
    }
    if (message?.type === "list_page_links") {
      try {
        sendResponse({ ok: true, url: location.href, links: listPageLinks() });
      } catch (err) {
        sendResponse({ ok: false, url: location.href, links: [], error: String(err?.message || err) });
      }
      return false;
    }
    if (message?.type === "read_job_location") {
      try {
        sendResponse({ ok: true, ...readJobLocation(document, { isOtherJobs: isInOtherJobsSection }) });
      } catch (err) {
        sendResponse({ ok: false, locations: [], title: "", text: "", error: String(err?.message || err) });
      }
      return false;
    }
    if (message?.type === "open_known_application_form") {
      openKnownApplicationForm()
        .then((result) => sendResponse(result))
        .catch((err) => sendResponse({ ok: false, opened: false, error: String(err?.message || err) }));
      return true;
    }
    if (message?.type === "click_easy_apply_entry") {
      clickEasyApplyEntry()
        .then((result) => sendResponse(result))
        .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
      return true;
    }
    if (message?.type === "wait_apply_step_change") {
      waitForStepChange(message.prevSignature || "", Number(message.timeoutMs) || 12000)
        .then((advanced) => sendResponse({ ok: true, advanced }))
        .catch((err) => sendResponse({ ok: false, advanced: false, error: String(err?.message || err) }));
      return true;
    }
    if (message?.type === "easy_apply_run") {
      runEasyApply({
        applicantInfo: message.applicantInfo || {},
        uploadFiles: message.uploadFiles || {},
        credentials: message.credentials || {},
        profileId: message.profileId || "",
        jobMeta: message.jobMeta || {},
        site: message.site || "generic",
        autoSubmit: Boolean(message.autoSubmit),
        workHistory: message.workHistory || [],
        educationHistory: message.educationHistory || []
      })
        .then((summary) => sendResponse(summary))
        .catch((err) => sendResponse({ ok: false, status: "failed", error: String(err?.message || err) }));
      return true;
    }
    if (message?.type === "autofill_show_toast") {
      showAutofillToast(message.text || "", {
        variant: message.variant || "info",
        ms: Number(message.ms) || 4000
      });
      sendResponse({ ok: true });
      return false;
    }
    if (message?.type !== "autofill_application") return undefined;
    autofillApplication(
      message.applicantInfo || {},
      message.uploadFiles || {},
      message.credentials || {},
      {
        workHistory: message.workHistory || [],
        educationHistory: message.educationHistory || []
      }
    )
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
    return true;
  });
})();
