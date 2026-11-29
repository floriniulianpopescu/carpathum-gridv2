/**
 * AIS position at an exact instant (SPEC §5.2, Q36).
 *   1. bracketed: positions within `bracketMaxGapMin` before AND after → great-circle
 *      interpolation; uncertainty grows with the shorter bracket gap.
 *   2. dead reckoning: nearest position within `deadReckonMaxMin` on one side, using SOG/COG;
 *      uncertainty = 50 m + 0.5 kn × Δt.
 *   3. none: "no reliable AIS at image time" (→ undetermined, never 'dark').
 */
import { destination, distanceM, interpolateGc, type LonLat } from "./geodesy";

export interface AisFix extends LonLat {
  t: number; // epoch ms
  sogKn: number | null;
  cogDeg: number | null;
}

export type InterpMethod = "great_circle" | "dead_reckoning" | "none";

export interface Interpolated {
  method: InterpMethod;
  position: LonLat | null;
  uncertaintyM: number | null;
  /** Velocity at image time (m/s east, north) if known. */
  velocity: { e: number; n: number } | null;
  gapMs: number | null;
}

const KN = 0.514444;
const BASE_UNCERTAINTY_M = 50;

function velocityFrom(
  sogKn: number | null,
  cogDeg: number | null,
): { e: number; n: number } | null {
  if (sogKn === null || cogDeg === null) return null;
  const v = sogKn * KN;
  const c = (cogDeg * Math.PI) / 180;
  return { e: v * Math.sin(c), n: v * Math.cos(c) };
}

/** `fixes` must be sorted by time ascending. */
export function positionAt(
  fixes: AisFix[],
  t: number,
  cfg: { bracketMaxGapMin: number; deadReckonMaxMin: number },
): Interpolated {
  const bracket = cfg.bracketMaxGapMin * 60_000;
  const drMax = cfg.deadReckonMaxMin * 60_000;
  let before: AisFix | null = null;
  let after: AisFix | null = null;
  for (const f of fixes) {
    if (f.t <= t) before = f;
    else {
      after = f;
      break;
    }
  }

  if (before && after && t - before.t <= bracket && after.t - t <= bracket) {
    const span = after.t - before.t;
    const frac = span === 0 ? 0 : (t - before.t) / span;
    const position = interpolateGc(before, after, frac);
    const legMs = Math.min(t - before.t, after.t - t);
    // Velocity from the leg itself when it is long enough, else from reported SOG/COG.
    let velocity = velocityFrom(before.sogKn ?? after.sogKn, before.cogDeg ?? after.cogDeg);
    if (span > 5_000) {
      const d = distanceM(before, after);
      if (d > 1) {
        const dLon = ((after.lon - before.lon) * Math.PI) / 180;
        const midLat = (((before.lat + after.lat) / 2) * Math.PI) / 180;
        const e = dLon * 6_371_008.8 * Math.cos(midLat);
        const n = (((after.lat - before.lat) * Math.PI) / 180) * 6_371_008.8;
        velocity = { e: (e / span) * 1000, n: (n / span) * 1000 };
      } else velocity = { e: 0, n: 0 };
    }
    return {
      method: "great_circle",
      position,
      uncertaintyM: BASE_UNCERTAINTY_M + 0.5 * KN * (legMs / 1000),
      velocity,
      gapMs: span,
    };
  }

  // Dead reckoning from the closer side that has SOG/COG.
  const candidates = [before, after]
    .filter(
      (f): f is AisFix =>
        f !== null && Math.abs(t - f.t) <= drMax && f.sogKn !== null && f.cogDeg !== null,
    )
    .sort((a, b) => Math.abs(t - a.t) - Math.abs(t - b.t));
  const src = candidates[0];
  if (src && src.sogKn !== null && src.cogDeg !== null) {
    const dtS = (t - src.t) / 1000; // negative when reckoning backwards
    const dist = src.sogKn * KN * Math.abs(dtS);
    const brg = dtS >= 0 ? src.cogDeg : (src.cogDeg + 180) % 360;
    return {
      method: "dead_reckoning",
      position: destination(src, brg, dist),
      uncertaintyM: BASE_UNCERTAINTY_M + 0.5 * KN * Math.abs(dtS),
      velocity: velocityFrom(src.sogKn, src.cogDeg),
      gapMs: Math.abs(t - src.t),
    };
  }

  return { method: "none", position: null, uncertaintyM: null, velocity: null, gapMs: null };
}
