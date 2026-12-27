"""The live view: pictures of the current application only, and never of LinkedIn."""
import asyncio

import pytest

from fsoi.agent.guards import GuardViolation
from fsoi.agent.liveview import LiveView


class Cdp:
    def __init__(self, url="https://jobs.example.com/a"):
        self.url, self.sent = url, []

    async def attach(self, t):
        return "s"

    async def detach(self, s):
        self.sent.append("detach")

    async def evaluate(self, sid, js, timeout=0):
        return self.url if "href" in js else [800, 600]

    async def send(self, method, params=None, session_id=None):
        self.sent.append(method)
        return {"data": "AAAA"}


def view(cdp, now):
    async def find():
        return now
    return LiveView(find, lambda: cdp, None)


def test_a_picture_of_the_current_form_without_touching_it():
    c = Cdp()
    f = asyncio.run(view(c, ("T1", "Row 5 · Acme")).shot())
    assert f["data"] == "AAAA" and f["live"] and f["label"] == "Row 5 · Acme"
    assert c.sent == ["Page.captureScreenshot", "detach"]


def test_nothing_to_show_and_never_linkedin():
    assert asyncio.run(view(Cdp(), None).shot())["data"] == ""
    c = Cdp("https://www.linkedin.com/jobs")
    with pytest.raises(GuardViolation):
        asyncio.run(view(c, ("T1", "x")).shot())
    assert "Page.captureScreenshot" not in c.sent
