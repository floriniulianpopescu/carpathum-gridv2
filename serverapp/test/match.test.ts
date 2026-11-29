import { describe, expect, test } from "bun:test";
import { destination, distanceM } from "../src/geo/geodesy";
import { type AisFix, positionAt } from "../src/geo/interpolate";
import { SceneGeometry } from "../src/geo/sar";
import {
  type Detection,
  lengthMismatch,
  type MatchCfg,
  matchAndClassify,
  type PointFlags,
  type Prediction,
  predict,
} from "../src/match/match";
import { matching, sar } from "../src/rules/ruleset";

const cfg: MatchCfg = matching;
// Real demo-scene footprint (ascending) and times.
const RING: [number, number][] = [
  [14.75, 55.78],
  [15.3, 54.29],
  [19.34, 54.71],
  [18.94, 56.2],
  [14.75, 55.78],
];
const START = Date.parse("2026-11-26T16:35:57.578Z");
const END = Date.parse("2026-11-26T16:36:22.577Z");
const geom = new SceneGeometry(RING, START, END, "ascending", sar);
const min = 60_000;

function track(
  start: { lon: number; lat: number },
  cogDeg: number,
  sogKn: number,
  t0: number,
  n: number,
  stepMs: number,
): AisFix[] {
  return Array.from({ length: n }, (_, i) => {
    const p = destination(start, cogDeg, sogKn * 0.514444 * ((i * stepMs) / 1000));
    return { ...p, t: t0 + i * stepMs, sogKn, cogDeg };
  });
}

describe("interpolation", () => {
  const fixes = track({ lon: 15.5, lat: 55.0 }, 90, 12, START - 5 * min, 11, min);

  test("bracketed great-circle interpolation lands on the track", () => {
    const r = positionAt(fixes, START + 30_000, cfg);
    expect(r.method).toBe("great_circle");
    const expected = destination({ lon: 15.5, lat: 55.0 }, 90, 12 * 0.514444 * 330);
    expect(distanceM(r.position ?? { lon: 0, lat: 0 }, expected)).toBeLessThan(5);
    expect(r.velocity?.e).toBeCloseTo(12 * 0.514444, 1);
  });

  test("dead reckoning when only one side is available", () => {
    const r = positionAt(fixes.slice(0, 3), START + 10 * min, cfg); // last fix 3 min before START
    expect(r.method).toBe("dead_reckoning");
    expect(r.uncertaintyM ?? 0).toBeGreaterThan(200);
  });

  test("no reliable AIS beyond the dead-reckoning limit", () => {
    expect(positionAt(fixes.slice(0, 1), START + 60 * min, cfg).method).toBe("none");
  });
});

describe("SAR geometry", () => {
  test("ascending: flight roughly north, looking east; time grows northwards", () => {
    expect(geom.flightDeg).toBeGreaterThan(340);
    expect(geom.lookDeg).toBeGreaterThan(70);
    expect(geom.lookDeg).toBeLessThan(100);
    expect(geom.timeAt({ lon: 15.3, lat: 54.29 })).toBe(START);
    expect(geom.timeAt({ lon: 18.94, lat: 56.2 })).toBe(END);
  });

  test("incidence grows from west (near range) to east (far range)", () => {
    expect(geom.incidenceDeg({ lon: 15.2, lat: 55.0 })).toBeLessThan(
      geom.incidenceDeg({ lon: 18.5, lat: 55.0 }),
    );
  });

  test("a stationary ship is not shifted; a ship moving in range is shifted ~100 m per m/s", () => {
    const p = { lon: 16.0, lat: 55.2 };
    expect(geom.apparentPosition(p, { e: 0, n: 0 }).shiftM).toBeCloseTo(0, 9);
    const look = (geom.lookDeg * Math.PI) / 180;
    const v = { e: 5 * Math.sin(look), n: 5 * Math.cos(look) }; // 5 m/s away from the radar
    const { shiftM } = geom.apparentPosition(p, v);
    expect(Math.abs(shiftM)).toBeGreaterThan(250);
    expect(Math.abs(shiftM)).toBeLessThan(400);
    // moving along track (perpendicular to look) gives ~no shift
    const along = (geom.flightDeg * Math.PI) / 180;
    expect(
      Math.abs(geom.apparentPosition(p, { e: 5 * Math.sin(along), n: 5 * Math.cos(along) }).shiftM),
    ).toBeLessThan(5);
  });
});

describe("classification", () => {
  const ok: PointFlags = { nearShore: false, nearEdge: false, inImage: true, receptionOk: true };
  const pred = (
    mmsi: number,
    lon: number,
    lat: number,
    lengthM: number | null = 150,
  ): Prediction => ({
    mmsi,
    lengthM,
    method: "great_circle",
    imageTimeMs: START,
    position: { lon, lat },
    apparent: { lon, lat },
    azimuthShiftM: 0,
    uncertaintyM: 60,
  });
  const det = (id: string, lon: number, lat: number, lengthM: number | null = 150): Detection => ({
    id,
    lon,
    lat,
    lengthM,
  });

  test("match within tolerance; one-to-one by nearest distance", () => {
    const p = pred(1, 15.5, 55.0);
    const near = destination(p.position ?? { lon: 0, lat: 0 }, 0, 100);
    const far = destination(p.position ?? { lon: 0, lat: 0 }, 0, 250);
    const rows = matchAndClassify(
      [det("a", far.lon, far.lat), det("b", near.lon, near.lat)],
      [p],
      new Map([
        ["a", ok],
        ["b", ok],
      ]),
      new Map([[1, ok]]),
      cfg,
    );
    const m = rows.find((r) => r.class === "matched");
    expect(m?.detectionId).toBe("b");
    expect(rows.find((r) => r.detectionId === "a")?.class).toBe("dark");
  });

  test("radar target without AIS is 'dark' ONLY with shown reception and offshore", () => {
    const d = det("x", 16.3, 55.7);
    expect(matchAndClassify([d], [], new Map([["x", ok]]), new Map(), cfg)[0]?.class).toBe("dark");
    expect(
      matchAndClassify([d], [], new Map([["x", { ...ok, receptionOk: false }]]), new Map(), cfg)[0],
    ).toMatchObject({ class: "undetermined", reason: "no_ais_reception" });
    expect(
      matchAndClassify([d], [], new Map([["x", { ...ok, nearShore: true }]]), new Map(), cfg)[0],
    ).toMatchObject({ class: "undetermined", reason: "near_shore" });
  });

  test("AIS without radar target: fake_position only for large ships offshore, away from edge", () => {
    const run = (p: Prediction, f: PointFlags) =>
      matchAndClassify([], [p], new Map(), new Map([[p.mmsi, f]]), cfg)[0];
    expect(run(pred(1, 15.5, 55.0, 150), ok)?.class).toBe("fake_position");
    expect(run(pred(2, 15.5, 55.0, 20), ok)).toMatchObject({
      class: "undetermined",
      reason: "below_resolution",
    });
    expect(run(pred(3, 15.5, 55.0, null), ok)).toMatchObject({
      class: "undetermined",
      reason: "below_resolution",
    });
    expect(run(pred(4, 15.5, 55.0), { ...ok, nearShore: true })).toMatchObject({
      class: "undetermined",
      reason: "near_shore",
    });
    expect(run(pred(5, 15.5, 55.0), { ...ok, nearEdge: true })).toMatchObject({
      class: "undetermined",
      reason: "image_edge",
    });
    expect(run(pred(6, 15.5, 55.0), { ...ok, inImage: false })).toBeUndefined();
  });

  test("length mismatch: outside the measured ratio band and beyond the absolute tolerance", () => {
    expect(lengthMismatch(150, 150, cfg)).toBe(false);
    expect(lengthMismatch(46, 89, cfg)).toBe(false); // 0.52: honest ship on the demo scene
    expect(lengthMismatch(132, 90, cfg)).toBe(false); // 1.47: honest ship on the demo scene
    expect(lengthMismatch(320, 150, cfg)).toBe(true); // 2.13
    expect(lengthMismatch(50, 150, cfg)).toBe(true); // 0.33
    expect(lengthMismatch(40, 15, cfg)).toBe(true); // 2.67 and 25 m off
    expect(lengthMismatch(30, 12, cfg)).toBe(false); // 18 m off: within the absolute tolerance
    expect(lengthMismatch(null, 150, cfg)).toBeNull();
  });

  test("predict uses the image time at the vessel's own location", () => {
    const fixes = track({ lon: 16.0, lat: 55.9 }, 0, 0.1, START - 5 * min, 11, min);
    const p = predict({ mmsi: 9, fixes, lengthM: 100 }, geom, cfg);
    expect(p.method).toBe("great_circle");
    expect(p.imageTimeMs ?? 0).toBeGreaterThan(START + 15_000); // northern part acquired late
  });

  test("leftover radar target + leftover AIS nearby with similar length → ambiguous, never dark/fake", () => {
    const p: Prediction = {
      ...pred(7, 15.6, 55.6, 274),
      method: "dead_reckoning",
      uncertaintyM: 420,
    };
    const at = destination(p.apparent ?? { lon: 0, lat: 0 }, 45, 991);
    const rows = matchAndClassify(
      [det("t", at.lon, at.lat, 264)],
      [p],
      new Map([["t", ok]]),
      new Map([[7, ok]]),
      cfg,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      class: "undetermined",
      reason: "ambiguous_association",
      detectionId: "t",
      mmsi: 7,
    });
  });

  test("ambiguous pass does not pair ships with clearly different lengths", () => {
    const p: Prediction = { ...pred(8, 15.6, 55.6, 274), uncertaintyM: 420 };
    const at = destination(p.apparent ?? { lon: 0, lat: 0 }, 45, 991);
    const classes = matchAndClassify(
      [det("s", at.lon, at.lat, 40)],
      [p],
      new Map([["s", ok]]),
      new Map([[8, ok]]),
      cfg,
    )
      .map((r) => r.class)
      .sort();
    expect(classes).toEqual(["dark", "fake_position"]);
  });
});
