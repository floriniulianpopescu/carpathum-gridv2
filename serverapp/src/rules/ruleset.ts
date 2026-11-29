/**
 * Versioned analysis parameters (SPEC §5, §7). Every threshold that can change a
 * verdict lives here and the version is stamped on every assessment manifest.
 * These are starting values, not calibrated (error rates: not_yet_measured).
 */
/**
 * 2026.11.29-1  initial thresholds (interference grid built with this version)
 * 2026.11.29-2  sar.azimuthShiftSign = -1, verified on the demo scene (interference params unchanged)
 * 2026.11.29-3  distance-based reception test, ambiguous-association pass, valid-data area for image checks
 * 2026.11.29-4  length mismatch as a ratio band measured on matched ships
 * 2026.11.29-5  continuous-reception test for gaps; small/leisure craft and near-shore gaps excluded
 * 2026.11.29-6  steady own reception required before/after a silence
 * 2026.11.29-7  R01 tug/pilot threshold from the measured radar-length spread
 */
export const RULESET_VERSION = "2026.11.29-7";

export const interference = {
  h3Resolution: 5,
  windowMinutes: 60,
  /** ADS-B NIC below this counts as a degraded position (gpsjam-style). */
  nicDegradedBelow: 7,
  /** An aircraft is degraded in a cell-window if this share of its samples are degraded. */
  aircraftDegradedShare: 0.5,
  /** Fewer aircraft than this → state 'unknown', never 'clean'. */
  minAircraft: 5,
  degradedRatio: 0.1,
  jammedRatio: 0.3,
  /** Only ADS-B position sources carry a meaningful NIC. */
  sourceTypes: ["adsb_icao", "adsb_icao_nt", "adsr_icao", "adsb_other", "adsr_other"],
} as const;

export const neighbour = { radiusNm: 20, windowMinutes: 15, minAffected: 2 } as const;

/** Track-level rules (R04/R05/R06/R21). Starting values, not calibrated. */
export const track = {
  /** An AIS silence counts as a gap from this many minutes (class A reports every 2 s–3 min). */
  gapMinMinutes: 15,
  /**
   * Same-area reception during a gap: ≥ this many other vessels received CONTINUOUSLY (no silence
   * longer than receptionContinuityMaxGapMin) within receptionRadiusM of each path sample.
   * (-5: "≥ 1 fix from 3 vessels" accepted patchy long-range reception: 7 of 8 R04s on the demo
   * scene were cargo ships in the DMA fringe or a moored leisure craft.)
   */
  gapReceptionMinVessels: 3,
  receptionContinuityMaxGapMin: 10,
  /** No R04/R21 for small or leisure craft (AIS not mandatory, class B sporadic) or within this distance of shore. */
  gapMinVesselLengthM: 30,
  gapExcludedShipTypes: ["Pleasure", "Sailing"],
  gapShoreBufferM: 1_000,
  /**
   * The vessel ITSELF must have been received steadily right before the silence (and right after,
   * for closed gaps): ≥ ownMinFixes in ownWindowMin and no interval > ownMaxIntervalS. A signal that
   * is already fading means the vessel is at the edge of the receiver's range, not switching off.
   * (-6: chosen after inspecting the demo scene — well-covered vessels report every 2–6 s; 5 of 6
   * remaining R04 gaps followed fading reception. Round values, uncalibrated.)
   */
  ownWindowMin: 30,
  ownMinFixes: 60,
  ownMaxIntervalS: 120,
  /** A neighbour is "also affected" if its own gap covers ≥ this share of the vessel's gap. */
  neighbourGapOverlapShare: 0.5,
  maxSpeedKn: 50,
  jumpMinDistanceM: 2_000,
  jumpMinDtS: 10,
  /** R06: two jumps are "the same jump" if their end points are within this distance. */
  sameJumpEndM: 2_000,
} as const;

/** Sanctions / encounter rules (R16/R22). */
export const encounter = { maxDistanceM: 500, maxSpeedKn: 3, minDurationMin: 30 } as const;
export const darkSts = {
  maxDistanceM: 1_000,
  maxSpeedKn: 3,
  /** O13: CFAR radar length reads up to ~1.47× true length; 120 m radar ⇒ ≥ ~82 m true, longer than tugs/pilot boats. */
  tugRuledOutRadarLengthM: 120,
} as const;

export const matching = {
  minRadiusM: 300,
  /** Sentinel-1 geolocation error (1σ) after orthorectification; generous for a 30 m DEM. */
  geolocSigmaM: 20,
  /**
   * Radar vs AIS length counts as a mismatch only outside [min, max] × AIS length (and beyond
   * lengthToleranceM). (-4: ±30 % flagged 8 of 21 honest matched ships; CFAR length at 10 m
   * measured 0.51–1.47 × AIS length, median 1.12, n = 21. Observed spread, not calibrated.)
   */
  lengthRatioMin: 0.4,
  lengthRatioMax: 2.0,
  lengthToleranceM: 20,
  minLengthForFakePositionM: 30,
  shoreBufferM: 1000,
  edgeBufferM: 1000,
  bracketMaxGapMin: 10,
  deadReckonMaxMin: 30,
  /**
   * 'dark' needs shown AIS reception: ≥ receptionMinVessels distinct vessels received within
   * receptionRadiusM in ±receptionWindowMin. (-3: an H3 res-5 k=1 disk, ~25 km, was too
   * permissive: 6 of 8 'dark' targets had only 0–2 vessels received within 15 km.)
   */
  receptionMinVessels: 3,
  receptionRadiusM: 15_000,
  receptionWindowMin: 30,
  /**
   * Unmatched radar target + unmatched AIS within this distance and with consistent length
   * are probably one ship (e.g. AIS gap → dead reckoning off): both become
   * 'undetermined: ambiguous_association', never 'dark' or 'fake_position'.
   */
  ambiguousRadiusM: 1_500,
} as const;

/** Sentinel-1 IW geometry (nominal values; see src/geo/sar.ts). */
export const sar = {
  altitudeM: 693_000,
  satVelocityMs: 7_600,
  incidenceNearDeg: 29.1,
  incidenceFarDeg: 46.0,
  /**
   * −1: a target moving AWAY from the radar appears shifted AGAINST the flight direction.
   * Verified 2026-11-29 on scn_01M8JSHABDG425Q3V0ZC3DGR4W (match-scene.ts --sign-check): for 21 ships
   * with |predicted shift| ≥ 100 m, median radar–AIS residual 321 m uncorrected, 623 m with +1,
   * 48 m with −1; −1 improved all 21 ships, 19 of 21 end within 150 m.
   */
  azimuthShiftSign: -1 as 1 | -1,
} as const;
