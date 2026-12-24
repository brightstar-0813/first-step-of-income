/**
 * Dice public job search via their MCP server (no browser, no API key).
 * https://mcp.dice.com/mcp  — tool search_jobs
 */

const MCP_URL = "https://mcp.dice.com/mcp";

function parseMcpMessage(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  if (raw.startsWith("{")) return JSON.parse(raw);
  const dataLines = raw
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .filter(Boolean);
  const last = dataLines[dataLines.length - 1];
  return last ? JSON.parse(last) : null;
}

async function mcpRequest(body) {
  const res = await fetch(MCP_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(45000),
  });
  const text = await res.text();
  if (res.status === 429) {
    const err = new Error("Dice MCP rate limited (429)");
    err.status = 429;
    throw err;
  }
  if (!res.ok) {
    throw new Error(`Dice MCP HTTP ${res.status}`);
  }
  const msg = parseMcpMessage(text);
  if (msg?.error) {
    throw new Error(msg.error.message || "Dice MCP error");
  }
  return msg;
}

let initialized = false;

async function ensureInitialized() {
  if (initialized) return;
  await mcpRequest({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "fsoi-capture", version: "0.3.0" },
    },
  });
  await mcpRequest({ jsonrpc: "2.0", method: "notifications/initialized" }).catch(
    () => {}
  );
  initialized = true;
}

/**
 * @param {object} args search_jobs arguments
 * @returns {Promise<{ data: object[], meta: object }>}
 */
export async function searchDiceApi(args) {
  await ensureInitialized();
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const msg = await mcpRequest({
        jsonrpc: "2.0",
        id: Date.now(),
        method: "tools/call",
        params: { name: "search_jobs", arguments: args },
      });
      const text = msg?.result?.content?.find((c) => c.type === "text")?.text;
      if (!text) return { data: [], meta: {} };
      const parsed = JSON.parse(text);
      return {
        data: Array.isArray(parsed?.data) ? parsed.data : [],
        meta: parsed?.meta || {},
      };
    } catch (err) {
      lastErr = err;
      const wait = err.status === 429 ? 2000 * (attempt + 1) : 1000 * (attempt + 1);
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  }
  throw lastErr;
}
