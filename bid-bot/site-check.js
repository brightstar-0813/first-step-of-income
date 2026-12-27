/**
 * Bot-check sites (2026-12-25). When a job site shows its bot check ("Just a moment..."), every job
 * there would stop the same way after its resume was written. The site is parked instead: one tab
 * stays open for the user, its jobs wait unbuilt and the batch goes on with other sites. Once the
 * check is gone from that tab (or on Start) the jobs are tried again. Nothing here answers, hides or
 * works around a check.
 *
 * Storage `blocked_sites` = { [host]: { tabId, csvRow, at } }.
 */
export const BLOCKED_SITES_KEY = "blocked_sites";

const TITLE_RE = /^(?:just a moment|attention required!?(?: \| cloudflare)?|additional verification required|access denied|please verify you are (?:a )?human|security check|one more step|are you a robot)\b|\| cloudflare$/i;
const DETAIL_RE = /^(?:\d+ unfinished forms are already waiting for you\. )?(?:CAPTCHA \/ bot protection: the site shows a bot-check page|Phone check: the site wants a verified phone number)/i;
/** Built In 2026-12-26: the Apply button only opens "verify your phone number"; every job there stops at it. */
export const PHONE_CHECK_DETAIL = "Phone check: the site wants a verified phone number before Apply. Verify it once on the open tab.";

export function siteHost(url) {
  try {
    return new URL(String(url || "")).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

export const isCheckTitle = (title) => TITLE_RE.test(String(title || "").trim());
/** Apply result / row error of a page that only showed the check. */
export const isCheckDetail = (detail) => DETAIL_RE.test(String(detail || "").trim());

export function withBlockedSite(sites, host, info = {}, now = Date.now()) {
  const next = { ...(sites && typeof sites === "object" ? sites : {}) };
  if (host && !next[host]) next[host] = { tabId: Number(info.tabId) || 0, csvRow: info.csvRow ?? "", at: now };
  return next;
}

export function isOnBlockedSite(sites, job) {
  return Boolean(sites && sites[siteHost(job?.jdLink)]);
}

const open = (j) => Boolean(j) && !j.applied && !j.skippedByHand && !j.setAside && ["pending", "error", "done"].includes(j.status);

/** { host: number of open jobs } for the parked sites. */
export function waitingBySite(queue = [], sites = {}) {
  const out = {};
  for (const j of Array.isArray(queue) ? queue : []) {
    if (open(j) && isOnBlockedSite(sites, j)) out[siteHost(j.jdLink)] = (out[siteHost(j.jdLink)] || 0) + 1;
  }
  return out;
}

/** Back to "built, not tried": a page that only showed the check is no apply attempt. */
export const UNTRIED = Object.freeze({
  setAside: false, setAsideAt: 0, setAsideLabels: [], applyAttempted: false, applyAttempts: 0, error: ""
});

/** Rows an older version set aside for a bot check: they wait with their site, not one by one. */
export function releaseCheckRows(queue = []) {
  return (Array.isArray(queue) ? queue : []).map((j) =>
    j && j.status === "done" && !j.applied && !j.skippedByHand && isCheckDetail(j.error) ? { ...j, ...UNTRIED } : j
  );
}

export async function readBlockedSites() {
  const data = await chrome.storage.local.get(BLOCKED_SITES_KEY).catch(() => ({}));
  const v = data?.[BLOCKED_SITES_KEY];
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}

export async function blockSite(host, info) {
  const before = await readBlockedSites();
  const next = withBlockedSite(before, host, info);
  await chrome.storage.local.set({ [BLOCKED_SITES_KEY]: next });
  return { added: !before[host], sites: next };
}

/** Start: a parked site whose tab was closed is tried again. */
export async function forgetClosedSites() {
  const sites = await readBlockedSites();
  const left = {};
  for (const [host, info] of Object.entries(sites)) {
    if (info?.tabId && (await chrome.tabs.get(info.tabId).catch(() => null))) left[host] = info;
  }
  await chrome.storage.local.set({ [BLOCKED_SITES_KEY]: left });
}

/** Read-only: does this page's visible Apply button ask for a phone check? */
export async function tabWantsPhone(tabId) {
  const res = await chrome.scripting
    ?.executeScript({
      target: { tabId },
      func: () =>
        [...document.querySelectorAll("button, a")].some(
          (b) => b.offsetParent && /verify your phone( number)? to apply/i.test(`${b.getAttribute("aria-label") || ""} ${b.innerText || ""}`)
        )
    })
    .catch(() => null);
  return Boolean(res?.[0]?.result);
}

/** Sites whose tab got past the check are open again; a closed tab keeps its site parked until Start. */
export async function refreshBlockedSites() {
  const sites = await readBlockedSites();
  const passed = [];
  for (const [host, info] of Object.entries(sites)) {
    const tab = info?.tabId ? await chrome.tabs.get(info.tabId).catch(() => null) : null;
    if (tab?.status === "complete" && tab.title && siteHost(tab.url) === host && !isCheckTitle(tab.title) && !(await tabWantsPhone(info.tabId))) passed.push(host);
  }
  if (!passed.length) return { sites, passed, tabs: [] };
  const left = Object.fromEntries(Object.entries(sites).filter(([h]) => !passed.includes(h)));
  await chrome.storage.local.set({ [BLOCKED_SITES_KEY]: left });
  return { sites: left, passed, tabs: passed.map((h) => sites[h].tabId) };
}

/** A check often passes by itself within seconds: wait for that before calling the site blocked. */
export async function tabStaysOnCheck(tabId, waitMs = 12000, stepMs = 1500) {
  for (let waited = 0; ; waited += stepMs) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab || !isCheckTitle(tab.title)) return false;
    if (waited >= waitMs) return true;
    await new Promise((r) => setTimeout(r, stepMs));
  }
}
