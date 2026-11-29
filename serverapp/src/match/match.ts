/**
 * AIS ↔ radar matching at image time (SPEC §5.4, Q35). Pure: all database-derived flags
 * (shore, edge, reception) are passed in, so every classification rule is unit-testable.
 *
 * Classes:
 *   matched        radar target + AIS within tolerance
 *   dark           radar target, no AIS, AND AIS reception is shown there, AND offshore
 *   fake_position  AIS says a ship ≥ minLength is here, no radar target within tolerance,
 *                  offshore, away from the image edge
 *   undetermined   any case where the conditions for the above are not met (with a reason)
 */
import { distanceM, type LonLat } from "../geo/geodesy";
import { type AisFix, type InterpMethod, positionAt } from "../geo/interpolate";
import type { SceneGeometry } from "../geo/sar";

export interface MatchCfg {
  minRadiusM: number;
  geolocSigmaM: number;
  lengthRatioMin: number;
  lengthRatioMax: number;
  lengthToleranceM: number;
  minLengthForFakePositionM: number;
  bracketMaxGapMin: number;
  deadReckonMaxMin: number;
  ambiguousRadiusM: number;
}

export interface Detection extends LonLat {
  id: string;
  lengthM: number | null;
}

export interface Vessel {
  mmsi: number;
  fixes: AisFix[];
  lengthM: number | null;
}

export interface Prediction {
  mmsi: number;
  lengthM: number | null;
  method: InterpMethod;
  imageTimeMs: number | null;
  /** True AIS-interpolated position at its own image time. */
  position: LonLat | null;
  /** Where the radar should see it after the azimuth-shift correction. */
  apparent: LonLat | null;
  azimuthShiftM: number | null;
  uncertaintyM: number | null;
}

export type MatchClass = "matched" | "dark" | "fake_position" | "undetermined";
export type UndeterminedReason =
  | "below_resolution"
  | "near_shore"
  | "image_edge"
  | "no_reliable_ais"
  | "no_ais_reception"
  | "ambiguous_association";

export interface MatchRow {
  class: MatchClass;
  detectionId: string | null;
  mmsi: number | null;
  distanceM: number | null;
  radiusM: number | null;
  prediction: Prediction | null;
  lengthMismatch: boolean | null;
  reason: UndeterminedReason | null;
}

export interface PointFlags {
  nearShore: boolean;
  nearEdge: boolean;
  inImage: boolean;
  receptionOk: boolean;
}

/** Interpolate each vessel to the instant the radar imaged *its* location (2 passes). */
export function predict(v: Vessel, geom: SceneGeometry, cfg: MatchCfg): Prediction {
  const mid = (geom.startMs + geom.endMs) / 2;
  const first = positionAt(v.fixes, mid, cfg);
  if (!first.position) {
    return {
      mmsi: v.mmsi,
      lengthM: v.lengthM,
      method: "none",
      imageTimeMs: null,
      position: null,
      apparent: null,
      azimuthShiftM: null,
      uncertaintyM: null,
    };
  }
  const t = geom.timeAt(first.position);
  const at = positionAt(v.fixes, t, cfg);
  if (!at.position) {
    return {
      mmsi: v.mmsi,
      lengthM: v.lengthM,
      method: "none",
      imageTimeMs: t,
      position: null,
      apparent: null,
      azimuthShiftM: null,
      uncertaintyM: null,
    };
  }
  const shifted = geom.apparentPosition(at.position, at.velocity ?? { e: 0, n: 0 });
  return {
    mmsi: v.mmsi,
    lengthM: v.lengthM,
    method: at.method,
    imageTimeMs: t,
    position: at.position,
    apparent: shifted.position,
    azimuthShiftM: shifted.shiftM,
    uncertaintyM: at.uncertaintyM,
  };
}

export function radiusFor(p: Prediction, cfg: MatchCfg): number {
  return Math.max(cfg.minRadiusM, (p.uncertaintyM ?? 0) + 2 * cfg.geolocSigmaM);
}

export function lengthMismatch(
  radarM: number | null,
  aisM: number | null,
  cfg: MatchCfg,
): boolean | null {
  if (radarM === null || aisM === null || aisM <= 0) return null;
  if (Math.abs(radarM - aisM) <= cfg.lengthToleranceM) return false;
  const ratio = radarM / aisM;
  return ratio < cfg.lengthRatioMin || ratio > cfg.lengthRatioMax;
}

export function matchAndClassify(
  detections: Detection[],
  predictions: Prediction[],
  detFlags: Map<string, PointFlags>,
  predFlags: Map<number, PointFlags>,
  cfg: MatchCfg,
): MatchRow[] {
  // Greedy one-to-one assignment by increasing distance (deterministic tie-break on ids).
  const pairs: { d: Detection; p: Prediction; dist: number; radius: number }[] = [];
  for (const p of predictions) {
    if (!p.apparent) continue;
    const radius = radiusFor(p, cfg);
    for (const d of detections) {
      const dist = distanceM(d, p.apparent);
      if (dist <= radius) pairs.push({ d, p, dist, radius });
    }
  }
  pairs.sort((a, b) => a.dist - b.dist || a.d.id.localeCompare(b.d.id) || a.p.mmsi - b.p.mmsi);
  const usedD = new Set<string>();
  const usedP = new Set<number>();
  const rows: MatchRow[] = [];
  for (const { d, p, dist, radius } of pairs) {
    if (usedD.has(d.id) || usedP.has(p.mmsi)) continue;
    usedD.add(d.id);
    usedP.add(p.mmsi);
    rows.push({
      class: "matched",
      detectionId: d.id,
      mmsi: p.mmsi,
      distanceM: dist,
      radiusM: radius,
      prediction: p,
      lengthMismatch: lengthMismatch(d.lengthM, p.lengthM, cfg),
      reason: null,
    });
  }

  // Second pass: leftover radar target + leftover AIS close together with consistent length are
  // probably the same ship outside the strict tolerance. Never call either side suspicious.
  const loose: { d: Detection; p: Prediction; dist: number }[] = [];
  for (const p of predictions) {
    if (!p.apparent || usedP.has(p.mmsi)) continue;
    for (const d of detections) {
      if (usedD.has(d.id)) continue;
      const dist = distanceM(d, p.apparent);
      if (dist <= cfg.ambiguousRadiusM && lengthMismatch(d.lengthM, p.lengthM, cfg) !== true)
        loose.push({ d, p, dist });
    }
  }
  loose.sort((a, b) => a.dist - b.dist || a.d.id.localeCompare(b.d.id) || a.p.mmsi - b.p.mmsi);
  for (const { d, p, dist } of loose) {
    if (usedD.has(d.id) || usedP.has(p.mmsi)) continue;
    usedD.add(d.id);
    usedP.add(p.mmsi);
    rows.push({
      class: "undetermined",
      reason: "ambiguous_association",
      detectionId: d.id,
      mmsi: p.mmsi,
      distanceM: dist,
      radiusM: radiusFor(p, cfg),
      prediction: p,
      lengthMismatch: lengthMismatch(d.lengthM, p.lengthM, cfg),
    });
  }

  for (const d of detections) {
    if (usedD.has(d.id)) continue;
    const f = detFlags.get(d.id);
    const base = {
      detectionId: d.id,
      mmsi: null,
      distanceM: null,
      radiusM: null,
      prediction: null,
      lengthMismatch: null,
    };
    if (!f || !f.receptionOk)
      rows.push({ ...base, class: "undetermined", reason: "no_ais_reception" });
    else if (f.nearShore) rows.push({ ...base, class: "undetermined", reason: "near_shore" });
    else rows.push({ ...base, class: "dark", reason: null });
  }

  for (const p of predictions) {
    if (usedP.has(p.mmsi)) continue;
    const base = {
      detectionId: null,
      mmsi: p.mmsi,
      distanceM: null,
      radiusM: p.apparent ? radiusFor(p, cfg) : null,
      prediction: p,
      lengthMismatch: null,
    };
    if (!p.apparent) {
      rows.push({ ...base, class: "undetermined", reason: "no_reliable_ais" });
      continue;
    }
    const f = predFlags.get(p.mmsi);
    if (!f || !f.inImage) continue; // not observable by this scene at all: no row
    if (p.lengthM === null || p.lengthM < cfg.minLengthForFakePositionM)
      rows.push({ ...base, class: "undetermined", reason: "below_resolution" });
    else if (f.nearShore) rows.push({ ...base, class: "undetermined", reason: "near_shore" });
    else if (f.nearEdge) rows.push({ ...base, class: "undetermined", reason: "image_edge" });
    else rows.push({ ...base, class: "fake_position", reason: null });
  }
  return rows;
}
