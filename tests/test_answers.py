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
