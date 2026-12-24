/**
 * Client-side pre-filter (mirrors Node filter.js loosely).
 * Final gate remains matchesCaptureRule on the server.
 */
(function (g) {
  const Sf = (g.SfCapture = g.SfCapture || {});

  const US_RE = /\b(united states|usa|u\.s\.a\.?|u\.s\.|\bus\b)\b/i;
  const CANADA_RE =
    /\b(canada|canadian|ontario|quebec|british columbia|alberta|manitoba|saskatchewan|nova scotia|new brunswick|newfoundland|prince edward|toronto|vancouver|montreal|ottawa|calgary|edmonton|winnipeg|halifax|victoria\s*bc)\b/i;
  const OTHER_REGION_RE =
    /\b(uk|united kingdom|england|scotland|wales|london|germany|berlin|munich|france|paris|india|bangalore|bengaluru|hyderabad|pune|chennai|mumbai|delhi|noida|gurgaon|gurugram|emea|eu\b|europe|apac|australia|sydney|melbourne|netherlands|amsterdam|spain|madrid|barcelona|brazil|mexico|latam|latin america|poland|warsaw|ireland|dublin|philippines|manila|singapore|uae|dubai|portugal|lisbon|romania|bucharest|sweden|stockholm|switzerland|zurich|new zealand|pakistan|nigeria|lagos|argentina|colombia|chile|peru|south africa|israel|tel aviv|japan|tokyo|korea|seoul)\b/i;
  const NON_US_RESIDENCY_RE =
    /\b(must|should|need to|required to|candidates? (must |should )?(be|live|reside|based)|based|located|living|residing|work(?:ing)? from|eligible (only )?in|open (only )?to)\b[^\n.]{0,80}\b(uk|united kingdom|canada|india|europe|emea|apac|latam|eu\b|germany|france|australia|philippines|singapore|uae|dubai|pakistan|nigeria|brazil|mexico|poland|ireland|netherlands|spain|portugal|romania)\b/i;

  /**
   * Track title checks stay on the server (capture/tracks/<id>.js applied by
   * POST /api/ingest), so the page scripts keep every title here.
   */
  Sf.looksTrackTitle = function looksTrackTitle() {
    return true;
  };

  Sf.matchesTrackTitle = function matchesTrackTitle() {
    return true;
  };

  /** Employer blocks are per track and applied on the server. */
  Sf.isBlockedEmployer = function isBlockedEmployer() {
    return false;
  };

  Sf.isNonUsRemotePlace = function isNonUsRemotePlace(location) {
    const m = String(location || "").match(/^Remote,\s*(.+)$/i);
    if (!m) return false;
    const place = m[1];
    if (US_RE.test(place)) return false;
    if (/\blocations?\b|anywhere|worldwide|north america|americas/i.test(place)) {
      return false;
    }
    return true;
  };

  Sf.isUsFriendlyLocation = function isUsFriendlyLocation(
    location,
    title,
    description
  ) {
    if (Sf.isNonUsRemotePlace(location)) return false;
    const locTitle = `${location || ""} ${title || ""}`.toLowerCase().trim();
    const desc = String(description || "")
      .slice(0, 4000)
      .toLowerCase();
    if (!locTitle && !desc) return true;
    if (locTitle) {
      const locHasUs = US_RE.test(locTitle);
      if (CANADA_RE.test(locTitle) && !locHasUs) return false;
      if (locHasUs) return true;
      if (
        /\b(worldwide|anywhere|global|north america|americas)\b/.test(locTitle) &&
        !/\b(emea|europe|india|uk[- ]only|latam|apac)\b/.test(locTitle)
      ) {
        return true;
      }
      if (
        /^remote\b/.test(locTitle) &&
        !OTHER_REGION_RE.test(locTitle) &&
        !CANADA_RE.test(locTitle)
      ) {
        return true;
      }
      if (OTHER_REGION_RE.test(locTitle)) return false;
    }
    if (desc) {
      if (
        NON_US_RESIDENCY_RE.test(desc) &&
        !US_RE.test(desc) &&
        !US_RE.test(locTitle)
      ) {
        return false;
      }
    }
    return true;
  };

  Sf.isRemoteArrangement = function isRemoteArrangement(workArrangement) {
    const w = String(workArrangement || "").toLowerCase().trim();
    if (!w) return true;
    if (/\bhybrid\b|remote[\s-]?hybrid|hybrid[\s-]?remote/.test(w)) return false;
    if (/on[-\s]?site|onsite|in[-\s]?office|in[-\s]?person/.test(w)) return false;
    return /\bremote\b|\btelecommute\b|\bwfh\b|\bwork from home\b/.test(w);
  };

  Sf.hasHybridOrOnsiteSignal = function hasHybridOrOnsiteSignal(job) {
    const blob = `${job?.title || ""} ${job?.work_arrangement || ""} ${String(
      job?.description || ""
    ).slice(0, 4000)}`.toLowerCase();
    if (!blob.trim()) return false;
    if (/\bhybrid\b|remote[\s-]?hybrid|hybrid[\s-]?remote/.test(blob)) return true;
    if (
      /\b\d+\s*days?\s*(per|a|each)?\s*(week|in)\s*(in[\s-]?)?(the\s+)?(office|person)/.test(
        blob
      )
    ) {
      return true;
    }
    if (
      /\b(must|required to|expect(?:ed)? to)\s+(be\s+)?(in[\s-]?office|on[\s-]?site|come\s+into\s+(the\s+)?office)/.test(
        blob
      )
    ) {
      return true;
    }
    if (
      /\b(office[\s-]?based|on[\s-]?site\s+only|in[\s-]?person\s+only|not\s+remote)\b/.test(
        blob
      )
    ) {
      return true;
    }
    return false;
  };

  Sf.isLinkedinUrl = function isLinkedinUrl(url) {
    return /linkedin\.com/i.test(String(url || ""));
  };

  Sf.parsePostedDate = function parsePostedDate(value, now) {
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
    if (
      /(^|\b)(just posted|today|moments? ago|minutes? ago|hours? ago|<\s*1\s*day)/.test(
        s
      )
    ) {
      return now;
    }
    if (/\byesterday\b/.test(s)) return new Date(now.getTime() - 864e5);
    const rel = s.match(/(\d+)\+?\s*(hour|day|week|month|year)s?\s*ago/);
    if (rel) {
      const unit = {
        hour: 36e5,
        day: 864e5,
        week: 6048e5,
        month: 2592e6,
        year: 31536e6,
      }[rel[2]];
      return new Date(now.getTime() - Number(rel[1]) * unit);
    }
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : new Date(parsed);
  };

  Sf.isWithinRecentDays = function isWithinRecentDays(value, days, now) {
    now = now || new Date();
    const d = Sf.parsePostedDate(value, now);
    if (!d) return null;
    const age = now.getTime() - d.getTime();
    if (age < 0) return true;
    return age <= days * 864e5;
  };

  Sf.isExpiredPosting = function isExpiredPosting(text) {
    return /no longer available|this job has expired|job has been filled|posting has expired|not accepting applications/i.test(
      String(text || "")
    );
  };

  Sf.looksBlockedPage = function looksBlockedPage(title, bodySnippet) {
    const t = `${title || ""}\n${bodySnippet || ""}`;
    return /just a moment|additional verification required|unusual traffic|verify you are (a )?human|cf-browser-verification|attention required|security verification|access denied|captcha|are you a robot/i.test(
      t
    );
  };

  Sf.looksLoginPage = function looksLoginPage(title, bodySnippet, href) {
    const h = String(href || "").toLowerCase();
    if (/\/(login|signin|sign-in|auth|account\/login)/i.test(h)) return true;
    const t = `${title || ""}\n${bodySnippet || ""}`.toLowerCase();
    return (
      /\bsign in\b/.test(t) &&
      /\b(password|email|continue with)\b/.test(t) &&
      !/\bjob\b/.test(t.slice(0, 200))
    );
  };

  Sf.dismissConsent = function dismissConsent(doc) {
    doc = doc || document;
    const selectors = [
      "#onetrust-accept-btn-handler",
      "button#accept-cookie-notification",
      'button[aria-label*="Accept" i]',
      'button[id*="accept" i]',
      'button[class*="accept" i]',
      'button[data-testid*="accept" i]',
    ];
    for (const sel of selectors) {
      const el = doc.querySelector(sel);
      if (el) {
        try {
          el.click();
          return true;
        } catch {
          /* ignore */
        }
      }
    }
    return false;
  };

  Sf.keepDomJob = function keepDomJob(job, recentDays) {
    if (!job?.id) return false;
    if (Sf.isLinkedinUrl(job.url)) return false;
    if (Sf.isExpiredPosting(`${job.title}\n${job.description}`)) return false;
    if (Sf.isBlockedEmployer(job.organization)) return false;
    if (
      !Sf.isRemoteArrangement(job.work_arrangement) ||
      Sf.hasHybridOrOnsiteSignal(job)
    ) {
      return false;
    }
    if (
      !Sf.isUsFriendlyLocation(job.location, job.title, job.description)
    ) {
      return false;
    }
    if (!Sf.matchesTrackTitle(job.title, job.description)) return false;
    if (Sf.isWithinRecentDays(job.date_posted, recentDays) === false) {
      return false;
    }
    return true;
  };

  Sf.emptyJob = function emptyJob(source, extra) {
    return {
      id: "",
      title: "",
      organization: "",
      location: "",
      work_arrangement: "Remote",
      remote_restricted_to: "",
      experience_level: "",
      employment_type: "",
      salary_min: "",
      salary_max: "",
      salary_currency: "USD",
      salary_unit: "",
      key_skills: "",
      source,
      date_posted: "",
      url: "",
      description: "",
      ...(extra || {}),
    };
  };
})(typeof globalThis !== "undefined" ? globalThis : self);
