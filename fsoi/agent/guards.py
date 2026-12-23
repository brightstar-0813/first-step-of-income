"""Hard rules from apply-control CLAUDE.md as code. Every agent action passes through here."""
from __future__ import annotations

import re
from urllib.parse import urlparse


class GuardViolation(PermissionError):
    pass


# Anything that could change bot state. Read scripts must contain none of these.
_WRITE_PATTERNS = [
    r"chrome\.storage\.[a-z]+\.(set|remove|clear)\s*\(",
    r"chrome\.runtime\.(sendMessage|reload|connect)\s*\(",
    r"chrome\.tabs\.(create|update|remove|sendMessage)\s*\(",
    r"\.click\s*\(",
    r"\.submit\s*\(",
    r"dispatchEvent\s*\(",
    r"localStorage\.(setItem|removeItem|clear)\s*\(",
    r"\b(fetch|XMLHttpRequest)\b",
    r"\.value\s*=(?!=)",
    r"\bpassword\b",
]
_WRITE_RE = re.compile("|".join(_WRITE_PATTERNS), re.IGNORECASE)


def assert_read_only_script(source: str, name: str = "script") -> None:
    """Rule 2: evaluate on the bot page / service worker is read-only."""
    m = _WRITE_RE.search(source)
    if m:
        raise GuardViolation(f"{name}: not read-only ({m.group(0)!r})")


def is_linkedin(url: str) -> bool:
    host = (urlparse(url).hostname or "").lower()
    return host == "linkedin.com" or host.endswith(".linkedin.com") or host == "lnkd.in"


def assert_not_linkedin(url: str) -> None:
    """Rule 11: never apply through LinkedIn."""
    if is_linkedin(url):
        raise GuardViolation("LinkedIn is never used for applying")


class PersonPolicy:
    """Rule 1: act only for enabled people (bot profile ids)."""

    def __init__(self, enabled: list[str]):
        self.enabled = {p.strip() for p in enabled if p and p.strip()}

    def allowed(self, person: str | None) -> bool:
        return bool(person) and person in self.enabled

    def require(self, person: str | None) -> None:
        if not self.allowed(person):
            raise GuardViolation(f"person {person!r} is not enabled on this device")
