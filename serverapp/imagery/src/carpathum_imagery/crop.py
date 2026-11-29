"""Evidence image crops from the local Sentinel-1 sigma0 tiles (pixels only, SPEC §2).

A crop is a VV dB greyscale image around a point with a marker, scale bar, north arrow, the
acquisition time and the Copernicus attribution burned in. Illustrative cases are labelled.
Same pixels as the detection (no Process API cost).
"""

from __future__ import annotations

import json
import math
from datetime import datetime
from pathlib import Path

import numpy as np
import psycopg
import rasterio
from PIL import Image, ImageDraw, ImageFont
from rasterio.merge import merge

from .config import database_url

M_PER_DEG_LAT = 111_132.0


def _font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for name in ("DejaVuSans.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default()


def render_crop(
    tiles: list[Path],
    lon: float,
    lat: float,
    half_size_m: float,
    acquired: datetime,
    marker_lonlat: list[tuple[float, float, str]],
    label: str,
    illustrative: bool,
    out: Path,
    px: int = 512,
) -> dict:
    dlat = half_size_m / M_PER_DEG_LAT
    dlon = half_size_m / (111_320.0 * math.cos(math.radians(lat)))
    bounds = (lon - dlon, lat - dlat, lon + dlon, lat + dlat)
    datasets = [rasterio.open(t) for t in tiles]
    try:
        near = [
            d
            for d in datasets
            if not (
                d.bounds.right < bounds[0]
                or d.bounds.left > bounds[2]
                or d.bounds.top < bounds[1]
                or d.bounds.bottom > bounds[3]
            )
        ]
        if not near:
            raise RuntimeError("no imagery tile covers this point")
        mosaic, transform = merge(near, bounds=bounds, nodata=0.0, indexes=[1, 3])
    finally:
        for d in datasets:
            d.close()
    vv, valid = mosaic[0], mosaic[1] > 0
    with np.errstate(divide="ignore", invalid="ignore"):
        db = 10 * np.log10(np.where(valid & (vv > 0), vv, np.nan))
    lo, hi = -25.0, 5.0  # fixed stretch: the same dB maps to the same grey in every report
    grey = np.nan_to_num((np.clip(db, lo, hi) - lo) / (hi - lo) * 255, nan=40).astype(np.uint8)
    img = Image.fromarray(grey, "L").resize((px, px), Image.Resampling.BILINEAR).convert("RGB")
    draw = ImageDraw.Draw(img)
    sx = px / grey.shape[1]
    sy = px / grey.shape[0]
    for mlon, mlat, kind in marker_lonlat:
        col, row = ~transform * (mlon, mlat)
        x, y = col * sx, row * sy
        colour = {"ais": (80, 170, 255), "radar": (255, 190, 60)}.get(kind, (255, 90, 90))
        r = 14
        if kind == "ais":
            draw.ellipse((x - r, y - r, x + r, y + r), outline=colour, width=3)
        else:
            draw.rectangle((x - r, y - r, x + r, y + r), outline=colour, width=3)
    # Scale bar (500 m or 1 km) and north arrow.
    m_per_px = 2 * half_size_m / px
    bar_m = 1000 if half_size_m >= 1500 else 500
    bar_px = bar_m / m_per_px
    f = _font(14)
    draw.rectangle((16, px - 34, 16 + bar_px, px - 28), fill=(255, 255, 255))
    draw.text((16, px - 26), f"{bar_m} m", fill=(255, 255, 255), font=f)
    draw.polygon([(px - 28, 18), (px - 36, 40), (px - 20, 40)], fill=(255, 255, 255))
    draw.text((px - 33, 42), "N", fill=(255, 255, 255), font=f)
    # Header + attribution.
    head = f"{acquired.strftime('%Y-%m-%d %H:%M:%S')} UTC  Sentinel-1 VV  {label}"
    draw.rectangle((0, 0, px, 22), fill=(0, 0, 0))
    draw.text((6, 3), head, fill=(255, 255, 255), font=f)
    if illustrative:
        draw.rectangle((0, 24, 150, 44), fill=(200, 60, 160))
        draw.text((6, 26), "ILLUSTRATIVE", fill=(255, 255, 255), font=f)
    draw.text(
        (6, px - 14),
        f"Contains modified Copernicus Sentinel data {acquired.year}",
        fill=(220, 220, 220),
        font=_font(10),
    )
    out.parent.mkdir(parents=True, exist_ok=True)
    img.save(out, "PNG", optimize=True)
    return {"path": str(out), "bounds": bounds, "stretch_db": [lo, hi], "m_per_px": m_per_px}


class NoRealPixelsError(RuntimeError):
    """The evidence rests on a constructed (illustrative) radar return: real imagery cannot show it."""


def crop_for_evidence(evidence_id: str, out: Path, half_size_m: float = 1500.0) -> dict:
    """Crop around an evidence item: real radar detections (squares) and the assessed vessel's
    AIS position at image time (circle). Constructed detections are never drawn on real pixels."""
    with psycopg.connect(database_url()) as conn:
        row = conn.execute(
            """SELECT e.scene_id, ST_X(e.geometry), ST_Y(e.geometry), e.illustrative, e.rule_id, e.detection_ids,
                      coalesce(e.time_from, s.acquired_at), s.local_path, a.vessel_id
               FROM evidence_items e JOIN scenes s ON s.id = e.scene_id
               JOIN assessments a ON a.id = e.assessment_id
               WHERE e.id = %s""",
            (evidence_id,),
        ).fetchone()
        if row is None or row[1] is None:
            raise RuntimeError(f"evidence {evidence_id} has no scene or geometry")
        scene_id, lon, lat, illustrative, rule_id, det_ids, image_time, local_path, vessel_id = row
        dets = conn.execute(
            "SELECT lon, lat, illustrative FROM detections WHERE id = ANY(%s)", (det_ids or [],)
        ).fetchall()
        if any(d[2] for d in dets):
            raise NoRealPixelsError(
                "evidence relies on a constructed radar return; no real image crop"
            )
        ais = conn.execute(
            """SELECT m.apparent_lon, m.apparent_lat FROM matches m
               JOIN vessel_identities i ON i.mmsi = m.mmsi::text AND i.vessel_id = %s
               WHERE m.scene_id = %s AND m.apparent_lon IS NOT NULL
                 AND m.run_id = (SELECT max(id) FROM match_runs WHERE scene_id = %s AND status = 'done')
               LIMIT 1""",
            (vessel_id, scene_id, scene_id),
        ).fetchone()
    markers: list[tuple[float, float, str]] = [(float(a), float(b), "radar") for a, b, _ in dets]
    if ais:
        markers.append((float(ais[0]), float(ais[1]), "ais"))
    if rule_id == "R01":
        markers.append((float(lon), float(lat), "radar"))  # the real target without AIS
    tiles = sorted((Path(local_path) / "tiles").glob("*.tif"))
    info = render_crop(
        tiles,
        float(lon),
        float(lat),
        half_size_m,
        image_time,
        markers,
        str(rule_id),
        bool(illustrative),
        out,
    )
    return {
        **info,
        "evidence_id": evidence_id,
        "scene_id": scene_id,
        "legend": "square = radar target (real imagery); circle = AIS position at image time, corrected for SAR azimuth shift",
    }


if __name__ == "__main__":
    import sys

    try:
        print(json.dumps(crop_for_evidence(sys.argv[1], Path(sys.argv[2])), default=str))
    except NoRealPixelsError as e:
        print(json.dumps({"no_real_pixels": True, "reason": str(e)}))
        sys.exit(3)
