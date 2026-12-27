"""How many applications went out without the user's help: the number the user wants above 99 %. Counted from the day this was added."""
from __future__ import annotations

import json
import time
from pathlib import Path


class Helped:
    def __init__(self, home: Path, clock=time.time):
        self.file, self.clock = Path(home) / "helped.json", clock
        try:
            self.data = json.loads(self.file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            self.data = {}

    def _of(self, person: str) -> dict:
        return self.data.setdefault(person, {"since": self.clock(), "last": None, "sent": 0, "jobs": []})

    def _save(self) -> None:
        self.file.write_text(json.dumps(self.data, indent=1), encoding="utf-8")

    def look(self, person: str, applied) -> None:
        """The bot's own count of the loaded list: only its growth counts, a new list starts lower."""
        me = self._of(person)
        if not isinstance(applied, int) or applied == me["last"]:
            return
        if me["last"] is not None and applied > me["last"]:
            me["sent"] += applied - me["last"]
        me["last"] = applied
        self._save()

    def by_user(self, person: str, *jobs) -> None:
        me = self._of(person)
        new = [j for j in dict.fromkeys(map(str, jobs)) if j not in me["jobs"]]
        if new:
            me["jobs"] = [*me["jobs"], *new][-2000:]
            self._save()

    def status(self, person: str) -> dict:
        me = self.data.get(person) or {}
        sent, helped = me.get("sent", 0), min(len(me.get("jobs") or []), me.get("sent", 0))
        return {"since": me.get("since"), "sent": sent, "helped": helped, "alone": round(100 * (sent - helped) / sent, 1) if sent else None}
