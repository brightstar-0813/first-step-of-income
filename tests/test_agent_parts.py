import asyncio

import pytest

from fsoi.agent.botcontrol import BotControl
from fsoi.agent.capture import CaptureManager, mask
from fsoi.agent.guards import GuardViolation, PersonPolicy
from fsoi.agent.lock import OperatorLocks
from fsoi.agent.mail import classify as mail_classify, outlook_targets
from fsoi.agent.orchestrator import find_apply_target
from fsoi.agent.screencast import Screencast
from fsoi.agent.tasks import TaskStore
from fsoi.llm import LLMConfig, resolve

EXT = "jkhoiaahamddiojkmhhpnnjnkdjiiigj"


def test_task_store_ids_dedupe_and_persist(tmp_path):
    seen = []
    s = TaskStore(tmp_path / "tasks.json", on_change=seen.append)
    q = s.add(person="person-a", kind="question", title="t", key="person-a:5:question", row=5)
    assert q["id"] == "Q1" and s.add(person="person-a", kind="question", title="t", key="person-a:5:question")["id"] == "Q1"
    m = s.add(person="person-a", kind="mail", title="mail")
    assert m["id"] == "M1"
    s.add(person="person-a", kind="captcha", title="c", target="T1")
    assert s.has_open_target("T1")
    s.answer("Q1", "Yes")
    s2 = TaskStore(tmp_path / "tasks.json")
    assert s2.get("Q1")["status"] != "open" and s2.get("Q1")["answer"] == "Yes"
    assert s2.add(person="person-a", kind="question", title="n")["id"] == "Q3"
    assert seen and seen[-1]["id"] == "Q1"
    with pytest.raises(ValueError):
        s.add(person="person-a", kind="bogus", title="x")


def test_botcontrol_guards(tmp_path):
    bot = BotControl(cdp=None, policy=PersonPolicy(["person-a"]), locks=OperatorLocks(tmp_path), extension_id=EXT)
    run = asyncio.run
    with pytest.raises(GuardViolation):
        run(bot.start("person-a", reviewed=False))
    with pytest.raises(GuardViolation):
        run(bot.set_mode("person-a", "apply", by_user=False))
    with pytest.raises(GuardViolation):
        run(bot.set_submit("person-a", True, by_user=False))
    with pytest.raises(GuardViolation):
        run(bot.mark_applied("person-a", 3, confirmed=False))
    with pytest.raises(GuardViolation):
        run(bot.bot_target("person-b"))          # not enabled


def test_find_apply_target():
    targets = [
        {"type": "page", "targetId": "B", "url": f"chrome-extension://{EXT}/popup.html?ctx=window"},
        {"type": "page", "targetId": "C", "url": "https://chatgpt.com/"},
        {"type": "page", "targetId": "L", "url": "https://www.linkedin.com/jobs/view/1"},
        {"type": "page", "targetId": "G", "url": "https://job-boards.greenhouse.io/acme/jobs/1?x=1"},
        {"type": "page", "targetId": "W", "url": "https://acme.wd5.myworkdayjobs.com/apply"},
    ]
    held = {"heldTabs": [{"url": "https://acme.wd5.myworkdayjobs.com/apply"}], "row": {"link": "https://x.example/1"}}
    assert find_apply_target(targets, held, EXT) == "W"
    assert find_apply_target(targets, {"row": {"link": "https://boards.greenhouse.io/acme/jobs/1"}}, EXT) == "G"
    assert find_apply_target(targets, {"row": {"link": "https://www.linkedin.com/jobs/view/1"}}, EXT) is None
    assert find_apply_target(targets, {"row": {"link": "https://nowhere.example/1"}}, EXT) is None


def test_screencast_needs_open_task(tmp_path):
    s = Screencast(cdp=None, tasks=TaskStore(tmp_path / "t.json"), send=None)
    with pytest.raises(GuardViolation):
        asyncio.run(s.start("T9"))


def test_mail_classify_and_targets():
    assert mail_classify({"subject": "Interview availability", "preview": "Are you free for a call?"}) == "positive"
    assert mail_classify({"subject": "Your application", "preview": "Unfortunately we will not be moving forward"}) == "rejection"
    assert mail_classify({"subject": "Job alert: 20 new jobs", "preview": "unsubscribe"}) == "noise"
    t = [{"type": "page", "targetId": "O1", "url": "https://outlook.live.com/mail/0/", "browserContextId": "c1"},
         {"type": "page", "targetId": "O2", "url": "https://outlook.live.com/mail/0/", "browserContextId": "c2"}]
    assert outlook_targets(t, "c1") == ["O1"]


def test_capture_mask_and_missing_project(tmp_path):
    out = mask("mail a.b@example.com token=abcd1234abcd1234abcd1234 phone 5551234567890")
    assert "example.com" not in out and "5551234567890" not in out
    cm = CaptureManager([{"name": "ai", "dir": str(tmp_path / "missing")}])
    assert cm.list()[0]["exists"] is False


def test_llm_resolve(monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.setattr("shutil.which", lambda c: None)
    assert resolve(LLMConfig(), "openai") == "none"
    monkeypatch.setenv("OPENAI_API_KEY", "x")
    assert resolve(LLMConfig(), "openai") == "openai"
    assert resolve(LLMConfig(), "claudeApi") == "openai"            # follow-bot falls back to what is available
    assert resolve(LLMConfig(provider="anthropic"), None) == "none"
    assert resolve(LLMConfig(provider="none"), "openai") == "none"
