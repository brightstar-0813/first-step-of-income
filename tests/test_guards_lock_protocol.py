import json
from pathlib import Path

import pytest

from fsoi import protocol as P
from fsoi.agent.botreader import ScriptLibrary, bot_pages
from fsoi.agent.chrome import read_active_port
from fsoi.agent.guards import GuardViolation, PersonPolicy, assert_read_only_script, is_linkedin
from fsoi.agent.lock import LockHeld, OperatorLocks

@pytest.mark.parametrize("src", [
    "async () => { await chrome.storage.local.set({a:1}) }",
    "() => chrome.runtime.sendMessage({type:'x'})",
    "() => document.querySelector('#start').click()",
    "() => { document.querySelector('input').value = 'x' }",
    "() => fetch('https://example.com')",
    "() => document.querySelector('[type=password]')",
])
def test_write_scripts_rejected(src):
    with pytest.raises(GuardViolation):
        assert_read_only_script(src)


def test_read_scripts_pass():
    assert_read_only_script("async () => (await chrome.storage.local.get(['job_queue'])).job_queue?.length")
    assert_read_only_script("() => document.querySelector('#x')?.value === 'y'")


def test_bot_state_script_is_read_only():
    assert "chrome.storage.local.get" in ScriptLibrary().get("bot-state")


@pytest.mark.parametrize("name", sorted(p.stem for p in ScriptLibrary.OWN.glob("*.js")))
def test_own_scripts_pass_guard(name):
    ScriptLibrary().get(name)     # raises GuardViolation on a write


def test_own_script_wins_over_extra_dir(tmp_path):
    (tmp_path / "bot-state.js").write_text("() => 1", encoding="utf-8")
    (tmp_path / "extra.js").write_text("() => 2", encoding="utf-8")
    lib = ScriptLibrary(tmp_path)
    assert lib.path("bot-state").parent == ScriptLibrary.OWN
    assert lib.path("extra").parent == tmp_path


@pytest.mark.parametrize("url,expected", [
    ("https://www.linkedin.com/jobs/view/1", True),
    ("https://linkedin.com/x", True),
    ("https://lnkd.in/abc", True),
    ("https://notlinkedin.com/", False),
    ("https://boards.greenhouse.io/x", False),
])
def test_linkedin(url, expected):
    assert is_linkedin(url) is expected


def test_person_policy():
    pol = PersonPolicy(["person-a"])
    assert pol.allowed("person-a")
    assert not pol.allowed("person-b") and not pol.allowed(None) and not pol.allowed("")
    with pytest.raises(GuardViolation):
        pol.require("person-b")


def test_lock_lifecycle(tmp_path):
    t = [1000.0]
    locks = OperatorLocks(tmp_path, clock=lambda: t[0])
    locks.acquire("person-a", "agent:vps-1", ttl=60)
    with pytest.raises(LockHeld):
        locks.acquire("person-a", "claude-code")
    locks.acquire("person-a", "agent:vps-1", ttl=60)  # renew
    assert locks.release("person-a", "claude-code") is False
    t[0] += 61                                                  # expired -> free
    assert locks.acquire("person-a", "claude-code")["owner"] == "claude-code"
    assert [x["owner"] for x in locks.all()] == ["claude-code"]
    assert locks.release("person-a", "claude-code") is True
    assert locks.holder("person-a") is None


def test_lock_rejects_path_tricks(tmp_path):
    with pytest.raises(ValueError):
        OperatorLocks(tmp_path).acquire("../x", "me")


def test_protocol_roundtrip():
    raw = P.make(P.HELLO, device_id="d", token="t", version=P.VERSION)
    assert P.parse(raw, P.AGENT_TYPES)["device_id"] == "d"
    with pytest.raises(P.ProtocolError):
        P.parse(json.dumps({"type": "hello", "device_id": "d"}))
    with pytest.raises(P.ProtocolError):
        P.parse(raw, P.HUB_TYPES)
    with pytest.raises(P.ProtocolError):
        P.parse("not json")


def test_active_port(tmp_path):
    (tmp_path / "DevToolsActivePort").write_text("9222\n/devtools/browser/abc-123\n")
    assert read_active_port(tmp_path).ws_url == "ws://127.0.0.1:9222/devtools/browser/abc-123"
    with pytest.raises(RuntimeError):
        read_active_port(tmp_path / "missing")


def test_bot_pages_filter():
    ext = "jkhoiaahamddiojkmhhpnnjnkdjiiigj"
    targets = [
        {"type": "page", "url": f"chrome-extension://{ext}/popup.html?ctx=window", "targetId": "a"},
        {"type": "page", "url": "chrome-extension://other/popup.html", "targetId": "b"},
        {"type": "service_worker", "url": f"chrome-extension://{ext}/background.js", "targetId": "c"},
        {"type": "page", "url": "https://chatgpt.com/", "targetId": "d"},
    ]
    assert [t["targetId"] for t in bot_pages(targets, ext)] == ["a"]
