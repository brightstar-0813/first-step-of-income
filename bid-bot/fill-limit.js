/**
 * Time limits for the fill step (2026-12-25). A hidden, throttled or frozen page may never answer
 * the fill message, and one such form held the whole batch. The step now ends with
 * FillStalledError and the runner returns needs_review: the row is set aside with its tab kept.
 */
import { withTimeout } from "./sw-async.js";

/** The page's own filling: normally well under a minute. */
export const PAGE_FILL_LIMIT_MS = 4 * 60 * 1000;
/** The whole step, AI answers included. */
export const FILL_STEP_LIMIT_MS = 10 * 60 * 1000;

export class FillStalledError extends Error {
  constructor(message) {
    super(message);
    this.name = "FillStalledError";
  }
}

const minutes = (ms) => `${Math.max(1, Math.round(ms / 60000))} min`;

async function limited(promise, ms, message) {
  const late = {};
  const mark = `fill-limit:${Math.random()}`;
  const out = await withTimeout(promise, ms, mark).catch((err) => {
    if (err?.message === mark) return late;
    throw err;
  });
  if (out === late) throw new FillStalledError(message);
  return out;
}

/** One embedded frame that never finishes loading (Built In, 2026-12-26) keeps an all-frames injection waiting for ever. */
export const FRAME_WAIT_MS = 8000;
/** Such a page is not waited for again at every step. */
const STALL_MEMORY_MS = 60 * 1000;
const stalledTabs = new Map();

/** Inject files into every frame; when that stalls, into the frames that have loaded. Rejects like executeScript otherwise. */
export async function injectAllFrames(tabId, files, ms = FRAME_WAIT_MS) {
  const run = (details) => limited(chrome.scripting.executeScript(details), ms, "The page's frames did not finish loading");
  if (!(Date.now() - stalledTabs.get(tabId) < STALL_MEMORY_MS)) {
    try {
      return await run({ target: { tabId, allFrames: true }, files });
    } catch (err) {
      if (!(err instanceof FillStalledError)) throw err;
      stalledTabs.set(tabId, Date.now());
    }
  }
  const seen = await run({ target: { tabId, allFrames: true }, injectImmediately: true, func: () => document.readyState });
  const frameIds = (seen || []).filter((r) => r?.result && r.result !== "loading").map((r) => r.frameId);
  if (!frameIds.length) throw new FillStalledError("The page's frames did not finish loading");
  return run({ target: { tabId, frameIds }, injectImmediately: true, files });
}

export function limitPageFill(promise, ms = PAGE_FILL_LIMIT_MS) {
  return limited(promise, ms, `The form page did not respond for ${minutes(ms)}`);
}

/** `task(checkTime)`: checkTime() throws once the limit has passed, so an abandoned fill stops early. */
export async function runFillStep(task, ms = FILL_STEP_LIMIT_MS) {
  const message = `Filling this form took longer than ${minutes(ms)}`;
  let expired = false;
  const checkTime = () => {
    if (expired) throw new FillStalledError(message);
  };
  try {
    return await limited(task(checkTime), ms, message);
  } catch (err) {
    expired = true;
    throw err;
  }
}

/** Runner summary for a stalled form; false = another error, not ours to handle. */
export function applyStallToSummary(summary, err, tabId) {
  if (!(err instanceof FillStalledError)) return false;
  summary.status = "needs_review";
  summary.detail = err.message;
  summary.pauseKind = "page_stalled";
  summary.tabId = tabId;
  return true;
}
