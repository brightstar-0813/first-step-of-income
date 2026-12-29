from fsoi.agent.answers import Answer, Answerer, Ask, Facts, classify, pick_option, posted_salary_floor, salary_text

FACTS = Facts({"work_authorized": "Yes", "sponsorship": "No", "gender": "Male", "veteran": "I am not a protected veteran",
               "years": {"python": 8}, "qa": [{"q": "favourite stack", "a": "Python + Postgres"}]})


def test_classify():
    assert classify("Will you now or in the future require visa sponsorship?") == "sponsorship"
    assert classify("Are you legally authorized to work in the United States?") == "authorization"
    assert classify("What are your salary expectations?") == "salary"
    assert classify("Have you previously worked for or applied to this company?") == "applied_before"


def test_salary_floor_and_defaults():
    assert posted_salary_floor("Pay range $120,000 - $150,000 per year") == {"value": 120000, "per": "year"}
    assert posted_salary_floor("$55-$65/hr")["per"] == "hour"
    assert salary_text("Desired salary", "") == "150000"
    assert salary_text("Desired hourly rate", "") == "72"
    assert salary_text("Expected monthly salary", "") == "12500"
    assert salary_text("Desired hourly rate", "Range $104,000 - $130,000") == "50"


def test_pick_option_never_declines():
    opts = ["Select...", "Decline to self-identify", "I prefer not to say", "Male", "Female"]
    assert pick_option(opts, "Male") == 3
    assert pick_option(["Select", "Prefer not to answer"], "anything", allow_any=True) is None
    assert pick_option(["Yes, I am authorized", "No"], "Yes") == 0


def test_backbone_from_facts_or_ask():
    a = Answerer(FACTS)
    r = a.decide({"label": "Do you require sponsorship?", "kind": "select", "options": ["Yes", "No"]})
    assert isinstance(r, Answer) and r.value == "No" and r.source == "facts"
    r = a.decide({"label": "Race / ethnicity", "kind": "select", "options": ["Asian", "White", "Decline to self-identify"]})
    assert isinstance(r, Ask)                      # never invents EEO, never declines
    r = a.decide({"label": "Years of experience with Python", "kind": "text"})
    assert isinstance(r, Answer) and r.value == "8"
    r = a.decide({"label": "Years of experience with Rust", "kind": "text"})
    assert isinstance(r, Ask)


def test_standard_answers_and_qa():
    a = Answerer(Facts())
    assert a.decide({"label": "When can you start?", "kind": "text"}).value == "Immediately"
    assert a.decide({"label": "Have you applied here before?", "kind": "radio", "options": ["Yes", "No"]}).value == "No"
    assert Answerer(FACTS).decide({"label": "Your favourite stack?", "kind": "text"}).value == "Python + Postgres"
    assert isinstance(a.decide({"label": "Resume", "kind": "file"}), Ask)


def test_open_question_needs_llm():
    class FakeLLM:
        def open_answer(self, **kw):
            return "Because the role fits my backend work."
    f = {"label": "Why do you want to work here?", "kind": "textarea"}
    assert isinstance(Answerer(FACTS).decide(f), Ask)
    r = Answerer(FACTS, llm=FakeLLM(), profile_summary="backend engineer").decide(f)
    assert isinstance(r, Answer) and r.source == "llm"


def test_facts_load_rejects_bad_person(tmp_path):
    (tmp_path / "people").mkdir()
    (tmp_path / "people" / "person-a.toml").write_text('gender = "Female"\n', encoding="utf-8")
    assert Facts.load(tmp_path, "person-a").get("gender") == "Female"
    assert Facts.load(tmp_path, "../person-a").data == {}


def test_workday_questions():
    from datetime import datetime
    from fsoi.agent.playbook import date_parts
    a, yes_no = Answerer(Facts({"qa": [{"q": "total years of experience", "a": "25"}]})), ["Select One", "Yes", "No"]
    age = {"label": "Are you over the age of 18?*", "kind": "combobox", "options": yes_no}
    assert a.decide(age).value == "Yes" and isinstance(Answerer(Facts()).decide(age), Ask)
    assert isinstance(a.decide({**age, "label": "Are you under the age of 18?"}), Ask)
    assert classify("Do you have over 18 months of experience with Go?") != "adult"
    # what the person signed with an employer is theirs to say, never a standard "No"
    signed = {"label": "Have you previously signed or are you subject to any non compete, non solicitation?", "kind": "combobox", "options": yes_no}
    assert isinstance(a.decide(signed), Ask)
    assert Answerer(Facts({"noncompete": "No"})).decide(signed).value == "No"
    when = a.decide({"label": "When are you available to start?*", "kind": "date"}).value
    assert when == datetime.now().strftime("%m/%d/%Y")
    assert isinstance(a.decide({"label": "When did you leave?", "kind": "date"}), Ask)
    assert date_parts("01/05/2027", ["Month", "Day", "Year"]) == ["01", "05", "2027"]
    assert date_parts("soon", ["Month", "Day", "Year"]) == [] == date_parts("01/05/2027", ["Hour"])


def test_disability_boxes_under_a_plain_heading():
    boxes = {"label": "Please check one of the boxes below:*", "kind": "checkbox", "options": [
        "Yes, I have a disability, or have had one in the past", "No, I do not have a disability and have not had one in the past",
        "I do not want to answer"]}
    assert Answerer(Facts({"disability": "No, I do not have a disability"})).decide(boxes).option == 1
    assert isinstance(Answerer(Facts()).decide(boxes), Ask)
    assert pick_option(["I do not want to answer"], "", allow_any=True) is None


def test_entries_of_a_list_are_answered_from_their_own_resume_entry():
    jobs = [{"company": "Acme", "title": "Engineer", "start": "09/01/2009", "end": "10/01/2013"},
            {"company": "Acme", "title": "Director", "start": "10/01/2013", "end": ""}]
    schools = [{"school": "NYU", "degree": "PhD", "major": "CS", "start": "01/01/2005", "end": "01/01/2009"},
               {"school": "MIT", "degree": "MEng", "major": "EE", "start": "01/01/2000", "end": "01/01/2001"},
               {"school": "MIT", "degree": "BS", "major": "CS", "start": "01/01/1996", "end": "01/01/2000"}]
    a = Answerer(Facts({"english": "fluent", "profile": {"jobs": jobs, "schools": schools, "school": "NYU", "degree": "PhD"}}))

    def ask(label, kind="date", options=None, **near):
        return a.decide({"label": label, "kind": kind, "options": options, "near": {"name": label.split(":")[0], **near}})
    assert ask("Work Experience 2: From*", company="Acme", title="Engineer").value == "09/01/2009"
    assert ask("Work Experience 2: To*", company="Acme", title="Engineer").value == "10/01/2013"
    assert ask("Work Experience 1: From*", company="Acme", title="Director").value == "10/01/2013"
    assert isinstance(ask("Work Experience 1: To*", company="Acme", title="Director"), Ask)      # still there
    assert isinstance(ask("Work Experience 3: From*", company="Acme", title="Manager"), Ask)
    degrees = ["Select One", "Associates", "Bachelors", "Certificate", "Doctorate", "JD", "Masters", "MBA", "Other"]
    got = [ask(f"Education {n}: Degree*", "combobox", degrees).value for n in (1, 2, 3)]
    assert got == ["Doctorate", "Masters", "Bachelors"]               # never the highest one for every school
    assert [ask(f"Education {n}: School or University*", "combobox").value for n in (1, 2, 3)] == ["NYU", "MIT", "MIT"]
    assert isinstance(ask("Education 4: Degree*", "combobox", degrees), Ask) and isinstance(ask("Education 1: Degree*", "combobox", degrees, school="MIT"), Ask)
    levels = ["Select One", "Basic", "Fluent", "Intermediate"]
    assert ask("Language 1: Read*", "combobox", levels).value == "Fluent" and ask("Language 1: Language*", "combobox", ["Akan", "English"]).value == "English"
    assert isinstance(ask("Language 2: Read*", "combobox", levels), Ask)
    wrong = lambda label, value: a.entry_wrong({"label": label, "value": value, "near": {"name": label.split(":")[0]}})
    assert wrong("Education 2: Degree*", "Doctorate") and not wrong("Education 2: Degree*", "Masters")
    assert wrong("Education 2: School*", "NYU") and not wrong("Education 3: School*", "MIT") and not wrong("Education 1: Degree*", "")


def test_sms_sign_up_with_consent_options_follows_the_saved_answer():
    f = {"label": "Never miss a new career opportunity! Sign up to receive SMS text notifications of next steps", "kind": "combobox",
         "options": ["Select One", "I consent", "I do not consent"]}
    assert Answerer(Facts({"sms_consent": "No"})).decide(f).value == "I do not consent"
    assert Answerer(Facts({"sms_consent": "Yes"})).decide(f).value == "I consent"


def test_own_answer_replaces_a_different_one_on_the_page():
    a = Answerer(Facts({"sms_consent": "No"}, {"sign up to receive sms": "I consent", "drug test": "Yes"}))
    wrong = lambda label, value: a.entry_wrong({"label": label, "kind": "combobox", "value": value})
    assert wrong("Sign up to receive SMS*", "I do not consent") and not wrong("Sign up to receive SMS*", "I consent")
    assert wrong("Drug test?*", "No") and not wrong("Drug test?*", "Yes") and not wrong("Drug test?*", "")
    assert not wrong("Another question", "No")


def test_authorized_without_sponsorship_is_a_yes_for_who_needs_none():
    ask = lambda q, **f: Answerer(Facts({"work_authorized": "Yes", "sponsorship": "No", **f})).decide({"label": q, "kind": "radio", "options": ["Yes", "No"]})
    for q in ("Are you legally authorized to work in the United States without sponsorship?",
              "Are you authorized to work in the US without the need for visa sponsorship now or in the future?",
              "Can you work in the United States without employer sponsorship?"):
        assert ask(q).value == "Yes" and ask(q, sponsorship="Yes").value == "No"
        assert isinstance(ask(q, work_authorized=None), Ask)
    assert ask("Will you now or in the future require sponsorship to work in the United States?").value == "No"
    assert ask("Are you unable to work in the US without sponsorship?").value == "No"
    assert isinstance(ask("Are you legally authorized to work in the US and will you require sponsorship?"), Ask)      # two questions in one
