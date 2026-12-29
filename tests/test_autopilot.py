"""Drive mode runs without the user: waiting forms are tried again, the batch is started, new bot code is loaded."""
import asyncio
import json

from types import SimpleNamespace

import pytest

from fsoi.agent import orchestrator as orch_mod
from fsoi.agent.autopilot import LOAD_WAIT, MAX_TRIES, PAUSE_WAIT, RESTART_AFTER, RETRY_AFTER, UPDATE_WAIT, Autopilot
from fsoi.agent.cdp import CDPError
from fsoi.agent.extension import ExtensionKeeper
from fsoi.agent.orchestrator import Orchestrator
from fsoi.agent import playbook as playbook_mod
from fsoi.agent.playbook import ROW_OPTIONS, Outcome, Playbook, row_key
from fsoi.agent.tasks import TaskStore
from tests.test_extension import EXT, POPUP, FakeCDP, methods, page
from tests.test_waiting_forms import P, world  # noqa: F401 — fixture

CARD = {"kind": "handoff", "detail": "Required answer is missing", "fields": []}


class Clock:
    t = 1000.0

    def __call__(self):
        return self.t


def st(batch="idle", status="Ready.", pending=5, applied=0, **kw):
    return {"batch": batch, "status": status, "by": {"pending": pending}, "applied": applied, **kw}


def test_form_is_tried_again_after_a_restart_and_later_but_not_forever(tmp_path):
    c = Clock()
    a = Autopilot(tmp_path, c)
    assert a.retry_due(P, 5, 1, CARD)
    a.tried(P, 5, 1)
    assert not a.retry_due(P, 5, 1, CARD)
    c.t += 5
    a = Autopilot(tmp_path, c)                        # the agent was restarted
    assert a.retry_due(P, 5, 1, CARD)
    a.tried(P, 5, 1)
    c.t += RETRY_AFTER
    assert a.retry_due(P, 5, 1, CARD) and not a.retry_due(P, 5, 1, {**CARD, "kind": "question"})
    a.tried(P, 5, 1)
    assert MAX_TRIES == 3
    c.t += 10 * RETRY_AFTER
    assert not a.retry_due(P, 5, 1, CARD) and a.retry_due(P, 5, 2, CARD)       # set aside again: a new form


def test_a_form_that_may_have_been_sent_is_never_sent_again(tmp_path):
    a = Autopilot(tmp_path, Clock())
    sent = {**CARD, "detail": "Submit was clicked but the Ashby success screen was not detected."}
    assert not a.retry_due(P, 5, 1, sent)
    assert a.retry_due(P, 5, 1, {**sent, "fields": [{"label": "Location"}]})   # a required field is empty: not sent
    a.final(P, 6)
    assert not a.retry_due(P, 6, 1, CARD) and not Autopilot(tmp_path).retry_due(P, 6, 1, CARD)
    captcha = {**CARD, "kind": "captcha"}
    assert not a.retry_due(P, 7, 1, captcha)
    assert a.retry_due(P, 7, 1, {**captcha, "fields": [{"label": "First Name"}]})      # to be filled in before the user solves it
    a.tried(P, 7, 1)
    assert not a.retry_due(P, 7, 1, {**captcha, "fields": [{"label": "First Name"}]})


def test_new_agent_code_gets_new_tries_but_never_a_second_submit(tmp_path):
    a = Autopilot(tmp_path, Clock())
    for _ in range(MAX_TRIES):
        a.tried(P, 5, 1)
    a.run = "restarted"
    assert not a.retry_due(P, 5, 1, CARD)
    a.ver = "new code"
    assert a.retry_due(P, 5, 1, CARD)
    a.final(P, 5)
    assert not a.retry_due(P, 5, 1, CARD)


@pytest.mark.parametrize("captcha,want", [
    ({"captcha": True, "captchaKind": "recaptcha", "captchaLater": True}, ["fill", "filled in, only the CAPTCHA is left"]),
    ({"captcha": True, "captchaKind": "recaptcha"}, ["CAPTCHA (recaptcha)"]),
    ({"captchaSolved": True}, ["fill", "submit"])])
def test_a_form_is_filled_in_before_the_user_solves_its_captcha(tmp_path, monkeypatch, captcha, want):
    did = []

    class Tab:
        def __init__(self, *a, **k): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *a): pass
        async def front(self): pass
        async def fields(self): return {"fields": []}
        async def run(self, name, *a): return {"url": "https://x.test/1", **captcha} if name == "form-summary" else {}

    async def fill(self, p, url):
        did.append("fill")

    async def submit(self, p, url):
        did.append("submit")
        return Outcome("applied")

    async def no(self, p):
        return False
    monkeypatch.setattr(playbook_mod, "Page", Tab)
    for name, fn in {"_fill_rest": fill, "_submit": submit, "_advance": no}.items():
        monkeypatch.setattr(Playbook, name, fn)
    store = TaskStore(tmp_path / "t.json")
    pb = Playbook(None, scripts=None, tasks=store, bot=None, answerer=None, person=P, row=1, job={}, target_id="T", submit_allowed=True)
    asyncio.run(pb.run())
    assert did + [t["title"].split(": ", 1)[1] for t in store.open()] == want


def test_start_after_a_reload_but_never_against_the_users_pause(tmp_path):
    c = Clock()
    a = Autopilot(tmp_path, c)

    def due(s):
        a.look(P, s)
        return a.start_due(P, s)
    assert due(st()) and not due(st(pending=0)) and not due(st("running"))
    a.hold(P, True)                                   # Pause on the hub: the current job still runs
    assert not due(st("running", "Generating")) and not due(st("idle", "Ready."))
    assert not Autopilot(tmp_path, c).start_due(P, st())                       # kept over a restart
    due(st("running"))                                # the user pressed Start
    assert due(st())
    due(st("idle", "Batch stopped."))                 # Stop in the bot window, then a reload
    assert not due(st())


def test_a_start_that_changed_nothing_is_not_repeated_at_once(tmp_path):
    c = Clock()
    a = Autopilot(tmp_path, c)
    a.started(P, st())
    assert not a.start_due(P, st()) and a.start_due(P, st(pending=4))
    c.t += RESTART_AFTER
    assert a.start_due(P, st())


def test_a_paused_batch_goes_on_when_the_reason_is_over(tmp_path):
    c = Clock()
    a = Autopilot(tmp_path, c)
    rate = st("paused", "Batch paused: AI rate limit. Wait a few minutes, then click Start / Retry errors.")
    a.look(P, rate)
    assert not a.start_due(P, rate)
    c.t += PAUSE_WAIT
    assert a.start_due(P, rate)
    assert not a.start_due(P, st("paused", "Row 5: login needed. Batch paused — fix the form"))
    full = "Batch paused: 10 unfinished forms are already waiting"
    a.look(P, st("paused", full))
    assert not a.start_due(P, st("paused", full, aside=[{}] * 10)) and a.start_due(P, st("paused", full, aside=[{}] * 9))


@pytest.mark.parametrize("mode", ["drive", "observe"])
def test_restarted_agent_works_on_old_cards_then_starts(world, mode):  # noqa: F811
    async def tick():
        aside = [{"row": r, "at": 1} for r, j in world.rows.items() if j.get("aside")]
        await world.orch.tick({"bots": [{"person": P, "enabled": True, "state": st(aside=aside)}]})
        if P in world.orch.running:
            await world.orch.running[P]

    async def go():
        world.agent.tasks.add(person=P, kind="handoff", title="Row 5: needs you", detail="Required answer is missing",
                              options=ROW_OPTIONS, target="T5", row=5, key=row_key(P, 5))      # from the last run
        world.batch = "idle"
        world.orch = Orchestrator(world.agent)
        world.orch.modes[P] = mode
        await tick()
        assert world.calls == ([("drive", 5, True)] if mode == "drive" else [])
        world.rows[5]["aside"] = False
        await tick()
        await tick()
        assert world.calls == ([("drive", 5, True), ("start",)] if mode == "drive" else [])
    asyncio.run(go())


def test_new_bot_code_is_loaded_only_while_nothing_runs(tmp_path):
    bot = tmp_path / "bot"
    bot.mkdir()
    k = ExtensionKeeper(EXT, str(bot), min_interval=0, loaded_file=tmp_path / "loaded.txt")

    def look(free):
        cdp = FakeCDP(loaded=True)
        send = cdp.send

        async def gone(method, params=None, **kw):     # real Chrome: loading the new code closed the old bot page
            await send(method, params, **kw)
            if method == "Target.closeTarget":
                raise CDPError("No target with given id found")
            return {"id": EXT} if method == "Extensions.loadUnpacked" else {"extensions": [{"id": EXT}]}
        cdp.send = gone
        r = asyncio.run(k.ensure(cdp, [page(POPUP, tid="old"), page("https://a/")], free=free))
        assert not r.error
        return methods(cdp)[1:]

    def sync(v):
        (bot / "SOURCE.json").write_text(json.dumps({"synced": v}))
    assert look(True) == []                           # no SOURCE.json: the user's own folder
    sync("1")
    assert look(True) == look(True) == []             # first run: Chrome has this one
    sync("2")
    assert look(True) == [] and look(False) == []     # just written; then a batch runs
    assert look(True) == ["Extensions.loadUnpacked", "Target.closeTarget", "Target.createTarget"]
    assert look(True) == look(True) == []


@pytest.mark.parametrize("title,calls", [("Row 5: CAPTCHA (hcaptcha)", [("drive", 5, True)]),
                                         ("Row 5: CAPTCHA after Submit (hcaptcha)", [])])
def test_goes_on_when_the_captcha_is_solved_but_never_submits_twice(world, monkeypatch, title, calls):  # noqa: F811
    shows = {"captcha": True}

    async def run(self, name, *a):
        return {"url": "x", **shows} if name == "form-summary" else {}
    monkeypatch.setattr(orch_mod.Page, "run", run)

    async def go():
        world.orch.modes[P] = "drive"
        world.agent.tasks.add(person=P, kind="captcha", title=title, target="T5", row=5, key=row_key(P, 5))
        if not calls:
            world.orch.auto.final(P, 5)
        for solved in (True, True, False, False, False):
            shows["captcha"] = solved
            await world.tick()
        assert world.calls == calls
    asyncio.run(go())


def test_a_passed_site_check_starts_the_idle_batch(world, monkeypatch):  # noqa: F811
    async def run(self, name, *a):
        return {"url": "x"}
    monkeypatch.setattr(orch_mod.Page, "run", run)

    async def go():
        s = st(pending=0, sites=[{"host": "jobs.x.test", "jobs": 2, "url": world.urls["T5"]}])
        for mode, n in (("observe", 0), ("drive", 1)):
            world.orch.modes[P] = mode
            for _ in range(2):
                await world.orch.tick({"bots": [{"person": P, "enabled": True, "state": s}]})
            assert world.calls == [("start",)] * n
    asyncio.run(go())


JOB = "https://himalayas.app/companies/acme/jobs/dev"
LINK = "https://himalayas.app/apply/j/1/x"


@pytest.mark.parametrize("start,signed_in,lands,went,result", [
    (JOB, True, "https://jobs.x.test/1", [LINK], None),
    ("https://himalayas.app/companies/tech/next-js", True, "https://jobs.x.test/1", [JOB, LINK], None),
    (JOB, True, "https://www.linkedin.com/jobs/1", [LINK], "linkedin"),
    (JOB, False, "", [], "handoff"),
    ("https://jobs.x.test/1", True, "", [], None)])
def test_a_job_board_page_is_left_through_its_apply_link(tmp_path, start, signed_in, lands, went, result):
    class Board:
        at, dialog, gone = start, False, []

        async def run(self, name, *a):
            if "himalayas" not in self.at:
                return {}
            return {"board": {"listing": "/jobs/" in self.at, "link": LINK if self.dialog else ""}}

        async def goto(self, url):
            self.gone = [*self.gone, url]
            self.at = lands if url == LINK else url

        async def click(self, **q):
            self.dialog = signed_in

        async def url(self):
            return self.at

    async def no_wait(_s):
        return None
    p = Board()
    pb = Playbook(None, scripts=None, tasks=TaskStore(tmp_path / "t.json"), bot=None, answerer=None, person=P, row=1,
                  job={"link": JOB}, target_id="T", submit_allowed=True, sleep=no_wait)
    out = asyncio.run(pb._open_form(p))
    assert p.gone == went and (out and out.status) == result


def test_a_running_batch_is_paused_for_new_bot_code_and_started_again(world):  # noqa: F811
    async def pause(person):
        world.calls.append(("pause",))
    world.pause = pause
    world.agent.keeper = SimpleNamespace(waiting=True)

    async def go():
        world.orch.modes[P] = "drive"
        paused = "Batch paused after current job. Click Start to resume."
        for s in (st("running", "x"), st("running", "x"), st("paused", paused)):
            await world.orch.tick({"bots": [{"person": P, "enabled": True, "state": s}]})
        assert world.calls == [("pause",)] and not world.orch.auto.held(P)
        await world.orch.tick({"bots": [{"person": P, "enabled": True, "state": st("idle", "Stopped.")}]})
        assert world.calls == [("pause",)]           # free now, but the new code comes before the next start
        world.agent.keeper.waiting = False
        await world.orch.tick({"bots": [{"person": P, "enabled": True, "state": st("idle", "Ready.")}]})      # reloaded
        assert world.calls == [("pause",), ("start",)]
        await world.orch.tick({"bots": [{"person": P, "enabled": True, "state": st("running", "x")}]})
        await world.orch.tick({"bots": [{"person": P, "enabled": True, "state": st("paused", paused)}]})      # now the user's own
        assert world.orch.auto.held(P) and world.calls == [("pause",), ("start",)]
    asyncio.run(go())


@pytest.mark.parametrize("hops,went,result", [
    ({"https://b.test/": "https://careers.test/1", "https://careers.test/1": "https://boards.greenhouse.io/embed/job_app?token=1"},
     ["https://careers.test/1", "https://boards.greenhouse.io/embed/job_app?token=1"], None),
    ({}, [], None),
    ({"https://b.test/": "https://b.test/x", "https://b.test/x": "https://b.test/x"}, ["https://b.test/x"], None),      # no loop
    ({"https://b.test/": "https://short.test/1"}, ["https://short.test/1"], "linkedin")])
def test_apply_links_are_followed_to_the_form(tmp_path, hops, went, result):
    class Site:
        at, gone = "https://b.test/", []

        async def run(self, name, *a):
            return {"follow": hops.get(self.at)}

        async def goto(self, url):
            self.gone = [*self.gone, url]
            self.at = "https://www.linkedin.com/jobs/1" if "short" in url else url

        async def url(self):
            return self.at

    async def no_wait(_s):
        return None
    p = Site()
    pb = Playbook(None, scripts=None, tasks=TaskStore(tmp_path / "t.json"), bot=None, answerer=None, person=P, row=1, job={},
                  target_id="T", submit_allowed=True, sleep=no_wait)
    out = asyncio.run(pb._open_form(p))
    assert p.gone == went and (out and out.status) == result


def test_batch_goes_on_when_the_full_list_has_room_again(tmp_path):
    a = Autopilot(tmp_path, Clock())
    a.look(P, st("paused", "Row 34: 10 unfinished forms are already waiting for you. No form found.", aside=[{}] * 10))
    a = Autopilot(tmp_path, Clock())                  # kept over a restart
    for said in ("Row 35: marked Applied.", "Reached Submit (Submit application). Stopped so you can review."):
        now = st("paused", said, aside=[{}] * 9)
        a.look(P, now)
        assert a.start_due(P, now) and not a.start_due(P, {**now, "aside": [{}] * 10})
    a.started(P, now)
    assert not a.start_due(P, now)                    # it changed nothing: not pressed over and over
    a.look(P, st("running"))
    later = st("paused", "Row 40: marked Applied.", pending=3, aside=[])
    a.look(P, later)
    assert not a.start_due(P, later)                  # this time it paused for another reason
    a.look(P, st("paused", "Row 34: 10 unfinished forms are already waiting for you."))
    a.look(P, st("paused", "Batch stopped."))
    assert not a.start_due(P, st("paused", "Batch stopped.", pending=2, aside=[]))      # the user stopped it


def test_the_start_waits_for_new_bot_code_but_not_for_ever(tmp_path):
    c = Clock()
    a = Autopilot(tmp_path, c)
    assert a.load_first(P, True) and not a.load_first(P, False)
    assert a.load_first(P, True)
    c.t += LOAD_WAIT
    assert not a.load_first(P, True)


def test_a_freshly_loaded_bot_is_started_at_once(tmp_path):
    a = Autopilot(tmp_path, Clock())
    a.started(P, st())
    assert not a.start_due(P, st())
    a.bot_loaded()
    assert a.start_due(P, st())


def test_a_job_that_never_ends_does_not_hold_up_new_bot_code(tmp_path):
    c = Clock()
    a = Autopilot(tmp_path, c)
    c.t += UPDATE_WAIT
    assert not a.update_stuck(P)                       # no update waits: a long job is left alone
    a.update(P, True)
    c.t += UPDATE_WAIT - 1
    assert not a.update_stuck(P)
    c.t += 1
    assert a.update_stuck(P) and not a.update_stuck(P)            # one Stop, then time to take effect
    a.look(P, st("idle", "Stopped by user."))
    assert not a.held(P) and a.start_due(P, st("idle", "Stopped by user."))      # the agent's own Stop is no hold


def test_quick_apply_on_the_board_is_left_to_the_user(tmp_path):
    class Board:
        async def run(self, name, *a):
            return {"board": {"site": "himalayas.app", "listing": True, "quick": True, "link": ""}}

        async def url(self):
            return JOB                               # no goto, no click: the page is not touched

    pb = Playbook(None, scripts=None, tasks=TaskStore(tmp_path / "t.json"), bot=None, answerer=None, person=P, row=1,
                  job={"link": JOB}, target_id="T", submit_allowed=True)
    out = asyncio.run(pb._open_form(Board()))
    (card,) = pb.tasks.open()
    assert out.status == "handoff" and "only Quick apply on Himalayas" in card["title"] and "Submitted" in card["detail"]
    auto = Autopilot(tmp_path)
    assert not auto.retry_due(P, 1, 5.0, card)       # not after a restart either: a try could close the user's open box
    assert auto.retry_due(P, 1, 5.0, {**card, "title": "Row 1: needs you"})


@pytest.mark.parametrize("kind", ["handoff", "captcha"])
def test_a_tab_that_does_not_answer_holds_up_nothing_else(world, monkeypatch, kind):  # noqa: F811
    looks = []

    async def run(self, name, *a):
        looks.append((self.t, name))
        if self.t == "T5":
            raise TimeoutError
        return {}
    monkeypatch.setattr(orch_mod.Page, "run", run)

    async def go():
        world.orch.modes[P] = "drive"
        world.agent.tasks.add(person=P, kind=kind, title="Row 5: x", target="T5", row=5, key=row_key(P, 5))
        orch = world.orch
        assert not await orch._sent_by_user(P) and not await orch._captcha_passed(P)
        n = len(looks)
        assert n == 1 and orch._is_quiet("T5")
        orch.urls.clear()
        assert not await orch._sent_by_user(P) and not await orch._captcha_passed(P) and len(looks) == n
        orch.quiet["T5"] = 0                         # later it is looked at again
        assert not await orch._sent_by_user(P) and len(looks) == n + 1
    asyncio.run(go())


def test_the_sent_check_never_waits_in_many_steps_in_a_background_tab():
    """Chrome runs the 5th timer in a row of a tab long in the background only once a minute (Nebius, 2026-12-29)."""
    import re
    from fsoi.agent.actuator import agent_script
    looks, wait = map(int, re.search(r"document\.hidden \? \[(\d+), (\d+)\]", agent_script("confirm-check")).groups())
    assert looks - 1 < 5 and (looks - 1) * wait >= 3500          # still long enough for Workday's late dialog


@pytest.mark.parametrize("detail,again", [("Submit refused: 1 required field is empty (City).", True), ("Submit pressed, but no confirmation page seen.", False)])
def test_a_form_the_page_clearly_refused_is_tried_again_by_itself(world, detail, again):  # noqa: F811
    async def go():
        world.orch.modes[P] = "drive"
        world.orch.auto.final(P, 5)
        world.agent.tasks.add(person=P, kind="handoff", title="Row 5: 1 answer missing", detail=detail, target="T5", row=5, key=row_key(P, 5),
                              fields=[{"label": "City", "kind": "text", "options": []}] if again else [])
        await world.tick()
        assert world.calls == ([("drive", 5, True)] if again else []) and world.orch.auto.is_final(P, 5) != again
    asyncio.run(go())
