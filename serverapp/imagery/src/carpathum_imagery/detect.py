"""Run CFAR ship detection on a downloaded scene and write `detections` (SPEC §5.1).

For each Process API tile, a mosaic window = tile + halo is read from all tiles that
touch it, so the CFAR background is complete at tile borders. Only detections whose
centroid falls inside the tile's own core are kept, so nothing is counted twice.
"""

from __future__ import annotations

import hashlib
import json
import math
import time
from dataclasses import asdict
from datetime import datetime
from pathlib import Path

import psycopg
import rasterio
from rasterio.merge import merge
from rasterio.transform import xy
from shapely.geometry import MultiPolygon, Polygon, shape

from .cfar import CfarParams, detect
from .config import database_url
from .ids import new_id
from .landmask import load_land, sea_mask
from .scenetime import detection_time

M_PER_DEG_LAT = 111_132.0
M_PER_DEG_LON_EQ = 111_320.0


def _sha256_file(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def run(scene_id: str, params: CfarParams | None = None, halo_px: int = 60) -> dict:
    params = params or CfarParams()
    detector = params.detector_id()
    t0 = time.time()
    with psycopg.connect(database_url(), autocommit=True) as conn:
        row = conn.execute(
            """SELECT acquired_at, acquired_end, orbit_direction, ST_AsGeoJSON(footprint), local_path,
                      ST_XMin(aoi), ST_YMin(aoi), ST_XMax(aoi), ST_YMax(aoi)
               FROM scenes WHERE id = %s""",
            (scene_id,),
        ).fetchone()
        if row is None:
            raise RuntimeError(f"scene {scene_id} not found")
        start, end, orbit, fp_json, local_path, *aoi = row
        if not local_path:
            raise RuntimeError(f"scene {scene_id} has no downloaded tiles")
        done = conn.execute(
            "SELECT id FROM detection_runs WHERE scene_id = %s AND detector = %s AND status = 'done'",
            (scene_id, detector),
        ).fetchone()
        if done:
            return {"skipped": True, "run_id": done[0], "detector": detector}

        fp = shape(json.loads(fp_json))
        poly = fp.geoms[0] if isinstance(fp, MultiPolygon) else fp
        if not isinstance(poly, Polygon):
            raise RuntimeError(f"unexpected footprint geometry {fp.geom_type}")
        ring = [(float(x), float(y)) for x, y, *_ in poly.exterior.coords]
        scene_dir = Path(local_path)
        manifest_path = scene_dir / "manifest.json"
        manifest = json.loads(manifest_path.read_text())
        land, land_prov = load_land(tuple(aoi))  # type: ignore[arg-type]

        run_id = conn.execute(
            """INSERT INTO detection_runs (scene_id, detector, params, landmask, tiles_manifest_sha256)
               VALUES (%s, %s, %s, %s, %s) RETURNING id""",
            (
                scene_id,
                detector,
                json.dumps(asdict(params)),
                json.dumps(land_prov),
                _sha256_file(manifest_path),
            ),
        ).fetchone()[0]  # type: ignore[index]

        try:
            tiles = manifest["tiles"]
            paths = {
                (t["row"], t["col"]): scene_dir / "tiles" / f"r{t['row']:02d}_c{t['col']:02d}.tif"
                for t in tiles
            }
            datasets = {k: rasterio.open(p) for k, p in paths.items() if p.exists()}
            rows_out: list[tuple] = []
            per_tile: dict[str, int] = {}
            try:
                for (r, c), ds in datasets.items():
                    minx, miny, maxx, maxy = ds.bounds
                    resx, resy = ds.res
                    hb = (
                        minx - halo_px * resx,
                        miny - halo_px * resy,
                        maxx + halo_px * resx,
                        maxy + halo_px * resy,
                    )
                    near = [
                        d
                        for d in datasets.values()
                        if not (
                            d.bounds.right < hb[0]
                            or d.bounds.left > hb[2]
                            or d.bounds.top < hb[1]
                            or d.bounds.bottom > hb[3]
                        )
                    ]
                    mosaic, transform = merge(
                        near, bounds=hb, res=(resx, resy), nodata=0.0, indexes=[1, 3]
                    )
                    vv, valid = mosaic[0], mosaic[1] > 0
                    if not valid.any():
                        per_tile[f"r{r:02d}_c{c:02d}"] = 0
                        continue
                    sea = valid & sea_mask(land, vv.shape, transform)
                    mid_lat = (miny + maxy) / 2
                    pixel_m = (
                        resx * M_PER_DEG_LON_EQ * math.cos(math.radians(mid_lat)),
                        resy * M_PER_DEG_LAT,
                    )
                    n = 0
                    for d in detect(vv, sea, pixel_m, params):
                        lon, lat = xy(transform, d.row, d.col, offset="center")
                        if not (minx <= lon < maxx and miny <= lat < maxy):
                            continue  # belongs to a neighbouring tile's core
                        t = detection_time(lon, lat, ring, start, end, orbit)
                        rows_out.append(
                            (
                                new_id("det"),
                                scene_id,
                                t,
                                float(lon),
                                float(lat),
                                d.length_m,
                                None,
                                None,
                                detector,
                                None,
                                d.axis_deg,
                                d.pixels,
                                d.peak_db,
                                d.contrast_db,
                                d.z,
                                run_id,
                            )
                        )
                        n += 1
                    per_tile[f"r{r:02d}_c{c:02d}"] = n
            finally:
                for ds in datasets.values():
                    ds.close()

            with conn.transaction(), conn.cursor() as cur:
                cur.executemany(
                    """INSERT INTO detections (id, scene_id, time, lon, lat, length_m, heading_deg, confidence, detector,
                                              cfar_agrees, axis_deg, pixels, peak_db, contrast_db, z, run_id)
                       VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                    rows_out,
                )
                cur.execute(
                    "UPDATE detection_runs SET status='done', detections=%s, finished_at=now() WHERE id=%s",
                    (len(rows_out), run_id),
                )
                cur.execute("UPDATE scenes SET status='processed' WHERE id=%s", (scene_id,))
                cur.execute(
                    """INSERT INTO audit_events (actor, action, subject, details, prev_hash, hash)
                       VALUES ('imagery', 'scene.detected', %s, %s, '\\x00', '\\x00')""",
                    (
                        scene_id,
                        json.dumps(
                            {"run_id": run_id, "detector": detector, "detections": len(rows_out)}
                        ),
                    ),
                )
        except Exception as err:
            conn.execute(
                "UPDATE detection_runs SET status='failed', error=%s, finished_at=now() WHERE id=%s",
                (str(err)[:2000], run_id),
            )
            raise
    return {
        "run_id": run_id,
        "detector": detector,
        "detections": len(rows_out),
        "tiles_with_detections": sum(1 for v in per_tile.values() if v),
        "seconds": round(time.time() - t0, 1),
    }


def _iso(d: datetime) -> str:
    return d.isoformat()


if __name__ == "__main__":
    import sys

    print(json.dumps(run(sys.argv[1]), default=_iso))
