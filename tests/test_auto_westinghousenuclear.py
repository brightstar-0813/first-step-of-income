"""SuccessFactors career sites: a posting with a job search above it is left through its Apply link, once."""
import asyncio

import pytest

from fsoi.agent.playbook import Playbook
from fsoi.agent.tasks import TaskStore

JOB = "https://careers.x.test/job/Principal-Architect/1460636200/"
APPLY = "https://careers.x.test/talentcommunity/apply/1460636200/?locale=en_US"


async def no_wait(_s):
    return None


@pytest.mark.parametrize("follow,went", [
    ({JOB: APPLY}, [APPLY]),
    ({JOB: APPLY, APPLY: APPLY}, [APPLY]),       # the same link again is not followed forever
    ({}, [])])                                   # no clear link: the page stays as it is
def test_a_posting_with_a_search_box_leads_to_its_form(tmp_path, follow, went):
    class Posting:
        at, gone = JOB, []

        async def run(self, name, *a):
            if name == "job-links":                      # no list of jobs here
                return {"links": []}
            assert name == "form-summary"
            return {"url": self.at, "inputs": 3, "follow": follow.get(self.at)}

        async def click(self, **q):                  # its button sends the form on; the address alone leads to the front page
            assert q["css"] == "a.dialogApplyBtn"
            self.at = follow[self.at]
            self.gone = [*self.gone, self.at]

        async def url(self):
            return self.at
    p = Posting()
    pb = Playbook(None, scripts=None, tasks=TaskStore(tmp_path / "t.json"), bot=None, answerer=None, person="test-person", row=1,
                  job={"link": JOB, "company": "Acme"}, target_id="T", submit_allowed=True, sleep=no_wait)
    assert asyncio.run(pb._open_form(p)) is None
    assert p.gone == went and len(pb.steps) == len(went)
