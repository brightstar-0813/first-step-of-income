"""What the agent does by itself in ``drive`` mode, so nobody has to press Retry row or Start.

This module only decides; the orchestrator acts. Its notes survive a restart (``<home>/autopilot.json``):
- a waiting form is tried again after an agent restart and later, ``MAX_TRIES`` times per version of the agent's code.
  Never again once Submit may have gone through: a second application is worse than a card;
- the batch is started while jobs are pending, unless the user pressed Pause or Stop (``hold``, until the next Start).
"""
from __future__ import annotations

import hashlib
import json
import re
import time
from pathlib import Path

HERE = Path(__file__).parent
MAX_TRIES = 3
RETRY_AFTER = 30 * 60          # the same form again, within one agent run
RESTART_AFTER = 60 * 60        # Start again although the last one changed nothing
PAUSE_WAIT = 15 * 60           # after a rate limit or an error that paused the batch
LOAD_WAIT = 5 * 60
UPDATE_WAIT = 15 * 60            # a job never takes this long: it hangs, and new bot code waits for it
# The bot's status texts after the user's own Pause / Stop, and for a pause that passes by itself.
USER_HOLD_RE = re.compile(r"^(Stop requested|Batch (stopped|paused after current job|paused\. Click Start))", re.I)
PASSING_RE = re.compile(r"^Batch paused: ", re.I)
FULL_RE = re.compile(r"unfinished forms are already waiting", re.I)          # the bot's limit of waiting forms
FULL = 10
BOT_CHECK_RE = re.compile(r"^CAPTCHA / bot protection: the site shows a bot-check page", re.I)    # released by Start
BY_HAND_RE = re.compile(r"only Quick apply on", re.I)         # a try would find the same, and could close the box the user has open
MAYBE_SENT_RE = re.compile(r"submit was clicked|submit pressed", re.I)


def code_version() -> str:
    h = hashlib.sha256()
    for f in sorted([*HERE.glob("*.py"), *(HERE / "js").glob("*.js")]):
        h.update(f.read_bytes())
    return h.hexdigest()[:12]


class Autopilot:
    def __init__(self, home: Path, clock=time.time):
        self.file, self.clock = Path(home) / "autopilot.json", clock
        self.run = f"{clock():.3f}"              # this agent process
        self.ver = code_version()
        self.load_wait: dict[str, float] = {}
        self.paused_at: dict[str, float] = {}
        self.batch: dict[str, str] = {}          # person -> batch state at the last look
        try:
            self.data = json.loads(self.file.read_text(encoding="utf-8"))
        except (FileNotFoundError, ValueError):
            self.data = {}

    def _of(self, person: str) -> dict:
        return self.data.setdefault(person, {"hold": False, "rows": {}})

    def _save(self) -> None:
        self.file.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.file.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.data, indent=1), encoding="utf-8")
        tmp.replace(self.file)

    # --- waiting forms ---------------------------------------------------------
    def _row(self, person: str, row: int, at: float) -> dict:
        r = self._of(person)["rows"].get(str(row)) or {}
        return r if r.get("at", at) == at else {}    # set aside again = a new form

    def retry_due(self, person: str, row: int, at: float, card: dict) -> bool:
        r = self._row(person, row, at)
        detail = str(card.get("detail") or "")
        tries = r.get("n", 0) if r.get("ver") == self.ver else 0
        unfilled = card.get("kind") == "captcha" and card.get("fields") and r.get("run") != self.run     # fill in what goes before it
        if r.get("final") or tries >= MAX_TRIES or (card.get("kind") == "captcha" and not unfilled) or BOT_CHECK_RE.search(detail):
            return False
        if BY_HAND_RE.search(str(card.get("title") or "")):
            return False
        if MAYBE_SENT_RE.search(detail) and not card.get("fields"):      # with a required field empty it was not sent
            return False
        if r.get("run") != self.run:
            return True
        return card.get("kind") != "question" and self.clock() - r.get("t", 0) >= RETRY_AFTER

    def tried(self, person: str, row: int, at: float) -> None:
        r = self._row(person, row, at)
        n = r.get("n", 0) if r.get("ver") == self.ver else 0
        self._of(person)["rows"][str(row)] = {**r, "at": at, "n": n + 1, "ver": self.ver, "run": self.run, "t": self.clock()}
        self._save()

    def final(self, person: str, row: int) -> None:
        """Submit was pressed and the result is unknown: only a person may send it again."""
        r = self._of(person)["rows"].setdefault(str(row), {})
        r["final"], r["pressed"] = True, self.clock()
        self._save()

    def since_submit(self, person: str, row: int) -> float | None:
        """Seconds since Submit was pressed with an unknown result; None = no such doubt, or not known when."""
        r = self._of(person)["rows"].get(str(row)) or {}
        return self.clock() - r["pressed"] if r.get("final") and r.get("pressed") else None

    @staticmethod
    def refused(card: dict) -> bool:
        """The page itself shows its errors and empty required fields: this form was surely not sent."""
        return str(card.get("detail") or "").startswith("Submit refused: ") and bool(card.get("fields"))

    def unsent(self, person: str, row: int) -> None:
        """A later run found the form still waiting to be sent: the old doubt is over."""
        if (self._of(person)["rows"].get(str(row)) or {}).pop("final", None):
            self._save()

    def put_back(self, person: str, row: int) -> None:
        """A parked job is in the queue again: its tries start anew, and it is a reason to press Start."""
        self._of(person)["rows"].pop(str(row), None)
        self._of(person)["back"] = True
        self._of(person).pop("started", None)
        self._save()

    def spent(self, person: str, row: int, at: float, card: dict) -> bool:
        """The agent has tried this form as often as it may, it was surely not sent, and no person can help quickly."""
        r = self._row(person, row, at)
        return card.get("kind") == "handoff" and r.get("ver") == self.ver and r.get("n", 0) >= MAX_TRIES and not r.get("final") \
            and not MAYBE_SENT_RE.search(str(card.get("detail") or "")) and "account" not in str(card.get("title") or "")

    def maybe_sent(self, person: str, row: int, card: dict) -> bool | None:
        """True = Submit was pressed. None = nothing but the CAPTCHA or the last click was left, so the user may have sent it."""
        detail, title = str(card.get("detail") or ""), str(card.get("title") or "")
        if self.is_final(person, row) or MAYBE_SENT_RE.search(detail) and not card.get("fields"):
            return True
        done = card.get("kind") == "captcha" or "ready to submit" in title
        return None if done and not card.get("fields") and not BOT_CHECK_RE.search(detail) else False

    def mail_ahead(self, person: str, value: float | None = None) -> float:
        if value is not None and value != self._of(person).get("mail_ahead", 0):
            self._of(person)["mail_ahead"] = value
            self._save()
        return self._of(person).get("mail_ahead", 0)

    def is_final(self, person: str, row: int) -> bool:
        return bool((self._of(person)["rows"].get(str(row)) or {}).get("final"))

    # --- the batch -------------------------------------------------------------
    def hold(self, person: str, on: bool) -> None:
        if self._of(person).get("hold") != on:
            self._of(person)["hold"] = on
            self._save()

    # --- new bot code ----------------------------------------------------------
    def updating(self, person: str) -> bool:
        return bool(self._of(person).get("updating"))

    def update(self, person: str, on: bool) -> None:
        """The agent's own pause to load new bot code: not a hold, and the batch starts again right after."""
        if self.updating(person) != on:
            self._of(person)["updating"] = on
            self._of(person)["updating_at"] = self.clock()
            if on:
                self._of(person).pop("started", None)
            self._save()

    def update_stuck(self, person: str) -> bool:
        """The pause waits for a job that does not end. True once per wait: then the batch has to be stopped."""
        me = self._of(person)
        if not me.get("updating") or self.clock() - me.setdefault("updating_at", self.clock()) < UPDATE_WAIT:
            return False
        me["updating_at"] = self.clock()
        self._save()
        return True

    def bot_loaded(self) -> None:
        """Chrome has a freshly loaded bot: a Start that changed nothing in the old one says nothing about it."""
        for me in self.data.values():
            me.pop("started", None)
        self._save()

    def load_first(self, person: str, waiting: bool) -> bool:
        """New bot code is loaded before the batch starts again: the agent knows only at its next look that the bot is free.
        Not for ever: when the code cannot be loaded, the batch goes on with the old one."""
        if not waiting:
            self.load_wait.pop(person, None)
            return False
        return self.clock() - self.load_wait.setdefault(person, self.clock()) < LOAD_WAIT

    def held(self, person: str) -> bool:
        return bool(self._of(person).get("hold"))

    def look(self, person: str, st: dict) -> None:
        """Every look: note the user's own Pause / Stop, and the Start that ends it. A pause takes effect only after
        the current job, so a batch that is still running does not end the hold; one that begins to run does."""
        batch, was = str(st.get("batch") or "idle"), self.batch.get(person)
        self.batch[person] = batch
        if batch != "paused":
            self.paused_at.pop(person, None)
        full = batch == "paused" and (bool(FULL_RE.search(str(st.get("status") or ""))) or bool(self._of(person).get("full")))
        if full != bool(self._of(person).get("full")):       # why it paused, kept until it runs again
            self._of(person)["full"] = full
            self._save()
        # The row it paused on: the status line soon says something else (the agent's own Autofill writes there too).
        on = re.match(r"Row\s+(\d+)\s*:(?! marked Applied)", str(st.get("status") or "").strip()) if batch == "paused" and not full else None
        row = int(on.group(1)) if on else None if full or batch != "paused" else self.paused_on(person)
        if row != self.paused_on(person):
            self._of(person)["on"] = row
            self._save()
        if batch == "running":
            if was not in (None, "running"):
                self.hold(person, False)
                self.update(person, False)
        elif USER_HOLD_RE.search(str(st.get("status") or "").strip()) and not self.updating(person):
            self.hold(person, True)

    def paused_on(self, person: str) -> int | None:
        return self._of(person).get("on")

    def start_due(self, person: str, st: dict) -> bool:
        batch, status = str(st.get("batch") or "idle"), str(st.get("status") or "").strip()
        me, by = self._of(person), st.get("by") or {}
        if me.get("hold") or not (by.get("pending") or me.get("back")):
            return False
        if batch == "paused":
            if me.get("full"):                   # the status line has long said something else
                if len(st.get("aside") or []) >= FULL:
                    return False
            elif not PASSING_RE.search(status):  # paused on a row: that form is handled first
                return False
            elif self.clock() - self.paused_at.setdefault(person, self.clock()) < PAUSE_WAIT:
                return False
        elif batch != "idle":
            return False
        same = me.get("started") == self._sig(st)
        return not same or self.clock() - me.get("started_at", 0) >= RESTART_AFTER

    @staticmethod
    def _sig(st: dict) -> str:
        return json.dumps([st.get("by") or {}, st.get("applied")], sort_keys=True)

    def started(self, person: str, st: dict) -> None:
        self._of(person).pop("back", None)
        self._of(person).update(started=self._sig(st), started_at=self.clock())
        self._save()
