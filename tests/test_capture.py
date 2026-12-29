import asyncio
import json
import shutil
from datetime import datetime
from pathlib import Path

import pytest

from fsoi.agent.capture import ENGINE_DIR, CaptureManager, CaptureProject, clean_settings, mask
from fsoi.hub.app import json_brief


def test_track_project_paths_and_env(tmp_path):
    p = CaptureProject(name="sf", track="sf", home=str(tmp_path))
    assert Path(p.dir) == ENGINE_DIR and p.builtin
    assert p.cmd == ["node", "src/capture.js", "--track", "sf"]
    assert p.csv_path == tmp_path / "download" / "jobs_latest.csv"
    env = p.env()
    assert env["FSOI_CAPTURE_HOME"] == str(tmp_path) and env["FSOI_TRACK"] == "sf"
    with pytest.raises(ValueError):
        CaptureProject(name="x", track="nope")


def test_dir_mode_unchanged(tmp_path):
    p = CaptureProject(name="legacy", dir=str(tmp_path))
    assert not p.builtin and p.csv_path == tmp_path / "download\\jobs_latest.csv"
    assert p.cmd == ["node", "src\\capture.js"]


def test_sheet_off_by_default(tmp_path):
    cm = CaptureManager([{"name": "fs", "track": "fs", "home": str(tmp_path)}])
    row = cm.list()[0]
    assert row["track"] == "fs" and row["sheet"] is False and row["sheet_mode"] == "append" and row["schedule"] == []


def test_clean_settings_rules():
    sheet = "https://docs.google.com/spreadsheets/d/T/edit"
    s = clean_settings({}, {"jobsSheetWebappUrl": "https://script.google.com/macros/s/X/exec", "jobsSheetUrl": sheet,
                            "syncJobsSheet": True, "jobsSheetName": "Jobs"})
    assert s["syncJobsSheet"] is True and s["jobsSheetName"] == "Jobs"
    with pytest.raises(ValueError):
        clean_settings({}, {"jobsSheetUrl": "http://docs.google.com/x"})
    with pytest.raises(ValueError):
        clean_settings({}, {"syncJobsSheet": True, "jobsSheetUrl": sheet})   # needs the web-app URL
    with pytest.raises(ValueError):                                    # ... and the sheet URL
        clean_settings({}, {"syncJobsSheet": True, "jobsSheetWebappUrl": s["jobsSheetWebappUrl"]})
    assert clean_settings(s, {"sheetMode": "replace"})["sheetMode"] == "replace"
    with pytest.raises(ValueError):
        clean_settings(s, {"sheetMode": "wipe"})
    with pytest.raises(ValueError):
        clean_settings(s, {"jobsSheetWebappUrl": ""})                   # clearing it while sync is on
    off = clean_settings(s, {"syncJobsSheet": False, "jobsSheetWebappUrl": ""})
    assert "jobsSheetWebappUrl" not in off and off["syncJobsSheet"] is False
    kept = clean_settings(s, {"jobsSheetName": "Other"})               # URL omitted = kept
    assert kept["jobsSheetWebappUrl"] == s["jobsSheetWebappUrl"]
    with pytest.raises(ValueError):
        clean_settings({}, {"diceMode": "scrape"})
    assert clean_settings({}, {"diceMode": "api"})["diceMode"] == "api"
    with pytest.raises(ValueError):
        clean_settings({}, {"cookie": "x"})
    t = clean_settings({}, {"schedule": ["17:00", "05:00", "25:00", "5:00", "05:00"], "recentDays": 999,
                            "maxPages": 0, "sources": {"dice": False, "Bad Id": True},
                            "searchQueries": [" a ", "", "b"]})
    assert t["schedule"] == ["05:00", "17:00"] and t["recentDays"] == 60 and t["maxPages"] == 1
    assert t["sources"] == {"dice": False} and t["searchQueries"] == ["a", "b"]


def test_settings_file_and_schedule_override(tmp_path):
    p = CaptureProject(name="de", track="de", home=str(tmp_path), schedule=["06:00"])
    assert p.times() == ["06:00"]
    p.write_settings({"schedule": ["07:30", "bad"]})
    assert p.times() == ["07:30"]
    assert json.loads((tmp_path / "settings.json").read_text())["schedule"] == ["07:30", "bad"]


def test_tick_runs_once_per_minute(tmp_path, monkeypatch):
    cm = CaptureManager([{"name": "ai", "track": "ai", "home": str(tmp_path), "schedule": ["05:00"]}])
    calls = []
    monkeypatch.setattr(cm, "run", lambda name, reason="user": calls.append((name, reason)) or {"started": True})
    assert cm.tick(datetime(2026, 1, 1, 4, 59)) == []
    assert cm.tick(datetime(2026, 1, 1, 5, 0)) == ["ai"]
    assert cm.tick(datetime(2026, 1, 1, 5, 0)) == []
    assert cm.tick(datetime(2026, 1, 2, 5, 0)) == ["ai"]
    assert calls == [("ai", "schedule"), ("ai", "schedule")]


def test_health_masked(tmp_path):
    (tmp_path / "download").mkdir()
    health = {"sources": [{"source": "dice", "jobs": 3, "status": "ok",
                           "note": "posted to https://script.google.com/macros/s/ABC/exec for a@b.com"}]}
    (tmp_path / "download" / "store.json").write_text(json.dumps({"meta": {"last_source_health": json.dumps(health)}}))
    h = CaptureProject(name="sf", track="sf", home=str(tmp_path)).health()
    assert h[0]["jobs"] == 3 and "script.google" not in h[0]["note"] and "a@b.com" not in h[0]["note"]


def test_mask_sheet_urls():
    out = mask("sync https://docs.google.com/spreadsheets/d/XYZ/edit ok")
    assert "XYZ" not in out and "<sheet-url>" in out


def test_json_brief_redacts_urls():
    out = json_brief({"name": "sf", "settings": {"jobsSheetWebappUrl": "https://script.google.com/macros/s/A/exec"}})
    assert "script.google" not in out and "<url>" in out


@pytest.mark.skipif(not shutil.which("node") or not (ENGINE_DIR / "node_modules").is_dir(), reason="engine not installed")
def test_info_and_set_settings_via_engine(tmp_path):
    cm = CaptureManager([{"name": "fs", "track": "fs", "home": str(tmp_path)}])

    async def go():
        info = await cm.info("fs")
        assert info["track"] == "fs" and info["syncJobsSheet"] is False and "home" not in info
        res = await cm.set_settings("fs", {"jobsSheetWebappUrl": "https://script.google.com/macros/s/T/exec",
                                           "jobsSheetUrl": "https://docs.google.com/spreadsheets/d/T/edit",
                                           "syncJobsSheet": True, "sheetMode": "replace", "diceMode": "api"})
        assert res["sheetMode"] == "replace" and cm.list()[0]["sheet_mode"] == "replace"
        assert res["syncJobsSheet"] is True and res["jobsSheetWebappUrlSet"] is True and res["diceMode"] == "api"
        assert "script.google" not in json.dumps(res)
    asyncio.run(go())


def test_slack_webhook_setting(tmp_path):
    hook = "https://hooks.slack.com/services/" + "T0/B0/abc"
    assert clean_settings({}, {"slackWebhookUrl": hook})["slackWebhookUrl"] == hook
    assert "slackWebhookUrl" not in clean_settings({"slackWebhookUrl": hook}, {"slackWebhookUrl": ""})
    for bad in ("https://example.com/services/T0/B0/abc", "https://hooks.slack.com.evil.test/services/T0/B0/abc"):
        with pytest.raises(ValueError):
            clean_settings({}, {"slackWebhookUrl": bad})
    assert "hooks.slack" not in json_brief({"settings": {"slackWebhookUrl": hook}})


def test_last_run_survives_an_agent_restart_and_csv_for_bot(tmp_path):
    def cm():
        return CaptureManager([{"name": "ai", "track": "ai", "home": str(tmp_path)}])
    with pytest.raises(FileNotFoundError):
        cm().csv_for_bot("ai")                                          # never captured
    with pytest.raises(KeyError):
        cm().csv_for_bot("..\\..\\secret.csv")                          # a name, never a path
    d = tmp_path / "download"
    d.mkdir()
    run = {"started_at": "2026-12-24T17:48:28.889Z", "finished_at": "2026-12-24T18:03:22.318Z", "error": None}
    for patch, code in (({}, 0), ({"error": "x"}, 1), ({"finished_at": None}, "interrupted")):
        (d / "store.json").write_text(json.dumps({"runs": [{**run, **patch}]}), encoding="utf-8")
        row = cm().list()[0]
        assert row["exit"] == code and row["started"] == 1798134508.9
    (d / "jobs_latest.csv").write_text("id,title\n", encoding="utf-8")
    with pytest.raises(FileNotFoundError):
        cm().csv_for_bot("ai")                                          # header only
    (d / "jobs_latest.csv").write_text("id,title\n1,x\n", encoding="utf-8")
    m = cm()
    assert Path(m.csv_for_bot("ai")) == (d / "jobs_latest.csv").resolve()
    m.is_running = lambda name: True
    with pytest.raises(PermissionError):
        m.csv_for_bot("ai")


def test_download_is_the_exact_csv(tmp_path, monkeypatch):
    import base64
    cm = CaptureManager([{"name": "de", "track": "de", "home": str(tmp_path)}])
    with pytest.raises(FileNotFoundError):                              # never run
        cm.download("de")
    with pytest.raises(KeyError):                                       # by name only, never a path
        cm.download("../de")
    f = tmp_path / "download" / "jobs_latest.csv"
    f.parent.mkdir(parents=True)
    raw = 'seq,title\r\n1,"Ingénieur, données"\r\n'.encode("utf-8")
    f.write_bytes(raw)
    got = cm.download("de")
    assert base64.b64decode(got["data"]) == raw
    assert got["filename"].startswith("de_jobs_") and got["filename"].endswith(".csv")
    monkeypatch.setattr("fsoi.agent.capture.MAX_DOWNLOAD", 5)
    with pytest.raises(ValueError):
        cm.download("de")
    monkeypatch.setattr(cm, "is_running", lambda name: True)
    with pytest.raises(PermissionError):
        cm.download("de")
