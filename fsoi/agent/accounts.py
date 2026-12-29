"""Accounts the agent makes for a person on employers' Workday, SuccessFactors and Paycom sites (``create_accounts = true`` in the facts).

One random password per site. It is kept in Windows Credential Manager under ``FSOI:<person>:<site>`` and nowhere else:
never in a log, a card, the hub or a file. ``accounts.json`` holds only site, state and failed sign-ins.
To see one: ``python -m fsoi.agent.accounts <person>`` lists the sites, ``... <person> <site> --show`` prints the login.
"""
from __future__ import annotations

import ctypes
import json
import os
import re
import secrets
import string
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlparse

MAX_FAILS = 2                    # wrong sign-ins before the agent stops: the site would lock the account
SITE_RE = re.compile(r"^[a-z0-9-]+\.wd\d+\.myworkdayjobs\.com$")
SF_RE = re.compile(r"^career\d*\.(successfactors\.(com|eu)|sapsf\.com)$")


def site_of(url: str) -> str | None:
    """The Workday site of an address; None = a page the agent makes no account on."""
    u = urlparse(url or "")
    name = (u.hostname or "").lower()
    return name if u.scheme == "https" and SITE_RE.match(name) else None


def sf_form(url: str) -> bool:
    return bool(SF_RE.match((urlparse(url or "").hostname or "").lower()))


def sf_site(url: str) -> str | None:
    """SuccessFactors (user, 2026-12-28): many employers share one host, and each has accounts of its own."""
    u = urlparse(url or "")
    name, company = (u.hostname or "").lower(), (parse_qs(u.query).get("company") or [""])[0]
    return f"{name}/{company}" if u.scheme == "https" and SF_RE.match(name) and re.fullmatch(r"[A-Za-z0-9_-]{2,40}", company) else None


def pc_site(url: str) -> str | None:
    """Paycom (user, 2026-12-28): one host for all employers; the long key in the path tells them apart."""
    u = urlparse(url or "")
    m = re.search(r"/portal/([0-9a-f]{32})(/|$)", u.path, re.I)
    return f"www.paycomonline.net/{m[1].lower()}" if m and u.scheme == "https" and u.hostname == "www.paycomonline.net" else None


def new_password(length: int = 20) -> str:
    kinds = (string.ascii_lowercase, string.ascii_uppercase, string.digits, "!@#%*-_+")
    while True:
        pw = "".join(secrets.choice("".join(kinds)) for _ in range(length))
        if all(any(c in k for c in pw) for k in kinds):
            return pw


class _Cred(ctypes.Structure):
    _fields_ = [("Flags", ctypes.c_uint32), ("Type", ctypes.c_uint32), ("TargetName", ctypes.c_wchar_p), ("Comment", ctypes.c_wchar_p),
                ("LastWritten", ctypes.c_uint64), ("BlobSize", ctypes.c_uint32), ("Blob", ctypes.c_void_p), ("Persist", ctypes.c_uint32),
                ("AttributeCount", ctypes.c_uint32), ("Attributes", ctypes.c_void_p), ("TargetAlias", ctypes.c_wchar_p), ("UserName", ctypes.c_wchar_p)]


class WindowsVault:
    """Generic credentials of the signed-in Windows user, on this computer only."""

    def __init__(self):
        self.api = ctypes.WinDLL("advapi32", use_last_error=True)
        self.api.CredFree.argtypes = [ctypes.c_void_p]

    def write(self, name: str, user: str, secret: str) -> None:
        raw = secret.encode("utf-16-le")
        buf = ctypes.create_string_buffer(raw, len(raw))
        cred = _Cred(Type=1, TargetName=name, UserName=user, BlobSize=len(raw), Blob=ctypes.cast(buf, ctypes.c_void_p), Persist=2)
        if not self.api.CredWriteW(ctypes.byref(cred), 0):
            raise OSError(f"Credential Manager did not save the login (error {ctypes.get_last_error()})")

    def read(self, name: str) -> tuple[str, str] | None:
        out = ctypes.POINTER(_Cred)()
        if not self.api.CredReadW(ctypes.c_wchar_p(name), 1, 0, ctypes.byref(out)):
            return None
        try:
            c = out.contents
            return c.UserName or "", ctypes.string_at(c.Blob, c.BlobSize).decode("utf-16-le")
        finally:
            self.api.CredFree(out)


class Accounts:
    def __init__(self, home: Path, person: str, vault=None):
        self.path, self.person = Path(home) / "accounts.json", person
        self.vault = WindowsVault() if vault is None else vault

    def _name(self, site: str) -> str:
        return f"FSOI:{self.person}:{site}"

    def _all(self) -> dict:
        try:
            return json.loads(self.path.read_text(encoding="utf-8"))
        except (FileNotFoundError, ValueError):
            return {}

    def info(self, site: str) -> dict:
        return (self._all().get(self.person) or {}).get(site) or {}

    def note(self, site: str, **kw) -> None:
        data = self._all()
        data.setdefault(self.person, {}).setdefault(site, {}).update(kw)
        tmp = self.path.with_suffix(f".{os.getpid()}.tmp")
        tmp.write_text(json.dumps(data, indent=1), encoding="utf-8")
        os.replace(tmp, self.path)

    def login(self, site: str) -> tuple[str, str] | None:
        return self.vault.read(self._name(site))

    def new(self, site: str, email: str, length: int = 20) -> tuple[str, str]:
        """A fresh login, saved before it is typed anywhere: an account nobody can open must not exist."""
        self.vault.write(self._name(site), email, new_password(length))
        self.note(site, state="started", fails=0)
        got = self.login(site)
        if not got or got[0] != email:
            raise OSError("Credential Manager did not keep the login")
        return got

    def sites(self) -> dict:
        return self._all().get(self.person) or {}


def main(argv: list[str]) -> int:
    from .config import data_dir
    if not argv:
        print(__doc__)
        return 2
    acc = Accounts(data_dir(), argv[0])
    if len(argv) == 1:
        for site, x in acc.sites().items():
            print(f"{site}  {x.get('state', '')}")
        return 0
    got = acc.login(argv[1])
    print("no login saved" if not got else f"{got[0]}  {got[1] if '--show' in argv else '(--show prints the password)'}")
    return 0 if got else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
