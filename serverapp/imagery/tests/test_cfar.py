import numpy as np

from carpathum_imagery.cfar import CfarParams, detect
from carpathum_imagery.ids import new_id, ulid

PIX = (10.0, 10.0)


def sea_scene(shape=(400, 400), seed=0):
    rng = np.random.default_rng(seed)
    # Sea clutter around -20 dB with gamma-distributed speckle.
    vv = 10 ** (-20 / 10) * rng.gamma(shape=4.0, scale=0.25, size=shape)
    return vv.astype(np.float32), np.ones(shape, dtype=bool)


def add_ship(vv, r, c, length_px, width_px=2, db=5.0, horizontal=True):
    v = 10 ** (db / 10)
    if horizontal:
        vv[r : r + width_px, c : c + length_px] = v
    else:
        vv[r : r + length_px, c : c + width_px] = v


def test_pure_sea_gives_no_detections():
    vv, sea = sea_scene()
    assert detect(vv, sea, PIX) == []


def test_finds_ship_with_length_and_axis():
    vv, sea = sea_scene()
    add_ship(vv, 200, 150, length_px=18, horizontal=True)  # ~180 m, east-west
    dets = detect(vv, sea, PIX)
    assert len(dets) == 1
    d = dets[0]
    assert abs(d.row - 200.5) < 1 and abs(d.col - 158.5) < 1
    assert 160 <= d.length_m <= 200
    assert abs(d.axis_deg - 90) < 5  # east-west axis
    assert d.contrast_db > 15


def test_north_south_axis():
    vv, sea = sea_scene()
    add_ship(vv, 150, 200, length_px=12, horizontal=False)
    (d,) = detect(vv, sea, PIX)
    assert d.axis_deg < 5 or d.axis_deg > 175


def test_two_ships_are_separate_detections():
    vv, sea = sea_scene()
    add_ship(vv, 100, 100, length_px=10)
    add_ship(vv, 300, 300, length_px=10)
    assert len(detect(vv, sea, PIX)) == 2


def test_land_is_masked():
    vv, sea = sea_scene()
    add_ship(vv, 200, 150, length_px=18)
    sea[150:260, 100:220] = False  # the "ship" is on land
    assert detect(vv, sea, PIX) == []


def test_weak_target_below_floor_is_ignored():
    vv, sea = sea_scene()
    add_ship(vv, 200, 150, length_px=10, db=-14.0)  # bright vs sea, but below -12 dB floor
    assert detect(vv, sea, PIX) == []


def test_huge_cluster_is_rejected_as_clutter():
    vv, sea = sea_scene(shape=(500, 500))
    add_ship(vv, 250, 10, length_px=60, width_px=3)  # 600 m: not a ship
    assert detect(vv, sea, PIX) == []


def test_detector_id_is_stable_and_changes_with_params():
    assert CfarParams().detector_id() == CfarParams().detector_id()
    assert CfarParams().detector_id() != CfarParams(k=6.0).detector_id()
    assert CfarParams().detector_id().startswith("cfar@2:")


def test_ulid_matches_ts_format():
    assert new_id("vsl", 0, bytes(10)) == "vsl_00000000000000000000000000"
    a, b = ulid(1_700_000_000_000), ulid(1_700_000_000_001)
    assert len(a) == 26 and a[:10] < b[:10]


def test_fragmented_ship_is_one_detection():
    vv, sea = sea_scene()
    add_ship(vv, 200, 150, length_px=8)  # bow part
    add_ship(vv, 200, 161, length_px=8)  # stern part, 3 px gap (sidelobe/gap)
    dets = detect(vv, sea, PIX)
    assert len(dets) == 1
    assert 170 <= dets[0].length_m <= 200


def test_ships_far_apart_stay_separate_after_merge():
    vv, sea = sea_scene()
    add_ship(vv, 200, 100, length_px=8)
    add_ship(vv, 200, 140, length_px=8)  # 32 px (~320 m) away
    assert len(detect(vv, sea, PIX)) == 2
