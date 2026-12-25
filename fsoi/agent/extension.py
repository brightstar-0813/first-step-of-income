"""Keep the BrightStar Bid Bot loaded and its page open in the agent's Chrome.

On some Chrome profiles the bot is loaded "unpacked" only for the browser session (CDP
``Extensions.loadUnpacked``), so every Chrome restart drops it. The bot's storage survives a
restart (it is keyed by the stable extension id), so loading it again from the same folder
restores the person, queue and settings.

Rules kept here:
- never reload a bot that is already loaded (that would kill a running batch);
- act only when the browser shows exactly one profile (browser context), so the load can't
  land in a profile the user didn't name;
- opening the bot page is the same thing the user does by clicking the toolbar icon;
- the page opens as a tab in a window that is already there. The bot puts its job tabs next to it,
  so a window of its own would be left behind, full of job tabs, every time the bot is reloaded.
"""
from __future__ import annotations

import logging
import time
from dataclasses import dataclass, field

from .cdp import CDPClient, CDPError

log = logging.getLogger("fsoi.agent.extension")


@dataclass
class KeeperResult:
    loaded: bool | None = None          # None = unknown (CDP domain missing)
    reloaded: bool = False
    window_opened: bool = False
    skipped: str = ""
    error: str = ""

    def as_dict(self) -> dict:
        return {k: v for k, v in self.__dict__.items() if v not in ("", False) or k == "loaded"}


@dataclass
class ExtensionKeeper:
    extension_id: str
    bot_path: str
    auto_load: bool = True
    open_window: bool = True
    min_interval: float = 60.0
    _last_action: float = field(default=0.0, repr=False)

    @property
    def popup_url(self) -> str:
        return f"chrome-extension://{self.extension_id}/popup.html?ctx=window"

    async def is_loaded(self, cdp: CDPClient) -> bool | None:
        try:
            res = await cdp.send("Extensions.getExtensions")
        except CDPError:
            return None
        return any(e.get("id") == self.extension_id for e in res.get("extensions", []))

    @staticmethod
    def contexts(targets: list[dict]) -> set[str]:
        """Browser contexts (Chrome profiles) with open pages or web service workers. Extension
        service workers are left out: Chrome runs some built-in extensions in a context of their own."""
        def counts(t: dict) -> bool:
            if t.get("type") == "page":
                return True
            return t.get("type") == "service_worker" and not t.get("url", "").startswith("chrome-extension://")
        return {t.get("browserContextId") or "" for t in targets if counts(t)}

    async def ensure(self, cdp: CDPClient, targets: list[dict]) -> KeeperResult:
        r = KeeperResult()
        r.loaded = await self.is_loaded(cdp)
        now = time.monotonic()
        if now - self._last_action < self.min_interval:
            return r
        if len(self.contexts(targets)) > 1:
            r.skipped = "several Chrome profiles open: not loading / opening the bot"
            return r
        try:
            if r.loaded is False and self.auto_load:
                self._last_action = now
                res = await cdp.send("Extensions.loadUnpacked", {"path": self.bot_path}, timeout=60)
                if res.get("id") != self.extension_id:
                    r.error = f"loaded id {res.get('id')!r} != expected {self.extension_id!r} (wrong folder?)"
                    log.error(r.error)
                    return r
                r.loaded = r.reloaded = True
                log.warning("bot extension was not loaded: loaded it from %s", self.bot_path)
            prefix = f"chrome-extension://{self.extension_id}/popup.html"
            has_window = any(t.get("type") == "page" and t.get("url", "").startswith(prefix) for t in targets)
            if r.loaded and self.open_window and (r.reloaded or not has_window):
                if r.reloaded:   # old window shows ERR_BLOCKED_BY_CLIENT: reopen it
                    for t in targets:
                        if t.get("type") == "page" and t.get("url", "").startswith(prefix):
                            await cdp.send("Target.closeTarget", {"targetId": t["targetId"]})
                self._last_action = now
                others = any(t.get("type") == "page" and not t.get("url", "").startswith(prefix) for t in targets)
                await cdp.send("Target.createTarget", {"url": self.popup_url, "newWindow": not others})
                r.window_opened = True
                log.info("opened the bot in %s", "an open window" if others else "a new window")
        except CDPError as e:
            r.error = str(e)[:300]
            log.error("extension keeper: %s", r.error)
        return r
