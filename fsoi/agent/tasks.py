"""Tasks for the user (Q<n> questions, CAPTCHA, needs-a-hand, M<n> mail cards).

Kept locally in ``<home>/tasks.json`` so the agent works without a hub; every change is also pushed
to the hub as a ``task`` message. Answers come back through the ``task.answer`` command.
Task text never contains contact data or passwords — only row, company, title, kind, labels, URL host.
"""
from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path
from typing import Callable

KINDS = {"question", "captcha", "handoff", "notice", "mail"}
OPEN = "open"
DONE = "done"


class TaskStore:
    def __init__(self, path: Path, *, on_change: Callable[[dict], None] | None = None, clock=time.time):
        self.path = Path(path)
        self.on_change = on_change
        self.clock = clock
        self._lock = threading.Lock()
        self._data = self._read()

    def _read(self) -> dict:
        try:
            d = json.loads(self.path.read_text(encoding="utf-8"))
            if isinstance(d, dict) and isinstance(d.get("tasks"), list):
                return d
        except (FileNotFoundError, ValueError):
            pass
        return {"next": 1, "next_mail": 1, "tasks": []}

    def _write(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(f".{os.getpid()}.tmp")
        tmp.write_text(json.dumps(self._data, indent=1), encoding="utf-8")
        os.replace(tmp, self.path)

    def _emit(self, t: dict) -> None:
        if self.on_change:
            try:
                self.on_change(dict(t))
            except Exception:
                pass

    def add(self, *, person: str, kind: str, title: str, detail: str = "", options: list[str] | None = None,
            target: str | None = None, key: str | None = None, row: int | None = None,
            fields: list[dict] | None = None) -> dict:
        """New open task. ``key`` dedupes: an open task with the same key is updated and returned instead.
        ``fields`` = the form questions still empty ({label, kind, options}); never a typed value. None = as before."""
        if kind not in KINDS:
            raise ValueError(f"bad task kind {kind!r}")
        with self._lock:
            if key:
                for t in self._data["tasks"]:
                    if t.get("key") == key and t["status"] == OPEN:
                        new = {"kind": kind, "title": title[:200], "detail": detail[:2000], "options": list(options or [])[:12],
                               "target": target or t.get("target"), "fields": list((t.get("fields") if fields is None else fields) or [])[:40]}
                        if all(t.get(k) == v for k, v in new.items()):
                            return dict(t)
                        t.update(new)
                        self._write()
                        changed = dict(t)
                        break
                else:
                    changed = None
                if changed:
                    self._emit(changed)
                    return changed
            if kind == "mail":
                tid = f"M{self._data['next_mail']}"
                self._data["next_mail"] += 1
            else:
                tid = f"Q{self._data['next']}"
                self._data["next"] += 1
            t = {"id": tid, "person": person, "kind": kind, "title": title[:200], "detail": detail[:2000],
                 "options": list(options or [])[:12], "target": target, "row": row, "key": key,
                 "fields": list(fields or [])[:40],
                 "status": OPEN, "answer": None, "created": round(self.clock(), 3), "closed": None}
            self._data["tasks"].append(t)
            self._data["tasks"] = self._data["tasks"][-500:]
            self._write()
        self._emit(t)
        return dict(t)

    def get(self, tid: str) -> dict | None:
        with self._lock:
            return next((dict(t) for t in self._data["tasks"] if t["id"] == tid), None)

    def answer(self, tid: str, answer: str) -> dict:
        return self._close(tid, answer=str(answer)[:2000])

    def close(self, tid: str, note: str = "") -> dict:
        return self._close(tid, answer=note or None)

    def _close(self, tid: str, *, answer: str | None) -> dict:
        with self._lock:
            t = next((t for t in self._data["tasks"] if t["id"] == tid), None)
            if t is None:
                raise KeyError(tid)
            if t["status"] == OPEN:
                t.update(status=DONE, answer=answer, closed=round(self.clock(), 3))
                self._write()
            out = dict(t)
        self._emit(out)
        return out

    def open(self, person: str | None = None, kind: str | None = None) -> list[dict]:
        with self._lock:
            return [dict(t) for t in self._data["tasks"] if t["status"] == OPEN
                    and (person is None or t["person"] == person) and (kind is None or t["kind"] == kind)]

    def all(self, limit: int = 100) -> list[dict]:
        with self._lock:
            return [dict(t) for t in self._data["tasks"][-limit:]][::-1]

    def has_open_target(self, target: str) -> bool:
        return any(t.get("target") == target and t["kind"] in ("captcha", "handoff", "question") for t in self.open())
