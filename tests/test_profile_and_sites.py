"""Answers from the bot's own profile, one-time decisions, a Submit click that must arrive, and one card per blocked site."""
import asyncio
import re

import pytest
from test_waiting_forms import P, World

from fsoi.agent.actuator import agent_script
from fsoi.agent.answers import Answerer, Ask, Facts, classify, location_choice
from fsoi.agent.playbook import Playbook

PROFILE = {"name": "Testy Example Person", "email": "t@example.test", "phone": "+1 555 010 0000", "location": "Austin, TX",
           "address": "1 Sample St", "zip": "73301", "school": "Sample University", "employer": "Acme"}


def ask(label, kind="text", options=None, **facts):
    a = Answerer(Facts({"profile": PROFILE, **facts}))
    return a.decide({"label": label, "kind": kind, "options": options or []})


@pytest.mark.parametrize("label,want", [
    ("Phone Number", PROFILE["phone"]), ("Email address", PROFILE["email"]), ("First name", "Testy"),
    ("Name", PROFILE["name"]), ("Your name*", PROFILE["name"]), ("Last Name", "Example Person"), ("Street address", "1 Sample St"), ("ZIP code", "73301"), ("City", "Austin"),
    ("State", "Texas"), ("Where are you currently located?", "Austin, TX"), ("Location", "Austin, TX"), ("Current employer", "Acme")])
def test_profile_answers(label, want):
    assert ask(label).value == want


@pytest.mark.parametrize("label", ["Name of your manager", "Date of birth", "Social Security Number", "GitHub URL", "Middle name", "Address line 2"])
def test_not_in_profile_is_asked(label):
    assert isinstance(ask(label), Ask)


def test_location_needs_the_same_city_and_state():
    at = Facts({"profile": PROFILE}).place()
    assert location_choice(["Austin, Minnesota, United States", "Austin, Texas, United States"], at) == 1
    assert location_choice(["Austintown, Texas, United States", "Austin, Minnesota, United States"], at) is None
    assert isinstance(ask("Are you currently based in the Bay Area?", "radio", ["Yes", "No"]), Ask)


def test_a_location_without_a_state():
    f = Facts({"profile": {**PROFILE, "location": "Austin, United States"}})
    codes = ["United States Minor Outlying Islands +1", "United States +1", "United Kingdom +44"]
    got = Answerer(f).decide({"label": "Country*", "kind": "combobox", "options": codes}, jd_text="", company="", title="")
    assert got.value == "United States +1"
    texas, minn = "Austin, Texas, United States", "Austin, Minnesota, United States"
    assert location_choice([minn, texas], f.place()) is None and location_choice(["Dallas, Texas", texas], f.place()) == 1
    assert isinstance(Answerer(f).decide({"label": "State", "kind": "text"}, jd_text="", company="", title=""), Ask)
    f.data["state"] = "TX"
    assert location_choice([minn, texas], f.place()) == 1 and f.place()["state"] == "Texas"


def test_agreements_only_after_the_users_decision():
    label, box = "Applicant Arbitration Agreement Acknowledgement", ["I acknowledge that I have read the agreement"]
    assert isinstance(ask(label, "checkbox", box), Ask)
    assert ask(label, "checkbox", box, accept_agreements=True).option == 0
    certify = "I hereby certify that I have not knowingly withheld any information"
    assert ask(certify, "checkbox", ["I confirm I have read the above."], accept_agreements=True).option == 0
    assert classify("I agree to a non-compete agreement") == "noncompete"
    assert classify("I consent to a background check") != "agreement"


def test_one_time_answers():
    assert ask("What are your pronouns?", "select", ["She/her", "He/him/his"], pronouns="He/Him").option == 1
    assert ask("Do you hold a security clearance?", "radio", ["Yes", "No"], clearance="None").value == "No"
    assert ask("Expected salary (yearly)", salary_year=140000).value == "140000"
    assert ask("What is your desired salary?").value == "150000"


class SubmitPage:
    """Loses the first ``lost`` clicks, like a hidden tab."""
    def __init__(self, lost=0, sends=False, buttons=("Submit application",), form=True):
        self.form = form
        self.lost, self.sends, self.clicks, self.fronts, self.buttons, self.hit = lost, sends, 0, 0, buttons, []

    async def locate(self, text, css):
        return {"found": any(re.search(text, b, re.I) for b in self.buttons)}

    async def front(self):
        self.fronts += 1

    async def fields(self):
        return {"fields": [{"label": "Name"}] if self.form else []}

    async def click(self, **q):
        self.clicks += 1
        self.hit.append(next(b for b in self.buttons if re.search(q["text"], b, re.I)))
        return {"clicked": True}

    async def run(self, name, *a):
        return {"pressed": self.clicks > self.lost, "requests": 5 + (self.clicks if self.sends else 0), "errors": ["old"]}


@pytest.mark.parametrize("lost,sends,clicks,pressed", [(0, False, 1, True), (1, False, 2, True), (9, False, 2, False), (9, True, 1, True)])
def test_submit_is_repeated_only_when_the_click_was_lost(lost, sends, clicks, pressed):
    page = SubmitPage(lost, sends)
    pb = Playbook(None, scripts=None, tasks=None, bot=None, answerer=None, person=P, row=1, job={}, target_id="T", submit_allowed=True)

    async def no_wait(_s):
        return None
    pb.sleep = no_wait
    _hit, st = asyncio.run(pb._press_submit(page))
    assert (page.clicks, bool(st["pressed"])) == (clicks, pressed) and page.fronts >= clicks


@pytest.mark.parametrize("buttons,want", [(("Apply", "Submit application"), "Submit application"),       # Greenhouse
                                          (("Back", "Apply now"), "Apply now")])
def test_submit_is_not_the_apply_link_at_the_top(buttons, want):
    page = SubmitPage(buttons=buttons)
    pb = Playbook(None, scripts=None, tasks=None, bot=None, answerer=None, person=P, row=1, job={}, target_id="T", submit_allowed=True)

    async def no_wait(_s):
        return None
    pb.sleep = no_wait
    asyncio.run(pb._press_submit(page))
    assert page.hit == [want]
    posting = SubmitPage(buttons=("Apply",), form=False)              # no form on the page: nothing to send
    assert not asyncio.run(pb._press_submit(posting))[0]["clicked"] and posting.hit == []


@pytest.mark.parametrize("text,empty,before,after", [
    ("Your application was successfully submitted", False, True, True),
    ("Thank you for applying", False, True, True),
    ("Thank you for your interest in Acme", False, False, True),          # also said on a posting
    ("Thank you for applying", True, False, False)])                      # a form that still asks
def test_what_counts_as_a_confirmation_page(text, empty, before, after):
    class Done:
        async def run(self, name, *a):
            return {"confirmed": True, "text": text, "url": "https://x.test/"}

        async def fields(self):
            return {"fields": [{"label": "First Name", "required": True, "empty": empty}]}
    pb = Playbook(None, scripts=None, tasks=None, bot=None, answerer=None, person=P, row=1, job={}, target_id="T", submit_allowed=True)
    assert (asyncio.run(pb._confirmed(Done())), asyncio.run(pb._confirmed(Done(), sent=True))) == (before, after)


def test_a_thank_you_in_a_menu_is_no_confirmation():
    src = agent_script("confirm-check")
    rx = re.compile(re.search(r"const re = /(.*)/i;", src).group(1), re.I)
    assert not rx.search("Thank You Email Generator") and not rx.search("Thank you letter examples")
    for t in ("Thank you for applying", "Thanks for applying!", "Thank you for your application!", "We have successfully received your application",
              "Application Submitted", "Your application is on its way"):
        assert rx.search(t), t


def test_one_card_per_blocked_site_and_old_cards_close(tmp_path):
    w = World(tmp_path)
    tasks = w.agent.tasks
    tasks.add(person=P, kind="handoff", title="Row 9 paused", row=9, key=f"{P}:9:paused")
    tasks.add(person=P, kind="notice", title="Batch finished", key=f"{P}:end:1")
    w.urls["S"] = "https://jobs.test/a"
    site = {"host": "jobs.test", "jobs": 4, "url": "https://jobs.test/a"}

    async def tick(sites, batch="running"):
        await w.orch.tick({"bots": [{"person": P, "enabled": True, "state": {"batch": batch, "status": "", "aside": [], "sites": sites}}]})

    def cards():
        return [t for t in tasks.open() if ":site:" in t["key"]]

    async def go():
        await tick([site])
        await tick([{**site, "jobs": 3}])
        card, = tasks.open()
        assert (card["kind"], card["target"], card["title"]) == ("captcha", "S", "jobs.test: 3 jobs wait for its bot check")
        await tick([site], "idle")
        await w.orch.on_answer(tasks.answer(card["id"], "Solved"))
        assert ("start",) in w.calls
        await tick([site])
        assert len(cards()) == 1
        await tick([])
        assert not cards()
    asyncio.run(go())
