/**
 * Sentinel-1 IW scene geometry derived from the footprint (no annotation available, O3/§1.3).
 *
 * - Flight direction: from the mid-point of the first-acquired edge to the last-acquired edge
 *   (ascending: south → north edge; descending: north → south).
 * - Look direction: Sentinel-1 is right-looking → flight heading + 90°.
 * - Incidence: linear across track from near (`incidenceNearDeg`) to far (`incidenceFarDeg`).
 * - Acquisition time: linear along track between scene start and end (same as imagery/scenetime.py).
 * - Moving-target azimuth shift: Δaz ≈ sign · (R / V_sat) · v_los, with slant range
 *   R ≈ H / cos(θ) and v_los = ground-range velocity · sin(θ). The SIGN convention is a
 *   ruleset parameter, checked empirically against matched ships (see match-scene.ts).
 */
import { bearingDeg, destination, type LonLat } from "./geodesy";

export interface SarParams {
  altitudeM: number;
  satVelocityMs: number;
  incidenceNearDeg: number;
  incidenceFarDeg: number;
  azimuthShiftSign: 1 | -1;
}

type Pt = [number, number];
type Edge = [Pt, Pt];

function latOnEdge([[x1, y1], [x2, y2]]: Edge, lon: number): number {
  if (Math.abs(x2 - x1) < 1e-12) return (y1 + y2) / 2;
  return y1 + ((lon - x1) / (x2 - x1)) * (y2 - y1);
}
function lonOnEdge([[x1, y1], [x2, y2]]: Edge, lat: number): number {
  if (Math.abs(y2 - y1) < 1e-12) return (x1 + x2) / 2;
  return x1 + ((lat - y1) / (y2 - y1)) * (x2 - x1);
}
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

export class SceneGeometry {
  readonly south: Edge;
  readonly north: Edge;
  readonly west: Edge;
  readonly east: Edge;
  readonly flightDeg: number;
  readonly lookDeg: number;

  constructor(
    ring: Pt[],
    readonly startMs: number,
    readonly endMs: number,
    readonly orbit: "ascending" | "descending",
    readonly p: SarParams,
  ) {
    const first = ring[0];
    const last = ring[ring.length - 1];
    const corners =
      first && last && first[0] === last[0] && first[1] === last[1] ? ring.slice(0, -1) : ring;
    if (corners.length !== 4)
      throw new Error(`expected 4 footprint corners, got ${corners.length}`);
    const byLat = [...corners].sort((a, b) => a[1] - b[1]);
    const byLon = [...corners].sort((a, b) => a[0] - b[0]);
    const pair = (a: Pt[]): Edge => {
      const [p0, p1] = a;
      if (!p0 || !p1) throw new Error("bad footprint");
      return [p0, p1];
    };
    this.south = pair(byLat.slice(0, 2).sort((a, b) => a[0] - b[0]));
    this.north = pair(byLat.slice(2).sort((a, b) => a[0] - b[0]));
    this.west = pair(byLon.slice(0, 2).sort((a, b) => a[1] - b[1]));
    this.east = pair(byLon.slice(2).sort((a, b) => a[1] - b[1]));
    const mid = (e: Edge): LonLat => ({
      lon: (e[0][0] + e[1][0]) / 2,
      lat: (e[0][1] + e[1][1]) / 2,
    });
    const [from, to] =
      orbit === "ascending"
        ? [mid(this.south), mid(this.north)]
        : [mid(this.north), mid(this.south)];
    this.flightDeg = bearingDeg(from, to);
    this.lookDeg = (this.flightDeg + 90) % 360;
  }

  /** 0 at the first-acquired edge, 1 at the last. */
  alongFraction(p: LonLat): number {
    const ys = latOnEdge(this.south, p.lon);
    const yn = latOnEdge(this.north, p.lon);
    const f = Math.abs(yn - ys) < 1e-9 ? 0.5 : (p.lat - ys) / (yn - ys);
    return clamp01(this.orbit === "ascending" ? f : 1 - f);
  }

  timeAt(p: LonLat): number {
    return this.startMs + (this.endMs - this.startMs) * this.alongFraction(p);
  }

  /** 0 at near range, 1 at far range. Right-looking: ascending looks east, descending west. */
  acrossFraction(p: LonLat): number {
    const xw = lonOnEdge(this.west, p.lat);
    const xe = lonOnEdge(this.east, p.lat);
    const f = Math.abs(xe - xw) < 1e-9 ? 0.5 : (p.lon - xw) / (xe - xw);
    return clamp01(this.orbit === "ascending" ? f : 1 - f);
  }

  incidenceDeg(p: LonLat): number {
    return (
      this.p.incidenceNearDeg +
      (this.p.incidenceFarDeg - this.p.incidenceNearDeg) * this.acrossFraction(p)
    );
  }

  /**
   * Where a target moving with ground velocity v (m/s east, north) at true position p
   * appears in the image. Returns the shifted point and the signed shift in metres
   * along the flight direction.
   */
  apparentPosition(p: LonLat, v: { e: number; n: number }): { position: LonLat; shiftM: number } {
    const theta = (this.incidenceDeg(p) * Math.PI) / 180;
    const look = (this.lookDeg * Math.PI) / 180;
    const vGroundRange = v.e * Math.sin(look) + v.n * Math.cos(look); // + away from the radar
    const vLos = vGroundRange * Math.sin(theta);
    const slantRange = this.p.altitudeM / Math.cos(theta);
    const shiftM = this.p.azimuthShiftSign * (slantRange / this.p.satVelocityMs) * vLos;
    return { position: destination(p, this.flightDeg, shiftM), shiftM };
  }
}
