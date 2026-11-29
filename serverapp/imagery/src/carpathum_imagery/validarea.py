"""Actual valid-data area of a scene, vectorised from the Process API dataMask band.

The STAC footprint is an approximation: on the demo scene real data starts several km
inside it at the swath edge (5 of 81 tiles inside the footprint are empty). Matching must
use this polygon, otherwise "AIS here, radar nobody" fires where there is no image.
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import psycopg
import rasterio
from rasterio import features
from shapely.geometry import MultiPolygon, Polygon, mapping, shape
from shapely.ops import unary_union

from .config import database_url


def valid_polygon(tiles_dir: Path, decimate: int = 10) -> MultiPolygon:
    parts = []
    for path in sorted(tiles_dir.glob("*.tif")):
        with rasterio.open(path) as ds:
            full = ds.read(3) > 0
            h, w = full.shape[0] // decimate, full.shape[1] // decimate
            if h == 0 or w == 0 or not full.any():
                continue
            # Block minimum: a coarse pixel is valid only if all its fine pixels are valid.
            mask = (
                full[: h * decimate, : w * decimate]
                .reshape(h, decimate, w, decimate)
                .all(axis=(1, 3))
            )
            if not mask.any():
                continue
            transform = ds.transform * ds.transform.scale(decimate, decimate)
            for geom, val in features.shapes(mask.astype(np.uint8), mask=mask, transform=transform):
                if val == 1:
                    parts.append(shape(geom))
    merged = unary_union(parts).simplify(0.0005, preserve_topology=True) if parts else Polygon()
    if isinstance(merged, Polygon):
        return MultiPolygon([merged]) if not merged.is_empty else MultiPolygon()
    if isinstance(merged, MultiPolygon):
        return merged
    return MultiPolygon([g for g in getattr(merged, "geoms", []) if isinstance(g, Polygon)])


def store(scene_id: str) -> dict:
    with psycopg.connect(database_url(), autocommit=True) as conn:
        row = conn.execute("SELECT local_path FROM scenes WHERE id = %s", (scene_id,)).fetchone()
        if row is None or not row[0]:
            raise RuntimeError(f"scene {scene_id} has no downloaded tiles")
        poly = valid_polygon(Path(row[0]) / "tiles")
        conn.execute(
            "UPDATE scenes SET valid_area = ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON(%s), 4326)) WHERE id = %s",
            (json.dumps(mapping(poly)), scene_id),
        )
        stats = conn.execute(
            """SELECT round((ST_Area(valid_area::geography) / 1e6)::numeric),
                      round((ST_Area(ST_Intersection(footprint, aoi)::geography) / 1e6)::numeric)
               FROM scenes WHERE id = %s""",
            (scene_id,),
        ).fetchone()
    return {
        "scene_id": scene_id,
        "valid_km2": stats[0] if stats else None,
        "footprint_aoi_km2": stats[1] if stats else None,
    }
