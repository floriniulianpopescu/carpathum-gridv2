/**
 * Versioned analysis parameters (SPEC §5, §7). Every threshold that can change a
 * verdict lives here and the version is stamped on every assessment manifest.
 * These are starting values, not calibrated (error rates: not_yet_measured).
 */
export const RULESET_VERSION = "2026.11.29-1";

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

export const matching = {
  minRadiusM: 300,
  lengthToleranceShare: 0.3,
  lengthToleranceM: 20,
  minLengthForFakePositionM: 30,
  shoreBufferM: 1000,
  edgeBufferM: 1000,
  bracketMaxGapMin: 10,
  deadReckonMaxMin: 30,
} as const;
