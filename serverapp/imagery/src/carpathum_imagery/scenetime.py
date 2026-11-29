"""Per-detection acquisition time without the SAR annotation.

The Process API output has no azimuth-time grid, so time is interpolated along track
between the scene's start and end edges of the footprint:
  ascending pass  → the southern edge is acquired first,
  descending pass → the northern edge is acquired first.
For a 25 s slice this is accurate to about a second, i.e. a few metres for a ship at
15 kn. The method is stored with every match ("along_track_interpolation").
"""

from __future__ import annotations

from datetime import datetime, timedelta


def _lat_on_edge(edge: list[tuple[float, float]], lon: float) -> float:
    (x1, y1), (x2, y2) = edge
    if abs(x2 - x1) < 1e-12:
        return (y1 + y2) / 2
    t = (lon - x1) / (x2 - x1)
    return y1 + t * (y2 - y1)


def footprint_edges(
    ring: list[tuple[float, float]],
) -> tuple[list[tuple[float, float]], list[tuple[float, float]]]:
    """(southern edge, northern edge) of a 4-corner footprint ring (closed or not)."""
    corners = ring[:-1] if ring[0] == ring[-1] else ring
    if len(corners) != 4:
        raise ValueError(f"expected a 4-corner footprint, got {len(corners)} corners")
    by_lat = sorted(corners, key=lambda p: p[1])
    south = sorted(by_lat[:2])
    north = sorted(by_lat[2:])
    return south, north


def detection_time(
    lon: float,
    lat: float,
    ring: list[tuple[float, float]],
    start: datetime,
    end: datetime,
    orbit_direction: str,
) -> datetime:
    south, north = footprint_edges(ring)
    ys, yn = _lat_on_edge(south, lon), _lat_on_edge(north, lon)
    frac = 0.5 if abs(yn - ys) < 1e-9 else (lat - ys) / (yn - ys)
    frac = min(1.0, max(0.0, frac))
    if orbit_direction == "descending":
        frac = 1.0 - frac
    return start + timedelta(seconds=(end - start).total_seconds() * frac)
