"""Bot controls through the bot's own UI (popup window), like the user clicks them.

Guards on every call: the person is enabled on this device, the operator lock is free or ours,
LinkedIn rows are refused, and every effect is verified by re-reading the bot state. Batch mode
and Allow auto submit change only on an explicit user command (rule 3) — never on the agent's own.
"""
from __future__ import annotations

import asyncio
from dataclasses import dataclass

from .actuator import Page
from .botreader import PERSON_JS, bot_pages
from .cdp import CDPClient
from .guards import GuardViolation, PersonPolicy, is_linkedin
from .lock import OperatorLocks

OWNER = "fsoi-agent"


@dataclass
class BotControl:
    cdp: CDPClient
    policy: PersonPolicy
    locks: OperatorLocks
    extension_id: str
    owner: str = OWNER
    mark_wait: float = 7.0

    async def bot_target(self, person: str) -> str:
        """Bot window target of ``person`` (window ctx preferred over the side panel)."""
        self.policy.require(person)
        pages = sorted(bot_pages(await self.cdp.targets(), self.extension_id),
                       key=lambda t: "ctx=panel" in t.get("url", ""))
        for t in pages:
            sid = await self.cdp.attach(t["targetId"])
            try:
                who = await self.cdp.call_function(sid, PERSON_JS) or {}
            finally:
                await self.cdp.detach(sid)
            if who.get("person") == person:
                return t["targetId"]
        raise RuntimeError(f"no bot window shows {person}")

    def _lock(self, person: str) -> None:
        self.locks.acquire(person, self.owner, ttl=600)

    async def extra(self, person: str, row: int | None = None) -> dict:
        async with Page(self.cdp, await self.bot_target(person), check_url=False) as p:
            return await p.run("bot-extra", row)

    async def _click(self, person: str, css: str) -> dict:
        self._lock(person)
        async with Page(self.cdp, await self.bot_target(person), check_url=False) as p:
            return await p.click(css=css)

    # --- batch ---------------------------------------------------------------
    async def start(self, person: str, *, reviewed: bool) -> dict:
        """Rule 4: only on the user's go (``reviewed``) or to resume after a row the agent closed."""
        if not reviewed:
            raise GuardViolation("Start needs the user's go on this queue (rule 4)")
        hit = await self._click(person, "#batchStart")
        await asyncio.sleep(2)
        ex = await self.extra(person)
        return {"clicked": hit.get("clicked", False), "batch": ex["batch"], "status": ex["status"][:200]}

    async def pause(self, person: str) -> dict:
        hit = await self._click(person, "#batchPause")
        await asyncio.sleep(1.5)
        return {"clicked": hit.get("clicked", False), "batch": (await self.extra(person))["batch"]}

    async def stop(self, person: str) -> dict:
        hit = await self._click(person, "#batchStop")
        await asyncio.sleep(1.5)
        return {"clicked": hit.get("clicked", False), "batch": (await self.extra(person))["batch"]}

    async def set_mode(self, person: str, mode: str, *, by_user: bool) -> dict:
        if not by_user:
            raise GuardViolation("Batch mode comes from the profile file / user (rule 3)")
        if mode not in ("generate", "apply"):
            raise ValueError("mode must be generate or apply")
        ex = await self.extra(person)
        if ex["mode"] != mode:
            await self._click(person, "#batchModeApply" if mode == "apply" else "#batchModeGenerate")
            await asyncio.sleep(1)
            ex = await self.extra(person)
        return {"mode": ex["mode"], "ok": ex["mode"] == mode}

    async def set_submit(self, person: str, on: bool, *, by_user: bool) -> dict:
        if not by_user:
            raise GuardViolation("Allow auto submit comes from the profile file / user (rule 3)")
        ex = await self.extra(person)
        if ex["submit"] != bool(on):
            await self._click(person, "label:has(#allowSubmitToggle)")
            await asyncio.sleep(1)
            ex = await self.extra(person)
        return {"submit": ex["submit"], "ok": ex["submit"] == bool(on)}

    async def mark_applied(self, person: str, row: int, *, confirmed: bool) -> dict:
        """Rule 3: only after a real confirmation page (``confirmed``). One click, then verify."""
        if not confirmed:
            raise GuardViolation("Mark applied only after a real confirmation page")
        ex = await self.extra(person, row)
        job = ex.get("row")
        if not job:
            raise RuntimeError(f"row {row} not in the queue")
        if is_linkedin(job.get("link", "")):
            raise GuardViolation("LinkedIn rows are never marked applied (rule 11)")
        if job.get("applied"):
            return {"row": row, "applied": True, "already": True}
        hit = await self._click(person, f'.queue-item[data-csv-row="{int(row)}"] [aria-label="Mark applied"]')
        if not hit.get("clicked"):
            return {"row": row, "applied": False, "error": hit.get("reason") or "Mark applied button not found"}
        await asyncio.sleep(self.mark_wait)             # marks take ~6 s to land; never click twice
        job = (await self.extra(person, row)).get("row") or {}
        return {"row": row, "applied": bool(job.get("applied"))}
