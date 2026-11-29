from datetime import UTC, datetime

import pytest

from carpathum_imagery.scenetime import detection_time, footprint_edges

# Real footprint of the demo scene (ascending, rounded).
RING = [(14.75, 55.78), (15.3, 54.29), (19.34, 54.71), (18.94, 56.2), (14.75, 55.78)]
START = datetime(2026, 11, 26, 16, 35, 57, 578974, tzinfo=UTC)
END = datetime(2026, 11, 26, 16, 36, 22, 577591, tzinfo=UTC)


def test_edges_are_south_and_north():
    south, north = footprint_edges(RING)
    assert south == [(15.3, 54.29), (19.34, 54.71)]
    assert north == [(14.75, 55.78), (18.94, 56.2)]


def test_ascending_south_edge_is_start_north_edge_is_end():
    assert detection_time(15.3, 54.29, RING, START, END, "ascending") == START
    assert detection_time(18.94, 56.2, RING, START, END, "ascending") == END


def test_midway_is_half_duration_and_descending_flips():
    lon = 17.0
    south_lat = 54.29 + (lon - 15.3) / (19.34 - 15.3) * (54.71 - 54.29)
    north_lat = 55.78 + (lon - 14.75) / (18.94 - 14.75) * (56.2 - 55.78)
    mid = (south_lat + north_lat) / 2
    half = (END - START) / 2
    assert (
        abs(
            (
                detection_time(lon, mid, RING, START, END, "ascending") - (START + half)
            ).total_seconds()
        )
        < 1e-3
    )
    assert (
        abs(
            (
                detection_time(lon, mid, RING, START, END, "descending") - (START + half)
            ).total_seconds()
        )
        < 1e-3
    )
    assert detection_time(15.3, 54.29, RING, START, END, "descending") == END


def test_outside_is_clamped_and_bad_ring_rejected():
    assert detection_time(16.0, 50.0, RING, START, END, "ascending") == START
    with pytest.raises(ValueError):
        footprint_edges([(0, 0), (1, 0), (1, 1)])
