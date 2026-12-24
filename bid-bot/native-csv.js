/**
 * Native-messaging CSV watcher (host com.brightstar.bidbot.csvwatch): one long-lived port that
 * pushes csv_update / status messages. Split out of background.js; the SW wires
 * ingest + settings with configureNativeCsv().
 */
import { NATIVE_HOST_NAME } from "./csv-source.js";

const deps = {
  ingestCsvText: async () => {},
  saveCsvSourceSettings: async () => {}
};

/** @param {{ ingestCsvText?: Function, saveCsvSourceSettings?: Function }} next */
export function configureNativeCsv(next = {}) {
  if (typeof next.ingestCsvText === "function") deps.ingestCsvText = next.ingestCsvText;
  if (typeof next.saveCsvSourceSettings === "function") deps.saveCsvSourceSettings = next.saveCsvSourceSettings;
}

/** Current port (null when not connected). */
export function getNativePort() {
  return nativePort;
}

/** Path last sent with a "watch" message ("" if none). */
export function getNativeWatchPath() {
  return nativeWatchPath;
}

let nativePort = null;
let nativeWatchPath = "";

export function disconnectNativePort() {
  try {
    nativePort?.disconnect();
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    // ignore
  }
  nativePort = null;
}

export function connectNativeHost({ path = "" } = {}) {
  if (!chrome.runtime.connectNative) {
    throw new Error("Native Messaging not available.");
  }
  disconnectNativePort();
  nativePort = chrome.runtime.connectNative(NATIVE_HOST_NAME);
  nativePort.onMessage.addListener((msg) => {
    handleNativeCsvMessage(msg).catch(async (err) => {
      await deps.saveCsvSourceSettings({
        lastStatus: `Native message error: ${String(err?.message || err)}`
      }).catch(() => {});
    });
  });
  nativePort.onDisconnect.addListener(() => {
    const err = chrome.runtime.lastError?.message || "disconnected";
    nativePort = null;
    deps.saveCsvSourceSettings({ lastStatus: `Native host: ${err}` }).catch(() => {});
  });
  if (path) {
    nativeWatchPath = path;
    nativePort.postMessage({ type: "watch", path });
  } else {
    nativePort.postMessage({ type: "ping" });
  }
  return nativePort;
}

async function handleNativeCsvMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  const type = String(msg.type || "");
  if (type === "csv_update" && msg.text) {
    await deps.ingestCsvText({
      text: msg.text,
      fileName: msg.fileName || "jobs_native.csv",
      source: "native",
      autoStart: false,
      force: false
    });
    return;
  }
  if (type === "file" || type === "job_docs" || type === "job_folders") {
    return;
  }
  if (type === "status" || type === "pong") {
    await deps.saveCsvSourceSettings({
      lastStatus: msg.watching
        ? `Native watching ${msg.watching}`
        : msg.error
          ? `Native: ${msg.error}`
          : "Native host connected"
    });
    return;
  }
  if (type === "error") {
    await deps.saveCsvSourceSettings({ lastStatus: `Native: ${msg.error || "error"}` });
  }
}
