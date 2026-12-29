"""``python -m fsoi setup`` â€” install the whole platform on a device in one go.

1. pip installs the platform requirements;
2. components: the bid-bot folder that is already there, else the copy bundled with the platform
   (``bid-bot/``), else a clone from GitHub (``--update``
   also fast-forwards it); the built-in capture engine (``capture/``) gets ``npm ci`` (+ Playwright
   Chromium) when node_modules is missing;
3. agent.toml: written from a template if missing, else only ``bot_path`` and missing
   ``[[capture]]`` track entries (sf, fs, de, ai) are added (the token and everything else stay as
   they are; ``--builtin-capture`` also moves same-named dir-mode entries to the built-in engine);
4. Windows: registers FSOI-AllowRemoteDebugging, FSOI-SessionWatch, FSOI-Chrome, FSOI-Agent
   (vps/install-runtime.ps1) and, with ``--hub``, FSOI-Hub (hub/install-hub.ps1);
5. checks Chrome: installed, remote debugging on. The agent loads the bot into Chrome from
   ``bot_path`` itself (never reloads or removes a bot that is loaded).

``--check`` only reports. The bot keeps working on its own without any of this.
"""
from __future__ import annotations

import argparse
import functools
import os
import re
import shutil
import subprocess
import sys
import tomllib
from pathlib import Path

from . import components as C
from .agent import config as config_mod
from .agent.chrome import default_user_data_dir, read_active_port

CHROME_WIN = [Path(os.environ.get(v, "")) / "Google" / "Chrome" / "Application" / "chrome.exe"
              for v in ("ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA")]


def _q(path: str | Path) -> str:
    """TOML literal string (single quotes keep Windows backslashes as they are)."""
    s = str(path)
    if "'" in s:
        return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'
    return f"'{s}'"


def _track_block(t: str) -> str:
    return f'[[capture]]\nname = "{t}"\ntrack = "{t}"            # schedule = ["05:00", "17:00"]  (or set it on the dashboard)\n'


def template(device_id: str, hub_url: str, persons: list[str], bot: Path, tracks: list[str]) -> str:
    plist = ", ".join(f'"{p}"' for p in persons)
    blocks = "\n".join(_track_block(t) for t in tracks)
    return f"""# First Step of Income agent. Local only - never commit (holds the device token).
[agent]
device_id = "{device_id}"
hub_url = "{hub_url}"            # ws://<hub>:8790/ws/agent ; empty = standalone
token = ""                     # from: python -m fsoi.hub add-device {device_id}  (or env FSOI_DEVICE_TOKEN)
enabled_persons = [{plist}]         # bot person ids this device may read / drive
bot_path = {_q(bot)}
poll_seconds = 15
orchestrator_default = "observe"   # off | observe | drive
auto_load_extension = true

[llm]
provider = "follow-bot"        # follow-bot | openai | anthropic | codex | none  (keys only from env)

{blocks}"""


_BLOCK = re.compile(r"(?m)^\[\[capture\]\][ \t]*\n(?:(?!^\[).*\n?)*")


def _to_builtin(text: str, tracks: list[str]) -> tuple[str, list[str]]:
    """Replace dir-mode ``[[capture]]`` blocks named after a track with the built-in engine block."""
    moved: list[str] = []

    def sub(m: re.Match) -> str:
        block = m.group(0)
        raw = tomllib.loads(block).get("capture", [{}])[0]
        name = raw.get("name")
        if name in tracks and not raw.get("track"):
            moved.append(name)
            return _track_block(name) + ("\n" if block.endswith("\n\n") else "")
        return block
    return _BLOCK.sub(sub, text), moved


def patch_toml(text: str, bot: Path, tracks: list[str], builtin: bool = False) -> tuple[str, list[str]]:
    """Add ``bot_path`` (if absent) and missing ``[[capture]]`` track blocks. Existing values are never
    changed, except with ``builtin``: dir-mode entries named sf / fs / de / ai move to the engine."""
    raw = tomllib.loads(text)
    agent = raw.get("agent", raw)
    changes: list[str] = []
    if "bot_path" not in agent:
        line = f"bot_path = {_q(bot)}"
        if re.search(r"(?m)^\[agent\][ \t]*$", text):
            text = re.sub(r"(?m)^(\[agent\][ \t]*)$", lambda m: m.group(1) + "\n" + line, text, count=1)
        else:
            text = line + "\n" + text
        changes.append(f"bot_path = {bot}")
    if builtin:
        text, moved = _to_builtin(text, tracks)
        changes += [f"[[capture]] {n} -> built-in engine" for n in moved]
    have = {c.get("name") for c in raw.get("capture") or []}
    add = [t for t in tracks if t not in have]
    if add:
        text = text.rstrip("\n") + "\n\n" + "\n".join(_track_block(t) for t in add)
        changes += [f"[[capture]] {t}" for t in add]
    tomllib.loads(text)   # still valid
    return text, changes


def _ps(script: Path, *args: str) -> int:
    ps = shutil.which("powershell") or "powershell.exe"
    return subprocess.call([ps, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script), *args])


def _pythonw() -> str:
    exe = Path(sys.executable)
    w = exe.with_name("pythonw.exe")
    return str(w if w.exists() else exe)


def run(a: argparse.Namespace) -> int:
    say = functools.partial(print, flush=True)
    check = a.check
    cfg_path = config_mod.data_dir() / "agent.toml"
    cfg = config_mod.load(cfg_path)
    root = Path(a.components_dir) if a.components_dir else None
    comps = [c for c in C.known(cfg, root, a.bot_branch) if c.kind != "platform"]
    if a.only:
        want = set(a.only.split(","))
        comps = [c for c in comps if c.name in want]
    problems = 0

    # 1. requirements
    if not (check or a.no_pip):
        say("== requirements")
        r = subprocess.call([sys.executable, "-m", "pip", "install", "--quiet", "--upgrade", "-r",
                             str(C.PLATFORM_DIR / "requirements.txt")])
        say("  pip: " + ("ok" if r == 0 else f"exit {r}"))
        problems += r != 0

    # 2. components
    say("== components")
    for c in comps:
        try:
            d = C.info(c)
            if c.kind == "capture":
                if not d["exists"]:
                    raise RuntimeError(f"{c.dir} missing (incomplete platform checkout)")
                if not check and not d.get("installed"):
                    say(f"  {c.name:11} " + ", ".join(f"{k} {v}" for k, v in C.npm_install(c).items()))
                d = C.info(c)
                say(f"  {c.name:11} {d.get('version') or '-':8} node_modules {'ok' if d.get('installed') else 'MISSING'}, "
                    f"chromium {'ok' if d.get('chromium') else 'missing (only needed for browser sources)'}  {c.dir}")
                continue
            if d.get("part_of") == "platform":   # the bot copy bundled with the platform (bid-bot/)
                src = d.get("source") or {}
                say(f"  {c.name:11} {d.get('version') or '-':8} bundled with the platform "
                    f"(from {src.get('ref', '-')}@{str(src.get('commit', '-'))[:10]})  {c.dir}")
                continue
            if not d["exists"]:
                if check:
                    say(f"  {c.name:11} missing -> would clone {c.url} into {c.dir}")
                    continue
                say(f"  {c.name:11} cloning {c.url} -> {c.dir}")
                C.clone(c)
            elif a.update and not check:
                u = C.update(c)
                say(f"  {c.name:11} " + (f"updated {u['from']} -> {u['to']}" if u["changed"] else "up to date"))
            d = C.info(c)
            say(f"  {c.name:11} {d.get('version') or '-':8} {d.get('branch', '-')}@{d.get('commit', '-')}"
                f"{'  (local changes)' if d.get('dirty') else ''}  {c.dir}")
        except (RuntimeError, PermissionError, OSError, subprocess.SubprocessError) as e:
            problems += 1
            say(f"  {c.name:11} ERROR {e}")

    # 3. agent.toml
    say("== agent.toml")
    bot = next((c.dir for c in comps if c.kind == "bot"), Path(cfg.bot_path))
    tracks = list(C.TRACKS) if any(c.kind == "capture" and c.dir.is_dir() for c in comps) else []
    if not cfg_path.exists():
        if check:
            say(f"  missing -> would write {cfg_path}")
        else:
            cfg_path.parent.mkdir(parents=True, exist_ok=True)
            (cfg_path.parent / "people").mkdir(exist_ok=True)
            cfg_path.write_text(template(a.device_id, a.hub_url, a.person or [], bot, tracks), encoding="utf-8")
            say(f"  written {cfg_path} (add the device token, or set env FSOI_DEVICE_TOKEN)")
    else:
        text, changes = patch_toml(cfg_path.read_text(encoding="utf-8-sig"), bot, tracks, a.builtin_capture)
        if not changes:
            say("  ok (nothing to add)")
        elif check:
            say("  would add: " + "; ".join(changes))
        else:
            cfg_path.write_text(text, encoding="utf-8")
            say("  added: " + "; ".join(changes))
        if not cfg.token and not os.environ.get("FSOI_DEVICE_TOKEN") and cfg.hub_url:
            say("  note: no device token yet (python -m fsoi.hub add-device <id> on the hub)")

    # 4. tasks
    if os.name == "nt":
        say("== Windows tasks")
        if check or a.no_tasks:
            for t in ("FSOI-AllowRemoteDebugging", "FSOI-SessionWatch", "FSOI-Chrome", "FSOI-Agent", "FSOI-Hub", "FSOI-LiveStart"):
                r = subprocess.run(["schtasks", "/Query", "/TN", t], capture_output=True, text=True)
                say(f"  {t:26} {'registered' if r.returncode == 0 else 'not registered'}")
        else:
            args = ["-RepoDir", str(C.PLATFORM_DIR), "-Python", _pythonw(), "-ChromeProfile", a.chrome_profile]
            if a.console_fallback:
                args.append("-ConsoleFallback")
            r = _ps(C.PLATFORM_DIR / "vps" / "install-runtime.ps1", *args)
            problems += r != 0
            if a.hub:
                hargs = ["-RepoDir", str(C.PLATFORM_DIR), "-Python", _pythonw(), "-RequireKey"]
                if a.funnel:
                    hargs.append("-Funnel")
                problems += _ps(C.PLATFORM_DIR / "hub" / "install-hub.ps1", *hargs) != 0
    else:
        say("== Linux: install the systemd user units in linux/ (see linux/README.md)")

    # 5. Chrome
    say("== Chrome")
    chrome = next((p for p in CHROME_WIN if p.exists()), None) if os.name == "nt" else shutil.which("google-chrome")
    say(f"  installed: {chrome or 'NOT FOUND (install Google Chrome)'}")
    problems += chrome is None
    try:
        ud = Path(cfg.chrome_user_data) if cfg.chrome_user_data else default_user_data_dir()
        say(f"  remote debugging: on (port {read_active_port(ud).port})")
    except RuntimeError:
        say("  remote debugging: off -> in Chrome open chrome://inspect/#remote-debugging and turn it on")
    say(f"  bot: the agent loads it from {bot} (kept loaded; never reloaded while loaded)")
    say("done" + (f" with {problems} problem(s)" if problems else ""))
    return 1 if problems else 0


def components_cmd(a: argparse.Namespace) -> int:
    cfg = config_mod.load()
    comps = C.known(cfg, Path(a.components_dir) if a.components_dir else None)
    if a.action == "update":
        if not a.name:
            print("name required: " + ", ".join(c.name for c in comps))
            return 2
        try:
            print(C.update(C.find(a.name, comps)))
        except (KeyError, RuntimeError, PermissionError) as e:
            print(f"refused: {e}")
            return 1
        return 0
    for d in C.summary(comps, fetch=a.fetch):
        state = "missing" if not d["exists"] else ("local changes" if d.get("dirty") else "clean")
        if "behind" in d:
            state += f", {d['behind']} behind" if d["behind"] else ", up to date"
        print(f"{d['name']:11} {d.get('version') or '-':8} {d.get('branch', '-')}@{d.get('commit', '-'):8} {state:24} {d['dir']}")
    return 0


def add_parsers(sub) -> None:
    s = sub.add_parser("setup", help="install / repair the platform on this device")
    s.add_argument("--check", action="store_true", help="report only, change nothing")
    s.add_argument("--update", action="store_true", help="also fast-forward components that are already there")
    s.add_argument("--only", default="", help="comma list: bid-bot,capture (default all)")
    s.add_argument("--builtin-capture", action="store_true",
                   help="move agent.toml [[capture]] entries named sf/fs/de/ai from dir mode to the built-in engine")
    s.add_argument("--components-dir", default="", help="where to clone missing components (default C:\\ / ~/fsoi)")
    s.add_argument("--bot-branch", default="", help="branch to clone for the bot (default: repo default)")
    s.add_argument("--device-id", default="vps-1")
    s.add_argument("--hub-url", default="", help="ws://<hub>:8790/ws/agent (empty = standalone)")
    s.add_argument("--person", action="append", help="enabled bot person id (repeat)")
    s.add_argument("--chrome-profile", default="Profile 4")
    s.add_argument("--console-fallback", action="store_true",
                   help="YOUR decision: let FSOI-SessionWatch move a disconnected RDP session to the console")
    s.add_argument("--hub", action="store_true", help="also register FSOI-Hub (key required)")
    s.add_argument("--funnel", action="store_true", help="with --hub: publish it via Tailscale Funnel")
    s.add_argument("--no-pip", action="store_true")
    s.add_argument("--no-tasks", action="store_true")
    s.set_defaults(func=run)
    c = sub.add_parser("components", help="component versions / update")
    c.add_argument("action", nargs="?", choices=["list", "update"], default="list")
    c.add_argument("name", nargs="?")
    c.add_argument("--fetch", action="store_true", help="git fetch to show how far behind each one is")
    c.add_argument("--components-dir", default="")
    c.set_defaults(func=components_cmd)
