"""Imagery worker CLI.

python -m carpathum_imagery work [--once]     claim and run 'scene.detect' jobs
python -m carpathum_imagery detect <scene_id> run detection directly
"""

from __future__ import annotations

import json
import sys
import time

import psycopg

from . import detect, jobs
from .config import database_url

HANDLERS = {"scene.detect": lambda payload: detect.run(payload["scene_id"])}


def main(argv: list[str]) -> int:
    if not argv or argv[0] not in ("work", "detect"):
        print(__doc__)
        return 2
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
