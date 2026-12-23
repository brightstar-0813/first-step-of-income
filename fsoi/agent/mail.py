"""Read-only job-mail scan of an enabled person's Outlook tab → ``M<n>`` cards for the user.

Uses apply-control's ``outlook-inbox.js`` (scrolls the list, opens nothing, changes nothing).
Python never sends, moves, flags or deletes mail: replies stay with the ``mail-check`` skill / the
user. Cards carry the subject and a masked preview only (no addresses, no phone numbers).
"""
from __future__ import annotations

import re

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
