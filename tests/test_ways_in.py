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
    (JOB, "https://jobicy.com/sign-in", "T", [], "handoff"),
    (JOB, "https://ads.test/?gclid=1", "T", [], "handoff"),                              # an advert is never opened as the form
    (JOB, "https://stranger.test/1", "T", ["https://stranger.test/1", JOB], "handoff"),  # nor a page that does not name the company
    (JOB + "#google_vignette", "https://jobs.x.test/1", "T", ["back", "https://jobs.x.test/1"], None),
    (JOB + "?new#google_vignette", "https://jobs.x.test/1", "T", [JOB + "?new", "https://jobs.x.test/1"], None)])     # nothing to go back to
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
            if name == "page-text":
                return {"text": "Join Acme as a Dev" if "x.test" in self.at else "Get the special report"}
            on = "jobicy.com" in self.at
            return {"board": {"site": "jobicy.com", "listing": "/jobs/" in self.at, "button": "#_w_12"}} if on else {}

        async def goto(self, url):
            self.gone, self.at = [*self.gone, url], url

        async def back(self):                        # out of the advert: loading the page anew would only bring the next one
            if "?new" in self.at:
                return False
            self.gone, self.at = [*self.gone, "back"], self.at.split("#")[0]
            return True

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
                  job={"link": JOB, "company": "Acme, Inc."}, target_id="T", submit_allowed=True, sleep=no_wait)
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
    ("I agree that I am bound by my former employer's non-disclosure agreement", "checkbox", ["I agree"], "I agree"),
    ("I accept the NDA and authorize a criminal background check", "checkbox", ["I agree"], "I agree"),
    ("I consent to a credit check and a drug test", "checkbox", ["I agree"], "I agree"),
    ("Are you willing to undergo a background check?", "radio", ["Yes", "No"], "Yes"),
    ("Have you ever failed or refused to submit to a drug test?", "radio", ["Yes", "No"], None),
    ("I do not consent to a background check", "checkbox", ["I agree"], None),
    ("You declare that you have read and agree to the privacy notice of Acme. *", "checkbox", ["I agree"], "I agree")])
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


PAY = ["Below $20,000/yr", "$131,000 - $140,000/yr", "$141,000 - $150,000/yr", "$151,000 - $175,000/yr", "$300k+/yr"]


@pytest.mark.parametrize("label,options,said", [
    ("Are you a current Acme, Beta or Gamma employee? *", ["Acme", "Beta", "No, I am not a current employee"], "No, I am not a current employee"),
    ("Are you a current Acme or Oldplace employee? *", ["Acme", "Oldplace", "No, I am not a current employee"], None),
    ("What is your total annual compensation expectation, including bonuses? *", PAY, "$141,000 - $150,000/yr"),
    ("Do you have attachments to upload or links/URLs of your portfolios or work samples? *", ["Yes", "No"], "No"),
    ("Gender *", ["Man", "Woman", "Non-Binary"], "Man"),
    ("Where did you first see/hear about the vacancy? *", ["Expo 2019", "CreativeHeads Job Board", "Other Job Board"], "Other Job Board"),
    ("Are you a current spouse/domestic partner of a member of the US Armed Forces? *", ["Yes - Active Duty", "No"], None)])
def test_known_facts_in_the_words_of_the_menu(label, options, said):
    from fsoi.agent.answers import Answer, Answerer, Facts
    facts = Facts({"gender": "Male", "portfolio": "N/A", "salary_year": 150000, "how_heard": "Job board",
                   "veteran": "I am not a protected veteran", "profile": {"name": "Test Person", "employer": "Oldplace"}})
    got = Answerer(facts).decide({"i": 0, "kind": "combobox", "label": label, "options": options, "required": True}, company="Acme")
    assert (got.value if isinstance(got, Answer) else None) == said


def test_pay_ranges():
    from fsoi.agent.answers import range_choice
    assert [range_choice(PAY, v) for v in ("15000", "150000", "400000", "145000", "290000")] == [0, 2, 4, 2, None]
    assert range_choice(["$140k - $150k", "$150k - $160k"], "150000") == 1


@pytest.mark.parametrize("label,options,key", [
    ("Have you ever served in the Armed Force of the United States or United States Public Health Service? *",
     ["Armed Forces of the United States", "USPHS", "No, I have not served"], "military_service"),
    ("Are you a current spouse/domestic partner of a member of the US Armed Forces? *",
     ["Yes - Active Duty Spouse/Partner", "Yes - Reservist Spouse/Partner", "No"], "military_spouse"),
    ("Are you bound by a non-disclosure agreement with a former employer?", ["Yes", "No"], "former_nda")])
def test_service_spouse_and_former_nda_come_from_the_facts(label, options, key):
    from fsoi.agent.answers import Answer, Answerer, Ask, Facts
    f = {"i": 0, "kind": "combobox", "label": label, "options": options, "required": True}
    got = Answerer(Facts({key: "No"})).decide(f)
    assert isinstance(got, Answer) and got.option == len(options) - 1
    assert isinstance(Answerer(Facts({"accept_agreements": True})).decide(f), Ask)


def test_a_form_closed_for_inactivity_is_found_again_by_its_title():
    from fsoi.agent.orchestrator import expired_form, find_apply_target
    form = "/oneclick-ui/company/Acme3/publication/6e2050af-730f-485f-ae42-d7f9050c1c27"
    page = "https://jobs.smartrecruiters.com/oneclick-ui/session/expired?redir_uri="
    assert expired_form(page + form.replace("/", "%2F") + "%3Fdcr_ci%3DAcme3") == f"https://jobs.smartrecruiters.com{form}?dcr_ci=Acme3"
    for bad in (page + "%2F%2Fevil.test%2F", page + "https%3A%2F%2Fevil.test", "https://evil.test/oneclick-ui/session/expired?redir_uri=" + form,
                "https://jobs.smartrecruiters.com" + form):
        assert expired_form(bad) == ""
    tabs = [{"targetId": n, "type": "page", "url": f"https://jobs.smartrecruiters.com{form}{n}", "title": f"Easy apply - Staff Engineer - {n} - Acme"}
            for n in ("Mural", "Velocity")]
    row = {"title": "Staff Engineer - Velocity", "company": "Acme", "aside": True, "link": "https://himalayas.app/x"}
    assert find_apply_target(tabs, {"row": row, "heldTabs": [], "otherHeld": []}, "ext") == "Velocity"
    tabs[1]["title"] = "Easy apply - Staff Engineer - Velocity - A Brand Of It"       # the employer is named in the address only
    assert find_apply_target(tabs, {"row": row, "heldTabs": [], "otherHeld": []}, "ext") == "Velocity"
    assert find_apply_target(tabs, {"row": {**row, "company": "Other"}, "heldTabs": [], "otherHeld": []}, "ext") is None


@pytest.mark.parametrize("held,required,path,stops", [(False, False, "", True), (True, False, "", False), (False, False, "cv.pdf", False)])
def test_without_the_bots_panel_no_form_goes_on_without_a_resume(tmp_path, monkeypatch, held, required, path, stops):
    import fsoi.agent.playbook as mod
    from fsoi.agent.answers import Answerer, Facts
    monkeypatch.setattr(mod, "row_resume", lambda job: path)
    box = {"i": 0, "kind": "file", "label": "Resume/CV", "resume": "#resume", "required": required, "empty": True}
    sent = []

    class Form:
        async def fields(self):
            return {"fields": [dict(box)]}

        async def choose_file(self, css, file):
            sent.append((css, file))
            box["empty"] = False
    pb = Playbook(None, scripts=None, tasks=TaskStore(tmp_path / "t.json"), bot=None, answerer=Answerer(Facts({})), person=P, row=1, job={},
                  target_id="T", submit_allowed=True, held=held, sleep=no_wait)
    out = asyncio.run(pb._fill_rest(Form(), "https://x.test/"))
    assert (out is not None and out.detail == "no resume attached") == stops and bool(sent) == bool(path)


def test_a_jobicy_row_without_a_tab_takes_a_left_over_profile_tab():
    from fsoi.agent.orchestrator import spare_tab
    me = "https://jobicy.com/my-profile#general"
    tabs = [{"targetId": "J", "type": "page", "url": "https://jobicy.com/jobs/9-x"}, {"targetId": "A", "type": "page", "url": me}]
    row = {"link": "https://jobicy.com/jobs/12-dev", "aside": True}
    assert spare_tab(tabs, {"row": row, "heldTabs": [], "otherHeld": []}) == "A"
    assert spare_tab(tabs, {"row": row, "heldTabs": [], "otherHeld": [me]}) is None
    assert spare_tab(tabs, {"row": {**row, "aside": False}, "heldTabs": []}) is None
    assert spare_tab(tabs, {"row": {**row, "link": "https://himalayas.app/x"}, "heldTabs": []}) is None


def test_an_employer_named_in_the_question_is_looked_up_in_the_resume():
    from fsoi.agent.answers import Answer, Answerer, Ask, Facts
    q = {"i": 0, "kind": "radio", "label": "Are you currently or have you ever been employed by Bigfour and Partner?", "options": ["Yes", "No"]}
    jobs = lambda *names: Facts({"profile": {"name": "Test Person", "employer": "Oldplace", "jobs": [{"company": n, "title": "Dev"} for n in names]}})
    got = Answerer(jobs("Oldplace")).decide(q, company="Acme")
    assert isinstance(got, Answer) and got.value == "No"
    assert isinstance(Answerer(jobs("Oldplace", "Bigfour LLP")).decide(q, company="Acme"), Ask)


def test_not_a_protected_veteran_is_a_plain_no():
    from fsoi.agent.answers import Answerer, Ask, Facts
    a = Answerer(Facts({"veteran": "I am not a protected veteran"}))
    q = {"i": 0, "kind": "radio", "label": "Are you a protected veteran?", "options": ["Yes", "No", "Prefer not to answer"]}
    assert a.decide(q).option == 1
    assert isinstance(a.decide({**q, "label": "Are you a veteran of the armed forces?"}), Ask)


def test_nyc_is_new_york_for_who_lives_there():
    from fsoi.agent.answers import location_choice
    opts = ["NYC", "BOS", "US Remote"]
    assert location_choice(opts, {"city": "New York", "state": "New York", "abbr": "NY"}) == 0
    assert location_choice(opts, {"city": "Austin", "state": "Texas", "abbr": "TX"}) is None


def test_the_resume_in_the_cover_letter_box_is_replaced(tmp_path, monkeypatch):
    import fsoi.agent.playbook as mod
    from fsoi.agent.answers import Answerer, Facts
    folder = tmp_path / "1_x_Acme-Dev"
    folder.mkdir()
    for n in ("T_Resume.pdf", "T_Cover Letter.pdf"):
        (folder / n).write_bytes(b"x")
    job = {"csvRow": 1, "company": "Acme", "jobDir": folder.name}
    assert mod.row_resume(job, tmp_path).endswith("T_Resume.pdf")
    assert mod.row_resume(job, tmp_path, r"cover.?letter").endswith("T_Cover Letter.pdf")
    box = {"i": 0, "kind": "file", "label": "Cover Letter", "cover": "#cover_letter", "value": "T_Resume.pdf", "required": False, "empty": False}
    real = mod.row_resume
    monkeypatch.setattr(mod, "row_resume", lambda job, downloads=None, what="resume": real(job, tmp_path, what))

    class Form:
        async def fields(self):
            return {"fields": [dict(box)]}

        async def choose_file(self, css, file):
            box["value"] = file.replace("\\", "/").rsplit("/", 1)[-1]
    pb = Playbook(None, scripts=None, tasks=TaskStore(tmp_path / "t.json"), bot=None, answerer=Answerer(Facts({})), person=P, row=1, job=job,
                  target_id="T", submit_allowed=True, held=True, sleep=no_wait)
    assert asyncio.run(pb._fill_rest(Form(), "https://x.test/")) is None and box["value"] == "T_Cover Letter.pdf"


@pytest.mark.parametrize("after,pressed", [
    ({"requests": 9, "calls": 1, "pressed": True}, False),        # only autosaves came
    ({"requests": 9, "calls": 2, "pressed": False}, True),        # another call: sent
    ({"requests": 9, "calls": None, "pressed": False}, True)])    # the record is full: no proof that it was not sent
def test_ashbys_autosave_is_no_proof_of_submit(after, pressed):
    was = {"url": "u", "requests": 5, "calls": 1}
    assert Playbook._landed(was, {"url": "u", **after})["pressed"] is pressed


def test_a_mailed_code_without_a_mailbox_becomes_a_card(tmp_path):
    from fsoi.agent.answers import Answerer, Facts
    label = ["Security code"]

    class Form:
        async def fields(self):
            return {"fields": [{"i": 0, "kind": "text", "label": label[0], "required": True, "empty": True}]}
    tasks = TaskStore(tmp_path / "t.json")
    pb = Playbook(None, scripts=None, tasks=tasks, bot=None, answerer=Answerer(Facts({})), person=P, row=1, job={}, target_id="T",
                  submit_allowed=True, sleep=no_wait)
    out = asyncio.run(pb._mailed_code(Form(), "https://x.test/"))
    assert out.detail == "mailed code" and "e-mail" in tasks.open(P)[0]["title"]
    label[0] = "Postal code"
    assert asyncio.run(pb._mailed_code(Form(), "https://x.test/")) is None


@pytest.mark.parametrize("code,done", [("AbC123xY", True), ("", False)])
def test_the_mailed_code_is_typed_and_sent(tmp_path, monkeypatch, code, done):
    import fsoi.agent.playbook as mod
    from fsoi.agent.answers import Answerer, Facts
    typed, asked = [], []

    async def security_code(cdp, scripts, company, ctx, *, old="", sleep=None):
        asked.append((company, old))
        return code
    monkeypatch.setattr(mod.mail, "security_code", security_code)

    class Cdp:
        async def targets(self):
            return [{"targetId": "T", "browserContextId": "C"}]

    class Form:
        async def fields(self):
            return {"fields": [{"i": 7, "kind": "text", "label": "Security code", "required": True, "empty": not typed}]}

        async def front(self):
            pass

        async def click_field(self, i, option=None):
            return i == 7

        async def type_keys(self, text):
            typed.append(text)
    tasks = TaskStore(tmp_path / "t.json")
    pb = Playbook(Cdp(), scripts=None, tasks=tasks, bot=None, answerer=Answerer(Facts({})), person=P, row=1, job={"company": "Acme"},
                  target_id="T", submit_allowed=True, sleep=no_wait)
    pb._old_code = "before"

    async def press(p):
        return {"clicked": True}, {}

    async def confirmed(p, sent=False):
        return True

    async def finish(p, why):
        return mod.Outcome("applied", why, pb.steps)
    pb._press_submit, pb._confirmed, pb._finish = press, confirmed, finish
    out = asyncio.run(pb._mailed_code(Form(), "https://job-boards.greenhouse.io/acme/jobs/1"))
    assert asked == [("Acme", "before")] and (out.status == "applied") == done and typed == ([code] if code else [])
    assert code == "" or code not in " ".join(pb.steps)


def test_the_code_mail_is_found_under_other_and_an_old_one_is_not_taken(monkeypatch):
    from fsoi.agent import mail
    state = {"tab": "focused", "open": False, "url": "https://outlook.live.com/mail/id/1"}

    class Box:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            pass

        async def front(self):
            pass

        async def url(self):
            return state["url"]

        async def goto(self, url):
            state["url"] = url

        async def click(self, css, text):
            state["tab"] = text.strip("^$")
            return {"clicked": True}

        async def click_at(self, x, y):
            state["open"] = True

        async def run(self, name, company):
            if state["tab"] != "other" or company != "Acme":
                return {"list": True, "key": "", "row": None, "code": ""}
            return {"list": True, "key": "k2", "row": {"x": 1, "y": 1}, "code": "AbC123xY" if state["open"] else ""}

    class Cdp:
        async def targets(self):
            return [{"targetId": "M", "type": "page", "url": "https://outlook.live.com/mail/id/1"}]
    monkeypatch.setattr(mail, "Page", Box)
    get = lambda company, old: asyncio.run(mail.security_code(Cdp(), None, company, None, old=old, tries=2, sleep=no_wait))
    assert get("Acme", "k1") == "AbC123xY" and state["tab"] == "focused" and state["url"].endswith("/mail/inbox")
    assert get("Acme", "k2") == "" and get("Other", "") == ""
