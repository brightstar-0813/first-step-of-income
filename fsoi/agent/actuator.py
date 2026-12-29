"""Acting on a page like the user: real mouse / keyboard input through CDP ``Input.*``.

No DOM writes and no synthetic ``element.click()``: every action is a trusted input event at the
element's on-screen position, found by the read-only ``js/locate.js`` / ``js/form-fields.js``.
"""
from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from .cdp import CDPClient, CDPError
from .guards import GuardViolation, assert_not_linkedin, assert_read_only_script

JS_DIR = Path(__file__).parent / "js"
_cache: dict[str, str] = {}

KEYS = {
    "Enter": (13, "\r"), "Tab": (9, ""), "Escape": (27, ""), "Backspace": (8, ""), "Delete": (46, ""),
    "ArrowDown": (40, ""), "ArrowUp": (38, ""), "ArrowLeft": (37, ""), "ArrowRight": (39, ""),
    "Home": (36, ""), "End": (35, ""), "PageDown": (34, ""), "PageUp": (33, ""), "Space": (32, " "),
}


def agent_script(name: str) -> str:
    """Agent-owned read-only page script (``fsoi/agent/js/<name>.js``), guard-checked once."""
    if name not in _cache:
        src = (JS_DIR / f"{name}.js").read_text(encoding="utf-8")
        assert_read_only_script(src, name)
        _cache[name] = src
    return _cache[name]


class Page:
    """One attached page target. ``async with Page(cdp, target_id) as p: ...``"""

    def __init__(self, cdp: CDPClient, target_id: str, *, scripts=None, check_url: bool = True):
        self.cdp, self.target_id, self.scripts, self.check_url = cdp, target_id, scripts, check_url
        self.sid: str | None = None

    async def __aenter__(self) -> "Page":
        self.sid = await self.cdp.attach(self.target_id)
        if self.check_url:
            try:
                assert_not_linkedin(await self._first_url())
            except BaseException:
                await self.__aexit__()
                raise
        return self

    async def _first_url(self) -> str:
        """Chrome puts long unused tabs to sleep: such a page answers nothing until its tab is brought to the front."""
        ask = lambda t: self.cdp.evaluate(self.sid, "location.href", timeout=t)
        try:
            return await ask(5) or ""
        except asyncio.TimeoutError:
            await self.cdp.send("Target.activateTarget", {"targetId": self.target_id})
            return await ask(20) or ""

    async def __aexit__(self, *exc) -> None:
        if self.sid:
            await self.cdp.detach(self.sid)
            self.sid = None

    async def url(self) -> str:
        return await self.cdp.evaluate(self.sid, "location.href") or ""

    async def run(self, name: str, *args: Any, timeout: float | None = 30) -> Any:
        """Agent script by name (``fsoi/agent/js``), else the optional extra ``scripts`` folder."""
        src = agent_script(name) if (JS_DIR / f"{name}.js").exists() else self.scripts.get(name)
        return await self.cdp.call_function(self.sid, src, *args, timeout=timeout)

    # --- input ---------------------------------------------------------------
    async def front(self) -> None:
        try:
            await self.cdp.send("Page.bringToFront", session_id=self.sid)
        except CDPError:
            pass

    async def back(self) -> bool:
        """The browser's Back button, within the same site. False = there is nothing to go back to."""
        h = await self.cdp.send("Page.getNavigationHistory", {}, session_id=self.sid)
        at, entries = h.get("currentIndex") or 0, h.get("entries") or []
        if at < 1 or urlparse(entries[at - 1]["url"]).hostname != urlparse(entries[at]["url"]).hostname:
            return False
        await self.cdp.send("Page.navigateToHistoryEntry", {"entryId": entries[at - 1]["id"]}, session_id=self.sid)
        await asyncio.sleep(1)
        return True

    async def goto(self, url: str) -> None:
        """Open an address in this tab, as a click on its link would."""
        if not url.startswith("https://"):
            raise GuardViolation("only https addresses are opened")
        assert_not_linkedin(url)
        await self.cdp.send("Page.enable", session_id=self.sid)
        nav = asyncio.create_task(self.cdp.send("Page.navigate", {"url": url}, session_id=self.sid))
        done, _ = await asyncio.wait({nav}, timeout=4)
        if not done:                                 # "Leave site? Changes may not be saved" holds the page back
            try:
                await self.cdp.send("Page.handleJavaScriptDialog", {"accept": True}, session_id=self.sid)
            except CDPError:                         # no dialog: only a slow site
                pass
        await nav

    async def click_at(self, x: float, y: float) -> None:
        if self.check_url:
            assert_not_linkedin(await self.url())
        base = {"x": x, "y": y, "button": "left", "clickCount": 1}
        await self.cdp.send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y}, session_id=self.sid)
        await self.cdp.send("Input.dispatchMouseEvent", {"type": "mousePressed", **base}, session_id=self.sid)
        await asyncio.sleep(0.05)
        await self.cdp.send("Input.dispatchMouseEvent", {"type": "mouseReleased", **base}, session_id=self.sid)

    async def key(self, name: str, modifiers: int = 0) -> None:
        code, text = KEYS.get(name, (0, name if len(name) == 1 else ""))
        down: dict[str, Any] = {"type": "keyDown" if text else "rawKeyDown", "key": name, "windowsVirtualKeyCode": code,
                                "modifiers": modifiers}
        if text and not modifiers:
            down["text"] = text
        await self.cdp.send("Input.dispatchKeyEvent", down, session_id=self.sid)
        await self.cdp.send("Input.dispatchKeyEvent", {"type": "keyUp", "key": name, "windowsVirtualKeyCode": code,
                                                       "modifiers": modifiers}, session_id=self.sid)

    async def select_all(self) -> None:
        await self.cdp.send("Input.dispatchKeyEvent", {"type": "rawKeyDown", "key": "a", "code": "KeyA",
                                                       "windowsVirtualKeyCode": 65, "modifiers": 2,
                                                       "commands": ["selectAll"]}, session_id=self.sid)
        await self.cdp.send("Input.dispatchKeyEvent", {"type": "keyUp", "key": "a", "code": "KeyA",
                                                       "windowsVirtualKeyCode": 65, "modifiers": 2}, session_id=self.sid)

    async def wheel(self, x: float, y: float, dy: float) -> None:
        await self.cdp.send("Input.dispatchMouseEvent", {"type": "mouseWheel", "x": x, "y": y, "deltaX": 0, "deltaY": dy},
                            session_id=self.sid)

    async def type_text(self, text: str) -> None:
        await self.cdp.send("Input.insertText", {"text": text}, session_id=self.sid)

    async def type_keys(self, text: str) -> None:
        """Key-by-key (native <select> type-ahead needs real key events)."""
        for ch in text:
            await self.cdp.send("Input.dispatchKeyEvent", {"type": "keyDown", "key": ch, "text": ch}, session_id=self.sid)
            await self.cdp.send("Input.dispatchKeyEvent", {"type": "keyUp", "key": ch}, session_id=self.sid)

    # --- element helpers -----------------------------------------------------
    async def locate(self, **q: Any) -> dict:
        return await self.run("locate", q) or {"found": False}

    async def click(self, *, settle: float = 0.6, allow_disabled: bool = False, **q: Any) -> dict:
        hit = await self.locate(**q)
        if not hit.get("found"):
            return hit
        if hit.get("disabled") and not allow_disabled:
            return {**hit, "clicked": False, "reason": "disabled"}
        await asyncio.sleep(0.25)                   # after scrollIntoView
        hit = await self.locate(**q)                # position after scrolling
        await self.click_at(hit["x"], hit["y"])
        await asyncio.sleep(settle)
        return {**hit, "clicked": True}

    async def choose_file(self, css: str, path: str) -> None:
        """Choose a local file in the page's own file input (what the file dialog does)."""
        outer, _, inner = css.partition(" >>> ")     # an input inside the open shadow root of the first one
        if css.startswith("deep: "):                 # somewhere inside nested shadow roots (TEKsystems)
            outer, inner = "", ""
            expr = ("(sel=>{const seen=new Set();const f=r=>{if(seen.has(r))return null;seen.add(r);const e=r.querySelector(sel);if(e)return e;"
                    "for(const x of r.querySelectorAll('*')){const y=x.shadowRoot&&f(x.shadowRoot);if(y)return y}return null};return f(document)})"
                    f"({json.dumps(css[6:])})")
        else:
            expr = f"document.querySelector({json.dumps(outer)})" + (f"?.shadowRoot?.querySelector({json.dumps(inner)})" if inner else "")
        res = await self.cdp.send("Runtime.evaluate", {"expression": expr}, session_id=self.sid)
        oid = res.get("result", {}).get("objectId")
        if not oid:
            raise CDPError(f"no file input {css}")
        # Clear first: the same path again fires no change event, and Chrome takes an empty list for "nothing to do".
        await self.cdp.send("Runtime.callFunctionOn", {"objectId": oid, "functionDeclaration": "function(){if(this.files&&this.files.length)this.value=''}"},
                            session_id=self.sid)
        await asyncio.sleep(0.1)
        await self.cdp.send("DOM.setFileInputFiles", {"files": [path], "objectId": oid}, session_id=self.sid)
        await asyncio.sleep(0.1)

    async def panel(self) -> dict:
        """The bot's Autofill panel by element id: {id: {node, text, hidden, disabled}}; empty = not on this page. Its shadow
        root is closed, so page scripts cannot see it; the browser's own DOM view can. Read-only."""
        res = await self.cdp.send("Runtime.evaluate", {"expression": "document.querySelector('[data-brightstar-autofill-panel]')"},
                                  session_id=self.sid)
        oid = res.get("result", {}).get("objectId")
        if not oid:
            return {}
        root = (await self.cdp.send("DOM.describeNode", {"objectId": oid, "depth": -1, "pierce": True}, session_id=self.sid))["node"]
        out: dict[str, dict] = {}

        def walk(n: dict, hidden: bool) -> str:
            a = n.get("attributes") or []
            at = dict(zip(a[::2], a[1::2]))
            hidden = hidden or "hidden" in at
            text = n.get("nodeValue") or ""
            text += "".join(walk(k, hidden) for k in (n.get("children") or []) + (n.get("shadowRoots") or []))
            if at.get("id"):
                out[at["id"]] = {"node": n["backendNodeId"], "text": " ".join(text.split())[:300], "hidden": hidden,
                                 "disabled": "disabled" in at}
            return text
        walk(root, False)
        return out

    async def click_panel(self, name: str) -> bool:
        """A real click on one visible, enabled panel button."""
        el = (await self.panel()).get(name)
        if not el or el["hidden"] or el["disabled"]:
            return False
        try:
            q = (await self.cdp.send("DOM.getBoxModel", {"backendNodeId": el["node"]}, session_id=self.sid))["model"]["border"]
        except CDPError:                             # not laid out
            return False
        await self.click_at(sum(q[::2]) / 4, sum(q[1::2]) / 4)
        return True

    async def fields(self) -> dict:
        return await self.run("form-fields", None) or {"fields": []}

    async def click_field(self, i: int, option: int | None = None) -> bool:
        hit = await self.run("form-fields", {"i": i, "option": option})
        if not hit or not hit.get("found"):
            return False
        await asyncio.sleep(0.25)
        hit = await self.run("form-fields", {"i": i, "option": option})
        await self.click_at(hit["x"], hit["y"])
        await asyncio.sleep(0.3)
        return True

    async def close(self) -> None:
        await self.cdp.send("Target.closeTarget", {"targetId": self.target_id})


__all__ = ["Page", "agent_script", "GuardViolation"]
