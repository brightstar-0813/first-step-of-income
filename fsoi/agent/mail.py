"""Read-only job-mail scan of an enabled person's Outlook tab → ``M<n>`` cards for the user.

Uses ``fsoi/agent/js/outlook-inbox.js`` (scrolls the list, opens nothing, changes nothing).
Two exceptions open one mail each: ``account_link`` (the confirmation of an account the agent is signing in to) and
``security_code`` (the code Greenhouse sends for an application the agent has just filled in; the user's decision, 2026-12-27).
The Junk folder is read as well, in a tab of its own that is closed again: employers' mail lands there too (Netflix, 2026-12-28).
Python never sends, moves, flags or deletes mail: replies stay with the ``mail-check`` skill / the
user. Cards carry the subject and a masked preview only (no addresses, no phone numbers).
"""
from __future__ import annotations

import asyncio
import logging
import math
import re
from urllib.parse import urlparse

from .actuator import Page
from .capture import mask

log = logging.getLogger("fsoi.agent")

OUTLOOK_HOSTS = ("outlook.live.com", "outlook.office.com", "outlook.office365.com", "outlook.cloud.microsoft")
POSITIVE = re.compile(r"interview|schedule|availability|available (for|to)|phone (call|screen)|quick call|next step|"
                      r"would like to (speak|talk|connect|move forward)|your resume|job description|\bjd\b|rate|"
                      r"assessment|coding (test|challenge)|offer", re.I)
NEGATIVE = re.compile(r"unfortunately|not (be )?moving forward|other candidates|position (has been )?filled|"
                      r"regret|no longer (being )?consider|not selected|decided to (pursue|proceed) with", re.I)
NOISE = re.compile(r"newsletter|unsubscribe|job alert|recommended jobs|verify your email|security code|"
                   r"password reset|receipt|webinar", re.I)
PHONE = re.compile(r"\+?\d[\d\s().-]{7,}\d")


def classify(row: dict) -> str:
    text = f"{row.get('subject', '')} {row.get('preview', '')}"
    if NEGATIVE.search(text):
        return "rejection"
    if NOISE.search(text):
        return "noise"
    if POSITIVE.search(text):
        return "positive"
    return "other"


_OWN: set[str] = set()


def outlook_targets(targets: list[dict], context_id: str | None) -> list[str]:
    out = []
    for t in targets:
        u = t.get("url", "")
        if t.get("type") == "page" and any(f"//{h}/mail" in u for h in OUTLOOK_HOSTS):
            if t["targetId"] in _OWN:                # the Junk tab, open for some seconds
                continue
            if context_id is None or t.get("browserContextId") == context_id:
                out.append(t["targetId"])
    return out


async def account_link(cdp, scripts, site: str, context_id: str | None, *, old: str = "", tries: int = 12, sleep=asyncio.sleep) -> str:
    """The confirmation link of a new account on ``site`` from the newest such mail in the inbox; "" = none.
    ``old`` = a link known before: only a newer one counts then."""
    tids = outlook_targets(await cdp.targets(), context_id)
    if not tids:
        return ""
    async with Page(cdp, tids[0], scripts=scripts) as p:
        at = urlparse(await p.url())
        if not at.path.startswith("/mail/inbox") or not (await p.run("account-mail", site) or {}).get("list"):
            await p.goto(f"https://{at.hostname}/mail/inbox")
            await sleep(6)
        for n in range(tries):
            if n:
                await sleep(5)
            row = (await p.run("account-mail", site) or {}).get("row")
            if not row:
                continue
            await p.front()
            row = (await p.run("account-mail", site) or {}).get("row") or row
            await p.click_at(row["x"], row["y"])
            await sleep(3)
            link = str((await p.run("account-mail", site) or {}).get("link") or "")
            if link and link != old:
                return link
    return ""


PAYCOM_SUBJECT = "password setup"     # "<company> Password setup"; a "Password Reset Request" does not count


async def paycom_link(cdp, scripts, key: str, context_id: str | None, *, tries: int = 4, sleep=asyncio.sleep) -> str:
    """The "create a password" link Paycom mailed for this employer's portal (``key``); "" = none. Never logged."""
    tids = outlook_targets(await cdp.targets(), context_id)
    if not tids:
        return ""
    link = ""
    async with Page(cdp, tids[0], scripts=scripts) as p:
        await p.front()
        await _awake(p)                              # else the rows further down stay blank
        at, now = urlparse(await p.url()), await p.run("paycom-mail", key, PAYCOM_SUBJECT) or {}
        if now.get("link"):
            return str(now["link"])                  # that mail is open already
        if not at.path.startswith("/mail/inbox") or not now.get("rows"):         # another folder, or a list that lost its text in the background
            await p.goto(f"https://{at.hostname}/mail/inbox")
            await sleep(6)
        opened: set[str] = set()
        for n in range(tries):
            if n:
                await sleep(5)
            for tab in ("", "other", "focused"):
                if tab and not (await p.click(css="[role=tab]", text=f"^{tab}$", settle=2)).get("clicked"):
                    continue
                for look in range(6):                # down the list, which holds only the mails on screen
                    if look:
                        await p.run("paycom-mail", key, PAYCOM_SUBJECT, "more")
                        await sleep(2.5)
                    row = next((r for r in (await p.run("paycom-mail", key, PAYCOM_SUBJECT) or {}).get("rows") or [] if r["id"] not in opened), None)
                    if not row:
                        continue
                    opened.add(row["id"])
                    await p.run("paycom-mail", key, PAYCOM_SUBJECT, row["id"])
                    await sleep(1)
                    row = next((r for r in (await p.run("paycom-mail", key, PAYCOM_SUBJECT) or {}).get("rows") or [] if r["id"] == row["id"]), row)
                    await p.click_at(row["x"], row["y"])
                    await sleep(3)
                    link = str((await p.run("paycom-mail", key, PAYCOM_SUBJECT) or {}).get("link") or "")
                    if link:
                        break
                    await p.goto(f"https://{at.hostname}/mail/inbox")            # another employer's: in a narrow window it hides the list
                    await sleep(5)
                if link:
                    break
            if link:
                break
        await p.click(css="[role=tab]", text="^focused$")
    return link


async def _code_look(p: Page, company: str, old: str, sleep) -> dict:
    """The newest code mail in Outlook's Focused or Other list; {} = none but ``old``. Its list stays open."""
    for tab in ("", "other", "focused"):             # "" = the list on screen now
        if tab:
            if not (await p.click(css="[role=tab]", text=f"^{tab}$")).get("clicked"):
                continue
            await sleep(2)
        got = await p.run("code-mail", company) or {}
        if got.get("key") and got["key"] != old:
            return got
    return {}


async def _code_inbox(p: Page, company: str, sleep) -> None:
    at = urlparse(await p.url())
    if not re.match(r"/mail/(inbox/?)?$", at.path) or not (await p.run("code-mail", company) or {}).get("list"):
        await p.goto(f"https://{at.hostname}/mail/inbox")      # it was another folder, a search, or one open mail
        await sleep(6)


async def code_mail(cdp, scripts, company: str, context_id: str | None, *, sleep=asyncio.sleep) -> str:
    """Which security code mail for this company is the newest now ("" = none): a later one has another key."""
    tids = outlook_targets(await cdp.targets(), context_id)
    if not tids:
        return ""
    async with Page(cdp, tids[0], scripts=scripts) as p:
        await p.front()
        await _code_inbox(p, company, sleep)
        return str((await _code_look(p, company, "", sleep)).get("key") or "")


async def security_code(cdp, scripts, company: str, context_id: str | None, *, old: str = "", tries: int = 12, sleep=asyncio.sleep) -> str:
    """The code in the newest such mail that is not ``old``; "" = none came. Never logged."""
    tids = outlook_targets(await cdp.targets(), context_id)
    if not tids:
        return ""
    code = ""
    async with Page(cdp, tids[0], scripts=scripts) as p:
        await p.front()
        await _code_inbox(p, company, sleep)
        for n in range(tries):
            if n:
                await sleep(5)
            got = await _code_look(p, company, old, sleep)
            if not got:
                continue
            if not got.get("code"):
                await p.click_at(got["row"]["x"], got["row"]["y"])
                await sleep(3)
                now = await p.run("code-mail", company) or {}
                got = now if now.get("key") == got["key"] else {}
            if code := str(got.get("code") or ""):
                break
        await p.click(css="[role=tab]", text="^focused$")      # as it was: the other scans read this list
    return code


SENT_RE = re.compile(r"thank(s| you) for (applying|your (application|interest))|(received|got) your (application|resume|résumé|cv)\b|"
                     r"application\b.{0,120}\b(submitted|received)|application was sent", re.I)
FIRM_RE = re.compile(r"[,.]?\s*\b(inc|llc|ltd|corp|corporation|co|gmbh|plc|u s a|usa)\b\.?", re.I)


INVITE_RE = re.compile(r"\binterview|\bschedul\w*|\bavailability\b|\bphone (call|screen)|\bassessment\b|\bcoding (test|challenge|exercise)|\bcodesignal\b|"
                       r"\bhackerrank\b|\btake.home\b|\boffer letter\b|would (like|love) to (speak|talk|chat|connect|meet|move forward)|\bquick (call|chat)\b", re.I)


def firm_of(company: str, link: str = "") -> str:
    """The name an employer writes under. remoterocketship.com numbers its companies: Netflix is "Netflix 3" there."""
    name = " ".join(re.sub(r"[^a-z0-9]+", " ", FIRM_RE.sub(" ", str(company or "")).lower()).split())
    if "remoterocketship.com/" in (link or ""):
        name = re.sub(r"(?<=\w{3}) \d$", "", name)
    return "meta" if name == "facebook" else name


def hours_ahead(mails: list[dict], now_ms: float, before: float = 0) -> float:
    """The mailbox may show another time zone than this computer (seen: 16 hours ahead), and then an old mail looks new.
    No mail comes from the future, so the newest one tells how far ahead it is; the largest value seen counts (ms)."""
    half = 30 * 60_000
    lead = max((m.get("when") or 0 for m in mails), default=0) - now_ms
    return max(before, math.ceil((lead - 120_000) / half) * half) if lead > 120_000 else before


def sent_rows(mails: list[dict], waiting: list[dict]) -> list[int]:
    """Waiting rows ({row, company, title, at}) an employer has confirmed by mail since the form was filled in: the person sent it.
    The company must stand in the sender or the subject; with another row of the same company, waiting or already sent,
    the title decides: that row's mail says nothing about this one."""
    plain = lambda s: " ".join(re.sub(r"[^a-z0-9]+", " ", str(s or "").lower()).split())
    name = lambda x: firm_of(x.get("company"), x.get("link") or "")
    out = []
    for w in waiting:
        firm = name(w)
        twins = [x for x in waiting if name(x) == firm]
        for m in mails if len(firm) > 2 and w.get("at") else []:
            head = plain(f"{m.get('from', '')} {m.get('subject', '')}")
            text = f"{m.get('subject', '')} {m.get('preview', '')}"
            if (m.get("when") or 0) > w["at"] and re.search(rf"\b{re.escape(firm)}\b", head) and SENT_RE.search(text) \
                    and not NEGATIVE.search(text) and (len(twins) == 1 and not w.get("siblings") or plain(w.get("title")) in plain(text)):
                out.append(int(w["row"]))
                break
    return out


async def _awake(p: Page) -> None:
    """Outlook loads a list only while its tab is seen: a hidden one showed the newest 6 of 141 mails. Chrome treats the page as
    seen until the session ends; no tab comes to the front."""
    await p.cdp.send("Emulation.setFocusEmulationEnabled", {"enabled": True}, session_id=p.sid)


async def _read(p: Page, sleep=asyncio.sleep, looks: int = 4) -> dict:
    """The open folder's list. It stands empty for some seconds and then fills in parts, so one look can miss most of it:
    looks again until nothing new comes. The last answer, with the rows of all looks."""
    seen: dict[str, dict] = {}
    res: dict = {}
    for i in range(looks):
        await sleep(3 if i else 1)
        now = await p.run("outlook-inbox", timeout=60) or {}
        if now.get("error"):
            if not seen:
                res = now
            continue
        if res.get("folder") != now.get("folder"):   # the person opened another folder: its rows are not mixed in
            if seen:
                break
        res = now
        new = {r["key"]: r for r in now.get("rows") or [] if r["key"] not in seen}
        if seen and not new:
            break
        seen.update(new)
    return {**res, "rows": sorted(seen.values(), key=lambda r: -(r.get("when") or 0))}


async def junk(cdp, scripts, context_id: str | None, *, sleep=asyncio.sleep) -> list[dict]:
    """The Junk folder's rows, each with ``junk``. Read in a background tab of its own, so the user's Outlook tab stays where it is."""
    targets = await cdp.targets()
    tids = outlook_targets(targets, context_id)
    if not tids:
        return []
    main = next(t for t in targets if t["targetId"] == tids[0])
    new = {"url": f"https://{urlparse(main['url']).hostname}/mail/junkemail", "background": True}
    if main.get("browserContextId"):
        new["browserContextId"] = main["browserContextId"]
    tid = (await cdp.send("Target.createTarget", new))["targetId"]
    _OWN.add(tid)
    try:
        async with Page(cdp, tid, scripts=scripts) as p:
            await _awake(p)
            res = await _read(p, sleep, looks=6)
            if res.get("folder") != "Junk":          # a sign-in page, or another folder: that is not Junk mail
                return []
            return [{**r, "junk": True} for r in res["rows"]]
    finally:
        try:
            await cdp.send("Target.closeTarget", {"targetId": tid})
        finally:
            _OWN.discard(tid)


async def _junk_or_none(cdp, scripts, context_id: str | None) -> list[dict]:
    try:
        return await junk(cdp, scripts, context_id)
    except Exception as e:  # noqa: BLE001 — the inbox alone still counts
        log.info("Junk folder not read: %s", type(e).__name__)
        return []


async def inbox(cdp, scripts, context_id: str | None) -> list[dict]:
    """The rows of the open folder (the inbox) and of Junk."""
    tids = outlook_targets(await cdp.targets(), context_id)
    if not tids:
        return []
    async with Page(cdp, tids[0], scripts=scripts) as p:
        await _awake(p)
        rows = (await _read(p))["rows"]
    return rows + await _junk_or_none(cdp, scripts, context_id)


def junk_invites(mails: list[dict], sent_to: list[dict]) -> list[dict]:
    """Unread Junk mail that asks something of the person (interview, test, call) and names an employer they applied to in the
    sender or the subject. Everything else in Junk is left alone: most of it is junk."""
    firms = {n for x in sent_to if len(n := firm_of(x.get("company"), x.get("link") or "")) > 2}
    out = []
    for m in mails:
        head = " ".join(re.sub(r"[^a-z0-9]+", " ", f"{m.get('from', '')} {m.get('subject', '')}".lower()).split())
        text = f"{m.get('subject', '')} {m.get('preview', '')}"
        if m.get("junk") and m.get("unread") and INVITE_RE.search(text) and not NEGATIVE.search(text) and not SENT_RE.search(str(m.get("subject", ""))) \
                and any(re.search(rf"\b{re.escape(n)}\b", head) for n in firms):
            out.append(m)
    return out


def junk_cards(tasks, person: str, mails: list[dict], sent_to: list[dict]) -> list[str]:
    """One card per such mail, once: a card the user closed does not come back."""
    known, cards = {t.get("key") for t in tasks.all(500)}, []
    for m in junk_invites(mails, sent_to):
        key = f"{person}:mail:{m.get('key')}"
        if key in known:
            continue
        hide = lambda s, n: PHONE.sub("<phone>", mask(str(s or "")))[:n]
        site = re.sub(r"[^a-z0-9.-]", "", str(m.get("addr") or "").rpartition("@")[2])[:80]
        t = tasks.add(person=person, kind="mail", title=f"In your Junk folder: {hide(m.get('subject'), 120)}",
                      detail=f"{hide(m.get('preview'), 200)}\nSent from {site or 'an unknown address'}. Outlook took it for junk: check the sender "
                             "before you open a link. If it is real, mark it as Not junk.", options=["Seen"], key=key)
        cards.append(t["id"])
    return cards


async def scan(cdp, scripts, tasks, person: str, context_id: str | None, sent_to: list[dict] | None = None) -> dict:
    tids = outlook_targets(await cdp.targets(), context_id)
    if not tids:
        return {"person": person, "error": "no Outlook mail tab in this person's Chrome profile"}
    async with Page(cdp, tids[0], scripts=scripts) as p:
        await _awake(p)
        res = await _read(p)
    if res.get("error"):
        return {"person": person, "error": str(res["error"])[:200]}
    counts = {"positive": 0, "rejection": 0, "noise": 0, "other": 0}
    cards = []
    for r in res.get("rows") or []:
        c = classify(r)
        counts[c] += 1
        if c != "positive" or not r.get("unread"):
            continue
        subject = PHONE.sub("<phone>", mask(str(r.get("subject", ""))))[:120]
        preview = PHONE.sub("<phone>", mask(str(r.get("preview", ""))))[:200]
        t = tasks.add(person=person, kind="mail", title=f"Job mail: {subject}", detail=preview,
                      options=["Reply via mail-check", "Ignore"], key=f"{person}:mail:{r.get('key')}")
        cards.append(t["id"])
    junked = await _junk_or_none(cdp, scripts, context_id)
    cards += junk_cards(tasks, person, junked, sent_to or [])
    return {"person": person, "rows": len(res.get("rows") or []), "junk": len(junked), "counts": counts, "cards": cards}
