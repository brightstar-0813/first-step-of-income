"""Job capture: the built-in engine (``capture/`` in this repo, one run per track) or an external
Node capture project; list, run on request or on schedule, per-track settings, results.

agent.toml::

    [[capture]]
    name = "sf"
    track = "sf"                    # built-in engine track: sf | fs | de | ai
    # home = 'D:\\fsoi\\capture\\sf'  default: %LOCALAPPDATA%\\FirstStepOfIncome\\capture\\<track>
    # schedule = ["05:00", "17:00"] local time; the dashboard can change it (settings.json)

    [[capture]]                     # external project (dir mode), unchanged
    name = "legacy"
    dir = 'C:\\some-job-capture'
    # cmd = ["node", "src\\capture.js"], csv = 'download\\jobs_latest.csv'

Track settings live in ``<home>/settings.json`` on this device only (never on the hub): sources,
queries, titles, Dice mode, schedule and the output: CSV only (default), or CSV plus a Google Sheet tab
(``syncJobsSheet``) that is appended to or replaced (``sheetMode``). Sheet addresses are only ever reported as set / not set. Log tails are masked (emails,
tokens, long digit runs) before they leave the device.
"""
from __future__ import annotations

import asyncio
import base64
import csv
import json
import os
import re
import sys
import time
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

ENGINE_DIR = Path(__file__).resolve().parent.parent.parent / "capture"
TRACKS = ("sf", "fs", "de", "ai")

MASKS = [(re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+"), "<email>"),
         (re.compile(r"https://script\.google\.com/\S+"), "<sheet-url>"),
         (re.compile(r"https://docs\.google\.com/\S+"), "<sheet-url>"),
         (re.compile(r"(?i)(token|key|secret|password|authorization)([\"'=: ]+)\S+"), r"\1\2<hidden>"),
         (re.compile(r"https://hooks\.slack\.com/\S+"), "<webhook>"),
         (re.compile(r"\b\d{9,}\b"), "<num>")]

# settings.json keys the dashboard may write; anything else is refused.
URL_KEYS = ("jobsSheetUrl", "jobsSheetWebappUrl", "bidTrackingSheetUrl", "slackWebhookUrl")
SLACK_RE = re.compile(r"https://hooks\.slack\.com/services/[\w/+-]+")
STR_KEYS = ("jobsSheetName", "diceMode", "sheetMode")
SHEET_MODES = ("append", "replace")
BOOL_KEYS = ("syncJobsSheet", "excludeBidTrackingSheet")
LIST_KEYS = ("searchQueries", "roleTitles")
NUM_KEYS = {"recentDays": (1, 60), "maxPages": (1, 50)}
MAX_DOWNLOAD = 10_000_000               # bytes; base64 of it still fits in one 16 MB hub message
TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


def mask(text: str) -> str:
    for rx, rep in MASKS:
        text = rx.sub(rep, text)
    return text


def default_home(track: str) -> Path:
    if sys.platform == "win32":
        base = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
        return base / "FirstStepOfIncome" / "capture" / track
    base = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")
    return base / "fsoi" / "capture" / track


@dataclass
class CaptureProject:
    name: str
    dir: str = ""
    track: str = ""
    home: str = ""
    cmd: list[str] = field(default_factory=lambda: ["node", "src\\capture.js"])
    csv: str = "download\\jobs_latest.csv"
    timeout: float = 3600
    schedule: list[str] = field(default_factory=list)
    last: dict = field(default_factory=dict)

    def __post_init__(self):
        if self.track:
            if self.track not in TRACKS:
                raise ValueError(f"capture {self.name!r}: unknown track {self.track!r}")
            self.dir = self.dir or str(ENGINE_DIR)
            self.home = self.home or str(default_home(self.track))
            self.cmd = ["node", "src/capture.js", "--track", self.track]
            self.last = self.last or self.engine_last()

    @property
    def builtin(self) -> bool:
        return bool(self.track)

    @property
    def csv_path(self) -> Path:
        if self.builtin:
            return Path(self.home) / "download" / "jobs_latest.csv"
        return Path(self.dir) / self.csv

    @property
    def settings_path(self) -> Path:
        return Path(self.home) / "settings.json"

    def env(self) -> dict:
        env = dict(os.environ)
        if self.builtin:
            env["FSOI_CAPTURE_HOME"] = self.home
            env["FSOI_TRACK"] = self.track
        return env

    def read_settings(self) -> dict:
        if not self.builtin:
            return {}
        try:
            data = json.loads(self.settings_path.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
        except (OSError, ValueError):
            return {}

    def write_settings(self, data: dict) -> None:
        p = self.settings_path
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data, indent=1), encoding="utf-8")
        tmp.replace(p)

    def times(self) -> list[str]:
        s = self.read_settings().get("schedule")
        return [t for t in (s if isinstance(s, list) else self.schedule) if isinstance(t, str) and TIME_RE.match(t)]

    def rows(self) -> dict:
        p = self.csv_path
        try:
            with p.open(encoding="utf-8-sig", newline="") as fh:
                n = sum(1 for _ in csv.reader(fh)) - 1
            return {"rows": max(n, 0), "csv_mtime": round(p.stat().st_mtime, 1)}
        except FileNotFoundError:
            return {"rows": None, "csv_mtime": None}

    def health(self) -> list[dict]:
        """Per-source result of the last run, from the engine's store.json."""
        if not self.builtin:
            return []
        try:
            store = json.loads((Path(self.home) / "download" / "store.json").read_text(encoding="utf-8"))
            meta = json.loads(store.get("meta", {}).get("last_source_health") or "{}")
        except (OSError, ValueError, AttributeError):
            return []
        return [{"source": str(h.get("source", "")), "jobs": int(h.get("jobs") or 0),
                 "status": str(h.get("status", "")), "note": mask(str(h.get("note") or ""))[:160]}
                for h in meta.get("sources", []) if isinstance(h, dict)]

    def engine_last(self) -> dict:
        """The last run as the engine recorded it (the agent's own memory is empty after a restart)."""
        try:
            run = json.loads((Path(self.home) / "download" / "store.json").read_text(encoding="utf-8"))["runs"][-1]
            ts = [datetime.fromisoformat(run[k].replace("Z", "+00:00")).timestamp() if run.get(k) else None
                  for k in ("started_at", "finished_at")]
        except (OSError, ValueError, KeyError, IndexError, TypeError, AttributeError):
            return {}
        if ts[0] is None:
            return {}
        out = {"started": round(ts[0], 1), "exit": "interrupted" if ts[1] is None else 1 if run.get("error") else 0}
        return {**out, "ended": round(ts[1], 1)} if ts[1] else out

    def summary(self) -> dict:
        s = self.read_settings()
        return {"sheet": bool(s.get("syncJobsSheet")), "sheet_mode": s.get("sheetMode") or "append",
                "schedule": self.times()}


def clean_settings(current: dict, patch: dict) -> dict:
    """Merge a dashboard patch into settings.json. URL keys: omitted = keep, "" = clear."""
    out = dict(current)
    for k, v in patch.items():
        if k in URL_KEYS:
            v = str(v or "").strip()
            if v and not v.startswith("https://"):
                raise ValueError(f"{k} must be an https:// address")
            if v and k == "slackWebhookUrl" and not SLACK_RE.fullmatch(v):
                raise ValueError("the Slack webhook must be a https://hooks.slack.com/services/ address")
            if v:
                out[k] = v
            else:
                out.pop(k, None)
        elif k in BOOL_KEYS:
            out[k] = bool(v)
        elif k in STR_KEYS:
            v = str(v or "").strip()[:120]
            if k == "diceMode" and v not in ("browser", "api"):
                raise ValueError("diceMode must be browser or api")
            if k == "sheetMode" and v not in SHEET_MODES:
                raise ValueError("sheetMode must be append or replace")
            if v:
                out[k] = v
            else:
                out.pop(k, None)
        elif k in LIST_KEYS:
            items = [str(x).strip()[:120] for x in (v or []) if str(x).strip()][:60]
            if items:
                out[k] = items
            else:
                out.pop(k, None)
        elif k in NUM_KEYS:
            lo, hi = NUM_KEYS[k]
            out[k] = max(lo, min(hi, int(v)))
        elif k == "sources":
            if not isinstance(v, dict):
                raise ValueError("sources must be an object")
            src = dict(out.get("sources") or {})
            for sid, on in v.items():
                if re.fullmatch(r"[a-z0-9]{2,30}", str(sid)):
                    src[str(sid)] = bool(on)
            out["sources"] = src
        elif k == "schedule":
            times = sorted({str(t) for t in (v or []) if TIME_RE.match(str(t))})
            out["schedule"] = times[:12]
        else:
            raise ValueError(f"unknown setting {k!r}")
    if out.get("syncJobsSheet") and not out.get("jobsSheetWebappUrl"):
        raise ValueError("set the Apps Script web-app URL before turning sheet writing on")
    if out.get("syncJobsSheet") and not re.search(r"/spreadsheets/d/[\w-]+", out.get("jobsSheetUrl") or ""):
        raise ValueError("set the Google Sheet URL (…/spreadsheets/d/…) before turning sheet writing on")
    return out


class CaptureManager:
    FIELDS = ("name", "dir", "track", "home", "cmd", "csv", "timeout", "schedule")

    def __init__(self, items: list[dict] | None):
        self.projects: dict[str, CaptureProject] = {}
        for it in items or []:
            if it.get("name") and (it.get("dir") or it.get("track")):
                self.projects[it["name"]] = CaptureProject(**{k: v for k, v in it.items() if k in self.FIELDS})
        self.running: dict[str, asyncio.Task] = {}
        self._fired: dict[str, str] = {}

    def list(self) -> list[dict]:
        out = []
        for p in self.projects.values():
            out.append({"name": p.name, "track": p.track or None, "exists": Path(p.dir).is_dir(),
                        "running": self.is_running(p.name), **p.rows(), **p.summary(),
                        **{k: v for k, v in p.last.items() if k != "tail"}, "health": p.health(),
                        "tail": p.last.get("tail", "")})
        return out

    def csv_for_bot(self, name: str) -> str:
        """The jobs CSV of a capture, for the bot to load. By name only: the hub never sends a path."""
        p = self._get(name)
        if self.is_running(name):
            raise PermissionError(f"capture {name} is running: load its jobs when it is done")
        if not p.rows()["rows"]:
            raise FileNotFoundError(f"capture {name} has no jobs yet: run it first")
        return str(p.csv_path.resolve())

    def download(self, name: str) -> dict:
        """The jobs CSV of a capture as it is on disk, for the browser of whoever is at the dashboard."""
        path = Path(self.csv_for_bot(name))
        if path.stat().st_size > MAX_DOWNLOAD:
            raise ValueError(f"the CSV of {name} is over {MAX_DOWNLOAD // 1_000_000} MB: too large to download here")
        day = datetime.fromtimestamp(path.stat().st_mtime).strftime("%Y-%m-%d_%H%M")
        safe = re.sub(r"[^\w-]+", "_", name)
        return {"filename": f"{safe}_jobs_{day}.csv", "data": base64.b64encode(path.read_bytes()).decode("ascii")}

    def is_running(self, name: str) -> bool:
        t = self.running.get(name)
        return t is not None and not t.done()

    def _get(self, name: str) -> CaptureProject:
        p = self.projects.get(name)
        if p is None:
            raise KeyError(f"unknown capture {name!r}")
        return p

    def run(self, name: str, reason: str = "user") -> dict:
        p = self._get(name)
        if not Path(p.dir).is_dir():
            raise FileNotFoundError(p.dir)
        if p.builtin and not (Path(p.dir) / "node_modules").is_dir():
            raise FileNotFoundError("capture engine not installed (run: python -m fsoi setup)")
        if self.is_running(name):
            return {"name": name, "started": False, "reason": "already running"}
        self.running[name] = asyncio.create_task(self._run(p, reason))
        return {"name": name, "started": True}

    def tick(self, now: datetime | None = None) -> list[str]:
        """Start the captures whose schedule time is now (called about once a minute)."""
        now = now or datetime.now()
        hm, day = now.strftime("%H:%M"), now.strftime("%Y-%m-%d")
        started = []
        for p in self.projects.values():
            if hm in p.times() and self._fired.get(p.name) != f"{day} {hm}":
                self._fired[p.name] = f"{day} {hm}"
                try:
                    if self.run(p.name, reason="schedule").get("started"):
                        started.append(p.name)
                except (FileNotFoundError, KeyError):
                    pass
        return started

    async def info(self, name: str) -> dict:
        """Effective settings of a built-in track (sheet addresses as set / not set only)."""
        p = self._get(name)
        if not p.builtin:
            return {"name": name, "builtin": False}
        proc = await asyncio.create_subprocess_exec("node", "src/info.js", "--track", p.track, cwd=p.dir,
                                                    env=p.env(), stdout=asyncio.subprocess.PIPE,
                                                    stderr=asyncio.subprocess.PIPE)
        out, err = await asyncio.wait_for(proc.communicate(), 60)
        if proc.returncode != 0:
            raise RuntimeError(mask(err.decode("utf-8", "replace"))[-400:])
        data = json.loads(out.decode("utf-8"))
        data.pop("home", None)
        data.pop("csv", None)
        return {"name": name, "builtin": True, "schedule": p.times(), **data}

    async def set_settings(self, name: str, patch: dict) -> dict:
        p = self._get(name)
        if not p.builtin:
            raise ValueError("settings apply to built-in tracks only")
        if self.is_running(name):
            raise PermissionError(f"capture {name} is running")
        p.write_settings(clean_settings(p.read_settings(), patch or {}))
        return await self.info(name)

    async def _run(self, p: CaptureProject, reason: str) -> None:
        start = time.time()
        p.last = {"started": round(start, 1), "exit": None, "reason": reason}
        if p.builtin:
            Path(p.home).mkdir(parents=True, exist_ok=True)
        try:
            proc = await asyncio.create_subprocess_exec(*p.cmd, cwd=p.dir, env=p.env(),
                                                        stdout=asyncio.subprocess.PIPE,
                                                        stderr=asyncio.subprocess.STDOUT)
        except OSError as e:
            p.last = {"started": round(start, 1), "ended": round(time.time(), 1), "exit": "error",
                      "reason": reason, "tail": mask(str(e))[:400]}
            return
        try:
            out, _ = await asyncio.wait_for(proc.communicate(), p.timeout)
            code = proc.returncode
        except asyncio.TimeoutError:
            proc.kill()
            out, code = b"", "timeout"
        text = out.decode("utf-8", "replace")
        p.last = {"started": round(start, 1), "ended": round(time.time(), 1), "exit": code, "reason": reason,
                  "tail": mask("\n".join(text.strip().splitlines()[-15:]))[-2000:]}
