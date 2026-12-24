/**
 * Resume / cover-letter HTML → PDF through a reused background tab + chrome.debugger
 * (Page.printToPDF). Split out of background.js; the SW wires status + batch state
 * with configurePdfRender().
 */
import { applyNoWordSplit } from "./pdf-word-split.js";
import { waitForTabComplete, withTimeout } from "./sw-async.js";

const deps = {
  isRunning: () => false,
  setStatus: async () => {}
};

/** @param {{ isRunning?: () => boolean, setStatus?: (s: string) => Promise<void> }} next */
export function configurePdfRender(next = {}) {
  if (typeof next.isRunning === "function") deps.isRunning = next.isRunning;
  if (typeof next.setStatus === "function") deps.setStatus = next.setStatus;
}

function debuggerAttach(debuggee) {
  return new Promise((resolve, reject) => {
    chrome.debugger.attach(debuggee, "1.3", () => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve();
    });
  });
}

function debuggerDetach(debuggee) {
  return new Promise((resolve) => {
    chrome.debugger.detach(debuggee, () => resolve());
  });
}

function debuggerCommand(debuggee, method, params = {}) {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand(debuggee, method, params, (result) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(result);
    });
  });
}

/** Reused blank tab + debugger for Manual Bid / batch PDF (avoids create/attach every job). */
let pdfRenderTabId = null;
let pdfRenderAttached = false;
let pdfRenderIdleTimer = null;

export function cancelPdfRenderIdleCleanup() {
  if (pdfRenderIdleTimer) {
    clearTimeout(pdfRenderIdleTimer);
    pdfRenderIdleTimer = null;
  }
}

export function schedulePdfRenderIdleCleanup(delayMs = 45000) {
  cancelPdfRenderIdleCleanup();
  pdfRenderIdleTimer = setTimeout(() => {
    pdfRenderIdleTimer = null;
    if (deps.isRunning()) return;
    discardPdfRenderSession().catch(() => {});
  }, delayMs);
}

export async function discardPdfRenderSession() {
  cancelPdfRenderIdleCleanup();
  const tabId = pdfRenderTabId;
  const wasAttached = pdfRenderAttached;
  pdfRenderTabId = null;
  pdfRenderAttached = false;
  if (typeof tabId === "number" && wasAttached) {
    await debuggerDetach({ tabId }).catch(() => {});
  }
  if (typeof tabId === "number") {
    try {
      await chrome.tabs.remove(tabId);
    } catch (err) {
      globalThis.__bbSwallow?.(err);
      // tab may already be closed
    }
  }
}

async function ensurePdfRenderTab() {
  cancelPdfRenderIdleCleanup();
  if (typeof pdfRenderTabId === "number") {
    try {
      const tab = await chrome.tabs.get(pdfRenderTabId);
      if (tab?.id) return pdfRenderTabId;
    } catch {
      pdfRenderTabId = null;
      pdfRenderAttached = false;
    }
  }

  // Never active — focusing this tab flashes the resume HTML and steals focus
  // from ChatGPT / the side panel during Export PDF and batch runs.
  const tab = await chrome.tabs.create({ url: "about:blank", active: false });
  if (!tab.id) throw new Error("Failed to create render tab.");
  pdfRenderTabId = tab.id;
  pdfRenderAttached = false;
  await withTimeout(
    waitForTabComplete(tab.id, 10000),
    12000,
    "Timed out opening blank render tab."
  );
  return pdfRenderTabId;
}

async function restoreTabFocus(tabId) {
  if (typeof tabId !== "number") return;
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab?.id) await chrome.tabs.update(tab.id, { active: true });
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* previous tab may be gone */
  }
}

async function blankPdfRenderDocument(debuggee) {
  try {
    const frameTree = await debuggerCommand(debuggee, "Page.getFrameTree");
    const frameId = frameTree?.frameTree?.frame?.id;
    if (!frameId) return;
    await debuggerCommand(debuggee, "Page.setDocumentContent", {
      frameId,
      html: "<!doctype html><title>Brightstar PDF render</title><body></body>"
    });
  } catch (err) {
    globalThis.__bbSwallow?.(err);
    /* best-effort — tab may still be reused next call */
  }
}

async function ensurePdfDebuggerAttached(tabId) {
  const debuggee = { tabId };
  if (pdfRenderAttached && pdfRenderTabId === tabId) {
    try {
      await debuggerCommand(debuggee, "Page.enable");
      return debuggee;
    } catch {
      pdfRenderAttached = false;
    }
  }

  try {
    await withTimeout(
      debuggerAttach(debuggee),
      15000,
      "PDF debugger attach timed out. Click Allow on Chrome's debugger permission prompt, then retry."
    );
  } catch (err) {
    const msg = String(err?.message || err);
    if (/already attached/i.test(msg)) {
      await debuggerDetach(debuggee).catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 250));
      await withTimeout(
        debuggerAttach(debuggee),
        15000,
        "PDF debugger attach timed out. Click Allow on Chrome's debugger permission prompt, then retry."
      );
    } else {
      throw err;
    }
  }
  pdfRenderAttached = true;
  await debuggerCommand(debuggee, "Page.enable");
  // Label the reused tab so staff can tell it apart from a stuck blank page.
  await debuggerCommand(debuggee, "Runtime.evaluate", {
    expression: "document.title = 'Brightstar PDF render'"
  }).catch(() => {});
  return debuggee;
}

/**
 * Render HTML → PDF via a reused background tab + debugger.
 * Times out if Chrome's "Allow debugger" prompt is ignored.
 * Never focuses the render tab — Export PDF / batch must not flash the resume.
 */
async function htmlToPdfBase64Once(html) {
  const printParams = {
    printBackground: true,
    paperWidth: 8.27,
    paperHeight: 11.69,
    marginTop: 0.4,
    marginBottom: 0.4,
    marginLeft: 0.35,
    marginRight: 0.35,
    preferCSSPageSize: true
  };

  try {
    const tabId = await ensurePdfRenderTab();
    const debuggee = await ensurePdfDebuggerAttached(tabId);

    let loaded = false;
    let usedSetContent = false;
    try {
      const frameTree = await debuggerCommand(debuggee, "Page.getFrameTree");
      const frameId = frameTree?.frameTree?.frame?.id;
      if (frameId) {
        await debuggerCommand(debuggee, "Page.setDocumentContent", {
          frameId,
          html: String(html || "")
        });
        loaded = true;
        usedSetContent = true;
      }
    } catch {
      loaded = false;
    }

    if (!loaded) {
      // Fallback for environments where setDocumentContent is blocked.
      await deps.setStatus("PDF fallback: loading HTML via data URL…");
      await chrome.tabs.update(tabId, {
        url: `data:text/html;charset=utf-8,${encodeURIComponent(String(html || ""))}`,
        active: false
      });
      await withTimeout(
        waitForTabComplete(tabId, 15000),
        18000,
        "Timed out loading resume HTML for PDF."
      );
    }

    // setDocumentContent is synchronous enough — short settle; data-URL nav needs a bit more.
    await new Promise((resolve) => setTimeout(resolve, usedSetContent ? 120 : 350));
    await deps.setStatus("Printing PDF…");
    const result = await withTimeout(
      debuggerCommand(debuggee, "Page.printToPDF", printParams),
      45000,
      "Page.printToPDF timed out."
    );
    if (!result?.data) throw new Error("PDF generation returned empty data.");
    // Clear HTML so a leftover render tab does not look like an opened resume.
    await blankPdfRenderDocument(debuggee);
    // Keep tab + debugger attached for the next resume/cover PDF in this session.
    return result.data;
  } catch (err) {
    await discardPdfRenderSession();
    throw err;
  }
}

/** Render HTML → PDF, retrying transient debugger/attach failures automatically. */
export async function htmlToPdfBase64(html, { attempts = 3 } = {}) {
  let prevTabId = null;
  try {
    const [prev] = await chrome.tabs.query({ active: true, currentWindow: true });
    prevTabId = prev?.id ?? null;
  } catch {
    prevTabId = null;
  }

  let lastErr = null;
  try {
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        await deps.setStatus(
          attempt === 1
            ? "Generating PDF… (click Allow if Chrome asks about debugging)"
            : `Generating PDF… retry ${attempt}/${attempts}`
        );
        return await htmlToPdfBase64Once(applyNoWordSplit(html));
      } catch (err) {
        lastErr = err;
        const msg = String(err?.message || err);
        // A debuggee already attached (DevTools open, or a previous run left it
        // attached) is the common transient case — back off and try again.
        if (attempt < attempts) {
          await deps.setStatus(`PDF attempt ${attempt} failed (${msg}). Retrying…`);
          await new Promise((resolve) => setTimeout(resolve, 800 * attempt));
        }
      }
    }
  } finally {
    // Debugger Allow often focuses the render tab — put the user back where they were.
    await restoreTabFocus(prevTabId);
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr || "PDF generation failed."));
}
