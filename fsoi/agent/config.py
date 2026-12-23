"""Agent config: %LOCALAPPDATA%\\FirstStepOfIncome\\agent.toml (never in the repo — it holds the device token)."""
from __future__ import annotations

import os
import tomllib
from dataclasses import dataclass, field
from pathlib import Path

BOT_EXTENSION_ID = "jkhoiaahamddiojkmhhpnnjnkdjiiigj"


def data_dir() -> Path:
    return Path(os.environ.get("FSOI_HOME") or Path(os.environ.get("LOCALAPPDATA", ".")) / "FirstStepOfIncome")


@dataclass
class AgentConfig:
    device_id: str = "vps-1"
    hub_url: str = ""              # ws://<hub tailscale ip>:8790/ws/agent ; empty = standalone
    token: str = ""
    enabled_persons: list[str] = field(default_factory=list)
    extension_id: str = BOT_EXTENSION_ID
    scripts_dir: str = r"C:\apply-control\scripts\cdp"
    chrome_user_data: str = ""     # empty = default Chrome User Data dir
    poll_seconds: float = 30.0
    bot_path: str = r"C:\brightstar-bid-bot"   # unpacked bot folder (reloaded if Chrome dropped it)
    auto_load_extension: bool = True
    open_bot_window: bool = True
    home: Path = field(default_factory=data_dir)

    @property
    def lock_dir(self) -> Path:
        return self.home / "locks"

    @property
    def state_file(self) -> Path:
        return self.home / "agent-state.json"


def load(path: Path | None = None) -> AgentConfig:
    path = path or data_dir() / "agent.toml"
    cfg = AgentConfig()
    if path.exists():
        raw = tomllib.loads(path.read_text(encoding="utf-8-sig"))
        for k, v in raw.get("agent", raw).items():
            if hasattr(cfg, k) and k != "home":
                setattr(cfg, k, v)
    cfg.token = os.environ.get("FSOI_DEVICE_TOKEN", cfg.token)
    return cfg
