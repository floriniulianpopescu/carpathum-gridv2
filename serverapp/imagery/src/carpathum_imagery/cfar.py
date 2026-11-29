"""Two-parameter CFAR ship detector on Sentinel-1 sigma0 (explainable, SPEC §5.1).

Method (dB domain, VV):
  background(p) = pixels in a square window of side `background_px` around p,
                  minus a guard window of side `guard_px` (so a large ship does not
                  contaminate its own background); land / no-data pixels excluded.
  p is a target if   x_db(p) > mean_bg + k * std_bg   and   x_db(p) > floor_db.
Targets closer than `merge_px` are grouped (v2), then each group's own target pixels are measured; each cluster gives one detection with
an intensity-weighted centroid, a length along its principal axis and the axis
orientation (180° ambiguous: SAR alone cannot tell bow from stern).

Parameters are versioned; the detector string stored with every detection is
"cfar@<version>:<sha256(params)[:8]>". Thresholds are starting values, not calibrated.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import asdict, dataclass
from typing import cast

import numpy as np
from scipy import ndimage


@dataclass(frozen=True)
class CfarParams:
    version: str = "2"
    guard_px: int = 31  # ~310 m at 10 m pixels
    background_px: int = 91  # ~910 m
    k: float = 5.0
    floor_db: float = -12.0
    min_pixels: int = 2
    max_length_m: float = 450.0  # longer clusters are clutter/structures, not ships
    min_background_share: float = 0.5  # need at least half the ring to be valid sea
    # v2: SAR sidelobes / gaps split one ship into several clusters. Target pixels closer
    # than this are grouped into one detection (the ship is still measured on its own pixels).
    merge_px: int = 5  # ~50 m

    def detector_id(self) -> str:
        digest = hashlib.sha256(json.dumps(asdict(self), sort_keys=True).encode()).hexdigest()
        return f"cfar@{self.version}:{digest[:8]}"


@dataclass(frozen=True)
class PixelDetection:
    row: float  # intensity-weighted centroid, pixel coordinates
    col: float
    pixels: int
    length_m: float
    axis_deg: float  # principal-axis orientation from north, [0, 180)
    peak_db: float
    contrast_db: float  # (peak - background mean) in dB
    z: float  # (peak - mean) / std of background


def _box_sum(a: np.ndarray, size: int) -> np.ndarray:
    return ndimage.uniform_filter(a, size=size, mode="constant", cval=0.0) * (size * size)


def cfar_mask(
    vv: np.ndarray, sea: np.ndarray, p: CfarParams
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Return (target mask, x_db, background mean dB, background std dB)."""
    with np.errstate(divide="ignore", invalid="ignore"):
        x_db = 10.0 * np.log10(np.where(sea & (vv > 0), vv, np.nan))
    w = np.isfinite(x_db).astype(np.float64)
    x = np.nan_to_num(x_db, nan=0.0).astype(np.float64)

    n = _box_sum(w, p.background_px) - _box_sum(w, p.guard_px)
    s1 = _box_sum(x, p.background_px) - _box_sum(x, p.guard_px)
    s2 = _box_sum(x * x, p.background_px) - _box_sum(x * x, p.guard_px)
    ring = p.background_px**2 - p.guard_px**2
    enough = n >= p.min_background_share * ring
    with np.errstate(divide="ignore", invalid="ignore"):
        mean = np.where(enough, s1 / n, np.nan)
        var = np.where(enough, s2 / n - mean * mean, np.nan)
    std = np.sqrt(np.clip(var, 1e-6, None))
    target = (w > 0) & enough & (x_db > mean + p.k * std) & (x_db > p.floor_db)
    return target, x_db, mean, std


def detect(
    vv: np.ndarray, sea: np.ndarray, pixel_m: tuple[float, float], p: CfarParams | None = None
) -> list[PixelDetection]:
    """Detect ships. `pixel_m` = (metres per column, metres per row)."""
    p = p or CfarParams()
    target, x_db, mean, std = cfar_mask(vv, sea, p)
    grouped = ndimage.binary_dilation(
        target, structure=np.ones((3, 3), dtype=bool), iterations=max(0, p.merge_px // 2)
    )
    group_labels, n = cast(
        tuple[np.ndarray, int], ndimage.label(grouped, structure=np.ones((3, 3), dtype=bool))
    )
    labels = np.where(target, group_labels, 0)
    out: list[PixelDetection] = []
    if n == 0:
        return out
    dx, dy = pixel_m
    for idx, sl in enumerate(ndimage.find_objects(labels), start=1):
        if sl is None:
            continue
        rr, cc = np.nonzero(labels[sl] == idx)
        if rr.size < p.min_pixels:
            continue
        rr = rr + sl[0].start
        cc = cc + sl[1].start
        db = x_db[rr, cc]
        lin = np.power(10.0, db / 10.0)
        wsum = float(lin.sum())
        row = float((rr * lin).sum() / wsum)
        col = float((cc * lin).sum() / wsum)
        # Principal axis in metres (x east, y north; rows grow southwards).
        xm = (cc - col) * dx
        ym = -(rr - row) * dy
        if rr.size >= 2:
            cov = np.cov(np.vstack([xm, ym]))
            evals, evecs = np.linalg.eigh(cov)
            ax = evecs[:, int(np.argmax(evals))]
        else:
            ax = np.array([0.0, 1.0])
        proj = xm * ax[0] + ym * ax[1]
        length = float(proj.max() - proj.min() + max(dx, dy))
        if length > p.max_length_m:
            continue
        axis_deg = float(np.degrees(np.arctan2(ax[0], ax[1])) % 180.0)
        peak_i = int(np.argmax(db))
        pr, pc = rr[peak_i], cc[peak_i]
        out.append(
            PixelDetection(
                row=row,
                col=col,
                pixels=int(rr.size),
                length_m=round(length, 1),
                axis_deg=round(axis_deg, 1),
                peak_db=round(float(db[peak_i]), 2),
                contrast_db=round(float(db[peak_i] - mean[pr, pc]), 2),
                z=round(float((db[peak_i] - mean[pr, pc]) / std[pr, pc]), 2),
            )
        )
    return out
