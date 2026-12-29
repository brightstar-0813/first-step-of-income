import json

import pytest

from fsoi.agent.bids import BidLog, import_backup, link_key, stamp, status_of
from fsoi.agent.botreader import ScriptLibrary

NOW = 1_800_000_000.0


def job(n, **k):
    return {"csvRow": n, "jdLink": f"https://x.com/jobs/{n}", "company": f"Co {n}", "title": "AI Engineer", "status": "pending", **k}


@pytest.fixture
def log():
    return BidLog(":memory:", clock=lambda: NOW)


def one(log, n=1, person="a"):
    return next(r for r in log.list(person, size=100)["rows"] if r["url"].rstrip("/").endswith(f"/{n}"))


def test_link_key_is_the_bots():
    assert link_key("https://X.com/Jobs/1/?utm_source=api&gh_jid=7&ref=z#top") == "https://x.com/jobs/1?gh_jid=7"
    assert link_key("") == ""


def test_statuses():
    want = [({"applied": True, "status": "skipped"}, "applied"), ({"inactive": True, "status": "skipped"}, "closed"), ({"status": "skipped"}, "skipped"),
            ({"skippedByHand": True, "status": "done"}, "skipped"), ({"setAside": True, "status": "done"}, "waiting"), ({"status": "running"}, "working"),
            ({"status": "error"}, "failed"), ({"status": "done"}, "ready"), ({}, "pending")]
    for j, st in want:
        assert status_of(j) == st


def test_applied_survives_the_next_load(log):
    log.sync("a", [job(1, applied=True, status="done", appliedDate="12/28/2026 4:11 AM"), job(2), job(3, status="error", error="no  form")])
    assert log.sync("a", [job(1), job(4)]) == 2                        # 1 is back as pending; 2 left; 4 is new
    assert one(log, 1)["status"] == "applied" and one(log, 1)["applied_at"] == stamp("12/28/2026 4:11 AM")
    assert one(log, 2)["status"] == "removed" and one(log, 4)["status"] == "pending"
    assert one(log, 3)["status"] == "failed" and one(log, 3)["note"] == "no form"      # a result stays
    assert log.sync("a", [job(1), job(4)]) == 0                        # nothing new: nothing written


def test_parked_jobs_need_attention(log):
    parked = [{"link": "https://x.com/jobs/1", "why": "question"}]
    log.sync("a", [job(1, status="skipped", skippedByHand=True)], parked=parked)
    assert one(log)["status"] == "waiting" and "question" in one(log)["note"]
    log.sync("a", [], parked=parked)                                   # also when the queue was replaced
    assert one(log)["status"] == "waiting"
    log.sync("a", [], parked=[])
    assert one(log)["status"] == "removed"


def test_history_adds_what_the_queue_no_longer_has(log):
    hist = [{"name": "Acme", "at": "2026-12-24T20:10:04.952Z", "link": "https://x.com/jobs/9", "links": ["https://x.com/jobs/10", ""]}, {"name": "No link", "link": ""}]
    log.sync("a", [job(1)], hist)
    assert one(log, 9)["status"] == "applied" and one(log, 9)["applied_at"] == stamp("2026-12-24T20:10:04.952Z")
    assert one(log, 10)["applied_at"] is None                          # only the employer's first date is known
    assert log.list("a")["total"] == 3 and log.sync("a", [job(1)], hist) == 0
    log.sync("a", [job(9, applied=True, appliedDate="12/24/2026 1:00 PM")], hist)
    assert one(log, 9)["title"] == "AI Engineer" and log.sync("a", [job(9, applied=True, appliedDate="12/24/2026 1:00 PM")], hist) <= 1


def test_search_status_and_pages(log):
    log.sync("a", [job(n, company="100% Fun_Co" if n == 7 else f"Co {n}", applied=n <= 30, location="Berlin" if n == 8 else "") for n in range(1, 61)])
    log.sync("b", [job(1)])
    r = log.list("a", size=25)
    assert (r["total"], r["pages"], len(r["rows"])) == (60, 3, 25) and r["by"] == {"applied": 30, "pending": 30} and r["today"] == 30
    seen = [x["url"] for p in (1, 2, 3) for x in log.list("a", page=p)["rows"]]
    assert len(set(seen)) == 60                                        # no job twice, none missing
    assert log.list("a", page=99)["page"] == 3 and log.list("a", page=-1)["page"] == 1 and log.list("a", size=7)["size"] == 25
    assert log.list("a", status="applied")["total"] == 30
    assert log.list("a", q="0% fun_")["total"] == 1 and log.list("a", q="n_o")["total"] == 0      # % and _ are plain text
    assert log.list("a", q="ENGINEER berlin")["total"] == 1 and log.list("a", q="berlin", status="pending")["total"] == 0
    assert log.list("a", q="' OR 1=1 --")["total"] == 0
    assert [(p["person"], p["total"]) for p in log.people(["b", "a", "c"])] == [("a", 60), ("b", 1), ("c", 0)]


def test_import_takes_only_the_persons_rows(log, tmp_path):
    f = tmp_path / "q.json"
    f.write_text(json.dumps({"job_queue": [job(1, profileId="a", applied=True), job(2, profileId="other"), job(3)]}), encoding="utf-8")
    assert import_backup(log, f, ["a"]) == {"a": 1} and log.list("a")["total"] == 1


def test_script_is_read_only_and_agent_guards_the_person(tmp_path):
    import asyncio
    from fsoi.agent.guards import GuardViolation, PersonPolicy
    from fsoi.agent.main import Agent
    assert "profileId === person" in ScriptLibrary().get("bot-bids")
    ag = Agent.__new__(Agent)
    ag.policy, ag.bids = PersonPolicy(["a"]), BidLog(":memory:")
    ag.bids.sync("a", [job(1)])
    got = asyncio.run(ag.dispatch("bids.list", {}))
    assert got["person"] == "a" and got["total"] == 1 and got["people"][0]["total"] == 1
    with pytest.raises(GuardViolation):
        asyncio.run(ag.dispatch("bids.list", {"person": "b"}))
