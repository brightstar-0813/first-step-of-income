"""Questions everyone who applies answers the same way must not wait for the user (seen on Samsara, Airbnb, Asana, DigitalOcean, Headway, 15Five)."""
import asyncio

import pytest

from fsoi.agent.answers import Answer, Answerer, Ask, Facts

FACTS = {"accept_agreements": True, "noncompete": "No", "race": "White", "hispanic": "No", "disability": "No, I do not have a disability", "how_heard": "Job board",
         "citizenship": "US Citizen", "work_authorized": "Yes", "sponsorship": "No",
         "profile": {"location": "New York, United States", "employer": "Acme AI"}, "state": "New York"}
AI = "AI Policy for Interviewers*: Please do not use any AI tools during any part of the interview process. Please indicate Yes if you have read and agree."
YN = ["Yes", "No"]


def said(label, options=(), kind="combobox", company="Samsara", saved=None, **more):
    a = Answerer(Facts(dict(FACTS), saved or {})).decide({"label": label, "kind": kind, "options": list(options), "i": 0, **more}, company=company)
    return a.value if isinstance(a, Answer) else a


@pytest.mark.parametrize("label,options,kind,want", [
    ("Processing of Personal Data*", ["Acknowledge/Confirm"], "combobox", "Acknowledge/Confirm"),
    ("Airbnb Candidate Privacy Policy*", ["I acknowledge that I have read and understood the Airbnb Candidate Privacy Policy."], "combobox",
     "I acknowledge that I have read and understood the Airbnb Candidate Privacy Policy."),
    ("GDPR Notification: Please read the applicable GDPR Notification at the bottom of this page and confirm your acknowledgement and agreement here. *",
     ["Acknowledge/Agree"], "checkbox", "Acknowledge/Agree"),
    ("I understand and agree that Headway may contact additional references beyond the references you provide to validate your previous employment.", ["Yes"], "radio", "Yes"),
    ("[Compensation] Do you accept the listed salary range for this position?*", YN, "combobox", "Yes"),
    ("This role may require an in-person interview. Please confirm you would be to travel if needed. *", ["Select...", *YN], "select", "Yes"),
    ("Where have you learned about Samsara? Select all that apply.*", ["LinkedIn", "Podcast", "Other"], "combobox", "Other"),
    ("Do you have a physical or mental disability, impairment, or condition that substantially limits major life activity? *",
     ["Yes, I have a disability (or previously had a disability)", "No, I don\u2019t have a disability", "I prefer to self describe"], "combobox", "No, I don\u2019t have a disability"),
    ("Please identify your ethnicity.*", ["Hispanic or Latino", "Not Hispanic or Latino"], "combobox", "Not Hispanic or Latino"),
    ("Which metropolitan area are you currently based in?*", ["Austin", "New York", "Others"], "combobox", "New York"),
    ("Asana is seeking the below information for complying with U.S. export control laws. Are you a citizen or legal permanent resident of Cuba, Iran, North Korea, Syria or Ukraine (Crimea region)?*",
     YN, "combobox", "No"),
    ("Do you have authorization to work for any employer in the US?", YN, "radio", "Yes"),
    ("Which US time zone do you work from? *", ["Pacific", "Mountain", "Central", "Eastern"], "radio", "Eastern"),
    ("Does your range reflect Base Pay or On-Target Earnings *", ["Annual Base Salary", "On-Target Earnings (OTE)"], "checkbox", "Annual Base Salary")])
def test_the_agent_answers_it_alone(label, options, kind, want):
    assert said(label, options, kind) == want


def test_an_earlier_job_there_and_its_follow_up():
    q = 'Have you been employed, or otherwise engaged, by an Asana entity in the past? (Previous independent contractors, select "Yes.")*'
    assert said(q, YN, company="Asana") == "No"
    more = "If you answered \u201cYes,\u201d please list the U.S. government entity you worked for. If not applicable, type 'N/A.' *"
    assert said(more, kind="text", before="No, I have never.") == "N/A"
    assert said(more, kind="text", before="Yes, I do work there.") != "N/A" and said(more, kind="text") != "N/A"


def test_a_promise_about_ai_counts_only_for_the_company_it_was_made_to():
    f = dict(options=YN, full=AI)
    assert isinstance(said("AI Policy for Interviewers*", **f), Ask)
    mine = {"samsara ai policy for interviewers": "Yes"}
    assert said("AI Policy for Interviewers*", saved=mine, **f) == "Yes"
    assert isinstance(said("AI Policy for Interviewers*", saved=mine, company="Other Corp", **f), Ask)


@pytest.mark.parametrize("label,options", [
    ("Privacy and arbitration: I waive my right to a jury trial", ["I agree"]),
    ("Do you consent to the sale of your personal data for marketing?", ["Yes"]),
    ("Biometric personal data consent", ["I acknowledge"])])
def test_what_gives_something_up_is_no_routine(label, options):
    assert Answerer(Facts(dict(FACTS)))._routine({"kind": "radio"}, label, options) is None


WHY = {"label": "Why Coalition (What makes you excited to join our team?)*", "kind": "textarea", "options": [], "i": 0,
       "full": "Why Coalition?: With the increase of spam and fraudulent applications due to AI, we\u2019re hoping you can write a genuine, human response as to why you\u2019re interested."}


@pytest.mark.parametrize("full", ["Please answer this question without using AI tools: why us?", "Do not use ChatGPT to write your answer. What drives you?"])
def test_where_ai_is_forbidden_it_never_writes(full):
    from fsoi.agent.playbook import Playbook
    pb = Playbook.__new__(Playbook)                  # no bot: asking Apply Assist would fail
    f, a = {**WHY, "full": full}, Answerer(Facts(dict(FACTS)))
    assert isinstance(a.decide(f), Ask) and a.only_user({**f, "value": "Written by the bot"})
    assert isinstance(asyncio.run(pb._assisted(f, Ask("x", "open"))), Ask)
    a = Answerer(Facts(dict(FACTS), {"why coalition what makes you excited to join our team": "Because of the people."}))
    assert a.decide(f).value == "Because of the people." and not a.only_user(f)


@pytest.mark.parametrize("label", ["Describe an AI system you built that generated answers for customers", "How would you evaluate the responses of an LLM?",
                                   "LinkedIn Profile*: This helps us combat fraudulent & AI driven applications."])
def test_ordinary_questions_about_ai_stay_with_the_agent(label):
    from fsoi.agent.answers import own_words
    assert not own_words({"kind": "textarea", "label": label})


def test_a_promise_already_made_is_not_asked_again_on_the_filled_form():
    a = Answerer(Facts(dict(FACTS), {"samsara ai policy for interviewers": "Yes"}))
    f = {"label": "AI Policy for Interviewers*", "full": AI, "kind": "combobox", "options": YN, "value": "Yes"}
    assert a.only_user(f)
    a.company = "Samsara"
    assert not a.only_user(f) and a.decide(f).value == "Yes"


def test_the_same_consent_counts_with_this_employers_name_in_it():
    text = "By checking this box, I consent to {} collecting, storing, and processing my responses to the demographic data"
    old = {"gdpr demographic data consent given": text.format("Block")[:100]}
    ask = lambda opt, co="Asana": said("gdpr_demographic_data_consent_given", [opt[:100]], "checkbox", co, old)
    assert ask(text.format("Asana")) == text.format("Asana")[:100]
    assert isinstance(ask("By checking this box, I consent to Asana selling and sharing all of my personal data with its many partners"), Ask)


def test_levers_city_is_chosen_from_its_suggestions():
    from fsoi.agent.playbook import Playbook

    class Box:
        typed, looked = "", 0
        async def select_all(self): pass
        async def key(self, k): pass
        async def type_keys(self, t): self.typed = t

        async def click(self, css, text, settle):
            import re
            self.looked += 1
            return {"clicked": self.looked > 1 and any(re.search(text, o) for o in ("New York, NY, USA", "New York, MO, USA"))}
    pb, box = Playbook.__new__(Playbook), Box()
    pb.answerer = Answerer(Facts(dict(FACTS)))

    async def no_wait(*_): pass
    pb.sleep = no_wait
    assert asyncio.run(pb._city(box)) and box.typed == "New York, NY" and box.looked == 2


def test_greenhouses_confirmation_address_counts_whatever_the_company_writes_there():
    from fsoi.agent.playbook import SENT_RE
    assert SENT_RE.search("https://job-boards.greenhouse.io/embed/job_app/confirmation?for=asana&token=7964388")
    assert not SENT_RE.search("https://job-boards.greenhouse.io/embed/job_app?for=asana&token=7964388")


def test_a_parked_job_comes_back_once_when_a_new_version_can_answer(tmp_path):
    from fsoi.agent.parked import Parked
    p, a = Parked(tmp_path), Answerer(Facts(dict(FACTS)))
    learned = lambda r, f: a.manages(f, r["company"])
    q = lambda label, kind, *options: {"label": label, "kind": kind, "options": list(options)}
    jobs = {1: [q("Processing of Personal Data*", "combobox", "Acknowledge/Confirm")], 2: [q("AI Policy for Interviewers*", "combobox", *YN) | {"full": AI}],
            3: [q("In 2-3 sentences please tell us your experience with Cloud Based Services.", "textarea")], 4: [{**WHY, "full": "Please answer without using AI: why us?"}],
            6: [q("Candidate Privacy Policy*", "combobox")], 7: [q("Annual Base Salary", "checkbox", "Annual Base Salary", "OTE")],
            8: [q("If you answered \u201cYes,\u201d please list the entity. If not applicable, type 'N/A.' *", "text")],
            5: [q("Interview Recording Consent", "radio", "Yes, I consent to be recorded", "Opt out of recording")]}
    for row, fields in jobs.items():
        p.add("test-person", {"csvRow": row, "link": f"https://x.test/{row}", "company": "Acme"}, "question", fields=fields, ver="old")
    assert [r["row"] for r in p.ready("test-person", {}, "new", learned)] == [1, 3, 6, 7, 8]     # the others are the user's to answer
    assert p.ready("test-person", {}, "old", learned) == []                             # tried with this version already


# ---- the job on a company's list, and a job that is gone ----

class ListPage:
    """A site whose job list names the same title for two countries (Coalition)."""

    HOME = "https://www.example.com"

    def __init__(self, places):
        self.at, self.places = f"{self.HOME}/jobs", places

    async def url(self): return self.at
    async def goto(self, u): self.at = u

    async def run(self, name):
        if name != "job-links":
            return {"inputs": 1}
        if self.at.endswith("/jobs"):
            return {"links": [{"text": "AI Engineer", "href": f"{self.HOME}/job/{i}"} for i in range(len(self.places))]
                    + [{"text": "Staff AI Engineer", "href": f"{self.HOME}/job/9"}, {"text": "AI Engineer", "href": "https://elsewhere.example.org/job"}], "text": "Careers"}
        return {"links": [], "text": f"AI Engineer Engineering | Any location, {self.places[int(self.at[-1])]} Apply Now Back"}


@pytest.mark.parametrize("places,found", [(["Canada", "United States"], 1), (["Canada"], None), (["United States", "United States"], None)])
def test_the_job_is_found_on_the_companys_list(places, found):
    from fsoi.agent.playbook import Playbook
    pb, page = Playbook.__new__(Playbook), ListPage(places)
    pb.job, pb.answerer = {"title": "AI Engineer"}, Answerer(Facts(dict(FACTS)))

    async def no_wait(*_): pass
    pb.sleep = no_wait
    link = asyncio.run(pb._on_the_list(page))
    assert link == (f"{page.HOME}/job/{found}" if found is not None else "")
    assert page.at == (link or f"{page.HOME}/jobs")          # nothing that fits: back where it was


# ---- what Apply Assist may never send, and small print ----

@pytest.mark.parametrize("text,bad", [
    ("My r\u00e9sum\u00e9 does not specify a delivery timeline or quantified outcome for this initiative.", True),
    ("My job search timeline and any competing deadlines have not been specified.", True),
    ("Specific preferred working hours and availability have not been established.", True),
    ("I do not have enough information to answer.", True),
    ("I built tooling that was not available before and cut review time.", False),
    ("Python, C++, Java, Go, SQL, and JavaScript.", False)])
def test_a_text_about_the_resumes_gaps_is_no_answer(text, bad):
    from fsoi.agent.answers import NO_ANSWER_RE
    assert bool(NO_ANSWER_RE.search(text)) == bad


def test_a_wish_for_a_human_answer_may_be_written_by_the_agent():
    from fsoi.agent.answers import own_words
    assert not own_words(WHY) and not Answerer(Facts(dict(FACTS))).only_user(WHY)


def test_outside_work():
    a = Answerer(Facts({**FACTS, "outside_work": "No"}))
    for q in ("Outside Work and Advisory Disclosure", "If hired by Acme, do you intend to maintain any outside employment, consulting, contract work or other work activity?*"):
        assert a.decide({"label": q, "kind": "radio", "options": YN}).value == "No"
        assert isinstance(said(q, YN, "radio"), Ask)


def test_data_consent_how_heard_and_remote_work():
    box = "By checking this box, I agree to allow Care Access to store and process my data for the purpose of c"
    assert said("gdpr_processing_consent_given", [box], "checkbox") == box
    places = ["ChatGPT or another AI assistant used while applying", "Job board", "Other"]
    assert said("How did you first learn about TRM or this role?", places) == "Job board"
    assert not Answerer(Facts(dict(FACTS))).only_user({"label": "How did you first learn about TRM or this role?", "options": places, "kind": "combobox"})
    assert said("Have you previously worked in a remote or hybrid environment?", YN, "radio") == "Yes"
    assert said("Have you previously worked in a remote or hybrid environment?", ["Yes, fully remote", "Yes, hybrid", "No"], "radio") == "Yes, fully remote"


# ---- Virta Health ----

def test_relatives_there_and_the_follow_up():
    assert said("Do you have any familial relationships with current Virta employees?", ["No", "Yes"], "radio", "Virta Health") == "No"
    more = "If you have a familial relationship to a current Virta employee, please provide their name. If you have no familial relationships please write 'n/a'."
    assert said(more, kind="textarea", company="Virta Health") == "N/A"


@pytest.mark.parametrize("places,want", [
    (["United States", "United Arab Emirates", "Palestine"], "United States"),               # nothing but countries
    (["New York, Missouri, United States", "United States"], None),                          # cities: a near miss is no answer
    (["Austin, Texas, United States", "United States"], None)])
def test_a_location_list_of_countries_gets_the_country(places, want):
    from fsoi.agent.playbook import Playbook

    class List:
        typed, clicked = "", None
        async def select_all(self): self.typed = ""
        async def key(self, k): self.typed = ""
        async def type_text(self, t): self.typed = t

        async def click_at(self, x, y): self.clicked = self.hits()[y]

        def hits(self): return [o for o in places if self.typed and set(self.typed.lower().replace(",", "").split()) & set(o.lower().replace(",", "").split())]

        async def run(self, name, *a):
            return {"open": self.clicked is None, "x": 1, "y": 1, "options": [{"text": o, "x": 1, "y": i, "inView": True} for i, o in enumerate(self.hits())]}
    pb, p = Playbook.__new__(Playbook), List()

    async def nothing(*_, **__): pass
    pb.sleep = pb._unfold = pb._close_menu = nothing
    at = {"city": "New York", "state": "New York", "abbr": "NY", "country": "United States"}
    assert asyncio.run(pb._pick(p, "New York, United States", at)) is (want is not None) and p.clicked == want


@pytest.mark.parametrize("q,near", [
    ("Do you live within a 60 miles radius of the following locations: Brooklyn, NY, San Francisco, CA, or Dublin, IE?*", True),
    ("Do you live within 25 miles of New York, NY?", True),
    ("Do you live within 60 miles of San Francisco, CA or Brooklyn, MI?", False),
    ("Do you live within 60 miles of Newark, NJ?", False)])          # near, but the agent does not know distances
def test_living_near_a_named_city(q, near):
    a = said(q, ["Select One", *YN])
    assert a == "Yes" if near else isinstance(a, Ask)


# ---- Etsy ----

def test_a_race_list_that_says_not_hispanic_everywhere_is_still_about_race():
    races = ["Select One", "Asian (Not Hispanic or Latino) (United States of America)", "Hispanic or Latino (United States of America)",
             "White (Not Hispanic or Latino) (United States of America)"]
    assert said("Please select your race:*", races) == races[3]


def test_confidentiality_terms_and_privacy_policy_in_one_box():
    box, text = "Yes, I understand and agree to Etsy\u2019s Confidentiality Terms and Candidate Privacy Policy.*", "Terms and Conditions: If you wish not to be contacted, request to delete your information."
    assert said("Terms and Conditions", [box], "checkbox", "Etsy", full=text, terms=418) == box
    assert Answerer(Facts(dict(FACTS)))._routine({"kind": "checkbox"}, text + " Disputes go to binding arbitration.", [box]) is None


NY = {"profile": {"location": "New York, United States", "schoolEnd": "2009", "address": "1 Test St", "zip": "10001", "name": "Test Person"},
      "state": "New York", "accept_agreements": True}


def told(label, options=(), kind="radio", **more):
    return Answerer(Facts(dict(NY))).decide({"label": label, "kind": kind, "options": list(options), "required": True, "empty": True, **more})


def test_lives_in_none_of_the_places_named():
    q = "Do you reside in the San Francisco, CA or Seattle, WA area?"
    assert told(q, ["Yes", "No"]).value == "No"
    for ask in ("Do you reside in the New York, NY or Seattle, WA area?", "Do you live in the Bay Area?",
                "Do you live in Austin, TX or are you willing to relocate?", "Do you live in the Buffalo, NY area?"):
        got = told(ask, ["Yes", "No"])
        assert not (isinstance(got, Answer) and got.value == "No"), ask


def test_applies_for_the_remote_location_or_the_own_city():
    q = "Locations where you would like to apply"
    assert told(q, ["Menlo Park, CA", "Remote, US"], "checkbox").value == "Remote, US"
    assert told(q, ["New York, NY", "Remote, US"], "checkbox").value == "New York, NY"
    assert isinstance(told(q, ["Menlo Park, CA", "Remote, Canada"], "checkbox"), Ask)


def test_graduation_year_and_the_whole_mailing_address():
    assert told("Graduation Date or Anticipated Graduation Date", kind="text", inputType="text").value == "2009"
    assert "10001" in told("Physical Mailing Address", kind="textarea").value and "New York" in told("Physical Mailing Address", kind="textarea").value


def test_smartrecruiters_privacy_box():
    text = ("Please be informed that your application to this job offer will trigger some processing of your personal data by the recruiting "
            "company, the data controller. For more information, please refer to the recruiting company's privacy notice.")
    assert told(text[:160], ["I acknowledge"], "checkbox", full=text).option == 0


def test_lists_that_the_site_made_from_the_resume():
    facts = Facts({"profile": {"phone": "+1 (212) 555-0100", "name": "Test Person", "jobs": [{"company": "Acme", "title": "Engineer", "start": "11/01/2024", "end": ""}],
                               "schools": [{"school": "MIT", "degree": "PhD", "major": "Electrical Engineering and Computer Science"}]}})
    who = Answerer(facts)
    row = lambda part, options=(), kind="Education": who.listed({"listed": {"name": f"{kind} 1", "part": part}, "options": list(options)})
    assert row("Program", ["Computer Science", "Education", "Electrical Engineering"]) == "Electrical Engineering"
    assert row("Program", ["Art", "Law"]) is None
    assert row("StudyLevel", ["Doctorate (Academic)", "Doctorate (Professional)", "Post-Doctorate"]) == "Doctorate (Academic)"
    assert row("BeginDate.day", kind="Work Experience") == "11/01/2024" and row("EndDate.day", kind="Work Experience") == ""
    ask = lambda label, **more: who.decide({"label": label, "kind": "text", "options": [], "required": True, "empty": True, **more}).value
    assert ask("Home/Area Code") == "212" and ask("Home Phone #", split=True) == "5550100"
    assert ask("Electronic Signature : Please sign with your full name (first name and last name or surname)") == "Test Person"
