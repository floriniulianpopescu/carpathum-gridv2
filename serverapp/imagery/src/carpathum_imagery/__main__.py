"""Imagery worker CLI.

python -m carpathum_imagery work [--once]     claim and run 'scene.detect' jobs
python -m carpathum_imagery detect <scene_id> run detection directly
"""

from __future__ import annotations

import json
import sys
import time

import psycopg

from . import detect, jobs, validarea
from .config import database_url


def _detect_job(payload: dict) -> dict:
    result = detect.run(payload["scene_id"])
    result["valid_area"] = validarea.store(payload["scene_id"])
    return result


HANDLERS = {"scene.detect": _detect_job}


def main(argv: list[str]) -> int:
    if not argv or argv[0] not in ("work", "detect", "valid-area"):
        print(__doc__)
        return 2
    if argv[0] == "valid-area":
        print(json.dumps(validarea.store(argv[1]), default=str))
        return 0
    if argv[0] == "detect":
        print(json.dumps(detect.run(argv[1]), default=str))
        return 0
    once = "--once" in argv
    with psycopg.connect(database_url(), autocommit=True) as conn:
        while True:
            ran = jobs.run_one(conn, HANDLERS)
            if once and not ran:
                return 0
            if not ran:
                time.sleep(5)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
