"""Paycom: employers' places never come from the home address, dates and pay come from the facts, the account opens through its own mail."""
import asyncio
from datetime import datetime

import pytest

from fsoi.agent import botcontrol as bc
from fsoi.agent import mail
from fsoi.agent.accounts import pc_site
from fsoi.agent.answers import Answer, Answerer, Ask, Facts, lives_in_us, norm

KEY = "0123456789abcdef0123456789abcdef"
PROFILE = {"name": "Test Person", "location": "Austin, TX", "zip": "78701", "address": "1 Main St",
           "jobs": [{"company": "Acme", "title": "Engineer", "start": "11/01/2024", "end": ""},
                    {"company": "Acme", "title": "Intern", "start": "06/01/2006", "end": "06/01/2009"}],
           "schools": [{"school": "State U", "degree": "PhD", "major": "CS", "start": "01/01/2005", "end": "01/01/2009"}]}


def answerer(**saved):
    return Answerer(Facts({"profile": PROFILE, "accept_agreements": True}, {norm(k): v for k, v in saved.items()}))


def test_a_past_employers_place_is_never_the_home_address():
    a = answerer(**{"Acme: ZIP / Postal Code": "10011"})
    f = {"kind": "text", "label": "Acme: ZIP Code *", "of": "Acme", "spot": "zipcode", "required": True}
    assert a.decide(f) == Answer("10011", "you", None)               # the box changes its name once a country is chosen
    other = a.decide({**f, "label": "Other Inc: City *", "of": "Other Inc", "spot": "city"})
    assert isinstance(other, Ask) and other.category == "identity"   # so Apply Assist is not asked either
    assert a.decide({"kind": "text", "label": "ZIP Code *", "required": True}).value == "78701"


@pytest.mark.parametrize("past,of,want", [
    ({"work": True, "n": 5, "part": "start", "unit": "month", "title": "Engineer"}, "Acme", "11"),
    ({"work": True, "n": 5, "part": "end", "unit": "year", "title": "Engineer"}, "Acme", None),       # the current job
    ({"work": True, "n": 6, "part": "end", "unit": "year", "title": "Intern"}, "Acme", "2009"),
    ({"work": True, "n": 6, "part": "end", "unit": "year", "title": "Boss"}, "Acme", None),
    ({"work": False, "n": 3, "part": "start", "unit": "year"}, "State U", "2005"),
    ({"work": False, "n": 3, "part": "start", "unit": "year"}, "Another U", None)])
def test_dates_of_past_jobs_and_schools_come_from_the_resume(past, of, want):
    assert answerer().past_date({"past": past, "of": of}, first=3) == want


def test_date_available_is_today_and_other_dates_are_asked():
    f = {"kind": "text", "label": "Date available for employment? (year)", "unit": "year"}
    assert answerer().decide(f).value == str(datetime.now().year)
    assert isinstance(answerer().decide({**f, "label": "Date of birth? (year)"}), Ask)


@pytest.mark.parametrize("label,want", [
    ("Is your desired compensation range between $200,000 - $260,000?", "Yes"),
    ("Is your desired compensation range between $80,000 - $100,000?", None)])
def test_desired_pay_range(label, want):
    got = answerer().decide({"kind": "radio", "label": label, "options": ["Yes", "No"]})
    assert got.value == want if want else not (isinstance(got, Answer) and got.value == "Yes")


def test_type_of_employment_is_full_time():
    got = answerer().decide({"kind": "radio", "label": "Type of employment desired?", "options": ["Full-Time", "Part-Time", "Seasonal"]})
    assert got.value == "Full-Time"


@pytest.mark.parametrize("text,place,want", [
    ("Are you living in the United States at present?*", {"country": "United States"}, "yes"),
    ("Are you living in the United States at present?*", {"country": "Canada"}, "no"),
    ("Are you located in the US and willing to travel?", {"country": "United States"}, ""),
    ("Are you living in the United States at present?*", {}, "")])
def test_lives_in_us(text, place, want):
    assert lives_in_us(text, place) == want


def test_no_official_in_the_family_means_nothing_to_tell():
    a = answerer(**{"Are/were you or anyone in your immediate family a government official?": "No"})
    f = {"kind": "text", "label": "Please confirm whether the government official mentioned above has any association with us."}
    assert a.decide(f).value == "N/A"
    assert isinstance(answerer().decide(f), Ask)


def test_one_account_for_each_employer():
    base = "https://www.paycomonline.net/v4/ats/web.php/portal/"
    assert pc_site(base + KEY.upper() + "/jobs/12") == f"www.paycomonline.net/{KEY}"
    assert pc_site(base + "abc/jobs/12") is None
    assert pc_site("https://paycomonline.net.evil.test/portal/" + KEY + "/jobs/12") is None


@pytest.mark.parametrize("text,unwritten", [("Today 7:43 AM ThinkingThinking", True), ("Thinking", True), ("", False),
                                            ("I lead teams with critical thinking and care.", False), ("Yes", False)])
def test_text_apply_assist_has_not_written_yet(text, unwritten):
    assert bool(bc.UNWRITTEN_RE.search(text)) is unwritten


def test_the_mail_of_another_employer_is_left_and_the_list_opened_again(monkeypatch):
    opened, went = [], []

    class Outlook:
        def __init__(self, *a, **k): self.mail, self.sid, self.cdp = None, "S", self
        async def __aenter__(self): return self
        async def __aexit__(self, *a): pass
        async def send(self, *a, **k): return {}
        async def front(self): pass
        async def url(self): return "https://outlook.live.com/mail/inbox"
        async def click(self, **k): return {"clicked": True}

        async def goto(self, url):
            went.append(url)
            self.mail = None

        async def click_at(self, x, y):
            self.mail = x
            opened.append(x)

        async def run(self, name, key, subject, show=None):
            assert (name, key, subject) == ("paycom-mail", KEY, mail.PAYCOM_SUBJECT)
            rows = [] if self.mail else [{"id": "other", "x": 1, "y": 1}, {"id": "ours", "x": 2, "y": 2}]     # a narrow window hides the list
            return {"list": True, "rows": rows, "link": "https://link" if self.mail == 2 else ""}

    async def targets(): return [{"type": "page", "targetId": "T", "url": "https://outlook.live.com/mail/inbox"}]
    async def no_wait(_s): return None
    monkeypatch.setattr(mail, "Page", Outlook)
    cdp = type("Cdp", (), {"targets": staticmethod(targets)})()
    assert asyncio.run(mail.paycom_link(cdp, None, KEY, None, sleep=no_wait)) == "https://link"
    assert opened == [1, 2] and len(went) == 1
