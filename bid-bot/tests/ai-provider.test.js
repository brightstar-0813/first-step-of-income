import test from "node:test";
import assert from "node:assert/strict";
import {
  AI_PROVIDERS,
  CODEX_HOME_URL,
  aiProviderHomeUrl,
  aiProviderLabel,
  isAiProviderUrl,
  isApiAiProvider,
  isCodexUrl,
  normalizeAiProvider,
  usesAiComposer
} from "../ai-provider.js";
import { toAnthropicPayload } from "../anthropic.js";

test("AI provider normalizes ChatGPT and Claude aliases", () => {
  assert.equal(normalizeAiProvider("chatgpt"), AI_PROVIDERS.CHATGPT);
  assert.equal(normalizeAiProvider(""), AI_PROVIDERS.CHATGPT);
  assert.equal(normalizeAiProvider("Claude"), AI_PROVIDERS.CLAUDE);
  assert.equal(normalizeAiProvider("anthropic"), AI_PROVIDERS.CLAUDE);
  assert.equal(normalizeAiProvider("claude-api"), AI_PROVIDERS.CLAUDE_API);
  assert.equal(normalizeAiProvider("anthropic-api"), AI_PROVIDERS.CLAUDE_API);
  assert.equal(normalizeAiProvider("openai"), AI_PROVIDERS.OPENAI);
  assert.equal(normalizeAiProvider("openai-api"), AI_PROVIDERS.OPENAI);
  assert.equal(normalizeAiProvider("codex"), AI_PROVIDERS.CODEX);
  assert.equal(normalizeAiProvider("Codex"), AI_PROVIDERS.CODEX);
  assert.equal(aiProviderLabel("claude"), "Claude");
  assert.equal(aiProviderLabel("claude-api"), "Claude API");
  assert.equal(aiProviderLabel("chatgpt"), "ChatGPT");
  assert.equal(aiProviderLabel("openai"), "OpenAI");
  assert.equal(aiProviderLabel("codex"), "Codex");
  assert.equal(isApiAiProvider("openai"), true);
  assert.equal(isApiAiProvider("claude-api"), true);
  assert.equal(isApiAiProvider("claude"), false);
  assert.equal(isApiAiProvider("chatgpt"), false);
  assert.equal(isApiAiProvider("codex"), false);
  assert.equal(usesAiComposer("chatgpt"), true);
  assert.equal(usesAiComposer("claude"), true);
  assert.equal(usesAiComposer("codex"), false);
  assert.equal(usesAiComposer("openai"), false);
  assert.equal(usesAiComposer("claude-api"), false);
});

test("AI provider URLs and host checks", () => {
  assert.match(aiProviderHomeUrl("chatgpt"), /chatgpt\.com/);
  assert.match(aiProviderHomeUrl("claude"), /claude\.ai/);
  assert.equal(isAiProviderUrl("https://chatgpt.com/c/abc", "chatgpt"), true);
  assert.equal(isAiProviderUrl("https://claude.ai/chat/abc", "claude"), true);
  assert.equal(isAiProviderUrl("https://claude.ai/new", "chatgpt"), false);
  assert.equal(aiProviderHomeUrl("openai"), "");
  assert.equal(aiProviderHomeUrl("claude-api"), "");
  assert.match(aiProviderHomeUrl("codex"), /chatgpt\.com/);
  assert.equal(isAiProviderUrl("https://chatgpt.com/", "openai"), false);
  assert.equal(isAiProviderUrl("https://claude.ai/new", "claude-api"), false);
  assert.equal(isAiProviderUrl("https://chatgpt.com/", "codex"), true);
  assert.equal(isAiProviderUrl("https://chatgpt.com/c/abc", "codex"), true);
  assert.equal(isAiProviderUrl("https://claude.ai/new", "codex"), false);
  assert.equal(isCodexUrl(CODEX_HOME_URL), true);
  assert.equal(isCodexUrl("https://chatgpt.com/codex/tasks"), true);
  assert.equal(isCodexUrl("https://chatgpt.com/c/abc"), false);
  assert.equal(isCodexUrl("https://claude.ai/new"), false);
});

test("toAnthropicPayload lifts system messages", () => {
  const { system, messages } = toAnthropicPayload([
    { role: "system", content: "Be brief." },
    { role: "user", content: "Hi" },
    { role: "assistant", content: "Hello" },
    { role: "system", content: "JSON only." }
  ]);
  assert.equal(system, "Be brief.\n\nJSON only.");
  assert.deepEqual(messages, [
    { role: "user", content: "Hi" },
    { role: "assistant", content: "Hello" }
  ]);
});

test("storedAiProvider: unset engine defaults to Codex, explicit picks kept", async () => {
  const { storedAiProvider, DEFAULT_AI_PROVIDER, AI_PROVIDERS: P } = await import("../ai-provider.js");
  assert.equal(DEFAULT_AI_PROVIDER, P.CODEX);
  assert.equal(storedAiProvider(undefined), P.CODEX);
  assert.equal(storedAiProvider(""), P.CODEX);
  assert.equal(storedAiProvider("chatgpt"), P.CHATGPT);
  assert.equal(storedAiProvider("claude"), P.CLAUDE);
  assert.equal(storedAiProvider("codex"), P.CODEX);
});
