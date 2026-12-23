"""Control hub — runs on the user's local PC. Agents (VPS) dial in over Tailscale.

UI + REST: allowed from loopback without a key; from anywhere else only with the admin key
(``X-FSOI-Key`` header or ``?key=``). Agents authenticate with their per-device token.
"""
from __future__ import annotations

import asyncio
import hmac
import secrets
import uuid
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse

from .. import protocol as P
from .db import HubDB

STATIC = Path(__file__).parent / "static"
LOOPBACK = {"127.0.0.1", "::1", "localhost", "testclient"}


class Hub:
    def __init__(self, db: HubDB, admin_key: str = ""):
        self.db = db
        self.admin_key = admin_key
        self.agents: dict[str, WebSocket] = {}
        self.ui: set[WebSocket] = set()
        self.pending: dict[str, asyncio.Future] = {}

    def is_admin(self, host: str | None, key: str | None) -> bool:
        if host in LOOPBACK:
            return True
        return bool(self.admin_key) and bool(key) and hmac.compare_digest(self.admin_key, key)

    async def broadcast(self, payload: dict) -> None:
        for ws in list(self.ui):
            try:
                await ws.send_json(payload)
            except Exception:
                self.ui.discard(ws)

    async def command(self, device_id: str, action: str, args: dict | None = None, timeout: float = 60) -> dict:
        ws = self.agents.get(device_id)
        if ws is None:
            raise HTTPException(409, f"device {device_id} is offline")
        cid = uuid.uuid4().hex[:12]
        fut = asyncio.get_running_loop().create_future()
        self.pending[cid] = fut
        try:
            await ws.send_text(P.make(P.COMMAND, command_id=cid, action=action, args=args or {}))
            return await asyncio.wait_for(fut, timeout)
        except asyncio.TimeoutError:
            raise HTTPException(504, "agent did not answer") from None
        finally:
            self.pending.pop(cid, None)


def create_app(db: HubDB, admin_key: str = "") -> FastAPI:
    hub = Hub(db, admin_key)
    app = FastAPI(title="First Step of Income — Control Hub", docs_url=None, redoc_url=None)
    app.state.hub = hub

    def require_admin(request: Request) -> None:
        key = request.headers.get("x-fsoi-key") or request.query_params.get("key")
        if not hub.is_admin(request.client.host if request.client else None, key):
            raise HTTPException(401, "admin key required")

    @app.get("/")
    def index(request: Request):
        require_admin(request)
        return FileResponse(STATIC / "index.html")

    @app.get("/api/health")
    def health():
        return {"ok": True, "online": sorted(hub.agents)}

    @app.get("/api/devices")
    def devices(request: Request):
        require_admin(request)
        out = hub.db.devices()
        for d in out:
            d["online"] = d["id"] in hub.agents
        return out

    @app.get("/api/events")
    def events(request: Request, limit: int = 100):
        require_admin(request)
        return hub.db.events(min(limit, 500))

    @app.post("/api/devices/{device_id}/command")
    async def command(device_id: str, request: Request):
        require_admin(request)
        body = await request.json()
        action = str(body.get("action", ""))
        if action not in P.READ_ACTIONS:
            raise HTTPException(400, f"action {action!r} not available yet")
        return await hub.command(device_id, action, body.get("args"))

    @app.websocket("/ws/agent")
    async def ws_agent(ws: WebSocket):
        await ws.accept()
        device_id = None
        try:
            hello = P.parse(await asyncio.wait_for(ws.receive_text(), 20), {P.HELLO})
            if hello["version"] != P.VERSION or not hub.db.check_token(hello["device_id"], hello["token"]):
                await ws.send_text(P.make(P.ERROR, error="unauthorized"))
                await ws.close(code=4401)
                return
            device_id = hello["device_id"]
            old = hub.agents.get(device_id)
            if old is not None:
                await old.close(code=4409)
            hub.agents[device_id] = ws
            hub.db.touch(device_id, hello.get("agent_version"))
            hub.db.add_event(device_id, "connect", "agent connected")
            await ws.send_text(P.make(P.WELCOME, device_id=device_id))
            await hub.broadcast({"type": "device", "id": device_id, "online": True})
            while True:
                msg = P.parse(await ws.receive_text(), P.AGENT_TYPES - {P.HELLO})
                hub.db.touch(device_id)
                if msg["type"] == P.STATE:
                    msg["device_id"] = device_id        # never trust a device to speak for another
                    hub.db.save_state(device_id, msg)
                    await hub.broadcast({"type": "state", "id": device_id, "state": msg})
                elif msg["type"] == P.RESULT:
                    fut = hub.pending.get(msg["command_id"])
                    if fut and not fut.done():
                        fut.set_result(msg)
                elif msg["type"] == P.EVENT:
                    hub.db.add_event(device_id, str(msg["kind"]), str(msg["text"]), str(msg.get("level", "info")))
                    await hub.broadcast({"type": "event", "id": device_id, "kind": msg["kind"], "text": msg["text"]})
        except (WebSocketDisconnect, asyncio.TimeoutError, P.ProtocolError):
            pass
        finally:
            if device_id and hub.agents.get(device_id) is ws:
                del hub.agents[device_id]
                hub.db.add_event(device_id, "disconnect", "agent disconnected")
                await hub.broadcast({"type": "device", "id": device_id, "online": False})

    @app.websocket("/ws/ui")
    async def ws_ui(ws: WebSocket):
        key = ws.query_params.get("key")
        if not hub.is_admin(ws.client.host if ws.client else None, key):
            await ws.close(code=4401)
            return
        await ws.accept()
        hub.ui.add(ws)
        try:
            while True:
                await ws.receive_text()
        except WebSocketDisconnect:
            pass
        finally:
            hub.ui.discard(ws)

    return app


def new_admin_key() -> str:
    return secrets.token_urlsafe(24)
