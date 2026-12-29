"""Per-person orchestration: watch the bot, react to paused rows (the apply-run §3 loop in Python).

Modes per person (``orchestrator.set`` command, saved in ``<home>/orchestrator.json``):
  ``off``      do nothing
  ``observe``  (default) a form the bot could not finish (set aside or paused) / rate limit / batch end → a card
               for the user. The agent acts on a form only when the user answers its card.
  ``drive``    such a form → playbook on its apply tab first; a card only for what is still unknown. The agent also
               tries waiting forms again and starts the batch by itself (``autopilot``): switching it on is the go.

Both: a row's confirmation page → Mark applied, close its tab (also when the bot or the user marked it), and Start again only if the batch was paused on
that row. Never changes Batch mode or Allow auto submit (rule 3).
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from pathlib import Path
from urllib.parse import parse_qsl, urlparse

from . import mail
from .actuator import Page
from .accounts import Accounts
from .answers import Answerer, Facts, norm
from .autopilot import Autopilot
from .guards import is_linkedin
from .helped import Helped
from .lock import LockHeld
from .parked import Parked
from .selffix import SelfFix
from .playbook import ACCOUNT_HELP, CODE_RE, ROW_OPTIONS, SENT_RE, Playbook, card_fields, missing, refusal, row_key

log = logging.getLogger("fsoi.orchestrator")
MODES = ("off", "observe", "drive")
MAIL_EVERY = 10 * 60
MAIL_SOON = 2 * 60                # just after a Submit without a confirmation page: that is when the employer's mail comes
MAIL_SOON_FOR = 10 * 60           # each look keeps the agent busy for a while, so not longer
MAIL_NOTE = "The agent looks for the employer's confirmation mail and marks the job applied when it comes."
NO_MAIL_NOTE = "No confirmation mail in 30 minutes. Not every employer sends one: open the tab to see, then answer Submitted or Retry row."
JUNK_EVERY = 60 * 60               # employers' mail that Outlook took for junk
ASK_SENT_AFTER = 30 * 60          # no confirmation mail by then: only the user knows whether the form was sent
WAITING_RE = re.compile(r"unfinished forms are already waiting", re.I)       # the bot's own limit (set-aside.js)
BOT_STOP_RE = re.compile(r"Reached (the final )?Submit\b.*Stopped so you can review", re.I)        # the bot leaves Submit to the agent
RATE_RE = re.compile(r"rate limit|too many requests|429", re.I)
EXCLUDED_HOSTS = ("chatgpt.com", "chat.openai.com", "claude.ai", "outlook.", "login.microsoftonline.com", "localhost",
                  "127.0.0.1", "slack.com", "mail.google.com")


def host(url: str) -> str:
    return (urlparse(url or "").hostname or "").lower()


def posting(url: str) -> tuple | None:
    """What one job posting's page and its form have in common: site, path without "/apply...", job id in the query.
    None = the address names no single job (no number or long id in it)."""
    u = urlparse(url or "")
    path = re.sub(r"/(apply|application)(/.*)?$", "", u.path.rstrip("/"), flags=re.I)
    ids = tuple(sorted(v for k, v in parse_qsl(u.query) if re.search(r"job|token|req|^id$", k, re.I) and re.search(r"\d{4}", v)))
    if u.scheme != "https" or not (ids or re.search(r"\d{4}|[0-9a-f]{8}-[0-9a-f]{4}|/j/\w{8}", path, re.I)):
        return None
    return host(url), path.lower(), ids


def expired_form(url: str) -> str:
    """The form behind SmartRecruiters' "Due to inactivity, the form has been closed" page; "" = some other page."""
    u = urlparse(url or "")
    if u.scheme != "https" or u.hostname != "jobs.smartrecruiters.com" or u.path != "/oneclick-ui/session/expired":
        return ""
    back = dict(parse_qsl(u.query)).get("redir_uri", "")
    return f"https://{u.hostname}{back}" if re.match(r"/oneclick-ui/company/[\w.-]+/publication/[0-9a-f-]{36}(\?|$)", back) else ""


def spare_tab(targets: list[dict], extra: dict) -> str | None:
    """A Jobicy job that lost its tab goes on in a tab left on Jobicy's My Profile page, which belongs to no job. The way
    from there to the row's own page is the playbook's. Never a page the bot holds for another row."""
    job = extra.get("row") or {}
    if not job.get("aside") or extra.get("heldTabs") or host(job.get("link", "")).removeprefix("www.") != "jobicy.com":
        return None
    return next((t["targetId"] for t in targets if t.get("type") == "page" and host(t.get("url", "")).removeprefix("www.") == "jobicy.com"
                 and urlparse(t["url"]).path.rstrip("/") == "/my-profile" and t["url"] not in (extra.get("otherHeld") or [])), None)


def find_apply_target(targets: list[dict], extra: dict, extension_id: str) -> str | None:
    """CDP target of the row's apply tab: a tab the bot holds for the row, else a tab on the row link's host."""
    pages = [t for t in targets if t.get("type") == "page" and not t.get("url", "").startswith("chrome")
             and not t.get("url", "").startswith(f"chrome-extension://{extension_id}")
             and not any(h in host(t.get("url", "")) for h in EXCLUDED_HOSTS) and not is_linkedin(t.get("url", ""))]
    for held in extra.get("heldTabs") or []:
        same = [t for t in pages if t.get("url") == held.get("url")]
        if len(same) > 1:                            # the batch has the same page open for another job: not clear whose it is
            return None
        if same:
            return same[0]["targetId"]
    link_host = host((extra.get("row") or {}).get("link", ""))
    # A set-aside row lives only in the tab the bot holds for it: the batch may have the same site open for another.
    if link_host and not (extra.get("row") or {}).get("aside"):
        pages = [t for t in pages if t.get("url") not in (extra.get("otherHeld") or [])]
        base = ".".join(link_host.split(".")[-2:])
        same = [t for t in pages if host(t.get("url", "")).endswith(base)]
        if len(same) == 1:
            return same[0]["targetId"]
    # Chrome gives a tab a new number when it puts it to sleep, and then the bot no longer knows whose tab it is.
    job = extra.get("row") or {}
    title, firm = " ".join(str(job.get("title") or "").lower().split()), str(job.get("company") or "").lower().split()
    if job.get("aside") and len(title) > 12 and firm:
        same = [t for t in pages if t.get("url") not in (extra.get("otherHeld") or [])
                and title in " ".join(str(t.get("title") or "").lower().split())
                and re.sub(r"\W", "", firm[0]) in f"{t.get('title') or ''} {urlparse(t.get('url') or '').path}".lower()]
        if len(same) == 1:
            return same[0]["targetId"]
    return None


QUIET_FOR = 5 * 60             # a tab that does not answer


class Orchestrator:
    def __init__(self, agent):
        self.agent = agent
        self.file = Path(agent.cfg.home) / "orchestrator.json"
        self.modes: dict[str, str] = self._load()
        self.parked, self.helped = Parked(agent.cfg.home), Helped(agent.cfg.home)
        self.driving: dict[str, tuple[int, str, str]] = {}      # person -> row, tab and label of the form the agent fills in now
        self.seen: dict[str, str] = {}               # person -> last handled event key
        self.last_batch: dict[str, str] = {}
        self.running: dict[str, asyncio.Task] = {}
        self.title_wait = 20
        self.code_seen: set[tuple] = set()
        self.aside: dict[str, dict[int, float]] = {}  # person -> set-aside rows at the last look
        self.handled: set[tuple] = set()             # (person, row, when) set-aside rows already looked at
        self.turn: dict[str, asyncio.Lock] = {}      # one form at a time per person
        self.urls: dict[str, str] = {}               # apply tab -> last seen address
        self.auto = Autopilot(agent.cfg.home)
        self.mail_at: dict[str, float] = {}         # last look into the inbox
        self.junk_at: dict[str, float] = {}         # last look into the Junk folder
        self.passed: set[tuple[str, int]] = set()    # rows the batch was sent past
        self.tab_seen: dict[tuple, int] = {}         # (person, row, tab) -> the Chrome connection it was last seen open in
        self.hold_done: set[tuple] = set()
        self.quiet: dict[str, float] = {}            # tab that gave no answer -> not looked at again before this time
        self.clear: dict[str, int] = {}              # CAPTCHA card -> looks in a row without its challenge

    def _load(self) -> dict:
        try:
            d = json.loads(self.file.read_text(encoding="utf-8"))
            return {k: v for k, v in d.items() if v in MODES}
        except (FileNotFoundError, ValueError):
            return {}

    def mode(self, person: str) -> str:
        return self.modes.get(person, self.agent.cfg.orchestrator_default)

    def set_mode(self, person: str, mode: str) -> dict:
        self.agent.policy.require(person)
        if mode not in MODES:
            raise ValueError(f"mode must be one of {MODES}")
        self.modes[person] = mode
        self.seen.pop(person, None)                  # look at the waiting forms again, the new way
        self.handled = {h for h in self.handled if h[0] != person}
        for t in self._cards(person):
            self.agent.tasks.close(t["id"], "looked at again")
        self.file.parent.mkdir(parents=True, exist_ok=True)
        self.file.write_text(json.dumps(self.modes, indent=1), encoding="utf-8")
        return {"person": person, "mode": mode}

    def status(self) -> dict:
        return {p: {"mode": self.mode(p), "busy": p in self.running and not self.running[p].done(), "help": self.helped.status(p), "parked": len(self.parked.of(p))}
                for p in sorted(self.agent.policy.enabled)}

    async def tick(self, state: dict) -> None:
        for b in state.get("bots") or []:
            person = b.get("person")
            if not b.get("enabled") or not person or "state" not in b:
                continue
            try:
                await self._person(person, b["state"])
            except Exception:  # noqa: BLE001
                log.exception("orchestrator %s", person)

    def _cards(self, person: str, row: int | None = None) -> list[dict]:
        return [t for t in self.agent.tasks.open(person) if t.get("row") is not None
                and t.get("key") == row_key(person, t["row"]) and row in (None, t["row"])]

    def _busy(self, person: str) -> bool:
        return person in self.running and not self.running[person].done()

    def _spawn(self, person: str, row: int, job) -> None:
        """Run ``job()`` in the background, after any other form of this person."""
        lock = self.turn.setdefault(person, asyncio.Lock())

        async def go():
            async with lock:
                try:
                    return await job()
                except Exception as e:  # noqa: BLE001 — never lose a row silently
                    log.exception("row %s", row)
                    try:                             # its card is back, with the reason
                        await self._card(person, row, f"{type(e).__name__}: {str(e)[:200]}")
                    except Exception:  # noqa: BLE001 — Chrome or the bot window is gone
                        self.agent.tasks.add(person=person, kind="notice", title=f"Row {row}: {str(e)[:150]}", row=row,
                                             key=f"{person}:{row}:error")
        self.running[person] = asyncio.create_task(go())

    async def _person(self, person: str, st: dict) -> None:
        mode = self.mode(person)
        batch, status = str(st.get("batch") or ""), str(st.get("status") or "")
        prev = self.last_batch.get(person)
        self.last_batch[person] = batch
        self.auto.look(person, st)
        self.helped.look(person, st.get("applied"))
        if mode == "off":
            return
        tasks = self.agent.tasks
        if prev == "running" and batch == "idle":
            tasks.add(person=person, kind="notice", title=f"Batch finished — {st.get('applied', 0)} applied",
                      detail=json.dumps(st.get("by") or {}), key=f"{person}:end:{st.get('applied')}")
        self._clear_old(person, batch)
        await self._site_cards(person, st.get("sites") or [])
        if self._busy(person):
            return
        held = self.agent.locks.holder(person) if getattr(self.agent, "locks", None) else None
        if held and held.get("owner") != "fsoi-agent":        # someone else has the forms now: no try is spent, no card is made
            return
        if batch == "running" and mode == "drive" and not self.auto.updating(person) \
                and getattr(getattr(self.agent, "keeper", None), "waiting", False):
            self.auto.update(person, True)           # paused after the current job; the keeper then loads the new code
            self.agent.event("update", f"{person}: pausing the batch to load new bot code")
            await self.agent.botcontrol().pause(person)
        elif batch == "running" and mode == "drive" and self.auto.update_stuck(person):
            self.agent.event("update", f"{person}: the current job does not end, stopping the batch to load new bot code")
            await self.agent.botcontrol().stop(person)
        if await self._sent_by_user(person):
            return
        if mode == "drive" and await self._captcha_passed(person):
            return
        if mode == "drive" and await self._hold_sent(person, {int(a["row"]): a.get("at") or 0 for a in st.get("aside") or []}):
            return
        if mode == "drive" and await self._sent_by_mail(person, st.get("aside") or []):
            return
        if mode == "drive":
            await self._junk_alerts(person)
        aside = {int(a["row"]): a.get("at") or 0 for a in st.get("aside") or []}
        gone = set(self.aside.get(person, {})) - set(aside)
        self.aside[person] = aside
        for t in self._cards(person):                # finished, skipped or retried in the bot window
            if t["row"] not in aside and t.get("target") and await self._close_sent(person, t["row"], t["target"]):
                tasks.close(t["id"], "applied")
            elif t["row"] in gone or (batch == "running" and t["row"] not in aside):
                tasks.close(t["id"], "done in the bot")
        if mode == "drive":
            for t in self.agent.tasks.open(person):  # said to be sent, but its tab was gone: the next Start must not open it again
                if t.get("row") in aside and t.get("key") == f"{person}:{t['row']}:mark":
                    self._spawn(person, t["row"], lambda t=t: self._hold_said(person, t["row"], t["id"]))
                    return
        for row, at in aside.items():
            cards = self._cards(person, row)
            if cards and self.auto.refused(cards[0]):
                self.auto.unsent(person, row)        # "Submit pressed, result unknown" is answered: it may be tried again
            again = mode == "drive" and bool(cards) and (self.auto.retry_due(person, row, at, cards[0])
                                                         or await self._waits_for_code(person, row, cards[0]))
            if mode == "drive" and cards and not again and self.auto.spent(person, row, at, cards[0]):
                self._spawn(person, row, lambda row=row, card=cards[0]: self._park(person, row, "gap", detail=f"{card['title']}\n{card['detail']}"))
                return
            if (person, row, at) in self.handled and not again:
                continue
            if again or (mode == "drive" and not cards):
                self.handled.add((person, row, at))
                self.auto.tried(person, row, at)
                self._spawn(person, row, lambda row=row: self.drive_row(person, row))
                return
            await self._card(person, row)
            self.handled.add((person, row, at))
        if mode == "drive" and batch != "running" and self.auto.load_first(
                person, getattr(getattr(self.agent, "keeper", None), "waiting", False)):
            return
        if mode == "drive" and batch != "running" and await self._unpark(person):
            return
        if mode == "drive" and self.auto.start_due(person, st):
            self.auto.started(person, st)
            self.agent.event("start", f"{person}: {(st.get('by') or {}).get('pending')} jobs pending")
            await self._resume(person)
            return
        if batch != "paused":
            self.seen.pop(person, None)
            return
        on = self.auto.paused_on(person)             # nothing goes on until this row is done, so it is tried again
        key = f"{batch}:row {on}" if on and not RATE_RE.search(status) else f"{batch}:{status[:120]}"
        cards = self._cards(person, on) if on and mode == "drive" else []
        if self.seen.get(person) == key and not (cards and on not in aside and self.auto.retry_due(person, on, 0, cards[0])):
            return
        if RATE_RE.search(status):
            self.seen[person] = key
            tasks.add(person=person, kind="notice", title="Batch paused: AI rate limit",
                      detail="The agent starts it again in 15 minutes." if mode == "drive" else "Wait, then Start (or answer Resume).",
                      options=["Resume"], key=f"{person}:rate:{status[:60]}")
            return
        row = on
        if not row or row in aside:
            return
        if mode == "observe":
            await self._card(person, row, status)
            self.seen[person] = key
            return
        self.seen[person] = key
        self.auto.tried(person, row, 0)
        self._spawn(person, row, lambda: self.drive_row(person, row))

    def _clear_old(self, person: str, batch: str) -> None:
        """Cards nobody has to answer any more: an older version's row cards, and batch notices once it runs again."""
        for t in self.agent.tasks.open(person):
            key = str(t.get("key") or "")
            if key.endswith(":paused") or (batch == "running" and re.match(rf"{re.escape(person)}:(end|rate):", key)):
                self.agent.tasks.close(t["id"], "out of date")

    async def _site_cards(self, person: str, sites: list[dict]) -> None:
        """One card per job site that shows a bot check. The user passes it; the bot goes on by itself."""
        tasks, keys = self.agent.tasks, set()
        tabs = await self.agent.cdp.targets() if sites else []
        for s in sites:
            name, n = str(s.get("host") or ""), int(s.get("jobs") or 0)
            if not name or not n:
                continue
            key = f"{person}:site:{name}"
            keys.add(key)
            target = next((t["targetId"] for t in tabs if s.get("url") and t.get("type") == "page" and t.get("url") == s["url"]), None)
            tasks.add(person=person, kind="captcha", title=f"{name}: {n} job{'' if n == 1 else 's'} wait for its bot check",
                      detail="Pass the check once in this tab. The bot then does these jobs by itself; other sites go on meanwhile."
                      if target else "Its tab is closed. The next Start opens the site again.",
                      options=["Solved"] if target else ["Start again"], target=target, key=key)
        for t in tasks.open(person):
            if str(t.get("key") or "").startswith(f"{person}:site:") and t["key"] not in keys:
                tasks.close(t["id"], "the site is open again")

    async def _card(self, person: str, row: int, detail: str = "") -> None:
        """One card for a waiting form: why it stopped, every required field still empty, and its tab. Read-only."""
        ag = self.agent
        extra = await ag.botcontrol().extra(person, row)
        job = extra.get("row") or {}
        if job.get("applied") or job.get("hand"):
            return
        target = find_apply_target(await ag.cdp.targets(), extra, ag.cfg.extension_id)
        fields, kind, detail, account = [], "handoff", detail or job.get("error", ""), ""
        if target:
            async with Page(ag.cdp, target, scripts=ag.scripts) as p:
                left = missing((await p.fields()).get("fields", []))
                summ = await p.run("form-summary") or {}
            if summ.get("account"):                  # its fields belong to the sign-up page, not to the application
                account, left = host(summ.get("url", "")) or "the site", []
                detail = f"{ACCOUNT_HELP}\nTab: {account}"
            was = {f["label"]: f for c in self._cards(person, row) for f in c.get("fields") or []}
            fields = [{**f, "options": f["options"] or (was.get(f["label"]) or {}).get("options") or []}
                      for f in card_fields(left)]        # a closed dropdown shows no choices: keep those read before
            check = bool(summ.get("captcha") and not summ.get("captchaIdle"))
            if BOT_STOP_RE.search(detail) and not account:       # the bot's own stop is old news once the page says more
                detail = refusal(left, (summ.get("errors") or []) if left or summ.get("checkAsked") else [], check) or (
                    f"Not sent yet: {len(left)} required field{' is' if len(left) == 1 else 's are'} empty." if left else detail)
            if any(f["kind"] == "file" for f in left):
                detail += "\nA required file is missing."
            if summ.get("captcha") and not summ.get("captchaIdle"):
                kind, detail = "captcha", detail + "\nA CAPTCHA is showing. Open the screen and solve it" + (
                    "; the agent then goes on by itself." if self.mode(person) == "drive" else ", then Retry row.")
            self.urls[target] = next((t["url"] for t in await ag.cdp.targets() if t["targetId"] == target), "")
        else:
            detail += "\nIts tab is closed. The next Start tries the row again."
        name = " · ".join(x for x in (job.get("company", ""), str(job.get("title", ""))[:60]) if x)
        title = f"{len(fields)} answer{'' if len(fields) == 1 else 's'} missing" if fields else f"{account} needs an account" if account else "needs you"
        ag.tasks.add(person=person, kind=kind, title=f"Row {row}{' · ' + name if name else ''}: {title}", detail=detail[:500].strip(),
                     options=ROW_OPTIONS if target else ["Skip row"], target=target, row=row, key=row_key(person, row),
                     fields=fields if target else None)

    def _no_answer(self, target: str) -> None:
        """One page that hangs must not hold up the other jobs: its tab is left alone for a while."""
        self.quiet[target] = time.time() + QUIET_FOR
        log.warning("tab %s does not answer: left alone for %d minutes", target[:8], QUIET_FOR // 60)

    def _is_quiet(self, target: str) -> bool:
        return self.quiet.get(target, 0) > time.time()

    async def _page_sent(self, target: str, *, strict: bool) -> bool:
        try:
            return await self._confirmed(target, strict=strict)
        except TimeoutError:
            self._no_answer(target)
            return False

    async def _confirmed(self, target: str, *, strict: bool) -> bool:
        async with Page(self.agent.cdp, target, scripts=self.agent.scripts) as p:
            res = await p.run("confirm-check") or {}
            if not res.get("confirmed") or not strict:
                return bool(res.get("confirmed"))
            if not SENT_RE.search(f"{res.get('text') or ''} {res.get('url') or ''}"):
                return False
            return not missing((await p.fields()).get("fields", []))

    async def _sent_by_user(self, person: str) -> bool:
        """The user submitted a waiting form (hub screen or the browser itself): close the row without asking.
        Looks at a tab only the first time, when its address changed or while the user has it on the screen."""
        cards = [t for t in self._cards(person) if t.get("target")]
        if not cards:
            return False
        targets = await self.agent.cdp.targets()
        now = {t["targetId"]: t.get("url", "") for t in targets}
        screen = getattr(self.agent, "screen", None)
        tabs = [(t, c["row"]) for c in cards for t in [c["target"], *self._opened_from(targets, c["target"])]]
        for target, row in tabs:
            if target not in now or is_linkedin(now[target]) or self._is_quiet(target):
                continue
            if self.urls.get(target) == now[target] and not (screen and screen.target == target):
                continue
            self.urls[target] = now[target]
            if await self._page_sent(target, strict=True):
                self._spawn(person, row, lambda row=row, target=target: self._mark_sent(person, row, strict=True, sent_tab=target))
                return True
        return False

    async def _hold_sent(self, person: str, aside: dict[int, float]) -> bool:
        """A complete form whose tab is closed may have been sent. The bot's next Start would open and send it again, so the
        job leaves the queue until the employer's mail or the user says what happened (seen 2026-12-27: two sent jobs came back)."""
        cards = [c for c in self._cards(person) if c.get("target") and c["row"] in aside]
        if cards:
            tabs, run = {t["targetId"] for t in await self.agent.cdp.targets()}, id(self.agent.cdp)
            for c in cards:
                key = (person, c["row"], c["target"])
                if c["target"] in tabs:
                    self.tab_seen[key] = run
                    continue
                sent = self.auto.maybe_sent(person, c["row"], c)
                # Chrome itself was restarted: every tab is gone, and nobody closed this one.
                if key in self.hold_done or sent is False or sent is None and self.tab_seen.get(key) != run:
                    continue
                self.hold_done.add(key)
                self._spawn(person, c["row"], lambda c=c, key=key: self._hold_back(person, c["row"], aside[c["row"]], key))
                return True
        if self.last_batch.get(person) != "running":     # the bot marks a row that is out of the queue only then
            for r in self.parked.of(person, "sent"):
                if r.get("mailed"):
                    self._spawn(person, r["row"], lambda r=r: self._mark_mailed(person, r["row"], r))
                    return True
        for r in self.parked.of(person, "sent"):
            if not (r.get("mailed") or r.get("asked") or r.get("back")) and self.parked.clock() - r["at"] >= ASK_SENT_AFTER:
                self.parked.note(person, r["link"], asked=True)
                self.agent.tasks.add(person=person, kind="question", title=f"Row {r['row']} · {r['company']} · {r['title'][:60]}: did you send it?",
                                     detail="The form was complete, its tab is closed, and no confirmation mail has come. The agent keeps the job out "
                                            "of the queue, so that it is not sent twice, and marks it applied when the mail comes.",
                                     options=["I sent it", "Not sent, try again"], key=f"{person}:sent:{r['row']}")
        return False

    async def _hold_back(self, person: str, row: int, at: float, key: tuple) -> None:
        bot = self.agent.botcontrol()
        extra = await bot.extra(person, row)
        job = extra.get("row") or {}
        if not job or job.get("applied") or job.get("hand") or find_apply_target(await self.agent.cdp.targets(), extra, self.agent.cfg.extension_id):
            return
        try:
            await bot.mark_skipped(person, row, "may have been sent, waiting for the confirmation")
        except RuntimeError as e:                    # its button is off for a moment: again at the next look
            self.hold_done.discard(key)
            self.agent.event("hold", f"{person} row {row}: {e}"[:200])
            return
        self.parked.add(person, job, "sent", since=at, detail="its tab is closed")
        self._close_cards(person, row, "held back: it may have been sent")
        self.mail_at[person] = 0
        self.agent.event("hold", f"{person} row {row}: its complete form was closed, kept out of the queue until it is clear whether it was sent")

    async def _hold_said(self, person: str, row: int, notice: str = "") -> bool:
        """The user says it was sent, and no page is left to prove it: out of the queue, marked applied when the mail comes (rule 3)."""
        key = (person, row, "said")
        await self._hold_back(person, row, self.aside.get(person, {}).get(row) or time.time() * 1000, key)
        rec = next((r for r in self.parked.of(person, "sent") if r["row"] == row), None)
        if not rec:
            return False
        self.parked.note(person, rec["link"], asked=True)      # the user has said it already
        if notice:
            self.agent.tasks.close(notice, "kept out of the queue until the confirmation mail comes")
        return True

    async def _sent_by_mail(self, person: str, aside: list[dict]) -> bool:
        """The user sent a waiting form and closed its tab: the employer's confirmation mail proves it. Looked up every ten minutes."""
        at = {int(a["row"]): a.get("at") or 0 for a in aside}
        held = {int(r["row"]): r for r in self.parked.of(person, "sent") if not r.get("mailed") and not r.get("back")}
        at.update({row: r.get("since") or r["at"] * 1000 for row, r in held.items()})
        rows = sorted({int(t["row"]) for t in self._cards(person)} & set(at) | set(held))
        ages = {row: age for row in rows if (age := self.auto.since_submit(person, row)) is not None}
        every = MAIL_SOON if any(age < MAIL_SOON_FOR for age in ages.values()) else MAIL_EVERY
        if not rows or time.time() - self.mail_at.get(person, 0) < every:
            return False
        self.mail_at[person] = time.time()
        bot, waiting = self.agent.botcontrol(), []
        try:
            targets = await self.agent.cdp.targets()
            tid = await bot.bot_target(person)
            ctx = next((t.get("browserContextId") for t in targets if t["targetId"] == tid), None)
            mails = await mail.inbox(self.agent.cdp, self.agent.scripts, ctx)
            for row in rows if mails else []:
                extra = await bot.extra(person, row)
                job = extra.get("row") or {}
                if job and not job.get("applied"):
                    waiting.append({"row": row, "company": job.get("company"), "title": job.get("title"), "link": job.get("link"), "at": at[row],
                                    "siblings": extra.get("siblings") or 0})
        except Exception as e:  # noqa: BLE001 — no mail tab, or it does not answer: the cards stay
            log.info("inbox not read: %s", type(e).__name__)
            return False
        ahead = self.auto.mail_ahead(person, mail.hours_ahead(mails, time.time() * 1000, self.auto.mail_ahead(person)))
        done = mail.sent_rows([{**m, "when": m["when"] - ahead} if m.get("when") else m for m in mails], waiting)
        for row in [r for r in done if r in held]:
            self.parked.note(person, held[row]["link"], mailed=True)       # marked as soon as the batch does not run
        done = [r for r in done if r not in held]
        for row, age in ages.items() if mails else []:             # the card says what the inbox told; nothing is ever sent again for want of a mail
            for c in self._cards(person, row) if row not in done else []:
                note = MAIL_NOTE if age < ASK_SENT_AFTER else NO_MAIL_NOTE
                text = c["detail"].replace(MAIL_NOTE, "").replace(NO_MAIL_NOTE, "").strip()
                self.agent.tasks.add(person=person, kind=c["kind"], title=c["title"], detail=f"{text}\n{note}".strip(), options=c["options"], row=row, key=c["key"])
        if done:
            self.mail_at[person] = 0                 # the next one at the next look
            self._spawn(person, done[0], lambda: self._mark_mailed(person, done[0]))
        return bool(done)

    async def _junk_alerts(self, person: str) -> None:
        """Once an hour: an interview or a test from an employer the person applied to may lie in the Junk folder."""
        if time.time() - self.junk_at.get(person, 0) < JUNK_EVERY:
            return
        self.junk_at[person] = time.time()
        try:
            bot = self.agent.botcontrol()
            tid = await bot.bot_target(person)
            ctx = next((t.get("browserContextId") for t in await self.agent.cdp.targets() if t["targetId"] == tid), None)
            rows = await mail.junk(self.agent.cdp, self.agent.scripts, ctx)
            cards = mail.junk_cards(self.agent.tasks, person, rows, (await bot.extra(person)).get("sentTo") or []) if rows else []
        except Exception as e:  # noqa: BLE001 — no mail tab, or it does not answer: again in an hour
            log.info("Junk folder not read: %s", type(e).__name__)
            return
        log.info("Junk folder: %s mails, %s about an application", len(rows), len(cards))

    async def _mark_mailed(self, person: str, row: int, rec: dict | None = None) -> None:
        res = await self.agent.botcontrol().mark_applied(person, row, confirmed=True)
        if res.get("applied"):
            self._close_cards(person, row, "applied")
            if rec:
                self.parked.drop(person, rec)
                for t in self.agent.tasks.open(person):
                    if t.get("key") == f"{person}:sent:{row}":
                        self.agent.tasks.close(t["id"], "applied")
            self.agent.event("applied", f"{person} row {row}: the employer confirmed it by mail, marked applied")
        else:
            self.mail_at[person] = time.time()

    @staticmethod
    def _opened_from(targets: list[dict], target: str) -> list[str]:
        """Tabs opened out of a row's tab: the user followed "Apply" to the employer's own form."""
        return [t["targetId"] for t in targets if t.get("type") == "page" and t.get("openerId") == target
                and t.get("url", "").startswith("http") and not any(h in host(t["url"]) for h in EXCLUDED_HOSTS)]

    async def _close_sent(self, person: str, row: int, target: str, sent_tab: str | None = None) -> bool:
        """The row is applied, whoever sent it: close its tab, and tabs opened from it that show the confirmation page.
        False = not applied, nothing closed."""
        ag = self.agent
        extra = await ag.botcontrol().extra(person, row)
        job = extra.get("row") or {}
        if not job.get("applied"):
            return False
        targets = await ag.cdp.targets()
        now = {t["targetId"]: t.get("url", "") for t in targets}
        for t in dict.fromkeys([sent_tab, target, *self._opened_from(targets, target)]):
            if not t or t not in now or is_linkedin(now[t]) or now[t] in (extra.get("otherHeld") or []):
                continue
            site = lambda u: ".".join(host(u).split(".")[-2:])
            own = t == sent_tab or (t == target and site(now[t]) in {site(job.get("link", "")), site(self.urls.get(t, ""))} - {""})
            if not own and not await self._page_sent(t, strict=True):
                continue                             # the user went on to something else in it
            if ag.screen and ag.screen.target == t:
                await ag.screen.stop()
            async with Page(ag.cdp, t, scripts=ag.scripts) as p:
                await p.close()
            ag.event("tab", f"{person} row {row}: applied, closed its tab")
        return True

    async def _close_copies(self, person: str, row: int, form_url: str) -> None:
        """The form was sent: other tabs that show this very posting or its form have no use any more."""
        job = posting(form_url)
        if not job:
            return
        try:
            held = (await self.agent.botcontrol().extra(person, row)).get("otherHeld") or []
            for t in await self.agent.cdp.targets():
                if t.get("type") == "page" and posting(t.get("url", "")) == job and t["url"] not in held and not is_linkedin(t["url"]):
                    async with Page(self.agent.cdp, t["targetId"], scripts=self.agent.scripts) as p:
                        await p.close()
                    self.agent.event("tab", f"{person} row {row}: applied, closed another tab of the same job")
        except Exception as e:  # noqa: BLE001 — a tab left open must not stop the batch
            log.info("copies of row %s not closed: %s", row, type(e).__name__)

    async def _captcha_passed(self, person: str) -> bool:
        """The user solved a form's CAPTCHA (screen or browser): go on without waiting for "Solved". Read-only look."""
        here = {t["targetId"] for t in await self.agent.cdp.targets()}
        sites = [t for t in self.agent.tasks.open(person) if str(t.get("key") or "").startswith(f"{person}:site:")
                 and self.last_batch.get(person) == "idle"]           # a running batch looks at its sites itself
        for c in self._cards(person) + sites:
            if c["kind"] != "captcha" or c.get("target") not in here or self._is_quiet(c["target"]):
                continue
            try:
                async with Page(self.agent.cdp, c["target"], scripts=self.agent.scripts) as p:
                    s = await p.run("form-summary") or {}
            except TimeoutError:
                self._no_answer(c["target"])
                continue
            self.clear[c["id"]] = 0 if not s or s.get("captcha") or s.get("captchaLikely") or s.get("phoneCheck") else self.clear.get(c["id"], 0) + 1
            if self.clear[c["id"]] < 2:              # one look can fall between two challenges
                continue
            self.clear.pop(c["id"])
            if c.get("row") is None:
                if self.auto.held(person):
                    continue
                await self._resume(person)
                return True
            if self.auto.is_final(person, c["row"]):  # solving it sends the form by itself: never press again
                await self._card(person, c["row"], "Submit pressed, but no confirmation page seen. Check it before sending again.")
                continue
            self._spawn(person, c["row"], lambda row=c["row"]: self.drive_row(person, row))
            return True
        return False

    @staticmethod
    def _paused_here(extra: dict, row: int) -> bool:
        """The batch waits for this row (or for any waiting form to be finished), not because the user paused it."""
        if extra.get("batch") != "paused":
            return False
        return bool(WAITING_RE.search(extra.get("status") or "")) or (
            extra.get("statusRow") == row and not (extra.get("row") or {}).get("aside"))

    async def _resume(self, person: str) -> None:
        await asyncio.sleep(2)
        try:
            res = await self.agent.botcontrol().start(person, reviewed=True)   # the batch the user already started
            self.agent.event("resume", f"{person}: {res.get('batch')}")
        except RuntimeError as e:                                              # the row itself is done
            self.agent.event("resume", f"{person}: {e}"[:300])

    def _close_cards(self, person: str, row: int, note: str) -> None:
        for t in self._cards(person, row):
            self.agent.tasks.close(t["id"], note)

    async def _waits_for_code(self, person: str, row: int, card: dict) -> bool:
        """The page itself still asks for the mailed security code, so the form was not sent: going on is no second Submit.
        Looked at once per agent run."""
        if (person, row) in self.code_seen or not self.auto.is_final(person, row):
            return False
        self.code_seen.add((person, row))
        t = next((t for t in await self.agent.cdp.targets() if t["targetId"] == card.get("target")), None)
        if not t or not host(t.get("url", "")).endswith("greenhouse.io"):
            return False
        async with Page(self.agent.cdp, t["targetId"], scripts=self.agent.scripts) as p:
            return any(CODE_RE.search(f.get("label") or "") for f in missing((await p.fields()).get("fields", [])))

    async def _reopen_expired(self) -> int:
        """Forms closed "due to inactivity" are opened again in their own tabs. Only then does the tab's title name its job,
        which tells whose tab it is."""
        cdp, n = self.agent.cdp, 0
        for t in await cdp.targets():
            form = expired_form(t.get("url", "")) if t.get("type") == "page" else ""
            if not form:
                continue
            async with Page(cdp, t["targetId"], scripts=self.agent.scripts) as p:
                await p.front()
                await p.goto(form)
            n += 1
            for _ in range(self.title_wait):
                now = next((x for x in await cdp.targets() if x["targetId"] == t["targetId"]), {})
                if len(str(now.get("title") or "")) > 25 and not str(now["title"]).startswith(("http", "jobs.")):
                    break
                await asyncio.sleep(1)
        return n

    async def current(self) -> tuple[str, str] | None:
        """(tab, label) of the application being worked on: the agent's own form, else the running batch's row."""
        for person, (row, target, label) in list(self.driving.items()):
            return target, label
        for person in self.agent.cfg.enabled_persons:
            bot = self.agent.botcontrol()
            now = await bot.extra(person)
            row = now.get("statusRow")
            if now.get("batch") != "running" or not row:
                continue
            extra = await bot.extra(person, int(row))
            target, job = find_apply_target(await self.agent.cdp.targets(), extra, self.agent.cfg.extension_id), extra.get("row") or {}
            if target:
                return target, f"Row {row} · {job.get('company', '')} · {str(job.get('title', ''))[:60]} (bot)"
        return None

    async def drive_row(self, person: str, row: int, *, panel: bool = True) -> dict:
        ag = self.agent
        try:
            ag.locks.acquire(person, "fsoi-agent", ttl=900)
        except LockHeld as e:
            await self._card(person, row, f"Not worked on: {e}")
            return {"status": "locked"}
        try:
            bot = ag.botcontrol()
            extra = await bot.extra(person, row)
            job = extra.get("row") or {}
            if not job:
                return {"status": "no-row"}
            if is_linkedin(job.get("link", "")):
                ag.tasks.add(person=person, kind="notice", title=f"Row {row}: LinkedIn row — skip it in the bot (rule 11)",
                             row=row, key=f"{person}:{row}:linkedin")
                return {"status": "linkedin"}
            if job.get("aside") and await self._reopen_expired():
                extra = await bot.extra(person, row)     # the tab's address is another one now
            tabs = await ag.cdp.targets()
            target = find_apply_target(tabs, extra, ag.cfg.extension_id) or spare_tab(tabs, extra)
            if not target:
                await self._card(person, row)
                return {"status": "no-tab"}
            facts = Facts.load(ag.cfg.home, person)
            if extra.get("relocate"):                # the bot's one-time setting for this person
                facts.data = {"relocate": extra["relocate"], **facts.data}
            try:
                facts.data = {**facts.data, "profile": await bot.profile(person)}
            except Exception as e:  # noqa: BLE001 — older bot: the facts file alone still works
                log.info("bot profile not read: %s", type(e).__name__)
            llm = ag.llm_for(extra.get("aiProvider"))
            answerer = Answerer(facts, llm=llm, profile_summary=facts.get("summary") or "")
            answerer.company = str(job.get("company") or "")
            pb = Playbook(ag.cdp, scripts=ag.scripts, tasks=ag.tasks, bot=bot,
                          answerer=answerer,
                          person=person, row=row, job=job, target_id=target, submit_allowed=bool(extra.get("submit")),
                          panel=panel, held=bool(extra.get("heldTabs")),
                          accounts=Accounts(ag.cfg.home, person) if facts.data.get("create_accounts") is True else None)
            self.driving[person] = (row, target, f"Row {row} · {job.get('company', '')} · {str(job.get('title', ''))[:60]} (agent)")
            try:
                out = await pb.run()
            finally:
                self.driving.pop(person, None)
            ag.event("playbook", f"{person} row {row}: {out.status} {out.detail[:120]}")
            if out.detail in ("no confirmation", "after submit"):
                self.auto.final(person, row)
                self.mail_at[person] = time.time() - MAIL_SOON + 45          # the first look in 45 seconds
            elif out.detail in ("form errors", "form filled"):       # the form is still there, unsent: it may be sent later
                self.auto.unsent(person, row)
            if out.detail == "phone check":          # the site's one card says it; the row's own would only repeat it
                self._close_cards(person, row, "phone check")
                if self.auto.paused_on(person) == row and not self.auto.held(person) and (person, row) not in self.passed:
                    self.passed.add((person, row))   # once: when the bot comes back to this very row, it stays paused
                    await self._resume(person)
            if out.status == "question" and self.mode(person) == "drive" and job.get("aside"):
                fields = next((c.get("fields") for c in self._cards(person, row)), None)
                known = Facts.load(ag.cfg.home, person).saved
                if fields and all(norm(f["label"]) in known for f in fields):      # answered before, and still it does not go in
                    await self._park(person, row, "gap", detail=f"Row {row}: an answer that is known could not be set\n{out.detail}")
                elif fields:
                    await self._park(person, row, "question", fields=fields)
            if out.status == "closed" and job.get("aside"):
                await bot.mark_skipped(person, row, "job is no longer open")
                self._close_cards(person, row, "the job is no longer open")
                async with Page(ag.cdp, target, scripts=ag.scripts) as p:
                    await p.close()
                if self._paused_here(extra, row):
                    await self._resume(person)
            if out.status == "applied":
                self._close_cards(person, row, "applied")
                await self._close_copies(person, row, getattr(pb, "form_url", ""))
                if self._paused_here(extra, row) or (self.auto.paused_on(person) == row and not self.auto.held(person)):
                    await self._resume(person)
            return out.as_dict()
        finally:
            ag.locks.release(person, "fsoi-agent")

    async def on_answer(self, task: dict) -> None:
        """The user answered a card. That is their go for this one form, in ``observe`` too."""
        person, row, ans = task.get("person"), task.get("row"), str(task.get("answer") or "").lower()
        if not person or self.mode(person) == "off":
            return
        if row is None and task.get("key") == f"{person}:facts":
            if not ans.startswith("skip"):
                self.helped.by_user(person, *(f"{r['row']}|{r['link']}" for r in self.parked.of(person, "question")))
            if ans.startswith("skip"):
                for rec in self.parked.of(person, "question"):
                    self.parked.drop(person, rec)
            self._questions_card(person)             # what is still open; the next look puts the finished ones back
            return
        if row is None and str(task.get("key") or "").startswith(f"{person}:sent:"):
            for r in self.parked.of(person, "sent"):
                if ans.startswith("not sent") and task["key"] == f"{person}:sent:{r['row']}":
                    self.parked.note(person, r["link"], back=True)         # the next look without a running batch puts it back
            return
        if row is None:
            site = ":site:" in str(task.get("key") or "") and self.last_batch.get(person) != "running"
            if (task["kind"] == "notice" and ans.startswith("resume")) or site:
                await self._resume(person)
            return
        row = int(row)
        if task["kind"] not in ("captcha", "question", "handoff"):
            return
        if not ans.startswith("skip"):
            self.helped.by_user(person, f"{row}|{task.get('title')}")
        if ans.startswith("skip"):
            self._spawn(person, row, lambda: self._skip(person, row))
        elif ans.startswith("submitted"):
            self._spawn(person, row, lambda: self._mark_sent(person, row))
        elif ans.startswith("answers"):                      # typed on the card, already saved
            self._spawn(person, row, lambda: self.drive_row(person, row, panel=False))
        elif ans.startswith(("retry", "solved")):
            self._spawn(person, row, lambda: self.drive_row(person, row))

    async def _park(self, person: str, row: int, why: str, *, fields: list[dict] | None = None, detail: str = "") -> None:
        """Take the job out of the queue for now (``parked``): the batch goes on, and the job comes back when it can be finished."""
        bot = self.agent.botcontrol()
        extra = await bot.extra(person, row)
        job = extra.get("row") or {}
        if not job or job.get("applied") or job.get("hand"):
            return
        target = find_apply_target(await self.agent.cdp.targets(), extra, self.agent.cfg.extension_id)
        if why == "gap" and target:
            try:                                     # what the form looks like, for whoever teaches the agent: no value, no name
                async with Page(self.agent.cdp, target, scripts=self.agent.scripts) as p:
                    seen = await p.run("page-outline") or {}
                    reason = re.sub(r"[\w.+-]+@[\w.-]+|\+?\d[\d ()-]{7,}", "…", detail)
                    SelfFix(self.agent.cfg.home).save_gap(row, host=seen.get("host"), detail=reason[:600], outline=seen.get("lines"))
            except Exception as e:  # noqa: BLE001
                log.info("outline of row %s not saved: %s", row, type(e).__name__)
        self.parked.add(person, job, why, fields=fields, detail=detail, ver=self.auto.ver)      # first: a lost record would lose the job
        try:
            await bot.mark_skipped(person, row, "waits for an answer" if why == "question" else "waits for a better agent")
        except Exception:
            self.parked.drop(person, {"link": job.get("link", "")})
            raise
        self._close_cards(person, row, "on the list of open questions" if why == "question" else "set aside until the agent can do this form")
        self.agent.event("park", f"{person} row {row}: out of the queue for now ({why})")
        if target:
            async with Page(self.agent.cdp, target, scripts=self.agent.scripts) as p:
                await p.close()
        self._questions_card(person)
        if self._paused_here(extra, row):
            await self._resume(person)

    def _questions_card(self, person: str) -> None:
        key, known = f"{person}:facts", Facts.load(self.agent.cfg.home, person).saved
        asks, jobs = self.parked.questions(person, known), self.parked.of(person, "question")
        if asks:
            names = "\n".join(f"Row {r['row']} · {r['company']} · {r['title'][:60]}" for r in jobs[-25:])
            self.agent.tasks.add(person=person, kind="question", title=f"{len(asks)} question{'' if len(asks) == 1 else 's'} only you can answer, for {len(jobs)} job{'' if len(jobs) == 1 else 's'}",
                                 detail=f"The batch goes on meanwhile. Answer once: these jobs are then finished, and later forms use the answers too.\n{names}",
                                 options=["Skip these jobs"], fields=asks[:40], key=key)
        else:
            for t in self.agent.tasks.open(person):
                if t.get("key") == key:
                    self.agent.tasks.close(t["id"], "answered")

    async def _unpark(self, person: str) -> bool:
        """Put jobs back into the queue whose questions are answered now, or that new agent code may manage."""
        facts = Facts.load(self.agent.cfg.home, person)
        if any(r["ver"] != self.auto.ver for r in self.parked.of(person, "question")):
            try:
                facts.data = {**facts.data, "profile": await self.agent.botcontrol().profile(person)}
            except Exception as e:  # noqa: BLE001 — without it fewer questions count as answered
                log.info("bot profile not read: %s", type(e).__name__)
        answerer = Answerer(facts)
        ready = self.parked.ready(person, facts.saved, self.auto.ver, lambda r, f: answerer.manages(f, r["company"]))
        for rec in ready:
            back = await self.agent.botcontrol().undo_skip(person, rec["row"], rec["link"])
            self.parked.drop(person, rec)
            if back:
                self.auto.put_back(person, rec["row"])
                self.agent.event("park", f"{person} row {rec['row']}: back in the queue")
        if ready:
            self._questions_card(person)
        return bool(ready)

    async def _skip(self, person: str, row: int) -> None:
        bot = self.agent.botcontrol()
        extra = await bot.extra(person, row)
        target = find_apply_target(await self.agent.cdp.targets(), extra, self.agent.cfg.extension_id)
        await bot.mark_skipped(person, row)
        self.agent.event("skip", f"{person} row {row}: skipped by the user")
        if target:
            async with Page(self.agent.cdp, target, scripts=self.agent.scripts) as p:
                await p.close()
        if self._paused_here(extra, row):
            await self._resume(person)

    async def _mark_sent(self, person: str, row: int, *, strict: bool = False, sent_tab: str | None = None) -> None:
        """The form was submitted by the user; still needs the confirmation page before Mark applied (rule 3)."""
        ag, bot = self.agent, self.agent.botcontrol()
        extra = await bot.extra(person, row)
        card = next((c["target"] for c in self._cards(person, row) if c.get("target")), None)
        target = card
        if not (extra.get("row") or {}).get("applied"):
            targets = await ag.cdp.targets()
            target = find_apply_target(targets, extra, ag.cfg.extension_id) or card
            here = {t["targetId"] for t in targets}
            tabs = [t for t in dict.fromkeys([sent_tab, target, *self._opened_from(targets, target or "")]) if t in here]
            if not tabs:
                if not strict and await self._hold_said(person, row):
                    if self._paused_here(extra, row):
                        await self._resume(person)
                    return
                ag.tasks.add(person=person, kind="notice", title=f"Row {row}: tab gone — Mark applied in the bot yourself",
                             row=row, key=f"{person}:{row}:mark")
                return
            for t in tabs:                           # a tab opened out of the row's tab needs the clear wording
                if await self._page_sent(t, strict=strict or t != target):
                    sent_tab = t
                    break
            else:
                await self._card(person, row, "Not marked applied: its tab shows no confirmation page yet.")
                return
            res = await bot.mark_applied(person, row, confirmed=True)
            if not res.get("applied"):
                await self._card(person, row, "The confirmation page is there, but the bot did not mark the row applied.")
                return
        if target or sent_tab:
            await self._close_sent(person, row, target or sent_tab, sent_tab)
        self._close_cards(person, row, "applied")
        ag.event("applied", f"{person} row {row}: confirmation page seen, marked applied")
        if self._paused_here(extra, row):
            await self._resume(person)
