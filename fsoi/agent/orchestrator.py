"""Per-person orchestration: watch the bot, react to paused rows (the apply-run §3 loop in Python).

Modes per person (``orchestrator.set`` command, saved in ``<home>/orchestrator.json``):
  ``off``      do nothing
  ``observe``  (default) paused row / rate limit / batch end → a task for the user, nothing clicked
  ``drive``    paused row → playbook on its apply tab; after the row is closed (applied), Start resumes
               the batch. Never Starts a fresh queue on its own (rule 4) and never changes Batch mode or
               Allow auto submit (rule 3).
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
from pathlib import Path
from urllib.parse import urlparse

from .answers import Answerer, Facts
from .guards import is_linkedin
from .lock import LockHeld
from .playbook import Playbook

log = logging.getLogger("fsoi.orchestrator")
MODES = ("off", "observe", "drive")
RATE_RE = re.compile(r"rate limit|too many requests|429", re.I)
EXCLUDED_HOSTS = ("chatgpt.com", "chat.openai.com", "claude.ai", "outlook.", "login.microsoftonline.com", "localhost",
                  "127.0.0.1", "slack.com", "mail.google.com")


def host(url: str) -> str:
    return (urlparse(url or "").hostname or "").lower()


def find_apply_target(targets: list[dict], extra: dict, extension_id: str) -> str | None:
    """CDP target of the row's apply tab: a tab the bot holds for the row, else a tab on the row link's host."""
    pages = [t for t in targets if t.get("type") == "page" and not t.get("url", "").startswith("chrome")
             and not t.get("url", "").startswith(f"chrome-extension://{extension_id}")
             and not any(h in host(t.get("url", "")) for h in EXCLUDED_HOSTS) and not is_linkedin(t.get("url", ""))]
    for held in extra.get("heldTabs") or []:
        for t in pages:
            if t.get("url") == held.get("url"):
                return t["targetId"]
    link_host = host((extra.get("row") or {}).get("link", ""))
    if link_host:
        base = ".".join(link_host.split(".")[-2:])
        same = [t for t in pages if host(t.get("url", "")).endswith(base)]
        if len(same) == 1:
            return same[0]["targetId"]
    return None


class Orchestrator:
    def __init__(self, agent):
        self.agent = agent
        self.file = Path(agent.cfg.home) / "orchestrator.json"
        self.modes: dict[str, str] = self._load()
        self.seen: dict[str, str] = {}               # person -> last handled event key
        self.last_batch: dict[str, str] = {}
        self.running: dict[str, asyncio.Task] = {}
        self.resume_ok: set[str] = set()             # people whose batch we may resume (we closed the row)

    def _load(self) -> dict:
        try:
            d = json.loads(self.file.read_text(encoding="utf-8"))
            return {k: v for k, v in d.items() if v in MODES}
        except (FileNotFoundError, ValueError):
            return {}

    def mode(self, person: str) -> str:
        return self.modes.get(person, self.agent.cfg.orchestrator_default)

    def set_mode(self, person: str, mode: str) -> dict:
        self.agent.policy.require(person)
        if mode not in MODES:
            raise ValueError(f"mode must be one of {MODES}")
        self.modes[person] = mode
        self.file.parent.mkdir(parents=True, exist_ok=True)
        self.file.write_text(json.dumps(self.modes, indent=1), encoding="utf-8")
        return {"person": person, "mode": mode}

    def status(self) -> dict:
        return {p: {"mode": self.mode(p), "busy": p in self.running and not self.running[p].done()}
                for p in sorted(self.agent.policy.enabled)}

    async def tick(self, state: dict) -> None:
        for b in state.get("bots") or []:
            person = b.get("person")
            if not b.get("enabled") or not person or "state" not in b:
                continue
            try:
                await self._person(person, b["state"])
            except Exception:  # noqa: BLE001
                log.exception("orchestrator %s", person)

    async def _person(self, person: str, st: dict) -> None:
        mode = self.mode(person)
        batch, status = str(st.get("batch") or ""), str(st.get("status") or "")
        prev = self.last_batch.get(person)
        self.last_batch[person] = batch
        if mode == "off":
            return
        tasks = self.agent.tasks
        if prev == "running" and batch == "idle":
            tasks.add(person=person, kind="notice", title=f"Batch finished — {st.get('applied', 0)} applied",
                      detail=json.dumps(st.get("by") or {}), key=f"{person}:end:{st.get('applied')}")
        if batch != "paused":
            return
        key = f"{batch}:{status[:120]}"
        if self.seen.get(person) == key:
            return
        if RATE_RE.search(status):
            self.seen[person] = key
            tasks.add(person=person, kind="notice", title="Batch paused: AI rate limit",
                      detail="Wait, then Start (or answer Resume).", options=["Resume"], key=f"{person}:rate:{status[:60]}")
            return
        m = re.match(r"Row\s+(\d+)\s*:", status)
        if not m:
            return
        row = int(m.group(1))
        if person in self.running and not self.running[person].done():
            return
        self.seen[person] = key
        if mode == "observe":
            tasks.add(person=person, kind="handoff", title=f"Row {row} paused", detail=status[:500], row=row,
                      key=f"{person}:{row}:paused")
            return
        self.running[person] = asyncio.create_task(self.drive_row(person, row))

    async def drive_row(self, person: str, row: int) -> dict:
        ag = self.agent
        try:
            ag.locks.acquire(person, "fsoi-agent", ttl=900)
        except LockHeld as e:
            ag.tasks.add(person=person, kind="notice", title=f"Row {row}: not driven — {e}", key=f"{person}:{row}:lock")
            return {"status": "locked"}
        try:
            bot = ag.botcontrol()
            extra = await bot.extra(person, row)
            job = extra.get("row") or {}
            if not job:
                return {"status": "no-row"}
            if is_linkedin(job.get("link", "")):
                ag.tasks.add(person=person, kind="notice", title=f"Row {row}: LinkedIn row — skip it in the bot (rule 11)",
                             row=row, key=f"{person}:{row}:linkedin")
                return {"status": "linkedin"}
            target = find_apply_target(await ag.cdp.targets(), extra, ag.cfg.extension_id)
            if not target:
                ag.tasks.add(person=person, kind="handoff", title=f"Row {row} · {job.get('company', '')}: apply tab not found",
                             detail=extra.get("status", "")[:300], row=row, key=f"{person}:{row}:notab")
                return {"status": "no-tab"}
            facts = Facts.load(ag.cfg.home, person)
            llm = ag.llm_for(extra.get("aiProvider"))
            pb = Playbook(ag.cdp, scripts=ag.scripts, tasks=ag.tasks, bot=bot,
                          answerer=Answerer(facts, llm=llm, profile_summary=facts.get("summary") or ""),
                          person=person, row=row, job=job, target_id=target, submit_allowed=bool(extra.get("submit")))
            out = await pb.run()
            ag.event("playbook", f"{person} row {row}: {out.status} {out.detail[:120]}")
            if out.status == "applied":
                self.resume_ok.add(person)
                await asyncio.sleep(2)
                try:
                    res = await bot.start(person, reviewed=True)     # resume the batch the user already started
                    ag.event("resume", f"{person}: {res.get('batch')}")
                except RuntimeError as e:                            # the row itself is applied
                    ag.event("resume", f"{person}: {e}"[:300])
                self.resume_ok.discard(person)
            return out.as_dict()
        finally:
            ag.locks.release(person, "fsoi-agent")

    async def on_answer(self, task: dict) -> None:
        """A captcha / handoff / question task was answered → retry the row (drive mode only)."""
        person, row, ans = task.get("person"), task.get("row"), str(task.get("answer") or "")
        if not person or row is None or self.mode(person) != "drive":
            return
        if task["kind"] in ("captcha", "question") or (task["kind"] == "handoff" and ans.lower().startswith("retry")):
            self.seen.pop(person, None)
            self.running[person] = asyncio.create_task(self.drive_row(person, int(row)))
        elif task["kind"] == "handoff" and ans.lower().startswith("submitted"):
            bot = self.agent.botcontrol()
            self.running[person] = asyncio.create_task(self._mark_after_user(bot, person, int(row)))

    async def _mark_after_user(self, bot, person: str, row: int) -> None:
        # The user says it was submitted; still require the confirmation page before marking.
        extra = await bot.extra(person, row)
        target = find_apply_target(await self.agent.cdp.targets(), extra, self.agent.cfg.extension_id)
        if not target:
            self.agent.tasks.add(person=person, kind="notice", title=f"Row {row}: tab gone — Mark applied in the bot yourself",
                                 row=row, key=f"{person}:{row}:mark")
            return
        from .actuator import Page
        async with Page(self.agent.cdp, target, scripts=self.agent.scripts) as p:
            ok = bool((await p.run("confirm-check") or {}).get("confirmed"))
            if not ok:
                self.agent.tasks.add(person=person, kind="notice", title=f"Row {row}: no confirmation page — not marked",
                                     row=row, key=f"{person}:{row}:noconf")
                return
            res = await bot.mark_applied(person, row, confirmed=True)
            if res.get("applied"):
                await p.close()
