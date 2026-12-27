"""The application being filled in right now, as pictures for the hub: view only, no clicks and no keys.

It follows the agent's own form, else the row the running batch works on. Pictures are taken without bringing the tab to the
front, so watching never disturbs the work. They go to the hub's memory only and are never saved.
"""
from __future__ import annotations

import asyncio
import logging
from typing import Awaitable, Callable

from .actuator import Page

log = logging.getLogger("fsoi.screen")


class LiveView:
    def __init__(self, find: Callable[[], Awaitable[tuple[str, str] | None]], cdp: Callable[[], object], send: Callable[[dict], Awaitable[None]], *,
                 every: float = 2.0, max_seconds: float = 1800):
        self.find, self.cdp, self.send, self.every, self.max_seconds = find, cdp, send, every, max_seconds
        self._task: asyncio.Task | None = None
        self.on = False

    async def start(self) -> dict:
        await self.stop()
        self.on = True
        self._task = asyncio.create_task(self._loop())
        return {"watching": True}

    async def stop(self) -> dict:
        self.on = False
        if self._task is not None:
            self._task.cancel()
            self._task = None
        return {"watching": False}

    async def shot(self) -> dict:
        """One picture, or only a line of text when nothing is being worked on."""
        now = await self.find()
        if not now:
            return {"target": "", "data": "", "live": True, "label": "No application is being worked on right now"}
        target, label = now
        cdp = self.cdp()
        async with Page(cdp, target) as p:           # refuses LinkedIn like everywhere
            r = await asyncio.wait_for(cdp.send("Page.captureScreenshot", {"format": "jpeg", "quality": 50, "optimizeForSpeed": True},
                                                session_id=p.sid), 6)
            size = await cdp.evaluate(p.sid, "[innerWidth, innerHeight]") or [0, 0]
        return {"target": target, "data": r["data"], "w": size[0], "h": size[1], "live": True, "label": label}

    async def _loop(self) -> None:
        loop = asyncio.get_running_loop()
        end = loop.time() + self.max_seconds
        while self.on and loop.time() < end:
            try:
                await self.send(await self.shot())
            except asyncio.CancelledError:
                raise
            except Exception as e:  # noqa: BLE001 — the tab closed or is loading: the next picture follows
                log.debug("live view: %s", type(e).__name__)
            await asyncio.sleep(self.every)
        self.on = False
