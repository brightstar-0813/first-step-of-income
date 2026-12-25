/**
 * Set-aside rows (2026-12-24, user decision: "most of the behaviour should be done automatically").
 * A form the bot cannot finish (unknown required answer, CAPTCHA, login, no adapter) no longer stops
 * the batch: the row is marked `setAside`, its tab is held (apply-tab-hold.js) and the batch goes on.
 * The row waits for the user: Mark applied, Mark skipped or row Apply. Start never re-opens it,
 * unless its tab is gone. With MAX_SET_ASIDE_TABS forms already open the batch pauses as before.
 */
export const SET_ASIDE_KEY = "apply_set_aside";
export const DATA_CONSENT_KEY = "accept_required_data_consent";
export const RELOCATE_KEY = "relocate_by_person";
export const MAX_SET_ASIDE_TABS = 10;

/** Both switches are on unless the user turned them off. */
export function isOnByDefault(value) {
  return value !== false;
}

/** "yes" | "no" | "" (not answered: the form question is left for the user). */
export function normalizeRelocate(value) {
  const v = String(value || "").trim().toLowerCase();
  return v === "yes" || v === "no" ? v : "";
}

export function relocateForPerson(map, personId) {
  return normalizeRelocate(map && typeof map === "object" ? map[String(personId || "")] : "");
}

/** The person's one-time answers on top of the profile's applicantInfo. */
export function withStandingAnswers(info = {}, { relocateMap, dataConsent, personId } = {}) {
  const relocate = relocateForPerson(relocateMap, personId);
  return {
    ...info,
    ...(relocate ? { willingToRelocate: relocate } : {}),
    requiredDataConsent: isOnByDefault(dataConsent) ? "yes" : "no"
  };
}

const waiting = (j) => Boolean(j && j.setAside && !j.applied && !j.skippedByHand);

/** Set-aside rows whose apply tab is still open. */
export function openSetAsideCount(queue = [], holds = {}) {
  const rows = new Set(Object.values(holds || {}).map((h) => String(h?.csvRow ?? "")));
  return (Array.isArray(queue) ? queue : []).filter((j) => waiting(j) && rows.has(String(j.csvRow))).length;
}

export function setAsidePatch(labels = [], now = Date.now()) {
  return {
    setAside: true,
    setAsideAt: now,
    setAsideLabels: (Array.isArray(labels) ? labels : []).map((l) => String(l || "").slice(0, 160)).filter(Boolean).slice(0, 8)
  };
}

export const CLEAR_SET_ASIDE = Object.freeze({ setAside: false, setAsideAt: 0, setAsideLabels: [] });

/** Start: a set-aside row whose tab was closed (or lost with a Chrome restart) is tried again. */
export function releaseLostSetAside(queue = [], openRows = []) {
  const open = new Set([...openRows].map(String));
  return (Array.isArray(queue) ? queue : []).map((j) =>
    waiting(j) && !open.has(String(j.csvRow)) ? { ...j, ...CLEAR_SET_ASIDE } : j
  );
}
