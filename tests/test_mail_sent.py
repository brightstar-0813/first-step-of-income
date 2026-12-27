"""An employer's mail proves that the person sent a waiting form; only a confirmation link on the very site is opened."""
import asyncio

from fsoi.agent import mail

AT = 1000
ROW = {"row": 32, "company": "Red Hawk Technologies Llc", "title": "AI Engineer", "at": AT}


def m(subject, sender="Red Hawk Technologies", preview="", when=AT + 1):
    return {"from": sender, "subject": subject, "preview": preview, "when": when}


def test_only_a_newer_confirmation_of_this_company_counts():
    ok = m("Thank you for applying to Red Hawk Technologies")
    assert mail.sent_rows([ok], [ROW]) == [32]
    assert mail.sent_rows([m("Thanks for applying to Payabli", "Workable", "Your application was submitted successfully.")],
                          [{**ROW, "row": 1, "company": "Payabli"}]) == [1]
    for no in ({**ok, "when": AT - 1}, {**ok, "when": None}, m("Verify your candidate account"),
               m("Thank you for applying to Blue Hawk", "Blue Hawk", "Red Hawk Technologies also hires"),
               m("Your application to Red Hawk Technologies", preview="Thank you for applying. Unfortunately we decided to pursue other candidates")):
        assert mail.sent_rows([no], [ROW]) == []


def test_two_rows_of_one_company_need_the_title():
    two = [ROW, {**ROW, "row": 33, "title": "Data Engineer"}]
    assert mail.sent_rows([m("Thank you for applying to Red Hawk Technologies")], two) == []
    assert mail.sent_rows([m("Thank you for applying to Red Hawk Technologies", preview="Data Engineer: we received your application")], two) == [33]


def test_account_link_takes_the_new_mail_not_the_old_one(monkeypatch):
    links = iter(["old", "old", "new"])
    state = {"link": ""}

    class Tab:
        def __init__(self, *a, **k): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *a): pass
        async def url(self): return "https://outlook.live.com/mail/inbox/id/1"
        async def front(self): pass
        async def run(self, name, site): return {"list": True, "row": {"x": 1, "y": 1}, "link": state["link"]}
        async def click_at(self, x, y): state["link"] = next(links)
    monkeypatch.setattr(mail, "Page", Tab)

    class Cdp:
        async def targets(self): return [{"type": "page", "targetId": "M", "url": "https://outlook.live.com/mail/inbox"}]

    async def now(s): pass
    assert asyncio.run(mail.account_link(Cdp(), None, "acme.wd5.myworkdayjobs.com", None, old="old", sleep=now)) == "new"


def test_a_mail_for_a_sent_job_does_not_count_for_the_next_one_at_that_company():
    left = {**ROW, "siblings": 1}                    # the other job was sent: only this one still waits
    assert mail.sent_rows([m("Thank you for applying to Red Hawk Technologies")], [left]) == []
    assert mail.sent_rows([m("Thank you for applying to Red Hawk Technologies", preview="AI Engineer: we received your application")], [left]) == [32]
