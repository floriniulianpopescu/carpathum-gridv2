"""Environment for the imagery worker. Values come from serverapp/.env (uv run --env-file)."""

import os
from pathlib import Path

SERVERAPP = Path(__file__).resolve().parents[3]


def database_url() -> str:
    url = os.environ.get("DATABASE_URL", "")
    if not url:
        raise RuntimeError("DATABASE_URL is not set (run with: uv run --env-file ../.env ...)")
    return url


def data_dir() -> Path:
    return Path(os.environ.get("DATA_DIR") or SERVERAPP / "data")


def demo_mode() -> str:
    mode = os.environ.get("DEMO_MODE", "live")
    if mode not in ("live", "record", "offline"):
        raise RuntimeError(f"DEMO_MODE must be live|record|offline, got {mode!r}")
    return mode
