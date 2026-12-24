/** Shared ChatGPT / Claude provider preference for popup + background. */

export const AI_PROVIDER_KEY = "ai_provider";

/** When true (default), finished job chats are removed from ChatGPT/Claude history. */
export const DELETE_AI_CHAT_HISTORY_KEY = "delete_ai_chat_history";

export const AI_PROVIDERS = Object.freeze({
  CHATGPT: "chatgpt",
  CLAUDE: "claude",
  OPENAI: "openai",
  /** Anthropic Messages API — no claude.ai tab. */
  CLAUDE_API: "claude-api",
  /** Logged-in ChatGPT account request. No composer and no .env key. */
  CODEX: "codex"
});

/** Codex app shell. File generation and Custom Q&A use a normal chatgpt.com session tab. */
export const CODEX_HOME_URL = "https://chatgpt.com/codex";

export function normalizeAiProvider(value) {
  const v = String(value || "")
    .trim()
    .toLowerCase();
  if (v === "claude-api" || v === "anthropic-api" || v === "claude_api") {
    return AI_PROVIDERS.CLAUDE_API;
  }
  if (v === "claude" || v === "anthropic") return AI_PROVIDERS.CLAUDE;
  if (v === "openai" || v === "openai-api") return AI_PROVIDERS.OPENAI;
  if (v === "codex") return AI_PROVIDERS.CODEX;
  return AI_PROVIDERS.CHATGPT;
}


/** Engine used when the user never picked one (user, 2026-11-29: Codex is the default for all profiles). */
export const DEFAULT_AI_PROVIDER = AI_PROVIDERS.CODEX;

/** The stored `ai_provider` value → engine; unset / blank → DEFAULT_AI_PROVIDER. */
export function storedAiProvider(value) {
  return String(value ?? "").trim() ? normalizeAiProvider(value) : DEFAULT_AI_PROVIDER;
}
/** True for engines that call an HTTP API with a key in .env (no ChatGPT/Claude browser tab). */
export function isApiAiProvider(provider) {
  const normalized = normalizeAiProvider(provider);
  return normalized === AI_PROVIDERS.OPENAI || normalized === AI_PROVIDERS.CLAUDE_API;
}

/** ChatGPT and Claude type into a browser composer. Codex and the API engines do not. */
export function usesAiComposer(provider) {
  const normalized = normalizeAiProvider(provider);
  return normalized === AI_PROVIDERS.CHATGPT || normalized === AI_PROVIDERS.CLAUDE;
}

export function aiProviderLabel(provider) {
  const normalized = normalizeAiProvider(provider);
  if (normalized === AI_PROVIDERS.CLAUDE) return "Claude";
  if (normalized === AI_PROVIDERS.CLAUDE_API) return "Claude API";
  if (normalized === AI_PROVIDERS.OPENAI) return "OpenAI";
  if (normalized === AI_PROVIDERS.CODEX) return "Codex";
  return "ChatGPT";
}

export function aiProviderHomeUrl(provider) {
  const normalized = normalizeAiProvider(provider);
  if (normalized === AI_PROVIDERS.CLAUDE) return "https://claude.ai/new";
  if (isApiAiProvider(normalized)) return "";
  return "https://chatgpt.com/";
}

export function aiProviderNewChatUrl(provider) {
  const normalized = normalizeAiProvider(provider);
  if (normalized === AI_PROVIDERS.CLAUDE) return "https://claude.ai/new";
  if (isApiAiProvider(normalized)) return "";
  return "https://chatgpt.com/";
}

export async function isDeleteAiChatHistoryEnabled() {
  try {
    const data = await chrome.storage.local.get(DELETE_AI_CHAT_HISTORY_KEY);
    return data[DELETE_AI_CHAT_HISTORY_KEY] !== false;
  } catch {
    return true;
  }
}

export function isChatGptUrl(url) {
  return (
    typeof url === "string" &&
    (url.startsWith("https://chatgpt.com/") || url.startsWith("https://chat.openai.com/"))
  );
}

/** True for the Codex app shell, not a normal ChatGPT /c/ thread. */
export function isCodexUrl(url) {
  if (!isChatGptUrl(url)) return false;
  try {
    const path = new URL(url).pathname || "";
    return path === "/codex" || path.startsWith("/codex/");
  } catch {
    return false;
  }
}

export function isClaudeUrl(url) {
  return typeof url === "string" && /^https:\/\/claude\.ai(\/|$)/i.test(url);
}

export function isAiProviderUrl(url, provider) {
  const normalized = normalizeAiProvider(provider);
  if (isApiAiProvider(normalized)) return false;
  return normalized === AI_PROVIDERS.CLAUDE ? isClaudeUrl(url) : isChatGptUrl(url);
}
