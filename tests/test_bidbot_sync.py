from types import SimpleNamespace
import json
from pathlib import Path

import pytest

from fsoi import bidbot_sync as B
from fsoi import components as C


def _people(tmp_path: Path) -> Path:
    d = tmp_path / "people"
    for pid, person in {
        "person-a-sf": {"id": "person-a-sf", "name": "Zorbel Martin Quintanar", "label": "Data Engineering",
                        "email": "zq@example.test", "phone": "+1 (555) 010-2233",
                        "linkedin": "https://www.linkedin.com/in/zorbel-q"},
        "example-person": {"id": "example-person", "name": "Example Person"},
    }.items():
        (d / pid).mkdir(parents=True)
        (d / pid / "person.json").write_text(json.dumps(person), encoding="utf-8")
    return d


@pytest.fixture(autouse=True)
def _no_local_terms(monkeypatch, tmp_path):
    monkeypatch.setattr(B, "_local_terms_file", lambda: tmp_path / "none.txt")


def test_terms_from_name_id_contact_not_label(tmp_path):
    t = B.person_terms(_people(tmp_path))
    assert "martin" in t["name"]
    assert {"zorbel", "quintanar", "person", "zorbel-q"} <= t["name"]
    assert "data" not in t["name"] and "engineering" not in t["name"]   # label words are generic
    assert "example" not in t["name"]                                  # template person skipped
    assert t["email"] == {"zq@example.test"} and t["phone"] == {"15550102233"[-10:]}


def test_scan_finds_people_and_secrets_without_values(tmp_path):
    terms = B.person_terms(_people(tmp_path))
    root = tmp_path / "bot"
    root.mkdir()
    (root / "a.js").write_text("// for Zorbel\nconst x = 1;\ncall 555-010-2233\n", encoding="utf-8")
    (root / "b.md").write_text("hooks.slack" + ".com/services/T0000000/B0000000/" + "x" * 16 + "\n", encoding="utf-8")
    (root / "clean.js").write_text("const zorbelish = 'Lewiston';\n", encoding="utf-8")
    (root / "co.js").write_text('const DEFENSE = ["lockheed martin"];\n', encoding="utf-8")
    (root / "people").mkdir()
    (root / "people" / "p.json").write_text('{"name": "Zorbel"}', encoding="utf-8")   # local, not scanned
    hits = B.scan(root, terms)
    assert {(h["file"], h["line"], h["kind"]) for h in hits} == {
        ("a.js", 1, "person-name"), ("a.js", 3, "person-phone"), ("b.md", 1, "slack-webhook")}
    assert all(set(h) == {"file", "line", "kind"} for h in hits)


def test_scan_refuses_saved_answers_of_an_unknown_person(tmp_path):
    root = tmp_path / "bot"
    root.mkdir()
    def bank(pid):
        return json.dumps([{"profileId": pid, "question": "Notice period", "answer": "Two weeks"}], indent=2)
    (root / "qa-bank-custom-zorbel.json").write_text(bank("custom-zorbel"), encoding="utf-8")
    (root / "qa-bank-old.json").write_text("[]", encoding="utf-8")
    (root / "export.json").write_text(bank("custom-zorbel"), encoding="utf-8")
    (root / "qa-bank-example.json").write_text(bank("example-person"), encoding="utf-8")
    hits = B.scan(root, {"name": set(), "email": set(), "phone": set()})   # no local person terms at all
    assert {(h["file"], h["kind"]) for h in hits} == {
        ("qa-bank-custom-zorbel.json", "qa-bank"), ("qa-bank-custom-zorbel.json", "qa-profile"),
        ("qa-bank-old.json", "qa-bank"), ("export.json", "qa-profile")}


def test_install_replaces_tree_keeps_local_parts(tmp_path):
    target = tmp_path / "bid-bot"
    (target / "people" / "x").mkdir(parents=True)
    (target / "people" / "x" / "person.json").write_text("{}", encoding="utf-8")
    (target / ".env").write_text("K=v", encoding="utf-8")
    (target / "old.js").write_text("old", encoding="utf-8")
    staged = tmp_path / "staged"
    (staged / "content").mkdir(parents=True)
    (staged / "manifest.json").write_text('{"version": "9.9.9"}', encoding="utf-8")
    (staged / "content" / "autofill.js").write_text("new", encoding="utf-8")
    n = B.install(staged, {"ref": "develop", "commit": "abc123"}, target)
    assert n == 2 and not (target / "old.js").exists()
    assert (target / "people" / "x" / "person.json").exists() and (target / ".env").read_text() == "K=v"
    src = B.source(target)
    assert src["commit"] == "abc123" and src["files"] == 2 and src["synced"]


def test_bundled_bot_is_part_of_platform(tmp_path, monkeypatch):
    bundled = tmp_path / "platform" / "bid-bot"
    bundled.mkdir(parents=True)
    (bundled / "manifest.json").write_text('{"version": "1.2.3"}', encoding="utf-8")
    (bundled / "SOURCE.json").write_text('{"ref": "develop", "commit": "abc123"}', encoding="utf-8")
    monkeypatch.setattr(C, "BUNDLED_BOT", bundled)
    root = tmp_path / "root"
    bot = C.find("bid-bot", C.known(None, root))
    assert bot.dir == bundled                                  # no checkout -> the bundled copy
    d = C.info(bot)
    assert d["part_of"] == "platform" and d["version"] == "1.2.3" and d["source"]["commit"] == "abc123"
    with pytest.raises(RuntimeError, match="part of the platform"):
        C.update(bot)
    (root / "brightstar-bid-bot").mkdir(parents=True)           # the bundled copy still wins
    assert C.find("bid-bot", C.known(None, root)).dir == bundled
    assert C.find("bid-bot", C.known(SimpleNamespace(bot_path=str(root / "brightstar-bid-bot")), root)).dir == root / "brightstar-bid-bot"


def test_refuses_bundled_copy_as_source(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(B, "BOT_DIR", tmp_path)
    (tmp_path / ".git").mkdir()
    import argparse
    rc = B.run(argparse.Namespace(src=str(tmp_path), ref="develop", check=True, terms="", show=0))
    assert rc != 0
