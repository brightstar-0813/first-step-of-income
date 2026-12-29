"""Bid log: every job of every enabled person and what became of it, in ``<home>/bids.sqlite``.

The bot's queue is replaced at each load, so its results are copied here on every poll (company, title, link and
status only: no form values, no job text). One line per person and job link. A job once applied stays applied: a
later load brings the same link back as pending or skipped.

    python -m fsoi.agent.bids import <backup.json> ...     # older queues, oldest first (chrome.storage exports)
"""
from __future__ import annotations

import json
import re
import sqlite3
import threading
import time
from datetime import datetime
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit

STATUSES = ("applied", "working", "waiting", "ready", "pending", "failed", "skipped", "closed", "removed")
OPEN = ("working", "waiting", "ready", "pending")          # no result yet: "removed" once the job has left the queue
PARKED = {"question": "Waits for your answer to a question in the form", "gap": "The agent cannot fill this form yet",
          "sent": "May have been sent: waits for a confirmation"}
SIZES = (25, 50, 100)
FIELDS = ("company", "title", "location", "source", "salary", "url", "row", "score", "status", "note")

SCHEMA = """
CREATE TABLE IF NOT EXISTS bids (
  person TEXT NOT NULL, link TEXT NOT NULL, url TEXT, company TEXT, title TEXT, location TEXT, source TEXT, salary TEXT,
  row INTEGER, score INTEGER, status TEXT NOT NULL, note TEXT, first_seen REAL, at REAL, applied_at REAL,
  PRIMARY KEY (person, link));
CREATE INDEX IF NOT EXISTS bids_at ON bids(person, at DESC);
"""


def link_key(url: str) -> str:
    """The bot's own link comparison (``normalizeJobLink`` in bid-bot/sheets.js)."""
    raw = str(url or "").strip()
    u = urlsplit(raw)
    if not u.scheme or not u.netloc:
        return raw.rstrip("/").lower()
    q = [(k, v) for k, v in parse_qsl(u.query, keep_blank_values=True)
         if not k.lower().startswith("utm_") and k.lower() not in ("fbclid", "gclid", "ref", "source")]
    return f"{u.scheme}://{u.netloc}{u.path.rstrip('/') or '/'}{'?' + urlencode(q) if q else ''}".lower()


def stamp(v) -> float | None:
    """Epoch ms, ISO time or the bot's ``12/28/2026 4:11 AM`` (local time) as epoch seconds."""
    if isinstance(v, (int, float)):
        return v / 1000 if v > 0 else None
    s = str(v or "").strip()
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
    except ValueError:
        pass
    for fmt in ("%m/%d/%Y %I:%M %p", "%m/%d/%Y"):
        try:
            return datetime.strptime(s, fmt).timestamp()
        except ValueError:
            pass
    return None


def status_of(j: dict) -> str:
    if j.get("applied"):
        return "applied"
    if j.get("inactive"):
        return "closed"
    st = str(j.get("status") or "")
    if j.get("skippedByHand") or st == "skipped":
        return "skipped"
    if j.get("setAside"):
        return "waiting"
    return {"running": "working", "error": "failed", "done": "ready"}.get(st, "pending")


class BidLog:
    def __init__(self, path: Path | str, clock=time.time):
        self.clock, self._lock = clock, threading.Lock()
        if str(path) != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self._con = sqlite3.connect(str(path), check_same_thread=False, timeout=10)
        self._con.row_factory = sqlite3.Row
        self._con.executescript(SCHEMA)

    def sync(self, person: str, jobs: list[dict], history: list[dict] = (), parked: list[dict] = (), at: float | None = None) -> int:
        """Bring the log up to date with the queue as it is now; returns how many jobs are new or changed."""
        now, changed, here = at or self.clock(), 0, set()
        why = {link_key(r.get("link")): PARKED.get(r.get("why"), "Set aside") for r in parked}
        with self._lock, self._con:
            old = {r["link"]: dict(r) for r in self._con.execute("SELECT * FROM bids WHERE person=?", (person,))}
            for j in jobs:
                url = str(j.get("jdLink") or "").strip()
                key = link_key(url) or f"{j.get('company')}|{j.get('title')}".lower()
                if key in here:
                    continue
                here.add(key)
                was, st = old.get(key), status_of(j)
                note = re.sub(r"\s+", " ", str(j.get("error") or "")).strip()[:400]
                if st not in ("applied", "closed") and key in why:
                    st, note = "waiting", why[key]
                if was and was["status"] == "applied" and st != "applied":
                    continue
                new = {"company": j.get("company") or "", "title": j.get("title") or "", "location": j.get("location") or "",
                       "source": j.get("source") or "", "salary": j.get("salary") or "", "url": url, "row": j.get("csvRow"),
                       "score": j.get("atsScore"), "status": st, "note": "" if st == "applied" else note}
                if was and all(was[k] == new[k] for k in FIELDS):
                    continue
                sent = (stamp(j.get("appliedDate")) or (was or {}).get("applied_at") or stamp(j.get("finishedAt")) or now) if st == "applied" else None
                moved = was["at"] if was and was["status"] == st else sent or (stamp(j.get("finishedAt")) if not was else None) or now
                self._put(person, key, new, was["first_seen"] if was else min(now, moved), sent if st == "applied" else moved, sent)
                changed += 1
            for h in history:
                for i, url in enumerate([h.get("link"), *(h.get("links") or [])]):
                    key = link_key(url)
                    was = old.get(key)
                    if not key or key in here and not was or was and was["status"] == "applied":
                        continue                     # no link to go by, or its result is known
                    t = stamp(h.get("at")) if i == 0 else None      # the date is that of the employer's first job
                    base = {k: (was or {}).get(k) for k in FIELDS}
                    self._put(person, key, {**base, "company": base["company"] or h.get("name") or "", "url": base["url"] or url,
                                            "status": "applied", "note": ""}, was["first_seen"] if was else t, t, t)
                    old[key] = {"status": "applied"}
                    changed += 1
            for key, r in old.items():
                if key in here or r["status"] not in OPEN:
                    continue
                st, note = ("waiting", why[key]) if key in why else ("removed", "Left the queue before it was applied")
                if (r["status"], r["note"]) != (st, note):
                    self._con.execute("UPDATE bids SET status=?, note=?, at=? WHERE person=? AND link=?", (st, note, now, person, key))
                    changed += 1
        return changed

    def _put(self, person: str, key: str, new: dict, first, at, applied) -> None:
        self._con.execute(f"INSERT OR REPLACE INTO bids(person,link,{','.join(FIELDS)},first_seen,at,applied_at) VALUES({','.join('?' * (len(FIELDS) + 5))})",
                          (person, key, *(new.get(k) for k in FIELDS), first, at, applied))

    def people(self, enabled=()) -> list[dict]:
        with self._lock:
            got = {r["person"]: dict(r) for r in self._con.execute(
                "SELECT person, COUNT(*) total, SUM(status='applied') applied FROM bids GROUP BY person")}
        return [got.get(p, {"person": p, "total": 0, "applied": 0}) for p in sorted(set(enabled))]

    def list(self, person: str, q: str = "", status: str = "", page: int = 1, size: int = 25) -> dict:
        size = size if size in SIZES else SIZES[0]
        where, args = "person=?", [person]
        for word in str(q or "")[:200].split()[:8]:          # every word, anywhere in the line
            where += (" AND (IFNULL(company,'')||' '||IFNULL(title,'')||' '||IFNULL(location,'')||' '||IFNULL(source,'')||' '||IFNULL(note,'')"
                      "||' '||IFNULL(url,'')) LIKE ? ESCAPE '\\'")
            args.append("%" + re.sub(r"([\\%_])", r"\\\1", word) + "%")
        day = datetime.fromtimestamp(self.clock()).replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
        with self._lock:
            by = {r[0]: r[1] for r in self._con.execute(f"SELECT status, COUNT(*) FROM bids WHERE {where} GROUP BY status", args)}
            today, week = self._con.execute("SELECT IFNULL(SUM(applied_at>=?),0), IFNULL(SUM(applied_at>=?),0) FROM bids WHERE person=? AND status='applied'",
                                            (day, day - 6 * 86400, person)).fetchone()
            total = by.get(status, 0) if status in STATUSES else sum(by.values())
            pages = max(1, -(-total // size))
            page = max(1, min(int(page or 1), pages))
            if status in STATUSES:
                where, args = where + " AND status=?", [*args, status]
            rows = self._con.execute(f"SELECT {','.join(FIELDS)},at,applied_at FROM bids WHERE {where} ORDER BY at IS NULL, at DESC, row, link LIMIT ? OFFSET ?",
                                     [*args, size, (page - 1) * size]).fetchall()
        return {"person": person, "rows": [dict(r) for r in rows], "total": total, "page": page, "pages": pages, "size": size,
                "by": by, "today": today, "week": week}


def import_backup(log: BidLog, path: Path, people: list[str]) -> dict:
    """An older chrome.storage export: its queue rows carry the person they were for; rows without one are left out."""
    d = json.loads(path.read_text(encoding="utf-8"))
    queue = [j for j in d.get("job_queue") or [] if isinstance(j, dict)]
    out = {}
    for p in people:
        mine = [j for j in queue if j.get("profileId") == p]
        if mine:
            out[p] = log.sync(p, mine, at=path.stat().st_mtime)
    return out


def main(argv: list[str]) -> int:
    from . import config
    if len(argv) < 2 or argv[0] != "import":
        print(__doc__)
        return 2
    cfg = config.load(None)
    log = BidLog(cfg.home / "bids.sqlite")
    for f in sorted((Path(a) for a in argv[1:]), key=lambda f: f.stat().st_mtime):
        print(f.name, import_backup(log, f, cfg.enabled_persons))
    return 0


if __name__ == "__main__":
    import sys
    raise SystemExit(main(sys.argv[1:]))
