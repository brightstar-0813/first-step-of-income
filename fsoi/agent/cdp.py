"""Minimal async Chrome DevTools Protocol client over one browser websocket.

One persistent connection per agent: each new connection makes Chrome show
"Allow remote debugging?" (auto-clicked on the VPS by BidBotAllowRemoteDebugging),
so we connect once and reuse it. Targets are reached with flattened sessions.
"""
from __future__ import annotations

import asyncio
import itertools
import json
from typing import Any

import websockets


class CDPError(RuntimeError):
    pass


class CDPClient:
    def __init__(self, ws_url: str, *, timeout: float = 15.0):
        self.ws_url = ws_url
        self.timeout = timeout
        self._ws = None
        self._ids = itertools.count(1)
        self._pending: dict[int, asyncio.Future] = {}
        self._reader: asyncio.Task | None = None
        self.events: asyncio.Queue = asyncio.Queue(maxsize=1000)

    async def connect(self) -> "CDPClient":
        # Chrome's prompt can take a few seconds to be accepted.
        self._ws = await websockets.connect(self.ws_url, max_size=64 * 2**20, open_timeout=60,
                                            ping_interval=None)
        self._reader = asyncio.create_task(self._read_loop())
        return self

    @property
    def connected(self) -> bool:
        return self._ws is not None and self._reader is not None and not self._reader.done()

    async def close(self) -> None:
        if self._ws is not None:
            await self._ws.close()
        if self._reader is not None:
            self._reader.cancel()
        self._fail_pending(CDPError("connection closed"))

    async def __aenter__(self):
        return await self.connect()

    async def __aexit__(self, *exc):
        await self.close()

    def _fail_pending(self, err: Exception) -> None:
        for fut in self._pending.values():
            if not fut.done():
                fut.set_exception(err)
        self._pending.clear()

    async def _read_loop(self) -> None:
        try:
            async for raw in self._ws:
                msg = json.loads(raw)
                mid = msg.get("id")
                if mid is not None and mid in self._pending:
                    fut = self._pending.pop(mid)
                    if not fut.done():
                        if "error" in msg:
                            fut.set_exception(CDPError(msg["error"].get("message", str(msg["error"]))))
                        else:
                            fut.set_result(msg.get("result", {}))
                elif "method" in msg:
                    if self.events.full():
                        self.events.get_nowait()
                    self.events.put_nowait(msg)
        except websockets.ConnectionClosed:
            pass
        finally:
            self._fail_pending(CDPError("connection closed"))

    async def send(self, method: str, params: dict | None = None, *, session_id: str | None = None,
                   timeout: float | None = None) -> dict:
        if not self.connected:
            raise CDPError("not connected")
        mid = next(self._ids)
        msg: dict[str, Any] = {"id": mid, "method": method, "params": params or {}}
        if session_id:
            msg["sessionId"] = session_id
        fut = asyncio.get_running_loop().create_future()
        self._pending[mid] = fut
        await self._ws.send(json.dumps(msg))
        try:
            return await asyncio.wait_for(fut, timeout or self.timeout)
        finally:
            self._pending.pop(mid, None)

    # --- helpers -------------------------------------------------------------
    async def targets(self) -> list[dict]:
        return (await self.send("Target.getTargets"))["targetInfos"]

    async def attach(self, target_id: str) -> str:
        res = await self.send("Target.attachToTarget", {"targetId": target_id, "flatten": True})
        return res["sessionId"]

    async def detach(self, session_id: str) -> None:
        try:
            await self.send("Target.detachFromTarget", {"sessionId": session_id})
        except CDPError:
            pass

    async def evaluate(self, session_id: str, expression: str, *, timeout: float | None = None) -> Any:
        res = await self.send("Runtime.evaluate", {
            "expression": expression, "awaitPromise": True, "returnByValue": True,
            "userGesture": False}, session_id=session_id, timeout=timeout)
        if "exceptionDetails" in res:
            d = res["exceptionDetails"]
            text = d.get("exception", {}).get("description") or d.get("text", "evaluation failed")
            raise CDPError(text.splitlines()[0][:300])
        return res.get("result", {}).get("value")

    async def call_function(self, session_id: str, fn_source: str, *args: Any, timeout: float | None = None) -> Any:
        """Run a ``() => ...`` / ``async (a, b) => ...`` source (same format as apply-control scripts/cdp).

        ``args`` are passed as JSON literals, so they can't inject code."""
        arglist = ",".join(json.dumps(a) for a in args)
        return await self.evaluate(session_id, f"({fn_source.strip().rstrip(';')})({arglist})", timeout=timeout)
