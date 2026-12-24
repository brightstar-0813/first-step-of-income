import test from "node:test";
import assert from "node:assert/strict";
import { codexFailureReason, shouldFallbackCodexToChatgpt } from "../codex-fallback.js";

const codex = { aiProvider: "codex", label: "Codex", session: true };
const idle = { stop: false, skipCurrent: false };

test("Codex generic and timeout failures fall back to ChatGPT", () => {
  assert.equal(shouldFallbackCodexToChatgpt(new Error("Codex request failed (500)"), codex, idle), true);
  assert.equal(shouldFallbackCodexToChatgpt(new Error("Codex timed out after 240s"), codex, idle), true);
  assert.equal(
    shouldFallbackCodexToChatgpt(new Error("Resume JSON was not usable: missing experience"), codex, idle, {
      probed: true,
      aiDone: false
    }),
    true
  );
  assert.equal(shouldFallbackCodexToChatgpt("network error", codex, {}), true);
});

test("skip / duplicate / inactive / already-applied sentinels never fall back", () => {
  for (const msg of [
    "__SKIP__",
    "__DUPLICATE_SKIP__:already on sheet",
    "__INACTIVE_SKIP__:job closed",
    "__ALREADY_APPLIED_SKIP__:You've already applied",
    "__RATE_LIMIT_PAUSE__"
  ]) {
    assert.equal(shouldFallbackCodexToChatgpt(new Error(msg), codex, idle), false, msg);
  }
});

test("stop / skip requested and closed postings never fall back", () => {
  const err = new Error("Codex timed out");
  assert.equal(shouldFallbackCodexToChatgpt(err, codex, { stop: true }), false);
  assert.equal(shouldFallbackCodexToChatgpt(err, codex, { skipCurrent: true }), false);
  assert.equal(shouldFallbackCodexToChatgpt(new Error("Stop requested."), codex, idle), false);
  assert.equal(
    shouldFallbackCodexToChatgpt(new Error("Posting has been closed by the employer"), codex, idle),
    false
  );
  assert.equal(shouldFallbackCodexToChatgpt(new Error("Too many requests (429)"), codex, idle), false);
});

test("failures after the resume JSON was accepted are not AI failures", () => {
  assert.equal(
    shouldFallbackCodexToChatgpt(new Error("Download failed"), codex, idle, { aiDone: true }),
    false
  );
});

test("OpenAI / Claude API backends and missing backends keep their behaviour", () => {
  const err = new Error("OpenAI request failed (500)");
  assert.equal(shouldFallbackCodexToChatgpt(err, { aiProvider: "openai" }, idle), false);
  assert.equal(shouldFallbackCodexToChatgpt(err, { aiProvider: "claude-api" }, idle), false);
  assert.equal(shouldFallbackCodexToChatgpt(err, null, idle), false);
  assert.equal(shouldFallbackCodexToChatgpt(null, codex, idle), false);
});

test("codexFailureReason is one short line", () => {
  assert.equal(codexFailureReason(new Error("Codex timed out\nstack…")), "Codex timed out");
  const long = codexFailureReason(new Error("x".repeat(200)), 40);
  assert.equal(long.length, 40);
  assert.ok(long.endsWith("…"));
  assert.equal(codexFailureReason(""), "error");
});
