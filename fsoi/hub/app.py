"""Control hub — runs on the user's local PC. Agents (VPS) dial in over Tailscale.

UI + REST: allowed from loopback without a key; from anywhere else only with the admin key
(``X-FSOI-Key`` header or ``?key=``). Agents authenticate with their per-device token.
"""
from __future__ import annotations

import asyncio
import hmac
import re
import secrets
import uuid
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse

from .. import protocol as P
from .db import HubDB

STATIC = Path(__file__).parent / "static"
LOOPBACK = {"127.0.0.1", "::1", "localhost", "testclient"}
# A reverse proxy on this machine (Tailscale Funnel / Serve, nginx, ...) makes every outside request look
# like loopback. Any of these headers = proxied = the admin key is required.
PROXY_HEADERS = ("x-forwarded-for", "x-forwarded-host", "x-real-ip", "forwarded",
                 "tailscale-funnel-request", "tailscale-user-login")


class Hub:
    def __init__(self, db: HubDB, admin_key: str = "", require_key: bool = False):
        self.db = db
        self.admin_key = admin_key
        self.require_key = require_key            # True = no loopback exemption (hub behind a public URL)
        self.agents: dict[str, WebSocket] = {}
        self.ui: set[WebSocket] = set()
        self.pending: dict[str, asyncio.Future] = {}
        self.frames: dict[str, dict] = {}         # device -> last CAPTCHA screen frame (memory only)

    def is_admin(self, host: str | None, key: str | None, headers=None) -> bool:
        proxied = bool(headers) and any(h in headers for h in PROXY_HEADERS)
        if host in LOOPBACK and not proxied and not self.require_key:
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


def create_app(db: HubDB, admin_key: str = "", require_key: bool = False) -> FastAPI:
    hub = Hub(db, admin_key, require_key)
    app = FastAPI(title="First Step of Income — Control Hub", docs_url=None, redoc_url=None)
    app.state.hub = hub

    def require_admin(request: Request) -> None:
        key = request.headers.get("x-fsoi-key") or request.query_params.get("key")
        if not hub.is_admin(request.client.host if request.client else None, key, request.headers):
            raise HTTPException(401, "admin key required")

    @app.get("/")
    def index():
        # The page holds no data or secrets (it shows a sign-in form); every API and /ws/ui needs the key.
        return FileResponse(STATIC / "index.html", headers={
            "Cache-Control": "no-store", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff"})

    BRAND_TYPES = {".png": "image/png", ".gif": "image/gif"}
    BRAND = {f.name: f for f in (STATIC / "brand").iterdir() if f.suffix in BRAND_TYPES}

    @app.get("/brand/{name}")
    def brand(name: str):
        # Public like the sign-in page: logo images only (fixed list, no path from the request).
        f = BRAND.get(name)
        if not f:
            raise HTTPException(404)
        return FileResponse(f, media_type=BRAND_TYPES[f.suffix], headers={
            "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff"})

    @app.get("/favicon.ico")
    def favicon():
        return brand("star.gif")

    @app.get("/api/health")
    def health(request: Request):
        key = request.headers.get("x-fsoi-key") or request.query_params.get("key")
        if not hub.is_admin(request.client.host if request.client else None, key, request.headers):
            return {"ok": True}                    # public: no device names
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

    @app.get("/api/tasks")
    def tasks(request: Request, status: str | None = None, limit: int = 200):
        require_admin(request)
        return hub.db.tasks(status, min(limit, 500))

    @app.post("/api/tasks/clear")
    async def clear_tasks(request: Request):
        require_admin(request)
        require_user_intent(request)
        kinds = (await request.json()).get("kinds")
        return {"cleared": hub.db.clear_tasks([str(k) for k in kinds][:10] if isinstance(kinds, list) else None)}

    @app.post("/api/devices/{device_id}/tasks/{task_id}/answer")
    async def answer(device_id: str, task_id: str, request: Request):
        require_admin(request)
        require_user_intent(request)
        body = await request.json()
        given = body.get("fields") if isinstance(body.get("fields"), dict) else {}      # typed answers: relayed, never stored
        fields = {str(k)[:200]: str(v)[:2000] for k, v in list(given.items())[:40]}
        return await hub.command(device_id, "task.answer", {"task_id": task_id, "answer": str(body.get("answer", ""))[:2000],
                                                            **({"fields": fields} if fields else {})})

    @app.get("/api/devices/{device_id}/frame")
    def frame(device_id: str, request: Request):
        require_admin(request)
        return hub.frames.get(device_id) or {}

    def require_user_intent(request: Request) -> None:
        # Control actions come only from the user's click in the hub UI (custom header = no cross-site form posts).
        if request.headers.get("x-fsoi-intent") != "user":
            raise HTTPException(403, "control actions need the hub UI (X-FSOI-Intent: user)")

    @app.post("/api/devices/{device_id}/command")
    async def command(device_id: str, request: Request):
        require_admin(request)
        body = await request.json()
        action = str(body.get("action", ""))
        if action not in P.ALL_ACTIONS:
            raise HTTPException(400, f"unknown action {action!r}")
        if action in P.CONTROL_ACTIONS:
            require_user_intent(request)
            hub.db.add_event(device_id, "command", f"user: {action} {json_brief(body.get('args'))}")
        timeout = (900 if action == "components.update" else 150 if action == "bot.load_jobs" else 300 if action == "components.check"
                   else 180 if action in ("mail.scan", "bot.mark_applied", "bot.settings.set") else 60)
        return await hub.command(device_id, action, body.get("args"), timeout=timeout)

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
            hub.agents[device_id] = ws              # first: a dead old connection must never block the new one
            if old is not None:
                try:
                    await asyncio.wait_for(old.close(code=4409), 5)
                except Exception:  # noqa: BLE001 — it was already closed or no longer answers
                    pass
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
                elif msg["type"] == P.TASK:
                    task = msg["task"]
                    if isinstance(task, dict) and task.get("id"):
                        hub.db.save_task(device_id, task)
                        await hub.broadcast({"type": "task", "id": device_id, "task": task})
                elif msg["type"] == P.FRAME:
                    f = {"target": msg["target"], "data": msg["data"], "w": msg.get("w"), "h": msg.get("h"), "live": bool(msg.get("live")), "label": str(msg.get("label") or "")[:200], "ts": P.now()}
                    hub.frames[device_id] = f
                    await hub.broadcast({"type": "frame", "id": device_id, **f})
                elif msg["type"] == P.EVENT:
                    hub.db.add_event(device_id, str(msg["kind"]), str(msg["text"]), str(msg.get("level", "info")))
                    await hub.broadcast({"type": "event", "id": device_id, "kind": msg["kind"], "text": msg["text"], "level": msg.get("level", "info")})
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
        if not hub.is_admin(ws.client.host if ws.client else None, key, ws.headers):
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


URL_RE = re.compile(r"https?://[^\s\"']+")


def json_brief(args) -> str:
    """Command args for the event log; addresses (sheet / web-app URLs) are never stored."""
    import json
    return URL_RE.sub("<url>", json.dumps(args or {}, separators=(",", ":")))[:200]


def new_admin_key() -> str:
    return secrets.token_urlsafe(24)
