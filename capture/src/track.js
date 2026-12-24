/**
 * Picks the capture track (ai | de | fs | sf) and its home folder.
 *
 * Track: `--track <id>` on the command line, else env FSOI_TRACK, else "sf".
 * Home:  env FSOI_CAPTURE_HOME, else
 *        Windows  %LOCALAPPDATA%\FirstStepOfIncome\capture\<track>
 *        Linux    ~/.local/share/fsoi/capture/<track>
 * The home holds outputs, store.json, login cookies, .env and settings.json —
 * nothing user-specific lives in the repo.
 */
import fs from "fs";
import os from "os";
import path from "path";
import ai from "../tracks/ai.js";
import de from "../tracks/de.js";
import fsTrack from "../tracks/fs.js";
import sf from "../tracks/sf.js";

export const TRACKS = { ai, de, fs: fsTrack, sf };

function argTrack(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--track" && argv[i + 1]) return argv[i + 1];
    if (a.startsWith("--track=")) return a.slice(8);
  }
  return "";
}

export function resolveTrackId(argv = process.argv, env = process.env) {
  const id = String(argTrack(argv) || env.FSOI_TRACK || "sf").trim().toLowerCase();
  if (!TRACKS[id]) {
    throw new Error(`unknown capture track "${id}" (use one of: ${Object.keys(TRACKS).join(", ")})`);
  }
  return id;
}

export function defaultHome(trackId, env = process.env) {
  if (env.FSOI_CAPTURE_HOME) return path.resolve(env.FSOI_CAPTURE_HOME);
  if (process.platform === "win32") {
    const base = env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return path.join(base, "FirstStepOfIncome", "capture", trackId);
  }
  const base = env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  return path.join(base, "fsoi", "capture", trackId);
}

/** settings.json written by the FSOI agent / dashboard. Missing or broken → {}. */
export function readSettings(home) {
  try {
    const raw = fs.readFileSync(path.join(home, "settings.json"), "utf8");
    const s = JSON.parse(raw);
    return s && typeof s === "object" && !Array.isArray(s) ? s : {};
  } catch {
    return {};
  }
}

export const trackId = resolveTrackId();
export const track = TRACKS[trackId];
export const home = defaultHome(trackId);
fs.mkdirSync(home, { recursive: true });
export const settings = readSettings(home);
