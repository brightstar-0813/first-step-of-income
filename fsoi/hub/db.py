"""Hub storage (SQLite). Device tokens are stored as SHA-256 hashes only."""
from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import sqlite3
import threading
import time
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY, label TEXT, token_hash TEXT NOT NULL, created REAL NOT NULL,
  last_seen REAL, agent_version TEXT);
CREATE TABLE IF NOT EXISTS device_state (
  device_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE, ts REAL, state TEXT);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL, device_id TEXT, kind TEXT, level TEXT, text TEXT);
CREATE TABLE IF NOT EXISTS tasks (
  device_id TEXT NOT NULL, id TEXT NOT NULL, person TEXT, kind TEXT, status TEXT, created REAL,
  updated REAL, task TEXT, PRIMARY KEY (device_id, id));
"""


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class HubDB:
    def __init__(self, path: Path | str):
        self.path = str(path)
        if self.path != ":memory:":
            Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        self._con = sqlite3.connect(self.path, check_same_thread=False)
        self._con.row_factory = sqlite3.Row
        self._lock = threading.Lock()
        with self._lock:
            self._con.executescript(SCHEMA)

    def _q(self, sql: str, args=()) -> list[sqlite3.Row]:
        with self._lock:
            cur = self._con.execute(sql, args)
            self._con.commit()
            return cur.fetchall()

    # devices
    def add_device(self, device_id: str, label: str = "") -> str:
        token = secrets.token_urlsafe(32)
        self._q("INSERT INTO devices(id,label,token_hash,created) VALUES(?,?,?,?) "
                "ON CONFLICT(id) DO UPDATE SET token_hash=excluded.token_hash, label=excluded.label",
                (device_id, label or device_id, hash_token(token), time.time()))
        return token

    def remove_device(self, device_id: str) -> None:
        self._q("DELETE FROM device_state WHERE device_id=?", (device_id,))
        self._q("DELETE FROM devices WHERE id=?", (device_id,))

    def check_token(self, device_id: str, token: str) -> bool:
        rows = self._q("SELECT token_hash FROM devices WHERE id=?", (device_id,))
        expected = rows[0]["token_hash"] if rows else hash_token(secrets.token_hex(16))
        return bool(rows) and hmac.compare_digest(expected, hash_token(token or ""))

    def touch(self, device_id: str, agent_version: str | None = None) -> None:
        self._q("UPDATE devices SET last_seen=?, agent_version=COALESCE(?,agent_version) WHERE id=?",
                (time.time(), agent_version, device_id))

    def devices(self) -> list[dict]:
        rows = self._q("SELECT d.id,d.label,d.created,d.last_seen,d.agent_version,s.ts AS state_ts,s.state "
                       "FROM devices d LEFT JOIN device_state s ON s.device_id=d.id ORDER BY d.id")
        out = []
        for r in rows:
            d = dict(r)
            d["state"] = json.loads(d["state"]) if d["state"] else None
            out.append(d)
        return out

    # state / events
    def save_state(self, device_id: str, state: dict) -> None:
        self._q("INSERT INTO device_state(device_id,ts,state) VALUES(?,?,?) "
                "ON CONFLICT(device_id) DO UPDATE SET ts=excluded.ts, state=excluded.state",
                (device_id, state.get("ts", time.time()), json.dumps(state)))

    def add_event(self, device_id: str, kind: str, text: str, level: str = "info") -> None:
        self._q("INSERT INTO events(ts,device_id,kind,level,text) VALUES(?,?,?,?,?)",
                (time.time(), device_id, kind, level, text[:1000]))

    def events(self, limit: int = 100) -> list[dict]:
        return [dict(r) for r in self._q("SELECT * FROM events ORDER BY id DESC LIMIT ?", (limit,))]

    # tasks (Q<n> / M<n> per device; the agent owns them, the hub mirrors them)
    def save_task(self, device_id: str, task: dict) -> None:
        self._q("INSERT INTO tasks(device_id,id,person,kind,status,created,updated,task) VALUES(?,?,?,?,?,?,?,?) "
                "ON CONFLICT(device_id,id) DO UPDATE SET status=excluded.status, updated=excluded.updated, task=excluded.task",
                (device_id, str(task["id"]), task.get("person"), task.get("kind"), task.get("status"),
                 task.get("created") or time.time(), time.time(), json.dumps(task)))

    def clear_tasks(self, kinds: list[str] | None = None) -> int:
        """Take the finished tasks off the list. They stay in the database; open ones are never touched."""
        where, args = "status NOT IN ('open','cleared')", tuple(kinds or ())
        if args:
            where += f" AND kind IN ({','.join('?' * len(args))})"
        with self._lock:
            cur = self._con.execute(f"UPDATE tasks SET status='cleared' WHERE {where}", args)
            self._con.commit()
            return cur.rowcount

    def tasks(self, status: str | None = None, limit: int = 200) -> list[dict]:
        """Newest first, the open ones before all others: no limit may hide a question. Cleared ones only when asked for."""
        sql = "SELECT device_id, task FROM tasks WHERE " + ("status=?" if status else "status<>'cleared'")
        args: tuple = (status,) if status else ()
        sql += " ORDER BY status='open' DESC, created DESC LIMIT ?"
        out = []
        for r in self._q(sql, args + (limit,)):
            t = json.loads(r["task"])
            t["device_id"] = r["device_id"]
            out.append(t)
        return out
