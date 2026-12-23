"""LLM gateway — the user picks the engine (agent.toml ``[llm] provider``), keys come from env only.

provider:
  ``follow-bot`` (default) — same engine as the bot's AI engine setting (storage ``ai_provider``):
      openai → openai, claudeApi / claude → anthropic, codex → codex-cli, chatgpt (web tab) → first
      configured of anthropic / openai / codex-cli
  ``openai``     OPENAI_API_KEY      (model ``openai_model``)
  ``anthropic``  ANTHROPIC_API_KEY   (model ``anthropic_model``)
  ``codex-cli``  ``codex exec`` subprocess (the Codex CLI's own login)
  ``none``       no LLM: open questions go to the user as tasks

Only open questions (why this role, describe your experience) are ever sent, with the job text and
the person's own summary. Backbone facts never come from here (see ``fsoi.agent.answers``).
"""
from __future__ import annotations

import os
import shutil
import subprocess
from dataclasses import dataclass

import httpx

BOT_MAP = {"openai": "openai", "claudeApi": "anthropic", "claude": "anthropic", "codex": "codex-cli"}

SYSTEM = ("You write short, specific answers to job application questions for the applicant described. "
          "Use only facts from the applicant summary and the job text; never invent employers, titles, "
          "dates, degrees, certifications, numbers of years, clearances or personal data. "
          "Plain text, first person, no greeting, no placeholders. 2–5 sentences unless the question asks for less.")


@dataclass
class LLMConfig:
    provider: str = "follow-bot"
    openai_model: str = "gpt-5.1"
    anthropic_model: str = "claude-sonnet-5-5"
    codex_cmd: str = "codex"
    timeout: float = 90.0
    max_chars: int = 1500


class LLMError(RuntimeError):
    pass


def available(provider: str, cfg: LLMConfig) -> bool:
    if provider == "openai":
        return bool(os.environ.get("OPENAI_API_KEY"))
    if provider == "anthropic":
        return bool(os.environ.get("ANTHROPIC_API_KEY"))
    if provider == "codex-cli":
        return shutil.which(cfg.codex_cmd) is not None
    return False


def resolve(cfg: LLMConfig, bot_engine: str | None) -> str:
    """Concrete provider name, or ``none``."""
    p = cfg.provider
    if p == "none":
        return "none"
    if p == "follow-bot":
        mapped = BOT_MAP.get(bot_engine or "")
        if mapped and available(mapped, cfg):
            return mapped
        for alt in ("anthropic", "openai", "codex-cli"):
            if available(alt, cfg):
                return alt
        return "none"
    return p if available(p, cfg) else "none"


class LLM:
    def __init__(self, cfg: LLMConfig, provider: str, *, client: httpx.Client | None = None, runner=subprocess.run):
        self.cfg, self.provider = cfg, provider
        self.client = client or httpx.Client(timeout=cfg.timeout)
        self.runner = runner

    @classmethod
    def for_bot(cls, cfg: LLMConfig, bot_engine: str | None) -> "LLM | None":
        p = resolve(cfg, bot_engine)
        return None if p == "none" else cls(cfg, p)

    def complete(self, system: str, user: str) -> str:
        if self.provider == "openai":
            r = self.client.post("https://api.openai.com/v1/chat/completions",
                                 headers={"authorization": f"Bearer {os.environ['OPENAI_API_KEY']}"},
                                 json={"model": self.cfg.openai_model,
                                       "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}]})
            if r.status_code != 200:
                raise LLMError(f"openai HTTP {r.status_code}")
            return r.json()["choices"][0]["message"]["content"] or ""
        if self.provider == "anthropic":
            r = self.client.post("https://api.anthropic.com/v1/messages",
                                 headers={"x-api-key": os.environ["ANTHROPIC_API_KEY"], "anthropic-version": "2023-06-01"},
                                 json={"model": self.cfg.anthropic_model, "max_tokens": 800, "system": system,
                                       "messages": [{"role": "user", "content": user}]})
            if r.status_code != 200:
                raise LLMError(f"anthropic HTTP {r.status_code}")
            return "".join(b.get("text", "") for b in r.json().get("content", []) if b.get("type") == "text")
        if self.provider == "codex-cli":
            res = self.runner([self.cfg.codex_cmd, "exec", "--skip-git-repo-check", "-"], input=f"{system}\n\n{user}",
                              capture_output=True, text=True, timeout=self.cfg.timeout, encoding="utf-8")
            if res.returncode != 0:
                raise LLMError(f"codex exit {res.returncode}")
            return res.stdout
        raise LLMError(f"unknown provider {self.provider!r}")

    def open_answer(self, *, question: str, company: str, title: str, jd: str, profile: str) -> str | None:
        if not profile.strip():
            return None                      # nothing to ground on → ask the user
        user = (f"Applicant summary:\n{profile[:3000]}\n\nJob: {title} at {company}\nJob text:\n{jd[:4000]}\n\n"
                f"Question: {question}\nAnswer:")
        try:
            text = self.complete(SYSTEM, user).strip()
        except (LLMError, httpx.HTTPError, subprocess.SubprocessError, KeyError, ValueError):
            return None
        if not text or "[" in text and "]" in text and len(text) < 40:
            return None
        return text[: self.cfg.max_chars]
