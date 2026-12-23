"""Finish one paused application row (what the ``handoff`` subagent does in apply-control), in Python.

Steps on the row's apply tab:
 1. CAPTCHA visible → ``captcha`` task, stop (the user solves it on the hub's CAPTCHA screen; the
    orchestrator re-runs the playbook after the task is answered).
 2. The bot's own in-page panel: **Autofill**, then **Custom Q&A** (the bot's AI engine).
 3. Required fields still empty → ``answers`` (facts → standard answers → LLM for open questions);
    anything unknown → one ``question`` task listing the labels, stop.
 4. Next / Continue through the wizard (max ``max_steps``).
 5. Submit only if the person's *Allow auto submit* is on — otherwise a ``handoff`` task "ready to submit".
 6. Real confirmation page → **Mark applied** → close the apply tab → **Start** (resume the batch).
Anything else → a ``handoff`` task with the reason; the tab stays open (rule 12).
"""
from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass, field
from urllib.parse import urlparse

from .actuator import Page
from .answers import Answer, Answerer, Ask
from .guards import GuardViolation, is_linkedin

log = logging.getLogger("fsoi.playbook")

NEXT_RE = r"^(next|continue|save (and|&) continue|save (and|&) next|next step|proceed|review( application)?|continue to next step)$"
SUBMIT_RE = r"^(submit( application| my application)?|send application|apply|apply now|finish|complete application)$"


@dataclass
class Outcome:
    status: str                    # applied | captcha | question | handoff | ready | linkedin | error
    detail: str = ""
    steps: list[str] = field(default_factory=list)
    task_id: str | None = None

    def as_dict(self) -> dict:
        return {"status": self.status, "detail": self.detail[:300], "steps": self.steps[-30:], "task": self.task_id}


class Playbook:
    def __init__(self, cdp, *, scripts, tasks, bot, answerer: Answerer, person: str, row: int, job: dict,
                 target_id: str, submit_allowed: bool, max_steps: int = 12, panel_timeout: float = 180,
                 sleep=asyncio.sleep):
        self.cdp, self.scripts, self.tasks, self.bot = cdp, scripts, tasks, bot
        self.answerer, self.person, self.row, self.job = answerer, person, row, job
        self.target_id, self.submit_allowed = target_id, submit_allowed
        self.max_steps, self.panel_timeout, self.sleep = max_steps, panel_timeout, sleep
        self.steps: list[str] = []

    def _label(self) -> str:
        return f"Row {self.row} · {self.job.get('company', '')} · {str(self.job.get('title', ''))[:60]}"

    def _task(self, kind: str, title: str, detail: str = "", options=None, url: str = "") -> str:
        host = urlparse(url).hostname or ""
        t = self.tasks.add(person=self.person, kind=kind, title=f"{self._label()}: {title}",
                           detail=(detail + (f"\nTab: {host}" if host else "")).strip(), options=options,
                           target=self.target_id, row=self.row, key=f"{self.person}:{self.row}:{kind}")
        return t["id"]

    async def run(self) -> Outcome:
        try:
            return await self._run()
        except GuardViolation as e:
            return Outcome("linkedin" if "LinkedIn" in str(e) else "error", str(e), self.steps)
        except Exception as e:  # noqa: BLE001 — any failure becomes a hand-off, the tab stays open
            log.exception("playbook row %s", self.row)
            tid = self._task("handoff", "agent error", f"{type(e).__name__}: {str(e)[:200]}")
            return Outcome("handoff", str(e)[:200], self.steps, tid)

    async def _run(self) -> Outcome:
        if is_linkedin(self.job.get("link", "")):
            return Outcome("linkedin", "LinkedIn row: skipped (rule 11)")
        async with Page(self.cdp, self.target_id, scripts=self.scripts) as p:
            await p.front()
            if (await self._confirmed(p)):
                return await self._finish(p, "already on a confirmation page")
            panel_done = False
            for step in range(self.max_steps):
                summ = await p.run("form-summary") or {}
                url = summ.get("url", "")
                if summ.get("captcha") and not summ.get("captchaIdle"):
                    tid = self._task("captcha", f"CAPTCHA ({summ.get('captchaKind') or 'challenge'})",
                                     "Solve it on the CAPTCHA screen, then answer Solved.", ["Solved", "Skip row"], url)
                    return Outcome("captcha", summ.get("captchaKind") or "", self.steps, tid)
                if not panel_done:
                    await self._panel(p)
                    panel_done = True
                left = await self._fill_rest(p, url)
                if isinstance(left, Outcome):
                    return left
                if await self._advance(p):
                    self.steps.append(f"step {step + 1}: next")
                    await self.sleep(3)
                    if await self._confirmed(p):
                        return await self._finish(p, "confirmation after Next")
                    panel_done = False           # new wizard page: let the bot fill it first
                    continue
                return await self._submit(p, url)
            tid = self._task("handoff", f"wizard did not end after {self.max_steps} steps", url=await p.url())
            return Outcome("handoff", "too many steps", self.steps, tid)

    async def _panel(self, p: Page) -> None:
        """The bot's own panel buttons: Autofill, then Custom Q&A; wait while the panel is busy."""
        for name in ("Autofill", "Custom Q&A"):
            st = await p.run("panel") or {}
            if not st.get("present"):
                self.steps.append("no bot panel")
                return
            hit = await p.click(css="[data-brightstar-autofill-panel] button", text=f"^\\s*{name.replace('&', '&')}\\s*$")
            if not hit.get("clicked"):
                self.steps.append(f"panel {name}: {hit.get('reason') or 'not found'}")
                continue
            self.steps.append(f"panel {name}")
            await self._settle(p)

    async def _settle(self, p: Page) -> None:
        """Wait until the panel is idle and the empty-required count stops changing."""
        waited, last, stable = 0.0, None, 0
        while waited < self.panel_timeout:
            await self.sleep(3)
            waited += 3
            st = await p.run("panel") or {}
            cnt = len((await p.run("form-summary") or {}).get("emptyRequired") or [])
            if not st.get("busy") and cnt == last:
                stable += 1
                if stable >= 2:
                    return
            else:
                stable = 0
            last = cnt

    async def _fill_rest(self, p: Page, url: str) -> Outcome | None:
        info = await p.fields()
        empty = [f for f in info.get("fields", []) if f.get("required") and f.get("empty")]
        if not empty:
            return None
        jd = ""
        try:
            jd = (await p.run("page-text", 6000) or {}).get("text", "")
        except Exception:  # noqa: BLE001
            pass
        asks: list[str] = []
        for f in empty:
            ans = await asyncio.to_thread(self.answerer.decide, f, jd_text=jd, company=self.job.get("company", ""),
                                          title=self.job.get("title", ""))
            if isinstance(ans, Ask):
                asks.append(f"{f['label'][:90]} — {ans.reason}" + (f" (options: {', '.join(f.get('options') or [])[:150]})"
                                                                  if f.get("options") else ""))
                continue
            ok = await self._apply(p, f, ans)
            self.steps.append(f"{'filled' if ok else 'FAILED'} {f['label'][:50]} ({ans.source})")
            if not ok:
                asks.append(f"{f['label'][:90]} — could not set {ans.value[:40]!r}")
        if asks:
            tid = self._task("question", f"{len(asks)} field(s) need an answer", "\n".join(asks), url=url)
            return Outcome("question", "; ".join(asks)[:300], self.steps, tid)
        # verify
        again = await p.fields()
        still = [f["label"] for f in again.get("fields", []) if f.get("required") and f.get("empty")]
        if still:
            tid = self._task("handoff", "required fields still empty", "\n".join(s[:90] for s in still), url=url)
            return Outcome("handoff", "fields still empty", self.steps, tid)
        return None

    async def _apply(self, p: Page, f: dict, ans: Answer) -> bool:
        i, kind = f["i"], f["kind"]
        if kind in ("radio", "checkbox"):
            if ans.option is None:
                return False
            return await p.click_field(i, ans.option)
        if not await p.click_field(i):
            return False
        if kind == "select":
            await p.key("Escape")
            await p.type_keys(ans.value[:30])
            await p.key("Enter")
        elif kind == "combobox":
            await p.type_text(ans.value[:80])
            await self.sleep(1.0)
            await p.key("Enter")
        else:
            await p.select_all()
            await p.type_text(ans.value)
            await p.key("Tab")
        await self.sleep(0.4)
        cur = (await p.fields()).get("fields", [])
        now = next((x for x in cur if x["i"] == i and x["label"] == f["label"]), None)
        return bool(now) and not now.get("empty")

    async def _advance(self, p: Page) -> bool:
        hit = await p.click(text=NEXT_RE, exact=False, css="button,[role=button],input[type=submit],input[type=button],a")
        return bool(hit.get("clicked"))

    async def _submit(self, p: Page, url: str) -> Outcome:
        if not self.submit_allowed:
            tid = self._task("handoff", "form complete — ready to submit (Allow auto submit is off)",
                             "Review and submit, then answer Submitted.", ["Submitted", "Skip row"], url)
            return Outcome("ready", "submit is off", self.steps, tid)
        hit = await p.click(text=SUBMIT_RE, css="button,[role=button],input[type=submit],input[type=button]")
        if not hit.get("clicked"):
            tid = self._task("handoff", "no Submit / Next button found", url=url)
            return Outcome("handoff", "no submit button", self.steps, tid)
        self.steps.append("submit")
        await self.sleep(4)
        summ = await p.run("form-summary") or {}
        if summ.get("captcha") and not summ.get("captchaIdle"):
            tid = self._task("captcha", f"CAPTCHA after Submit ({summ.get('captchaKind') or 'challenge'})",
                             "Solve it on the CAPTCHA screen, then answer Solved.", ["Solved", "Skip row"], url)
            return Outcome("captcha", "after submit", self.steps, tid)
        if await self._confirmed(p):
            return await self._finish(p, "submitted")
        tid = self._task("handoff", "submitted but no confirmation page seen", "Check the tab; answer Submitted if it went through.",
                         ["Submitted", "Skip row"], url)
        return Outcome("handoff", "no confirmation", self.steps, tid)

    async def _confirmed(self, p: Page) -> bool:
        try:
            return bool((await p.run("confirm-check") or {}).get("confirmed"))
        except Exception:  # noqa: BLE001
            return False

    async def _finish(self, p: Page, why: str) -> Outcome:
        res = await self.bot.mark_applied(self.person, self.row, confirmed=True)
        self.steps.append(f"mark applied: {res}")
        if not res.get("applied"):
            tid = self._task("handoff", "confirmation seen but Mark applied did not land", str(res)[:200])
            return Outcome("handoff", "mark failed", self.steps, tid)
        await p.close()                           # rule 12: close the finished apply tab
        self.steps.append("closed tab")
        return Outcome("applied", why, self.steps)
