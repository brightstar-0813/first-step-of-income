import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  applyStallToSummary, FILL_STEP_LIMIT_MS, FillStalledError, injectAllFrames, limitPageFill, PAGE_FILL_LIMIT_MS, runFillStep
} from "../fill-limit.js";

const never = () => new Promise(() => {});
const later = (ms, v) => new Promise((r) => setTimeout(() => r(v), ms));

test("a page that never answers ends the fill", async () => {
  await assert.rejects(limitPageFill(never(), 20), FillStalledError);
  await assert.rejects(runFillStep(() => limitPageFill(never(), 20), 5000), /did not respond/);
});

test("a page that answers in time keeps its result, and its own errors pass through", async () => {
  assert.deepEqual(await limitPageFill(later(5, [1]), 2000), [1]);
  assert.equal(await runFillStep(async (check) => { check(); return "ok"; }, 2000), "ok");
  await assert.rejects(runFillStep(async () => { throw new Error("No tab"); }, 2000), /^Error: No tab$/);
});

test("an abandoned fill stops at its next check instead of typing later", async () => {
  let typed = false;
  let stopped = null;
  await assert.rejects(runFillStep(async (check) => {
    await later(60);
    try { check(); typed = true; } catch (err) { stopped = err; throw err; }
  }, 15), /took longer/);
  await later(90);
  assert.equal(typed, false);
  assert.ok(stopped instanceof FillStalledError);
});

test("a stalled form is reported for review with its tab, so the row can be set aside", () => {
  const summary = { status: "" };
  assert.equal(applyStallToSummary(summary, new FillStalledError("x"), 7), true);
  assert.deepEqual(summary, { status: "needs_review", detail: "x", pauseKind: "page_stalled", tabId: 7 });
  assert.equal(applyStallToSummary({}, new Error("x"), 7), false);
});

test("the runner uses both limits", () => {
  const src = readFileSync(new URL("../autofill-runner.js", import.meta.url), "utf8");
  assert.match(src, /limitPageFill\(sendMessageToAllFrames\(tab\.id, \{\s*type: "autofill_application"/);
  assert.match(src, /return runFillStep\(/);
  assert.match(src, /applyStallToSummary\(summary, err, currentTabId\)/);
  assert.ok(PAGE_FILL_LIMIT_MS < FILL_STEP_LIMIT_MS);
});

test("a frame that never loads does not hold the injection; loaded frames still get the script", async () => {
  const calls = [];
  const run = (stuck, frames, tab = 7) => {
    calls.length = 0;
    globalThis.chrome = { scripting: { executeScript: (d) => {
      calls.push(d);
      if (d.target.frameIds) return Promise.resolve(d.target.frameIds.map((frameId) => ({ frameId })));
      if (d.injectImmediately) return Promise.resolve(frames);
      return stuck ? never() : Promise.resolve([{ frameId: 0 }, { frameId: 4 }]);
    } } };
    return injectAllFrames(tab, ["a.js"], 20);
  };
  assert.deepEqual(await run(false), [{ frameId: 0 }, { frameId: 4 }]);
  assert.equal(calls.length, 1);
  const frames = [{ frameId: 0, result: "complete" }, { frameId: 3, result: "loading" }, { frameId: 5, result: "interactive" }];
  assert.deepEqual(await run(true, frames), [{ frameId: 0 }, { frameId: 5 }]);
  assert.deepEqual(calls[2].files, ["a.js"]);
  await run(true, frames);
  assert.ok(calls.length === 2 && calls[0].injectImmediately); // the same tab is not waited for again
  await assert.rejects(run(true, [], 8), FillStalledError);
  globalThis.chrome = { scripting: { executeScript: async () => { throw new Error("No tab"); } } };
  await assert.rejects(injectAllFrames(9, ["a.js"], 20), /^Error: No tab$/);
  delete globalThis.chrome;
});

test("the runner knows the current page script, so it is not injected again at every step", () => {
  const build = (file, name) => new RegExp(`const ${name} = "([^"]+)"`).exec(readFileSync(new URL(file, import.meta.url), "utf8"))[1];
  assert.equal(build("../autofill-runner.js", "AUTOFILL_SCRIPT_BUILD"), build("../content/autofill.js", "SCRIPT_BUILD"));
});
