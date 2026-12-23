"""CAPTCHA screen: stream one tab to the hub (``Page.startScreencast`` → ``frame`` messages) and relay
the user's own clicks / keys back to it.

Only tabs with an open ``captcha`` or ``handoff`` task can be streamed or receive input, and the
input comes only from the user on the hub (``screen.input``). The agent never solves a challenge.
Works with no RDP session (Chrome renders off-screen on the console session).
"""
from __future__ import annotations

import asyncio
import logging
from typing import Awaitable, Callable

from .actuator import Page
from .cdp import CDPClient
from .guards import GuardViolation

log = logging.getLogger("fsoi.screen")


class Screencast:
    def __init__(self, cdp: CDPClient, tasks, send: Callable[[dict], Awaitable[None]], *, max_seconds: float = 900):
        self.cdp, self.tasks, self.send, self.max_seconds = cdp, tasks, send, max_seconds
        self.target: str | None = None
        self.page: Page | None = None
        self._pump: asyncio.Task | None = None
        self.meta: dict = {}

    def _allowed(self, target: str) -> None:
        if not self.tasks.has_open_target(target):
            raise GuardViolation("screen only for a tab with an open CAPTCHA / hand-off task")

    async def start(self, target: str, *, quality: int = 60, max_width: int = 1280) -> dict:
        self._allowed(target)
        await self.stop()
        self.page = Page(self.cdp, target, check_url=True)
        await self.page.__aenter__()
        await self.page.front()
        await self.cdp.send("Page.enable", session_id=self.page.sid)
        await self.cdp.send("Page.startScreencast", {"format": "jpeg", "quality": quality, "maxWidth": max_width,
                                                     "maxHeight": 1600, "everyNthFrame": 1}, session_id=self.page.sid)
        self.target = target
        self._pump = asyncio.create_task(self._loop())
        return {"streaming": target}

    async def _loop(self) -> None:
        sid = self.page.sid
        loop = asyncio.get_running_loop()
        end = loop.time() + self.max_seconds
        try:
            while loop.time() < end and self.page is not None:
                try:
                    ev = await asyncio.wait_for(self.cdp.events.get(), 5)
                except asyncio.TimeoutError:
                    continue
                if ev.get("method") != "Page.screencastFrame" or ev.get("sessionId") != sid:
                    continue
                p = ev["params"]
                self.meta = p.get("metadata", {})
                await self.cdp.send("Page.screencastFrameAck", {"sessionId": p["sessionId"]}, session_id=sid)
                await self.send({"target": self.target, "data": p["data"],
                                 "w": self.meta.get("deviceWidth"), "h": self.meta.get("deviceHeight")})
        except Exception:  # noqa: BLE001
            log.exception("screencast")
        finally:
            if self.page is not None and loop.time() >= end:
                await self.stop()

    async def stop(self) -> dict:
        if self._pump is not None:
            self._pump.cancel()
            self._pump = None
        if self.page is not None:
            try:
                await self.cdp.send("Page.stopScreencast", session_id=self.page.sid)
            except Exception:  # noqa: BLE001
                pass
            await self.page.__aexit__(None, None, None)
            self.page = None
        self.target = None
        return {"streaming": None}

    async def input(self, target: str, kind: str, **a) -> dict:
        """The user's input on the CAPTCHA screen. Coordinates are CSS px of the streamed viewport."""
        self._allowed(target)
        if self.page is None or target != self.target:
            raise RuntimeError("start the screen for this tab first")
        if kind == "click":
            await self.page.click_at(float(a["x"]), float(a["y"]))
        elif kind == "key":
            await self.page.key(str(a["key"])[:20])
        elif kind == "text":
            await self.page.type_text(str(a["text"])[:200])
        elif kind == "scroll":
            await self.cdp.send("Input.dispatchMouseEvent", {"type": "mouseWheel", "x": float(a.get("x", 100)),
                                                             "y": float(a.get("y", 100)), "deltaX": 0,
                                                             "deltaY": float(a.get("dy", 300))}, session_id=self.page.sid)
        else:
            raise ValueError(f"bad input kind {kind!r}")
        return {"ok": True}
