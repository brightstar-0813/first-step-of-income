import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  batchControlAbortCheck,
  CODEX_QA_TOTAL_DEADLINE_MS,
  raceWithDeadline
} from "../codex-fallback.js";

test("Codex Q&A deadline is about 4 minutes for both attempts", () => {
  assert.equal(CODEX_QA_TOTAL_DEADLINE_MS, 240000);
});

test("raceWithDeadline returns the task result when it finishes in time", async () => {
  const v = await raceWithDeadline(async () => "ok", { timeoutMs: 1000, pollMs: 20 });
  assert.equal(v, "ok");
});

test("raceWithDeadline passes the task's own error through", async () => {
  await assert.rejects(
    raceWithDeadline(async () => {
      throw new Error("Codex request failed (500)");
    }, { timeoutMs: 1000, pollMs: 20 }),
    (err) => err.message === "Codex request failed (500)" && !err.code
  );
});

test("a hung task times out with code deadline_timeout", async () => {
  const started = Date.now();
  await assert.rejects(
    raceWithDeadline(() => new Promise(() => {}), { timeoutMs: 80, pollMs: 20, label: "Codex" }),
    (err) => err.code === "deadline_timeout" && /Codex timed out/.test(err.message)
  );
  assert.ok(Date.now() - started < 1000);
});

test("no time left (deadline used up by the first attempt) → immediate timeout", async () => {
  let ran = false;
  await assert.rejects(
    raceWithDeadline(async () => {
      ran = true;
    }, { timeoutMs: -5 }),
    (err) => err.code === "deadline_timeout"
  );
  assert.equal(ran, false);
});

test("Pause / Stop pressed during the wait aborts it with code deadline_aborted", async () => {
  const control = { pauseAfterCurrent: false, stop: false, skipCurrent: false };
  const shouldAbort = batchControlAbortCheck(() => control);
  setTimeout(() => {
    control.stop = true;
  }, 40);
  await assert.rejects(
    raceWithDeadline(() => new Promise(() => {}), { timeoutMs: 5000, pollMs: 10, shouldAbort }),
    (err) => err.code === "deadline_aborted"
  );
});

test("batchControlAbortCheck ignores a flag that was already set before the wait", () => {
  const control = { pauseAfterCurrent: true, stop: false, skipCurrent: false };
  const shouldAbort = batchControlAbortCheck(() => control);
  assert.equal(shouldAbort(), false);
  control.pauseAfterCurrent = false;
  assert.equal(shouldAbort(), false);
  control.skipCurrent = true;
  assert.equal(shouldAbort(), true);
  assert.equal(batchControlAbortCheck(() => null)(), false);
});

test("background Q&A asker wraps Codex in the deadline and keeps the AI tab fallback", () => {
  const src = readFileSync(new URL("../background.js", import.meta.url), "utf8");
  const start = src.indexOf("async function askCustomQaEngineOnce(");
  const end = src.indexOf("/** @deprecated Prefer ensureAiTab", start);
  const block = src.slice(start, end);
  assert.ok(block.includes("raceWithDeadline(() => tryCodex(opts)"));
  assert.ok(block.includes("CODEX_QA_TOTAL_DEADLINE_MS"));
  assert.ok(/if \(engine === "chatgpt"\) \{\r?\n\s*return tryAiTab\(\);/.test(block));
  assert.ok(block.includes("return tryAiTab();"));
  assert.ok(block.includes("batchControlAbortCheck(() => batchControl)"));
});
