"""Operator lock: one controller (agent, Claude Code session, human via hub) per bot person.

File based so non-Python controllers (Claude Code skills, PowerShell) can honour it too:
``<lock_dir>/<person>.lock`` holds JSON {owner, since, expires}. Stale locks expire.
"""
from __future__ import annotations

import json
import os
import re
import time
from pathlib import Path


class LockHeld(RuntimeError):
    pass


_SAFE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,80}$")


class OperatorLocks:
    def __init__(self, lock_dir: Path, *, clock=time.time):
        self.dir = Path(lock_dir)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.clock = clock

    def _path(self, person: str) -> Path:
        if not _SAFE.match(person):
            raise ValueError(f"bad person id {person!r}")
        return self.dir / f"{person}.lock"

    def holder(self, person: str) -> dict | None:
        p = self._path(person)
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
        except (FileNotFoundError, ValueError):
            return None
        if data.get("expires", 0) <= self.clock():
            return None
        return data

    def acquire(self, person: str, owner: str, ttl: float = 300) -> dict:
        cur = self.holder(person)
        if cur and cur.get("owner") != owner:
            raise LockHeld(f"{person} is controlled by {cur.get('owner')}")
        now = self.clock()
        data = {"owner": owner, "since": cur["since"] if cur else now, "expires": now + ttl}
        p = self._path(person)
        tmp = p.with_suffix(f".{os.getpid()}.tmp")
        tmp.write_text(json.dumps(data), encoding="utf-8")
        if cur is None:
            # create-if-absent so two controllers can't both win; replace a stale file
            try:
                fd = os.open(p, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                os.close(fd)
            except FileExistsError:
                raced = self.holder(person)
                if raced and raced.get("owner") != owner:
                    tmp.unlink(missing_ok=True)
                    raise LockHeld(f"{person} is controlled by {raced.get('owner')}") from None
        os.replace(tmp, p)
        return data

    def release(self, person: str, owner: str) -> bool:
        cur = self.holder(person)
        if cur and cur.get("owner") != owner:
            return False
        self._path(person).unlink(missing_ok=True)
        return True

    def all(self) -> list[dict]:
        out = []
        for f in sorted(self.dir.glob("*.lock")):
            h = self.holder(f.stem)
            if h:
                out.append({"person": f.stem, **h})
        return out
