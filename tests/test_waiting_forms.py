"""Forms the bot could not finish: one card each, saved answers, and what the user's click does."""
import asyncio
from types import SimpleNamespace

import pytest

from fsoi.agent import orchestrator as orch_mod
from fsoi.agent.answers import Answer, Answerer, Ask, Facts, ai_use_statement, clear_choice, degree_choice, norm
from fsoi.agent.autopilot import RETRY_AFTER
from fsoi.agent.guards import PersonPolicy
from fsoi.agent.lock import OperatorLocks
from fsoi.agent.orchestrator import Orchestrator, find_apply_target, posting
from fsoi.agent.playbook import ROW_OPTIONS, Playbook, card_fields
from fsoi.agent.tasks import TaskStore

P = "person-a"
CITY = {"i": 0, "kind": "combobox", "label": "Open to relocate?", "required": True, "empty": True, "options": []}
FIELDS = [CITY, {"i": 1, "kind": "file", "label": "Resume", "required": True, "empty": True},
          {"i": 2, "kind": "text", "label": "Nickname", "required": False, "empty": True}]


class World:
    """The bot, one apply tab per row and the calls made on them."""
    def __init__(self, tmp_path, mode="observe"):
        self.calls, self.closed, self.sent = [], [], {}
        self.rows = {5: {"csvRow": 5, "company": "Acme", "title": "Engineer", "link": "https://jobs.x.test/5", "aside": True,
                         "error": "A required answer is missing"}}
        self.batch, self.status = "running", "Generating"
        self.urls = {"T5": "https://jobs.x.test/5"}
        cfg = SimpleNamespace(home=tmp_path, orchestrator_default=mode, extension_id="ext")
        self.agent = SimpleNamespace(cfg=cfg, tasks=TaskStore(tmp_path / "tasks.json"), policy=PersonPolicy([P]), cdp=self,
                                     scripts=None, locks=OperatorLocks(tmp_path), screen=None, botcontrol=lambda: self,
                                     event=lambda *a: None, llm_for=lambda x: None)
        self.orch = Orchestrator(self.agent)

    async def targets(self):
        return [{"type": "page", "targetId": t, "url": u} for t, u in self.urls.items() if t not in self.closed]

    async def extra(self, person, row=None):
        held = [{"url": self.urls[f"T{row}"]}] if f"T{row}" in self.urls else []
        return {"batch": self.batch, "status": self.status, "row": self.rows.get(row), "heldTabs": held, "submit": True,
                "statusRow": int(self.status.split()[1][:-1]) if self.status.startswith("Row ") else None}

    async def mark_applied(self, person, row, confirmed):
        assert confirmed
        self.calls.append(("applied", row))
        self.rows[row]["applied"] = True
        return {"applied": True}

    async def mark_skipped(self, person, row, reason=""):
        self.calls.append(("skipped", row))
        self.rows[row].update(hand=True, aside=False)

    async def undo_skip(self, person, row, link):
        self.calls.append(("back", row))
        self.rows[row]["hand"] = False
        return True

    async def start(self, person, reviewed):
        self.calls.append(("start",))
        return {"batch": "running"}

    async def tick(self):
        aside = [{"row": r, "at": 1} for r, j in self.rows.items() if j.get("aside") and not j.get("applied")]
        await self.orch.tick({"bots": [{"person": P, "enabled": True,
                                        "state": {"batch": self.batch, "status": self.status, "aside": aside}}]})
        if P in self.orch.running:
            await self.orch.running[P]

    async def answer(self, text):
        t = self.agent.tasks.answer(self.agent.tasks.open()[0]["id"], text)
        await self.orch.on_answer(t)
        await self.orch.running[P]


@pytest.fixture
def world(tmp_path, monkeypatch):
    w = World(tmp_path)

    class FakePage:
        def __init__(self, cdp, target, **kw):
            self.t = target

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            pass

        async def fields(self):
            return {"fields": [] if w.sent.get(self.t) else FIELDS}

        async def run(self, name, *a):
            if name == "confirm-check":
                return w.sent.get(self.t) or {}
            return {}

        async def close(self):
            w.closed.append(self.t)

    class FakePlaybook:
        def __init__(self, *a, row, panel, answerer, **kw):
            self.row, self.panel, self.answerer = row, panel, answerer

        async def run(self):
            w.calls.append(("drive", self.row, self.panel))
            return SimpleNamespace(status="applied", detail="", as_dict=dict)

    async def now(s):
        pass
    monkeypatch.setattr(orch_mod, "Page", FakePage)
    monkeypatch.setattr(orch_mod, "Playbook", FakePlaybook)
    monkeypatch.setattr(orch_mod, "asyncio", SimpleNamespace(Lock=asyncio.Lock, Task=asyncio.Task, create_task=asyncio.create_task, sleep=now))
    return w


def test_observe_shows_one_card_and_touches_nothing(world):
    async def go():
        await world.tick()
        await world.tick()
        (t,) = world.agent.tasks.open()
        assert t["target"] == "T5" and t["options"] == ROW_OPTIONS and "1 answer missing" in t["title"]
        assert [f["label"] for f in t["fields"]] == ["Open to relocate?"] and "required file" in t["detail"]
        assert world.calls == [] and world.closed == []
        await world.answer("Answers saved (1)")                       # the user's go, in observe too
        assert world.calls == [("drive", 5, False)]                   # batch is running: nothing to resume
    asyncio.run(go())


def test_drive_works_on_the_form_before_asking(world):
    async def go():
        world.orch.set_mode(P, "drive")
        await world.tick()
        await world.tick()
        assert world.calls == [("drive", 5, True)] and world.agent.tasks.open() == []
    asyncio.run(go())


def test_submitted_needs_the_confirmation_page_and_resumes_a_batch_paused_on_the_row(world):
    async def go():
        world.rows[5]["aside"] = False
        world.batch, world.status = "paused", "Row 5: a required answer is missing. Batch paused"
        await world.tick()
        await world.answer("Submitted")
        assert world.calls == [] and "no confirmation page" in world.agent.tasks.open()[0]["detail"]
        world.sent["T5"] = {"confirmed": True, "text": "Thank you for applying"}
        await world.answer("Submitted")
        assert world.calls == [("applied", 5), ("start",)] and world.closed == ["T5"] and world.agent.tasks.open() == []
    asyncio.run(go())


def test_a_form_the_user_sent_is_closed_without_asking(world):
    async def go():
        await world.tick()
        world.batch, world.status = "paused", "Paused by you"
        world.sent["T5"] = {"confirmed": True, "text": "Thank you for your interest in Acme"}
        world.urls["T5"] += "/info"
        await world.tick()
        assert world.calls == []                                      # said in many postings: not enough
        world.sent["T5"] = {"confirmed": True, "text": "Thank you for applying"}
        await world.tick()
        assert world.calls == []                                      # same address: not looked at again
        world.urls["T5"] += "/confirmation"
        await world.tick()
        assert world.calls == [("applied", 5)] and world.agent.tasks.open() == []      # the user's own pause stays
    asyncio.run(go())


def test_skip_closes_the_tab_and_a_full_waiting_list_resumes(world):
    async def go():
        await world.tick()
        world.batch, world.status = "paused", "Row 9: 10 unfinished forms are already waiting for you. Batch paused"
        await world.answer("Skip row")
        assert world.calls == [("skipped", 5), ("start",)] and world.closed == ["T5"]
    asyncio.run(go())


def test_card_closes_when_the_row_is_done_in_the_bot(world):
    async def go():
        await world.tick()
        world.rows[5]["applied"] = True
        await world.tick()
        assert world.agent.tasks.open() == [] and world.calls == []
        assert world.closed == ["T5"]                                 # applied, whoever sent it: its tab goes too
    asyncio.run(go())


def test_only_tabs_of_the_applied_row_close(world):
    async def go():
        await world.tick()
        plain, real = world.targets, world.extra
        world.urls.update(T6="https://jobs.x.test/6", mail="https://outlook.live.com/mail", form="https://ats.test/f", notes="https://notes.test/")

        async def targets():
            return [{**t, "openerId": None if t["targetId"] in ("T5", "T6") else "T5"} for t in await plain()]
        world.targets = targets
        assert not await world.orch._close_sent(P, 5, "T5") and world.closed == []       # not applied
        await world.tick()
        assert world.calls == []
        world.sent["form"] = {"confirmed": True, "text": "Thank you for applying"}
        world.urls["form"] += "/done"
        await world.tick()                                            # sent by the user in the tab that Apply opened
        assert world.calls == [("applied", 5)] and sorted(world.closed) == ["T5", "form"]

        async def held_by_other(person, row=None):
            return {**await real(person, row), "otherHeld": [world.urls["T6"]]}
        world.extra = held_by_other
        assert await world.orch._close_sent(P, 5, "T6") and "T6" not in world.closed
    asyncio.run(go())


def test_set_aside_row_never_borrows_another_rows_tab():
    tabs = [{"type": "page", "targetId": "G", "url": "https://jobs.x.test/other"}]
    row = {"link": "https://jobs.x.test/5"}
    assert find_apply_target(tabs, {"row": {**row, "aside": True}}, "ext") is None
    assert find_apply_target(tabs, {"row": row, "otherHeld": ["https://jobs.x.test/other"]}, "ext") is None
    assert find_apply_target(tabs, {"row": row}, "ext") == "G"


def test_an_answer_is_saved_once_and_reused_for_that_question_only(tmp_path):
    (tmp_path / "people").mkdir()
    (tmp_path / "people" / f"{P}.toml").write_text('sms_consent = "No"  # mine\n', encoding="utf-8")
    assert Facts.save_answers(tmp_path, P, {"Open to relocate?*": "Yes, for the right role", "x": " "}) == 1
    Facts.save_answers(tmp_path, P, {"Gender": "Female"})
    a = Answerer(Facts.load(tmp_path, P))
    got = a.decide({"label": "Open to relocate?", "kind": "combobox", "options": ["Yes", "Yes, for the right role", "No"]})
    assert isinstance(got, Answer) and got.option == 1 and got.source == "you"
    assert isinstance(a.decide({"label": "Open to relocate to Mars?", "kind": "combobox", "options": ["Yes", "No"]}), Ask)
    assert a.decide({"label": "Gender", "kind": "select", "options": ["Male", "Female"]}).option == 1
    assert "# mine" in (tmp_path / "people" / f"{P}.toml").read_text(encoding="utf-8")
    with pytest.raises(ValueError):
        Facts.save_answers(tmp_path, "../x", {"a b": "c"})


def test_card_fields_offer_no_placeholder_and_no_decline():
    got = card_fields([{"label": "Gender", "kind": "select", "options": ["Select...", "Male", "Prefer not to say"]},
                       {"label": "Sexual orientation", "kind": "select", "options": ["Gay", "Prefer not to say"]},
                       {"label": "Resume", "kind": "file"}, {"label": " * ", "kind": "text"}])
    assert [f["options"] for f in got] == [["Male"], ["Gay", "Prefer not to say"]]


def test_relocation_is_answered_from_the_one_time_setting_and_never_claims_more():
    f = {"label": "Are you based in the Bay Area? If not, would you relocate?", "kind": "combobox"}
    based = ["Yes, I live there", "I would relocate", "I would not relocate"]
    pick = lambda v, o: Answerer(Facts({"relocate": v})).decide({**f, "options": o})
    assert pick("yes", based).option == 1 and pick("no", based).option == 2
    assert pick("yes", ["Yes", "No"]).option == 0 and pick("no", ["Yes", "No"]).option == 1
    assert isinstance(pick("yes", ["Yes, I live there", "Maybe later", "No"]), Ask)
    assert isinstance(Answerer(Facts()).decide({**f, "options": based}), Ask)
    assert clear_choice(["Yes, I am authorized", "No, I am not"], "yes") == 0
    assert clear_choice(["Yes, I live there", "I would relocate", "No"], "Yes") is None


def test_dropdown_option_is_read_and_clicked_never_guessed():
    class Menu:
        def __init__(self, opts):
            self.opts, self.clicked = opts, None

        async def run(self, name):
            return {"open": False, "options": [{"text": t, "x": i, "y": 0, "inView": True} for i, t in enumerate(self.opts)]}

        async def type_text(self, t):
            pass

        async def click_at(self, x, y):
            self.clicked = self.opts[x]

    async def now(s):
        pass
    pb = Playbook(None, scripts=None, tasks=None, bot=None, answerer=None, person=P, row=1, job={}, target_id="T",
                  submit_allowed=False, sleep=now)
    m = Menu(["Yes, I am", "No, I am not"])
    assert asyncio.run(pb._pick(m, "No")) and m.clicked == "No, I am not"
    m = Menu(["Within 25 miles", "Farther away"])
    assert not asyncio.run(pb._pick(m, "Yes")) and m.clicked is None


def test_reading_a_dropdown_stops_when_its_menu_stays_open_or_the_form_changes():
    class Form:
        def __init__(self, closes=True, changes=False):
            self.open, self.closes, self.changes, self.empty, self.keys = False, closes, changes, True, []

        async def fields(self):
            return {"fields": [{"i": 0, "kind": "combobox", "label": "Gender", "required": True, "empty": self.empty}]}

        async def click_field(self, i):
            self.open = True
            return True

        async def run(self, name):
            return {"open": self.open, "x": 1, "y": 1, "options": [{"text": "A"}, {"text": "B"}] if self.open else []}

        async def click_at(self, x, y):
            self.open, self.empty = not self.closes, not self.changes

        async def key(self, k):
            self.keys.append(k)

    async def now(s):
        pass
    pb = Playbook(None, scripts=None, tasks=None, bot=None, answerer=None, person=P, row=1, job={}, target_id="T",
                  submit_allowed=False, sleep=now)
    f = {"i": 0, "kind": "combobox", "label": "Gender"}
    ok = Form()
    assert asyncio.run(pb._menu(ok, f)) == ["A", "B"] and ok.keys == []
    with pytest.raises(RuntimeError, match="does not close"):
        asyncio.run(pb._menu(Form(closes=False), f))
    with pytest.raises(RuntimeError, match="form changed"):
        asyncio.run(pb._menu(Form(changes=True), f))


def test_the_bots_autofill_is_pressed_only_on_a_tab_it_holds():
    class Tab:
        def __init__(self):
            self.clicked, self.open, self.looks = [], False, 0

        async def panel(self):
            self.looks += 1
            busy = "autofillBtn" in self.clicked and self.looks < 6
            return {"panelShell": {"hidden": not self.open}, "autofillBtn": {"disabled": busy}, "resultBanner": {"text": "9 filled"}}

        async def click_panel(self, name):
            self.clicked.append(name)
            self.open = name != "collapseBtn"
            return True

    async def no_wait(_s):
        return None

    def run(held):
        p = Tab()
        pb = Playbook(None, scripts=None, tasks=None, bot=None, answerer=None, person=P, row=1, job={}, target_id="T",
                      submit_allowed=True, held=held, sleep=no_wait)
        asyncio.run(pb._panel(p))
        return p.clicked, pb.steps
    assert run(False) == ([], [])
    assert run(True) == (["panelTab", "autofillBtn", "collapseBtn"], ["panel Autofill: 9 filled"])


def test_the_agent_never_says_that_no_ai_was_used():
    text = ("Please indicate 'Yes' if you have read and agree to the following statement: As an applicant for employment, I acknowledge and "
            "agree that I have not, and I will not, use AI tools during the application and interview process.*")
    f = {"label": text[:160], "full": text, "kind": "combobox", "options": ["Yes", "No"]}
    ok = {"accept_agreements": True}
    got = Answerer(Facts(ok)).decide(f)
    assert isinstance(got, Ask) and got.category == "ai_use" and card_fields([f])[0]["full"] == text
    assert Answerer(Facts(ok, {norm(f["label"]): "No"})).decide(f).option == 1        # the user's own answer
    assert isinstance(Answerer(Facts(ok)).decide({"label": "I agree*", "kind": "checkbox", "options": ["My answers were not written by AI"]}), Ask)
    assert not ai_use_statement("How have you used AI tools at work?")


def test_an_ai_statement_the_bot_ticked_is_not_sent(tmp_path, monkeypatch):
    f = {"i": 0, "kind": "radio", "label": "I did not use AI for this application", "options": ["Yes", "No"], "required": True, "empty": False}

    class Tab:
        async def fields(self):
            return {"fields": [f]}

        async def run(self, name, *a):
            return {}

    def left(saved):
        pb = Playbook(None, scripts=None, tasks=TaskStore(tmp_path / "t.json"), bot=None, answerer=Answerer(Facts({}, saved)), person=P,
                      row=1, job={}, target_id="T", submit_allowed=True)
        return asyncio.run(pb._fill_rest(Tab(), "https://jobs.x.test/1"))
    assert left({}).status == "question"
    done = []

    async def put(self, p, field, ans):
        done.append(ans.value)
        return True
    monkeypatch.setattr(Playbook, "_apply", put)
    assert left({norm(f["label"]): "No"}) is None and done == ["No"]          # the user's answer replaces the bot's


def test_a_panel_from_before_a_bot_update_gets_a_fresh_tab():
    class Tab:
        said, went = "BrightStar was reloaded \u2014 reload this tab (F5), then click Autofill again.", []

        async def panel(self):
            return {"panelShell": {"hidden": False}, "autofillBtn": {"disabled": False}, "resultBanner": {"text": self.said}}

        async def click_panel(self, name):
            return True

        async def run(self, name, *a):
            return {"inputs": 3}

        async def url(self):
            return "https://jobs.x.test/1"

        async def goto(self, url):
            self.went, self.said = [*self.went, url], "9 filled"

    async def no_wait(_s):
        return None
    p = Tab()
    pb = Playbook(None, scripts=None, tasks=None, bot=None, answerer=None, person=P, row=1, job={}, target_id="T", submit_allowed=True,
                  held=True, sleep=no_wait)
    asyncio.run(pb._panel(p))
    assert p.went == ["https://jobs.x.test/1"] and pb.steps[-1] == "panel Autofill: 9 filled"


def test_contact_consent_phone_type_and_former_employer():
    a = Answerer(Facts({"sms_consent": "No", "profile": {"phone": "1", "employer": "Google DeepMind"}}))
    yn = {"kind": "radio", "options": ["Yes", "No"]}
    assert a.decide({"label": "I agree that Acme may contact me via email, SMS or WhatsApp", **yn}).option == 1
    assert a.decide({"label": "Phone Device Type*", "kind": "combobox", "options": ["Home", "Mobile"]}).option == 1
    q = {"label": "Have you previously worked full time at Acme or been contracted by Acme?", **yn}
    assert a.decide(q, company="Acme").option == 1
    assert isinstance(a.decide(q, company="Google"), Ask)


def test_a_true_story_is_never_made_up():
    llm = SimpleNamespace(open_answer=lambda **k: "Once upon a time")
    a = Answerer(Facts({}), llm=llm, profile_summary="Engineer")
    for q in ("Tell us about a real security bug you found or fixed.", "Describe a time when you disagreed with your manager"):
        assert isinstance(a.decide({"label": q, "kind": "textarea"}), Ask), q
    assert a.decide({"label": "Tell us about your interest in this role", "kind": "textarea"}).source == "llm"


def test_long_agreements_follow_the_users_decision():
    a, ask = Answerer(Facts({"accept_agreements": True, "sponsorship": "No"})), Answerer(Facts({"sponsorship": "No"}))
    long = "By clicking accept, you agree that any disputes related to your application " + "and hiring " * 12
    box = {"label": long[:160], "full": long + "shall be submitted to binding arbitration", "kind": "checkbox", "options": ["Accept"]}
    assert a.decide(box).option == 0 and isinstance(ask.decide(box), Ask)
    rely = {"label": "I understand that Acme relies on my answers about work authorization and sponsorship. If any answer is inaccurate",
            "kind": "combobox", "options": ["I do not agree", "I acknowledge and agree"]}
    assert a.decide(rely).option == 1
    work = {"label": "Are you authorized to work here?", "full": "Are you authorized to work here? I certify that my answer is true",
            "kind": "combobox", "options": ["Yes", "No"]}
    assert isinstance(Answerer(Facts({"accept_agreements": True, "work_authorized": "No"})).decide({**work, "label": work["label"]}), Answer)
    assert Answerer(Facts({"accept_agreements": True, "work_authorized": "No"})).decide(work).option == 1
    sign = {"label": "I certify that all information is correct. Please sign by typing your name", "kind": "text"}
    assert isinstance(a.decide(sign), Ask)                        # no name in the facts
    named = Answerer(Facts({"accept_agreements": True, "profile": {"name": "Test Person"}}))
    assert named.decide(sign).value == "Test Person"


def test_a_visa_status_question_gets_the_status():
    a = Answerer(Facts({"sponsorship": "No", "citizenship": "US Citizen"}))
    ask = lambda label, **kw: a.decide({"label": label, "kind": "text", **kw})
    assert ask("What is your current work visa status?*").value == "US Citizen"
    assert ask("Do you require visa sponsorship?", options=["Yes", "No"]).option == 1
    assert ask("Will you need sponsorship for visa status?").value == "No"
    assert isinstance(Answerer(Facts({"sponsorship": "No"})).decide({"label": "Visa status", "kind": "text"}), Ask)


def test_several_boxes_study_years_and_languages():
    pr = {"schoolStart": "2001", "schoolEnd": "2005", "languages": "Python, C++, Java, Go, SQL, JavaScript"}
    boxes = {"label": "Preferred languages (select up to 5)", "kind": "checkbox", "options": ["C", "C++", "Go", "Java", "JavaScript", "Python", "SQL", "None"]}
    a = Answerer(Facts({"profile": pr}))
    assert a.decide(boxes).options == [5, 1, 3, 2, 6]
    assert Answerer(Facts({"profile": pr}, {norm(boxes["label"]): "Go | C"})).decide(boxes).options == [0, 2]
    areas = {"label": "Which areas do you know?", "kind": "checkbox", "options": ["Data", "Networks", "Graphics"]}
    assert isinstance(a.decide(areas), Ask)
    assert Answerer(Facts({}, {norm(areas["label"]): "Data | Graphics"})).decide(areas).options == [0, 2]
    assert isinstance(Answerer(Facts({}, {norm(areas["label"]): "Data | Cooking"})).decide(areas), Ask)
    year = {"label": "Start date year*", "kind": "text"}
    assert a.decide({**year, "section": "education"}).value == "2001"
    assert isinstance(Answerer(Facts()).decide({**year, "section": "education"}), Ask)


def test_a_degree_is_matched_by_its_kind():
    opts = ["Associate's Degree", "Doctor of Medicine (M.D.)", "Doctor of Philosophy (Ph.D.)", "Master of Business Administration (M.B.A.)",
            "Master's Degree"]
    pick = lambda v: degree_choice(opts, v)
    assert (pick("PhD, Physics"), pick("MS in CS"), pick("MBA"), pick("Bachelor of Arts"), pick("Certificate")) == (2, 4, 3, None, None)
    a = Answerer(Facts({"profile": {"degree": "PhD, Physics", "major": "Physics"}}))
    assert a.decide({"label": "Degree*", "kind": "combobox", "options": opts}).option == 2
    assert a.decide({"label": "Discipline*", "kind": "combobox", "options": ["Art", "Physics"]}).option == 1


def test_a_rebuilt_card_keeps_what_was_known(world, monkeypatch):
    page, account = {}, {"account": True, "url": "https://ats.test/sign-up"}

    async def run(self, name, *a):
        return page if name == "form-summary" else {}
    monkeypatch.setattr(orch_mod.Page, "run", run)

    def card():
        (t,) = world.agent.tasks.open()
        return t

    async def go():
        await world.tick()
        t = card()
        world.agent.tasks.add(person=P, kind="question", title="x", key=t["key"], row=5, target="T5",
                              fields=[{**t["fields"][0], "options": ["Yes", "No"]}])
        await world.orch._card(P, 5)
        assert card()["fields"][0]["options"] == ["Yes", "No"]        # a closed dropdown shows none
        page.update(account)
        await world.orch._card(P, 5)                                  # the sign-up page's own fields are no questions
        assert card()["title"].endswith("ats.test needs an account") and card()["fields"] == [] and "sign in" in card()["detail"]
        page.clear()
        await world.orch._card(P, 5)
        assert "1 answer missing" in card()["title"]
    asyncio.run(go())


def test_other_tabs_of_a_sent_job_close_too(world):
    wd = "https://acme.wd1.myworkdayjobs.com/Careers/job/Remote/Engineer_R0014963"
    assert posting(wd) == posting(wd + "/apply/applyManually") != posting(wd.replace("963", "964") + "/apply")
    ats = "https://jobs.x.test/Careers/ApplicationMethods?jobId="
    assert posting(ats + "47642") == posting(ats + "47642&utm_source=board") != posting(ats + "47643")
    assert posting("https://jobs.x.test/careers") is None and posting("https://jobicy.com/my-profile") is None

    async def go():
        world.urls.update(copy=wd, other=wd.replace("963", "964"), list="https://acme.wd1.myworkdayjobs.com/Careers")
        await world.orch._close_copies(P, 5, wd + "/apply/applyManually")
        assert world.closed == ["copy"]
        await world.orch._close_copies(P, 5, "https://jobs.x.test/careers")
        assert world.closed == ["copy"]
    asyncio.run(go())


def test_a_row_the_batch_paused_on_is_tried_again(world):
    async def go():
        world.rows[5]["aside"] = False
        world.batch, world.status = "paused", "Row 5: No application tab found. Batch paused"
        world.orch.set_mode(P, "drive")
        clock = [1000.0]
        world.orch.auto.clock = lambda: clock[0]
        await world.tick()
        n = len([c for c in world.calls if c[0] == "drive"])
        world.agent.tasks.add(person=P, kind="handoff", title="Row 5: agent error", detail="TimeoutError", options=ROW_OPTIONS,
                              target="T5", row=5, key=f"{P}:5:form")
        await world.tick()
        assert n == 1 and len([c for c in world.calls if c[0] == "drive"]) == 1      # not at once
        clock[0] += RETRY_AFTER
        await world.tick()
        assert len([c for c in world.calls if c[0] == "drive"]) == 2
    asyncio.run(go())


def test_a_sleeping_tab_with_a_new_number_is_found_by_its_title():
    tab = {"type": "page", "targetId": "W", "url": "https://apply.x.test/j/19922D85BD/apply/", "title": "Machine Learning Engineer, AI Expert - Weekday AI - Application"}
    row = {"link": "https://board.test/1", "aside": True, "company": "Weekday, Inc.", "title": "Machine Learning Engineer, AI Expert"}
    assert find_apply_target([tab], {"row": row}, "ext") == "W"
    assert find_apply_target([tab], {"row": row, "otherHeld": [tab["url"]]}, "ext") is None
    assert find_apply_target([tab, {**tab, "targetId": "V"}], {"row": row}, "ext") is None       # two of them: unclear
    assert find_apply_target([tab], {"row": {**row, "company": "Acme"}}, "ext") is None


def test_the_row_it_paused_on_is_kept_when_the_status_line_changes(world):
    async def go():
        world.rows[5]["aside"] = False
        world.batch, world.status = "paused", "Row 5: No application tab found. Batch paused"
        await world.tick()
        world.status = "Reached Submit (Submit application). Stopped so you can review."
        await world.tick()
        assert world.orch.auto.paused_on(P) == 5 and len(world.agent.tasks.open()) == 1
        world.orch.set_mode(P, "drive")
        world.orch.seen.clear()
        await world.tick()
        assert world.calls == [("drive", 5, True), ("start",)]        # sent: the batch goes on
        world.batch = "running"
        await world.tick()
        assert world.orch.auto.paused_on(P) is None
    asyncio.run(go())



def test_a_site_that_wants_the_phone_verified_gets_one_card_and_the_batch_goes_on(world, tmp_path, monkeypatch):
    class Wall:
        pressed = []

        async def front(self):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            pass

        async def run(self, name, *a):
            return {"url": "https://www.board.test/job/7", "inputs": 0, "phoneCheck": True} if name == "form-summary" else {}

        async def click(self, **q):
            self.pressed.append(q)
            return {"found": True, "clicked": True}
    store = TaskStore(tmp_path / "phone.json")
    monkeypatch.setattr("fsoi.agent.playbook.Page", lambda *a, **k: Wall())
    for row in (39, 41):
        pb = Playbook(None, scripts=None, tasks=store, bot=None, answerer=None, person=P, row=row, job={}, target_id="T", submit_allowed=True)
        assert asyncio.run(pb.run()).detail == "phone check"
    (card,) = store.open()
    assert "board.test" in card["title"] and card.get("row") is None and Wall.pressed == []

    async def go():
        world.rows[5]["aside"] = False
        world.batch, world.status = "paused", "Row 5: No application tab found. Batch paused"
        world.orch.set_mode(P, "drive")

        class Wants:
            def __init__(self, *a, **kw):
                pass

            async def run(self):
                return SimpleNamespace(status="handoff", detail="phone check", as_dict=dict)
        monkeypatch.setattr(orch_mod, "Playbook", Wants)
        await world.tick()
        assert world.calls == [("start",)]
    asyncio.run(go())


def test_the_card_says_why_the_page_refused_not_what_the_bot_said_before(world, monkeypatch):
    async def go():
        o = world.orch
        page = orch_mod.Page

        async def run_(self, name, *a):
            return {"errors": ["This field is required"]} if name == "form-summary" else {}
        monkeypatch.setattr(page, "run", run_)
        await o._card(P, 5, "Uploaded resume. Reached Submit (Submit application). Stopped so you can review.")
        (t,) = world.agent.tasks.open()
        assert "Submit refused: 2 required fields are empty (Open to relocate?, Resume)" in t["detail"] and "Stopped so you can review" not in t["detail"]
    asyncio.run(go())
