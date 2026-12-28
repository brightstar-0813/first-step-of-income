"""Employers' mail in Outlook's Junk folder: read in a tab of its own, confirms applications, and an invitation becomes one card."""
import asyncio

import pytest

from fsoi.agent import mail
from fsoi.agent.tasks import TaskStore

BOARD = "https://www.remoterocketship.com/us/company/netflix-3/jobs/engineer/"
SENT = [{"company": "Netflix 3", "link": BOARD}, {"company": "Acme Inc", "link": "https://jobs.x.test/1"}]


def m(subject, sender="Acme", preview="", **kw):
    return {"from": sender, "addr": "jobs@acme.test", "subject": subject, "preview": preview, "when": 2000, "unread": True, "junk": True, "key": subject, **kw}


def test_the_boards_number_is_not_part_of_the_name():
    assert mail.firm_of("Netflix 3", BOARD) == "netflix" and mail.firm_of("Facebook 3", BOARD) == "meta"
    assert mail.firm_of("Level 3", "https://jobs.x.test/1") == "level 3" and mail.firm_of("Acme, Inc.") == "acme"
    got = m("Eugene, we have received your application for Machine Learning Engineer", "Careers Netflix", "Thank you for applying")
    row = {"row": 155, "company": "Netflix 3", "title": "Machine Learning Engineer", "at": 1000}
    assert mail.sent_rows([got], [{**row, "link": BOARD}]) == [155]
    assert mail.sent_rows([got], [{**row, "link": "https://jobs.x.test/1"}]) == []


def test_only_an_invitation_from_an_employer_applied_to_counts():
    yes = m("Interview with Acme"), m("Next steps", "Careers Netflix", "Please share your availability for a call")
    assert mail.junk_invites(list(yes), SENT) == list(yes)
    for no in (m("Interview tips", "Some Newsletter"), m("Interview with Acme", unread=False), m("Interview with Acme", junk=False),
               m("Thank you for applying to Acme", preview="We may schedule an interview"), m("Acme news"),
               m("Your interview at Acme", preview="Unfortunately we decided to proceed with others"), m("Interview", "Acmeology")):
        assert mail.junk_invites([no], SENT) == [], no["subject"]


def test_one_card_per_mail_even_after_it_was_closed(tmp_path):
    tasks = TaskStore(tmp_path / "t.json")
    rows = [m("Interview with Acme", preview="Call +1 212 555 0100 now")]
    assert len(mail.junk_cards(tasks, "p", rows, SENT)) == 1 and mail.junk_cards(tasks, "p", rows, SENT) == []
    card = tasks.open("p")[0]
    assert "acme.test" in card["detail"] and "jobs@" not in card["detail"] and "555 0100" not in card["detail"]
    tasks.close(card["id"])
    assert mail.junk_cards(tasks, "p", rows, SENT) == []


class Chrome:
    """An Outlook tab, and what the Junk tab shows."""
    def __init__(self, folder="Junk", rows=(), fail=False):
        self.folder, self.rows, self.fail, self.log = folder, list(rows), fail, []

    async def targets(self):
        tabs = [{"type": "page", "targetId": "O", "url": "https://outlook.live.com/mail/", "browserContextId": "c"}]
        return tabs + ([{"type": "page", "targetId": "J", "url": "https://outlook.live.com/mail/junkemail", "browserContextId": "c"}] if "J" in self.log else [])

    async def send(self, method, params=None, **k):
        self.log.append({"Target.createTarget": "J", "Target.closeTarget": "closed"}.get(method, method))
        if method == "Target.createTarget":
            assert params == {"url": "https://outlook.live.com/mail/junkemail", "background": True, "browserContextId": "c"}
            return {"targetId": "J"}
        return {}


def read(monkeypatch, chrome):
    class Tab:
        def __init__(self, cdp, tid, **k): self.cdp, self.tid, self.sid = cdp, tid, "s"
        async def __aenter__(self): return self
        async def __aexit__(self, *a): pass

        async def run(self, name, **k):
            assert mail.outlook_targets(await self.cdp.targets(), "c") == ["O"]        # nobody else takes the Junk tab for the inbox
            if self.cdp.fail:
                raise RuntimeError("gone")
            rows = self.cdp.rows
            return {"folder": self.cdp.folder, "rows": rows.pop(0) if rows and isinstance(rows[0], list) else rows}
    monkeypatch.setattr(mail, "Page", Tab)

    async def now(s): pass
    return asyncio.run(mail.junk(chrome, None, "c", sleep=now))


def test_junk_is_read_in_a_hidden_tab_that_is_closed_again(monkeypatch):
    c = Chrome(rows=[{"key": "1"}])
    assert read(monkeypatch, c) == [{"key": "1", "junk": True}] and c.log == ["J", "Emulation.setFocusEmulationEnabled", "closed"]
    c = Chrome(folder="Inbox", rows=[{"key": "1"}])
    assert read(monkeypatch, c) == [] and c.log[-1] == "closed"
    c = Chrome(fail=True)
    with pytest.raises(RuntimeError):
        read(monkeypatch, c)
    assert c.log[-1] == "closed" and not mail._OWN


def test_a_list_that_fills_in_parts_is_read_to_its_end(monkeypatch):
    k = lambda *ks: [{"key": x} for x in ks]
    c = Chrome(rows=[[], k("1"), k("1", "2", "3"), k("2", "3"), k("4")])
    assert [r["key"] for r in read(monkeypatch, c)] == ["1", "2", "3"]
