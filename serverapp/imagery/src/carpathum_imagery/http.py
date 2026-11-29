"""Outbound downloads for the imagery worker (mirror of src/lib/http.ts fetchToFile).

Files are immutable reference data: an existing file is reused in every mode; in
DEMO_MODE=offline a missing file is a loud error.
"""

import shutil
import urllib.request
from pathlib import Path

from .config import demo_mode


class OfflineCacheMissError(RuntimeError):
    pass


def fetch_to_file(url: str, dest: Path) -> Path:
    if dest.exists():
        return dest
    if demo_mode() == "offline":
        raise OfflineCacheMissError(f"DEMO_MODE=offline and {dest} is missing (source {url})")
    if not url.startswith("https://"):
        raise ValueError("only https downloads are allowed")
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_suffix(dest.suffix + ".part")
    with urllib.request.urlopen(url, timeout=120) as res, part.open("wb") as out:  # noqa: S310 (https enforced above)
        shutil.copyfileobj(res, out)
    part.rename(dest)
    return dest
