"""Agent config: %LOCALAPPDATA%\\FirstStepOfIncome\\agent.toml (never in the repo — it holds the device token)."""
from __future__ import annotations

import os
import tomllib
from dataclasses import dataclass, field
from pathlib import Path

# Fixed by the "key" in the bot manifest: the same id from any folder or machine.
BOT_EXTENSION_ID = "hhnemkpgmlfjhnclmlfbocblcnelhboo"
# The bot copy bundled with the platform (python -m fsoi bidbot-sync writes it).
BUNDLED_BOT_PATH = str(Path(__file__).resolve().parents[2] / "bid-bot")


def data_dir() -> Path:
    if os.environ.get("FSOI_HOME"):
        return Path(os.environ["FSOI_HOME"])
    if os.name != "nt":
        return Path.home() / ".local" / "share" / "FirstStepOfIncome"
    return Path(os.environ.get("LOCALAPPDATA", ".")) / "FirstStepOfIncome"


@dataclass
class AgentConfig:
    device_id: str = "vps-1"
    hub_url: str = ""              # ws://<hub tailscale ip>:8790/ws/agent ; empty = standalone
    token: str = ""
    self_fix: str = "off"          # off | propose | live: Claude teaches the agent forms it could not do (selffix.py)
    slack_webhook: str = ""        # secret: Slack gets one message for every card that waits for the user
    hub_link: str = ""             # the hub's address for the link in those messages
    enabled_persons: list[str] = field(default_factory=list)
    extension_id: str = BOT_EXTENSION_ID
    scripts_dir: str = ""          # optional extra CDP scripts folder; the agent ships its own (fsoi/agent/js)
    chrome_user_data: str = ""     # empty = default Chrome User Data dir
    poll_seconds: float = 30.0
    bot_path: str = BUNDLED_BOT_PATH   # unpacked bot folder (loaded if Chrome dropped it); default = bundled copy
    auto_load_extension: bool = True
    open_bot_window: bool = True
    orchestrator_default: str = "observe"      # off | observe | drive  (per person: orchestrator.set)
    capture: list = field(default_factory=list)  # [[capture]] name, dir, cmd?, csv?
    llm: dict = field(default_factory=dict)      # [llm] provider, openai_model, anthropic_model, codex_cmd
    home: Path = field(default_factory=data_dir)

    @property
    def tasks_file(self) -> Path:
        return self.home / "tasks.json"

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
            if hasattr(cfg, k) and k not in ("home", "capture", "llm"):
                setattr(cfg, k, v)
        cfg.capture = list(raw.get("capture") or [])
        cfg.llm = dict(raw.get("llm") or {})
    cfg.token = os.environ.get("FSOI_DEVICE_TOKEN", cfg.token)
    return cfg
