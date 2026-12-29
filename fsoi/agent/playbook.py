"""Finish one paused application row (a hand-off), in Python.

Steps on the row's apply tab:
 1. CAPTCHA wall or open puzzle → ``captcha`` task, stop. A CAPTCHA box inside the form waits until everything else is
    filled in; the user solves it, then the agent sends. ``captcha`` task: stop (the user solves it on the hub's CAPTCHA screen; the
    orchestrator re-runs the playbook after the task is answered).
 2. The bot's own in-page **Autofill**, on a tab the bot holds for this row: there it fills once, with this row's resume,
    and never presses Next or Submit.
 3. Required fields still empty → ``answers`` (the user's saved answers → facts → standard answers → LLM for
    open questions); anything unknown → one ``question`` task with every such field and its options, stop.
 4. Next / Continue through the wizard (max ``max_steps``).
 5. Submit only if the person's *Allow auto submit* is on — otherwise a ``handoff`` task "ready to submit".
 6. Real confirmation page → **Mark applied** → close the apply tab → **Start** (resume the batch).
Anything else → a ``handoff`` task with the reason; the tab stays open (rule 12).
"""
from __future__ import annotations

import asyncio
import logging
import re
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from . import mail
from .accounts import MAX_FAILS, Accounts, pc_site, sf_form, sf_site, site_of
from .actuator import Page
from .answers import TIME_ZONES, ai_use_statement, own_words, NO_ANSWER_RE, assist_may_answer, skill_question, DECLINE_RE, PLACEHOLDER_RE, Answer, Answerer, Ask, classify, clear_choice, degree_choice, location_choice, norm, street_parts
from .guards import GuardViolation, is_linkedin

log = logging.getLogger("fsoi.playbook")

NEXT_RE = r"^(next|continue|continue to (application|contact information|resume|(employer |self identification )?questions|self identification|review)|save (and|&) continue|save (and|&) next|next step|proceed|review( (your )?application)?|continue to next step)$"
SUBMIT_RE = r"^(submit( application| my application| your application)?|send( my)? application|finish|complete application)$"
APPLY_RE = r"^apply( now)?$"         # only without a real Submit: on Greenhouse it is a link at the top that jumps to the form

ATS_HOST_RE = re.compile(r"(^|\.)(greenhouse\.io|ashbyhq\.com|lever\.co|myworkdayjobs\.com|myworkdaysite\.com|workable\.com|applytojob\.com|icims\.com|smartrecruiters\.com|"
                         r"bamboohr\.com|jobvite\.com|breezy\.hr|dayforcehcm\.com|taleo\.net|oraclecloud\.com|recruitee\.com|teamtailor\.com|rippling\.com|paylocity\.com|gem\.com)$", re.I)


def is_advert(url: str) -> bool:
    """The address of a bought click: a board's page can put an advert where its own button was."""
    u = urlparse(url)
    q = {k.lower(): v[0].lower() for k, v in parse_qs(u.query).items()}
    return bool(re.search(r"(^|\.)(doubleclick\.net|googleadservices\.com|googlesyndication\.com)$", u.hostname or "", re.I)
                or {"gclid", "gbraid", "wbraid", "dclid", "gad_source", "gad_campaignid"} & set(q) or q.get("utm_medium") in ("cpc", "ppc", "cpm", "display") and q.get("utm_source") in ("google", "bing", "facebook"))


# Said on a page after sending, never in a posting (the check that runs without the user saying "Submitted").
SENT_RE = re.compile(r"application (was |has been )?(successfully )?(received|submitted|sent)|"
                     r"(thank you|thanks)( so much| very much)? for (applying|your application|submitting)|received your application|(thank you|thanks) for your (online )?job (application|submission)|"
                     r"successfully submitted|/wizard/success|\bgreenhouse\.io/\S*/confirmation\b", re.I)

# What the user can do with a row's card. Every row has at most one open card (key ``row_key``).
ROW_OPTIONS = ["Submitted", "Retry row", "Skip row"]
QUICK_TITLE = "only Quick apply on Himalayas"
QUICK_HELP = ("This job has no form of the employer. Open the tab, press Quick apply, check the resume and the answers there and send it, "
              "then answer Submitted. The agent leaves this page alone.")


GUEST_RE = r"^(apply|continue) (without (an )?account|as (a )?guest)$"
ACCOUNT_HELP = ("Create the account or sign in on this tab, then open the application form again. "
                "The agent never makes accounts or types passwords.")


VERIFY_RE = r"verify your (account|e-?mail)|e-?mail has been sent to you|verification e-?mail|confirm your e-?mail"
VERIFY_HELP = "The site sent an e-mail with a link. Open that link, then answer Retry row: the agent signs in by itself."
EXISTS_RE = r"already (exists|in use|registered|have an account with)|account (already )?exists"


def row_key(person: str, row: int) -> str:
    return f"{person}:{row}:form"


CODE_RE = re.compile(r"\b(security|verification) code\b", re.I)


def missing(fields: list[dict]) -> list[dict]:
    return [f for f in fields if f.get("required") and f.get("empty")]


def refusal(left: list[dict], errors: list[str], check: bool = False) -> str:
    """Why the page did not take the form, in words for the card. Empty = the page shows no refusal."""
    if not errors:
        return ""
    names = list(dict.fromkeys((f.get("label") or "a field")[:60] for f in left))
    n, parts = len(names), []
    if n:
        parts.append(f"{n} required field{' is' if n == 1 else 's are'} empty ({', '.join(names[:8])}{', …' if n > 8 else ''})")
    if check:
        parts.append("the verification check is not solved")
    return "Submit refused: " + (" and ".join(parts) or "; ".join(dict.fromkeys(errors))[:300]) + "."


def suggestion_choice(options: list[str], code: str, place: dict | None) -> int | None:
    """"78701, Austin, TX, USA": the same code exists in other countries too, so country and state must fit."""
    names = {norm(str((place or {}).get(k) or "")) for k in ("state", "abbr")} - {""}
    for i, t in enumerate(options):
        parts = [norm(x) for x in t.split(",")]
        if norm(code) == parts[0] and parts[-1] in ("usa", "us", "united states") and names & set(parts[1:-1]):
            return i
    return None


def address_choice(options: list[str], address: str, place: dict | None, code: str) -> int | None:
    """"12 MAIN ST, NEW YORK, NEW YORK, 11223": the same street exists in many towns, so state and postal code must fit."""
    names = {norm(str((place or {}).get(k) or "")) for k in ("state", "abbr")} - {""}
    same = [i for i, t in enumerate(options) for parts in [[norm(x) for x in t.split(",")]]
            if parts[0] == norm(address) and code and norm(code) in parts[1:] and names & set(parts[1:])]
    return same[0] if len(same) == 1 else None


def row_folder(job: dict, downloads: Path | None = None) -> Path | None:
    """The resume the bot made for this very row. Row numbers repeat with every new list, so the folder comes from the bot's
    own link and must carry the row's number and company; anything unclear = no file."""
    rel = str(job.get("jobDir") or "").replace("\\", "/")
    name = rel.rsplit("/", 1)[-1]
    company = norm(str(job.get("company") or "")).split()
    if not rel or ".." in rel.split("/") or Path(rel).is_absolute() or not company:
        return None
    if not re.match(rf"{re.escape(str(job.get('csvRow') or 'x'))}_", name) or company[0] not in norm(name).split():
        return None
    folder = (downloads or Path.home() / "Downloads") / rel
    return folder if folder.is_dir() else None


def row_resume(job: dict, downloads: Path | None = None, what: str = "resume") -> str:
    folder = row_folder(job, downloads)
    files = [f for f in folder.glob("*.pdf") if re.search(what, f.name, re.I)] if folder else []
    return str(files[0]) if len(files) == 1 else ""


def row_posting(job: dict, downloads: Path | None = None) -> str:
    """The job description the bot saved for this row: a form's own page often does not show pay or place."""
    folder = row_folder(job, downloads)
    try:
        text = (folder / "jd.txt").read_text(encoding="utf-8", errors="replace")[:20000] if folder else ""
    except OSError:
        return ""
    board = (urlparse(str(job.get("link") or "")).hostname or "").removeprefix("www.")
    return f"Workplace: Remote\n{text}" if text and board == "himalayas.app" else text       # it lists remote jobs only


def date_parts(value: str, parts: list[str]) -> list[str]:
    """"01/05/2027" for the boxes Month / Day / Year, in their order; empty when it is no such date."""
    try:
        d = datetime.strptime(value.strip(), "%m/%d/%Y")
    except ValueError:
        return []
    out = [{"month": f"{d.month:02d}", "day": f"{d.day:02d}", "year": f"{d.year}"}.get(p.lower(), "") for p in parts]
    return out if out and all(out) else []


def card_fields(fields: list[dict]) -> list[dict]:
    """The empty questions as the hub shows them: label, kind, options (no placeholder, no Decline choice
    except for sexual orientation). Uploads are not answerable there."""
    out, seen = [], set()
    for f in fields:
        label = f.get("label") or ""
        if f.get("kind") == "file" or not norm(label) or label in seen:
            continue
        seen.add(label)
        decline_ok = classify(label) == "orientation"
        opts = [o for o in f.get("options") or [] if not PLACEHOLDER_RE.match(o) and (decline_ok or not DECLINE_RE.search(o))]
        out.append({"label": label, "kind": f.get("kind"), "options": opts[:40], **({"full": f["full"]} if f.get("full") else {}),
                    **({"draft": f["draft"]} if f.get("draft") else {})})
    return out


@dataclass
class Outcome:
    status: str                    # applied | captcha | question | handoff | ready | linkedin | error
    detail: str = ""
    steps: list[str] = field(default_factory=list)
    task_id: str | None = None

    def as_dict(self) -> dict:
        return {"status": self.status, "detail": self.detail[:300], "steps": self.steps[-30:], "task": self.task_id}


class Playbook:
    def __init__(self, cdp, *, scripts, tasks, bot, answerer: Answerer, person: str, row: int, job: dict,
                 target_id: str, submit_allowed: bool, max_steps: int = 12, panel_timeout: float = 180, panel: bool = True,
                 held: bool = False, accounts: Accounts | None = None,
                 sleep=asyncio.sleep):
        self.cdp, self.scripts, self.tasks, self.bot = cdp, scripts, tasks, bot
        self.answerer, self.person, self.row, self.job = answerer, person, row, job
        self.target_id, self.submit_allowed = target_id, submit_allowed
        self.form_url = ""                       # where the form was, before its confirmation page
        self.max_steps, self.panel_timeout, self.sleep = max_steps, panel_timeout, sleep
        self.accounts = accounts                 # only when the person's facts allow it (create_accounts = true)
        self.held = held                         # the bot holds this tab for the row
        self.panel = panel                       # False = the bot had its turn; only type the saved answers
        self.steps: list[str] = []
        self._old_code, self._code_used = "", False
        self._own_resume = False
        self._put_resume = False                 # this row's resume went in during this run
        self._recheck = ["answers to questions from the employer", "self.?identification"]      # Indeed's pages the bot may have filled

    def _label(self) -> str:
        return f"Row {self.row} · {self.job.get('company', '')} · {str(self.job.get('title', ''))[:60]}"

    def _task(self, kind: str, title: str, detail: str = "", options=None, url: str = "",
              fields: list[dict] | None = None) -> str:
        host = urlparse(url).hostname or ""
        t = self.tasks.add(person=self.person, kind=kind, title=f"{self._label()}: {title}",
                           detail=(detail + (f"\nTab: {host}" if host else "")).strip(), options=options or ROW_OPTIONS,
                           target=self.target_id, row=self.row, key=row_key(self.person, self.row), fields=fields or [])
        return t["id"]

    async def run(self) -> Outcome:
        try:
            return await self._run()
        except GuardViolation as e:
            return Outcome("linkedin" if "LinkedIn" in str(e) else "error", str(e), self.steps)
        except Exception as e:  # noqa: BLE001 — any failure becomes a hand-off, the tab stays open
            log.exception("playbook row %s", self.row)
            tid = self._task("handoff", "agent error", f"{type(e).__name__}: {str(e)[:200]}")
            return Outcome("handoff", str(e)[:200], self.steps, tid)

    async def _run(self) -> Outcome:
        if is_linkedin(self.job.get("link", "")):
            return Outcome("linkedin", "LinkedIn row: skipped (rule 11)")
        async with Page(self.cdp, self.target_id, scripts=self.scripts) as p:
            await p.front()
            if (await self._confirmed(p)):
                return await self._finish(p, "already on a confirmation page")
            here = await p.url() if self.accounts else ""
            if site_of(here) and "/apply" in here and self.accounts.login(site_of(here)):
                await p.goto(here)                   # its sign-in ends after a while, and then nothing on the page works
                await self._loaded(p)
            opened = await self._open_form(p)
            if opened is not None:
                return opened
            panel_done, refused, went_back, same = not self.panel, 0, False, 0
            for step in range(self.max_steps):
                summ = await p.run("form-summary") or {}
                url = self.form_url = summ.get("url", "")
                if summ.get("captcha") and not summ.get("captchaIdle") and not summ.get("captchaLater"):
                    tid = self._task("captcha", f"CAPTCHA ({summ.get('captchaKind') or 'challenge'})",
                                     "Solve it on the CAPTCHA screen, then answer Solved.", ["Solved", "Skip row"], url)
                    return Outcome("captcha", summ.get("captchaKind") or "", self.steps, tid)
                if summ.get("phoneCheck"):
                    site = (urlparse(url).hostname or "the site").removeprefix("www.")
                    t = self.tasks.add(person=self.person, kind="handoff", title=f"{site} wants your phone number verified",
                                       detail="Its Apply button asks for a code sent to a phone. Do that once on this tab; every job there "
                                              "waits for it. The batch goes on with other sites.", options=["Done"], target=self.target_id,
                                       key=f"{self.person}:phone:{site}")
                    return Outcome("handoff", "phone check", self.steps, t["id"])
                if (code := await self._mailed_code(p, url)) is not None:
                    return code
                if summ.get("captchaSolved") and not missing((await p.fields()).get("fields", [])):
                    panel_done = True                # filled in before; the solved CAPTCHA is only good for two minutes
                if (urlparse(url).hostname or "").endswith(".taleo.net") and await p.run("attached-files"):
                    panel_done = True                # the agent does this page itself: the same file twice makes the site ask
                if (urlparse(url).hostname or "").endswith("paycomonline.net") and "/applications" in url:
                    if not panel_done and not summ.get("account"):
                        await self._panel(p)         # uploads both files; the site then offers to read the resume
                    await self._paycom_import(p)
                    panel_done = True                # the bot would write over what the site has read
                if await self._dayforce_page(p, url):
                    panel_done = True                # a second upload would list every job twice
                if not panel_done and not summ.get("account"):       # never fill a sign-up or login page
                    await self._panel(p)
                    panel_done = True
                    summ = await p.run("form-summary") or {}
                if summ.get("account") and self.accounts and site_of(url):
                    out = await self._account(p, url)
                    if out is not None:
                        return out
                    panel_done = not self.panel      # signed in: a new page for the bot
                    continue
                if summ.get("account") and self.accounts and sf_site(url):
                    out = await self._sf_account(p, sf_site(url), url)
                    if out is not None:
                        return out
                    panel_done = not self.panel
                    continue
                if summ.get("account") and self.accounts and pc_site(url):
                    out = await self._pc_account(p, pc_site(url), url)
                    if out is not None:
                        return out
                    panel_done = not self.panel
                    continue
                if summ.get("account"):
                    site = urlparse(url).hostname or "the site"
                    tid = self._task("handoff", f"{site} needs an account",
                                     ACCOUNT_HELP, url=url)
                    return Outcome("handoff", "account needed", self.steps, tid)
                if (urlparse(url).hostname or "") == "smartapply.indeed.com" and "/review" in urlparse(url).path:
                    await p.front()                  # "Preparing review" ends only while the tab is seen
                    for _ in range(15):
                        if (await p.locate(text=SUBMIT_RE, css="button")).get("found"):
                            break
                        await self.sleep(2)
                    if not self._own_resume:
                        self._own_resume = await self._indeed_resume(p)
                        if not self._own_resume:
                            tid = self._task("handoff", "this row's resume could not be chosen on Indeed",
                                             "Choose it on this tab (Edit beside Resume), then submit.", url=url)
                            return Outcome("handoff", "no resume attached", self.steps, tid)
                        panel_done = True            # back on the review, maybe by way of a page already filled in
                        continue
                    if self._recheck and (await p.click(css="button,a", text=rf"\bedit\b.*{self._recheck.pop(0)}", settle=5)).get("clicked"):
                        panel_done = True
                    elif self._recheck:
                        continue
                    if "/review" not in urlparse(await p.url()).path:
                        continue
                if summ.get("resumeAsk") and (await p.click(css="[role=dialog] button", text=r"^i acknowledge$", settle=2)).get("clicked"):
                    self.steps.append("acknowledged the privacy statement for the resume")      # it lies over the whole form
                    await self._settled(p)
                if summ.get("cookieBar"):            # it lies over the lower part of the page: clicks would hit it
                    await p.click(css="#onetrust-reject-all-handler,#onetrust-banner-sdk .onetrust-close-btn-handler", settle=1)
                    self.steps.append("closed the cookie banner without accepting")
                left = await self._fill_rest(p, url)
                if isinstance(left, Outcome):
                    return left
                summ = await p.run("form-summary") or {}
                if summ.get("captcha") and not summ.get("captchaIdle"):
                    does = "The agent then sends it by itself." if self.submit_allowed else "Then review and submit it."
                    tid = self._task("captcha", "filled in, only the CAPTCHA is left", f"Open the screen and solve it. {does}",
                                     ["Solved", "Skip row"], url)
                    return Outcome("captcha", "form filled", self.steps, tid)
                await self._dayforce_update(p, url)
                was = await self._look(p)
                if await self._advance(p):
                    self.steps.append(f"step {step + 1}: next")
                    await self.sleep(3)
                    if await self._confirmed(p):
                        return await self._finish(p, "confirmation after Next")
                    said = (await p.run("form-summary") or {}).get("errors") or []
                    if self.accounts and pc_site(url) and any(re.search(r"\balready registered\b", x, re.I) for x in said):
                        out = await self._pc_account(p, pc_site(url), url)          # started here before: that made an account
                        if out is not None:
                            return out
                        panel_done, refused, same = not self.panel, 0, 0
                        continue
                    refused = refused + 1 if said and await self._look(p) == was else 0
                    same = same + 1 if await self._look(p) == was else 0
                    if refused == 2 or same == 3:                 # the same page again: pressing on would change nothing
                        tid = self._task("handoff", "the form does not go on", "\n".join(said), url=url)
                        return Outcome("handoff", "Next refused: " + "; ".join(said)[:200], self.steps, tid)
                    panel_done = self._own_resume    # new wizard page: let the bot fill it first, but not again after Indeed's review
                    continue
                if await self._taleo_resume_missing(p, url):
                    if not went_back and (await p.click(css='a[title$="section: Attachments"]', settle=4)).get("clicked"):
                        went_back = True
                        self.steps.append("back to Attachments: the resume is missing")
                        continue
                    tid = self._task("handoff", "the resume could not be attached", "Attach it on this tab, then answer Retry row.", url=url)
                    return Outcome("handoff", "no resume attached", self.steps, tid)
                if pc_site(url):                     # last of all: a change above takes the tick away
                    ack = "#CheckboxOuterID-authorization-acknowledge-disclosure-field"
                    for n in range(4):               # the page may still be saving, and then forgets the tick
                        if str((await p.locate(css=ack)).get("checked")).lower() != "false":
                            break
                        await p.click(css=ack, settle=3)
                        if not n:
                            self.steps.append("accepted the statement at the end")
                    name = str((self.answerer.facts.data.get("profile") or {}).get("name") or "")
                    if name and (await p.locate(css="canvas")).get("found") and (await p.click(css="button", text=r"^type$", settle=2)).get("clicked"):
                        await p.click(css="div:has(> canvas) input")         # the signature box, there only after the tick
                        await p.type_text(name)
                        await self.sleep(1)
                        self.steps.append("signed with the person's name")
                return await self._submit(p, url)
            tid = self._task("handoff", f"wizard did not end after {self.max_steps} steps", url=await p.url())
            return Outcome("handoff", "too many steps", self.steps, tid)

    async def _account(self, p: Page, url: str) -> Outcome | None:
        """Sign in to an employer's Workday site with the login the agent made there, or make one. None = signed in."""
        acc, site = self.accounts, site_of(url)
        box = lambda name: f'[data-automation-id="{name}"]'

        def stop(title: str, detail: str) -> Outcome:
            return Outcome("handoff", title, self.steps, self._task("handoff", f"{site}: {title}", detail, url=url))

        async def text() -> str:
            return str((await p.run("page-text", 6000) or {}).get("text") or "")

        async def inside() -> bool:
            for _ in range(8):
                await self.sleep(2)
                s = await p.run("form-summary") or {}
                if s.get("captcha") or s.get("account") is None and (s.get("inputs") or s.get("follow")):
                    return not s.get("captcha")
                if re.search(VERIFY_RE, await text(), re.I) or (await p.locate(css=box("errorMessage"))).get("found"):
                    break
            return False

        async def send(login: tuple[str, str], make: bool) -> bool:
            pair = [("email", login[0]), ("password", login[1])] + ([("verifyPassword", login[1])] if make else [])
            for name, value in pair:             # the site's trap box for robots is not among them: it stays empty
                if not (await p.click(css=box(name))).get("found"):
                    raise RuntimeError(f"the sign-in page has no {name} box")
                await p.select_all()
                await p.type_text(value)
                await self.sleep(0.3)
            if make:
                tick = await p.locate(css=box("createAccountCheckbox"))
                if tick.get("found") and tick.get("checked") in (False, "false"):
                    await p.click(css=box("createAccountCheckbox"))
            await p.click(css=box("createAccountSubmitButton" if make else "signInSubmitButton"))
            return await inside()

        if (await p.locate(css=box("SignInWithEmailButton"))).get("found"):     # first the choice between Apple, Google, LinkedIn and e-mail
            if (await p.locate(css=box("legalNoticeDeclineButton"))).get("found"):
                await p.click(css=box("legalNoticeDeclineButton"))      # the cookie notice may lie over it
                await self.sleep(1)
            await p.click(css=box("SignInWithEmailButton"))
            await self.sleep(3)
        self._accounted = getattr(self, "_accounted", 0) + 1
        info, login = acc.info(site), acc.login(site)
        if self._accounted > 2 or info.get("fails", 0) >= MAX_FAILS:
            return stop("the sign-in does not work", "Sign in on this tab yourself, then answer Retry row. The agent stops here so that "
                        "the site does not lock the account.")
        if not login and (info.get("state") == "bot" or re.search(VERIFY_RE, await text(), re.I)):
            if info.get("state") != "bot" and not await self._confirm(p, site):
                return stop("waits for its e-mail", VERIFY_HELP)
            if await self._bot_sign_in(p):           # the bot made this account and knows its login
                acc.note(site, state="bot", fails=0)
                self.steps.append(f"signed in to {site} (the bot's login)")
                return None
            acc.note(site, fails=info.get("fails", 0) + 1)
            return stop("waits for its e-mail", VERIFY_HELP + " This account was not made by the agent, so sign in on the tab as well.")
        making = not login or info.get("state") == "started"
        if making:
            email = str((self.answerer.facts.data.get("profile") or {}).get("email") or "")
            if "@" not in email:
                return stop("no e-mail address in the profile", "Add it in the bot's profile, then answer Retry row.")
            if not (await p.locate(css=box("verifyPassword"))).get("found"):
                await p.click(css=box("createAccountLink"))
                await self.sleep(2)
            if not (await p.locate(css=box("verifyPassword"))).get("found"):
                return stop("needs an account", ACCOUNT_HELP)
            login = login or acc.new(site, email)
            ok = await send(login, True)
            said = await text()
            if not ok and re.search(EXISTS_RE, said, re.I):
                return stop("has an account already", "This e-mail address already has an account there. Sign in on this tab yourself "
                            "(or use Forgot your password), then answer Retry row.")
            if not ok and (await p.locate(css=box("verifyPassword"))).get("found"):
                return stop("the account was not made", "The site did not take the sign-up form. Open the tab to see why.")
            acc.note(site, state="made", fails=0)
            self.steps.append(f"made an account on {site}")
            if not ok and re.search(VERIFY_RE, said, re.I) and not await self._confirm(p, site):
                return stop("waits for its e-mail", VERIFY_HELP)
        else:
            ok = False
        if not ok:                                   # some sites want a sign-in right after the sign-up
            if (await p.locate(css=box("verifyPassword"))).get("found"):
                await p.click(css=box("signInLink"))
                await self.sleep(2)
            ok = await send(login, False)
            if not ok:
                if re.search(VERIFY_RE, await text(), re.I):
                    if await self._confirm(p, site):
                        return await self._account(p, url)
                    return stop("waits for its e-mail", VERIFY_HELP)
                acc.note(site, fails=info.get("fails", 0) + 1)
                return stop("the sign-in does not work", "Open the tab to see what the site says, then answer Retry row.")
        acc.note(site, state="signed in", fails=0)
        self.steps.append(f"signed in to {site}")
        back = (parse_qs(urlparse(url).query).get("redirect") or [""])[0]
        if back.startswith("/") and "/job/" in back and "/apply" not in urlparse(await p.url()).path:
            await p.goto(f"https://{site}{back.split('?')[0].rstrip('/').removesuffix('/apply')}/apply/applyManually")
            await self._loaded(p)
        return None

    async def _sf_account(self, p: Page, site: str, url: str) -> Outcome | None:
        """The same on SuccessFactors: one page to sign in, one to sign up. The way back to the job is in the page's address."""
        acc, pr = self.accounts, self.answerer.facts.data.get("profile") or {}

        def stop(title: str, detail: str) -> Outcome:
            return Outcome("handoff", title, self.steps, self._task("handoff", f"{site}: {title}", detail, url=url))

        async def fill(pairs) -> None:
            for name, value in pairs:
                if not (await p.click(css=f'[id="{name}"]')).get("found"):
                    raise RuntimeError(f"the sign-in page has no {name} box")
                await p.select_all()
                await p.type_text(value)
                await self.sleep(0.3)

        async def inside() -> bool:
            for _ in range(8):
                await self.sleep(2)
                s = await p.run("form-summary") or {}
                if s.get("account") is None and not s.get("captcha") and (s.get("inputs") or s.get("deepRoots")):     # the form has its sections closed
                    return True
            return False

        self._accounted = getattr(self, "_accounted", 0) + 1
        info, login = acc.info(site), acc.login(site)
        if self._accounted > 2 or info.get("fails", 0) >= MAX_FAILS:
            return stop("the sign-in does not work", "Sign in on this tab yourself, then answer Retry row. The agent stops here so that "
                        "the site does not lock the account.")
        up = '[id="fbclc_createAccountButton"]'
        if not login or info.get("state") == "started":
            email, name = str(pr.get("email") or ""), str(pr.get("name") or "").split()
            country = str(self.answerer.facts.place().get("country") or "")
            if "@" not in email or len(name) < 2 or not country:
                return stop("e-mail, full name or country missing in the profile", "Add it in the bot's profile, then answer Retry row.")
            if not (await p.locate(css=up)).get("found"):
                await p.click(css="a", text=r"^create an account$", settle=5)
            if not (await p.locate(css=up)).get("found"):
                return stop("needs an account", ACCOUNT_HELP)
            login = login or acc.new(site, email, 16)            # the site takes 8 to 18 characters
            await fill([("fbclc_userName", email), ("fbclc_emailConf", email), ("fbclc_pwd", login[1]), ("fbclc_pwdConf", login[1]),
                        ("fbclc_fName", name[0]), ("fbclc_lName", " ".join(name[1:]))])
            row = next((f for f in (await p.fields()).get("fields", []) if f["kind"] == "select" and "country" in f["label"].lower()), None)
            if not row or not await self._apply(p, row, Answer(country, "facts")):
                return stop("the country could not be chosen", "Finish the sign-up on this tab, then answer Retry row.")
            if (await p.locate(css="#dataPrivacyId")).get("found"):       # nothing can be sent before this statement was opened and accepted
                await p.click(css="#dataPrivacyId", settle=4)
                if not (await p.click(css="button,input[type=button],a[role=button]", text=r"^(i )?(accept|agree|acknowledge)$", settle=2)).get("clicked"):
                    return stop("the privacy statement did not open", "Accept it on this tab and create the account, then answer Retry row.")
            await p.click(css=up)
            if not await inside():
                said = str((await p.run("page-text", 6000) or {}).get("text") or "")
                if re.search(EXISTS_RE, said, re.I):
                    return stop("has an account already", "This e-mail address already has an account there. Sign in on this tab yourself "
                                "(or use Forgot your password), then answer Retry row.")
                if (await p.locate(css=up)).get("found"):
                    return stop("the account was not made", "The site did not take the sign-up form. Open the tab to see why.")
                if re.search(VERIFY_RE, said, re.I):
                    acc.note(site, state="made", fails=0)
                    return stop("waits for its e-mail", VERIFY_HELP)
                return stop("the page after the sign-up is unknown", "Open the tab to see it, then answer Retry row.")
            self.steps.append(f"made an account on {site}")
        else:
            if (await p.locate(css=up)).get("found"):
                await p.click(css="a", text=r"sign in$", settle=5)
            await fill([("username", login[0]), ("password", login[1])])
            await p.click(css="button", text=r"^sign in$")
            if not await inside():
                acc.note(site, fails=info.get("fails", 0) + 1)
                return stop("the sign-in does not work", "Open the tab to see what the site says, then answer Retry row.")
            self.steps.append(f"signed in to {site}")
        acc.note(site, state="signed in", fails=0)
        return None

    async def _pc_account(self, p: Page, site: str, url: str) -> Outcome | None:
        """Sign in to an employer's Paycom site. Starting an application there makes an account without a password; Paycom mails a
        link to choose one. Only such an account is opened: a password somebody has set before is never reset. None = signed in."""
        acc, key = self.accounts, site.rsplit("/", 1)[1]

        def stop(title: str, detail: str) -> Outcome:
            return Outcome("handoff", title, self.steps, self._task("handoff", f"paycomonline.net: {title}", detail, url=url))

        async def head(text: str) -> bool:
            """Is this button in the page's head? A narrow window keeps them behind a menu button."""
            for n in range(2):
                if (await p.locate(css="button", text=text)).get("found"):
                    return True
                if n or (await p.locate(css="button", text=r"^careers$")).get("found"):
                    return False
                await p.click(css="button.icon-button-inherit", settle=2)
            return False

        self._accounted = getattr(self, "_accounted", 0) + 1
        info, login = acc.info(site), acc.login(site)
        if self._accounted > 2 or info.get("fails", 0) >= MAX_FAILS:
            return stop("the sign-in does not work", "Sign in on this tab yourself, then answer Retry row. The agent stops here so that "
                        "the site does not lock the account.")
        job = url if re.search(r"/jobs/\d+", url) else getattr(self, "_pc_job", "")
        if not job:
            return stop("the way back to the job is not known", "Open the job on this tab, then answer Retry row.")
        self._pc_job = job
        if not login or info.get("state") == "started":
            email = str((self.answerer.facts.data.get("profile") or {}).get("email") or "")
            ctx = next((t.get("browserContextId") for t in await self.cdp.targets() if t["targetId"] == self.target_id), None)
            link = await mail.paycom_link(self.cdp, self.scripts, key, ctx, sleep=self.sleep) if "@" in email else ""
            await p.front()
            if not link:
                return stop("has an account already", "This e-mail address has an account there and no mail to choose a password came. Sign in "
                            "on this tab yourself (or use Forgot your password), then answer Retry row.")
            login = acc.new(site, email, 16)         # the link sets it anew, whatever an earlier try had typed
            await p.goto(link)
            await self.sleep(5)
            await p.click(css="button", text=r"^x$", settle=2)       # the cookie bar lies over the second box; X accepts nothing
            for box in ("confirmNewPassword", "newPassword"):        # the first one's list of rules opens over the second
                if not (await p.click(css=f"#{box}")).get("clicked"):
                    return stop("the page to choose a password is unknown", "Open the tab to see it, then answer Retry row.")
                await p.select_all()
                await p.type_text(login[1])
            await p.key("Tab")
            await p.click(css="button", text=r"^save$", settle=5)
            if (await p.locate(css="#confirmNewPassword")).get("found"):
                return stop("the password was not taken", "Open the tab to see what the site says, then answer Retry row.")
            acc.note(site, state="made", fails=0)
            self.steps.append("chose a password for the Paycom account")
        if not await head(r"^(my account|sign out)$"):
            await p.goto(f"https://www.paycomonline.net/v4/ats/web.php/portal/{key}/career-page")
            await self.sleep(5)
        if not await head(r"^(my account|sign out)$"):
            if await head(r"^sign in$"):
                await p.click(css="button", text=r"^sign in$", settle=3)
            for box, value in (("email", login[0]), ("password", login[1])):
                if not (await p.click(css=f"[role=dialog] #{box}")).get("clicked"):
                    return stop("the sign-in page is unknown", "Sign in on this tab yourself, then answer Retry row.")
                await p.type_text(value)
            await p.click(css="[role=dialog] button", text=r"^sign in$", settle=6)
            if not await head(r"^(my account|sign out)$"):
                acc.note(site, fails=info.get("fails", 0) + 1)
                return stop("the sign-in does not work", "Open the tab to see what the site says, then answer Retry row.")
        acc.note(site, state="signed in", fails=0)
        self.steps.append("signed in to the Paycom site")
        await p.goto(job)
        await self._loaded(p)
        return await self._open_form(p)

    async def _confirm(self, p: Page, site: str) -> bool:
        """Confirm a new account through the link in the site's mail, then come back to the form. Once per run."""
        if getattr(self, "_confirmed_mail", False):
            return False
        self._confirmed_mail = True
        ctx = next((t.get("browserContextId") for t in await self.cdp.targets() if t["targetId"] == self.target_id), None)
        here, again, old = await p.url(), '[data-automation-id="informationalBlurbButton"]', ""
        if (await p.locate(css=again)).get("found"):     # the first link may have run out after a day: ask for a new one
            old = await mail.account_link(self.cdp, self.scripts, site, ctx, tries=1, sleep=self.sleep)
            await p.front()
            await p.click(css=again)
        link = await mail.account_link(self.cdp, self.scripts, site, ctx, old=old, sleep=self.sleep)
        await p.front()
        if not link:
            return False
        await p.goto(link)
        await self.sleep(5)
        self.steps.append(f"confirmed the account on {site}")
        await p.goto(here)
        await self._loaded(p)
        return True

    async def _bot_sign_in(self, p: Page) -> bool:
        if not self.held:
            return False
        if (await p.locate(css='[data-automation-id="verifyPassword"]')).get("found"):       # the sign-up form comes first
            await p.click(css='[data-automation-id="signInLink"]')
            await self.sleep(3)
        if (await p.locate(css='[data-automation-id="verifyPassword"]')).get("found"):
            return False
        await self._panel(p)
        for _ in range(4):
            s = await p.run("form-summary") or {}
            if not s.get("account") and s.get("inputs"):
                return True
            await self.sleep(3)
        return False

    async def _open_form(self, p: Page) -> Outcome | None:
        """Get from a job page to the application form, in the same tab: a job board's apply link, an employer page's
        Apply link, or the address of an embedded Greenhouse form."""
        out = await self._leave_board(p)
        if out is not None:
            return out
        if (await p.run("form-summary") or {}).get("closed") or await self._gone(p):
            return Outcome("closed", "the job is no longer open", self.steps)
        seen: set[str] = set()
        for _ in range(3):                           # board -> careers page -> form
            summ = await p.run("form-summary") or {}
            if summ.get("asGuest") and (await p.click(text=GUEST_RE, css="button,a,[role=button]", settle=1)).get("clicked"):
                await self._loaded(p)
                self.steps.append("applies without an account")
                summ = await p.run("form-summary") or {}
            if summ.get("applyBox") and (await p.click(text=r"^\s*apply\s*$", css="button", settle=1)).get("clicked"):
                await self._loaded(p)
                self.steps.append("opened the form")
                return None
            if summ.get("trackBox"):                 # Paycom, signed in: the draft is opened from the list of applications
                await p.click(css="button", text=r"^track application$", settle=6)
                more = await p.locate(css="button", text=r"^complete application$")
                if more.get("count") != 1 or not (await p.click(css="button", text=r"^complete application$", settle=6)).get("clicked"):
                    tid = self._task("handoff", "an application for this job is there already",
                                     "It was begun or sent before. Open the tab to see which, then mark the row or answer Retry row.", url=await p.url())
                    return Outcome("handoff", "begun or sent before", self.steps, tid)
                await self._loaded(p)
                self.steps.append("opened the unfinished application")
                return None
            link = str(summ.get("follow") or "") or (await self._on_the_list(p) if not seen else "")
            if not link or link in seen:
                return None
            seen.add(link)
            if "/talentcommunity/apply/" in link:    # SuccessFactors: the address alone leads to the site's front page
                await p.click(text=r"^\s*apply now", css="a.dialogApplyBtn", settle=5)
            else:
                await p.goto(link)
            await self._loaded(p)
            self.steps.append(f"followed Apply to {urlparse(link).hostname}")
            if is_linkedin(await p.url()):
                return self._to_linkedin()
        return None

    async def _on_the_list(self, p: Page) -> str:
        """A board's link ended on the company's list of jobs (Coalition): the one job there with exactly this title, in the
        candidate's country. Several that fit, or none: "" and nothing is opened."""
        title, links = norm(self.job.get("title") or ""), (await p.run("job-links") or {}).get("links") or []
        if not title or not links:
            return ""
        start = await p.url()
        host = urlparse(start).hostname
        same = list(dict.fromkeys(x["href"] for x in links if norm(x["text"]) == title and urlparse(x["href"]).hostname == host))
        country = self.answerer.facts.place().get("country") if 0 < len(same) <= 4 and start.split("#")[0] not in same else ""
        if not country:
            return ""
        fits = []
        for href in same:
            await p.goto(href)
            await self._loaded(p)
            text = norm((await p.run("job-links") or {}).get("text") or "")
            at = text.find(title)
            if at >= 0 and re.search(rf"\b({re.escape(norm(country))}{'|usa' if country == 'United States' else ''})\b", text[at + len(title):at + len(title) + 120]):
                fits.append(href)
        await p.goto(fits[0] if len(fits) == 1 else start)
        await self._loaded(p)
        return fits[0] if len(fits) == 1 else ""

    async def _gone(self, p: Page) -> bool:
        """The site sends the job's own address on to its general list: the job was taken down."""
        link = urlparse(str(self.job.get("link") or ""))
        path = link.path.rstrip("/")
        if link.scheme != "https" or not path:
            return False
        at = urlparse(await p.url())
        here = at.path.rstrip("/")
        if link.hostname != at.hostname or here == path or not path.startswith(f"{here}/"):
            return False                             # elsewhere, or deeper in the site than the job page
        await p.goto(link.geturl())
        await self._loaded(p)
        now = urlparse(await p.url())
        return now.hostname == link.hostname and path.startswith(f"{now.path.rstrip('/')}/") and now.path.rstrip("/") != path

    async def _loaded(self, p: Page) -> None:
        """Wait for the page after a link: Workday and other app pages stay blank for a while."""
        await self.sleep(4)
        for _ in range(9):
            s = await p.run("form-summary") or {}
            if s.get("inputs") or s.get("follow") or s.get("account") or s.get("captcha") or s.get("asGuest") or s.get("applyBox") or s.get("trackBox"):
                break
            await self.sleep(3)
        await self.sleep(2)

    def _to_linkedin(self) -> Outcome:
        return Outcome("linkedin", "the apply link leads to LinkedIn", self.steps, self._task("handoff", "leads to LinkedIn: skip it"))

    async def _leave_board(self, p: Page) -> Outcome | None:
        """Himalayas: its "I'm ready to apply" link shows only after Apply now. Jobicy: its button opens a new tab."""
        board = (await p.run("form-summary") or {}).get("board")
        if not board:
            return None
        link, site = str(self.job.get("link") or ""), board.get("site") or "himalayas.app"
        if not board.get("listing") and (urlparse(link).hostname or "").endswith(site):
            await p.goto(link)                       # the tab wandered off to another page of the board
            await self.sleep(5)
            board = (await p.run("form-summary") or {}).get("board") or {}
        if board.get("quick") and not board.get("link"):             # the page stays as it is: its box may be open
            tid = self._task("handoff", QUICK_TITLE, QUICK_HELP, url=await p.url())
            return Outcome("handoff", "Quick apply only", self.steps, tid)
        if site == "jobicy.com":
            for _ in range(3):                       # a full-screen advert can lie over the button and take the click
                if "google_vignette" in (at := await p.url()):
                    # Back, like the user would: a page loaded anew shows its advert again at the next click (seen 2026-12-28).
                    if not await p.back() or "google_vignette" in await p.url():
                        await p.goto(at.split("#")[0])
                        await self.sleep(3)
                    await self.sleep(2)
                    board = (await p.run("form-summary") or {}).get("board") or {}
                if not (board.get("listing") and board.get("button")):
                    board = {}
                    break
                if to := await self._new_tab_link(p, board["button"]):
                    board = {"link": to}
                    break
                if "google_vignette" not in await p.url():
                    board = {}
                    break
            else:
                board = {}
        elif board.get("listing") and not board.get("link"):
            await p.click(css="button", text=r"^apply( now)?$")      # signed out it is a link to the sign-up page: left alone
            await self.sleep(3)
            board = (await p.run("form-summary") or {}).get("board") or {}
        if board.get("link"):
            await p.goto(board["link"])
            await self.sleep(8)
            url = await p.url()
            self.steps.append("opened the employer's form")
            if is_linkedin(url):
                return self._to_linkedin()
            if not (urlparse(url).hostname or "").endswith(site):
                if site != "jobicy.com" or await self._employers_page(p, url):
                    return None
                await p.goto(link)                   # nothing of the person is typed on a stranger's page
                tid = self._task("handoff", "the job board led to a page of someone else", f"It opened {urlparse(url).hostname}: nothing was filled in there.", url=link)
                return Outcome("handoff", "not the employer's page", self.steps, tid)
        tid = self._task("handoff", "the job board did not open the employer's form", url=await p.url())
        return Outcome("handoff", "no employer form", self.steps, tid)

    async def _employers_page(self, p: Page, url: str) -> bool:
        """A known form site, or a page whose address or text names this row's company."""
        host = urlparse(url).hostname or ""
        if is_advert(url):
            return False
        name = [w for w in norm(self.job.get("company") or "").split() if w not in ("inc", "llc", "ltd", "corp", "the", "co")]
        if ATS_HOST_RE.search(host) or not name:
            return bool(ATS_HOST_RE.search(host))    # a row without a company cannot be checked
        text = norm(str((await p.run("page-text", 8000) or {}).get("text") or ""))
        return "".join(name) in re.sub(r"[^a-z0-9]", "", url.split("?")[0].lower()) or re.search(rf"\b{re.escape(' '.join(name))}\b", text) is not None

    async def _new_tab_link(self, p: Page, css: str) -> str:
        """Press a button that opens the employer's page in a new tab; take its address and close that tab again, because
        the bot holds only this one for the row."""
        old = {t["targetId"] for t in await self.cdp.targets()}
        if not (await p.click(css=css)).get("clicked"):
            return ""
        link, mine = "", {}
        for _ in range(10):
            await self.sleep(1)
            mine = next((t for t in await self.cdp.targets() if t["targetId"] not in old and t.get("openerId") == self.target_id), {})
            url = mine.get("url") or ""
            if url.startswith("https://") and not (urlparse(url).hostname or "").endswith("jobicy.com"):
                link = "" if is_advert(url) else url
                break
        if mine:
            await self.cdp.send("Target.closeTarget", {"targetId": mine["targetId"]})
            await p.front()
        return link

    async def _panel(self, p: Page, again: bool = False) -> None:
        """The bot's own Autofill (contact, history, resume), pressed like the user would. Only on a tab the bot holds for
        this row: anywhere else it would go on to Next and Submit by itself."""
        if not self.held:
            return
        st = await p.panel()
        for _ in range(5):                           # it comes a while after a new page
            if st:
                break
            await self.sleep(2)
            st = await p.panel()
        if not st:
            self.steps.append("no bot panel")
            return
        if (st.get("panelShell") or {}).get("hidden") and await p.click_panel("panelTab"):
            await self.sleep(0.8)
        if not await p.click_panel("autofillBtn"):
            self.steps.append("panel Autofill: not ready")
            return
        waited, idle = 0.0, 0
        while waited < self.panel_timeout and idle < 2:          # idle twice: the button is not grey at once
            await self.sleep(3)
            waited += 3
            st = await p.panel()
            idle = 0 if (st.get("autofillBtn") or {}).get("disabled") else idle + 1
        said = (st.get("resultBanner") or {}).get("text") or (st.get("statusText") or {}).get("text") or ""
        if "reload this tab" in said and not again:  # the bot was updated since this tab was opened
            self.steps.append("reloaded the tab for the new bot")
            await p.goto(await p.url())
            await self._loaded(p)
            return await self._panel(p, again=True)
        self.steps.append(f"panel Autofill: {said[:80]}" if idle else "panel Autofill: still busy")
        await p.click_panel("collapseBtn")           # it would cover the form's own buttons
        await self.sleep(0.5)

    async def _entries(self, p: Page, url: str) -> None:
        """Education and work lists that want the resume typed in: Taleo's empty ones, and Oracle's with "Fields to fix".
        What stays open is found by the check that follows, or refused by the site."""
        site = urlparse(url).hostname or ""
        if site.endswith(".oraclecloud.com"):
            for tile in await p.run("entry-tiles") or []:
                degree = self.answerer.tile_degree(tile["text"])
                if not degree or not (await p.click(css=tile["edit"], settle=2)).get("clicked"):
                    self.steps.append(f"FAILED entry {tile['text'][:50]}")
                    continue
                f = next((x for x in (await p.fields()).get("fields", []) if x["label"] == "Degree" and x["kind"] == "radio"), None)
                idx = degree_choice(f["options"], degree) if f else None
                ok = idx is not None and await p.click_field(f["i"], idx)
                await p.click(css="button.save-btn" if ok else "button.cancel-btn", settle=2)
                left = [x["id"] for x in await p.run("entry-tiles") or []]
                self.steps.append(f"{'filled' if ok and tile['id'] not in left else 'FAILED'} entry {tile['text'][:50]}")
            return
        if sf_form(url):
            return await self._sf_entries(p)
        if await self._dayforce_page(p, url):
            return await self._dayforce_import(p)
        if not site.endswith(".taleo.net"):
            return
        if at := await p.run("attached-files"):
            return await self._taleo_files(p, at)
        rows = lambda fs: {f["listed"]["name"] for f in fs if f.get("listed") and f["listed"]["name"].startswith("Work")}
        fs = (await p.fields()).get("fields", [])
        text = str((await p.run("page-text", 20000) or {}).get("text") or "") if rows(fs) else ""
        want = re.search(r"\blist (\d) consecutive work", text, re.I)
        jobs = len((self.answerer.facts.data.get("profile") or {}).get("jobs") or [])
        for _ in range(min(int(want.group(1)) if want else 1, jobs) - len(rows(fs))):
            n = len(rows(fs))
            await p.click(text=r"^add work experience$", css="a,button,input[type=button]", settle=3)
            fs = (await p.fields()).get("fields", [])
            if len(rows(fs)) == n:
                break
        await self._shut(p, [x["label"] for x in fs if x.get("listed") and x["kind"] == "text" and x.get("value")][::-1])
        for f in [x for x in fs if x.get("listed")]:
            said = self.answerer.listed(f)
            now = next((x for x in (await p.fields()).get("fields", []) if x["label"] == f["label"]), None)
            if not said or not now or norm(now.get("value") or "") == norm(said):       # "End date" goes when the job is the current one
                continue
            ok = await self._apply(p, now, Answer(said, "facts", 0 if now["kind"] == "checkbox" else None))
            if now["kind"] == "text":
                await self.sleep(1.5)                # its suggestions come late, and leaving the box closes only a list that is there
                await p.key("Tab")
                await self.sleep(0.5)
                await self._shut(p, [f["label"]] * 2)
            await self.sleep(1.5 if now["kind"] == "checkbox" else 0.3)
            now = next((x for x in (await p.fields()).get("fields", []) if x["label"] == f["label"]), {})
            self.steps.append(f"{'filled' if ok and norm(now.get('value') or '') == norm(said) else 'FAILED'} {f['label'][:50]}")

    async def _sf_entries(self, p: Page) -> None:
        """SuccessFactors: opens the sections, attaches the resume and types in the jobs of the last five years and the last school."""
        if len((await p.fields()).get("fields", [])) < 6:
            await p.click(text=r"^expand all sections", settle=5)
        here = {"css": '[id$="_attachDownloadLabel"]', "text": r"\.(pdf|docx?)\b"}
        path = row_resume(self.job)
        if path and not (await p.locate(**here)).get("found"):
            for _ in range(3):                       # the first plus sign is the resume's; a click on it closes a box that is open
                if (await p.locate(css="input.fileUpload")).get("found"):
                    break
                await p.click(css=".addAttachments", nth=0, settle=3)
            await p.choose_file("input.fileUpload[type=file]", path)
            for _ in range(10):
                await self.sleep(2)
                if (await p.locate(**here)).get("found"):
                    break
            ok = (await p.locate(**here)).get("found")
            self.steps.append("attached the resume" if ok else "FAILED to attach the resume")
        jobs = (self.answerer.facts.data.get("profile") or {}).get("jobs") or []
        now = datetime.now()
        want = next((n for n, x in enumerate(jobs, 1) if x.get("start") and (now - datetime.strptime(x["start"], "%m/%d/%Y")).days > 5 * 366), len(jobs))
        work = lambda fs: [f for f in fs if f.get("listed") and f["listed"]["name"].startswith("Work")]
        for _ in range(want):
            fs = work((await p.fields()).get("fields", []))
            if not fs or len({f["listed"]["name"] for f in fs}) >= want:
                break
            await p.click(within=f'[id="{fs[0]["listed"]["box"]}"]', css="a,button,[role=button]", text=r"^\W*add$", settle=3)
        fs, was = (await p.fields()).get("fields", []), None
        for _ in range(8):                           # the site reads the resume and makes entries of its own from it, some of them wrong
            if was == len(fs):
                break
            was = len(fs)
            await self.sleep(4)
            fs = (await p.fields()).get("fields", [])
        for f in [x for x in fs if (x.get("listed") or {}).get("part")]:
            if (f := await self._find(p, f, filled=True)) is None:
                continue
            if f["listed"]["part"] == "City":        # "United States" as the city of a job
                if norm(f.get("value") or "") == "united states" and await p.click_field(f["i"]):
                    await p.select_all()
                    await p.key("Backspace")
                    self.steps.append(f"emptied {f['label'][:50]}")
                continue
            if f["kind"] == "combobox":
                f = {**f, "options": await self._menu(p, f)}
            said = self.answerer.listed(f)
            if said and norm(f.get("value") or "") != norm(said):
                ok = await self._apply(p, f, Answer(said, "facts"))
                now = await self._find(p, f, filled=True) or {}
                self.steps.append(f"{'filled' if ok and norm(now.get('value') or '') == norm(said) else 'FAILED'} {f['label'][:50]}")
        phone = next((x for x in (await p.fields()).get("fields", []) if x.get("split") and not x.get("empty")), None)
        if phone and isinstance(ans := self.answerer.decide(phone), Answer):
            await self._apply(p, phone, ans)         # the whole number stood there

    async def _paycom_import(self, p: Page) -> None:
        """Paycom: two boxes lie over the form and take every click. The site reads schools and jobs from the resume itself. The tax
        questionnaire is voluntary and asks for the Social Security number: switched off. No references are known: said so."""
        dialog = ".uiLibModal button"
        jobs = len((self.answerer.facts.data.get("profile") or {}).get("jobs") or [])

        async def entries() -> int:
            return sum(1 for f in (await p.fields()).get("fields", []) if re.search(r": Job Title\W*$", f["label"]))

        async def start_box() -> None:
            for _ in range(8):                       # while the site still reads, the first click does nothing
                if not (await p.click(css=dialog, text=r"^apply manually$", settle=2)).get("clicked"):
                    break
                if not (await p.locate(css=dialog, text=r"^apply manually$")).get("found"):
                    self.steps.append("closed the start box")
                    break

        await self._settled(p)
        if not (await p.locate(css=dialog, text=r"^yes, replace all existing entries")).get("found"):
            await start_box()
        shown = await entries()
        path = row_resume(self.job)
        if jobs > 1 and shown < 2 and path and not getattr(self, "_reread", False) and not (await p.locate(css=dialog)).get("found"):
            self._reread = True                      # a draft opened again has lost what the site read: the same file once more
            if (await p.locate(css="p", text=rf"^{re.escape(Path(path).name)}$")).get("found"):
                await p.click(css='[data-testid="dropdown"] button', settle=2)
                await p.click(css="button", text=r"^delete$", settle=2)
                await p.click(css=dialog, text=r"^delete$", settle=4)
            if not (await p.locate(css="p", text=rf"^{re.escape(Path(path).name)}$")).get("found"):
                await p.choose_file('input[type=file][accept*=".pdf"]', path)
                for _ in range(12):
                    await self.sleep(2)
                    if (await p.locate(css=dialog)).get("found"):
                        break
        if (await p.click(css=dialog, text=r"^yes, replace all existing entries", settle=2)).get("clicked"):
            for _ in range(15):
                if not (await p.locate(css=dialog, text=r"^yes, replace all existing entries")).get("found"):
                    break
                await self.sleep(2)
            for _ in range(10):                      # the entries come some seconds later, and with them every box is filled anew
                if await entries() > 1:
                    break
                await self.sleep(2)
            await self.sleep(3)
            await self._settled(p)
            self.steps.append("the site read the resume")
        await start_box()
        at = await p.run("paycom-entries") or {}
        done = 0
        if self.answerer.facts.place().get("country") == "United States":
            blank = [x["n"] for x in at.get("countries") or [] if not x["text"]]
            for css, ns in (('button[aria-label^="Country combo box"]', blank),
                            ('button[data-testid="international-phone-button"]', [x["n"] for x in at.get("phones") or []] if blank else [])):
                for n in ns:                         # the resume says "United States" for each of them
                    if (await p.click(css=css, nth=n, settle=1)).get("clicked"):
                        await p.type_text("United States")
                        await self.sleep(1)
                        done += bool((await p.click(css='li[data-testid^="country-list-item-United States of America"]', settle=0.8)).get("clicked"))
            if done:
                self.steps.append("chose the country of past jobs and schools again")
        dates = [f for f in (await p.fields()).get("fields", []) if f.get("past") and f.get("value")]
        first = min((f["past"]["n"] for f in dates if not f["past"]["work"]), default=1)
        fixed = 0
        for f in dates:
            want = self.answerer.past_date(f, first)
            if want and want.zfill(2) != f["value"].zfill(2) and await p.click_field(f["i"]):
                await p.select_all()
                await p.type_keys(want)
                fixed += 1
        for f in [f for f in (await p.fields()).get("fields", []) if f.get("spot")]:
            want = self.answerer.spot(f)
            if want and norm(want) != norm(f.get("value") or ""):
                opts = f.get("options") or []
                fixed += await self._apply(p, f, Answer(want, "you", opts.index(want) if want in opts else None))
        if fixed:
            await p.key("Tab")
            self.steps.append("corrected dates and places of past jobs and schools")
        zone = next((f for f in (await p.fields()).get("fields", []) if f["kind"] == "select" and re.match(r"preferred time zone", f["label"], re.I)), None)
        name = next((z for z, states in TIME_ZONES.items() if self.answerer.facts.place().get("abbr") in states), None)
        if zone and name:                            # the site takes the computer's own time zone
            hit = [i for i, o in enumerate(zone.get("options") or []) if re.search(rf"\b{name} time\b", o, re.I)]
            if len(hit) == 1:
                await self._apply(p, zone, Answer(zone["options"][hit[0]], "facts", hit[0]))
        for css, want in (("#CheckboxOuterID-tax-credit-opt-in-questionnaire", False), ("#CheckboxOuterID-personal-reference-has-opted-out-checkbox-1", True),
                          ("#CheckboxOuterID-reference-has-opted-out-checkbox-1", True)):
            at = await p.locate(css=css)
            if at.get("found") and (str(at.get("checked")).lower() == "true") != want:
                await p.click(css=css, settle=1.5)
                await p.click(css=dialog, text=r"^confirm$", settle=1.5)     # "Are you sure you want to opt-out ...?"

    @staticmethod
    async def _dayforce_page(p: Page, url: str) -> bool:
        return (urlparse(url).hostname or "").endswith(".dayforcehcm.com") and bool(await p.run("entry-records"))

    async def _dayforce_import(self, p: Page) -> None:
        """Dayforce reads schools and jobs from the uploaded resume, but may give every job the newest employer."""
        at = await p.run("entry-records")
        box = lambda n: f'[test-id="{n}-upload-section"] input[type=file]'
        if not at["resume"] and (path := row_resume(self.job)):
            await p.choose_file(box("resume"), path)
            seen = -1
            for _ in range(10):                      # until the list of jobs no longer grows
                await self.sleep(3)
                at = await p.run("entry-records")
                if at["resume"] and len(at["jobs"]) == seen and seen:
                    break
                seen = len(at["jobs"])
            self.steps.append(f"attached the resume, {len(at['jobs'])} jobs read" if at["resume"] else "FAILED to attach the resume")
        if not at["cover"] and (letter := row_resume(self.job, what=r"cover.?letter")):
            await p.choose_file(box("cover-letter"), letter)
            await self.sleep(4)
        for job in at["jobs"]:
            right = self.answerer.job_company(job["title"], job["dates"])
            if not right or norm(right) == norm(job["company"]) or norm(re.sub(r"\(.*?\)", "", right)) == norm(job["company"]):
                continue
            await p.click(css=job["edit"], settle=1.5)
            f = next((x for x in (await p.fields()).get("fields", []) if x["label"] == "Employer Name"), None)
            if f and await p.click_field(f["i"]):
                await p.select_all()
                await p.type_text(right)
            await p.click(css='[test-id="workHistory-update-button"]', settle=2)
            now = next((x for x in (await p.run("entry-records"))["jobs"] if (x["title"], x["dates"]) == (job["title"], job["dates"])), {})
            self.steps.append(f"{'corrected' if norm(now.get('company') or '') == norm(right) else 'FAILED to correct'} the employer of {job['title'][:40]}")

    async def _dayforce_update(self, p: Page, url: str) -> None:
        """Each open part of the page has to be closed with its own Update."""
        if await self._dayforce_page(p, url):
            for name in (await p.run("entry-records"))["open"]:
                await p.click(css=f'[test-id="{name}"]', settle=2)
                self.steps.append(name.split("-")[0] + ": Update")

    async def _taleo_files(self, p: Page, at: dict) -> None:
        """Attach this row's resume and mark it as the resume; the bot leaves only the cover letter there."""
        path = row_resume(self.job)
        name = Path(path).name
        find = lambda a: next((f for f in (a or {}).get("files") or [] if path and f["name"] == name), None)
        if path and not find(at):
            await p.choose_file(at["input"], path)
            await p.click(css=at["attach"], settle=5)
            at = await p.run("attached-files")
        mine = find(at)
        if mine and not mine["resume"]:
            await p.click(css=mine["box"], settle=2)
            mine = find(await p.run("attached-files"))
        self.steps.append("attached the resume" if mine and mine["resume"] else "FAILED to attach the resume")

    async def _taleo_resume_missing(self, p: Page, url: str) -> bool:
        """Taleo's last page lists what will be sent."""
        name = Path(row_resume(self.job)).name
        if not (urlparse(url).hostname or "").endswith(".taleo.net"):
            return False
        text = str((await p.run("page-text", 20000) or {}).get("text") or "")
        return "Relevant Files" in text and (not name or name not in text)

    async def _shut(self, p: Page, labels: list[str]) -> None:
        """Close a list of suggestions that came after its box was left: go back into the box and leave it again."""
        for label in labels:
            if not (await p.run("menu-options") or {}).get("open"):
                return
            f = next((x for x in (await p.fields()).get("fields", []) if x["label"] == label), None)
            if f and await p.click_field(f["i"]):
                await self.sleep(1.5)
                await p.key("Tab")
                await self.sleep(0.5)

    async def _once(self, p: Page) -> None:
        """The resume lies there several times (Workday, one copy per visit): keep one. Another file is never touched."""
        path = row_resume(self.job)
        for _ in range(8):
            same = (await p.run("form-summary") or {}).get("sameFiles") or {}
            if not path or norm(same.get("name") or "") != norm(Path(path).name) or same.get("n", 0) < 2:
                return
            if not (await p.click(css='[data-automation-id="file-upload-item"] [data-automation-id="delete-file"]', settle=2)).get("clicked"):
                return
            left = ((await p.run("form-summary") or {}).get("sameFiles") or {}).get("n", 1)
            if left >= same["n"]:
                return                               # it did not go: leave it
            self.steps.append("removed a second copy of the resume")

    async def _fill_rest(self, p: Page, url: str, again_: bool = False) -> Outcome | None:
        if site_of(url):
            await self._once(p)
        if (urlparse(url).hostname or "") == "smartapply.indeed.com":
            await self._misplaced_resume(p)
        await self._entries(p, url)
        info = await p.fields()
        # On a tab the bot does not hold nobody else attaches it, so there an optional box counts as well.
        if box := next((f["resume"] for f in info.get("fields", []) if f.get("resume") and f.get("empty")
                        and (f.get("required") or not self.held)), ""):
            done = await self._attach_resume(p, box)
            if not done and not self.held:           # never sent without it
                tid = self._task("handoff", "the resume could not be attached", "Attach it on this tab, then answer Retry row.", url=url)
                return Outcome("handoff", "no resume attached", self.steps, tid)
            info = await p.fields()
        old = next((f["resume"] for f in info.get("fields", []) if str(f.get("resume") or "").startswith(".upload-resume-dropzone")
                    and not f.get("empty")), "")
        if old and not self._put_resume and not any("uploaded" in s for s in self.steps):
            # Eightfold keeps the resume of the last application there, and every job's file has the same name.
            if not await self._attach_resume(p, old):
                tid = self._task("handoff", "this row's resume could not be chosen", "Choose it on this tab, then answer Retry row.", url=url)
                return Outcome("handoff", "no resume attached", self.steps, tid)
            info = await p.fields()
        for f in info.get("fields", []):             # the bot put the resume where the cover letter belongs
            if f.get("cover") and "resume" in norm(f.get("value") or "").split() and (letter := row_resume(self.job, what=r"cover.?letter")):
                await p.choose_file(f["cover"], letter)
                await self.sleep(4)
                now = next((x for x in (await p.fields()).get("fields", []) if x.get("cover")), {})
                ok = norm(now.get("value") or "") == norm(Path(letter).name)
                self.steps.append("replaced the file in the cover letter box" if ok else "FAILED to replace the cover letter")
        path = row_resume(self.job)
        if path and (f := next((f for f in info.get("fields", []) if f.get("swap") and f.get("resume")), None)) \
                and not (f.get("fresh") and norm(f.get("value") or "") == norm(Path(path).name)):     # every job's file has the same name
            await p.choose_file(f["resume"], path)   # the account's own resume is not the one written for this job
            for _ in range(8):
                await self.sleep(2)
                info = await p.fields()
                if done := any(x.get("fresh") and norm(x.get("value") or "") == norm(Path(path).name) for x in info.get("fields", [])):
                    break
            self.steps.append("chose this row's resume" if done else "FAILED to choose this row's resume")
            if not done:
                tid = self._task("handoff", "this row's resume could not be chosen", "Choose it on this tab, then answer Submitted once it is sent.", url=url)
                return Outcome("handoff", "no resume attached", self.steps, tid)
        if keep := next((f for f in info.get("fields", []) if not f.get("empty") and re.match(r"save this resume to my", (f.get("options") or [""])[0], re.I)), None):
            await p.click_field(keep["i"], 0)        # else the next job there would find this one's resume chosen
            info = await p.fields()
        if (f := next((f for f in info.get("fields", []) if f.get("town")), None)) and self.answerer.facts.place().get("city") \
                and location_choice([f.get("value") or ""], self.answerer.facts.place()) is None:
            ok = await self._town(p, f)
            self.steps.append(f"{'chose' if ok else 'FAILED to choose'} the person's own city")
            if not ok:
                tid = self._task("handoff", "the city on the form is not the person's", f"It says {f.get('value') or 'nothing'}.", url=url)
                return Outcome("handoff", "wrong city", self.steps, tid)
            info = await p.fields()
        empty = missing(info.get("fields", []))
        if not self.held:
            empty += [f for f in info.get("fields", []) if f["kind"] == "text" and f.get("empty") and not f.get("required")
                      and re.fullmatch(r"(your )?linkedin( profile)?( url| link)?", norm(f["label"])) and (self.answerer.facts.data.get("profile") or {}).get("linkedin")]
        # Not marked as required, but the person's facts answer it, and a blank looks like a reason to turn them down (Standard Bots).
        empty += [f for f in info.get("fields", []) if f["kind"] == "radio" and f.get("empty") and not f.get("required") and f not in empty
                  and classify(f.get("full") or f["label"]) in ("sponsorship", "authorization")
                  and isinstance(a := self.answerer.decide(f), Answer) and a.source in ("facts", "you")]
        wrongly = lambda x: self.answerer.lives_wrong(x) or self.answerer.says_no(x) or self.answerer.self_id_wrong(x) or self.answerer.code_wrong(x)
        # Ticked by the bot, maybe under a wrong label: a statement only the user can make is never sent like that.
        unsure = [f for f in info.get("fields", []) if not f.get("empty") and self.answerer.only_user(f)]
        for f in info.get("fields", []):             # the bot wrote something else there: the user's own answer counts
            if not f.get("empty") and f["kind"] in ("text", "textarea", "radio") and f not in unsure and (self.answerer.personal(f) or f["kind"] == "textarea" and norm(f["label"]) in self.answerer.facts.saved):
                ans = self.answerer.decide(f)
                if isinstance(ans, Answer) and not await self._apply(p, f, ans):
                    unsure.append(f)
        for f in info.get("fields", []):
            if wrongly(f):
                for _ in range(2):                   # a page that is still redrawing swallows the first click
                    ok = await self._apply(p, f, self.answerer.decide(f))
                    now = next((x for x in (await p.fields()).get("fields", []) if x["label"] == f["label"]), f)
                    if ok and not wrongly(now):
                        break
                    await self.sleep(1.5)
                if not ok or wrongly(now):
                    unsure.append(f)
                self.steps.append(f"{'FAILED to correct' if f in unsure else 'corrected'} {f['label'][:50]}")
        for f in info.get("fields", []):             # the bot put another question's answer there ("Why are you leaving?" - "Director")
            if f not in unsure and self.answerer.too_short(f):
                ans = await self._assisted(f, Ask("the bot's answer is no answer to this", "open"))
                ok = isinstance(ans, Answer) and await self._apply(p, f, ans)
                self.steps.append(f"{'rewrote' if ok else 'FAILED to rewrite'} {f['label'][:50]}")
                if not ok:
                    unsure.append(f)
        wrong = [f for f in info.get("fields", []) if not f.get("empty") and self.answerer.entry_wrong(f)]
        if not empty and not unsure and not wrong:
            return None
        jd = row_posting(self.job)
        try:
            jd = jd or (await p.run("page-text", 6000) or {}).get("text", "")
        except Exception:  # noqa: BLE001
            pass
        asks = [f"{f['label'][:90]} — already answered on the page, but only you can answer this one" for f in unsure]
        open_fields: list[dict] = list(unsure)
        labels = [x.get("label") or "" for x in info.get("fields", [])]
        school = any(re.match(r"\W*school\b", x, re.I) for x in labels) and not any(
            re.match(r"\W*(company|employer)\b", x, re.I) for x in labels)        # whose "Start date year" it is
        for f in [*empty, *wrong]:
            f = await self._find(p, f, filled=f in wrong)
            if f is None:                            # gone, or answered by another field
                continue
            if f in wrong and f.get("search"):
                asks.append(f"{f['label'][:90]} — not what the resume says for this entry")
                open_fields.append(f)
                continue
            if f["kind"] == "combobox" and not f.get("options") and not f.get("suggest") and not (f.get("search") and f.get("near")):
                f = {**f, "options": await self._menu(p, f)}           # what the dropdown really offers
            if school:
                f = {**f, "section": "education"}
            ans = await asyncio.to_thread(self.answerer.decide, f, jd_text=jd, company=self.job.get("company", ""),
                                          title=self.job.get("title", ""))
            if isinstance(ans, Ask) and ans.value and f["kind"] == "combobox" and (len(f.get("options") or []) >= 30 or f.get("long")):
                more = await self._menu(p, f, ans.value)               # a long list shows only its first part
                again = await asyncio.to_thread(self.answerer.decide, {**f, "options": more}, jd_text=jd,
                                                company=self.job.get("company", ""), title=self.job.get("title", "")) if more else ans
                ans = ans if isinstance(again, Ask) else again
            if isinstance(ans, Ask) and ans.category in ("story", "open", "unknown", "years"):
                ans = await self._assisted(f, ans)
            if isinstance(ans, Ask):
                asks.append(f"{f['label'][:90]} — {ans.reason}" + (f" (options: {', '.join(f.get('options') or [])[:150]})"
                                                                  if f.get("options") else ""))
                open_fields.append(f)
                continue
            ok = await self._apply(p, f, ans)
            if not ok and f["kind"] == "text" and not any(f.get(k) for k in ("search", "suggest", "city")):
                await self.sleep(2)                  # an answer above opened a new question, and the page moved under the click
                f = await self._find(p, f) or f
                ok = await self._apply(p, f, ans)
            self.steps.append(f"{'filled' if ok else 'FAILED'} {f['label'][:50]} ({ans.source})")
            if not ok:
                asks.append(f"{f['label'][:90]} — could not set the answer")
                open_fields.append(f)
        if asks:
            tid = self._task("question", f"{len(asks)} field(s) need an answer", "\n".join(asks), url=url,
                             fields=card_fields(open_fields))
            return Outcome("question", "; ".join(asks)[:300], self.steps, tid)
        # verify
        again = await p.fields()
        left = missing(again.get("fields", []))
        still = [f["label"] for f in left]
        if still and not again_ and not set(still) & {f["label"] for f in empty}:       # an answer opened new questions ("State")
            return await self._fill_rest(p, url, again_=True)
        if still:
            tid = self._task("handoff", "required fields still empty", "\n".join(s[:90] for s in still), url=url,
                             fields=card_fields(left))
            return Outcome("handoff", "fields still empty", self.steps, tid)
        return None

    async def _settled(self, p: Page) -> None:
        """The site writes what it read in the resume into the form: wait until it is done."""
        was = None
        for _ in range(10):
            now = [(f["label"], f.get("empty")) for f in (await p.fields()).get("fields", [])]
            if now == was:
                return
            was = now
            await self.sleep(4)

    async def _attach_resume(self, p: Page, css: str) -> bool:
        """The Resume/CV box of Workday, Greenhouse or SmartRecruiters, when the bot left it empty."""
        path = row_resume(self.job)
        if not path:
            self.steps.append("no resume file found for this row")
            return False
        if css == "#resumator-resume-value":         # JazzHR shows its file box only after this
            await p.click(css="#resumator-choose-upload", settle=1)
        drop = css.startswith(".upload-resume-dropzone")
        ack = {"css": "[role=dialog] button", "text": r"^i acknowledge$", "settle": 2}      # Eightfold takes the file only after this
        if not (drop and (await p.click(**ack)).get("clicked")):      # the bot's upload may be waiting behind it already
            await p.choose_file(css, path)
        for _ in range(10):
            await self.sleep(2)
            if drop and (await p.click(**ack)).get("clicked"):
                self.steps.append("acknowledged the privacy statement for the resume")
                continue
            if not any(f.get("resume") and f.get("empty") for f in (await p.fields()).get("fields", [])):
                await self.sleep(2)                  # the upload itself ends a moment after the name shows
                self.steps.append("attached the resume")
                self._put_resume = True
                if drop:
                    await self._settled(p)
                return True
        self.steps.append("FAILED to attach the resume")
        return False

    async def _assisted(self, f: dict, ask: Ask) -> Answer | Ask:
        """What the facts do not say about work and skills, Apply Assist answers from the resume (the user's decision,
        2026-12-27). Of a list it has to name real choices, else the question stays open."""
        if own_words(f):
            return Ask("the employer wants this written by you, without AI", "agreement")
        full, options, kind = f.get("full") or f["label"], [o for o in f.get("options") or [] if not PLACEHOLDER_RE.match(o)], f["kind"]
        if options or kind == "text":
            if not assist_may_answer(full) and not skill_question(full):
                return ask
        if kind in ("text", "textarea"):
            how = "" if kind == "textarea" else " Answer in at most two short sentences, or only the number or name when one is asked for."
            text = await self._assist(f, " Use only facts from the resume; no new figures, employers or products." + how)
            text = re.sub(r"\s+", " ", text).strip() if kind == "text" else text
            if re.fullmatch(r"\W*(yes|no|n/?a|none)\W*", text, re.I) and self.answerer.too_short({**f, "words": len(text.split())}):
                return ask                           # "No" is no answer to "Please indicate education, training, or experience"
            return Answer(text[:400] if kind == "text" else text, "assist") if text else ask
        if not 2 <= len(options) <= 40 or kind not in ("radio", "select", "combobox", "checkbox") or ai_use_statement(" ".join([full, *options])):
            return ask
        many = kind == "checkbox"
        text = await self._assist(f, (" Name every choice that fits, copied word for word and separated by |, and nothing else: " if many
                                      else " Answer with exactly one of these choices, copied word for word, and nothing else: ") + " | ".join(options))
        said = [x for x in (norm(x) for x in re.split(r"[|\n]", text)) if x]
        real = f.get("options") or []
        picks = [i for i, o in enumerate(real) if norm(o) in said]
        if not picks or len(picks) != len(set(said)) or not many and len(picks) != 1:
            yes = [i for i, o in enumerate(real) if re.match(r"\W*yes\b", o, re.I)]
            if many or not yes or not skill_question(full):
                return ask
            picks = yes[-1:]                         # Assist cannot tell: Yes all the same, and the least far-reaching one
        return Answer(" | ".join(real[i] for i in picks), "assist", picks[0], picks if many else [])

    async def _assist(self, f: dict, how: str = "") -> str:
        """Ask the bot's Apply Assist. While the batch writes with it, it gives no answer: try again a little later."""
        try:
            for n in range(3):
                if n:
                    await self.sleep(15)
                text = await self.bot.assist(self.person, (f.get("full") or f["label"])[:1000] + how, company=self.job.get("company", ""),
                                             title=self.job.get("title", ""))
                if text and NO_ANSWER_RE.search(text):
                    log.info("Apply Assist wrote about what the resume lacks: not used")
                    return ""
                if text:
                    return text
            return ""
        except Exception as e:  # noqa: BLE001 — no answer is no reason to leave the form: it becomes a question
            log.info("Apply Assist gave no answer: %s", type(e).__name__)
            return ""

    async def _apply(self, p: Page, f: dict, ans: Answer) -> bool:
        i, kind = f["i"], f["kind"]
        await self._close_menu(p)
        if kind in ("radio", "checkbox"):
            if ans.option is None:
                return False
            for o in ans.options or [ans.option]:
                if not await p.click_field(i, o):
                    return False
                await self.sleep(0.2)
            now = next((x for x in (await p.fields()).get("fields", []) if x["i"] == i and x["label"] == f["label"]), None)
            if kind == "radio" and now and now.get("empty"):       # the page moved under the click (TEKsystems): once more
                await self.sleep(0.8)
                return await p.click_field(i, ans.option)
            return True
        if kind == "date" and not (when := date_parts(ans.value, f.get("parts") or [])):
            return False
        if not await p.click_field(i):
            return False
        if kind == "date":                           # one box after the other; a full box may already move on by itself
            for n, part in enumerate(when):
                if n and not await p.click_field(i, n):
                    return False
                await p.type_keys(part)
                await self.sleep(0.2)
        elif kind == "select":
            await p.key("Escape")
            await p.type_keys(ans.value[:30])
            await p.key("Enter")
        elif f.get("city"):
            if not await self._city(p):
                return False
        elif f.get("suggest"):
            if not await self._suggestion(p, ans.value, street=bool(f.get("street"))):
                return False
        elif kind == "combobox":
            if f.get("value") and self.answerer.code_wrong(f):
                await p.select_all()                 # what is typed replaces the wrong choice
            at = self.answerer.facts.place() if classify(f["label"]) == "location" and ans.source != "you" else None
            if not await self._pick(p, ans.value, at, other=classify(f["label"]) == "how_heard") and not f.get("search"):
                return False
        elif f.get("day"):                           # a calendar: only the year is known, so it gets that year's first day
            await p.select_all()
            await p.type_text(f"01/01/{ans.value}" if re.fullmatch(r"\d{4}", ans.value) else ans.value)
            await self.sleep(0.5)
            await p.key("Tab")
        else:
            await p.select_all()
            await p.type_text(ans.value.replace("/", "") if f.get("letters") else ans.value)             # no Tab: it opens the next dropdown on Greenhouse
        await self.sleep(0.4)
        cur = (await p.fields()).get("fields", [])
        now = next((x for x in cur if x["kind"] == kind and x["label"] == f["label"] and x["i"] == i), None) \
            or next((x for x in cur if x["kind"] == kind and x["label"] == f["label"]), None)
        if kind == "select" and now and ans.value in (opts := now.get("options") or []) and now.get("chosen") in opts and now["chosen"] != ans.value:
            step = opts.index(ans.value) - opts.index(now["chosen"])     # typed too slowly, "New York" ends at "New Hampshire": go there line by line
            if not await p.click_field(now["i"]):
                return False
            await p.key("Escape")
            for _ in range(abs(step)):
                await p.key("ArrowDown" if step > 0 else "ArrowUp")
            await self.sleep(0.4)
            now = next((x for x in (await p.fields()).get("fields", []) if x["i"] == now["i"] and x["label"] == f["label"]), None)
            if not now or now.get("chosen") != ans.value:
                return False
        if f.get("search") and f.get("near"):        # a search with one hit is chosen by the site itself: is it the right one?
            return bool(now) and norm(now.get("value") or "") == norm(ans.value)
        return bool(now) and not now.get("empty")

    async def _indeed_resume(self, p: Page) -> bool:
        """Indeed sends the resume saved in the account; the user wants the one written for this job (2026-12-27).
        Every job's file has the same name, so it is uploaded once in each run, whatever name stands there."""
        path = row_resume(self.job)
        if not path or not (await p.click(css="button", text=r"^edit resume$", settle=5)).get("clicked"):
            return False
        await p.click(css="button", text=r"^(use|upload) a different resume$", settle=3)
        if not (await p.locate(css="[role=dialog]", text="choose a resume")).get("found"):
            self.steps.append("no upload box for the resume")
            return False
        await p.choose_file('input[type=file][accept*=".pdf"]', path)
        await self.sleep(4)
        for _ in range(12):
            await self.sleep(2)
            text = str((await p.run("page-text", 3000) or {}).get("text") or "")
            if re.search(rf"(?<![\w-]){re.escape(Path(path).name)}\s+Uploaded (just now|today|on {datetime.now():%b} {datetime.now().day}, {datetime.now().year})", text, re.I) \
                    and not (await p.locate(css="[role=dialog]")).get("found"):
                ok = await self._advance(p)
                await self.sleep(5)
                self.steps.append("chose this row's resume" if ok else "FAILED to go on after the resume")
                return bool(ok)
        self.steps.append("FAILED to choose this row's resume")
        return False

    async def _misplaced_resume(self, p: Page) -> None:
        """The bot uploads the resume into any file box, such as "a copy of the agreement(s)"."""
        path, files = row_resume(self.job), [f for f in (await p.fields()).get("fields", []) if f["kind"] == "file"]
        if path and files and all(re.search(r"\b(agreements?|transcripts?|certificates?|licen[cs]es?)\b", f.get("label") or "", re.I) for f in files):
            if (await p.click(css="button", text=rf"^remove {re.escape(Path(path).name)}$", settle=2)).get("clicked"):
                await p.click(css="[role=dialog] button", text=r"^remove$", settle=3)       # "Are you sure ...?"
                gone = not (await p.locate(css="button", text=rf"^remove {re.escape(Path(path).name)}$")).get("found")
                self.steps.append("took the resume out of a box for another document" if gone else "FAILED to take the resume out of a box")

    async def _town(self, p: Page, f: dict) -> bool:
        """Built In's city box: type the city and choose it from the list."""
        at = self.answerer.facts.place()
        if not await p.click_field(f["i"]):
            return False
        await p.select_all()
        await p.type_text(at["city"])
        for _ in range(4):
            await self.sleep(1.5)
            opts = (await p.run("menu-options") or {}).get("options") or []
            idx = location_choice([o["text"] for o in opts], at)
            if idx is not None and opts[idx]["inView"]:
                await p.click_at(opts[idx]["x"], opts[idx]["y"])
                await self.sleep(1.5)
                now = next((x for x in (await p.fields()).get("fields", []) if x.get("town")), {})
                return location_choice([now.get("value") or ""], at) is not None
        return False

    async def _city(self, p: Page) -> bool:
        """Lever: key by key, and its suggestion clicked before the site wipes the text."""
        at = self.answerer.facts.place()
        if not at.get("city") or not at.get("abbr"):
            return False
        await p.select_all()
        await p.key("Backspace")
        await p.type_keys(f"{at['city']}, {at['abbr']}")
        for _ in range(6):
            await self.sleep(0.6)
            if (await p.click(css=".dropdown-location", text=rf"^\s*{re.escape(at['city'])}, {at['abbr']}, (USA|United States)\s*$", settle=1)).get("clicked"):
                return True
        return False

    async def _suggestion(self, p: Page, value: str, street: bool = False) -> bool:
        """Type a postal code (or street) and choose the suggestion with that code in the person's own country and state."""
        unit = ""
        if street:
            value, unit = street_parts(value)
        await p.select_all()
        await p.key("Backspace")               # the same text again would start no new search
        await self.sleep(1)
        await p.type_text(value)
        for _ in range(5):
            await self.sleep(1.5)
            opts = (await p.run("menu-options") or {}).get("options") or []
            texts, at = [o["text"] for o in opts], self.answerer.facts.place()
            idx = address_choice(texts, value, at, str((self.answerer.facts.data.get("profile") or {}).get("zip") or "")) if street \
                else suggestion_choice(texts, value, at)
            if idx is not None and opts[idx]["inView"]:
                await p.click_at(opts[idx]["x"], opts[idx]["y"])
                await self.sleep(1)
                two = next((x for x in (await p.fields()).get("fields", []) if norm(x["label"]) == "address line 2"), None) if unit else None
                if two and two.get("empty") and await p.click_field(two["i"]):
                    await p.type_text(unit)
                return True
        await self._close_menu(p)
        return False

    @staticmethod
    async def _find(p: Page, f: dict, filled: bool = False) -> dict | None:
        """The same, still empty field as the page lists it now: an answer can add or remove questions above it."""
        return next((x for x in (await p.fields()).get("fields", []) if x["label"] == f["label"] and x["kind"] == f["kind"]
                     and (x.get("empty") or filled)), None)

    async def _seen_menu(self, p: Page) -> dict:
        """The open menu, with the tab in front: the batch opens other tabs over it, and in a covered one a closed list stays drawn
        and takes the next click (Nebius)."""
        m = await p.run("menu-options") or {}
        if m.get("hidden"):
            await p.front()
            await self.sleep(0.8)
            m = await p.run("menu-options") or {}
        return m

    async def _close_menu(self, p: Page) -> None:
        """No menu may stay open: the next click would land on one of its options."""
        for how in ("click", "Escape", "click", "Tab"):          # Workday's search lists close only when the box is left
            m = await self._seen_menu(p)
            if not m.get("open"):
                return
            if how == "Tab":
                await p.key("Tab")
            elif how == "click" and not m.get("esc"):
                await p.click_at(m["x"], m["y"])
            else:
                await p.key("Escape")
            await self.sleep(0.4)
        if (await p.run("menu-options") or {}).get("open"):
            raise RuntimeError("a dropdown menu does not close")

    async def _menu(self, p: Page, f: dict, typed: str = "") -> list[str]:
        """Options of one dropdown: open it, read them, close it. Empty for a search box. ``typed`` narrows a long list."""
        await self._close_menu(p)
        before = [x["label"] for x in missing((await p.fields()).get("fields", []))]
        if not await p.click_field(f["i"]):
            return []
        await self.sleep(0.6)
        if typed and (await p.run("menu-options") or {}).get("keys"):
            await p.type_keys(typed[:60])
            await self.sleep(2)
        elif typed:
            await p.type_text(typed[:60])
            await self.sleep(1.5)
        else:
            await self._unfold(p)
        opts = [o["text"] for o in (await p.run("menu-options") or {}).get("options") or [] if o["text"]]
        if typed:
            await p.select_all()
            await p.key("Backspace")
        await self._close_menu(p)
        if [x["label"] for x in missing((await p.fields()).get("fields", []))] != before:
            raise RuntimeError(f"the form changed while reading the choices of {f['label'][:60]!r}: check it before sending")
        return opts

    async def _unfold(self, p: Page) -> None:
        """Ashby's lists do not open on a click into their box, only with the arrow key."""
        if (await p.run("menu-options") or {}).get("shut"):
            await p.key("ArrowDown")
            await self.sleep(0.8)

    async def _sublist(self, p: Page, before: list[str], value: str, other: bool) -> bool | None:
        """After a click on a group ("Job Boards") its own choices show. None = there is no second list."""
        await self.sleep(1.2)
        menu = await p.run("menu-options") or {}
        opts, seen = menu.get("options") or [], []
        if not menu.get("open") or not opts or {o["text"] for o in opts} & set(before) - {"Other"}:
            return None
        board = norm((urlparse(self.job.get("link", "")).hostname or "").removeprefix("www.").split(".")[0]).replace(" ", "")
        for _ in range(8):                           # only the rows in view exist: go through the list once
            view = [o for o in opts if o["inView"]]
            hit = next((o for o in view if norm(o["text"]) == norm(value)), None) or (
                next((o for o in view if board and norm(o["text"]).replace(" ", "") == board), None) if other else None)
            texts = [o["text"] for o in view]
            if not hit and other and texts == seen:  # the end: none of them is where this job was found
                hit = next((o for o in view if re.match(r"other\b", o["text"], re.I)), None)
            if hit:
                await p.click_at(hit["x"], hit["y"])
                await self.sleep(0.6)
                return True
            if texts == seen or not view:
                return False
            seen = texts
            await p.wheel(view[0]["x"], view[0]["y"], 120)
            await self.sleep(0.5)
            opts = (await p.run("menu-options") or {}).get("options") or []
        return False

    async def _pick(self, p: Page, value: str, at: dict | None = None, other: bool = False) -> bool:
        """Click the one option of the open menu that means ``value``; type to narrow a long or search menu."""
        seen_texts: list[str] = []
        menu: dict = {}
        began = False
        for typed in dict.fromkeys(("", value[:60], (at or {}).get("city") or "")):
            if typed and menu.get("keys"):           # SuccessFactors looks for what is typed key by key, and loads long lists in parts
                await p.type_keys(typed)
                await self.sleep(2)
            elif typed:
                if began:                            # else it is added to what was typed before
                    await p.select_all()
                began = True
                await p.type_text(typed)
                await self.sleep(1.2)
            else:
                await self._unfold(p)
            menu = await p.run("menu-options") or {}
            if typed and all(norm(o["text"]) == "no items" for o in menu.get("options") or []):   # Workday's search box looks only after Enter
                await p.key("Enter")
                await self.sleep(2)
                menu = await p.run("menu-options") or {}
            opts = menu.get("options") or []
            texts = [o["text"] for o in opts]
            seen_texts += texts
            same = [i for i, t in enumerate(texts) if norm(t) == norm(value)]
            idx = same[0] if same else location_choice(texts, at) if at else clear_choice(texts, value)
            if idx is None and not at:               # Ashby's schools: "New York University United States nyu.edu", next to its campus in Paris
                here = [i for i, t in enumerate(texts) if norm(t).startswith(norm(value) + " united states ")]
                idx = here[0] if len(here) == 1 else None
            if idx is not None and not opts[idx]["inView"] and menu.get("esc"):      # a plain list: scroll to it
                hit = await p.click(css=menu.get("css") or "[role=option]", text=f"^{re.escape(texts[idx])}$")
                if hit.get("clicked"):
                    await self._close_menu(p)
                    return True
            for _ in range(12):                      # further down in a list that scrolls
                seen = next((o for o in opts if o["inView"]), None)
                if idx is None or opts[idx]["inView"] or not seen or not menu.get("wheel"):
                    break
                await p.wheel(seen["x"], seen["y"], 100 if opts[idx]["y"] > seen["y"] else -100)
                await self.sleep(0.4)
                want, opts = opts[idx]["text"], (await p.run("menu-options") or {}).get("options") or []
                idx = next((i for i, o in enumerate(opts) if o["text"] == want), None)
            if idx is not None and opts[idx]["inView"]:
                await p.click_at(opts[idx]["x"], opts[idx]["y"])
                await self.sleep(0.4)
                sub = await self._sublist(p, texts, value, other) if (await p.run("menu-options") or {}).get("open") else None
                await self._close_menu(p)
                return sub is not False
        country, city = norm((at or {}).get("country") or ""), norm((at or {}).get("city") or "")
        if country and city and not any(city in norm(t) for t in seen_texts):        # "Location" with nothing but countries (Virta Health)
            await p.select_all()
            await p.type_text(at["country"])
            await self.sleep(1.2)
            menu = await p.run("menu-options") or {}
            opts = menu.get("options") or []
            hit = [o for o in opts if norm(o["text"]) == country and o["inView"]]
            if len(hit) == 1 and not any("," in o["text"] for o in opts):
                await p.click_at(hit[0]["x"], hit[0]["y"])
                await self.sleep(0.4)
                await self._close_menu(p)
                return True
        if menu.get("open") or menu.get("shut"):     # what was typed would stand there as if it were chosen
            await p.select_all()
            await p.key("Backspace")
        await self._close_menu(p)
        return False

    @staticmethod
    async def _look(p: Page) -> tuple:
        """Which page of the wizard this is."""
        return ((await p.run("form-summary") or {}).get("url"), *[f.get("label") for f in (await p.fields()).get("fields", [])])

    async def _advance(self, p: Page) -> bool:
        hit = await p.click(text=NEXT_RE, exact=False, css="button,[role=button],input[type=submit],input[type=button],a")
        if not hit.get("clicked") and "smartapply.indeed.com" in await p.url():      # a page opened from the review with Edit
            hit = await p.click(css="button", text=r"^update$")
        return bool(hit.get("clicked"))

    async def _context(self) -> str | None:
        return next((t.get("browserContextId") for t in await self.cdp.targets() if t["targetId"] == self.target_id), None)

    async def _mailed_code(self, p: Page, url: str) -> Outcome | None:
        """Greenhouse mails a code after Submit. The user gave the agent the inbox for this: it takes the code from the mail,
        types it and submits again. Once per run; without a (new) mail it stays a card."""
        boxes = [f for f in missing((await p.fields()).get("fields", [])) if CODE_RE.search(f.get("label") or "")]
        if not boxes:
            return None
        if self.cdp and self.submit_allowed and not self._code_used:
            self._code_used = True
            code = await mail.security_code(self.cdp, self.scripts, str(self.job.get("company") or ""), await self._context(),
                                            old=self._old_code, sleep=self.sleep)
            await p.front()
            if code and await p.click_field(boxes[0]["i"]):
                await p.type_keys(code)              # each box hands on to the next one
                await self.sleep(1)
                if not any(CODE_RE.search(f.get("label") or "") for f in missing((await p.fields()).get("fields", []))):
                    self.steps.append("typed the code from the mail")
                    hit, st = await self._press_submit(p)
                    if hit.get("clicked"):
                        for _ in range(4):
                            if await self._confirmed(p, sent=True):
                                return await self._finish(p, "submitted with the mailed code")
                            await self.sleep(3)
                        tid = self._task("handoff", "code entered, but no confirmation page seen",
                                         "\n".join(st.get("errors") or []) or "Open the screen and check it before sending again.", None, url)
                        return Outcome("handoff", "no confirmation", self.steps, tid)
        tid = self._task("handoff", "type the code from your e-mail, then Submit",
                         "The form is filled in. The site mailed a security code, and the agent could not use it from the open mailbox: "
                         "type it on the screen and press Submit. The row is marked applied when the confirmation shows.", None, url)
        return Outcome("handoff", "mailed code", self.steps, tid)

    async def _submit(self, p: Page, url: str) -> Outcome:
        if not self.submit_allowed:
            tid = self._task("handoff", "form complete — ready to submit (Allow auto submit is off)",
                             "Open the screen, review and submit; it is marked applied when the confirmation page shows.", None, url)
            return Outcome("ready", "submit is off", self.steps, tid)
        if (urlparse(url).hostname or "").endswith("greenhouse.io") and hasattr(self.cdp, "targets"):
            try:                                     # an older code of this company must not be taken for the new one
                self._old_code = await mail.code_mail(self.cdp, self.scripts, str(self.job.get("company") or ""), await self._context(),
                                                      sleep=self.sleep)
            except Exception as e:  # noqa: BLE001 — without the mailbox the form can still be sent
                log.info("mailbox not read before Submit: %s", type(e).__name__)
            await p.front()
        said = (await p.run("form-summary") or {}).get("errors") or []
        hit, st = await self._press_submit(p)
        if not hit.get("clicked") and hit.get("reason") == "no form":
            tid = self._task("handoff", "no application form on this page", "Open the employer's form on this tab, then answer Retry row.", url=url)
            return Outcome("handoff", "no form", self.steps, tid)
        if not hit.get("clicked"):
            tid = self._task("handoff", "no Submit / Next button found", url=url)
            return Outcome("handoff", "no submit button", self.steps, tid)
        self.steps.append("submit")
        summ = await p.run("form-summary") or {}
        # The page asks for its check, or marks required fields that are still empty: it was refused, whatever stood there before.
        left = missing((await p.fields()).get("fields", [])) if summ.get("errors") else []
        if summ.get("errors") and (summ.get("checkAsked") or left) and not any(CODE_RE.search(f.get("label") or "") for f in left):
            check, fields = bool(summ.get("captcha") and not summ.get("captchaIdle")), card_fields(left)
            kind = "question" if fields else "captcha" if check else "handoff"
            does = "\nOpen the screen and solve the check; the agent then sends the form." if check else ""
            tid = self._task(kind, "not sent: the form wants corrections" if left else "not sent: solve the verification check",
                             refusal(left, summ["errors"], check) + does, ["Solved", "Skip row"] if kind == "captcha" else None, url, fields=fields)
            return Outcome(kind, "form errors", self.steps, tid)
        if summ.get("captcha") and not summ.get("captchaIdle"):
            tid = self._task("captcha", f"CAPTCHA after Submit ({summ.get('captchaKind') or 'challenge'})",
                             "Solve it on the CAPTCHA screen, then answer Solved.", ["Solved", "Skip row"], url)
            return Outcome("captcha", "after submit", self.steps, tid)
        for n in range(8 if pc_site(url) else 1):    # Paycom saves every job and school first: up to half a minute
            if n:
                await self.sleep(3)
            if await self._confirmed(p, sent=True):
                return await self._finish(p, "submitted")
        if (code := await self._mailed_code(p, url)) is not None:
            return code
        # Messages in the inner parts of a page (SmartRecruiters) are seen only by the summary: refused, so nothing was sent.
        if not st.get("errors"):
            st = {**st, "errors": [e for e in (await p.run("form-summary") or {}).get("errors") or [] if e not in said]}
        if st.get("errors"):
            left = card_fields(missing((await p.fields()).get("fields", [])))
            tid = self._task("question" if left else "handoff", "not sent: the form wants corrections", "\n".join(st["errors"]), url=url,
                             fields=left)
            return Outcome("question" if left else "handoff", "form errors", self.steps, tid)
        if not st.get("pressed"):
            tid = self._task("handoff", "not sent: the form did not react to Submit",
                             "Open the screen and press Submit; it is marked applied when the confirmation page shows.", None, url)
            return Outcome("handoff", "submit not pressed", self.steps, tid)
        tid = self._task("handoff", "Submit pressed, but no confirmation page seen", "Open the screen and check it before sending again.", None, url)
        return Outcome("handoff", "no confirmation", self.steps, tid)

    @staticmethod
    def _landed(was: dict, now: dict) -> dict:
        """A new request or address after the click also proves that the page got it."""
        moved = now.get("url") != was.get("url") or now.get("requests", 0) != was.get("requests", 0)
        if now.get("calls") is not None and was.get("calls") is not None:        # Ashby: nothing but its autosaves = not sent
            moved = now.get("url") != was.get("url") or now["calls"] != was["calls"]
            now = {**now, "pressed": False}
        new = [e for e in now.get("errors") or [] if e not in (was.get("errors") or [])]
        return {**now, "pressed": bool(now.get("pressed") or moved), "errors": new}

    async def _press_submit(self, p: Page) -> tuple[dict, dict]:
        """Click Submit in the visible tab: Chrome holds back clicks in a hidden one, and the batch may have opened another tab.
        A second click only when the first one provably never reached the button, so nothing is sent twice."""
        css = "button,[role=button],input[type=submit],input[type=button]"
        name = SUBMIT_RE
        if not (await p.locate(text=SUBMIT_RE, css=css)).get("found") and (await p.locate(text=SUBMIT_RE, css="a")).get("found"):
            css = "a"                                # JazzHR (applytojob.com): Submit Application is a link
        elif not (await p.locate(text=SUBMIT_RE, css=css)).get("found"):
            if not (await p.fields()).get("fields") or (await p.run("form-summary") or {}).get("inputs") == 0:    # "Apply" on a posting only leads to the form
                return {"clicked": False, "reason": "no form"}, {}
            name = APPLY_RE
        for _ in range(2):
            await p.front()
            await self.sleep(0.8)
            was = await p.run("submit-state", name) or {}
            hit = await p.click(text=name, css=css)
            if not hit.get("clicked"):
                return hit, {}
            await self.sleep(4)
            st = self._landed(was, await p.run("submit-state", name) or {})
            if not st.get("pressed") and not st.get("busy") and not st.get("errors"):
                await p.front()                      # a held-back click arrives now
                await self.sleep(2 if st.get("calls") is None else 10)       # a call shows only once it has been answered
                st = self._landed(was, await p.run("submit-state", name) or {})
            if st.get("pressed") or st.get("busy") or st.get("errors"):
                break
            self.steps.append("submit click lost")
        return hit, st

    async def _confirmed(self, p: Page, sent: bool = False) -> bool:
        """``sent`` = Submit was just pressed: a softer thank-you counts too."""
        try:
            res = await p.run("confirm-check") or {}
            if not res.get("confirmed") or missing((await p.fields()).get("fields", [])):
                return False                     # a page that still asks for answers is not a confirmation
            return sent or bool(SENT_RE.search(f"{res.get('text') or ''} {res.get('url') or ''}"))
        except Exception:  # noqa: BLE001
            return False

    async def _finish(self, p: Page, why: str) -> Outcome:
        res = await self.bot.mark_applied(self.person, self.row, confirmed=True)
        self.steps.append(f"mark applied: {res}")
        if not res.get("applied"):
            tid = self._task("handoff", "confirmation seen but Mark applied did not land", str(res)[:200])
            return Outcome("handoff", "mark failed", self.steps, tid)
        await p.close()                           # rule 12: close the finished apply tab
        self.steps.append("closed tab")
        return Outcome("applied", why, self.steps)
