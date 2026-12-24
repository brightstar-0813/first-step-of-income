"""Copy a bid-bot commit into this repo's ``bid-bot/`` folder (the platform's bundled bot).

The bid-bot keeps its own GitHub repo; development happens there. This command takes one commit of a
local checkout (``git archive``, so only committed, tracked files) and replaces the bundled copy with
it, after a privacy scan. The scan refuses the copy when a file holds:

- a secret (API keys, Slack webhooks, Apps Script deployments, Google Sheet ids, GitHub tokens);
- a fact of a real person: the names, ids, emails, phone numbers and LinkedIn slugs found in the
  checkout's local ``people/*/person.json`` (gitignored there, so the terms never reach this repo),
  plus any line of ``%LOCALAPPDATA%\\FirstStepOfIncome\\private-terms.txt``;
- saved application answers: a ``qa-bank*.json`` other than the example bank, or a JSON record whose
  ``profileId`` is not an example person (works for people who have no local ``person.json``).

The report names only the file, line and kind of hit, never the matched value.
Local data inside ``bid-bot/`` (``people/``, ``.env``, ``node_modules/``) is kept.

    python -m fsoi bidbot-sync [--from .dev\\brightstar-bid-bot] [--ref develop] [--check]
"""
from __future__ import annotations

import argparse
import io
import json
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from . import components as C

BOT_DIR = C.PLATFORM_DIR / "bid-bot"
KEEP = {"people", ".env", "node_modules"}          # local data in the bundled copy, never replaced
SOURCE_FILE = "SOURCE.json"

SECRETS = {
    "slack-webhook": re.compile(r"hooks\.slack\.com/services/T[A-Z0-9]{6,}/"),
    "apps-script-deployment": re.compile(r"AKfycb[\w-]{20,}"),
    "google-sheet-id": re.compile(r"docs\.google\.com/spreadsheets/d/[\w-]{25,}"),
    "github-token": re.compile(r"\b(ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{20,}"),
    "api-key": re.compile(r"\b(sk-(ant-)?[A-Za-z0-9_-]{24,}|AIza[0-9A-Za-z_-]{30,})"),
    "private-key": re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
}
# Saved Q&A answers belong to a real person unless the record says otherwise.
QA_BANK_FILE = re.compile(r"^qa-bank.*\.json$", re.I)
EXAMPLE_QA_BANK = "qa-bank-example.json"
QA_PROFILE = re.compile(r'"profileId"\s*:\s*"(?!example)[^"]+"', re.I)
# Company / place names that contain a person's name word; removed from a line before name matching.
ALLOW_PHRASES = re.compile(r"lockheed\s+martin", re.I)
TEXT_EXT = {".js", ".mjs", ".cjs", ".json", ".html", ".css", ".md", ".txt", ".py", ".ps1", ".sh", ".yml",
            ".yaml", ".toml", ".gs", ".csv", ".svg", ".xml", ".ini", ".cfg", ".bat", ".cmd", ""}


# --- terms -------------------------------------------------------------------------------------
def _local_terms_file() -> Path:
    base = os.environ.get("LOCALAPPDATA") or str(Path.home() / ".local" / "share")
    return Path(base) / "FirstStepOfIncome" / "private-terms.txt"


def person_terms(people_dir: Path, extra: Path | None = None) -> dict[str, set[str]]:
    """Words that identify a real person: {"name": {...}, "email": {...}, "phone": {...}}."""
    names: set[str] = set()
    emails: set[str] = set()
    phones: set[str] = set()
    for f in sorted(people_dir.glob("*/person.json")) if people_dir.is_dir() else []:
        try:
            p = json.loads(f.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):
            continue
        if str(p.get("id", "")).startswith("example"):
            continue
        for key in ("name",):
            for w in re.split(r"[\s,()]+", str(p.get(key) or "")):
                w = w.strip(".'\"")
                if len(w) >= 3 and w.lower() not in {"the", "and", "sf", "de", "fs", "ai"}:
                    names.add(w.lower())
        for w in re.split(r"[-_]", str(p.get("id") or f.parent.name)):
            if len(w) >= 3 and w not in {"sf", "de", "fs", "ai"}:
                names.add(w.lower())
        slug = re.search(r"linkedin\.com/in/([\w-]+)", str(p.get("linkedin") or ""))
        if slug:
            names.add(slug.group(1).lower())
        if p.get("email"):
            emails.add(str(p["email"]).strip().lower())
        digits = re.sub(r"\D", "", str(p.get("phone") or ""))
        if len(digits) >= 7:
            phones.add(digits[-10:])
    for f in (extra, _local_terms_file()):
        if f and f.is_file():
            for line in f.read_text(encoding="utf-8-sig").splitlines():
                line = line.strip()
                if line and not line.startswith("#"):
                    (emails if "@" in line else names).add(line.lower())
    return {"name": names, "email": emails, "phone": phones}


def _matchers(terms: dict[str, set[str]]) -> list[tuple[str, re.Pattern]]:
    out: list[tuple[str, re.Pattern]] = list(SECRETS.items())
    if terms["name"]:
        alt = "|".join(sorted((re.escape(t) for t in terms["name"]), key=len, reverse=True))
        out.append(("person-name", re.compile(rf"(?<![A-Za-z])(?:{alt})(?![A-Za-z])", re.I)))
    if terms["email"]:
        out.append(("person-email", re.compile("|".join(re.escape(e) for e in terms["email"]), re.I)))
    for ph in terms["phone"]:
        out.append(("person-phone", re.compile(r"\D{0,3}".join(ph))))
    return out


def scan(root: Path, terms: dict[str, set[str]]) -> list[dict]:
    """Hits as {"file", "line", "kind"} (no matched text)."""
    hits: list[dict] = []
    rx = _matchers(terms)
    for f in sorted(root.rglob("*")):
        if not f.is_file() or f.suffix.lower() not in TEXT_EXT or any(p in KEEP for p in f.relative_to(root).parts):
            continue
        try:
            text = f.read_text(encoding="utf-8")
        except (UnicodeDecodeError, OSError):
            continue
        is_json = f.suffix.lower() == ".json"
        if QA_BANK_FILE.match(f.name) and f.name.lower() != EXAMPLE_QA_BANK:
            hits.append({"file": f.relative_to(root).as_posix(), "line": 1, "kind": "qa-bank"})
        for n, line in enumerate(text.splitlines(), 1):
            if is_json and QA_PROFILE.search(line):
                hits.append({"file": f.relative_to(root).as_posix(), "line": n, "kind": "qa-profile"})
            plain = ALLOW_PHRASES.sub(" ", line)
            for kind, r in rx:
                if r.search(plain if kind == "person-name" else line):
                    hits.append({"file": f.relative_to(root).as_posix(), "line": n, "kind": kind})
    return hits


# --- copy --------------------------------------------------------------------------------------
def _git(src: Path, *args: str) -> str:
    r = subprocess.run(["git", "-C", str(src), *args], capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        raise RuntimeError(C.scrub(r.stderr.strip())[:300])
    return r.stdout.strip()


def export(src: Path, ref: str, dest: Path) -> dict:
    """Committed, tracked files of ``ref`` into ``dest``; returns source facts."""
    commit = _git(src, "rev-parse", f"{ref}^{{commit}}")
    data = subprocess.run(["git", "-C", str(src), "archive", "--format=tar", commit],
                          capture_output=True, timeout=300).stdout
    with tarfile.open(fileobj=io.BytesIO(data)) as tar:
        tar.extractall(dest, filter="data")
    remote = C.scrub(_git(src, "remote", "get-url", "origin")) if _git(src, "remote") else ""
    return {"repo": remote, "ref": ref, "commit": commit,
            "commit_date": _git(src, "log", "-1", "--format=%cI", commit),
            "subject": _git(src, "log", "-1", "--format=%s", commit)[:120],
            "version": json.loads((dest / "manifest.json").read_text(encoding="utf-8-sig")).get("version", "")
            if (dest / "manifest.json").is_file() else ""}


def install(staged: Path, facts: dict, target: Path = BOT_DIR) -> int:
    target.mkdir(parents=True, exist_ok=True)
    for p in target.iterdir():
        if p.name in KEEP:
            continue
        shutil.rmtree(p) if p.is_dir() and not p.is_symlink() else p.unlink()
    for p in staged.iterdir():
        if p.name in KEEP:
            continue
        (shutil.copytree if p.is_dir() else shutil.copy2)(p, target / p.name)
    n = sum(1 for f in target.rglob("*") if f.is_file() and not any(x in KEEP for x in f.relative_to(target).parts))
    facts = {**facts, "files": n, "synced": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    (target / SOURCE_FILE).write_text(json.dumps(facts, indent=2) + "\n", encoding="utf-8")
    return n


def source(target: Path = BOT_DIR) -> dict:
    try:
        return json.loads((target / SOURCE_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def run(a: argparse.Namespace) -> int:
    src = Path(a.src).resolve()
    if not (src / ".git").exists():
        print(f"{src} is not a git checkout of the bid-bot")
        return 2
    if src == BOT_DIR.resolve():
        print("--from must be the bid-bot's own checkout, not the bundled copy")
        return 2
    terms = person_terms(src / "people", Path(a.terms) if a.terms else None)
    print(f"privacy scan: {len(terms['name'])} name terms, {len(terms['email'])} emails, "
          f"{len(terms['phone'])} phones (from {src / 'people'} and the local terms file)")
    if not any(terms.values()):
        print("  warning: no person terms found; only secrets are checked")
    with tempfile.TemporaryDirectory(prefix="fsoi-bidbot-") as tmp:
        staged = Path(tmp)
        facts = export(src, a.ref, staged)
        hits = scan(staged, terms)
        print(f"{a.ref} = {facts['commit'][:10]}  v{facts['version'] or '?'}  {facts['subject']}")
        if hits:
            by: dict[str, int] = {}
            for h in hits:
                by[h["file"]] = by.get(h["file"], 0) + 1
            print(f"REFUSED: {len(hits)} privacy hit(s) in {len(by)} file(s); fix them in the bid-bot repo first:")
            for h in hits[: a.show]:
                print(f"  {h['file']}:{h['line']}  {h['kind']}")
            if len(hits) > a.show:
                print(f"  ... {len(hits) - a.show} more (--show N)")
            return 1
        print("privacy scan: clean")
        if a.check:
            return 0
        n = install(staged, facts)
    print(f"bundled bot updated: {BOT_DIR} ({n} files). Commit it in this repo to publish.")
    return 0


def add_parser(sub) -> None:
    s = sub.add_parser("bidbot-sync", help="copy a bid-bot commit into bid-bot/ (privacy scan first)")
    s.add_argument("--from", dest="src", default=str(C.PLATFORM_DIR / ".dev" / "brightstar-bid-bot"),
                   help="the bid-bot git checkout (default: the dev clone .dev/brightstar-bid-bot)")
    s.add_argument("--ref", default="HEAD", help="commit / branch to copy (default HEAD)")
    s.add_argument("--check", action="store_true", help="scan only, copy nothing")
    s.add_argument("--terms", default="", help="extra file of private terms, one per line")
    s.add_argument("--show", type=int, default=60, help="how many hits to list")
    s.set_defaults(func=run)
