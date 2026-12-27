"""Slack alert for every card that waits for the user (the user's wish, 2026-12-27).

The webhook address is a secret: it stands only in agent.toml (``slack_webhook``) and is never logged. A message says which job
and what kind of help is needed. The card's details stay on the hub, because they can hold the person's own answers.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import time
import urllib.request
from pathlib import Path

log = logging.getLogger("fsoi.agent")

HOOK_RE = re.compile(r"https://hooks\.slack\.com/services/[\w/-]+")
SETTLE = 90                                          # seconds: many cards close by themselves within a minute
NEED = {"captcha": "solve the CAPTCHA", "question": "answer a question", "handoff": "needs a hand", "mail": "a mail to look at", "notice": "for your information"}


def _post(url: str, text: str) -> None:
    body = json.dumps({"text": text, "unfurl_links": False}).encode()
    with urllib.request.urlopen(urllib.request.Request(url, body, {"Content-Type": "application/json"}), timeout=15) as r:
        if r.status != 200:
            raise OSError(f"Slack said {r.status}")


def _safe(s: str) -> str:
    return re.sub(r"\s+", " ", s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").strip()[:200]


class Alerts:
    def __init__(self, home: Path, hook: str, link: str = "", clock=time.time, post=_post):
        self.hook = hook if HOOK_RE.fullmatch(hook or "") else ""
        if hook and not self.hook:
            log.warning("slack_webhook in agent.toml is not a Slack webhook address: no alerts")
        self.file, self.link, self.clock, self.post = Path(home) / "slack-sent.json", link, clock, post
        try:
            self.sent = list(json.loads(self.file.read_text(encoding="utf-8")))
        except (OSError, ValueError, TypeError):
            self.sent = []

    def due(self, cards: list[dict]) -> list[dict]:
        return [t for t in cards if self._id(t) not in self.sent and self.clock() - (t.get("created") or 0) >= SETTLE]

    def _id(self, t: dict) -> str:
        """The list of open questions grows on one card: it is announced once a day, not once for ever."""
        return f"{t['id']}:{time.strftime('%Y-%m-%d', time.localtime(self.clock()))}" if str(t.get("key") or "").endswith(":facts") else t["id"]

    def text(self, cards: list[dict]) -> str:
        head = "1 job application needs you" if len(cards) == 1 else f"{len(cards)} job application tasks need you"
        lines = [f"• {_safe(t['title'])} ({NEED.get(t['kind'], t['kind'])})" for t in cards[:20]]
        if len(cards) > 20:
            lines.append(f"… and {len(cards) - 20} more")
        return "\n".join([f"*{head}*", *lines, f"<{self.link}|Open the hub>" if self.link else "Open the hub to answer."])

    async def tick(self, cards: list[dict]) -> int:
        """One message for all new cards. A failed send is tried again at the next look."""
        new = self.due(cards) if self.hook else []
        if not new:
            return 0
        try:
            await asyncio.to_thread(self.post, self.hook, self.text(new))
        except Exception as e:  # noqa: BLE001 — never the message itself: it could name the address
            log.warning("Slack alert not sent (%s)", type(e).__name__)
            return 0
        self.sent = [*self.sent, *(self._id(t) for t in new)][-1000:]
        self.file.write_text(json.dumps(self.sent), encoding="utf-8")
        log.info("Slack alert sent for %s", ", ".join(t["id"] for t in new))
        return len(new)
