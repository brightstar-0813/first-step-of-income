"""python -m fsoi {setup|components}  (hub: python -m fsoi.hub, agent: python -m fsoi.agent)"""
from __future__ import annotations

import argparse

from .setup import add_parsers


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m fsoi")
    add_parsers(ap.add_subparsers(dest="cmd", required=True))
    a = ap.parse_args(argv)
    return a.func(a)


if __name__ == "__main__":
    raise SystemExit(main())
