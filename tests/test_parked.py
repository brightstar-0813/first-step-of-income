"""Jobs that need an answer leave the queue, their questions stand on one card, and an answer brings them back."""
import asyncio
from types import SimpleNamespace

from fsoi.agent import orchestrator as orch_mod
from fsoi.agent.answers import Facts
from fsoi.agent.parked import Parked
from test_waiting_forms import P, World, world  # noqa: F401

Q = {"label": "Do you agree not to use AI in interviews?", "kind": "radio", "options": ["I agree"]}


def asks(w, monkeypatch, fields=(Q,), status="question"):
    class Asking:
        def __init__(self, *a, row, **kw):
            self.row = row

        async def run(self):
            w.calls.append(("drive", self.row))
            w.agent.tasks.add(person=P, kind=status, title="t", detail="d", row=self.row, key=orch_mod.row_key(P, self.row), target="T5", fields=list(fields))
            return SimpleNamespace(status=status, detail="d", as_dict=dict)
    monkeypatch.setattr(orch_mod, "Playbook", Asking)
    w.orch.set_mode(P, "drive")


def test_a_question_does_not_stop_the_batch_and_its_answer_brings_the_job_back(world, monkeypatch):
    asks(world, monkeypatch)

    async def go():
        await world.tick()
        assert ("skipped", 5) in world.calls and world.closed == ["T5"]
        (card,) = world.agent.tasks.open()
        assert card["key"] == f"{P}:facts" and card["row"] is None and [f["label"] for f in card["fields"]] == [Q["label"]]
        world.batch = "idle"
        await world.tick()
        assert ("back", 5) not in world.calls                          # not answered yet
        Facts.save_answers(world.agent.cfg.home, P, {Q["label"]: "I agree"})
        await world.orch.on_answer(world.agent.tasks.answer(card["id"], "Answers saved (1)"))
        world.batch = "running"
        await world.tick()
        assert ("back", 5) not in world.calls                          # its button is off while the batch runs
        world.batch = "idle"
        await world.tick()
        assert world.calls.count(("back", 5)) == 1 and not world.orch.parked.of(P)
        assert world.orch.auto.start_due(P, {"batch": "idle", "by": {}})      # the job alone is a reason to start
    asyncio.run(go())


def test_skip_these_jobs_leaves_them_out(world, monkeypatch):
    asks(world, monkeypatch)

    async def go():
        await world.tick()
        await world.orch.on_answer(world.agent.tasks.answer(world.agent.tasks.open()[0]["id"], "Skip these jobs"))
        world.batch = "idle"
        await world.tick()
        assert ("back", 5) not in world.calls and not world.orch.parked.of(P)
        assert not [t for t in world.agent.tasks.open() if t["kind"] == "question"]
    asyncio.run(go())


def test_a_known_answer_that_does_not_go_in_waits_for_new_code_and_never_loops(world, monkeypatch):
    asks(world, monkeypatch)
    Facts.save_answers(world.agent.cfg.home, P, {Q["label"]: "I agree"})

    async def go():
        await world.tick()
        assert [r["why"] for r in world.orch.parked.of(P)] == ["gap"]
        world.batch = "idle"
        await world.tick()
        assert ("back", 5) not in world.calls
        world.orch.auto.ver = "new"
        await world.tick()
        assert ("back", 5) in world.calls
    asyncio.run(go())


def test_a_form_that_may_be_sent_or_has_a_captcha_is_never_parked(world):
    a = world.orch.auto
    for _ in range(3):
        a.tried(P, 5, 1)
    card = {"kind": "handoff", "title": "no form", "detail": "no form"}
    assert a.spent(P, 5, 1, card)
    assert not a.spent(P, 5, 1, {**card, "detail": "Submit was clicked but no confirmation"}) and not a.spent(P, 5, 1, {**card, "kind": "captcha"})
    a.final(P, 5)
    assert not a.spent(P, 5, 1, card)


def test_one_question_of_many_jobs_is_asked_once(tmp_path):
    p = Parked(tmp_path)
    for n in (1, 2):
        p.add(P, {"csvRow": n, "link": f"https://x/{n}", "company": "A", "title": "B"}, "question", fields=[Q])
    assert len(Parked(tmp_path).questions(P)) == 1 and len(p.ready(P, {"do you agree not to use ai in interviews": "x"}, "v")) == 2
