"""Capture bots (the Node ``*-job-capture`` projects): list, run on request, report results.

agent.toml::

    [[capture]]
    name = "sf"
    dir = 'C:\\brightstar-sf-job-capture'
    # cmd = ["node", "src\\capture.js"]       (default)
    # csv = 'download\\jobs_latest.csv'        (default)

One run at a time per project; output is the project's own CSV. Log tails are masked (emails,
tokens, long digit runs) before they leave the device.
"""
from __future__ import annotations

import asyncio
import csv
import re
import time
from dataclasses import dataclass, field
from pathlib import Path

MASKS = [(re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+"), "<email>"),
         (re.compile(r"(?i)(token|key|secret|password|authorization)([\"'=: ]+)\S+"), r"\1\2<hidden>"),
         (re.compile(r"https://hooks\.slack\.com/\S+"), "<webhook>"),
         (re.compile(r"\b\d{9,}\b"), "<num>")]


def mask(text: str) -> str:
    for rx, rep in MASKS:
        text = rx.sub(rep, text)
    return text


@dataclass
class CaptureProject:
    name: str
    dir: str
    cmd: list[str] = field(default_factory=lambda: ["node", "src\\capture.js"])
    csv: str = "download\\jobs_latest.csv"
    timeout: float = 3600
    last: dict = field(default_factory=dict)

    @property
    def csv_path(self) -> Path:
        return Path(self.dir) / self.csv

    def rows(self) -> dict:
        p = self.csv_path
        try:
            with p.open(encoding="utf-8-sig", newline="") as fh:
                n = sum(1 for _ in csv.reader(fh)) - 1
            return {"rows": max(n, 0), "csv_mtime": round(p.stat().st_mtime, 1)}
        except FileNotFoundError:
            return {"rows": None, "csv_mtime": None}


class CaptureManager:
    def __init__(self, items: list[dict] | None):
        self.projects: dict[str, CaptureProject] = {}
        for it in items or []:
            if it.get("name") and it.get("dir"):
                self.projects[it["name"]] = CaptureProject(**{k: v for k, v in it.items()
                                                              if k in ("name", "dir", "cmd", "csv", "timeout")})
        self.running: dict[str, asyncio.Task] = {}

    def list(self) -> list[dict]:
        out = []
        for p in self.projects.values():
            out.append({"name": p.name, "exists": Path(p.dir).is_dir(), "running": self.is_running(p.name),
                        **p.rows(), **{k: v for k, v in p.last.items() if k != "tail"}, "tail": p.last.get("tail", "")})
        return out

    def is_running(self, name: str) -> bool:
        t = self.running.get(name)
        return t is not None and not t.done()

    def run(self, name: str) -> dict:
        p = self.projects.get(name)
        if p is None:
            raise KeyError(f"unknown capture {name!r}")
        if not Path(p.dir).is_dir():
            raise FileNotFoundError(p.dir)
        if self.is_running(name):
            return {"name": name, "started": False, "reason": "already running"}
        self.running[name] = asyncio.create_task(self._run(p))
        return {"name": name, "started": True}

    async def _run(self, p: CaptureProject) -> None:
        start = time.time()
        p.last = {"started": round(start, 1), "exit": None}
        proc = await asyncio.create_subprocess_exec(*p.cmd, cwd=p.dir, stdout=asyncio.subprocess.PIPE,
                                                    stderr=asyncio.subprocess.STDOUT)
        try:
            out, _ = await asyncio.wait_for(proc.communicate(), p.timeout)
            code = proc.returncode
        except asyncio.TimeoutError:
            proc.kill()
            out, code = b"", "timeout"
        text = out.decode("utf-8", "replace")
        p.last = {"started": round(start, 1), "ended": round(time.time(), 1), "exit": code,
                  "tail": mask("\n".join(text.strip().splitlines()[-15:]))[-2000:]}
