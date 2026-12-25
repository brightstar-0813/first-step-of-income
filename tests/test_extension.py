import asyncio

from fsoi.agent.cdp import CDPError
from fsoi.agent.extension import ExtensionKeeper

EXT = "hhnemkpgmlfjhnclmlfbocblcnelhboo"
POPUP = f"chrome-extension://{EXT}/popup.html?ctx=window"


class FakeCDP:
    def __init__(self, loaded=True, load_id=EXT, has_domain=True):
        self.loaded, self.load_id, self.has_domain = loaded, load_id, has_domain
        self.calls = []

    async def send(self, method, params=None, **kw):
        self.calls.append((method, params))
        if method == "Extensions.getExtensions":
            if not self.has_domain:
                raise CDPError("'Extensions.getExtensions' wasn't found")
            return {"extensions": [{"id": EXT}] if self.loaded else []}
        if method == "Extensions.loadUnpacked":
            self.loaded = True
            return {"id": self.load_id}
        return {}


def page(url, ctx="A", tid="t1"):
    return {"type": "page", "url": url, "browserContextId": ctx, "targetId": tid}


def run(keeper, cdp, targets):
    return asyncio.run(keeper.ensure(cdp, targets))


def methods(cdp):
    return [m for m, _ in cdp.calls]


def test_loaded_with_window_does_nothing():
    cdp = FakeCDP(loaded=True)
    r = run(ExtensionKeeper(EXT, "C:/bot"), cdp, [page(POPUP)])
    assert r.loaded and not r.reloaded and not r.window_opened
    assert methods(cdp) == ["Extensions.getExtensions"]       # never reloads a loaded bot


def test_dropped_bot_is_loaded_and_blocked_window_reopened():
    cdp = FakeCDP(loaded=False)
    r = run(ExtensionKeeper(EXT, "C:/bot"), cdp, [page(POPUP, tid="old")])
    assert r.reloaded and r.window_opened
    assert methods(cdp) == ["Extensions.getExtensions", "Extensions.loadUnpacked",
                            "Target.closeTarget", "Target.createTarget"]
    assert cdp.calls[1][1] == {"path": "C:/bot"}


def test_loaded_without_window_opens_one():
    cdp = FakeCDP(loaded=True)
    r = run(ExtensionKeeper(EXT, "C:/bot"), cdp, [page("https://outlook.live.com/")])
    assert r.window_opened and methods(cdp)[-1] == "Target.createTarget"
    assert cdp.calls[-1][1] == {"url": POPUP, "newWindow": False}      # next to the open tabs, not in a window of its own


def test_no_other_page_opens_a_new_window():
    for targets in ([], [page(POPUP, tid="old")]):                     # the old, blocked bot page is closed first
        cdp = FakeCDP(loaded=False)
        assert run(ExtensionKeeper(EXT, "C:/bot"), cdp, targets).window_opened
        assert cdp.calls[-1] == ("Target.createTarget", {"url": POPUP, "newWindow": True})


def test_several_profiles_open_skips():
    cdp = FakeCDP(loaded=False)
    r = run(ExtensionKeeper(EXT, "C:/bot"), cdp, [page("https://a/", "A"), page("https://b/", "B", "t2")])
    assert r.skipped and not r.reloaded and methods(cdp) == ["Extensions.getExtensions"]


def test_wrong_folder_id_is_an_error_and_no_window():
    cdp = FakeCDP(loaded=False, load_id="someotherid")
    r = run(ExtensionKeeper(EXT, "C:/wrong"), cdp, [])
    assert r.error and not r.window_opened


def test_rate_limited_and_auto_load_off():
    cdp = FakeCDP(loaded=False)
    k = ExtensionKeeper(EXT, "C:/bot", auto_load=False)
    r = run(k, cdp, [])
    assert r.loaded is False and not r.reloaded
    k2 = ExtensionKeeper(EXT, "C:/bot")
    run(k2, FakeCDP(loaded=True), [])                          # opens a window -> sets the timer
    cdp3 = FakeCDP(loaded=True)
    r3 = run(k2, cdp3, [])
    assert not r3.window_opened and methods(cdp3) == ["Extensions.getExtensions"]


def test_missing_cdp_domain_is_unknown_not_reload():
    cdp = FakeCDP(has_domain=False)
    r = run(ExtensionKeeper(EXT, "C:/bot", open_window=False), cdp, [])
    assert r.loaded is None and not r.reloaded


def test_builtin_extension_context_is_not_a_second_profile():
    cdp = FakeCDP(loaded=False)
    sw = {"type": "service_worker", "url": "chrome-extension://glbjnfimcajjenihimblfaponejbkoph/background.js",
          "browserContextId": "X", "targetId": "sw"}
    r = run(ExtensionKeeper(EXT, "C:/bot"), cdp, [page("https://a/", "A"), sw])
    assert not r.skipped and r.reloaded
