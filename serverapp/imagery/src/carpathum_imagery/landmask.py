"""Land mask from Natural Earth 10m land + minor islands (public domain, v5.1.2).

Natural Earth is a 1:10M product, so its coastline can be off by several hundred
metres. Land is therefore buffered (default 500 m) before masking; detections in
that band are not produced. This is a stated limitation, not a hidden one.
"""

from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path

import numpy as np
from affine import Affine
from rasterio import features
from shapely import affinity
from shapely.geometry import box, shape
from shapely.geometry.base import BaseGeometry
from shapely.ops import unary_union

from .config import data_dir
from .http import fetch_to_file

BASE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson"
FILES = ("ne_10m_land.geojson", "ne_10m_minor_islands.geojson")


def _sha256(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def load_land(
    bbox: tuple[float, float, float, float], buffer_m: float = 500.0
) -> tuple[BaseGeometry, dict]:
    """Land within bbox (+ margin), buffered by `buffer_m`. Returns (geometry, provenance)."""
    minx, miny, maxx, maxy = bbox
    margin = 0.1
    clip = box(minx - margin, miny - margin, maxx + margin, maxy + margin)
    parts: list[BaseGeometry] = []
    prov: dict = {"source_id": "src_naturalearth", "buffer_m": buffer_m, "files": {}}
    for name in FILES:
        path = fetch_to_file(f"{BASE}/{name}", data_dir() / "reference" / "naturalearth" / name)
        prov["files"][name] = _sha256(path)
        with path.open() as f:
            fc = json.load(f)
        for feat in fc["features"]:
            g = shape(feat["geometry"])
            if g.intersects(clip):
                parts.append(g.intersection(clip))
    land = unary_union(parts) if parts else box(0, 0, 0, 0)
    # Buffer isotropically in metres: scale lon by cos(lat) so degrees become ~equal-length.
    k = math.cos(math.radians((miny + maxy) / 2))
    m_per_deg = 111_320.0
    scaled = affinity.scale(land, xfact=k, yfact=1.0, origin=(0, 0))
    buffered = scaled.buffer(buffer_m / m_per_deg)
    return affinity.scale(buffered, xfact=1 / k, yfact=1.0, origin=(0, 0)), prov


def sea_mask(land: BaseGeometry, shape_hw: tuple[int, int], transform: Affine) -> np.ndarray:
    """True where the pixel is sea (not land, not within the buffer)."""
    if land.is_empty:
        return np.ones(shape_hw, dtype=bool)
    on_land = features.rasterize(
        [(land, 1)],
        out_shape=shape_hw,
        transform=transform,
        fill=0,
        dtype="uint8",
        all_touched=True,
    )
    return np.asarray(on_land == 0)
