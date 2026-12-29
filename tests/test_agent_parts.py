import asyncio

import pytest

from fsoi.agent.botcontrol import BOT_SETTINGS, BotControl
from fsoi.agent.capture import CaptureManager, mask
from fsoi.agent.guards import GuardViolation, PersonPolicy
from fsoi.agent.lock import OperatorLocks
from fsoi.agent.mail import classify as mail_classify, outlook_targets
from fsoi.agent.orchestrator import find_apply_target
from fsoi.agent.screencast import Screencast
from fsoi.agent.tasks import TaskStore
from fsoi.llm import LLMConfig, resolve

EXT = "hhnemkpgmlfjhnclmlfbocblcnelhboo"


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


class FakeBot:
    """The bot page as the agent scripts see it: fields save on Tab, buttons act on click."""
    IDS = {"jobsSheetSourceUrl": "jobs_sheet_source_url", "jobsSheetSourceTab": "jobs_sheet_source_tab",
           "spreadsheetUrl": "spreadsheet_url", "sheetsWebAppUrl": "sheets_web_app_url",
           "sheetTabName": "bid_tab"}

    def __init__(self, batch="idle", status="Loaded 5 → 4 from Jobs", csv=True):
        self.batch, self.after, self.csv = batch, status, csv
        self.d, self.status, self.source, self.clicks, self.focus, self.typed = {}, "", "csv", [], None, ""
        self.settings_tab = self.panel = False
        self.ingest, self.files, self.stamp = 0, [], True

    async def targets(self):
        return [{"type": "page", "url": f"chrome-extension://{EXT}/popup.html?ctx=window", "targetId": "B"}]

    async def attach(self, tid):
        return "s"

    async def detach(self, sid):
        pass

    def visible(self, css):
        if css in ("#mainTabBid", "#mainTabSettings"):
            return True
        if css == "#toggleSheetPanel":
            return self.settings_tab
        if css in ("#spreadsheetUrl", "#sheetsWebAppUrl", "#sheetTabName"):
            return self.settings_tab and self.panel
        if css in ("#jobsSheetSourceUrl", "#jobsSheetSourceTab", "#loadSheetJobsBtn"):
            return not self.settings_tab and self.source == "sheet"
        return not self.settings_tab and (css != "#csvRefresh" or self.source == "csv")

    async def call_function(self, sid, src, *args, timeout=None):
        if "hasBatchMode" in src:
            return {"person": "person-a"}
        if "held_apply_tabs" in src:
            st, self.status = self.status, self.after if self.status.startswith("Loading") else self.status
            return {"batch": self.batch, "status": st}
        if "csv_source_settings" in src:
            return {"source": self.source, "jobsTab": self.d.get("jobs_sheet_source_tab", ""),
                    "bidTab": self.d.get("bid_tab", ""), "csvSet": self.csv, "lastIngest": self.ingest, "jobs": 5, "queued": 4, "filter": "all",
                    "jobsSheetSet": "jobs_sheet_source_url" in self.d, "bidSheetSet": "spreadsheet_url" in self.d,
                    "webAppSet": "sheets_web_app_url" in self.d,
                    "saved": {k: self.d.get(k) == v for k, v in ((args[0] if args else None) or {}).items()}}
        self.at = args[0]["css"]
        return {"found": self.visible(self.at), "x": 1, "y": 1}

    async def send(self, method, params=None, session_id=None):
        params = params or {}
        if method == "Runtime.evaluate":
            return {"result": {"objectId": "o"}}
        if method == "Runtime.callFunctionOn" and "this.value=''" in params["functionDeclaration"]:
            self.files.append([])                      # the box is emptied, else the same path fires no change event
        if method == "DOM.setFileInputFiles":
            self.files.append(params["files"])
            if params["files"] and self.stamp:
                self.status, self.ingest = "Loading", self.ingest + 1
        if params.get("type") == "mouseReleased":
            css = self.at
            self.clicks.append(css)
            self.focus, self.typed = css[1:], ""
            self.settings_tab = {"#mainTabSettings": True, "#mainTabBid": False}.get(css, self.settings_tab)
            self.source = {"#batchSourceSheet": "sheet", "#batchSourceCsv": "csv"}.get(css, self.source)
            if css == "#toggleSheetPanel":
                self.panel = not self.panel
            if css in ("#loadSheetJobsBtn", "#csvRefresh"):
                self.status = "Loading jobs from sheet…"
        elif method == "Input.insertText":
            self.typed = params["text"]
        elif params.get("key") == "Tab" and params["type"] == "rawKeyDown":
            self.d[self.IDS[self.focus]] = self.typed
            if self.focus.startswith("jobsSheet"):
                self.source = "sheet"


@pytest.fixture
def _fast(monkeypatch):
    real = asyncio.sleep
    monkeypatch.setattr("fsoi.agent.actuator.asyncio.sleep", lambda s: real(0))


def _bot(tmp_path, cdp):
    return BotControl(cdp=cdp, policy=PersonPolicy(["person-a"]), locks=OperatorLocks(tmp_path), extension_id=EXT, poll=0)


SHEET_ARGS = {"jobsUrl": "https://docs.google.com/spreadsheets/d/J/edit?gid=1", "jobsTab": "Jobs",
              "bidUrl": "https://docs.google.com/spreadsheets/d/B/edit", "webappUrl": "https://script.google.com/macros/s/W/exec",
              "bidTab": "Jordan-SF"}


def test_sheets_set_then_load_never_starts_the_batch(tmp_path, _fast):
    cdp = FakeBot()
    bot = _bot(tmp_path, cdp)
    with pytest.raises(RuntimeError, match="jobs sheet URL"):
        asyncio.run(bot.load_jobs("person-a", "sheet"))
    cdp.source = "csv"
    got = asyncio.run(bot.set_sheets("person-a", SHEET_ARGS))
    assert got["bidSheetSet"] and got["webAppSet"] and got["jobsSheetSet"] and got["jobsTab"] == "Jobs" and got["bidTab"] == "Jordan-SF"
    assert got["source"] == "csv" and not cdp.settings_tab and not cdp.panel      # left as it was
    assert "docs.google" not in str(got)
    r = asyncio.run(bot.load_jobs("person-a", "sheet"))
    assert r["status"].startswith("Loaded 5") and cdp.clicks[-1] == "#loadSheetJobsBtn"
    assert asyncio.run(bot.set_source("person-a", "csv")) == {"source": "csv"}
    assert "#batchStart" not in cdp.clicks


def test_job_source_refusals(tmp_path, _fast):
    run = asyncio.run
    for batch in ("running", "paused"):
        cdp = FakeBot(batch=batch)
        bot = _bot(tmp_path, cdp)
        for call in (bot.set_source("person-a", "csv"), bot.load_jobs("person-a", "csv"), bot.set_sheets("person-a", SHEET_ARGS)):
            with pytest.raises(RuntimeError, match=batch):
                run(call)
        assert cdp.clicks == []
    with pytest.raises(RuntimeError, match="pinned"):
        run(_bot(tmp_path, FakeBot(csv=False)).load_jobs("person-a", "csv"))
    with pytest.raises(RuntimeError, match="Sheet load failed at <url>"):
        run(_bot(tmp_path, FakeBot(status="Sheet load failed at https://script.google.com/x")).load_jobs("person-a", "csv"))
    bot = _bot(tmp_path, FakeBot())
    for bad in ({}, {"bidUrl": "https://evil.test/spreadsheets/d/B"}, {"webappUrl": "https://script.google.com/macros/s/W/dev"}, {"bidTab": "a/b"}):
        with pytest.raises(ValueError):
            run(bot.set_sheets("person-a", bad))
    with pytest.raises(GuardViolation):
        run(bot.set_sheets("person-b", SHEET_ARGS))


def test_load_a_capture_file(tmp_path, _fast):
    cdp = FakeBot(csv=False)                                # nothing pinned: not needed
    bot = _bot(tmp_path, cdp)
    r = asyncio.run(bot.load_jobs("person-a", "capture", "C:/x/jobs_latest.csv"))
    assert r["status"] == "Loaded 5 US jobs, 4 in the queue (source filter: all)" and cdp.files == [[], ["C:/x/jobs_latest.csv"]]
    assert "#batchStart" not in cdp.clicks
    cdp.stamp, cdp.status, bot.load_wait = False, "Loaded 9 → 9 US", 0.05
    with pytest.raises(RuntimeError, match="still loading"):          # an old "Loaded" is not this upload
        asyncio.run(bot.load_jobs("person-a", "capture", "C:/x/jobs_latest.csv"))
    for bad in (("capture", None), ("csv", "C:/x.csv")):
        with pytest.raises(ValueError):
            asyncio.run(bot.load_jobs("person-a", *bad))


class SettingsBot(FakeBot):
    """The bot's settings: a press / toggle / number saves at once; `stuck` never saves."""
    def __init__(self, stuck=(), **kw):
        super().__init__(**kw)
        self.stuck, self.menu, self.pacing = stuck, False, False
        self.s = {"templates": [{"id": "ats-modern", "label": "2"}, {"id": "skills-first", "label": "6"}], "templateOwn": False,
                  "engine": "chatgpt", "template": "ats-modern", "rewrites": "2", "humanize": "auto", "filter": "all", "jobGap": 45,
                  "hardPause": 3, "skipSameCompany": True, "skipHybrid": True, "autofill": True, "deleteChats": True,
                  "setAside": True, "dataConsent": True, "relocate": "ask"}

    def visible(self, css):
        if css.startswith("#mainTab"):
            return True
        if css.startswith("#templatePickerMenu"):
            return self.settings_tab and self.menu
        if css in ("#chatgptJobGapSec", "#chatgptHardPauseHits"):
            return self.settings_tab and self.pacing
        jobs = ".channel-btn" in css or "skip" in css or "autofill" in css or css in ("label:has(#setAsideToggle)", "label:has(#dataConsentToggle)") or css == "#batchSourceCsv"
        return self.settings_tab != jobs

    async def call_function(self, sid, src, *args, timeout=None):
        return dict(self.s) if "ats_rewrite_max" in src else await super().call_function(sid, src, *args)

    def save(self, k, v):
        if k not in self.stuck:
            self.s[k] = v

    async def send(self, method, params=None, session_id=None):
        r = await super().send(method, params, session_id)
        if (params or {}).get("type") == "mouseReleased":
            css = self.at
            self.menu = css == "#templatePickerTrigger"
            self.pacing ^= css == "#togglePacingSlackPanel"
            for k, (_, kind, sel, _) in BOT_SETTINGS.items():
                head, _, tail = sel.partition("{v}")
                if kind == "toggle" and css == f"label:has({sel})":
                    self.save(k, not self.s[k])
                elif tail and css.startswith(head):
                    self.save(k, css[len(head):-len(tail)])
                    if k == "template":
                        self.s["templateOwn"] = True
        elif (params or {}).get("key") == "Tab" and params["type"] == "rawKeyDown":
            self.save({"chatgptJobGapSec": "jobGap", "chatgptHardPauseHits": "hardPause"}[self.focus], int(self.typed))
        return r

    IDS = {**FakeBot.IDS, "chatgptJobGapSec": "x", "chatgptHardPauseHits": "y"}


def test_settings_change_only_what_differs(tmp_path, _fast):
    cdp = SettingsBot()
    bot = _bot(tmp_path, cdp)
    want = {"engine": "codex", "template": "skills-first", "rewrites": "0", "humanize": "off", "filter": "dice", "jobGap": 20,
            "hardPause": 4, "skipSameCompany": False, "skipHybrid": False, "autofill": False, "deleteChats": False,
            "setAside": False, "dataConsent": False, "relocate": "yes"}
    got = asyncio.run(bot.set_settings("person-a", want))
    assert got["settings"] == want and set(got["changed"]) == set(want) and not cdp.settings_tab and not cdp.pacing
    assert not {"#batchStart", "#batchStop", "#batchModeApply", "#batchModeGenerate"} & set(cdp.clicks)
    cdp.clicks.clear()
    assert asyncio.run(bot.set_settings("person-a", want))["changed"] == [] and cdp.clicks == ["#mainTabBid"]
    cdp.s["templateOwn"] = False                       # shown, but not what this person's batches use: saved again
    assert asyncio.run(bot.set_settings("person-a", {"template": "skills-first"}))["changed"] == ["template"]


def test_settings_refusals(tmp_path, _fast):
    run = asyncio.run
    cdp = SettingsBot(batch="running")
    bot = _bot(tmp_path, cdp)
    for one in ({"engine": "codex"}, {"filter": "dice"}):
        with pytest.raises(RuntimeError, match="stop it before changing the"):
            run(bot.set_settings("person-a", one))
    assert cdp.clicks == []
    assert run(bot.set_settings("person-a", {"rewrites": "0"}))["changed"] == ["rewrites"]      # fine under a live batch
    for bad in ({}, {"submit": True}, {"engine": "x"}, {"template": '"] #batchStart'}, {"template": "nope"}, {"jobGap": 5},
                {"jobGap": "20"}, {"jobGap": True}, {"autofill": "yes"}, {"rewrites": "3"}):
        with pytest.raises(ValueError):
            run(bot.set_settings("person-a", bad))
    with pytest.raises(GuardViolation):
        run(bot.set_settings("person-b", {"rewrites": "0"}))
    cdp.s["rewrites"] = None
    with pytest.raises(RuntimeError, match="no setting for: rewrites"):
        run(bot.set_settings("person-a", {"rewrites": "0"}))
    with pytest.raises(RuntimeError, match=r"did not save humanize \(saved before that: template\)"):
        run(_bot(tmp_path, SettingsBot(stuck=("humanize",))).set_settings("person-a", {"template": "skills-first", "humanize": "on"}))


class BatchBot(FakeBot):
    """Batch buttons, mode and auto submit work only while the Bid tab shows; `dead` ignores every click."""
    EFFECT = {"#batchStart": ("batch", "running"), "#batchStop": ("batch", "idle"), "#batchModeApply": ("mode", "apply"),
              "label:has(#allowSubmitToggle)": ("submit", True)}

    def __init__(self, dead=False, **kw):
        super().__init__(**kw)
        self.x, self.dead, self.settings_tab = {"batch": self.batch, "mode": "generate", "submit": False}, dead, True

    async def call_function(self, sid, src, *args, timeout=None):
        return {**self.x, "modeSet": True, "status": "Row 185 paused"} if "held_apply_tabs" in src else await super().call_function(sid, src, *args)

    async def send(self, method, params=None, session_id=None):
        r = await super().send(method, params, session_id)
        if (params or {}).get("type") == "mouseReleased" and self.at in self.EFFECT and not self.dead:
            k, v = self.EFFECT[self.at]
            self.x[k] = v
        return r


def test_batch_controls_open_the_bid_tab_and_report_no_effect(tmp_path, _fast):
    run = asyncio.run
    for call, want in ((lambda b: b.start("person-a", reviewed=True), {"batch": "running"}), (lambda b: b.stop("person-a"), {"batch": "idle"}),
                       (lambda b: b.pause("person-a"), {"batch": "paused"}), (lambda b: b.set_mode("person-a", "apply", by_user=True), {"mode": "apply"}),
                       (lambda b: b.set_submit("person-a", True, by_user=True), {"submit": True})):
        cdp = BatchBot(batch="paused")                      # the bot window was left on Settings
        assert want.items() <= run(call(_bot(tmp_path, cdp))).items() and cdp.clicks[0] == "#mainTabBid"
    dead = _bot(tmp_path, BatchBot(dead=True, batch="paused"))
    with pytest.raises(RuntimeError, match="Start was pressed, but the batch is still paused: Row 185"):
        run(dead.start("person-a", reviewed=True))
    with pytest.raises(RuntimeError, match="still paused"):
        run(dead.stop("person-a"))
    with pytest.raises(RuntimeError, match="batch mode"):
        run(dead.set_mode("person-a", "apply", by_user=True))
    with pytest.raises(RuntimeError, match="auto submit"):
        run(dead.set_submit("person-a", True, by_user=True))


def test_a_sleeping_tab_is_woken_once():
    import asyncio
    from fsoi.agent.actuator import Page

    class Cdp:
        awake, sent = False, []

        async def attach(self, target):
            return "s"

        async def detach(self, sid):
            self.sent.append("detach")

        async def evaluate(self, sid, js, timeout=None):
            if not self.awake:
                raise asyncio.TimeoutError
            return "https://jobs.x.test/5"

        async def send(self, method, params=None, **kw):
            self.sent.append(method)
            self.awake = params == {"targetId": "T"}

    async def go():
        for _ in range(2):
            async with Page(c, "T") as p:
                assert p.sid == "s"
    c = Cdp()
    asyncio.run(go())
    assert c.sent == ["Target.activateTarget", "detach", "detach"]
