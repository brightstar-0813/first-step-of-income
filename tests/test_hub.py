import pytest
from fastapi.testclient import TestClient

from fsoi import protocol as P
from fsoi.hub.app import create_app
from fsoi.hub.db import HubDB


@pytest.fixture
def setup():
    db = HubDB(":memory:")
    token = db.add_device("vps-1")
    return db, token, TestClient(create_app(db, admin_key="k"))


def test_token_stored_hashed(setup):
    db, token, _ = setup
    row = db._q("SELECT token_hash FROM devices")[0]
    assert token not in row["token_hash"] and db.check_token("vps-1", token)
    assert not db.check_token("vps-1", "wrong") and not db.check_token("nope", token)


def test_agent_rejected_with_bad_token(setup):
    _, _, client = setup
    with client.websocket_connect("/ws/agent") as ws:
        ws.send_text(P.make(P.HELLO, device_id="vps-1", token="bad", version=P.VERSION))
        assert P.parse(ws.receive_text())["type"] == P.ERROR


def test_agent_state_and_command(setup):
    db, token, client = setup
    with client.websocket_connect("/ws/agent") as ws:
        ws.send_text(P.make(P.HELLO, device_id="vps-1", token=token, version=P.VERSION, agent_version="t"))
        assert P.parse(ws.receive_text())["type"] == P.WELCOME
        ws.send_text(P.make(P.STATE, device_id="spoofed", ts=1.0, bots=[{"person": "person-a"}]))
        ws.send_text(P.make(P.EVENT, kind="test", text="hello"))
        devs = client.get("/api/devices").json()
        assert devs[0]["online"] and devs[0]["state"]["device_id"] == "vps-1"
        assert client.get("/api/events").json()[0]["text"] == "hello"
    assert client.post("/api/devices/vps-1/command", json={"action": "start_batch"}).status_code == 400
    assert client.post("/api/devices/vps-1/command", json={"action": "refresh"}).status_code == 409


def test_remote_ui_needs_admin_key(setup):
    db, _, _ = setup
    hub = create_app(db, admin_key="k").state.hub
    assert hub.is_admin("127.0.0.1", None)
    assert not hub.is_admin("100.64.0.5", None) and not hub.is_admin("100.64.0.5", "x")
    assert hub.is_admin("100.64.0.5", "k")


def test_tasks_frames_and_control_intent(setup):
    db, token, client = setup
    with client.websocket_connect("/ws/agent") as ws:
        ws.send_text(P.make(P.HELLO, device_id="vps-1", token=token, version=P.VERSION, agent_version="t"))
        assert P.parse(ws.receive_text())["type"] == P.WELCOME
        ws.send_text(P.make(P.TASK, task={"id": "Q1", "person": "person-a", "kind": "captcha", "status": "open",
                                          "title": "CAPTCHA", "created": 1.0}))
        ws.send_text(P.make(P.FRAME, target="T1", data="aGk=", w=10, h=10))
        ws.send_text(P.make(P.EVENT, kind="sync", text="x"))
        client.get("/api/events")                                    # let the hub read everything
        tasks = client.get("/api/tasks").json()
        assert tasks[0]["id"] == "Q1" and tasks[0]["device_id"] == "vps-1"
        assert client.get("/api/devices/vps-1/frame").json()["target"] == "T1"
        # control actions need the UI's intent header
        r = client.post("/api/devices/vps-1/command", json={"action": "bot.start", "args": {"person": "person-a"}})
        assert r.status_code == 403
        r = client.post("/api/devices/vps-1/tasks/Q1/answer", json={"answer": "Solved"})
        assert r.status_code == 403
    assert client.get("/api/tasks?status=open").json()[0]["id"] == "Q1"


def test_proxied_loopback_needs_key(tmp_path):
    from fsoi.hub.app import Hub
    from fsoi.hub.db import HubDB
    hub = Hub(HubDB(tmp_path / "h.sqlite"), "k")
    assert hub.is_admin("127.0.0.1", None, {})
    assert not hub.is_admin("127.0.0.1", None, {"x-forwarded-for": "1.2.3.4"})
    assert not hub.is_admin("127.0.0.1", None, {"tailscale-funnel-request": "?1"})
    assert hub.is_admin("127.0.0.1", "k", {"tailscale-funnel-request": "?1"})
    strict = Hub(HubDB(tmp_path / "s.sqlite"), "k", require_key=True)
    assert not strict.is_admin("127.0.0.1", None, {}) and strict.is_admin("127.0.0.1", "k", {})
    assert not Hub(HubDB(tmp_path / "e.sqlite"), "", require_key=True).is_admin("127.0.0.1", "", {})


def test_index_public_but_api_needs_key(tmp_path):
    from fastapi.testclient import TestClient
    from fsoi.hub.app import create_app
    from fsoi.hub.db import HubDB
    c = TestClient(create_app(HubDB(tmp_path / "h.db"), admin_key="k", require_key=True))
    r = c.get("/")
    assert r.status_code == 200 and "Sign in" in r.text and r.headers["x-frame-options"] == "DENY"
    assert c.get("/api/devices").status_code == 401
    assert c.get("/api/devices", headers={"x-fsoi-key": "k"}).status_code == 200


def test_agent_bot_state_keeps_full_attention(tmp_path):
    from fsoi.agent.botreader import ScriptLibrary
    src = ScriptLibrary(tmp_path).get("bot-state")   # tmp dir is empty: must come from fsoi/agent/js
    assert "slice(0,600)" in src and "slice(0,80)" not in src


def test_log_redacts_key(tmp_path):
    import logging
    from fsoi.hub.logredact import RedactKey, scrub_file
    r = logging.LogRecord("uvicorn.error", logging.INFO, "", 0, '%s - "WebSocket %s" [accepted]', ("1.2.3.4:0", "/ws/ui?key=SECRET123"), None)
    RedactKey().filter(r)
    assert "SECRET123" not in r.getMessage() and "key=<redacted>" in r.getMessage()
    f = tmp_path / "hub.log"
    f.write_text("GET /api/x?a=1&key=SECRET123 200\nok\n", encoding="utf-8")
    assert scrub_file(f) == 1 and "SECRET123" not in f.read_text(encoding="utf-8")


def test_brand_images_public_fixed_list(setup):
    _, _, c = setup
    r = c.get("/brand/icon-64.png")
    assert r.status_code == 200 and r.headers["content-type"] == "image/png"
    fav = c.get("/favicon.ico")
    assert fav.status_code == 200 and fav.headers["content-type"] == "image/gif" and fav.content[:4] == b"GIF8"
    assert c.get("/brand/star.gif").content == fav.content
    assert c.get("/brand/..%2Fapp.py").status_code == 404
    assert c.get("/brand/nope.png").status_code == 404


def test_agent_reconnects_over_a_dead_connection(setup):
    """The old connection died without the hub noticing: closing it raises, the new one must still get in."""
    _, token, client = setup
    dev = "vps-1"

    class Dead:
        async def close(self, code=1000):
            raise RuntimeError('Cannot call "send" once a close message has been sent.')

    client.app.state.hub.agents[dev] = Dead()
    with client.websocket_connect("/ws/agent") as ws:
        ws.send_text(P.make(P.HELLO, device_id=dev, token=token, version=P.VERSION, agent_version="t"))
        assert P.parse(ws.receive_text())["type"] == P.WELCOME
        assert not isinstance(client.app.state.hub.agents[dev], Dead)


def test_finished_tasks_are_cleared_and_open_ones_never(setup):
    db, _, client = setup
    for i in range(1, 9):
        db.save_task("vps-1", {"id": f"Q{i}", "kind": "mail" if i == 8 else "question", "status": "open" if i == 1 else "done", "created": float(i)})
    ids = lambda q="": [t["id"] for t in client.get(f"/api/tasks{q}").json()]
    assert ids("?limit=3") == ["Q1", "Q8", "Q7"]     # the oldest, but open: always there
    assert client.post("/api/tasks/clear", json={}).status_code == 403
    go = {"X-FSOI-Intent": "user"}
    assert client.post("/api/tasks/clear", json={"kinds": ["mail"]}, headers=go).json() == {"cleared": 1} and "Q8" not in ids()
    assert client.post("/api/tasks/clear", json={}, headers=go).json() == {"cleared": 6} and ids() == ["Q1"]
    assert len(ids("?status=cleared")) == 7          # nothing is deleted
