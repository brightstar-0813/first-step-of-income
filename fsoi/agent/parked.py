"""Jobs taken out of the bot's queue for now, so that they never stop the batch (the user's wish, 2026-12-27).

``question``: a fact about the person is missing. The questions of all such jobs stand on one card; once they are answered,
the job goes back into the queue, also when new agent code can answer them itself. ``gap``: the agent cannot handle this form yet; it goes back with new agent code.
``sent``: the form was complete and its tab is closed, so it may have been sent; it goes back only when the user says it was not.
Kept in ``<home>/parked.json``: labels and choices only, never a value.
"""
from __future__ import annotations

import json
import os
import time
from pathlib import Path

from .answers import norm


class Parked:
    def __init__(self, home: Path, clock=time.time):
        self.file, self.clock = Path(home) / "parked.json", clock
        try:
            self.data: dict[str, list[dict]] = json.loads(self.file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            self.data = {}

    def _save(self) -> None:
        tmp = self.file.with_suffix(f".{os.getpid()}.tmp")
        tmp.write_text(json.dumps(self.data, indent=1), encoding="utf-8")
        os.replace(tmp, self.file)

    def of(self, person: str, why: str | None = None) -> list[dict]:
        return [r for r in self.data.get(person, []) if why in (None, r["why"])]

    def add(self, person: str, job: dict, why: str, *, fields: list[dict] | None = None, detail: str = "", ver: str = "", since: float = 0) -> None:
        row = {"row": int(job["csvRow"]), "link": job.get("link", ""), "company": job.get("company", ""), "title": str(job.get("title", ""))[:120],
               "why": why, "fields": fields or [], "detail": detail[:500], "ver": ver, "at": self.clock()}
        if since:
            row["since"] = since
        self.data[person] = [r for r in self.data.get(person, []) if r["link"] != row["link"]] + [row]
        self._save()

    def note(self, person: str, link: str, **what) -> None:
        for r in self.data.get(person, []):
            if r["link"] == link:
                r.update(what)
        self._save()

    def drop(self, person: str, rec: dict) -> None:
        self.data[person] = [r for r in self.data.get(person, []) if r["link"] != rec["link"]]
        self._save()

    def questions(self, person: str, known=()) -> list[dict]:
        """Every open question once, whatever the number of jobs that ask it."""
        out: dict[str, dict] = {}
        for r in self.of(person, "question"):
            for f in r["fields"]:
                q = norm(f["label"])
                if q in known:
                    continue
                have = out.setdefault(q, {**f, "options": list(f.get("options") or [])})
                have["options"] += [o for o in f.get("options") or [] if o not in have["options"]]
        return list(out.values())

    def ready(self, person: str, known, ver: str, learned=None) -> list[dict]:
        """``learned(record, field)``: this version of the agent has an answer. It counts once per version: a job that still
        does not work out is parked again with the new version and then stays."""
        def answered(r: dict, f: dict) -> bool:
            return norm(f["label"]) in known or norm(f"{r['company']} {f['label']}") in known or bool(learned and r["ver"] != ver and learned(r, f))
        return [r for r in self.of(person) if (all(answered(r, f) for f in r["fields"]) if r["why"] == "question"
                                                else bool(r.get("back")) if r["why"] == "sent" else r["ver"] != ver)]
