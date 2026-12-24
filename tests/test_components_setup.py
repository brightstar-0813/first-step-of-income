import tomllib
from pathlib import Path

from fsoi import components as C
from fsoi import protocol as P
from fsoi.setup import patch_toml


TRACKS = list(C.TRACKS)


def test_scrub_strips_url_credentials():
    assert C.scrub("fatal: https://user:tok123@github.com/x.git") == "fatal: https://github.com/x.git"
    assert "tok" not in C.scrub("https://tok@github.com/a")


def test_known_uses_config_dirs(tmp_path):
    class Cfg:
        bot_path = str(tmp_path)
    comps = C.known(Cfg(), tmp_path / "root")
    assert C.find("bid-bot", comps).dir == tmp_path
    assert C.find("capture", comps).dir == C.PLATFORM_DIR / "capture"
    assert C.find("platform", comps).kind == "platform"
    assert [c.name for c in comps] == ["bid-bot", "capture", "platform"]


def test_capture_engine_is_part_of_platform():
    import pytest
    eng = C.find("capture", C.known(None))
    d = C.info(eng)
    assert d["exists"] and d["part_of"] == "platform" and d["version"]
    with pytest.raises(RuntimeError):
        C.update(eng)


def test_missing_component_info(tmp_path):
    c = C.Component("capture", "nope", "capture", tmp_path / "missing")
    assert C.info(c)["exists"] is False


def test_patch_toml_adds_only_missing(tmp_path):
    text = '[agent]\ndevice_id = "vps-1"\n\n[[capture]]\nname = "ai"\ndir = "D:/keep"\n'
    new, changes = patch_toml(text, tmp_path / "bot", TRACKS)
    raw = tomllib.loads(new)
    assert raw["agent"]["device_id"] == "vps-1"
    assert Path(raw["agent"]["bot_path"]) == tmp_path / "bot"
    names = {c["name"]: c for c in raw["capture"]}
    assert names["ai"] == {"name": "ai", "dir": "D:/keep"} and set(names) == {"ai", "de", "fs", "sf"}
    assert names["sf"] == {"name": "sf", "track": "sf"}
    assert len(changes) == 4
    again, more = patch_toml(new, tmp_path / "other", TRACKS)
    assert again == new and more == []


def test_patch_toml_builtin_moves_dir_entries(tmp_path):
    text = ('[agent]\ndevice_id = "vps-1"\ntoken = "keep-me"\n\n[[capture]]\nname = "ai"\ndir = \'C:\\old-ai\'\n\n'
            '[[capture]]\nname = "legacy"\ndir = "D:/x"\n')
    new, changes = patch_toml(text, tmp_path / "bot", TRACKS, builtin=True)
    raw = tomllib.loads(new)
    caps = {c["name"]: c for c in raw["capture"]}
    assert caps["ai"] == {"name": "ai", "track": "ai"}
    assert caps["legacy"] == {"name": "legacy", "dir": "D:/x"}
    assert set(caps) == {"ai", "de", "fs", "sf", "legacy"} and raw["agent"]["token"] == "keep-me"
    assert "[[capture]] ai -> built-in engine" in changes
    again, more = patch_toml(new, tmp_path / "bot", TRACKS, builtin=True)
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
                                 captures=types.SimpleNamespace(is_running=lambda n: False),
                                 _components=lambda: [bot])
    with pytest.raises(PermissionError):
        Agent._update_allowed(fake, bot)
    fake.last_state["bots"][0]["state"]["batch"] = "paused"
    with pytest.raises(PermissionError):
        Agent._update_allowed(fake, bot)
    fake.last_state["bots"][0]["state"]["batch"] = "idle"
    Agent._update_allowed(fake, bot)
    plat = C.Component("platform", "r", "platform", tmp_path)
    fake.captures.projects = {"ai": None, "sf": None}
    fake.captures.is_running = lambda n: n == "ai"
    with pytest.raises(PermissionError):
        Agent._update_allowed(fake, plat)
    fake.captures.is_running = lambda n: False
    Agent._update_allowed(fake, plat)
    fake.last_state["bots"][0]["state"]["batch"] = "running"
    Agent._update_allowed(fake, plat)                   # separate bot checkout: platform update is fine
    import fsoi.components as comps
    orig = comps.is_bundled_bot
    comps.is_bundled_bot = lambda d: True               # the bot in use is the platform's bundled copy
    try:
        with pytest.raises(PermissionError):
            Agent._update_allowed(fake, plat)
    finally:
        comps.is_bundled_bot = orig
