"""Open questions go through the bot's Apply Assist; a true story comes back only as a draft for the person."""
import asyncio

import pytest

from fsoi.agent import botcontrol as bc
from fsoi.agent.answers import Answerer, Facts
from fsoi.agent.playbook import Playbook
from fsoi.agent.tasks import TaskStore

STORY = "Tell us about a real bug you fixed. What was it?*"
WHY = "Why do you want this job?*"


class FormPage:
    def __init__(self, label):
        self.f = {"i": 0, "label": label, "kind": "textarea", "required": True, "empty": True, "options": None}

    async def fields(self):
        return {"fields": [dict(self.f)]}

    async def run(self, name, *a):
        return {"text": "job"} if name == "page-text" else {}

    async def click_field(self, i, option=None):
        return True

    async def select_all(self):
        pass

    async def type_text(self, text):
        self.f.update(empty=False, text=text)


class Bot:
    def __init__(self, answer):
        self.answer, self.asked = answer, []

    async def assist(self, person, question, *, company, title):
        self.asked.append((question, company))
        return self.answer


async def _no_sleep(_):
    pass


def book(tmp_path, bot):
    pb = Playbook(None, scripts=None, tasks=TaskStore(tmp_path / "t.json"), bot=bot, answerer=Answerer(Facts({})), person="p", row=1,
                  job={"company": "Acme", "title": "Engineer"}, target_id="T", submit_allowed=True, sleep=_no_sleep)

    async def closed(p):
        pass
    pb._close_menu = closed
    return pb


def test_an_open_question_is_filled_in_and_a_story_waits_as_a_draft(tmp_path):
    bot = Bot("Because.")
    page = FormPage(WHY)
    assert asyncio.run(book(tmp_path, bot)._fill_rest(page, "https://x.test/")) is None
    assert page.f["text"] == "Because." and bot.asked == [(WHY, "Acme")]
    page, pb = FormPage(STORY), book(tmp_path, bot)
    for _ in range(2):                               # the second try keeps the draft and asks nothing again
        out = asyncio.run(pb._fill_rest(page, "https://x.test/"))
        assert out.status == "question" and page.f["empty"]
    card = pb.tasks.open("p")[0]
    assert card["fields"][0]["draft"] == "Because." and len(bot.asked) == 2


def test_no_answer_becomes_a_question(tmp_path):
    out = asyncio.run(book(tmp_path, Bot(""))._fill_rest(FormPage(WHY), "https://x.test/"))
    assert out.status == "question"


@pytest.mark.parametrize("start,answer,last,want", [
    ({}, "I like Acme.", "Acme", "I like Acme."),
    ({}, "I admire Globex a lot.", "Globex", ""),            # the job the batch worked on last
    ({"question": "the user types"}, "x", "Acme", ""),
    ({"busy": True}, "x", "Acme", ""),
])
def test_apply_assist_box(monkeypatch, start, answer, last, want):
    st = {"found": True, "open": False, "question": "", "answer": "", "busy": False, **start}
    clicks = []

    class Popup:
        def __init__(self, *a, **k): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *a): pass
        async def run(self, name, *a): return dict(st)
        async def locate(self, **q): return {"found": True}
        async def type_text(self, t): st["question"] = t

        async def click(self, *, css):
            clicks.append(css)
            if css == "#customQaGenerate":
                st["answer"] = answer
            if css == "#customQaClear":
                st.update(question="", answer="")
            return {"clicked": True}
    monkeypatch.setattr(bc, "Page", Popup)
    monkeypatch.setattr(bc.asyncio, "sleep", _no_sleep)
    ctl = bc.BotControl.__new__(bc.BotControl)
    ctl.cdp, ctl._lock = None, lambda person: None

    async def target(person): return "T"

    async def extra(person): return {"lastCompany": last}
    ctl.bot_target, ctl.extra = target, extra
    assert asyncio.run(ctl.assist("p", WHY, company="Acme", title="Engineer")) == want
    assert (clicks == []) if start else clicks[-1] == "#customQaClear"
