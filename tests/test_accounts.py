"""Accounts on employers' Workday sites: only there, one saved random password each, and no endless sign-ins."""
import asyncio

import pytest

from fsoi.agent.accounts import Accounts, new_password, sf_site, site_of
from fsoi.agent.answers import Answerer, Facts
from fsoi.agent.playbook import Playbook
from fsoi.agent.tasks import TaskStore

SITE = "acme.wd5.myworkdayjobs.com"
URL = f"https://{SITE}/Careers/job/Remote/Engineer_R1/apply/applyManually"


class Vault(dict):
    def write(self, name, user, secret):
        self[name] = (user, secret)

    def read(self, name):
        return self.get(name)


class Site:
    """A sign-up page: what is typed where, and what the site does on its two buttons."""

    def __init__(self, on_make="in", on_sign="in", said=""):
        self.view, self.box, self.typed, self.pressed, self.said, self.on = "make", "", {}, [], said, {"make": on_make, "sign": on_sign}

    def has(self, name):
        return name in {"make": ("email", "password", "verifyPassword", "createAccountSubmitButton", "signInLink", "createAccountCheckbox"),
                        "sign": ("email", "password", "signInSubmitButton", "createAccountLink"), "in": ()}[self.view]

    async def locate(self, css):
        return {"found": self.has(css.split('"')[1]), "checked": False}

    async def click(self, css):
        name = css.split('"')[1]
        if not self.has(name):
            return {"found": False}
        self.box = name
        if name in ("signInLink", "createAccountLink"):
            self.view = "sign" if name == "signInLink" else "make"
        if name.endswith("SubmitButton"):
            self.pressed.append(name)
            self.view, said = {"in": ("in", ""), "mail": ("sign", "An email has been sent to you. Please verify your account."),
                               "sign": ("sign", ""), "no": (self.view, "Wrong email or password"), "exists": ("make", "This account already exists")}[self.on[self.view]]
            self.said = said
        return {"found": True, "clicked": True}

    async def select_all(self):
        pass

    async def type_text(self, text):
        self.typed[self.box] = text

    async def url(self):
        return URL

    async def run(self, name, *a):
        return {"text": self.said} if name == "page-text" else {"inputs": 5, "account": None if self.view == "in" else True}


def book(tmp_path, vault, confirm=False):
    async def now(s):
        pass
    acc = Accounts(tmp_path, "p", vault)
    facts = Facts({"profile": {"email": "test@example.test"}})
    pb = Playbook(None, scripts=None, tasks=TaskStore(tmp_path / "t.json"), bot=None, answerer=Answerer(facts), person="p", row=1,
                         job={}, target_id="T", submit_allowed=True, sleep=now, accounts=acc)

    async def confirmed(p, site):                     # the link in the mail
        if confirm and "mail" in p.said:
            p.said = ""
            return True
        return False
    pb._confirm = confirmed
    return acc, pb


def go(tmp_path, site, vault, confirm=False):
    acc, pb = book(tmp_path, vault, confirm)
    return acc, pb, asyncio.run(pb._account(site, URL))


def test_only_workday_sites_and_strong_passwords():
    assert site_of(URL) == SITE
    for no in ("https://jobicy.com/register", "https://www.linkedin.com/signup", "https://myworkdayjobs.com.evil.test/x",
               f"http://{SITE}/x", "https://evil.test/acme.wd5.myworkdayjobs.com"):
        assert site_of(no) is None
    a, b = new_password(), new_password()
    assert a != b and len(a) == 20 and any(c.isdigit() for c in a) and any(c.isupper() for c in a) and any(not c.isalnum() for c in a)


def test_makes_an_account_and_keeps_the_login_out_of_files(tmp_path):
    site, vault = Site(), Vault()
    acc, pb, out = go(tmp_path, site, vault)
    email, pw = acc.login(SITE)
    assert out is None and email == "test@example.test" and site.pressed == ["createAccountSubmitButton"]
    assert site.typed["password"] == site.typed["verifyPassword"] == pw and site.typed["email"] == email
    assert acc.info(SITE)["state"] == "signed in"
    assert all(pw not in f.read_text(encoding="utf-8") for f in tmp_path.iterdir()) and pw not in str(pb.steps)


def test_waits_for_the_mail_then_signs_in_with_the_same_login(tmp_path):
    site, vault = Site(on_make="mail"), Vault()
    acc, pb, out = go(tmp_path, site, vault)
    assert out.detail == "waits for its e-mail" and "open that link" in pb.tasks.open()[0]["detail"].lower()
    pw = acc.login(SITE)[1]
    site.said = ""                                    # the user opened the link
    _, _, out = go(tmp_path, site, vault)
    assert out is None and site.pressed[-1] == "signInSubmitButton" and site.pressed.count("createAccountSubmitButton") == 1
    assert acc.login(SITE)[1] == pw


def test_sign_in_right_after_the_sign_up(tmp_path):
    site = Site(on_make="sign")
    _, _, out = go(tmp_path, site, Vault())
    assert out is None and site.pressed == ["createAccountSubmitButton", "signInSubmitButton"]


def test_stops_before_the_site_locks_the_account(tmp_path):
    site, vault = Site(on_make="sign", on_sign="no"), Vault()
    for _ in range(4):
        acc, _, out = go(tmp_path, site, vault)
        assert out.status == "handoff"
    assert site.pressed.count("signInSubmitButton") == 2 and acc.info(SITE)["fails"] == 2


def test_an_account_of_the_user_is_left_to_the_user(tmp_path):
    _, _, out = go(tmp_path, Site(on_make="exists"), Vault())
    assert out.detail == "has an account already"
    waiting = Site(said="An email has been sent to you. Please verify your account.")
    vault = Vault()
    (tmp_path / "b").mkdir()
    acc, _, out = go(tmp_path / "b", waiting, vault)
    assert out.detail == "waits for its e-mail" and waiting.pressed == [] and not vault


def test_confirms_its_account_through_the_mail_and_signs_in(tmp_path):
    site = Site(on_make="mail")
    _, _, out = go(tmp_path, site, Vault(), confirm=True)
    assert out is None and site.pressed == ["createAccountSubmitButton", "signInSubmitButton"]


def test_the_bot_signs_in_to_an_account_it_made(tmp_path):
    site, vault = Site(said="An email has been sent to you. Please verify your account."), Vault()
    acc, pb = book(tmp_path, vault, confirm=True)
    calls = []

    async def bot_login(p):
        calls.append(1)
        return True
    pb._bot_sign_in = bot_login
    assert asyncio.run(pb._account(site, URL)) is None
    assert asyncio.run(pb._account(site, URL)) is None                # signed out later: no second account
    assert acc.info(SITE)["state"] == "bot" and len(calls) == 2 and site.pressed == [] and not vault


def test_a_site_that_first_asks_how_to_sign_in(tmp_path):
    class Choice(Site):
        """Etsy: Apple, Google, LinkedIn or e-mail, under a cookie notice."""
        chosen = ()

        def has(self, name):
            return name in ("SignInWithEmailButton", "legalNoticeDeclineButton") and name not in self.chosen if self.view == "ways" else super().has(name)

        async def click(self, css):
            hit, name = await super().click(css), css.split('"')[1]
            if hit["found"] and name in ("SignInWithEmailButton", "legalNoticeDeclineButton"):
                self.chosen = (*self.chosen, name)
                self.view = "sign" if name == "SignInWithEmailButton" else self.view
            return hit
    site = Choice()
    site.view = "ways"
    acc, pb, out = go(tmp_path, site, Vault())
    assert out is None and site.chosen == ("legalNoticeDeclineButton", "SignInWithEmailButton")
    assert site.pressed == ["createAccountSubmitButton"] and acc.info(SITE)["state"] == "signed in"


@pytest.mark.parametrize("files,left", [(["R.pdf"] * 3, 1), (["R.pdf"], 1), (["R.pdf", "Letter.pdf"], 2), (["Other.pdf"] * 2, 2)])
def test_only_extra_copies_of_the_resume_are_removed(tmp_path, monkeypatch, files, left):
    import fsoi.agent.playbook as mod
    monkeypatch.setattr(mod, "row_resume", lambda job, **k: "C:/jobs/1/R.pdf")
    files = list(files)

    class Upload:
        async def run(self, name, *a):
            return {"sameFiles": {"name": files[0], "n": len(files)} if len(files) > 1 and len(set(files)) == 1 else None}

        async def click(self, css, settle):
            files.pop(0)
            return {"clicked": True}
    _, pb = book(tmp_path, Vault())
    asyncio.run(pb._once(Upload()))
    assert len(files) == left


SF = "https://career4.successfactors.com/careers?company=AcmeP&site=&lang=en_US"


class SfSite:
    """SuccessFactors: a page to sign in, one to sign up; ``ok`` = the site takes what is sent."""

    def __init__(self, ok=True, said=""):
        self.view, self.box, self.typed, self.pressed, self.ok, self.said, self.read = "sign", "", {}, [], ok, said, False

    def has(self, css):
        up = ("fbclc_userName", "fbclc_emailConf", "fbclc_pwd", "fbclc_pwdConf", "fbclc_fName", "fbclc_lName", "fbclc_createAccountButton", "dataPrivacyId")
        name = css.strip('[]#').removeprefix("id=").strip('"')
        return name in {"make": up, "sign": ("username", "password"), "in": ()}[self.view]

    async def locate(self, css):
        return {"found": self.has(css)}

    async def click(self, css, text="", settle=0):
        if text:
            if "create an account" in text:
                self.view = "make"
            elif "accept" in text:
                self.read = True
            elif css == "button":
                self.pressed.append("sign")
                self.view = "in" if self.ok else self.view
            else:
                self.view = "sign"
            return {"found": True, "clicked": True}
        if not self.has(css):
            return {"found": False}
        self.box = css.strip('[]#').removeprefix("id=").strip('"')
        if self.box == "fbclc_createAccountButton":
            self.pressed.append("make")
            self.view = "in" if self.ok and self.read else self.view
        return {"found": True, "clicked": True}

    async def select_all(self):
        pass

    async def type_text(self, text):
        self.typed[self.box] = text

    async def fields(self):
        return {"fields": [{"i": 0, "kind": "select", "label": "Country/Region of Residence:*"}]}

    async def run(self, name, *a):
        return {"text": self.said} if name == "page-text" else {"inputs": 5, "account": None if self.view == "in" else True}


def sf(tmp_path, site, vault):
    acc, pb = book(tmp_path, vault)
    pb.answerer.facts.data.update(profile={"email": "test@example.test", "name": "Test Person", "location": "New York, United States"}, state="New York")

    async def apply(p, f, ans):
        p.typed["country"] = ans.value
        return True
    pb._apply = apply
    return acc, pb, asyncio.run(pb._sf_account(site, sf_site(SF), SF))


def test_successfactors_accounts_belong_to_one_employer():
    assert sf_site(SF) == "career4.successfactors.com/AcmeP"
    for no in ("https://career4.successfactors.com/careers", "https://career4.successfactors.com.evil.test/careers?company=AcmeP",
               "http://career4.successfactors.com/careers?company=AcmeP", "https://career4.successfactors.com/careers?company=../x", URL):
        assert sf_site(no) is None


def test_successfactors_signs_up_once_and_signs_in_later(tmp_path):
    site, vault = SfSite(), Vault()
    acc, pb, out = sf(tmp_path, site, vault)
    pw = acc.login("career4.successfactors.com/AcmeP")[1]
    assert out is None and site.pressed == ["make"] and site.read and len(pw) <= 18
    assert site.typed["fbclc_pwd"] == site.typed["fbclc_pwdConf"] == pw and site.typed["country"] == "United States" and site.typed["fbclc_lName"] == "Person"
    assert all(pw not in f.read_text(encoding="utf-8") for f in tmp_path.iterdir()) and pw not in str(pb.steps)
    again = SfSite()
    _, _, out = sf(tmp_path, again, vault)
    assert out is None and again.pressed == ["sign"] and again.typed["password"] == pw


def test_successfactors_stops_when_the_address_is_known_or_the_login_is_refused(tmp_path):
    _, _, out = sf(tmp_path, SfSite(ok=False, said="This e-mail address is already registered"), Vault())
    assert out.detail == "has an account already"
    vault = Vault()
    acc, _, _ = sf(tmp_path / "b" if (tmp_path / "b").mkdir() is None else None, SfSite(), vault)
    for _ in range(3):
        bad = SfSite(ok=False)
        _, _, out = sf(tmp_path / "b", bad, vault)
        assert out.detail == "the sign-in does not work"
    assert bad.pressed == []                          # after two refusals nothing is typed any more
