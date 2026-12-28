"""Open questions go through the bot's Apply Assist; choices are taken only when they are real ones; skill questions are Yes."""
import asyncio

import pytest

from fsoi.agent import botcontrol as bc
from fsoi.agent.answers import Answer, Answerer, Ask, Facts, skill_question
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


def test_open_questions_and_stories_are_written_from_the_resume(tmp_path):
    for q in (WHY, STORY):                           # a story too: the user's decision of 2026-12-27
        bot, page = Bot("Because."), FormPage(q)
        assert asyncio.run(book(tmp_path, bot)._fill_rest(page, "https://x.test/")) is None
        assert page.f["text"] == "Because." and bot.asked[0][0].startswith(q) and "Use only facts from the resume" in bot.asked[0][0]


@pytest.mark.parametrize("kind,said,want", [
    ("radio", "Regularly", [0]), ("radio", "Often, I think", None), ("radio", "Regularly | Rarely", None), ("radio", "", None),
    ("checkbox", "Rarely | Regularly", [0, 1]), ("checkbox", "Regularly | Daily", None)])
def test_a_choice_is_taken_only_when_apply_assist_names_real_ones(tmp_path, kind, said, want):
    bot = Bot(said)
    f = {"label": "How often do you present model results?", "kind": kind, "options": ["Regularly", "Rarely", "Never"]}
    out = asyncio.run(book(tmp_path, bot)._assisted(f, Ask("unknown question")))
    assert (sorted(out.options or [out.option]) if isinstance(out, Answer) else None) == want


def test_apply_assist_is_never_asked_about_legal_or_private_matters(tmp_path):
    bot = Bot("Yes")
    for q in ("Have you been convicted of a crime?", "Passport number", "Do you hold a clearance?", "Outside Work and Advisory Disclosure"):
        assert isinstance(asyncio.run(book(tmp_path, bot)._assisted({"label": q, "kind": "radio", "options": ["Yes", "No"]}, Ask("x"))), Ask)
    assert not bot.asked


def test_no_answer_becomes_a_question(tmp_path):
    out = asyncio.run(book(tmp_path, Bot(""))._fill_rest(FormPage(WHY), "https://x.test/"))
    assert out.status == "question"


@pytest.mark.parametrize("start,answer,last,want", [
    ({}, "I like Acme.", "Acme", "I like Acme."),
    ({}, "I admire Globex a lot.", "Globex", ""),            # the job the batch worked on last
    ({"question": "the user types"}, "x", "Acme", ""),
    ({"busy": True}, "x", "Acme", ""),
    ({"question": "Why us? (This question is from the application to Globex for Engineer, not from any other job.)"}, "I like Acme.", "Acme", "I like Acme."),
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

        async def click(self, *, css, **k):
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
    assert (clicks == []) if start and not want else clicks[-1] == "#customQaClear"


SKILLS = [
    'Do you have 5+ years of experience owning production cloud infrastructure?',
    'Have you ever implemented CI/CD?',
    'Have you built products, agents, or features used by recruiting or people operations teams?',
    'Do you meet the required years of experience for this role? *',
    'Based on the job description, do you have the required amount of directly relevant work experience?',
    'Do you use AI agents or AI coding tools in your day-to-day work?',
    'Do you have at least 2 years of experience working in a fully remote environment within the US?',
    "On-Call Requirements: Are you willing and able to participate in this job's on-call requirements?",
    'Do you want to work in a 100% remote environment on a long-term basis?',
    'Are you proficient in Python?',
    'Do you have hands-on experience with Kubernetes?',
    'Have you built applications with an LLM?',
    'Do you have experience writing device drivers?']
NOT_SKILLS = [
    'Have you ever been convicted of a felony?',
    'Do you have a security clearance?',
    "Do you have a valid driver's license?",
    'Have you signed a non-compete agreement?',
    "Do you have a Bachelor's degree?",
    'Outside Work and Advisory Disclosure',
    'Do you have any relatives working here?',
    'Have you ever been terminated from a job?',
    'Are you willing to relocate?',
    'Do you require sponsorship?',
    'Have you previously applied to Acme?',
    'Do you have experience speaking Spanish?',
    'Have you ever been employed by Acme?',
    'Do you have any financial interest in a competitor?',
    'Have you used drugs?',
    'Do you have a disability?',
    'Have you ever failed a drug test?',
    'Have you taken bribes?',
    'Do you have any pending charges?',
    'Do you have children?',
    'Do you have a PMP certification?',
    'Have you worked in Cuba or Iran?']


def test_skill_questions_are_yes_and_nothing_else_is():
    a, yn = Answerer(Facts({})), {"kind": "radio", "options": ["Yes", "No"]}
    assert [q for q in SKILLS if not skill_question(q)] == [] == [q for q in NOT_SKILLS if skill_question(q)]
    assert all(a.decide({**yn, "label": q}).value == "Yes" for q in SKILLS)
    assert not [q for q in NOT_SKILLS if getattr(a.decide({**yn, "label": q}), "value", "") == "Yes" and isinstance(a.decide({**yn, "label": q}), Answer)]
    assert Answerer(Facts({}, {"do you have hands on experience with kubernetes": "No"})).decide({**yn, "label": "Do you have hands-on experience with Kubernetes?"}).value == "No"
    now = {**yn, "label": "Are you currently working for Netflix as a contractor?"}
    assert a.decide(now, company="Netflix").value == "No"


def test_country_of_citizenship_is_a_country_and_the_self_id_list_gets_the_gender():
    a = Answerer(Facts({"citizenship": "US Citizen", "gender": "Male", "profile": {"location": "New York, NY"}}))
    q = {"kind": "combobox", "label": "Please select the country you hold citizenship in"}
    assert a.decide(q).value == "United States"
    assert a.decide({**q, "options": ["Albania", "United States"]}).option == 1
    assert a.decide({**q, "options": ["Afghanistan", "Albania"]}).value == "United States"      # further down: typed to narrow the list
    assert a.decide({"kind": "checkbox", "label": "Self-ID Questions", "options": ["Agender", "Woman", "Man"]}).option == 2


def test_a_few_words_are_no_answer_to_a_why_question():
    a = Answerer(Facts({}))
    f = {"kind": "textarea", "label": "Why are you considering leaving your current position?", "words": 5}
    assert a.too_short(f) and not a.too_short({**f, "words": 30}) and not a.too_short({**f, "words": 0})
    assert not a.too_short({**f, "label": "What is your notice period?"})


def test_a_no_from_the_bot_to_a_skill_question_is_corrected():
    a = Answerer(Facts({"accept_agreements": True}))
    f = {"kind": "radio", "options": ["Yes", "No"], "value": "No", "empty": False, "label": "Are you willing and able to participate in this job's on-call requirements?"}
    assert a.says_no(f) and not a.says_no({**f, "value": "Yes"}) and not a.says_no({**f, "label": "Do you require visa sponsorship?"})
    own = Answerer(Facts({}, {"do you have experience with go": "No"}))
    assert not own.says_no({**f, "label": "Do you have experience with Go?"})
    read = {"kind": "radio", "label": "High Performance Environment: we move with urgency", "options": ["I have read and understand the expectations of working here"]}
    assert a.decide(read).option == 0 and isinstance(Answerer(Facts({})).decide(read), Ask)
    assert isinstance(a.decide({**read, "label": "I do not consent to a background check", "options": ["I agree"]}), Ask)
    assert skill_question("Have you previously worked in a remote or hybrid environment?") and not skill_question("Are you able to work hybrid in our office?")


def test_self_id_answers_follow_the_facts():
    a = Answerer(Facts({"veteran": "I am not a protected veteran", "gender": "Male", "disability": "No"}))
    vet = {"kind": "radio", "label": "Please select the Veteran status which most accurately describes how you identify yourself.", "empty": False,
           "options": ["I IDENTIFY AS A VETERAN, JUST NOT A PROTECTED VETERAN", "I AM NOT A VETERAN"]}
    assert a.self_id_wrong({**vet, "value": vet["options"][0]}) and not a.self_id_wrong({**vet, "value": vet["options"][1]})
    sex = {"kind": "select", "label": "Please select your gender.", "options": ["Male", "Female"], "empty": False}
    assert a.self_id_wrong({**sex, "value": "Female"}) and not a.self_id_wrong({**sex, "value": "Male"})
    assert not Answerer(Facts({})).self_id_wrong({**sex, "value": "Female"})
    school = {"kind": "radio", "label": "What is your highest level of completed education? *", "empty": False, "value": "Bachelor's Degree",
              "options": ["High School Diploma", "Bachelor's Degree", "Master's Degree or Higher"]}
    assert Answerer(Facts({"qa": [{"q": "highest degree", "a": "PhD, Computer Science"}]})).lives_wrong(school)
