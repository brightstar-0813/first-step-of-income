"""A complete form whose tab was closed may have been sent: no Start may open and send it a second time (2026-12-27)."""
import asyncio
import time

import pytest

from fsoi.agent import mail
from fsoi.agent import orchestrator as orch_mod
from test_waiting_forms import P, world  # noqa: F401

NOW = time.time() * 1000
HOUR = 3600_000


def waiting(w, monkeypatch, *, kind="captcha", detail="A CAPTCHA is showing.", fields=None, title="needs you"):
    w.orch.set_mode(P, "drive")
    w.mails = []

    async def inbox(*a):
        return w.mails
    monkeypatch.setattr(orch_mod.mail, "inbox", inbox)

    async def bot_target(person):
        return "BOT"
    w.bot_target = bot_target
    w.agent.tasks.add(person=P, kind=kind, title=title, detail=detail, row=5, key=orch_mod.row_key(P, 5), target="T5", fields=fields)
    w.orch.handled.add((P, 5, 1))
    w.orch.auto.tried(P, 5, 1)


def test_the_sent_form_is_held_back_and_its_mail_marks_it_applied(world, monkeypatch):
    waiting(world, monkeypatch)

    async def go():
        await world.tick()
        assert world.calls == []                     # its tab is open: nothing happens
        world.closed.append("T5")
        await world.tick()
        assert world.calls == [("skipped", 5)] and [r["why"] for r in world.orch.parked.of(P)] == ["sent"] and not world.agent.tasks.open()
        world.orch.auto.ver = "new"                  # new agent code is no reason to open it again
        world.batch = "idle"
        await world.tick()
        assert ("back", 5) not in world.calls
        world.batch, world.orch.mail_at[P] = "running", 0
        world.mails = [{"from": "Acme", "subject": "Eugene, we've received your resume", "preview": "Hello", "when": NOW + 1000}]
        await world.tick()
        assert ("applied", 5) not in world.calls     # the bot's button is off while the batch runs
        world.batch = "idle"
        await world.tick()
        assert world.calls[-1] == ("applied", 5) and not world.orch.parked.of(P)
    asyncio.run(go())


@pytest.mark.parametrize("answer,back", [("Not sent, try again", True), ("I sent it", False)])
def test_without_a_mail_the_user_is_asked_once(world, monkeypatch, answer, back):
    waiting(world, monkeypatch)

    async def go():
        await world.tick()
        world.closed.append("T5")
        await world.tick()
        await world.tick()
        assert not world.agent.tasks.open()          # the mail gets half an hour first
        world.orch.parked.clock = lambda: time.time() + orch_mod.ASK_SENT_AFTER + 1
        await world.tick()
        await world.tick()
        (card,) = world.agent.tasks.open()
        assert "did you send it" in card["title"]
        await world.orch.on_answer(world.agent.tasks.answer(card["id"], answer))
        world.batch = "idle"
        await world.tick()
        assert (("back", 5) in world.calls) == back and bool(world.orch.parked.of(P)) != back
        assert not [t for t in world.agent.tasks.open() if ":sent:" in str(t["key"])]
    asyncio.run(go())


@pytest.mark.parametrize("card", [
    {"fields": [{"label": "City", "kind": "text", "options": []}]},                    # not complete: it was not sent
    {"kind": "handoff", "detail": "no application form on this page"},
    {"detail": "CAPTCHA / bot protection: the site shows a bot-check page"}])
def test_a_form_that_was_surely_not_sent_is_tried_again_as_before(world, monkeypatch, card):
    waiting(world, monkeypatch, **card)

    async def go():
        await world.tick()
        world.closed.append("T5")
        await world.tick()
        assert ("skipped", 5) not in world.calls
    asyncio.run(go())


def test_a_chrome_restart_closes_no_form_but_a_pressed_submit_is_held_even_then(world, monkeypatch):
    waiting(world, monkeypatch)

    async def go():
        world.closed.append("T5")                    # never seen open in this Chrome
        await world.tick()
        assert ("skipped", 5) not in world.calls
        world.orch.auto.final(P, 5)
        await world.tick()
        assert ("skipped", 5) in world.calls
    asyncio.run(go())


def test_the_mailbox_of_another_time_zone_makes_no_old_mail_new():
    zone = 16 * HOUR
    assert mail.hours_ahead([{"when": NOW - 5 * 60_000 + zone}, {"when": None}], NOW) == zone
    assert mail.hours_ahead([{"when": NOW - 3 * HOUR + zone}], NOW, before=zone) == zone     # a quiet inbox tells less
    assert mail.hours_ahead([{"when": NOW - HOUR}], NOW) == 0 and mail.hours_ahead([], NOW) == 0


def test_an_old_mail_from_the_other_zone_does_not_count(world, monkeypatch):
    waiting(world, monkeypatch)
    world.orch.auto.mail_ahead(P, 16 * HOUR)

    async def go():
        await world.tick()
        world.closed.append("T5")
        await world.tick()
        world.orch.parked.note(P, "https://jobs.x.test/5", since=NOW)
        for when, applied in ((NOW + 15 * HOUR, False), (NOW + 16 * HOUR + 60_000, True)):
            world.orch.mail_at[P], world.batch = 0, "idle"
            world.mails = [{"from": "Acme", "subject": "Thank you for applying", "preview": "", "when": when}]
            await world.tick()
            await world.tick()
            assert (("applied", 5) in world.calls) == applied
    asyncio.run(go())


def test_a_button_that_is_off_for_a_moment_is_pressed_again(world, monkeypatch):
    waiting(world, monkeypatch)
    skip, tries = world.mark_skipped, []

    async def off_once(*a):
        tries.append(1)
        if len(tries) == 1:
            raise RuntimeError("Mark skipped is disabled in the bot window")
        await skip(*a)
    world.mark_skipped = off_once

    async def go():
        await world.tick()
        world.closed.append("T5")
        await world.tick()
        assert ("skipped", 5) not in world.calls and not world.orch.parked.of(P)
        await world.tick()
        assert ("skipped", 5) in world.calls and len(world.orch.parked.of(P)) == 1
    asyncio.run(go())


@pytest.mark.parametrize("before", [False, True])
def test_the_users_word_holds_the_job_back_when_its_tab_is_gone(world, monkeypatch, before):
    """Wintermeyer, 2026-12-29: "Submitted" with the tab closed left the job in the queue, and the next Start would open it again."""
    waiting(world, monkeypatch, kind="handoff", detail="Tab: x", title="Row 5: only Quick apply on Himalayas")

    async def go():
        await world.tick()
        world.closed.append("T5")
        if before:                                   # an older agent only left a notice
            world.agent.tasks.close(world.agent.tasks.open()[0]["id"], "Submitted")
            world.agent.tasks.add(person=P, kind="notice", title="Row 5: tab gone", row=5, key=f"{P}:5:mark")
            await world.tick()
        else:
            await world.answer("Submitted")
        (rec,) = world.orch.parked.of(P)
        assert world.calls == [("skipped", 5)] and rec["why"] == "sent" and rec["asked"] and not world.agent.tasks.open()
        world.batch, world.orch.mail_at[P] = "idle", 0
        world.mails = [{"from": "Acme", "subject": "Thank you for applying", "preview": "", "when": NOW + 1000}]
        await world.tick()
        await world.tick()
        assert world.calls[-1] == ("applied", 5)     # only the mail marks it applied
    asyncio.run(go())


def test_after_an_unclear_submit_the_inbox_is_asked_soon_and_the_card_says_so(world, monkeypatch):
    waiting(world, monkeypatch, kind="handoff", detail="Open the screen and check it before sending again.", title="Row 5: Submit pressed, but no confirmation page seen")

    async def go():
        orch, looks = world.orch, []
        real = orch_mod.mail.inbox

        async def inbox(*a):
            looks.append(1)
            return await real(*a)
        monkeypatch.setattr(orch_mod.mail, "inbox", inbox)
        world.batch, world.mails = "idle", [{"from": "Other", "subject": "Hello", "preview": "", "when": NOW}]
        orch.auto.final(P, 5)
        aside = [{"row": 5, "at": 1}]
        assert not await orch._sent_by_mail(P, aside) and looks == [1]
        (card,) = world.agent.tasks.open()
        assert orch_mod.MAIL_NOTE in card["detail"] and "before sending again" in card["detail"]
        assert not await orch._sent_by_mail(P, aside) and looks == [1]
        orch.mail_at[P] -= orch_mod.MAIL_SOON + 1            # two minutes on, not ten
        await orch._sent_by_mail(P, aside)
        assert looks == [1, 1]
        orch.auto.clock = lambda: time.time() + orch_mod.ASK_SENT_AFTER + 1
        orch.mail_at[P] = 0
        await orch._sent_by_mail(P, aside)
        (card,) = world.agent.tasks.open()
        assert orch_mod.NO_MAIL_NOTE in card["detail"] and orch_mod.MAIL_NOTE not in card["detail"]
        assert world.calls == [] and orch.auto.is_final(P, 5)        # no mail is no proof: nothing is sent again
        world.mails, orch.mail_at[P] = [{"from": "Acme", "subject": "Thank you for applying", "preview": "", "when": NOW + 1000}], 0
        assert await orch._sent_by_mail(P, aside)
        await orch.running[P]
        assert world.calls == [("applied", 5)]
    asyncio.run(go())
