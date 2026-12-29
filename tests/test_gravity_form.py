"""Dropdowns that are buttons, "* (required)" labels, a Turnstile hidden in a closed part, and why Submit was refused (Nebius)."""
from __future__ import annotations

import asyncio
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from fsoi.agent.autopilot import MAYBE_SENT_RE, Autopilot
from fsoi.agent.playbook import Playbook, refusal
from fsoi.agent.tasks import TaskStore

ROOT = Path(__file__).parent.parent
JS = ROOT / "fsoi/agent/js"
LEFT = [{"label": "Location", "kind": "combobox", "required": True, "empty": True, "options": []},
        {"label": "Languages", "kind": "combobox", "required": True, "empty": True, "options": []}]
RUN = """
const {chromium} = require(process.argv[1]), fs = require('fs');
(async () => {
  const b = await chromium.launch(), p = await b.newPage(), js = f => fs.readFileSync(process.argv[2] + '/' + f, 'utf8');
  await p.setContent(fs.readFileSync(process.argv[3], 'utf8'));
  const run = async f => await p.evaluate(`(${js(f)})()`), out = {};
  out.fields = (await run('form-fields.js')).fields; out.asked = await run('form-summary.js');
  await p.evaluate(() => { document.querySelector('#ask').remove(); }); out.waiting = await run('form-summary.js');
  await p.evaluate(() => { document.querySelector('.ts').style.cssText = 'width:0;height:0'; }); out.silent = await run('form-summary.js');
  await p.evaluate(() => { document.querySelector('[name=cf-turnstile-response]').value = 'x'; }); out.solved = await run('form-summary.js');
  console.log(JSON.stringify(out)); await b.close();
})().catch(e => { console.error(e.message); process.exit(3); });
"""


@pytest.fixture(scope="module")
def seen():
    pw = ROOT / "capture/node_modules/playwright"
    if not shutil.which("node") or not pw.exists():
        pytest.skip("needs node and the capture engine's browser")
    r = subprocess.run(["node", "-e", RUN, str(pw), str(JS), str(ROOT / "tests/fixtures/gravity-form.html")],
                       capture_output=True, text=True, encoding="utf-8", timeout=60)
    if r.returncode and "Executable doesn't exist" in r.stderr:
        pytest.skip("the capture engine's browser is not installed")
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def test_starred_dropdowns_are_required_and_a_hint_is_no_answer(seen):
    got = {f["label"]: (bool(f["required"]), bool(f["empty"])) for f in seen["fields"]}
    assert got == {"First name": (True, False), "Location": (True, True), "Which languages do you speak?": (True, True),
                   "Phone country": (False, False), "LinkedIn Profile": (False, True)}


def test_the_hidden_turnstile_is_seen_until_it_is_solved(seen):
    asked, waiting, silent, solved = seen["asked"], seen["waiting"], seen["silent"], seen["solved"]
    assert asked["captcha"] and asked["captchaKind"] == "turnstile" and asked["checkAsked"] and asked["captchaLater"] and not asked.get("captchaIdle")
    assert waiting["captcha"] and not waiting.get("checkAsked")
    assert not silent["captcha"] and silent["captchaIdle"] == "turnstile"       # nothing to see and nobody asks: no card
    assert not solved["captcha"] and solved["captchaSolved"]


def test_the_reason_names_the_fields_and_never_reads_as_maybe_sent():
    text = refusal(LEFT, ["This field is required"], True)
    assert text == "Submit refused: 2 required fields are empty (Location, Languages) and the verification check is not solved."
    assert not MAYBE_SENT_RE.search(text) and refusal(LEFT, []) == ""
    assert refusal([], ["Bad phone"]) == "Submit refused: Bad phone."


@pytest.mark.parametrize("left,check,status,title", [(LEFT, True, "question", "wants corrections"), ([], True, "captcha", "solve the verification check"),
                                                     ([], False, "handoff", "no confirmation page")])
def test_errors_that_stood_there_before_submit_still_mean_refused(tmp_path, left, check, status, title):
    errors = ["This field is required"]

    class Form:
        async def fields(self):
            return {"fields": left}

        async def run(self, name, *a):
            return {"errors": errors, "captcha": check, "checkAsked": check} if name == "form-summary" else {}

    async def no_wait(_s):
        pass
    tasks = TaskStore(tmp_path / "t.json")
    pb = Playbook(None, scripts=None, tasks=tasks, bot=None, answerer=None, person="person-a", row=1, job={}, target_id="T",
                  submit_allowed=True, sleep=no_wait)

    async def press(p):
        return {"clicked": True}, {"pressed": True, "errors": []}
    pb._press_submit = press
    out = asyncio.run(pb._submit(Form(), "https://careers.example.com/job"))
    (card,) = tasks.open()
    assert out.status == status and title in card["title"]
    assert (out.detail == "no confirmation") == (status == "handoff")        # only that one may have been sent


def test_a_refused_form_may_be_sent_later(tmp_path):
    a = Autopilot(tmp_path)
    a.final("person-a", 1)
    a.unsent("person-a", 1)
    assert not a.is_final("person-a", 1) and not Autopilot(tmp_path).is_final("person-a", 1)


def test_a_city_search_is_typed_anew_not_added_to_the_first_try():
    class Menu:
        text, all_, picked, shut = "", False, None, False

        async def select_all(self):
            self.all_ = True

        async def type_text(self, t):
            self.text, self.all_ = (t if self.all_ else self.text + t), False

        async def key(self, *_a):
            self.shut = True

        async def click_at(self, x, y):
            self.picked, self.shut = self.text, True

        async def run(self, name, *a):
            opts = [{"text": "Austin, Texas, United States", "x": 1, "y": 1, "inView": True}] if self.text == "Austin" else []
            return {"open": not self.shut, "esc": True, "options": opts}

    async def no_wait(_s):
        pass
    pb = Playbook(None, scripts=None, tasks=None, bot=None, answerer=None, person="person-a", row=1, job={}, target_id="T",
                  submit_allowed=True, sleep=no_wait)
    m = Menu()
    assert asyncio.run(pb._pick(m, "Austin, TX", {"city": "Austin", "state": "Texas", "abbr": "TX", "country": "United States"}))
    assert m.picked == "Austin"


def test_a_covered_tab_comes_to_the_front_before_a_dropdown_is_used():
    class Tab:
        hidden, fronts, keys = True, 0, 0

        async def run(self, name, *a):
            return {"open": self.hidden, "hidden": self.hidden or None, "esc": True}

        async def front(self):
            self.hidden, self.fronts = False, self.fronts + 1

        async def key(self, *_a):
            self.keys += 1

    async def no_wait(_s):
        pass
    pb = Playbook(None, scripts=None, tasks=None, bot=None, answerer=None, person="person-a", row=1, job={}, target_id="T",
                  submit_allowed=True, sleep=no_wait)
    t = Tab()
    asyncio.run(pb._close_menu(t))
    assert (t.fronts, t.keys) == (1, 0)
