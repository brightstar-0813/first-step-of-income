"""Locate the user's running Chrome (remote debugging already on, port in DevToolsActivePort)."""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


def default_user_data_dir() -> Path:
    if os.name != "nt":
        return Path.home() / ".config" / "google-chrome"
    return Path(os.environ.get("LOCALAPPDATA", "")) / "Google" / "Chrome" / "User Data"


@dataclass(frozen=True)
class DevToolsEndpoint:
    port: int
    browser_path: str

    @property
    def ws_url(self) -> str:
        return f"ws://127.0.0.1:{self.port}{self.browser_path}"


def read_active_port(user_data_dir: Path | None = None) -> DevToolsEndpoint:
    """Parse ``DevToolsActivePort``: line 1 = port, line 2 = ``/devtools/browser/<uuid>``."""
    path = (user_data_dir or default_user_data_dir()) / "DevToolsActivePort"
    try:
        lines = path.read_text(encoding="utf-8").split()
    except FileNotFoundError:
        raise RuntimeError(f"Chrome remote debugging is off ({path} missing)") from None
    if len(lines) < 2 or not lines[0].isdigit() or not lines[1].startswith("/devtools/browser/"):
        raise RuntimeError(f"unexpected DevToolsActivePort content in {path}")
    return DevToolsEndpoint(int(lines[0]), lines[1])
