import asyncio
from pathlib import Path

from fsoi.agent.botreader import PERSON_JS, BotReader, ScriptLibrary
from fsoi.agent.guards import PersonPolicy

EXT = "hhnemkpgmlfjhnclmlfbocblcnelhboo"


class FakeCDP:
    def __init__(self, persons):
        self.persons = persons      # targetId -> person
        self.calls = []

    async def targets(self):
        return [{"type": "page", "url": f"chrome-extension://{EXT}/popup.html?ctx=window",
                 "targetId": tid + "0000000", "browserContextId": "ctx" + tid} for tid in self.persons]

    async def attach(self, tid):
        return "s-" + tid

    async def detach(self, sid):
        pass

    async def call_function(self, sid, src):
        tid = sid[2:]
        self.calls.append((tid, "person" if src == PERSON_JS else "state"))
        if src == PERSON_JS:
            return {"person": self.persons[tid[:-7]], "track": "ai", "hasBatchMode": True}
        return {"batch": "idle", "by": {"done": 3}}


def test_reads_only_enabled_people(tmp_path):
    (tmp_path / "bot-state.js").write_text("async () => (await chrome.storage.local.get(['batch_state']))")
    cdp = FakeCDP({"A": "person-a", "B": "person-b"})
    snap = asyncio.run(BotReader(cdp, PersonPolicy(["person-a"]), ScriptLibrary(tmp_path), EXT).snapshot())
    enabled = [b for b in snap["bots"] if b["enabled"]]
    other = [b for b in snap["bots"] if not b["enabled"]]
    assert enabled[0]["person"] == "person-a" and enabled[0]["state"]["batch"] == "idle"
    assert other[0]["person"] is None and "state" not in other[0]
    # the other person's page got only the identity probe, never the state script
    assert ("B0000000", "state") not in cdp.calls


def test_loading_page_is_not_reported_as_other_person(tmp_path):
    (tmp_path / "bot-state.js").write_text("async () => 1")
    cdp = FakeCDP({"A": None})
    snap = asyncio.run(BotReader(cdp, PersonPolicy(["person-a"]), ScriptLibrary(tmp_path), EXT).snapshot())
    assert snap["bots"][0]["loading"] is True and ("A0000000", "state") not in cdp.calls


def test_track_is_the_active_one_not_the_profile_form():
    # The form's select shows its first option (sf) until the form is opened.
    assert ".role-track-btn.is-active" in PERSON_JS and "RoleTrackSelect" not in PERSON_JS
    html = (Path(__file__).parent.parent / "bid-bot" / "popup.html").read_text(encoding="utf-8")
    assert "role-track-btn" in html and 'id="personSection"' in html
