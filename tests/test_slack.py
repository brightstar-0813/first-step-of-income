"""Slack alerts: one message for each new card, no details, and the webhook address never in the log."""
import asyncio

from fsoi.agent.slack import Alerts

HOOK = "https://hooks.slack.com/services/T000/B000/xyz"
CARD = {"id": "Q1", "kind": "captcha", "title": "Row 5 · <Acme> · Engineer: CAPTCHA", "detail": "US Citizen", "created": 0}


def make(tmp_path, post, hook=HOOK, now=1000):
    return Alerts(tmp_path, hook, clock=lambda: now, post=post)


def test_each_card_is_announced_once_and_also_after_a_restart(tmp_path):
    out = []
    a = make(tmp_path, lambda url, text: out.append((url, text)))
    assert asyncio.run(a.tick([CARD])) == 1 and asyncio.run(a.tick([CARD])) == 0
    assert out[0][0] == HOOK and "&lt;Acme&gt;" in out[0][1] and "US Citizen" not in out[0][1]
    assert asyncio.run(make(tmp_path, lambda *x: out.append(x)).tick([CARD, {**CARD, "id": "Q2"}])) == 1 and len(out) == 2


def test_a_card_that_just_opened_waits_and_a_failed_send_is_tried_again(tmp_path, caplog):
    def broken(url, text):
        raise OSError(url)
    a = make(tmp_path, broken)
    assert asyncio.run(a.tick([{**CARD, "created": 990}])) == 0 and not caplog.text
    assert asyncio.run(a.tick([CARD])) == 0 and "xyz" not in caplog.text and a.due([CARD])


def test_only_slack_gets_the_alerts(tmp_path):
    for hook in ("", "https://example.com/services/T0/B0/x"):
        assert asyncio.run(make(tmp_path, lambda *x: 1 / 0, hook).tick([CARD])) == 0


def test_the_question_list_is_announced_once_a_day(tmp_path):
    out, now = [], [100000]
    a = Alerts(tmp_path, HOOK, clock=lambda: now[0], post=lambda *x: out.append(x))
    card = {**CARD, "key": "p:facts"}
    asyncio.run(a.tick([card])), asyncio.run(a.tick([card]))
    assert len(out) == 1
    now[0] += 86400
    asyncio.run(a.tick([card]))
    assert len(out) == 2
