"""Wire protocol between device agents (VPS) and the control hub (local PC).

Every message is one JSON object with a ``type`` field. Agents always dial out to the
hub, so a VPS needs no inbound port. The first agent message must be ``hello``.
"""
from __future__ import annotations

import json
import time
from typing import Any

VERSION = 1

# agent -> hub
HELLO = "hello"          # {device_id, token, version, agent_version, capabilities[]}
STATE = "state"          # {device_id, ts, chrome:{...}, bots:[...], locks:[...]}
RESULT = "result"        # {command_id, ok, data|error}
EVENT = "event"          # {kind, level, text}  (masked, no PII)
TASK = "task"            # {task: {id, person, kind, title, detail, options[], target?, status}}  Q<n> / M<n>
FRAME = "frame"          # {target, data(base64 jpeg), w, h, live?, label?}  CAPTCHA screen, or the view-only picture of the current application
# hub -> agent
WELCOME = "welcome"      # {device_id}
COMMAND = "command"      # {command_id, action, args}
ERROR = "error"          # {error}

AGENT_TYPES = {HELLO, STATE, RESULT, EVENT, TASK, FRAME}
HUB_TYPES = {WELCOME, COMMAND, ERROR}

# Read-only commands: anyone with hub access may send them.
READ_ACTIONS = {"refresh", "ping", "tasks.list", "capture.list", "screen.start", "screen.stop", "screen.watch", "mail.scan",
                "components.list", "components.check", "capture.settings", "capture.download",
                "bids.list"}                # {person?, q?, status?, page?, size?}  the bid log, one page
# Commands that change something. The hub sends them only when the user clicks them; the agent
# still checks its own guards (enabled person, operator lock, LinkedIn, submit policy).
CONTROL_ACTIONS = {
    "bot.start", "bot.pause", "bot.stop", "bot.set_mode", "bot.set_submit", "bot.mark_applied",
    "bot.set_source",            # {person, source: csv | sheet}  where the queue is loaded from
    "bot.load_jobs",             # {person, source: csv | sheet | capture, capture?}  capture = a capture's CSV by name;
                                 # never starts the batch
    "bot.sheets.set",            # {person, jobsUrl?, jobsTab?, bidUrl?, bidTab?, webappUrl?}  omitted / "" = keep
    "bot.settings.set",          # {person, engine?, template?, rewrites?, humanize?, deleteChats?, jobGap?, hardPause?,
                                 #  filter?, skipSameCompany?, skipHybrid?, autofill?, setAside?, dataConsent?, relocate?}  omitted = keep
    "orchestrator.set",          # {person, mode: off | observe | drive}
    "task.answer",               # {task_id, answer, fields?: {question: answer}}  fields are saved for this person and typed in
    "screen.input",              # {target, kind: click | key | text, ...}  the user solving a CAPTCHA
    "capture.run",               # {name}
    "capture.settings.set",      # {name, settings: {...}}  track settings.json (sheet output, sources, schedule)
    "components.update",         # {name}  git fast-forward of one component (bid-bot, capture-x, platform)
}
ALL_ACTIONS = READ_ACTIONS | CONTROL_ACTIONS

REQUIRED = {
    HELLO: ("device_id", "token", "version"),
    STATE: ("device_id", "ts", "bots"),
    RESULT: ("command_id", "ok"),
    EVENT: ("kind", "text"),
    TASK: ("task",),
    FRAME: ("target", "data"),
    WELCOME: ("device_id",),
    COMMAND: ("command_id", "action"),
    ERROR: ("error",),
}


class ProtocolError(ValueError):
    pass


def make(type_: str, **fields: Any) -> str:
    if type_ not in REQUIRED:
        raise ProtocolError(f"unknown message type {type_!r}")
    msg = {"type": type_, **fields}
    validate(msg)
    return json.dumps(msg, separators=(",", ":"))


def parse(raw: str | bytes, allowed: set[str] | None = None) -> dict:
    try:
        msg = json.loads(raw)
    except (TypeError, ValueError) as e:
        raise ProtocolError(f"bad json: {e}") from None
    if not isinstance(msg, dict):
        raise ProtocolError("message must be an object")
    if allowed is not None and msg.get("type") not in allowed:
        raise ProtocolError(f"unexpected message type {msg.get('type')!r}")
    validate(msg)
    return msg


def validate(msg: dict) -> None:
    t = msg.get("type")
    if t not in REQUIRED:
        raise ProtocolError(f"unknown message type {t!r}")
    missing = [k for k in REQUIRED[t] if k not in msg]
    if missing:
        raise ProtocolError(f"{t}: missing {', '.join(missing)}")


def now() -> float:
    return round(time.time(), 3)
