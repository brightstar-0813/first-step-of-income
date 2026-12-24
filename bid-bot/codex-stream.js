/**
 * Reader for the ChatGPT account conversation SSE stream (Codex engine).
 * Classic script: chrome.scripting.executeScript injects it into the ChatGPT tab,
 * then the page function reads globalThis.__brightstarCodexStream. No import/export.
 *
 * The stream mixes two formats:
 * - full message snapshots `{ message: { author, content: { parts } } }`, and
 * - delta encoding v1: `{ p: "/message/content/parts/0", o: "append", v: "text" }`, then
 *   bare `{ v: "more" }` events that reuse the last path + op, and batched
 *   `{ o: "patch", v: [ {p, o, v}, … ] }` events (the last text chunk and the
 *   finished status usually arrive in one of these).
 * The old reader ignored bare and batched events, so letters lost their tail
 * (#92 Marlabs: "…automated business processes" and no closing).
 */
(function brightstarCodexStream(root) {
  const TEXT_PATH_RE = /^\/message\/content\/parts\/\d+$/;

  function createAccumulator() {
    const state = {
      text: "",
      snapshot: "",
      conversationId: "",
      messageId: "",
      status: "",
      finishType: "",
      endTurn: null,
      done: false,
      lastPath: "",
      lastOp: "",
      currentIsText: true
    };

    function isAnswerMessage(msg) {
      if (!msg || typeof msg !== "object") return false;
      if (msg?.author?.role !== "assistant") return false;
      if (String(msg?.content?.content_type || "text") !== "text") return false;
      return !msg.recipient || msg.recipient === "all";
    }

    function takeMessage(msg) {
      // Deltas that follow belong to this message: only the visible answer counts
      // (thinking / tool / user turns never reach the letter).
      state.currentIsText = isAnswerMessage(msg);
      if (!state.currentIsText) return;
      if (msg.id && msg.id !== state.messageId) {
        // A new assistant message (e.g. after a thinking/tool turn) starts fresh text.
        if (state.messageId) state.text = "";
        state.messageId = String(msg.id);
      }
      const parts = msg?.content?.parts;
      if (Array.isArray(parts)) {
        const text = parts.filter((part) => typeof part === "string").join("\n");
        if (text.length >= state.text.length) state.text = text;
        if (text.length >= state.snapshot.length) state.snapshot = text;
      }
      if (msg.status) state.status = String(msg.status);
      if (typeof msg.end_turn === "boolean") state.endTurn = msg.end_turn;
      const finish = msg?.metadata?.finish_details?.type;
      if (finish) state.finishType = String(finish);
    }

    function applyOp(path, op, value) {
      const p = String(path || "");
      const o = String(op || "");
      if (o === "patch" && Array.isArray(value)) {
        for (const sub of value) {
          if (sub && typeof sub === "object") applyOp(sub.p, sub.o, sub.v);
        }
        return;
      }
      if (p === "" && o === "add" && value && typeof value === "object") {
        if (value.conversation_id) state.conversationId = String(value.conversation_id);
        if (value.message) takeMessage(value.message);
        return;
      }
      if (TEXT_PATH_RE.test(p)) {
        if (typeof value !== "string" || !state.currentIsText) return;
        if (o === "append") state.text += value;
        else if (o === "replace") state.text = value;
        return;
      }
      if (p === "/message/status" && typeof value === "string") state.status = value;
      else if (p === "/message/end_turn" && typeof value === "boolean") state.endTurn = value;
      else if (p === "/message/metadata/finish_details" && value && typeof value === "object") {
        if (value.type) state.finishType = String(value.type);
      } else if (p === "/message/metadata/finish_details/type" && typeof value === "string") {
        state.finishType = value;
      } else if (p === "/message/metadata" && value && typeof value === "object") {
        if (value.finish_details?.type) state.finishType = String(value.finish_details.type);
      }
    }

    /** One parsed `data:` JSON event. */
    function take(json) {
      if (!json || typeof json !== "object") return;
      if (json.type === "message_stream_complete") {
        state.done = true;
        return;
      }
      if (json.conversation_id) state.conversationId = String(json.conversation_id);
      if (json.message) {
        takeMessage(json.message);
        return;
      }
      if (!("v" in json)) return;
      // Bare `{ v }` reuses the previous path and op (delta encoding v1).
      const hasPath = typeof json.p === "string";
      const path = hasPath ? json.p : state.lastPath;
      const op = typeof json.o === "string" ? json.o : hasPath ? "replace" : state.lastOp || "append";
      if (op !== "patch") {
        state.lastPath = path;
        state.lastOp = op;
      }
      applyOp(path, op, json.v);
    }

    /** One raw SSE `data:` payload ("[DONE]" ends the stream). */
    function takeData(data) {
      const d = String(data || "").trim();
      if (!d) return;
      if (d === "[DONE]") {
        state.done = true;
        return;
      }
      try {
        take(JSON.parse(d));
      } catch {
        /* partial / non-JSON event */
      }
    }

    function result() {
      const text = state.text.length >= state.snapshot.length ? state.text : state.snapshot;
      const finished =
        state.done ||
        state.status === "finished_successfully" ||
        state.endTurn === true ||
        state.finishType === "stop";
      const cutOff = /max_tokens|length|interrupted|cancel/i.test(state.finishType) ||
        state.status === "in_progress" && !state.done;
      return {
        text,
        conversationId: state.conversationId,
        messageId: state.messageId,
        status: state.status,
        finishType: state.finishType,
        complete: Boolean(finished && !cutOff)
      };
    }

    return { take, takeData, result, state };
  }

  const api = { createAccumulator };
  root.__brightstarCodexStream = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
