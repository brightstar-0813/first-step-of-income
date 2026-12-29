"""Read-only view of every BrightStar Bid Bot window in the attached Chrome.

Scripts are the agent's own ``fsoi/agent/js/*.js`` (``async () => {...}`` format, guard-checked).
An optional extra folder (``scripts_dir`` in agent.toml) can add scripts; the agent's own copy
always wins. Only enabled people are read.
"""
from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

from .cdp import CDPClient, CDPError
from .guards import PersonPolicy, assert_read_only_script

PERSON_JS = """() => ({ person: document.querySelector('#profileSelect')?.value || null,
  track: document.querySelector('#personSection .role-track-btn.is-active')?.dataset.track || null,
  hasBatchMode: Boolean(document.querySelector('#batchModeApply')) })"""


class ScriptLibrary:
    OWN = Path(__file__).parent / "js"

    def __init__(self, scripts_dir: str | Path | None = None):
        self.dir = Path(scripts_dir) if scripts_dir else None
        self._cache: dict[str, str] = {}

    def path(self, name: str) -> Path:
        own = self.OWN / f"{name}.js"
        if own.exists() or self.dir is None:
            return own
        return self.dir / f"{name}.js"

    def get(self, name: str) -> str:
        if name not in self._cache:
            src = self.path(name).read_text(encoding="utf-8")
            assert_read_only_script(src, name)
            self._cache[name] = src
        return self._cache[name]


def bot_pages(targets: list[dict], extension_id: str) -> list[dict]:
    prefix = f"chrome-extension://{extension_id}/popup.html"
    return [t for t in targets if t.get("type") == "page" and t.get("url", "").startswith(prefix)]


def bot_workers(targets: list[dict], extension_id: str) -> list[dict]:
    prefix = f"chrome-extension://{extension_id}/"
    return [t for t in targets if t.get("type") == "service_worker" and t.get("url", "").startswith(prefix)]


class BotReader:
    def __init__(self, cdp: CDPClient, policy: PersonPolicy, scripts: ScriptLibrary, extension_id: str):
        self.cdp, self.policy, self.scripts, self.ext = cdp, policy, scripts, extension_id
        assert_read_only_script(PERSON_JS, "person probe")

    async def _on_target(self, target_id: str, fn_source: str) -> Any:
        sid = await self.cdp.attach(target_id)
        try:
            return await self.cdp.call_function(sid, fn_source)
        finally:
            await self.cdp.detach(sid)

    async def snapshot(self) -> dict:
        targets = await self.cdp.targets()
        pages = bot_pages(targets, self.ext)
        bots: list[dict] = []
        for t in pages:
            entry: dict[str, Any] = {"target": t["targetId"][:8], "context": (t.get("browserContextId") or "")[:8],
                                     "ctx": "panel" if "ctx=panel" in t["url"] else "window"}
            try:
                who = await self._on_target(t["targetId"], PERSON_JS) or {}
            except CDPError as e:
                entry["error"] = str(e)[:200]
                bots.append(entry)
                continue
            except asyncio.TimeoutError:        # a prompt left open in it, or it is frozen; the rest of Chrome is fine
                entry.update(error="the bot window does not answer", person=None, enabled=None, loading=True, hung=True)
                bots.append(entry)
                continue
            person = who.get("person")
            if not person:                      # popup still loading (menu not filled yet)
                entry.update(person=None, enabled=None, loading=True)
                bots.append(entry)
                continue
            if not self.policy.allowed(person):
                entry["person"] = None          # another person's profile: don't read further
                entry["enabled"] = False
                bots.append(entry)
                continue
            entry.update(person=person, track=who.get("track"), enabled=True,
                         current_build=bool(who.get("hasBatchMode")))
            try:
                entry["state"] = await self._on_target(t["targetId"], self.scripts.get("bot-state"))
                entry["source"] = await self._on_target(t["targetId"], self.scripts.get("bot-source"))
                entry["settings"] = await self._on_target(t["targetId"], self.scripts.get("bot-settings"))
            except (CDPError, OSError) as e:
                entry["error"] = str(e)[:200]
            else:
                try:
                    entry["bids"] = await self._on_target(t["targetId"], self.scripts.get("bot-bids"))     # the agent takes it out for its bid log
                except (CDPError, OSError):
                    pass                        # the next poll reads it
            bots.append(entry)
        return {
            "bots": bots,
            "chrome": {"targets": len(targets), "bot_pages": len(pages),
                       "bot_workers": len(bot_workers(targets, self.ext))},
        }
