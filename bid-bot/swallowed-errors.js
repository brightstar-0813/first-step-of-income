/**
 * Ring buffer for errors the service worker deliberately ignores (`catch { … }`).
 * Catch blocks call `globalThis.__bbSwallow?.(err)` — the optional call is a no-op where this
 * module is not installed (functions injected into pages via chrome.scripting), so it is safe
 * everywhere. Read with the `get_swallowed_errors` message or, read-only from DevTools on the
 * service worker, `globalThis.__bbSwallowed()`.
 */

const MAX_ENTRIES = 200;
const entries = [];
const bySite = new Map();

function catchSite() {
  // Frame 0 = Error, 1 = noteSwallowed, 2 = the catch block that called us.
  const lines = String(new Error().stack || "").split("\n");
  const frame = (lines[3] || lines[2] || "").trim();
  const m = /([^/\\(\s]+\.js):(\d+)(?::\d+)?\)?$/.exec(frame);
  return m ? `${m[1]}:${m[2]}` : frame.slice(0, 120);
}

export function noteSwallowed(err) {
  try {
    const site = catchSite();
    const message = String(err?.message || err || "").slice(0, 300);
    entries.push({ at: Date.now(), site, message });
    if (entries.length > MAX_ENTRIES) entries.shift();
    const row = bySite.get(site) || { site, count: 0, lastMessage: "", lastAt: 0 };
    row.count += 1;
    row.lastMessage = message;
    row.lastAt = Date.now();
    bySite.set(site, row);
  } catch {
    // never throw from the error recorder
  }
}

export function getSwallowedErrors({ limit = 50 } = {}) {
  return {
    total: [...bySite.values()].reduce((n, r) => n + r.count, 0),
    sites: [...bySite.values()].sort((a, b) => b.count - a.count).slice(0, limit),
    recent: entries.slice(-limit)
  };
}

export function clearSwallowedErrors() {
  entries.length = 0;
  bySite.clear();
}

export function installSwallowedErrorHook(target = globalThis) {
  target.__bbSwallow = noteSwallowed;
  target.__bbSwallowed = getSwallowedErrors;
}
