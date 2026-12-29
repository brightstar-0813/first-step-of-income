"""Bot controls through the bot's own UI (popup window), like the user clicks them.

Guards on every call: the person is enabled on this device, the operator lock is free or ours,
LinkedIn rows are refused, and every effect is verified by re-reading the bot state. Batch mode
and Allow auto submit change only on an explicit user command (rule 3) — never on the agent's own.
"""
from __future__ import annotations

import asyncio
import re
from dataclasses import dataclass

from .actuator import Page
from .answers import norm
from .botreader import PERSON_JS, bot_pages
from .cdp import CDPClient, CDPError
from .guards import GuardViolation, PersonPolicy, is_linkedin
from .lock import OperatorLocks

OWNER = "fsoi-agent"

# bot.sheets.set: argument -> (bot field, storage key the bot saves it in, accepted value)
_SHEET_URL = re.compile(r"https://docs\.google\.com/spreadsheets/d/[\w-]+\S*")
_WEBAPP_URL = re.compile(r"https://script\.google\.com/\S+/exec")
JOBS_FIELDS = {
    "jobsUrl": ("#jobsSheetSourceUrl", "jobs_sheet_source_url", _SHEET_URL),
    "jobsTab": ("#jobsSheetSourceTab", "jobs_sheet_source_tab", re.compile(r"[^\r\n]{1,100}")),
}
BID_FIELDS = {
    "bidUrl": ("#spreadsheetUrl", "spreadsheet_url", _SHEET_URL),
    "webappUrl": ("#sheetsWebAppUrl", "sheets_web_app_url", _WEBAPP_URL),
    "bidTab": ("#sheetTabName", "bid_tab", re.compile(r"[^:\\/?*\[\]\r\n]{1,100}")),   # this person's tab
}
# bot.settings.set: name -> (bot tab, kind, selector with {v}, accepted values: a tuple, a (min, max) range or bool)
BOT_SETTINGS = {
    "engine": ("settings", "press", '[data-provider="{v}"]', ("chatgpt", "claude", "claude-api", "openai", "codex")),
    "template": ("settings", "template", '#templatePickerMenu [data-template-id="{v}"]', None),
    "rewrites": ("settings", "press", '[data-ats-rewrites="{v}"]', ("0", "1", "2")),
    "humanize": ("settings", "press", '[data-humanize="{v}"]', ("off", "auto", "on")),
    "deleteChats": ("settings", "toggle", "#deleteAiChatToggle", bool),
    "jobGap": ("settings", "number", "#chatgptJobGapSec", range(15, 181)),
    "hardPause": ("settings", "number", "#chatgptHardPauseHits", range(2, 11)),
    "filter": ("jobs", "press", '.channel-btn[data-filter="{v}"]',
               ("builtin", "himalayas", "greenhouse", "dice", "linkedin", "jobright", "workday", "etc", "all")),
    "skipSameCompany": ("jobs", "toggle", "#skipSameCompanyToggle", bool),
    "skipHybrid": ("jobs", "toggle", "#skipHybridOnsiteToggle", bool),
    "autofill": ("jobs", "toggle", "#autofillEnabledToggle", bool),
    "setAside": ("jobs", "toggle", "#setAsideToggle", bool),
    "dataConsent": ("jobs", "toggle", "#dataConsentToggle", bool),
    "relocate": ("settings", "press", '[data-relocate="{v}"]', ("ask", "yes", "no")),      # this person
}
# The bot re-reads the engine in the middle of a job, and the source filter rebuilds the queue.
_IDLE_ONLY = ("engine", "filter")
_TEMPLATE_ID = re.compile(r"[a-z0-9][a-z0-9-]{0,60}")
# "Today 7:43 AM ThinkingThinking": the bot copied the chat before the answer was there.
UNWRITTEN_RE = re.compile(r"^\s*(today|yesterday)\b.{0,12}\d:\d\d|thinking\W*$", re.I)
_BUSY = re.compile(r"^(Loading jobs from sheet|Refreshing CSV|Parsing CSV|Checking Google Sheet|"
                   r"Google Sheet not configured|Sheet duplicate check failed)")
_LOADED = re.compile(r"^(Loaded \d|Sheet \(.*rows|Refreshed|Pinned CSV unchanged|CSV unchanged|No CSV changes|Refresh done)")
_URL = re.compile(r"https?://\S+")


@dataclass
class BotControl:
    cdp: CDPClient
    policy: PersonPolicy
    locks: OperatorLocks
    extension_id: str
    owner: str = OWNER
    mark_wait: float = 10.0
    enable_wait: float = 90.0       # the bot greys a row's buttons out until its list is drawn again
    load_wait: float = 120.0
    poll: float = 1.0

    async def bot_target(self, person: str) -> str:
        """Bot window target of ``person`` (window ctx preferred over the side panel)."""
        self.policy.require(person)
        pages = sorted(bot_pages(await self.cdp.targets(), self.extension_id),
                       key=lambda t: "ctx=panel" in t.get("url", ""))
        for t in pages:
            sid = await self.cdp.attach(t["targetId"])
            try:
                who = await self.cdp.call_function(sid, PERSON_JS) or {}
            finally:
                await self.cdp.detach(sid)
            if who.get("person") == person:
                return t["targetId"]
        raise RuntimeError(f"no bot window shows {person}")

    def _lock(self, person: str) -> None:
        self.locks.acquire(person, self.owner, ttl=600)

    async def extra(self, person: str, row: int | None = None) -> dict:
        async with Page(self.cdp, await self.bot_target(person), check_url=False) as p:
            return await p.run("bot-extra", row)

    async def profile(self, person: str) -> dict:
        """The person's own profile in the bot (contact, history); used by the agent only, never sent to the hub."""
        async with Page(self.cdp, await self.bot_target(person), check_url=False) as p:
            got = await p.run("bot-profile") or {}
        return got if got.get("person") == person else {}

    async def _click(self, person: str, css: str, *, front: bool = False) -> dict:
        """Click a control of the bot's Bid tab, opening that tab first (the user may have left it on Settings).
        ``front`` for a row's buttons: in a hidden window a click arrives seconds late, after the list has moved."""
        self._lock(person)
        async with Page(self.cdp, await self.bot_target(person), check_url=False) as p:
            if front:
                await p.front()
            if not (await p.locate(css=css)).get("found"):
                await self._press(p, "#mainTabBid", "the bid tab")
            return await p.click(css=css)

    async def _batch(self, person: str, css: str, what: str, want: str | None) -> dict:
        """Press a batch button and wait for the bot to reach ``want``: a click is not yet an effect."""
        hit = await self._click(person, css)
        if not hit.get("clicked"):
            raise RuntimeError(f"{what} is {hit.get('reason') or 'not visible'} in the bot window")
        for _ in range(12):
            await asyncio.sleep(1)
            ex = await self.extra(person)
            if want is None or ex["batch"] == want:
                return {"clicked": True, "batch": ex["batch"], "status": ex["status"][:200]}
        raise RuntimeError(f"{what} was pressed, but the batch is still {ex['batch']}: {ex['status'][:200]}")

    async def assist(self, person: str, question: str, *, company: str, title: str, wait: float = 120) -> str:
        """The bot's own Apply Assist (Custom Q&A) answers one open question. "" = no usable answer. It knows only the job the
        batch worked on last, so the question says which application this is, and an answer about another employer is dropped."""
        ask = f"{question.strip()[:4000]} (This question is from the application to {company} for {title}, not from any other job.)"
        self._lock(person)
        async with Page(self.cdp, await self.bot_target(person), check_url=False) as p:
            st = await p.run("assist-state") or {}
            if st.get("found") and not st.get("busy") and str(st.get("question") or "").rstrip().endswith(", not from any other job.)"):
                await p.click(css="#customQaClear", settle=1)      # the agent's own last question, left behind
                st = await p.run("assist-state") or {}
            if not st.get("found") or st.get("busy") or st.get("question"):      # the user is using it
                return ""
            if not (await p.locate(css="#customQaPage")).get("found"):
                await self._press(p, "#mainTabBid", "the bid tab")
            if not st.get("open"):
                await p.click(css="#customQaPage")
            await p.click(css="#customQaQuestion")
            await p.type_text(ask)
            st = await p.run("assist-state") or {}
            if norm(st.get("question") or "") != norm(ask):
                return ""
            try:
                if not (await p.click(css="#customQaGenerate")).get("clicked"):
                    return ""
                waited, st = 0.0, {}
                while waited < wait:
                    await asyncio.sleep(2)
                    waited += 2
                    st = await p.run("assist-state") or {}
                    if not st.get("busy") and not UNWRITTEN_RE.search(str(st.get("answer") or "")):
                        break
                answer = "" if st.get("busy") or UNWRITTEN_RE.search(str(st.get("answer") or "")) or norm(st.get("question") or "") != norm(ask) else str(st.get("answer") or "")
            finally:
                await p.click(css="#customQaClear")
        last = norm(str((await self.extra(person)).get("lastCompany") or ""))
        if len(last) > 3 and last != norm(company) and last in norm(answer):
            return ""
        return answer[:1500]

    # --- batch ---------------------------------------------------------------
    async def start(self, person: str, *, reviewed: bool) -> dict:
        """Rule 4: only on the user's go (``reviewed``) or to resume after a row the agent closed."""
        if not reviewed:
            raise GuardViolation("Start needs the user's go on this queue (rule 4)")
        return await self._batch(person, "#batchStart", "Start", "running")

    async def pause(self, person: str) -> dict:
        return await self._batch(person, "#batchPause", "Pause", None)      # takes effect after the current job

    async def stop(self, person: str) -> dict:
        return await self._batch(person, "#batchStop", "Stop", "idle")

    async def set_mode(self, person: str, mode: str, *, by_user: bool) -> dict:
        if not by_user:
            raise GuardViolation("Batch mode comes from the profile file / user (rule 3)")
        if mode not in ("generate", "apply"):
            raise ValueError("mode must be generate or apply")
        ex = await self.extra(person)
        if ex["mode"] != mode or not ex.get("modeSet", True):   # also store a choice that equals the default
            await self._click(person, "#batchModeApply" if mode == "apply" else "#batchModeGenerate")
            await asyncio.sleep(1)
            ex = await self.extra(person)
            if ex["mode"] != mode:
                raise RuntimeError("the bot did not change its batch mode")
        return {"mode": ex["mode"], "ok": True}

    async def set_submit(self, person: str, on: bool, *, by_user: bool) -> dict:
        if not by_user:
            raise GuardViolation("Allow auto submit comes from the profile file / user (rule 3)")
        ex = await self.extra(person)
        if ex["submit"] != bool(on):
            await self._click(person, "label:has(#allowSubmitToggle)")
            await asyncio.sleep(1)
            ex = await self.extra(person)
            if ex["submit"] != bool(on):
                raise RuntimeError("the bot did not change Allow auto submit")
        return {"submit": ex["submit"], "ok": True}

    # --- job source ----------------------------------------------------------
    async def _require_idle(self, person: str, what: str = "the job source") -> None:
        """Loading replaces / merges the queue and a sheet load resets the batch: never under a live one."""
        batch = (await self.extra(person))["batch"] or "idle"
        if batch != "idle":
            raise RuntimeError(f"the batch is {batch}: stop it before changing {what}")

    @staticmethod
    async def _press(p: Page, css: str, what: str) -> None:
        hit = await p.click(css=css)
        if not hit.get("clicked"):
            raise RuntimeError(f"{what} is {hit.get('reason') or 'not visible'} in the bot window")

    async def _show_jobs(self, p: Page) -> None:
        if not (await p.locate(css="#batchSourceCsv")).get("found"):
            await self._press(p, "#mainTabBid", "the bid tab")
        if not (await p.locate(css="#batchSourceCsv")).get("found"):
            raise RuntimeError("the bot's Jobs queue is hidden: set Allow batch process to Yes in the bot")

    async def _pick(self, p: Page, source: str) -> dict:
        await self._show_jobs(p)
        await self._press(p, "#batchSourceSheet" if source == "sheet" else "#batchSourceCsv", "the job source button")
        got = await p.run("bot-source", None)
        if got["source"] != source:
            raise RuntimeError("the bot did not switch its job source")
        return got

    async def _fill(self, p: Page, fields: dict, values: dict) -> None:
        """Type into bot fields like the user (the bot saves on change), then check what it saved."""
        for name, (css, _, _) in fields.items():
            if name in values:
                await self._press(p, css, f"the {name} field")
                await p.select_all()
                await p.type_text(values[name])
                await p.key("Tab")
                await asyncio.sleep(0.5)
        want = {fields[n][1]: v for n, v in values.items() if n in fields}
        for _ in range(6):
            saved = (await p.run("bot-source", want))["saved"]
            if all(saved.values()):
                return
            await asyncio.sleep(0.5)
        raise RuntimeError("the bot did not save: " + ", ".join(k for k, ok in saved.items() if not ok))

    async def set_source(self, person: str, source: str) -> dict:
        if source not in ("csv", "sheet"):
            raise ValueError("source must be csv or sheet")
        self.policy.require(person)
        await self._require_idle(person)
        self._lock(person)
        async with Page(self.cdp, await self.bot_target(person), check_url=False) as p:
            return {"source": (await self._pick(p, source))["source"]}

    async def load_jobs(self, person: str, source: str, path: str | None = None) -> dict:
        """The bot's own Refresh CSV / Load from sheet, or its Upload jobs CSV with a capture's file (``path``,
        chosen by the agent, never by the hub). It fills the queue and never starts the batch."""
        if source not in ("csv", "sheet", "capture"):
            raise ValueError("source must be csv, sheet or capture")
        if (source == "capture") != bool(path):
            raise ValueError("a capture needs its file")
        self.policy.require(person)
        await self._require_idle(person)
        self._lock(person)
        async with Page(self.cdp, await self.bot_target(person), check_url=False) as p:
            got = await self._pick(p, "sheet" if source == "sheet" else "csv")
            if source == "csv" and not got["csvSet"]:
                raise RuntimeError("no CSV is pinned: click Pin local CSV once in the bot window")
            if source == "sheet" and not (got["jobsSheetSet"] and got["webAppSet"]):
                raise RuntimeError("set the jobs sheet URL and the Apps Script web-app URL first (Sheets)")
            if path:
                await p.choose_file("#csvFile", path)
            else:
                await self._press(p, "#loadSheetJobsBtn" if source == "sheet" else "#csvRefresh", "the load button")
            status, last, same = "", None, 0
            for _ in range(max(1, int(self.load_wait / max(self.poll, 0.01)))):
                status = _URL.sub("<url>", (await p.run("bot-extra", None))["status"]).strip()
                if path:                           # the bot stamps each upload; its "Loaded" text is soon replaced
                    now = await p.run("bot-source", None)
                    if now["lastIngest"] != got["lastIngest"]:
                        return {"source": source, "jobs": now["jobs"], "queued": now["queued"],
                                "status": f"Loaded {now['jobs']} US jobs, {now['queued']} in the queue"
                                          + (f" (source filter: {now['filter']})" if now["filter"] else "")}
                done = not path and bool(_LOADED.match(status))
                same = same + 1 if status == last else 0
                last = status
                # Failed: an upload says so; elsewhere any other message that stays.
                failed = (status.startswith("CSV parse failed") if path else
                          same >= 4 and status and not _BUSY.match(status) and not _LOADED.match(status))
                if done or failed:
                    break
                await asyncio.sleep(self.poll)
            else:
                raise RuntimeError("the bot is still loading; look at its status in a moment")
        if not _LOADED.match(status):
            raise RuntimeError(status[:200])
        return {"source": source, "status": status[:200]}

    async def set_sheets(self, person: str, values: dict) -> dict:
        """Jobs sheet (this queue's source), bid sheet + web app (shared by every profile of this bot) and this
        person's bid tab (the bot also uses it as the Downloads folder)."""
        self.policy.require(person)
        fields = {**JOBS_FIELDS, **BID_FIELDS}
        clean = {k: str(values[k]).strip() for k in fields if str(values.get(k) or "").strip()}
        for k, v in clean.items():
            if not fields[k][2].fullmatch(v):
                raise ValueError(f"{k}: " + ("use a docs.google.com/spreadsheets link" if fields[k][2] is _SHEET_URL
                                             else "use the script.google.com web-app link that ends in /exec"
                                             if fields[k][2] is _WEBAPP_URL else "a tab name can't contain : \\ / ? * [ ]"))
        if not clean:
            raise ValueError("nothing to save")
        await self._require_idle(person)
        self._lock(person)
        async with Page(self.cdp, await self.bot_target(person), check_url=False) as p:
            before = (await p.run("bot-source", None))["source"]
            if any(k in clean for k in BID_FIELDS):
                if not (await p.locate(css="#toggleSheetPanel")).get("found"):
                    await self._press(p, "#mainTabSettings", "the Settings tab")
                opened = not (await p.locate(css="#spreadsheetUrl")).get("found")
                if opened:
                    await self._press(p, "#toggleSheetPanel", "the Google Sheet panel")
                await self._fill(p, BID_FIELDS, {k: v for k, v in clean.items() if k in BID_FIELDS})
                if opened:
                    await self._press(p, "#toggleSheetPanel", "the Google Sheet panel")
            await self._show_jobs(p)
            if any(k in clean for k in JOBS_FIELDS):
                await self._pick(p, "sheet")
                await self._fill(p, JOBS_FIELDS, {k: v for k, v in clean.items() if k in JOBS_FIELDS})
                if before != "sheet":              # saving the URL switches the bot to the sheet
                    await self._pick(p, before)
            got = await p.run("bot-source", None)
        return {k: got[k] for k in ("source", "jobsTab", "bidTab", "jobsSheetSet", "bidSheetSet", "webAppSet")}

    @staticmethod
    def _clean_settings(values: dict) -> dict:
        clean = {}
        for k, (_, kind, _, ok) in BOT_SETTINGS.items():
            if values.get(k) is None:
                continue
            v = values[k]
            if kind == "toggle":
                good = isinstance(v, bool)
            elif kind == "number":
                good = isinstance(v, int) and not isinstance(v, bool) and v in ok
            else:
                v = str(v)
                good = bool(_TEMPLATE_ID.fullmatch(v)) if kind == "template" else v in ok
            if not good:
                raise ValueError(f"{k}: not an accepted value")
            clean[k] = v
        if not clean:
            raise ValueError("nothing to save")
        return clean

    async def set_settings(self, person: str, values: dict) -> dict:
        """The bot's own settings (engine, resume template, rewrites, pacing, skips), changed through its own
        controls one by one and re-read after each. Never touches Batch mode, auto submit or the batch itself."""
        self.policy.require(person)
        clean = self._clean_settings(values)
        held = [k for k in _IDLE_ONLY if k in clean]
        if held:
            await self._require_idle(person, "the " + " and ".join({"engine": "AI engine", "filter": "source filter"}[k] for k in held))
        self._lock(person)
        done: list[str] = []
        async with Page(self.cdp, await self.bot_target(person), check_url=False) as p:
            now = await p.run("bot-settings")
            missing = [k for k in clean if now.get(k) is None]
            if missing:
                raise RuntimeError("this bot version has no setting for: " + ", ".join(missing))
            if "template" in clean and clean["template"] not in {t["id"] for t in now["templates"]}:
                raise ValueError("template: the bot has no such template")
            panel = False
            try:
                for k, v in clean.items():
                    if now[k] == v and (k != "template" or now["templateOwn"]):
                        continue
                    tab, kind, css, _ = BOT_SETTINGS[k]
                    if panel and kind != "number":              # close it while its tab still shows
                        await p.click(css="#togglePacingSlackPanel")
                        panel = False
                    if tab == "jobs":
                        await self._show_jobs(p)
                    elif not (await p.locate(css="#templatePickerTrigger")).get("found"):
                        await self._press(p, "#mainTabSettings", "the Settings tab")
                    if kind == "number":
                        if not (await p.locate(css=css)).get("found"):
                            await self._press(p, "#togglePacingSlackPanel", "the pacing panel")
                            panel = True
                        await self._press(p, css, f"the {k} field")
                        await p.select_all()
                        await p.type_text(str(v))
                        await p.key("Tab")
                    elif kind == "toggle":
                        await self._press(p, f"label:has({css})", f"the {k} switch")
                    else:
                        if kind == "template":
                            await self._press(p, "#templatePickerTrigger", "the resume template menu")
                        await self._press(p, css.format(v=v), f"the {k} choice")
                    for _ in range(6):
                        now = await p.run("bot-settings")
                        if now[k] == v and (k != "template" or now["templateOwn"]):
                            break
                        await asyncio.sleep(0.5)
                    else:
                        raise RuntimeError(f"the bot did not save {k}")
                    done.append(k)
                if panel:
                    await p.click(css="#togglePacingSlackPanel")
            except RuntimeError as e:
                raise RuntimeError(f"{e}" + (f" (saved before that: {', '.join(done)})" if done else "")) from e
            finally:
                if (await p.locate(css="#mainTabBid")).get("found"):
                    await p.click(css="#mainTabBid")
        return {"changed": done, "settings": {k: now.get(k) for k in BOT_SETTINGS}}

    async def mark_applied(self, person: str, row: int, *, confirmed: bool) -> dict:
        """Rule 3: only after a real confirmation page (``confirmed``). One click, then verify; a second one only
        if the row is still not applied after ``mark_wait`` (an applied row has no such button)."""
        if not confirmed:
            raise GuardViolation("Mark applied only after a real confirmation page")
        ex = await self.extra(person, row)
        job = ex.get("row")
        if not job:
            raise RuntimeError(f"row {row} not in the queue")
        if is_linkedin(job.get("link", "")):
            raise GuardViolation("LinkedIn rows are never marked applied (rule 11)")
        if job.get("applied"):
            return {"row": row, "applied": True, "already": True}
        error = "the bot did not mark it"
        css = f'.queue-item[data-csv-row="{int(row)}"] [aria-label="Mark applied"]'
        for _ in range(2):
            hit = await self._click(person, css, front=True)
            until = asyncio.get_running_loop().time() + self.enable_wait
            while hit.get("reason") == "disabled" and asyncio.get_running_loop().time() < until:
                await asyncio.sleep(self.poll * 3)
                hit = await self._click(person, css, front=False)
            if not hit.get("clicked"):
                error = hit.get("reason") or "Mark applied button not found"
            end = asyncio.get_running_loop().time() + (self.mark_wait if hit.get("clicked") else 0)
            while True:                                 # marks take up to ~6 s to land
                if ((await self.extra(person, row)).get("row") or {}).get("applied"):
                    return {"row": row, "applied": True}
                if asyncio.get_running_loop().time() >= end:
                    break
                await asyncio.sleep(0.5)
            if not hit.get("clicked"):
                break
        return {"row": row, "applied": False, "error": error}

    async def undo_skip(self, person: str, row: int, link: str) -> bool:
        """Put a row the agent took out back into the queue: the row's own Undo skip button (off while the batch runs)."""
        job = (await self.extra(person, row)).get("row") or {}
        if job.get("link") != link or not job.get("hand") or job.get("applied"):       # another list was loaded, or a person decided
            return False
        self._lock(person)
        css = f"#undoSkipRow{int(row)}"
        async with Page(self.cdp, await self.bot_target(person), check_url=False) as p:
            if not (await p.locate(css=css)).get("found"):
                await self._press(p, "#mainTabBid", "the bid tab")
            hit = await p.click(css=css)
        if not hit.get("clicked"):
            raise RuntimeError(f"Undo skip is {hit.get('reason') or 'not visible'} in the bot window")
        for _ in range(15):
            await asyncio.sleep(1)
            if not ((await self.extra(person, row)).get("row") or {}).get("hand"):
                return True
        raise RuntimeError(f"the bot did not put row {row} back")

    async def mark_skipped(self, person: str, row: int, reason: str = "skipped by hand") -> dict:
        """The row's own Mark skipped button (the user chose Skip row); the bot asks for a reason in a prompt."""
        job = (await self.extra(person, row)).get("row")
        if not job:
            raise RuntimeError(f"row {row} not in the queue")
        if job.get("applied"):
            raise RuntimeError(f"row {row} is already applied")
        if job.get("hand"):
            return {"row": row, "skipped": True, "already": True}
        css = f'.queue-item[data-csv-row="{int(row)}"] [aria-label="Mark skipped"]'
        self._lock(person)
        async with Page(self.cdp, await self.bot_target(person), check_url=False) as p:
            if not (await p.locate(css=css)).get("found"):
                await self._press(p, "#mainTabBid", "the bid tab")
            await p.front()                                         # Chrome holds back a hidden tab's prompt
            await self.cdp.send("Page.enable", session_id=p.sid)
            click = asyncio.create_task(p.click(css=css))           # returns only once the prompt is answered
            answered = False
            for _ in range(240):                                    # 60 s: a late prompt left open would block the whole bot window
                await asyncio.sleep(0.25)
                if click.done() and not click.exception():
                    break
                try:
                    await self.cdp.send("Page.handleJavaScriptDialog", {"accept": True, "promptText": reason[:80]},
                                        session_id=p.sid)
                    answered = True
                    break
                except (CDPError, asyncio.TimeoutError):            # not open yet
                    continue
            try:
                hit = await click
            except asyncio.TimeoutError:                            # the click waited longer for the prompt than it may
                if not answered:
                    raise
                hit = {"clicked": True}
        if not hit.get("clicked"):
            raise RuntimeError(f"Mark skipped is {hit.get('reason') or 'not visible'} in the bot window")
        for _ in range(10):
            await asyncio.sleep(1)
            if ((await self.extra(person, row)).get("row") or {}).get("hand"):
                return {"row": row, "skipped": True}
        raise RuntimeError(f"the bot did not mark row {row} skipped")
