import asyncio

import pytest

from fsoi.agent import main as main_mod
from fsoi.agent.botcontrol import BotControl
from fsoi.agent.botreader import BotReader, ScriptLibrary
from fsoi.agent.cdp import CDPError
from fsoi.agent.guards import PersonPolicy
from fsoi.agent.lock import OperatorLocks

EXT = "hhnemkpgmlfjhnclmlfbocblcnelhboo"
PAGE = {"type": "page", "url": f"chrome-extension://{EXT}/popup.html?ctx=window", "targetId": "BOT45678rest", "browserContextId": "c"}


class PromptCDP:
    """Mark skipped opens a prompt after ``late`` tries to answer it; the click itself gives up after ``patience`` tries."""
    def __init__(self, late, patience):
        self.late, self.patience, self.tries, self.reason, self.detached = late, patience, 0, None, False

    async def attach(self, tid):
        return "s"

    async def detach(self, sid):
        self.detached = True

    async def send(self, method, params=None, **kw):
        if method == "Page.handleJavaScriptDialog":
            assert not self.detached
            self.tries += 1
            if self.tries < self.late:
                raise CDPError("No dialog is showing")
            self.reason = params["promptText"]
        if method == "Input.dispatchMouseEvent" and params["type"] == "mouseReleased":
            while self.reason is None:
                if self.tries >= self.patience:
                    raise asyncio.TimeoutError
                await REAL(0)
        return {}


REAL = asyncio.sleep


@pytest.mark.parametrize("late,patience", [(2, 60), (40, 60), (90, 60)])       # at once; after the old 5 s; after the click gave up
def test_a_late_skip_prompt_is_still_answered(tmp_path, monkeypatch, late, patience):
    monkeypatch.setattr("fsoi.agent.actuator.asyncio.sleep", lambda s: REAL(0))
    cdp = PromptCDP(late, patience)
    bot = BotControl(cdp=cdp, policy=PersonPolicy(["a"]), locks=OperatorLocks(tmp_path), extension_id=EXT, poll=0)

    async def extra(person, row=None):
        return {"row": {"csvRow": 8, "hand": cdp.reason is not None}}

    async def target(person):
        return "BOT45678rest"
    monkeypatch.setattr(bot, "extra", extra)
    monkeypatch.setattr(bot, "bot_target", target)

    async def locate(self, **q):
        return {"found": True, "x": 1, "y": 1}
    monkeypatch.setattr("fsoi.agent.actuator.Page.locate", locate)
    assert asyncio.run(bot.mark_skipped("a", 8, "waits for an answer")) == {"row": 8, "skipped": True}
    assert cdp.reason == "waits for an answer"


class HungCDP:
    def __init__(self):
        self.closed = []

    async def targets(self):
        return [PAGE]

    async def attach(self, tid):
        return "s"

    async def detach(self, sid):
        pass

    async def call_function(self, sid, src):
        raise asyncio.TimeoutError

    async def send(self, method, params=None, **kw):
        self.closed.append((method, params["targetId"]))
        return {}


def test_a_bot_window_that_stays_silent_is_opened_again(tmp_path):
    cdp, ag = HungCDP(), main_mod.Agent.__new__(main_mod.Agent)
    ag._hung, seen = {}, []
    ag.event = lambda *a: seen.append(a)

    async def poll():
        snap = await BotReader(cdp, PersonPolicy(["a"]), ScriptLibrary(tmp_path), EXT).snapshot()     # Chrome itself still counts as reachable
        await ag._close_hung(cdp, snap["bots"])

    async def go():
        for _ in range(main_mod.HUNG_POLLS - 1):
            await poll()
        assert not cdp.closed
        await ag._close_hung(cdp, [{"target": "BOT45678"}])                # it answered: the count starts anew
        for _ in range(main_mod.HUNG_POLLS):
            await poll()
    asyncio.run(go())
    assert cdp.closed == [("Target.closeTarget", "BOT45678rest")] and len(seen) == 1
