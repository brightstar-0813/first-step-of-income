"""Components: what this platform runs.

- ``bid-bot``   the BrightStar Bid Bot Chrome extension. Developed in its own GitHub repo (works on
                its own; never depends on this repo); a reviewed snapshot is bundled under ``bid-bot/``
                (``python -m fsoi bidbot-sync``), used when no separate checkout is there
- ``capture``   the job-capture engine (Node + Playwright, tracks sf / fs / de / ai), built into this
                repo under ``capture/``; it is updated together with the platform
- ``platform``  this repo (First Step of Income)

The bot is a plain git checkout. ``setup`` clones it when missing (or uses a folder that is already
there) and installs the capture engine's Node packages; the agent reports versions to the hub, and
``update`` fast-forwards the bot or the platform on the user's click. Update never discards local changes (a dirty checkout is refused) and never reloads the bot in
Chrome: the new bot code is picked up on the next bot reload / Chrome start, while the batch is idle.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path

GITHUB = "https://github.com/brightstar-0813"
PLATFORM_DIR = Path(__file__).resolve().parent.parent
ENGINE_DIR = PLATFORM_DIR / "capture"
BUNDLED_BOT = PLATFORM_DIR / "bid-bot"
TRACKS = ("sf", "fs", "de", "ai")


@dataclass
class Component:
    name: str               # bid-bot | capture | platform
    repo: str               # GitHub repo name
    kind: str               # bot | capture | platform
    dir: Path
    branch: str = ""        # clone this branch (empty = the repo default)

    @property
    def url(self) -> str:
        return f"{GITHUB}/{self.repo}.git"


def default_root() -> Path:
    """Where missing components are cloned: C:\\ on Windows (the folders the tools already use), else ~/fsoi."""
    if os.name == "nt":
        return Path(os.environ.get("SystemDrive", "C:") + "\\")
    return Path.home() / "fsoi"


def known(cfg=None, root: Path | None = None, bot_branch: str = "") -> list[Component]:
    """All components. The bot: the folder agent.toml names, else a checkout at ``root/<repo>``, else
    the copy bundled with the platform (``bid-bot/``), else ``root/<repo>`` (to be cloned)."""
    root = Path(root) if root else default_root()
    bot_dir = getattr(cfg, "bot_path", "") or ""
    checkout = root / "brightstar-bid-bot"
    if bot_dir and Path(bot_dir).exists():
        bot = Path(bot_dir)
    elif checkout.exists() or not is_bundled_bot(BUNDLED_BOT):
        bot = checkout
    else:
        bot = BUNDLED_BOT
    out = [Component("bid-bot", "brightstar-bid-bot", "bot", bot, branch=bot_branch)]
    out.append(Component("capture", "first-step-of-income", "capture", ENGINE_DIR))
    out.append(Component("platform", "first-step-of-income", "platform", PLATFORM_DIR))
    return out


def is_bundled_bot(d: Path) -> bool:
    """The platform's own bot copy (has the manifest; lives at ``PLATFORM_DIR/bid-bot``)."""
    try:
        return Path(d).resolve() == BUNDLED_BOT.resolve() and (BUNDLED_BOT / "manifest.json").exists()
    except OSError:
        return False


def bundled_source() -> dict:
    """SOURCE.json of the bundled bot: which bot repo commit the snapshot came from."""
    try:
        return json.loads((BUNDLED_BOT / "SOURCE.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def find(name: str, comps: list[Component]) -> Component:
    for c in comps:
        if c.name == name:
            return c
    raise KeyError(f"unknown component {name!r}")


# --- git ---------------------------------------------------------------------------------------
_CRED = re.compile(r"(https?://)[^@/\s]+@")


def scrub(text: str) -> str:
    """Never let a credential embedded in a remote URL leave the device."""
    return _CRED.sub(r"\1", text or "")


def git(d: Path | None, *args: str, timeout: float = 60) -> subprocess.CompletedProcess:
    exe = shutil.which("git")
    if not exe:
        raise RuntimeError("git is not installed (https://git-scm.com/download)")
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}
    cmd = [exe] + (["-C", str(d)] if d else []) + list(args)
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    return subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace",
                          timeout=timeout, env=env, creationflags=flags)


def _out(d: Path, *args: str) -> str:
    r = git(d, *args, timeout=20)
    return r.stdout.strip() if r.returncode == 0 else ""


def _pkg_version(c: Component) -> str:
    f = c.dir / ("manifest.json" if c.kind == "bot" else "package.json")
    if c.kind == "platform":
        try:
            from .agent.main import AGENT_VERSION
            return AGENT_VERSION
        except ImportError:
            return ""
    try:
        return str(json.loads(f.read_text(encoding="utf-8-sig")).get("version") or "")
    except (OSError, ValueError):
        return ""


def info(c: Component) -> dict:
    """Local facts only (no network): version, branch, commit, dirty."""
    d = {"name": c.name, "kind": c.kind, "repo": c.repo, "dir": str(c.dir), "exists": c.dir.is_dir()}
    if not d["exists"]:
        return d
    d["version"] = _pkg_version(c)
    if c.kind == "capture":
        d["installed"] = (c.dir / "node_modules").is_dir()
        d["chromium"] = playwright_chromium_ready(c)
        d["part_of"] = "platform"
        return d
    if c.kind == "bot" and is_bundled_bot(c.dir):
        src = bundled_source()
        d["part_of"] = "platform"
        d["source"] = {k: src.get(k) for k in ("ref", "commit", "commit_date", "subject", "synced") if src.get(k)}
        return d
    if not (c.dir / ".git").exists():
        d["git"] = False
        return d
    d["git"] = True
    d["branch"] = _out(c.dir, "rev-parse", "--abbrev-ref", "HEAD")
    d["commit"] = _out(c.dir, "rev-parse", "--short", "HEAD")
    d["date"] = _out(c.dir, "log", "-1", "--format=%cI")
    d["subject"] = _out(c.dir, "log", "-1", "--format=%s")[:90]
    d["dirty"] = bool(_out(c.dir, "status", "--porcelain", "--untracked-files=no"))
    return d


def check(c: Component) -> dict:
    """``info`` plus ``git fetch``: how far behind / ahead of its upstream branch."""
    d = info(c)
    if not d.get("git"):
        return d
    r = git(c.dir, "fetch", "--quiet", "--prune", timeout=120)
    if r.returncode != 0:
        d["fetch_error"] = scrub(r.stderr.strip())[:200]
        return d
    counts = _out(c.dir, "rev-list", "--left-right", "--count", "HEAD...@{u}")
    if counts:
        ahead, behind = (int(x) for x in counts.split())
        d.update(ahead=ahead, behind=behind)
    else:
        d["upstream"] = None
    return d


def clone(c: Component) -> dict:
    if c.dir.exists() and any(c.dir.iterdir()):
        raise RuntimeError(f"{c.dir} exists and is not empty")
    c.dir.parent.mkdir(parents=True, exist_ok=True)
    args = ["clone", "--quiet"] + (["--branch", c.branch] if c.branch else []) + [c.url, str(c.dir)]
    r = git(None, *args, timeout=600)
    if r.returncode != 0:
        raise RuntimeError(f"clone {c.repo} failed: {scrub(r.stderr.strip())[:300]}")
    return {"cloned": c.repo, "dir": str(c.dir)}


def _run_tree(cmd: list[str], cwd: Path, timeout: float) -> int | None:
    """Run; on timeout kill the whole process tree (npm / npx spawn grandchildren). None = timed out."""
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    p = subprocess.Popen(cmd, cwd=cwd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=flags)
    try:
        return p.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        if os.name == "nt":
            subprocess.run(["taskkill", "/PID", str(p.pid), "/T", "/F"], capture_output=True, creationflags=flags)
        else:
            p.kill()
        p.wait()
        return None


def playwright_chromium_ready(c: Component) -> bool:
    """Is the Chromium revision this project's Playwright wants already in the browsers folder?"""
    try:
        browsers = json.loads((c.dir / "node_modules" / "playwright-core" / "browsers.json").read_text(encoding="utf-8"))
        rev = next(b["revision"] for b in browsers["browsers"] if b["name"] == "chromium")
    except (OSError, ValueError, KeyError, StopIteration):
        return False
    base = os.environ.get("PLAYWRIGHT_BROWSERS_PATH") or (
        Path(os.environ.get("LOCALAPPDATA", "")) / "ms-playwright" if os.name == "nt" else Path.home() / ".cache" / "ms-playwright")
    return (Path(base) / f"chromium-{rev}" / "INSTALLATION_COMPLETE").exists()


def npm_install(c: Component, timeout: float = 600) -> dict:
    """Capture engine: ``npm ci`` (lock file) else ``npm install``, with ``--ignore-scripts`` so a
    package's own browser-download hook cannot hang setup; then Playwright's Chromium only if missing."""
    npm = shutil.which("npm") or shutil.which("npm.cmd")
    if not npm:
        return {"npm": "skipped: Node.js / npm not installed (https://nodejs.org)"}
    sub = "ci" if (c.dir / "package-lock.json").exists() else "install"
    rc = _run_tree([npm, sub, "--no-audit", "--no-fund", "--ignore-scripts"], c.dir, timeout)
    res = {"npm": f"npm {sub}: " + ("ok" if rc == 0 else "timed out" if rc is None else f"exit {rc}")}
    if rc == 0:
        if playwright_chromium_ready(c):
            res["playwright"] = "chromium already installed"
        else:
            npx = shutil.which("npx") or shutil.which("npx.cmd")
            if npx:
                prc = _run_tree([npx, "playwright", "install", "chromium"], c.dir, 300)
                res["playwright"] = ("ok" if prc == 0 else
                                     "timed out (run `npx playwright install chromium` there later)" if prc is None else f"exit {prc}")
    return res


def update(c: Component) -> dict:
    """Fast-forward to the upstream branch. Refuses on local changes; never resets or discards."""
    if c.kind == "capture":
        raise RuntimeError("the capture engine is part of the platform: update the platform")
    if c.kind == "bot" and is_bundled_bot(c.dir):
        raise RuntimeError("the bundled bid-bot is part of the platform: update the platform")
    d = info(c)
    if not d["exists"]:
        raise RuntimeError(f"{c.name} is not installed (run: python -m fsoi setup)")
    if not d.get("git"):
        raise RuntimeError(f"{c.dir} is not a git checkout")
    if d.get("dirty"):
        raise PermissionError(f"{c.name} has local changes; commit or stash them first")
    old = d.get("commit", "")
    r = git(c.dir, "pull", "--ff-only", "--quiet", timeout=300)
    if r.returncode != 0:
        raise RuntimeError(f"pull failed: {scrub(r.stderr.strip())[:300]}")
    new = _out(c.dir, "rev-parse", "--short", "HEAD")
    res = {"name": c.name, "from": old, "to": new, "changed": old != new}
    if old != new:
        files = _out(c.dir, "diff", "--name-only", old, new).splitlines()
        res["files"] = len(files)
        if c.kind == "platform" and any(f in ("capture/package.json", "capture/package-lock.json") for f in files):
            res.update(npm_install(Component("capture", c.repo, "capture", ENGINE_DIR)))
        if c.kind == "platform" and any(f.startswith("bid-bot/") for f in files):
            res["note"] = "bundled bot changed: used after the next bot reload or Chrome start (while the batch is idle)"
        if c.kind == "bot":
            res["note"] = "new bot code is used after the next bot reload or Chrome start (while the batch is idle)"
        if c.kind == "platform":
            res["note"] = "restart FSOI-Agent / FSOI-Hub to run the new code"
    return res


def summary(comps: list[Component], fetch: bool = False) -> list[dict]:
    return [check(c) if fetch else info(c) for c in comps]

