"""Keep the admin key out of the hub's logs (the browser WebSocket sends it as ``?key=``)."""
from __future__ import annotations

import copy
import logging
import re

KEY_RE = re.compile(r"([?&]key=)[^&\s\"']+", re.I)


class RedactKey(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        msg = record.getMessage()
        if "key=" in msg.lower():
            record.msg, record.args = KEY_RE.sub(r"\1<redacted>", msg), None
        return True


def log_config() -> dict:
    """uvicorn's default logging config with the redaction filter on every handler."""
    from uvicorn.config import LOGGING_CONFIG
    cfg = copy.deepcopy(LOGGING_CONFIG)
    cfg.setdefault("filters", {})["redact_key"] = {"()": "fsoi.hub.logredact.RedactKey"}
    for h in cfg["handlers"].values():
        h.setdefault("filters", []).append("redact_key")
    return cfg


def scrub_file(path) -> int:
    """Redact keys already written to a log file; returns the number of lines changed."""
    from pathlib import Path
    p = Path(path)
    if not p.exists():
        return 0
    lines = p.read_text(encoding="utf-8", errors="replace").splitlines(keepends=True)
    out = [KEY_RE.sub(r"\1<redacted>", ln) for ln in lines]
    n = sum(a != b for a, b in zip(lines, out))
    if n:
        p.write_text("".join(out), encoding="utf-8")
    return n
