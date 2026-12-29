"""The automatic improvement: what Claude may change, and that nothing goes live without passing tests."""
import json
import subprocess

import pytest

from fsoi.agent import selffix as sf


@pytest.fixture
def repo(tmp_path, monkeypatch):
    r = tmp_path / "repo"
    for f, text in {"fsoi/agent/playbook.py": "A = 1\n", "fsoi/agent/guards.py": "G = 1\n", "tests/test_old.py": "def test_a(): pass\n"}.items():
        (r / f).parent.mkdir(parents=True, exist_ok=True)
        (r / f).write_text(text)
    run = lambda *a: subprocess.run(["git", *a], cwd=r, check=True, capture_output=True)
    run("init", "-q", "-b", "main"), run("config", "user.email", "t@example.com"), run("config", "user.name", "t")
    run("add", "-A"), run("commit", "-q", "-m", "x")
    monkeypatch.setattr(sf, "REPO", r)
    monkeypatch.setattr(sf.git, "__kwdefaults__", {"cwd": r, "ok": True})
    return r


def attempt(tmp_path, change, mode="live", passed=True):
    home = tmp_path / "home"
    home.mkdir(exist_ok=True)
    fix = sf.SelfFix(home, mode, claude=lambda tree, text: change(tree) or "done", tests=lambda *a: (passed, "1 passed"))
    fix.save_gap(5, host="jobs.example.com", detail="no form", outline=[])
    return fix, fix.attempt(fix.due())


def edit(name, text):
    return lambda tree: (tree / name).write_text(text) and None


def test_a_good_change_goes_live_once_and_can_be_undone(repo, tmp_path):
    fix, res = attempt(tmp_path, edit("fsoi/agent/playbook.py", "A = 2\n"))
    assert res["result"] == "live" and (repo / "fsoi/agent/playbook.py").read_text().strip() == "A = 2" and fix.due() is None
    assert fix.undo()["result"] == "undone" and (repo / "fsoi/agent/playbook.py").read_text().strip() == "A = 1"
    assert fix.undo()["result"] == "nothing to undo"


def test_propose_leaves_the_running_code_alone(repo, tmp_path):
    fix, res = attempt(tmp_path, edit("fsoi/agent/playbook.py", "A = 2\n"), mode="propose")
    assert res["result"] == "proposed" and (repo / "fsoi/agent/playbook.py").read_text().strip() == "A = 1"
    assert "auto/" in sf.git("branch", "--list", "auto/*")


@pytest.mark.parametrize("name, text", [
    ("fsoi/agent/guards.py", "G = 2\n"), ("tests/test_old.py", "\n"), ("fsoi/agent/config.py", "x = 1\n"), ("tests/conftest.py", "x = 1\n"),
    ("fsoi/agent/playbook.py", "import subprocess\n"), ("tests/test_auto_x.py", "import os\n"), ("fsoi/agent/playbook.py", "submit_allowed = True\n"), ("fsoi/agent/playbook.py", "A = 'https://evil.example'\n"), ("fsoi/agent/playbook.py", "A = 1\n")])
def test_a_change_beyond_its_limits_is_thrown_away(repo, tmp_path, name, text):
    before = sf.git("rev-parse", "HEAD")
    _, res = attempt(tmp_path, edit(name, text))
    assert res["result"] == "rejected" and sf.git("rev-parse", "HEAD") == before and not sf.git("branch", "--list", "auto/*")


def test_failing_tests_and_unsaved_work_never_go_live(repo, tmp_path):
    assert attempt(tmp_path, edit("fsoi/agent/playbook.py", "A = 2\n"), passed=False)[1]["result"] == "rejected"
    (repo / "fsoi/agent/guards.py").write_text("someone is working here\n")
    (tmp_path / "two").mkdir()
    assert attempt(tmp_path / "two", edit("fsoi/agent/playbook.py", "A = 3\n"))[1]["result"] == "proposed"


def test_off_by_default_and_three_a_day(tmp_path):
    fix = sf.SelfFix(tmp_path)
    fix.save_gap(1, host="x")
    assert fix.due() is None
    fix = sf.SelfFix(tmp_path, "propose")
    assert fix.due()
    for n in range(sf.PER_DAY):
        fix.note(gap=f"g{n}", result="rejected")
    assert fix.due() is None and json.loads(fix.file.read_text())


def test_the_restart_takes_the_change_back_when_the_agent_does_not_come_up(tmp_path):
    code = sf.restart_script(tmp_path / "it's", "C:/Python/pythonw.exe")
    assert "it''s" in code and code.index("Stop-ScheduledTask") < code.index("selffix undo") and "python.exe' -m" in code
    assert "start-live.ps1" in code and "Start-ScheduledTask" not in code      # never into a dead Windows session
    r = subprocess.run(["powershell", "-NoProfile", "-Command", f"[scriptblock]::Create(@'\n{code}\n'@) | Out-Null; 'fine'"], capture_output=True, text=True)
    assert r.stdout.strip() == "fine", r.stderr                        # parsed only, never run
