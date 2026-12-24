import tomllib
from pathlib import Path

from fsoi import components as C
from fsoi import protocol as P
from fsoi.setup import patch_toml


def caps(root):
    return [c for c in C.known(None, root) if c.kind == "capture"]


def test_scrub_strips_url_credentials():
    assert C.scrub("fatal: https://user:tok123@github.com/x.git") == "fatal: https://github.com/x.git"
    assert "tok" not in C.scrub("https://tok@github.com/a")


def test_known_uses_config_dirs(tmp_path):
    class Cfg:
        bot_path = str(tmp_path)
        capture = [{"name": "ai", "dir": str(tmp_path / "ai")}]
    comps = C.known(Cfg(), tmp_path / "root")
    assert C.find("bid-bot", comps).dir == tmp_path
    assert C.find("capture-ai", comps).dir == tmp_path / "ai"
    assert C.find("capture-de", comps).dir == tmp_path / "root" / "brightstar-de-job-capture"
    assert C.find("platform", comps).kind == "platform"


def test_missing_component_info(tmp_path):
    c = C.Component("capture-zz", "nope", "capture", tmp_path / "missing", capture="zz")
    assert C.info(c)["exists"] is False


def test_patch_toml_adds_only_missing(tmp_path):
    text = '[agent]\ndevice_id = "vps-1"\n\n[[capture]]\nname = "ai"\ndir = "D:/keep"\n'
    new, changes = patch_toml(text, tmp_path / "bot", caps(tmp_path))
    raw = tomllib.loads(new)
    assert raw["agent"]["device_id"] == "vps-1"
    assert Path(raw["agent"]["bot_path"]) == tmp_path / "bot"
    names = {c["name"]: c["dir"] for c in raw["capture"]}
    assert names["ai"] == "D:/keep" and set(names) == {"ai", "de", "fs", "sf"}
    assert len(changes) == 4
    again, more = patch_toml(new, tmp_path / "other", caps(tmp_path))
    assert again == new and more == []


def test_component_actions_in_protocol():
    assert {"components.list", "components.check"} <= P.READ_ACTIONS
    assert "components.update" in P.CONTROL_ACTIONS


def test_bot_update_refused_unless_idle(tmp_path):
    import types
    import pytest
    from fsoi.agent.main import Agent
    bot = C.Component("bid-bot", "brightstar-bid-bot", "bot", tmp_path)
    fake = types.SimpleNamespace(last_state={"bots": [{"person": "person-a", "state": {"batch": "running"}}]},
                                 captures=types.SimpleNamespace(is_running=lambda n: False))
    with pytest.raises(PermissionError):
        Agent._update_allowed(fake, bot)
    fake.last_state["bots"][0]["state"]["batch"] = "paused"
    with pytest.raises(PermissionError):
        Agent._update_allowed(fake, bot)
    fake.last_state["bots"][0]["state"]["batch"] = "idle"
    Agent._update_allowed(fake, bot)
    cap = C.Component("capture-ai", "r", "capture", tmp_path, capture="ai")
    fake.captures.is_running = lambda n: n == "ai"
    with pytest.raises(PermissionError):
        Agent._update_allowed(fake, cap)
