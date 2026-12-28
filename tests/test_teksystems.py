"""TEKsystems' two forms (2026-12-28), and what they taught: a click the page swallows, optional questions the facts answer."""
import asyncio

import pytest

from fsoi.agent.actuator import Page
from fsoi.agent.answers import Answer, Answerer, Ask, Facts
from fsoi.agent.playbook import Playbook

SMS = ["I agree to receive text messages.", "I do not want to receive text messages."]
CONTACT = {"label": "How would you like to be contacted regarding next steps?", "kind": "radio", "options": SMS, "required": True}


@pytest.mark.parametrize("consent,want", [("Yes", 0), ("No", 1), (None, 1)])
def test_the_choices_say_that_it_is_about_text_messages(consent, want):
    a = Answerer(Facts({"sms_consent": consent} if consent else {}))
    assert a.decide(CONTACT).option == want and a.decide({**CONTACT, "options": SMS[::-1]}).option == 1 - want
    assert a.self_id_wrong({**CONTACT, "value": SMS[1 - want]}) and not a.self_id_wrong({**CONTACT, "value": SMS[want]})


def test_other_pairs_are_not_about_text_messages():
    assert Answerer.sms_pair(["Yes", "No"]) == [] and Answerer.sms_pair(["Text messages", "Texts and calls"]) == []


def test_a_phone_box_beside_a_country_code_gets_the_number_alone():
    a = Answerer(Facts({"profile": {"phone": "+1 (212) 555-0100"}}))
    assert a.decide({"label": "Phone Number*", "kind": "text", "national": True}).value == "2125550100"


def test_a_clearance_is_never_claimed():
    f = {"label": 'This position requires a United States "Confidential" clearance. Do you currently have this clearance ?', "kind": "radio", "options": ["Yes", "No"]}
    assert Answerer(Facts({"clearance": "None"})).decide(f).value == "No" and isinstance(Answerer(Facts()).decide(f), Ask)


@pytest.mark.parametrize("lost,clicks", [(0, 1), (1, 2)])
def test_a_swallowed_click_on_a_choice_is_made_once_more(lost, clicks):
    class Form:
        n = 0

        async def click_field(self, i, o=None):
            self.n += 1
            return True

        async def fields(self): return {"fields": [{"i": 0, "label": "Authorized?", "kind": "radio", "empty": self.n <= lost}]}
        async def run(self, name): return {}
    pb, p = Playbook.__new__(Playbook), Form()

    async def no_wait(*_): pass
    pb.sleep = no_wait
    assert asyncio.run(pb._apply(p, {"i": 0, "label": "Authorized?", "kind": "radio"}, Answer("Yes", "facts", 0))) and p.n == clicks


def test_a_file_box_deep_inside_the_page_is_found():
    sent = []

    class Cdp:
        async def send(self, method, params=None, **k):
            sent.append((method, params))
            return {"result": {"objectId": "1"}}
    p = Page.__new__(Page)
    p.cdp, p.sid = Cdp(), "s"
    asyncio.run(p.choose_file('deep: input[type=file][id^="x"]', "C:/r.pdf"))
    assert "shadowRoot" in sent[0][1]["expression"] and '("input[type=file][id^=\\"x\\"]")' in sent[0][1]["expression"]
    assert sent[-1][1]["files"] == ["C:/r.pdf"]
    asyncio.run(p.choose_file("#a >>> input", "C:/r.pdf"))
    assert sent[3][1]["expression"] == 'document.querySelector("#a")?.shadowRoot?.querySelector("input")'


@pytest.mark.parametrize("entries,at,went", [(["https://a.test/1", "https://a.test/1#ad"], 1, True), (["https://b.test/", "https://a.test/1#ad"], 1, False), (["https://a.test/1#ad"], 0, False)])
def test_back_stays_on_the_site(entries, at, went, monkeypatch):
    sent = []

    class Cdp:
        async def send(self, method, params=None, **k):
            sent.append(method)
            return {"currentIndex": at, "entries": [{"id": n, "url": u} for n, u in enumerate(entries)]}
    p = Page.__new__(Page)
    p.cdp, p.sid = Cdp(), "s"

    async def now(_): pass
    monkeypatch.setattr("fsoi.agent.actuator.asyncio.sleep", now)
    assert asyncio.run(p.back()) is went and ("Page.navigateToHistoryEntry" in sent) is went
