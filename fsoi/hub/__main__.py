"""python -m fsoi.hub {serve|add-device|remove-device|devices}"""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

from ..agent.config import data_dir
from .app import create_app, new_admin_key
from .db import HubDB


def db_path() -> Path:
    return data_dir() / "hub.sqlite"


def admin_key() -> str:
    """Admin key for non-loopback UI access: env FSOI_ADMIN_KEY, else a file in the data dir."""
    if os.environ.get("FSOI_ADMIN_KEY"):
        return os.environ["FSOI_ADMIN_KEY"]
    f = data_dir() / "hub-admin.key"
    if not f.exists():
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(new_admin_key(), encoding="utf-8")
    return f.read_text(encoding="utf-8").strip()


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m fsoi.hub")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("serve")
    s.add_argument("--host", default="127.0.0.1", help="bind address (Tailscale IP to accept VPS agents)")
    s.add_argument("--port", type=int, default=8790)
    s.add_argument("--require-key", action="store_true",
                   help="always require the admin key, also from loopback (hub behind Tailscale Funnel / a proxy)")
    a = sub.add_parser("add-device", help="register a device; prints its token once")
    a.add_argument("device_id")
    a.add_argument("--label", default="")
    r = sub.add_parser("remove-device")
    r.add_argument("device_id")
    sub.add_parser("devices")
    args = ap.parse_args(argv)
    db = HubDB(db_path())
    if args.cmd == "serve":
        import uvicorn
        if sys.stdout is None or sys.stderr is None:      # pythonw (scheduled task): no console → log file
            log = open(data_dir() / "hub.log", "a", encoding="utf-8", buffering=1)
            sys.stdout = sys.stdout or log
            sys.stderr = sys.stderr or log
        from .logredact import log_config, scrub_file
        for name in ("hub.log", "hub.out.log", "hub.err.log"):
            scrub_file(data_dir() / name)
        uvicorn.run(create_app(db, admin_key(), require_key=args.require_key), host=args.host, port=args.port,
                    log_level="info", log_config=log_config())
    elif args.cmd == "add-device":
        token = db.add_device(args.device_id, args.label)
        print(f"device {args.device_id} registered. Token (shown once; put it in that device's agent.toml or FSOI_DEVICE_TOKEN):")
        print(token)
    elif args.cmd == "remove-device":
        db.remove_device(args.device_id)
        print("removed")
    elif args.cmd == "devices":
        for d in db.devices():
            print(d["id"], d["label"], d["agent_version"] or "-", d["last_seen"] or "never")
    return 0


if __name__ == "__main__":
    sys.exit(main())
