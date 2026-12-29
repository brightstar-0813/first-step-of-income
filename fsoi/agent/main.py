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
from .answers import Facts
from .bids import BidLog
from .botreader import BotReader, ScriptLibrary
from .cdp import CDPClient, CDPError
from .chrome import read_active_port
from .botcontrol import BotControl
from .capture import CaptureManager
from .extension import ExtensionKeeper
from .guards import GuardViolation, PersonPolicy
from .liveview import LiveView
from .lock import LockHeld, OperatorLocks
from .orchestrator import Orchestrator
from .screencast import Screencast
from .selffix import SelfFix
from .slack import Alerts
from .tasks import TaskStore
from . import mail as mail_mod
from . import selffix as selffix_mod
from .. import components as comps_mod
from ..llm import LLM, LLMConfig

AGENT_VERSION = "0.3.0"
HUNG_POLLS = 4
IDLE_BATCH = {"idle", "done", "complete", "completed", "stopped", "none", "null", ""}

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
        self.keeper = ExtensionKeeper(cfg.extension_id, cfg.bot_path, cfg.auto_load_extension, cfg.open_bot_window,
                                      loaded_file=cfg.home / "bot-loaded.txt")
        self.tasks = TaskStore(cfg.tasks_file, on_change=self._task_changed)
        self.alerts = Alerts(cfg.home, cfg.slack_webhook, cfg.hub_link)
        self.captures = CaptureManager(cfg.capture)
        self._hung: dict[str, int] = {}                  # bot window -> polls in a row without an answer
        self.bids = BidLog(cfg.home / "bids.sqlite")
        self.llm_cfg = LLMConfig(**{k: v for k, v in cfg.llm.items() if k in LLMConfig.__dataclass_fields__})
        self.orch = Orchestrator(self)
        self.screen: Screencast | None = None
        self.live = LiveView(self.orch.current, lambda: self.cdp, self._send_frame)
        self._outbox: asyncio.Queue | None = None
        self.components: list[dict] = []
        self._components_at = 0.0

    # --- helpers used by orchestrator / playbook -----------------------------
    def botcontrol(self) -> BotControl:
        return BotControl(self.cdp, self.policy, self.locks, self.cfg.extension_id)

    def llm_for(self, bot_engine: str | None) -> LLM | None:
        return LLM.for_bot(self.llm_cfg, bot_engine)

    def _queue(self, raw: str) -> None:
        if self._outbox is not None and self._hub is not None:
            try:
                self._outbox.put_nowait(raw)
            except asyncio.QueueFull:
                pass

    def _task_changed(self, task: dict) -> None:
        self._queue(P.make(P.TASK, task={k: v for k, v in task.items() if k != "key"}))

    def event(self, kind: str, text: str, level: str = "info") -> None:
        log.info("%s: %s", kind, text)
        self._queue(P.make(P.EVENT, kind=kind, text=text[:500], level=level))

    async def _send_frame(self, f: dict) -> None:
        if self._hub is not None:
            try:
                await self._hub.send(P.make(P.FRAME, **f))
            except websockets.ConnectionClosed:
                pass

    async def ensure_cdp(self) -> CDPClient:
        if self.cdp is None or not self.cdp.connected:
            ud = Path(self.cfg.chrome_user_data) if self.cfg.chrome_user_data else None
            ep = read_active_port(ud)
            self.cdp = await CDPClient(ep.ws_url).connect()
            log.info("attached to Chrome on port %s", ep.port)
        return self.cdp

    async def _close_hung(self, cdp: CDPClient, bots: list[dict]) -> None:
        """A bot window that has not answered for ``HUNG_POLLS`` polls is closed; the keeper opens a new one. The batch
        itself runs in the bot's service worker, not in the window."""
        self._hung = {b["target"]: self._hung.get(b["target"], 0) + 1 for b in bots if b.get("hung")}
        for short, n in self._hung.items():
            if n >= HUNG_POLLS:
                self.event("bot-window", "the bot window did not answer for some minutes (a prompt left open?): opening it again", "warn")
                await cdp.send("Target.closeTarget", {"targetId": self._full_target(await cdp.targets(), short)})

    def _log_bids(self, bots: list[dict]) -> None:
        for b in bots:
            got = b.pop("bids", None)
            if not isinstance(got, dict) or got.get("person") != b.get("person"):      # another person was selected meanwhile
                continue
            try:
                self.bids.sync(b["person"], got.get("jobs") or [], got.get("history") or [], self.orch.parked.of(b["person"]))
            except Exception as e:  # noqa: BLE001 — the log must never stop the agent
                log.warning("bid log: %s: %s", type(e).__name__, str(e)[:200])

    async def collect(self) -> dict:
        state = {"device_id": self.cfg.device_id, "ts": P.now(), "bots": [], "locks": self.locks.all()}
        try:
            cdp = await self.ensure_cdp()
            kept = await self.keeper.ensure(cdp, await cdp.targets(), free=self._bot_free())
            if kept.reloaded:
                self.orch.auto.bot_loaded()
            if kept.reloaded or kept.window_opened:
                await asyncio.sleep(5)       # let the popup fill its menus before reading
            state["extension"] = kept.as_dict()
            state.update(await BotReader(cdp, self.policy, self.scripts, self.cfg.extension_id).snapshot())
            self._log_bids(state["bots"])
            await self._close_hung(cdp, state["bots"])
            state["chrome"]["ok"] = True
        except (CDPError, RuntimeError, OSError, asyncio.TimeoutError) as e:
            state["chrome"] = {"ok": False, "error": str(e)[:300]}
            if self.cdp is not None:
                await self.cdp.close()
                self.cdp = None
        state["orchestrator"] = self.orch.status()
        state["tasks_open"] = len(self.tasks.open())
        state["captures"] = [{k: c[k] for k in ("name", "track", "exists", "running", "rows", "csv_mtime", "exit",
                                                "sheet", "sheet_mode", "schedule", "ended", "reason") if k in c}
                             for c in self.captures.list()]
        state["screen"] = self.screen.target[:8] if self.screen and self.screen.target else None
        await self._refresh_components()
        state["components"] = self.components
        self.last_state = state
        self.cfg.home.mkdir(parents=True, exist_ok=True)
        self.cfg.state_file.write_text(json.dumps(state, indent=1), encoding="utf-8")
        return state

    def _bot_free(self) -> bool:
        """Every bot was read at the last look, no batch runs and no form is being worked on."""
        bots = (self.last_state or {}).get("bots") or []
        return bool(bots) and all("state" in b and b["state"].get("batch") != "running" for b in bots) \
            and not any(s["busy"] for s in self.orch.status().values())

    def _components(self) -> list:
        return comps_mod.known(self.cfg)

    async def _refresh_components(self, force: bool = False, fetch: bool = False) -> list[dict]:
        """Local git facts every 10 min (cheap); ``fetch`` also asks GitHub how far behind each one is."""
        import time
        if force or fetch or time.time() - self._components_at > 600:
            try:
                fresh = await asyncio.to_thread(comps_mod.summary, self._components(), fetch)
            except (RuntimeError, OSError) as e:
                fresh = [{"name": "git", "error": str(e)[:200]}]
            if not fetch:   # keep the last behind / ahead counts until the next check
                old = {c.get("name"): c for c in self.components}
                for c in fresh:
                    o = old.get(c.get("name")) or {}
                    if o.get("commit") == c.get("commit"):
                        c.update({k: o[k] for k in ("behind", "ahead", "checked") if k in o})
            else:
                for c in fresh:
                    c["checked"] = P.now()
            self.components, self._components_at = fresh, time.time()
        return self.components

    def _update_allowed(self, comp) -> None:
        bundled = comp.kind == "platform" and any(c.kind == "bot" and comps_mod.is_bundled_bot(c.dir) for c in self._components())
        if comp.kind == "bot" or bundled:
            busy = [b.get("person") for b in (self.last_state or {}).get("bots") or []
                    if str((b.get("state") or {}).get("batch") or "idle").lower() not in IDLE_BATCH]
            if busy:
                raise PermissionError(f"a batch is not idle ({', '.join(map(str, busy))}); update the bot when it is idle")
        if comp.kind in ("capture", "platform"):
            names = getattr(self.captures, "projects", None) or {}
            busy = [n for n in names if self.captures.is_running(n)]
            if busy:
                raise PermissionError(f"capture {', '.join(busy)} is running; update when it has finished")

    async def push_state(self) -> None:
        if self._hub is not None and self.last_state is not None:
            try:
                await self._hub.send(P.make(P.STATE, **self.last_state))
            except websockets.ConnectionClosed:
                self._hub = None

    async def handle(self, msg: dict) -> None:
        if msg["type"] != P.COMMAND:
            return
        cid, action, args = msg["command_id"], msg["action"], msg.get("args") or {}
        try:
            data = await self.dispatch(action, args)
            reply = P.make(P.RESULT, command_id=cid, ok=True, data=data)
        except (GuardViolation, LockHeld, PermissionError) as e:
            reply = P.make(P.RESULT, command_id=cid, ok=False, error=f"refused: {e}")
        except (KeyError, ValueError, RuntimeError, CDPError, OSError, asyncio.TimeoutError) as e:
            reply = P.make(P.RESULT, command_id=cid, ok=False, error=f"{type(e).__name__}: {str(e)[:300]}")
        if self._hub is not None:
            await self._hub.send(reply)

    async def dispatch(self, action: str, a: dict):
        """Hub commands. Control actions reach the hub only from the user's own click, so they count as
        the user's decision (rules 3 / 4); the guards below still apply."""
        if action not in P.ALL_ACTIONS:
            raise ValueError(f"unknown action {action!r}")
        if action == "ping":
            return {"pong": P.now()}
        if action == "refresh":
            await self.collect()
            await self.push_state()
            return {"refreshed": True}
        if action == "tasks.list":
            return {"tasks": self.tasks.all(int(a.get("limit", 100)))}
        if action == "bids.list":
            person = str(a.get("person") or "") or next(iter(sorted(self.policy.enabled)), "")
            self.policy.require(person)
            return {"people": self.bids.people(self.policy.enabled),
                    **self.bids.list(person, str(a.get("q") or ""), str(a.get("status") or ""), int(a.get("page") or 1), int(a.get("size") or 25))}
        if action == "capture.list":
            return {"captures": self.captures.list()}
        if action == "capture.download":
            return await asyncio.to_thread(self.captures.download, str(a["name"]))
        if action == "capture.run":
            return self.captures.run(str(a["name"]))
        if action == "capture.settings":
            return await self.captures.info(str(a["name"]))
        if action == "capture.settings.set":
            return await self.captures.set_settings(str(a["name"]), dict(a.get("settings") or {}))
        if action == "components.list":
            return {"components": await self._refresh_components(force=True)}
        if action == "components.check":
            return {"components": await self._refresh_components(fetch=True)}
        if action == "components.update":
            comp = comps_mod.find(str(a["name"]), self._components())
            self._update_allowed(comp)
            res = await asyncio.to_thread(comps_mod.update, comp)
            self.event("component", f"{comp.name}: " + (f"{res['from']} -> {res['to']}" if res["changed"] else "already up to date"))
            await self._refresh_components(force=True)
            await self.collect()
            await self.push_state()
            return res
        if action == "task.answer":
            given = {str(k): str(v) for k, v in dict(a.get("fields") or {}).items() if str(v).strip()}
            t = self.tasks.get(str(a["task_id"]))
            if t is None:
                raise KeyError(a["task_id"])
            if t["status"] != "open":
                return {"task": t}                             # answered already (a second click or window)
            if given:
                self.policy.require(t["person"])
                known = {f["label"] for f in t.get("fields") or []}
                Facts.save_answers(self.cfg.home, t["person"], {q: v for q, v in given.items() if q in known})
            t = self.tasks.answer(t["id"], str(a.get("answer", "")))
            if self.screen and self.screen.target == t.get("target"):
                await self.screen.stop()
            await self.orch.on_answer(t)
            return {"task": t}
        if action == "orchestrator.set":
            return self.orch.set_mode(str(a["person"]), str(a["mode"]))
        cdp = await self.ensure_cdp()
        if action == "screen.start":
            target = self._full_target(await cdp.targets(), str(a["target"]))
            self.screen = self.screen or Screencast(cdp, self.tasks, self._send_frame)
            self.screen.cdp = cdp
            await self.live.stop()
            return await self.screen.start(target)
        if action == "screen.watch":
            if self.screen and self.screen.target:
                await self.screen.stop()
            return await self.live.start()
        if action == "screen.stop":
            await self.live.stop()
            return await self.screen.stop() if self.screen else {"streaming": None}
        if action == "screen.input":
            if not self.screen:
                raise RuntimeError("no screen running")
            target = self._full_target(await cdp.targets(), str(a["target"]))
            return await self.screen.input(target, str(a.get("kind")), **{k: v for k, v in a.items() if k not in ("target", "kind")})
        person = str(a.get("person", ""))
        self.policy.require(person)
        if action == "mail.scan":
            bot_tid = await self.botcontrol().bot_target(person)
            ctx = next((t.get("browserContextId") for t in await cdp.targets() if t["targetId"] == bot_tid), None)
            sent_to = (await self.botcontrol().extra(person)).get("sentTo") or []
            return await mail_mod.scan(cdp, self.scripts, self.tasks, person, ctx, sent_to)
        bot = self.botcontrol()
        if action == "bot.start":
            self.orch.auto.hold(person, False)
            return await bot.start(person, reviewed=True)
        if action == "bot.pause":
            self.orch.auto.update(person, False)
            self.orch.auto.hold(person, True)        # the user's pause: no Start by the agent until the user's own
            return await bot.pause(person)
        if action == "bot.stop":
            self.orch.auto.update(person, False)
            self.orch.auto.hold(person, True)
            return await bot.stop(person)
        if action == "bot.set_mode":
            return await bot.set_mode(person, str(a["mode"]), by_user=True)
        if action == "bot.set_submit":
            return await bot.set_submit(person, bool(a["on"]), by_user=True)
        if action == "bot.set_source":
            return await bot.set_source(person, str(a["source"]))
        if action == "bot.load_jobs":
            source = str(a["source"])
            path = self.captures.csv_for_bot(str(a.get("capture") or "")) if source == "capture" else None
            return await bot.load_jobs(person, source, path)
        if action == "bot.sheets.set":
            return await bot.set_sheets(person, a)
        if action == "bot.settings.set":
            return await bot.set_settings(person, a)
        if action == "bot.mark_applied":
            # The user clicked it on the hub; the confirmation-page check still applies.
            return await self.orch_mark(person, int(a["row"]))
        raise ValueError(f"unhandled action {action!r}")

    async def orch_mark(self, person: str, row: int) -> dict:
        from .orchestrator import find_apply_target
        from .actuator import Page
        bot = self.botcontrol()
        extra = await bot.extra(person, row)
        target = find_apply_target(await self.cdp.targets(), extra, self.cfg.extension_id)
        if not target:
            raise RuntimeError("apply tab not found: open the confirmation page or Mark applied in the bot")
        async with Page(self.cdp, target, scripts=self.scripts) as p:
            if not (await p.run("confirm-check") or {}).get("confirmed"):
                raise GuardViolation("no confirmation page on the apply tab")
            res = await bot.mark_applied(person, row, confirmed=True)
            if res.get("applied"):
                await p.close()
            return res

    @staticmethod
    def _full_target(targets: list[dict], short: str) -> str:
        hits = [t["targetId"] for t in targets if t["targetId"].startswith(short)]
        if len(hits) != 1:
            raise KeyError(f"target {short!r} not found")
        return hits[0]

    async def poll_loop(self) -> None:
        while True:
            st = await self.collect()
            await self.push_state()
            if st.get("chrome", {}).get("ok"):
                await self.orch.tick(st)
            await asyncio.sleep(self.cfg.poll_seconds)

    async def schedule_loop(self) -> None:
        """Scheduled captures (per-track times in settings.json / agent.toml)."""
        while True:
            for name in self.captures.tick():
                log.info("scheduled capture %s started", name)
            await asyncio.sleep(20)

    async def fix_loop(self) -> None:
        """One automatic improvement at a time, in its own process; new code is loaded between forms (``restart_wanted``)."""
        while True:
            await asyncio.sleep(120)
            try:
                if SelfFix(self.cfg.home, self.cfg.self_fix).due() is None:
                    continue
                p = await asyncio.create_subprocess_exec(sys.executable, "-m", "fsoi.agent.selffix", "run", cwd=str(selffix_mod.REPO),
                                                         stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
                out = json.loads(((await p.communicate())[0] or b"{}").decode("utf-8", "replace").strip().splitlines()[-1])
                text = {"live": "Claude taught the agent a new form. The agent restarts with it between two forms.",
                        "proposed": f"Claude has a change for the agent ready on the branch {out.get('branch')}."}.get(out.get("result"), "")
                self.event("selffix", f"{out.get('result')}: {'; '.join(out.get('why') or [])}"[:400])
                if text:
                    self.tasks.add(person=(self.cfg.enabled_persons or ["-"])[0], kind="notice", title=text, options=["OK"], key=f"selffix:{out.get('commit')}",
                                   detail=f"All tests passed ({out.get('tests')}). To take it back: python -m fsoi.agent.selffix undo")
                if out.get("result") == "live":
                    calm = 0
                    while calm < 3:                  # between two forms: nobody holds a form for a while
                        await asyncio.sleep(5)
                        free = not any(v["busy"] for v in self.orch.status().values()) and not any(self.locks.holder(p) for p in self.cfg.enabled_persons)
                        calm = calm + 1 if free and not any(c.get("running") for c in self.captures.list()) else 0
                    await asyncio.to_thread(selffix_mod.restart_agent, self.cfg.home)
            except Exception as e:  # noqa: BLE001
                log.warning("selffix: %s", type(e).__name__)

    async def alert_loop(self) -> None:
        while True:
            await self.alerts.tick(self.tasks.open())
            await asyncio.sleep(20)

    async def outbox_loop(self, ws) -> None:
        while True:
            raw = await self._outbox.get()
            await ws.send(raw)

    async def hub_loop(self) -> None:
        backoff = 2
        while True:
            try:
                async with websockets.connect(self.cfg.hub_url, open_timeout=20) as ws:
                    await ws.send(P.make(P.HELLO, device_id=self.cfg.device_id, token=self.cfg.token,
                                         version=P.VERSION, agent_version=AGENT_VERSION,
                                         capabilities=["bot-read", "bot-control", "orchestrator",
                                                       "tasks", "screen", "capture", "mail-read", "components"]))
                    first = P.parse(await asyncio.wait_for(ws.recv(), 20), P.HUB_TYPES)
                    if first["type"] != P.WELCOME:
                        raise RuntimeError(first.get("error", "hub refused"))
                    log.info("connected to hub %s", self.cfg.hub_url)
                    self._hub, backoff = ws, 2
                    self._outbox = asyncio.Queue(maxsize=500)
                    pump = asyncio.create_task(self.outbox_loop(ws))
                    await self.push_state()
                    for t in self.tasks.open():
                        self._task_changed(t)
                    try:
                        async for raw in ws:
                            try:
                                msg = P.parse(raw, P.HUB_TYPES)
                            except P.ProtocolError as e:
                                log.warning("bad hub message: %s", e)
                                continue
                            asyncio.create_task(self.handle(msg))   # long commands don't block the socket
                    finally:
                        pump.cancel()
            except (OSError, websockets.WebSocketException, asyncio.TimeoutError, RuntimeError, P.ProtocolError) as e:
                log.warning("hub unavailable (%s); retry in %ss", e, backoff)
            self._hub = None
            await asyncio.sleep(backoff)
            backoff = min(backoff * 2, 60)

    async def run(self) -> None:
        tasks = [self.poll_loop(), self.schedule_loop(), self.alert_loop(), self.fix_loop()]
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
