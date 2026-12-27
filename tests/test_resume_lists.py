"""Taleo's and Oracle's education / work lists, Oracle's address search and its questions."""
from datetime import datetime

from fsoi.agent.answers import degree_choice, pick_option, Answer, Answerer, Ask, Facts, fully_remote, street_parts
from fsoi.agent.playbook import address_choice, row_posting

JOBS = [{"company": "New Co", "title": "Lead", "start": "11/01/2024", "end": ""},
        {"company": "Old Co", "title": "Dev", "start": "09/01/2013", "end": "11/01/2024"}]
SCHOOLS = [{"school": "State University", "degree": "PhD", "major": "Physics", "start": "01/01/2005", "end": "01/01/2009"},
           {"school": "City College", "degree": "BS", "major": "Math", "start": "01/01/2000", "end": "01/01/2004"},
           {"school": "City College", "degree": "MEng", "major": "Math", "start": "01/01/2004", "end": "01/01/2005"}]


def who(**kw):
    return Answerer(Facts({"profile": {"jobs": JOBS, "schools": SCHOOLS}, **kw}))


def said(name, part, options=None):
    return who().listed({"listed": {"name": name, "part": part}, "options": options}, datetime(2026, 1, 1))


def test_taleo_entries_come_from_the_resume_in_order():
    assert said("Education 1", "Institution") == "State University"
    levels = ["Not Specified", "Bachelor's Degree", "Master's Degree", "Doctorate Degree"]
    assert said("Education 1", "StudyLevel", levels) == "Doctorate Degree"
    assert said("Education 2", "StudyLevel", levels) == "Bachelor's Degree"
    assert said("Work Experience 1", "CurrentEmployer") == "Yes" and said("Work Experience 1", "EndDate.year") == ""
    assert said("Work Experience 2", "CurrentEmployer") == "" and said("Work Experience 2", "EndDate.month") == "Nov"
    assert said("Work Experience 2", "BeginDate.month") == "Sep" and said("Work Experience 2", "BeginDate.year") == "2013"
    assert said("Work Experience 3", "Employer") is None


def test_oracle_entry_is_matched_by_school_and_years():
    assert who().tile_degree("Physics State University 01/2005 - 12/2009") == "PhD"
    assert who().tile_degree("Math City College 01/2004 - 12/2005") == "MEng"
    assert who().tile_degree("Math City College 01/1990 - 12/1994") is None


def test_address_suggestion_must_be_in_the_same_state_and_postal_code():
    opts = ["12 MAIN ST, LIBBY, MONTANA", "12 MAIN ST, AUSTIN, TEXAS, 78701", "12 MAIN ST CT, AUSTIN, TEXAS, 78701"]
    at = {"state": "Texas", "abbr": "TX"}
    assert street_parts("12 Main St Apt 4B") == ("12 Main St", "Apt 4B") and street_parts("12 Main St") == ("12 Main St", "")
    assert address_choice(opts, "12 Main St", at, "78701") == 1
    assert address_choice(opts, "12 Main St", at, "78702") is None and address_choice(opts, "12 Main St", at, "") is None


def test_referral_place_and_restriction_questions():
    yn = {"kind": "radio", "options": ["Yes", "No"]}
    a = who(how_heard="Job board", work_arrangement="Remote", noncompete="No")
    place = {**yn, "label": "Are you able to meet the work-location expectations stated in the job posting?"}
    assert a.decide({**yn, "label": "Were you referred to by a current Acme employee?"}).value == "No"
    assert isinstance(who(how_heard="Referral").decide({**yn, "label": "Were you referred to by a current Acme employee?"}), Ask)
    assert a.decide(place, jd_text="Workplace: Remote\nDo things").value == "Yes"
    assert isinstance(a.decide(place, jd_text="Do things, partly remote"), Ask)
    assert not fully_remote("Title: Dev - Remote\nLocation: hybrid")
    full = "Are you subject to any agreement or other restriction that may affect your work here (for example, a non-compete agreement)?"
    assert a.decide({**yn, "label": full[:60], "full": full}) == Answer("No", "facts", 1)
    full = "Do you have an agreement in place or any other type of prohibition or restriction which may prevent you from working at Acme? " \
           "This includes any agreement which contains a provision on non-competition, non-solicitation, confidentiality or trade secrets."
    assert a.decide({**yn, "label": full[:160], "full": full}) == Answer("No", "facts", 1)


def test_saved_posting_is_read_only_from_the_rows_own_folder(tmp_path):
    d = tmp_path / "X" / "7_1_Acme-Dev"
    d.mkdir(parents=True)
    (d / "jd.txt").write_text("Pay $1", encoding="utf-8")
    job = {"csvRow": 7, "company": "Acme", "jobDir": "X/7_1_Acme-Dev", "link": "https://himalayas.app/x"}
    assert row_posting(job, tmp_path) == "Workplace: Remote\nPay $1"
    assert row_posting({**job, "csvRow": 8}, tmp_path) == ""


def test_a_state_is_never_taken_for_another_ones_abbreviation():
    a = Answerer(Facts({"state": "New York", "profile": {"location": "New York, United States"}}))
    f = {"kind": "combobox", "label": "State"}
    assert a.decide({**f, "options": ["NE", "NJ", "NY"]}).value == "NY"
    assert isinstance(a.decide({**f, "options": ["NE", "NJ"]}), Ask)


def test_taleo_gets_the_resume_beside_the_cover_letter(tmp_path, monkeypatch):
    import asyncio

    from fsoi.agent import playbook as pb
    monkeypatch.setattr(pb, "row_resume", lambda job, **kw: str(tmp_path / "My_Resume.pdf"))
    did = []

    class Page:
        files = [{"name": "My_Cover.pdf", "box": "#c0", "resume": False}]

        async def run(self, name, *a):
            if name == "page-text":
                return {"text": "Relevant Files\n" + "\n".join(f["name"] for f in self.files)}
            return {"input": "#file", "attach": "#attach", "files": [dict(f) for f in self.files]}

        async def choose_file(self, css, path):
            did.append((css, path[-13:]))

        async def click(self, css, settle=0):
            did.append(css)
            if css == "#attach":
                self.files = [*self.files, {"name": "My_Resume.pdf", "box": "#c1", "resume": False}]
            elif css == "#c1":
                self.files[1]["resume"] = True

    async def go():
        p, me = Page(), pb.Playbook(None, scripts=None, tasks=None, bot=None, answerer=None, person="x", row=1, job={},
                                    target_id="T", submit_allowed=True)
        url = "https://a.taleo.net/x"
        assert await me._taleo_resume_missing(p, url) and not await me._taleo_resume_missing(p, "https://other.test/")
        await me._taleo_files(p, await p.run("attached-files"))
        assert me.steps == ["attached the resume"] and not await me._taleo_resume_missing(p, url)
        await me._taleo_files(p, await p.run("attached-files"))          # a second visit changes nothing
    asyncio.run(go())
    assert did == [("#file", "My_Resume.pdf"), "#attach", "#c1"]


def test_taleo_and_oracle_confirmations_count_as_sent():
    from fsoi.agent.playbook import SENT_RE
    assert SENT_RE.search("Thank you for your online job submission and for your interest")
    assert SENT_RE.search("Application submitted: You're all set, Test!")
    assert not SENT_RE.search("Review and Submit. Thank you for your interest")


def test_breezy_asks_where_the_person_lives():
    a = Answerer(Facts({"state": "New York", "profile": {"location": "New York, United States", "zip": "11223"}}))
    q = {"kind": "radio", "label": "Are you located in the United States?*",
         "options": ["Yes - I am located in the USA.", "Not Currently - I am interested in relocation.", "No - I am NOT interested in relocation."]}
    assert a.decide(q).option == 0
    assert not isinstance(Answerer(Facts({"profile": {"location": "Toronto, Ontario, Canada"}})).decide(q), Answer)
    assert a.decide({"kind": "text", "label": 'Please write where you are currently located. Example: "Chicago, IL"*'}).value == "New York, NY"
    assert a.decide({"kind": "text", "label": "Please write your zip code.*"}).value == "11223"
    assert a.lives_wrong({**q, "empty": False, "value": q["options"][2]}) and not a.lives_wrong({**q, "empty": False, "value": q["options"][0]})
    assert not a.lives_wrong({**q, "empty": True, "value": q["options"][0]})
    assert not a.lives_wrong({**q, "label": "Are you willing to relocate?", "empty": False, "value": q["options"][2]})


def test_embargo_countries_work_countries_pronouns_and_contact():
    a = Answerer(Facts({"citizenship": "US Citizen", "pronouns": "He/Him", "profile": {"location": "Austin, TX"}}))
    q = "Is your most recent country of citizenship one of the following countries: Cuba, Iran, North Korea (DPRK), or Syria?*"
    f = {"kind": "combobox", "label": q}
    assert a.decide({**f, "options": ["Yes", "No"]}).value == "No" and a.decide({**f, "options": ["Yes", "No"]}).option == 1
    assert a.lives_wrong({**f, "value": "Yes"}) and not a.lives_wrong({**f, "value": "No"}) and not a.lives_wrong({**f, "empty": True})
    assert isinstance(who().decide({**f, "options": ["Yes", "No"]}), Ask)
    ever = {**f, "label": "Have you ever worked in Cuba, Iran, North Korea or Syria?", "options": ["Yes", "No"]}
    assert isinstance(a.decide(ever), Ask)
    t = {"kind": "text", "label": "In what countries do you have the unrestricted right to work?*"}
    assert a.decide(t).value == "United States" and a.lives_wrong({**t, "value": "yes"}) and not a.lives_wrong({**t, "value": "United States"})
    p = {"kind": "text", "label": "Gender Pronouns (She/Her/Hers, He/Him/His, They/Them/Theirs, etc.)"}
    assert a.lives_wrong({**p, "value": "male"}) and not a.lives_wrong({**p, "value": "he/him"}) and a.decide(p).value == "He/Him"
    c = {"kind": "checkbox", "label": "How should we communicate with you? *", "options": ["Email", "Phone Call", "WhatsApp"]}
    assert a.decide(c).option == 0


def test_the_users_answer_and_the_real_degree_win_over_the_bots():
    a = Answerer(Facts({"qa": [{"q": "highest degree", "a": "PhD, Computer Science"}]}, saved={"built an llm app": "1"}))
    f = {"kind": "radio", "label": "Built an LLM app? *", "options": ["1", "2", "4"]}
    assert a.entry_wrong({**f, "value": "4"}) and not a.entry_wrong({**f, "value": "1"}) and not a.entry_wrong({**f, "value": "4", "empty": True})
    e = {"kind": "radio", "label": "What is your highest level of completed education? *",
         "options": ["High School Diploma", "Associate Degree", "Bachelor's Degree", "Master's Degree or Higher"]}
    if isinstance(a.decide(e), Answer):
        assert a.decide(e).option == 3
    assert degree_choice(e["options"], "PhD") == 3 and degree_choice(["Bachelor's Degree", "Master's Degree"], "PhD") is None
    assert a.lives_wrong({**e, "value": "Bachelor's Degree"}) == isinstance(a.decide(e), Answer)


def test_dayforce_choices_and_the_employer_of_an_imported_job():
    a = who(how_heard="Job board")
    f = {"kind": "combobox", "label": "How did you hear about this job?"}
    assert a.decide({**f, "options": ["Agent Referral", "Indeed", "Other"]}).value == "Other"
    assert a.decide({**f, "options": ["Agent Referral", "Online Job Board", "Other"]}).value == "Online Job Board"
    assert a.decide({"kind": "combobox", "label": "Preferred Contact Method", "options": ["Mobile Phone", "Email"]}).value == "Email"
    assert a.decide({"kind": "text", "label": f["label"] + " Additional Details"}).value == "Job board"
    box = "I agree to the Candidate Acknowledgement"
    assert who(accept_agreements=True).decide({"kind": "checkbox", "label": box, "options": [box]}).option == 0
    assert isinstance(a.decide({"kind": "checkbox", "label": box, "options": [box]}), Ask)
    assert a.job_company("Dev", "Sep 2013 - Nov 2024 • 11 years") == "Old Co"
    assert a.job_company("Dev", "Sep 2012 - Nov 2024") is None and a.job_company("Chef", "Sep 2013") is None


def test_country_code_list_never_means_the_minor_islands():
    o = ["\U0001f1fa\U0001f1f2 (+1) UNITED STATES MINOR OUTLYING ISLANDS", "\U0001f1fa\U0001f1f8 (+1) UNITED STATES OF AMERICA"]
    assert pick_option(o, "United States") == 1 and pick_option(o[:1], "United States") is None
    assert pick_option(["United States Minor Outlying Islands", "United States of America"], "United States") == 1


def test_one_box_for_the_legal_address_gets_all_of_it():
    f = Facts({"city": "Austin", "state": "Texas", "profile": {"address": "1 Oak St", "zip": "78701", "location": "Austin, TX, United States"}})
    assert f.profile("identity", "Permanent Legal Address*").startswith("1 Oak St, Austin, ") and f.profile("identity", "Permanent Legal Address*").endswith("78701")
    assert f.profile("identity", "Address Line 1") == "1 Oak St"


def test_eightfold_takes_the_resume_only_after_its_privacy_statement(tmp_path, monkeypatch):
    import asyncio

    from fsoi.agent import playbook as pm

    class Tab:
        asked, there, sent = False, False, 0

        async def choose_file(self, css, path):
            self.sent, self.asked = self.sent + 1, True

        async def click(self, **q):
            assert q["text"] == r"^i acknowledge$"
            hit, self.asked, self.there = self.asked, False, self.there or self.asked
            return {"clicked": hit}

        async def fields(self):
            return {"fields": [{"label": "Resume/CV", "resume": "x", "empty": not self.there}]}

    async def no_wait(_s):
        pass
    monkeypatch.setattr(pm, "row_resume", lambda job, **k: "Resume.pdf")
    for asked in (False, True):                      # True: the bot's own upload already waits behind the question
        tab = Tab()
        tab.asked = asked
        pb = pm.Playbook(None, scripts=None, tasks=None, bot=None, answerer=None, person="p", row=1, job={}, target_id="T",
                         submit_allowed=False, sleep=no_wait)
        assert asyncio.run(pb._attach_resume(tab, ".upload-resume-dropzone input[type=file]")) and tab.sent == (0 if asked else 1)


def test_a_wrong_country_code_is_seen():
    a = Answerer(Facts({"profile": {"location": "Austin, TX, United States"}}))
    f = {"kind": "combobox", "label": "Country code", "options": []}
    assert a.code_wrong({**f, "value": "(+1) United States Minor Outlying Islands"}) and a.code_wrong({**f, "value": "(+1) Canada"})
    assert not a.code_wrong({**f, "value": "(+1) United States of America"}) and not a.code_wrong({**f, "value": "", "empty": True})
    assert not a.code_wrong({**f, "label": "Country", "value": "Canada"})


def test_the_resume_of_the_last_application_is_replaced(tmp_path, monkeypatch):
    import asyncio

    from fsoi.agent import playbook as pm
    from fsoi.agent.tasks import TaskStore

    class Tab:
        sent = 0

        async def choose_file(self, css, path):
            self.sent += 1

        async def click(self, **q):
            return {"clicked": False}

        async def run(self, name, *a):
            return {}

        async def fields(self):
            return {"fields": [{"i": 0, "kind": "file", "label": "Resume/CV", "required": True, "empty": False,
                                "resume": ".upload-resume-dropzone input[type=file]"}]}

    async def no_wait(_s):
        pass
    monkeypatch.setattr(pm, "row_resume", lambda job, **k: "Resume.pdf")
    for steps, want in (([], 1), (["panel Autofill: uploaded Resume.pdf"], 0)):
        tab = Tab()
        pb = pm.Playbook(None, scripts=None, tasks=TaskStore(tmp_path / "t.json"), bot=None, answerer=Answerer(Facts({})), person="p", row=1,
                         job={}, target_id="T", submit_allowed=False, sleep=no_wait)
        pb.steps = list(steps)
        assert asyncio.run(pb._fill_rest(tab, "https://x.test/")) is None and tab.sent == want
        assert asyncio.run(pb._fill_rest(tab, "https://x.test/")) is None and tab.sent == want      # once in each run
