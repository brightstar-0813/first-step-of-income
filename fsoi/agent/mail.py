"""Read-only job-mail scan of an enabled person's Outlook tab → ``M<n>`` cards for the user.

Uses ``fsoi/agent/js/outlook-inbox.js`` (scrolls the list, opens nothing, changes nothing).
Two exceptions open one mail each: ``account_link`` (the confirmation of an account the agent is signing in to) and
``security_code`` (the code Greenhouse sends for an application the agent has just filled in; the user's decision, 2026-12-27).
Python never sends, moves, flags or deletes mail: replies stay with the ``mail-check`` skill / the
user. Cards carry the subject and a masked preview only (no addresses, no phone numbers).
"""
from __future__ import annotations

import asyncio
import math
import re
from urllib.parse import urlparse

from .actuator import Page
from .capture import mask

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


def outlook_targets(targets: list[dict], context_id: str | None) -> list[str]:
    out = []
    for t in targets:
        u = t.get("url", "")
        if t.get("type") == "page" and any(f"//{h}/mail" in u for h in OUTLOOK_HOSTS):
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
    out = []
    for w in waiting:
        firm = plain(FIRM_RE.sub(" ", str(w.get("company") or "")))
        twins = [x for x in waiting if plain(FIRM_RE.sub(" ", str(x.get("company") or ""))) == firm]
        for m in mails if len(firm) > 2 and w.get("at") else []:
            head = plain(f"{m.get('from', '')} {m.get('subject', '')}")
            text = f"{m.get('subject', '')} {m.get('preview', '')}"
            if (m.get("when") or 0) > w["at"] and re.search(rf"\b{re.escape(firm)}\b", head) and SENT_RE.search(text) \
                    and not NEGATIVE.search(text) and (len(twins) == 1 and not w.get("siblings") or plain(w.get("title")) in plain(text)):
                out.append(int(w["row"]))
                break
    return out


async def inbox(cdp, scripts, context_id: str | None) -> list[dict]:
    tids = outlook_targets(await cdp.targets(), context_id)
    if not tids:
        return []
    async with Page(cdp, tids[0], scripts=scripts) as p:
        return (await p.run("outlook-inbox", timeout=60) or {}).get("rows") or []


async def scan(cdp, scripts, tasks, person: str, context_id: str | None) -> dict:
    tids = outlook_targets(await cdp.targets(), context_id)
    if not tids:
        return {"person": person, "error": "no Outlook mail tab in this person's Chrome profile"}
    async with Page(cdp, tids[0], scripts=scripts) as p:
        res = await p.run("outlook-inbox", timeout=60) or {}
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
    return {"person": person, "rows": len(res.get("rows") or []), "counts": counts, "cards": cards}
