/**
 * Local API for one capture track + optional node-cron (CRON_SCHEDULE; empty = off,
 * the FSOI agent schedules captures itself).
 */

import express from "express";
import cron from "node-cron";
import fs from "fs";
import path from "path";
import { config } from "./config.js";
import { runCapture, isCaptureRunning } from "./capture.js";
import { ingestJobsPayload } from "./ingest.js";
import {
  getStatus,
  listJobs,
  syncCsv,
  closeStore,
  getMeta,
  setMeta,
} from "./store.js";

const app = express();
app.use(express.json({ limit: "8mb" }));

// Allow Chrome extension (any origin on localhost tooling)
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  next();
});

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, service: "fsoi-capture", track: config.trackId });
});

/** Search lists of the active track, used by the capture extension. */
app.get("/api/extension/track", (_req, res) => {
  res.json({
    ok: true,
    track: config.trackId,
    label: config.trackLabel,
    searchQueries: config.searchQueries || [],
    roleTitles: config.roleTitles || [],
    jobrightTitles: config.jobrightTitles || [],
  });
});

function parseJsonMeta(key) {
  const raw = getMeta(key);
  if (!raw) return null;
  try {
    return JSON.parse(String(raw));
  } catch {
    return null;
  }
}

app.get("/api/status", (_req, res) => {
  try {
    res.json({
      ...getStatus(),
      capturing: isCaptureRunning(),
      searchQ: config.searchQ,
      cronSchedule: config.cronSchedule,
      lastCsv: getMeta("last_csv_path"),
      captureDice: config.captureDice,
      captureJobright: config.captureJobright,
      captureBuiltin: config.captureBuiltin,
      captureGreenhouse: config.captureGreenhouse,
      captureLever: config.captureLever,
      captureAshby: config.captureAshby,
      captureRemotive: config.captureRemotive,
      captureJobicy: config.captureJobicy,
      captureRemoteok: config.captureRemoteok,
      captureWwr: config.captureWwr,
      captureHimalayas: config.captureHimalayas,
      captureJobgether: config.captureJobgether,
      captureArbeitnow: config.captureArbeitnow,
      captureThemuse: config.captureThemuse,
      captureWorkingnomads: config.captureWorkingnomads,
      captureJobspresso: config.captureJobspresso,
      captureSkipthedrive: config.captureSkipthedrive,
      captureArc: config.captureArc,
      captureRemoterocketship: config.captureRemoterocketship,
      captureNodesk: config.captureNodesk,
      captureDynamitejobs: config.captureDynamitejobs,
      captureJustremote: config.captureJustremote,
      captureUsajobs: config.captureUsajobs,
      captureAdzuna: config.captureAdzuna,
      captureGooglejobs: config.captureGooglejobs,
      captureZiprecruiter: config.captureZiprecruiter,
      captureMonster: config.captureMonster,
      captureIndeed: config.captureIndeed,
      indeedMode: config.indeedMode,
      captureSimplyhired: config.captureSimplyhired,
      captureCareerbuilder: config.captureCareerbuilder,
      sourceHealth: parseJsonMeta("last_source_health"),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get("/api/jobs", (req, res) => {
  try {
    const status = req.query.status ? String(req.query.status) : undefined;
    const source = req.query.source ? String(req.query.source) : undefined;
    const limit = req.query.limit ? Number(req.query.limit) : 50;
    res.json({ ok: true, jobs: listJobs({ status, source, limit }) });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/run", async (_req, res) => {
  if (isCaptureRunning()) {
    res.status(409).json({ ok: false, error: "Capture already in progress" });
    return;
  }
  // Respond immediately; run in background
  res.json({ ok: true, started: true });
  runCapture().catch((err) => console.error("[api/run]", err));
});

const EXTENSION_SOURCES = new Set([
  "jobright",
  "indeed",
  "ziprecruiter",
  "monster",
  "careerbuilder",
]);

function normalizeExtensionSources(raw) {
  return [
    ...new Set(
      (Array.isArray(raw) ? raw : [])
        .map((s) => String(s || "").toLowerCase().trim())
        .filter((s) => EXTENSION_SOURCES.has(s))
    ),
  ];
}

/**
 * Queue an extension capture (DOM boards and/or JobRight).
 * The extension polls GET /api/extension/poll about once a minute, or open
 * the popup and click Start after queuing.
 * Body: { sources?: ("indeed"|"ziprecruiter"|"monster"|"careerbuilder"|"jobright")[] }
 * LinkedIn is not captured.
 */
app.post("/api/extension/capture", (req, res) => {
  const sources = normalizeExtensionSources(
    Array.isArray(req.body?.sources) ? req.body.sources : ["jobright"]
  );
  if (!sources.length) {
    res.status(400).json({
      ok: false,
      error:
        "sources must include one of: indeed, ziprecruiter, monster, careerbuilder, jobright (LinkedIn is disabled)",
    });
    return;
  }
  setMeta(
    "extension_capture_request",
    JSON.stringify({ at: new Date().toISOString(), sources })
  );
  res.json({
    ok: true,
    queued: true,
    sources,
    hint: "Reload the extension if needed, open its popup and click Start (or wait ~1 min for the poll).",
  });
});

/** Extension consumes a queued capture request (one-shot). */
app.get("/api/extension/poll", (_req, res) => {
  const raw = getMeta("extension_capture_request");
  if (!raw) {
    res.json({ ok: true, run: false });
    return;
  }
  setMeta("extension_capture_request", "");
  try {
    const parsed = JSON.parse(String(raw));
    const sources = normalizeExtensionSources(parsed.sources || ["jobright"]);
    res.json({
      ok: true,
      run: true,
      sources: sources.length ? sources : ["jobright"],
      at: parsed.at || null,
    });
  } catch {
    res.json({ ok: true, run: true, sources: ["jobright"] });
  }
});

/** Last extension-oriented meta + allowed source ids. */
app.get("/api/extension/status", (_req, res) => {
  try {
    const raw = getMeta("extension_capture_request");
    let queued = null;
    if (raw) {
      try {
        queued = JSON.parse(String(raw));
      } catch {
        queued = { raw: String(raw) };
      }
    }
    res.json({
      ok: true,
      allowedSources: [...EXTENSION_SOURCES],
      queued,
      note: "Node API/Playwright capture is independent of the Chrome extension DOM path.",
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

/**
 * Extension ingest — jobs scraped from a logged-in Chrome session.
 * Body: { source?, jobs: [], trusted?, skipSlack?, excludeBidTracking? }
 * LinkedIn source is rejected.
 */
app.post("/api/ingest", async (req, res) => {
  try {
    const jobs = req.body?.jobs;
    if (!Array.isArray(jobs)) {
      res.status(400).json({ ok: false, error: "Body must include jobs: []" });
      return;
    }
    const source = String(req.body?.source || "jobright").toLowerCase();
    const result = await ingestJobsPayload(jobs, {
      source,
      trusted: !!req.body?.trusted,
      skipSlack: !!req.body?.skipSlack,
      excludeBidTracking:
        req.body?.excludeBidTracking === undefined
          ? undefined
          : !!req.body.excludeBidTracking,
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get("/api/export.csv", (req, res) => {
  try {
    const result = syncCsv();
    const source = String(req.query?.source || "").toLowerCase().trim();
    let file = result.latestPath || getMeta("last_csv_path");
    let filename = "jobs_latest.csv";
    if (source) {
      const part = result.bySource?.[source];
      if (!part?.path || !fs.existsSync(part.path)) {
        res.status(404).send(`No CSV for source "${source}" yet.`);
        return;
      }
      file = part.path;
      filename = path.basename(part.path);
    }
    if (!file || !fs.existsSync(file)) {
      res.status(404).send("No CSV yet. Run a capture first.");
      return;
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${filename}"`
    );
    fs.createReadStream(file).pipe(res);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

const server = app.listen(config.port, "127.0.0.1", () => {
  console.log(`[server] http://127.0.0.1:${config.port}`);
  console.log(`[server] track ${config.trackId}, cron "${config.cronSchedule || "off"}"`);
});

if (!config.cronSchedule) {
  console.log("[server] cron off (CRON_SCHEDULE empty)");
} else if (cron.validate(config.cronSchedule)) {
  cron.schedule(config.cronSchedule, () => {
    console.log("[cron] scheduled capture starting");
    runCapture().catch((err) => console.error("[cron]", err));
  });
} else {
  console.warn(`[server] invalid CRON_SCHEDULE: ${config.cronSchedule}`);
}

function shutdown() {
  console.log("[server] shutting down");
  server.close(() => {
    closeStore();
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
