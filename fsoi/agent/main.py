"""Device agent main loop.

Runs on each VPS. Keeps one CDP connection to the user's Chrome, takes a read-only bot
snapshot every ``poll_seconds``, writes it to ``agent-state.json`` (works with no hub) and,
when ``hub_url`` is set, dials out to the hub and pushes state / answers commands.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import logging
import sys
from pathlib import Path

import websockets

from .. import protocol as P
from . import config as config_mod
from .botreader import BotReader, ScriptLibrary
from .cdp import CDPClient, CDPError
from .chrome import read_active_port
from .extension import ExtensionKeeper
from .guards import PersonPolicy
from .lock import OperatorLocks

AGENT_VERSION = "0.1.0"
log = logging.getLogger("fsoi.agent")


class Agent:
    def __init__(self, cfg: config_mod.AgentConfig):
        self.cfg = cfg
        self.policy = PersonPolicy(cfg.enabled_persons)
        self.scripts = ScriptLibrary(cfg.scripts_dir)
        self.locks = OperatorLocks(cfg.lock_dir)
        self.cdp: CDPClient | None = None
        self.last_state: dict | None = None
        self._hub = None
        self.keeper = ExtensionKeeper(cfg.extension_id, cfg.bot_path, cfg.auto_load_extension, cfg.open_bot_window)

    async def ensure_cdp(self) -> CDPClient:
        if self.cdp is None or not self.cdp.connected:
            ud = Path(self.cfg.chrome_user_data) if self.cfg.chrome_user_data else None
            ep = read_active_port(ud)
            self.cdp = await CDPClient(ep.ws_url).connect()
            log.info("attached to Chrome on port %s", ep.port)
        return self.cdp

    async def collect(self) -> dict:
        state = {"device_id": self.cfg.device_id, "ts": P.now(), "bots": [], "locks": self.locks.all()}
        try:
            cdp = await self.ensure_cdp()
            kept = await self.keeper.ensure(cdp, await cdp.targets())
            if kept.reloaded or kept.window_opened:
                await asyncio.sleep(5)       # let the popup fill its menus before reading
            state["extension"] = kept.as_dict()
            state.update(await BotReader(cdp, self.policy, self.scripts, self.cfg.extension_id).snapshot())
            state["chrome"]["ok"] = True
        except (CDPError, RuntimeError, OSError, asyncio.TimeoutError) as e:
            state["chrome"] = {"ok": False, "error": str(e)[:300]}
            if self.cdp is not None:
                await self.cdp.close()
                self.cdp = None
        self.last_state = state
        self.cfg.home.mkdir(parents=True, exist_ok=True)
        self.cfg.state_file.write_text(json.dumps(state, indent=1), encoding="utf-8")
        return state

    async def push_state(self) -> None:
        if self._hub is not None and self.last_state is not None:
            try:
                await self._hub.send(P.make(P.STATE, **self.last_state))
            except websockets.ConnectionClosed:
                self._hub = None

    async def handle(self, msg: dict) -> None:
        if msg["type"] != P.COMMAND:
            return
        cid, action = msg["command_id"], msg["action"]
        if action not in P.READ_ACTIONS:
            reply = P.make(P.RESULT, command_id=cid, ok=False, error=f"action {action!r} not allowed (phase 1: read-only)")
        elif action == "ping":
            reply = P.make(P.RESULT, command_id=cid, ok=True, data={"pong": P.now()})
        else:
            await self.collect()
            await self.push_state()
            reply = P.make(P.RESULT, command_id=cid, ok=True, data={"refreshed": True})
        await self._hub.send(reply)

    async def poll_loop(self) -> None:
        while True:
            await self.collect()
            await self.push_state()
            await asyncio.sleep(self.cfg.poll_seconds)

    async def hub_loop(self) -> None:
        backoff = 2
        while True:
            try:
                async with websockets.connect(self.cfg.hub_url, open_timeout=20) as ws:
                    await ws.send(P.make(P.HELLO, device_id=self.cfg.device_id, token=self.cfg.token,
                                         version=P.VERSION, agent_version=AGENT_VERSION,
                                         capabilities=["bot-read"]))
                    first = P.parse(await asyncio.wait_for(ws.recv(), 20), P.HUB_TYPES)
                    if first["type"] != P.WELCOME:
                        raise RuntimeError(first.get("error", "hub refused"))
                    log.info("connected to hub %s", self.cfg.hub_url)
                    self._hub, backoff = ws, 2
                    await self.push_state()
                    async for raw in ws:
                        try:
                            await self.handle(P.parse(raw, P.HUB_TYPES))
                        except P.ProtocolError as e:
                            log.warning("bad hub message: %s", e)
            except (OSError, websockets.WebSocketException, asyncio.TimeoutError, RuntimeError, P.ProtocolError) as e:
                log.warning("hub unavailable (%s); retry in %ss", e, backoff)
            self._hub = None
            await asyncio.sleep(backoff)
            backoff = min(backoff * 2, 60)

    async def run(self) -> None:
        tasks = [self.poll_loop()]
        if self.cfg.hub_url:
            tasks.append(self.hub_loop())
        else:
            log.info("no hub_url: standalone mode (state in %s)", self.cfg.state_file)
        await asyncio.gather(*tasks)


_mutex = None


def single_instance(name: str) -> bool:
    """One agent per device per Windows session (the watchdog task starts it every few minutes)."""
    global _mutex
    if sys.platform != "win32":
        return True
    import ctypes
    k32 = ctypes.windll.kernel32
    k32.CreateMutexW.restype = ctypes.c_void_p
    _mutex = k32.CreateMutexW(None, False, f"Local\\FSOIAgent-{name}")
    return k32.GetLastError() != 183                 # ERROR_ALREADY_EXISTS


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m fsoi.agent", description="First Step of Income device agent")
    ap.add_argument("--config", type=Path, help="agent.toml (default %%LOCALAPPDATA%%\\FirstStepOfIncome\\agent.toml)")
    ap.add_argument("--once", action="store_true", help="take one snapshot, print it, exit")
    ap.add_argument("--log-file", action="store_true", help="log to <home>/agent.log (for background tasks)")
    ap.add_argument("-v", "--verbose", action="store_true")
    args = ap.parse_args(argv)
    cfg = config_mod.load(args.config)
    handlers: list[logging.Handler] = []
    if args.log_file or sys.stderr is None:          # pythonw has no console
        from logging.handlers import RotatingFileHandler
        cfg.home.mkdir(parents=True, exist_ok=True)
        handlers.append(RotatingFileHandler(cfg.home / "agent.log", maxBytes=2_000_000, backupCount=3, encoding="utf-8"))
    else:
        handlers.append(logging.StreamHandler())
    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO, handlers=handlers,
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    agent = Agent(cfg)
    if args.once:
        async def once():
            st = await agent.collect()
            if agent.cdp:
                await agent.cdp.close()
            return st
        print(json.dumps(asyncio.run(once()), indent=1))
        return 0
    if not single_instance(cfg.device_id):
        log.info("agent %s already running", cfg.device_id)
        return 0
    try:
        asyncio.run(agent.run())
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
