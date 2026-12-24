/**
 * Codex → ChatGPT tab fallback for one row (user, 2026-11-29).
 * When Codex fails to build a row's resume, that row is built in the ChatGPT tab instead.
 * The stored engine stays Codex, so the next row tries Codex again.
 */

import { AI_PROVIDERS, normalizeAiProvider } from "./ai-provider.js";

/** Batch / row control errors — never an AI generation failure. */
const CONTROL_SENTINEL_RE = /^__[A-Z_]+__/;
const STOP_OR_CLOSED_RE =
  /stop requested|batch stopped|skipped during run|inactive job|job (?:is )?(?:closed|no longer available)|posting (?:has been |is )?(?:closed|removed|expired)|no longer accepting applications|already applied/i;
/** Rate limits keep the batch's own cooldown + retry (the ChatGPT tab shares the account limit). */
const RATE_LIMIT_RE = /rate limit|too many requests|requests too quickly|temporarily limited/i;

/**
 * @param {unknown} err Error thrown by the Codex build of this row.
 * @param {{ aiProvider?: string } | null | undefined} backend `resolveApiDocsBackend()` result.
 * @param {{ stop?: boolean, skipCurrent?: boolean } | null | undefined} batchControl
 * @param {{ aiDone?: boolean }} [progress] `aiDone` = the resume JSON was already accepted
 *   (a later failure is saving files / sheet, not AI generation).
 */
export function shouldFallbackCodexToChatgpt(err, backend, batchControl, progress = {}) {
  if (!err) return false;
  if (!backend || normalizeAiProvider(backend.aiProvider) !== AI_PROVIDERS.CODEX) return false;
  if (batchControl?.stop || batchControl?.skipCurrent) return false;
  if (progress?.aiDone) return false;
  const msg = String(err?.message ?? err ?? "").trim();
  if (CONTROL_SENTINEL_RE.test(msg)) return false;
  if (STOP_OR_CLOSED_RE.test(msg)) return false;
  if (RATE_LIMIT_RE.test(msg)) return false;
  return true;
}

/**
 * Apply Q&A (required-field answers): total wait for Codex, both attempts (job thread + the one
 * retry on a new thread) together (12-03). After it the AI tab fallback runs, then the runner's
 * "required field unanswered" pause.
 */
export const CODEX_QA_TOTAL_DEADLINE_MS = 4 * 60 * 1000;

/**
 * Pause / Stop / Skip pressed after `snapshot` was taken (a flag already set before the wait
 * started — e.g. a stale Pause outside a batch — does not count).
 * @param {() => ({ pauseAfterCurrent?: boolean, stop?: boolean, skipCurrent?: boolean } | null | undefined)} readControl
 */
export function batchControlAbortCheck(readControl) {
  const read = () => {
    try {
      return readControl() || {};
    } catch {
      return {};
    }
  };
  const keys = ["pauseAfterCurrent", "stop", "skipCurrent"];
  const live = read();
  const start = Object.fromEntries(keys.map((k) => [k, Boolean(live[k])])); // copy, not the live object
  return () => {
    const now = read();
    return keys.some((k) => Boolean(now[k]) && !start[k]);
  };
}

/**
 * Runs `task()` but gives up after `timeoutMs` (error code "deadline_timeout") or as soon as
 * `shouldAbort()` turns true (error code "deadline_aborted"). The task itself cannot be
 * cancelled; its late result / error is swallowed.
 * @template T
 * @param {() => Promise<T>} task
 * @param {{ timeoutMs: number, shouldAbort?: () => boolean, pollMs?: number, label?: string }} opts
 * @returns {Promise<T>}
 */
export function raceWithDeadline(task, { timeoutMs, shouldAbort = () => false, pollMs = 500, label = "Task" } = {}) {
  const fail = (code, message) => Object.assign(new Error(message), { code });
  const secs = Math.round(Math.max(0, Number(timeoutMs) || 0) / 1000);
  if (!(Number(timeoutMs) > 0)) {
    return Promise.reject(fail("deadline_timeout", `${label} timed out after ${secs}s.`));
  }
  if (shouldAbort()) return Promise.reject(fail("deadline_aborted", `${label} wait stopped (Pause / Stop).`));
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(poll);
      fn(value);
    };
    const timer = setTimeout(
      () => finish(reject, fail("deadline_timeout", `${label} timed out after ${secs}s.`)),
      Number(timeoutMs)
    );
    const poll = setInterval(() => {
      if (shouldAbort()) finish(reject, fail("deadline_aborted", `${label} wait stopped (Pause / Stop).`));
    }, Math.max(20, Number(pollMs) || 500));
    let p;
    try {
      p = Promise.resolve(task());
    } catch (err) {
      p = Promise.reject(err);
    }
    p.then(
      (v) => finish(resolve, v),
      (e) => finish(reject, e)
    );
  });
}

/** One-line reason for the status bar: "Codex failed (<reason>)". */
export function codexFailureReason(err, max = 80) {
  const raw = String(err?.message ?? err ?? "").trim();
  const line = (raw.split(/\r?\n/).find((l) => l.trim()) || "error").replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  return `${line.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

/**
 * Cover letter loop (12-06: 7 of 12 Codex rows on 12-04 got no letter): what to do after one
 * attempt failed. A thrown Codex error (timeout, empty stream, request error) used to be retried
 * and then rethrown on the last attempt, so the ChatGPT-tab fallback never ran.
 * With a fallback (Codex session): retry once, then "fallback". Without one: up to 3 attempts.
 * @param {unknown} err Thrown error, or null when the attempt returned an unusable letter.
 * @param {{ attempt: number, hasFallback: boolean }} opts
 * @returns {"rethrow" | "fallback" | "stop" | "retry"} ("stop" = leave the loop, no fallback)
 */
export function coverAttemptAction(err, { attempt, hasFallback } = {}) {
  const msg = err ? String(err?.message ?? err ?? "").trim() : "";
  if (err && CONTROL_SENTINEL_RE.test(msg)) return "rethrow";
  // The account's message limit: another prompt, or the ChatGPT tab, would hit it too.
  if (err?.messageLimit) return "rethrow";
  if (hasFallback) {
    // Codex already retried a cut-off letter on a fresh thread.
    if (err?.coverIncomplete) return "fallback";
    return Number(attempt) >= 2 ? "fallback" : "retry";
  }
  if (Number(attempt) >= 3) return err ? "rethrow" : "stop";
  return "retry";
}
