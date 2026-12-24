import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { withTimeout } from "../sw-async.js";
import { configurePdfRender, htmlToPdfBase64, discardPdfRenderSession } from "../pdf-render.js";
import { configureNativeCsv, getNativePort, getNativeWatchPath, connectNativeHost } from "../native-csv.js";

const bg = readFileSync(new URL("../background.js", import.meta.url), "utf8");

test("withTimeout resolves fast promises and rejects slow ones", async () => {
  assert.equal(await withTimeout(Promise.resolve(7), 50, "slow"), 7);
  await assert.rejects(withTimeout(new Promise(() => {}), 10, "too slow"), /too slow/);
});

test("split SW modules load without chrome and expose their API", () => {
  assert.equal(typeof configurePdfRender, "function");
  assert.equal(typeof htmlToPdfBase64, "function");
  assert.equal(typeof discardPdfRenderSession, "function");
  assert.equal(typeof configureNativeCsv, "function");
  assert.equal(getNativePort(), null);
  assert.equal(getNativeWatchPath(), "");
});

test("connectNativeHost fails clearly without Native Messaging", () => {
  const prev = globalThis.chrome;
  globalThis.chrome = { runtime: {} };
  try {
    assert.throws(() => connectNativeHost({}), /Native Messaging not available/);
  } finally {
    globalThis.chrome = prev;
  }
});

test("background.js wires the split modules and no longer owns their state", () => {
  assert.match(bg, /configurePdfRender\(\{ isRunning: \(\) => isRunning/);
  assert.match(bg, /configureNativeCsv\(\{/);
  assert.doesNotMatch(bg, /^let (nativePort|pdfRenderTabId)\b/m);
  assert.doesNotMatch(bg, /^(async )?function (htmlToPdfBase64|debuggerAttach|withTimeout|waitForTabComplete)\(/m);
});

test("runtime messages dispatch through RUNTIME_MESSAGE_HANDLERS (one lookup, no if-chain)", () => {
  const src = bg.replace(/\r\n/g, "\n");
  assert.match(src, /const RUNTIME_MESSAGE_HANDLERS = \{/);
  assert.match(src, /Object\.freeze\(RUNTIME_MESSAGE_HANDLERS\);/);
  assert.match(src, /return handler\(message, sender, sendResponse, type, senderTabId\);/);
  const listener = src.slice(src.indexOf("chrome.runtime.onMessage.addListener((message, sender, sendResponse)"));
  assert.doesNotMatch(listener.slice(0, 600), /if \(type === /);
  for (const t of ["mark_queue_job_applied", "batch_start", "batch_resume", "get_swallowed_errors", "indeed_grab_only"]) {
    assert.match(src, new RegExp(`(^  ${t}\\(message|RUNTIME_MESSAGE_HANDLERS\\.${t} =)`, "m"), t);
  }
});
