"""Jobicy's Apply Now opens a new tab; Workday's resume box is filled with the row's own file only."""
import asyncio

import pytest

from fsoi.agent.playbook import Playbook, row_resume
from fsoi.agent.tasks import TaskStore

P = "test-person"
JOB = "https://jobicy.com/jobs/12-dev"


async def no_wait(_s):
    return None


@pytest.mark.parametrize("start,popup,opener,went,result", [
    (JOB, "https://jobs.x.test/1", "T", ["https://jobs.x.test/1"], None),
    ("https://jobicy.com/my-profile", "https://jobs.x.test/1", "T", [JOB, "https://jobs.x.test/1"], None),
    (JOB, "https://www.linkedin.com/jobs/1", "T", ["https://www.linkedin.com/jobs/1"], "linkedin"),
    (JOB, "https://other.test/", "someone else", [], "handoff"),
    (JOB, "https://jobicy.com/sign-in", "T", [], "handoff")])
def test_jobicy_is_left_through_its_button(tmp_path, start, popup, opener, went, result):
    tabs, closed = [{"targetId": "T", "url": start}], []

    class Cdp:
        async def targets(self):
            return list(tabs)

        async def send(self, method, params):
            assert method == "Target.closeTarget"
            closed.append(params["targetId"])

    class Board:
        at, gone = start, []

        async def run(self, name, *a):
            on = "jobicy.com" in self.at
            return {"board": {"site": "jobicy.com", "listing": "/jobs/" in self.at, "button": "#_w_12"}} if on else {}

        async def goto(self, url):
            self.gone, self.at = [*self.gone, url], url

        async def click(self, css):
            assert css == "#_w_12"
            tabs.append({"targetId": "N", "url": popup, "openerId": opener})
            return {"clicked": True}

        async def front(self):
            pass

        async def url(self):
            return self.at
    p = Board()
    pb = Playbook(Cdp(), scripts=None, tasks=TaskStore(tmp_path / "t.json"), bot=None, answerer=None, person=P, row=1,
                  job={"link": JOB}, target_id="T", submit_allowed=True, sleep=no_wait)
    out = asyncio.run(pb._open_form(p))
    assert p.gone == went and (out and out.status) == result
    assert closed == (["N"] if opener == "T" else [])        # never a tab that something else opened


def test_only_the_rows_own_resume_is_used(tmp_path):
    for d, files in {"37_12-14_Other Co-Dev": ["A_Resume.pdf"], "37_12-25_Acme-Dev": ["A_Resume.pdf", "A_Cover Letter.pdf"],
                     "38_12-25_Acme-Dev": ["A_Resume.pdf", "B_Resume.pdf"], "39_12-25_Acme-Dev": ["A_Cover Letter.pdf"]}.items():
        (tmp_path / "out" / d).mkdir(parents=True)
        for f in files:
            (tmp_path / "out" / d / f).write_bytes(b"x")

    def pick(row, folder, company="Acme, Inc."):
        return row_resume({"csvRow": row, "company": company, "jobDir": folder}, tmp_path)
    assert pick(37, "out/37_12-25_Acme-Dev") == str(tmp_path / "out/37_12-25_Acme-Dev/A_Resume.pdf")
    assert not pick(37, "out/37_12-14_Other Co-Dev")         # an earlier list used the same number
    assert not pick(3, "out/37_12-25_Acme-Dev")
    assert not pick(38, "out/38_12-25_Acme-Dev")             # two resumes: unclear
    assert not pick(39, "out/39_12-25_Acme-Dev")
    assert not pick(37, "") and not pick(37, "../37_12-25_Acme-Dev") and not pick(37, "out/37_12-25_Acme-Dev", "")


@pytest.mark.parametrize("takes", [True, False])
def test_an_empty_resume_box_gets_the_file(tmp_path, monkeypatch, takes):
    monkeypatch.setattr("fsoi.agent.playbook.row_resume", lambda job: "R.pdf")

    class Form:
        chosen = []

        async def fields(self):
            return {"fields": [{"i": 0, "kind": "file", "resume": "#resume", "label": "Resume/CV", "required": True,
                                "empty": not (takes and self.chosen)}]}

        async def choose_file(self, css, path):
            self.chosen = [*self.chosen, (css, path)]

        async def run(self, name, *a):
            return {}
    from fsoi.agent.answers import Answerer, Facts
    p, tasks = Form(), TaskStore(tmp_path / "t.json")
    pb = Playbook(None, scripts=None, tasks=tasks, bot=None, answerer=Answerer(Facts({})), person=P, row=1,
                  job={}, target_id="T", submit_allowed=True, sleep=no_wait)
    out = asyncio.run(pb._fill_rest(p, "https://x.test/"))
    assert p.chosen == [("#resume", "R.pdf")] and (out is None) == takes


SMS = "Terms and Conditions: You agree to receive recurring automated text messages from us. Reply STOP to opt-out at any time."


@pytest.mark.parametrize("facts,text,ticked", [
    ({"sms_consent": "Yes"}, SMS, True),
    ({"sms_consent": "No"}, SMS, False),
    ({}, SMS, False),
    ({"sms_consent": "Yes"}, SMS + " You authorize a background check.", False),
    ({"sms_consent": "Yes"}, "Terms and Conditions: We keep your data for ten years.", False),
    ({"accept_agreements": True}, "Terms and Conditions: I certify that all answers are true and complete.", True)])
def test_an_acknowledged_box_is_judged_by_the_text_above_it(facts, text, ticked):
    from fsoi.agent.answers import Answer, Answerer, Facts
    ans = Answerer(Facts(facts)).decide({"i": 0, "kind": "checkbox", "label": "Terms and Conditions", "full": text, "terms": len(text),
                                        "options": ["Acknowledged*"], "required": True, "empty": True})
    assert isinstance(ans, Answer) == ticked


def test_a_postal_code_suggestion_must_be_in_the_persons_own_state():
    from fsoi.agent.playbook import suggestion_choice
    at = {"state": "Texas", "abbr": "TX"}
    opts = ["78701, Vilnius, LTU", "078701, Austin, TX, USA", "78701, Springfield, IL, USA", "78701, Austin, TX, USA"]
    assert suggestion_choice(opts, "78701", at) == 3
    assert suggestion_choice(opts[:3], "78701", at) is None
    assert suggestion_choice(opts, "78701", {}) is None


def test_a_refused_next_is_not_pressed_forever(tmp_path):
    from fsoi.agent.answers import Answerer, Facts
    presses = []

    class Form:
        async def run(self, name, *a):
            return {"url": "https://x.test/f", "inputs": 3, "errors": ["Please provide your place of residence"]}

        async def fields(self):
            return {"fields": [{"i": 0, "kind": "text", "label": "City", "required": True, "empty": False}]}

        async def url(self):
            return "https://x.test/f"

        async def front(self):
            pass

        async def click(self, **q):
            presses.append(1)
            return {"clicked": True}

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            pass
    import fsoi.agent.playbook as mod
    tasks = TaskStore(tmp_path / "t.json")
    pb = Playbook(None, scripts=None, tasks=tasks, bot=None, answerer=Answerer(Facts({})), person=P, row=1, job={},
                  target_id="T", submit_allowed=True, panel=False, sleep=no_wait)
    old, mod.Page = mod.Page, lambda *a, **k: Form()
    try:
        out = asyncio.run(pb.run())
    finally:
        mod.Page = old
    assert out.status == "handoff" and len(presses) == 2 and "place of residence" in tasks.open(P)[0]["detail"]


def test_two_tabs_with_the_same_address_are_not_guessed():
    from fsoi.agent.orchestrator import find_apply_target
    url = "https://jobs.x.test/my-profile"
    tabs = [{"targetId": i, "type": "page", "url": url} for i in ("A", "B")]
    extra = {"row": {"link": "https://jobs.x.test/jobs/1", "aside": True}, "heldTabs": [{"url": url}]}
    assert find_apply_target(tabs[:1], extra, "ext") == "A"
    assert find_apply_target(tabs, extra, "ext") is None


NDA = "I acknowledge that I have received and reviewed the enclosed Non-Disclosure Agreement. *"
FREE = ("I understand that the information I provide must be complete and accurate to the best of my knowledge. I am not currently "
        "under contract with any other company or bound by any legal obligation that would prevent me from accepting a new role. *")


@pytest.mark.parametrize("label,kind,options,said", [
    (NDA, "checkbox", ["I agree"], "I agree"), (FREE, "checkbox", ["I agree"], "I agree"),
    ("Are you willing to sign our NDA?", "radio", ["Yes", "No"], "Yes"),
    ("Are you currently under contract with any other company?", "radio", ["Yes", "No"], "No"),
    ("Are you bound by a non-disclosure agreement with a former employer?", "radio", ["Yes", "No"], None),
    ("I accept the NDA and authorize a criminal background check", "checkbox", ["I agree"], None)])
def test_applying_means_the_nda_is_accepted_and_no_other_contract(label, kind, options, said):
    from fsoi.agent.answers import Answer, Answerer, Ask, Facts
    f = {"i": 0, "kind": kind, "label": label, "options": options, "required": True, "empty": True}
    facts = {"accept_agreements": True, "profile": {"name": "Test Person"}}
    got = Answerer(Facts(facts)).decide(f)
    assert (got.value if isinstance(got, Answer) else None) == said
    assert isinstance(Answerer(Facts({**facts, "accept_agreements": False})).decide(f), Ask)
    assert isinstance(Answerer(Facts(facts)).decide({**f, "terms": 900}), Answer) == bool(said)


@pytest.mark.parametrize("label,said", [
    ("Electronic Signature Full Name (FName LName) *", "Test Person"), ("Signature *", "Test Person"),
    ("E-signature: last name", "Person"), ("Type your full name to sign", "Test Person"),
    ("Electronic signature date", None), ("Signature of witness", None), ("Electronic signature initials", None),
    ("Do you have experience with e-signature products?", None)])
def test_the_agent_signs_with_the_persons_name(label, said):
    from fsoi.agent.answers import Answer, Answerer, Ask, Facts
    f = {"i": 0, "kind": "text", "label": label, "required": True, "empty": True}
    got = Answerer(Facts({"profile": {"name": "Test Person"}})).decide(f)
    assert (got.value if isinstance(got, Answer) else None) == said
    assert isinstance(Answerer(Facts({})).decide(f), Ask)
    near = {**f, "label": "Favorite color", "full": "Favorite color. This form takes an electronic signature"}
    assert isinstance(Answerer(Facts({"profile": {"name": "Test Person"}})).decide(near), Ask)
