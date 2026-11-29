/** Track analysis primitives (pure): AIS gaps and physically impossible jumps. */
import { bearingDeg, distanceM } from "../geo/geodesy";
import type { AisFix } from "../geo/interpolate";

export interface Gap {
  from: AisFix;
  to: AisFix;
  durationMs: number;
  distanceM: number;
}

export interface Jump {
  from: AisFix;
  to: AisFix;
  distanceM: number;
  impliedSpeedKn: number;
  bearingDeg: number;
}

const KN = 0.514444;

/** Gaps longer than `minGapMin` between consecutive fixes (fixes sorted by time). */
export function findGaps(fixes: AisFix[], minGapMin: number): Gap[] {
  const out: Gap[] = [];
  for (let i = 1; i < fixes.length; i++) {
    const a = fixes[i - 1] as AisFix;
    const b = fixes[i] as AisFix;
    const dt = b.t - a.t;
    if (dt >= minGapMin * 60_000)
      out.push({ from: a, to: b, durationMs: dt, distanceM: distanceM(a, b) });
  }
  return out;
}

/**
 * Jumps: consecutive fixes whose implied speed exceeds `maxSpeedKn` over at least `minDistanceM`.
 * Short time steps are noisy, so speeds are only computed for steps ≥ `minDtS`.
 */
export function findJumps(
  fixes: AisFix[],
  cfg: { maxSpeedKn: number; minDistanceM: number; minDtS: number },
): Jump[] {
  const out: Jump[] = [];
  for (let i = 1; i < fixes.length; i++) {
    const a = fixes[i - 1] as AisFix;
    const b = fixes[i] as AisFix;
    const dtS = Math.max((b.t - a.t) / 1000, cfg.minDtS);
    const d = distanceM(a, b);
    const kn = d / dtS / KN;
    if (d >= cfg.minDistanceM && kn > cfg.maxSpeedKn) {
      out.push({ from: a, to: b, distanceM: d, impliedSpeedKn: kn, bearingDeg: bearingDeg(a, b) });
    }
  }
  return out;
}

/** Overlap of two time intervals in ms. */
export function overlapMs(
  a: { from: number; to: number },
  b: { from: number; to: number },
): number {
  return Math.max(0, Math.min(a.to, b.to) - Math.max(a.from, b.from));
}
