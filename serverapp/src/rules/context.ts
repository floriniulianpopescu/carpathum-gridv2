/** Everything a rule may look at for one vessel + window. Built from the DB by src/assess/context-db.ts. */
import type { LonLat } from "../geo/geodesy";
import type { AisFix } from "../geo/interpolate";

export interface CellState {
  windowStart: number; // epoch ms, 1 h windows
  state: "clean" | "degraded" | "jammed" | "unknown";
  aircraftN: number;
  ring: [number, number][]; // cell polygon (lon, lat)
}

export interface SceneObservation {
  sceneId: string;
  imageTime: number;
  class: "matched" | "dark" | "fake_position" | "undetermined";
  reason: string | null;
  detectionId: string | null;
  distanceM: number | null;
  aisPosition: LonLat | null;
  radarLengthM: number | null;
  aisLengthM: number | null;
  interpMethod: string | null;
  illustrative: boolean;
}

export interface DarkDetection {
  sceneId: string;
  detectionId: string;
  imageTime: number;
  position: LonLat;
  lengthM: number | null;
  illustrative: boolean;
}

export interface SanctionsHit {
  listId: string;
  listVersion: string;
  entryRef: string;
  matchedOn: "imo" | "mmsi";
  nameOnList: string | null;
  flagOnList: string | null;
  listedOn: string | null; // YYYY-MM-DD or null when the list does not publish it
}

export interface NeighbourTrack {
  mmsi: number;
  fixes: AisFix[];
  sanctions: SanctionsHit[];
}

export interface AssessmentContext {
  vessel: {
    id: string;
    mmsi: number;
    imo: string | null;
    names: string[];
    lengthM: number | null;
    shipType: string | null;
    illustrative: boolean;
  };
  window: { from: number; to: number };
  track: AisFix[];
  trackSources: string[];
  neighbours: NeighbourTrack[];
  cells: CellState[];
  cellsRulesetVersion: string | null;
  observations: SceneObservation[];
  darkDetections: DarkDetection[];
  sanctions: SanctionsHit[];
  sanctionsVersions: Record<string, string>;
  ourCoverageGaps: { sourceId: string; from: number; to: number | null; reason: string }[];
  /** Areas our AIS sources actually cover (ingest bounding boxes) for the track sources. */
  recordedAreas: {
    sourceId: string;
    minLon: number;
    minLat: number;
    maxLon: number;
    maxLat: number;
  }[];
  /** Land polygons (outer rings) around the track, for shore distance. */
  land: [number, number][][];
  /** Sources that are not connected at all (e.g. ownership registry). */
  unavailable: string[];
}

export function pointInRing(p: LonLat, ring: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i] as [number, number];
    const [xj, yj] = ring[j] as [number, number];
    if (yi > p.lat !== yj > p.lat && p.lon < ((xj - xi) * (p.lat - yi)) / (yj - yi) + xi)
      inside = !inside;
  }
  return inside;
}

/** Worst interference state among cells containing p in the hourly windows overlapping [from, to]. */
export function interferenceAt(
  cells: CellState[],
  p: LonLat,
  from: number,
  to: number,
): CellState["state"] | "no_data" {
  const order = { jammed: 3, degraded: 2, clean: 1, unknown: 0 } as const;
  let best: CellState | null = null;
  for (const c of cells) {
    if (c.windowStart + 3_600_000 <= from || c.windowStart > to) continue;
    if (!pointInRing(p, c.ring)) continue;
    if (!best || order[c.state] > order[best.state]) best = c;
  }
  return best ? best.state : "no_data";
}

/** Approximate distance (m) from p to the nearest land ring; 0 if on land. Small-area equirectangular. */
export function shoreDistanceM(p: LonLat, land: [number, number][][]): number {
  const k = Math.cos((p.lat * Math.PI) / 180) * 111_320;
  const m = 111_132;
  let best = Number.POSITIVE_INFINITY;
  for (const ring of land) {
    if (pointInRing(p, ring)) return 0;
    for (let i = 1; i < ring.length; i++) {
      const [x1, y1] = ring[i - 1] as [number, number];
      const [x2, y2] = ring[i] as [number, number];
      const ax = (x1 - p.lon) * k,
        ay = (y1 - p.lat) * m,
        bx = (x2 - p.lon) * k,
        by = (y2 - p.lat) * m;
      const dx = bx - ax,
        dy = by - ay;
      const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
    }
  }
  return best;
}
