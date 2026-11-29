/**
 * English wording templates (Q12). Graded, never accusatory: "consistent with", "we found",
 * "could not". A test rejects banned words. Versioned: stamped on every assessment.
 */
import type { Decision } from "../policy/v1";
import { LIST_LABEL } from "../ref/lists";
import type { Evidence } from "../rules/types";

export const WORDING_VERSION = "en-2026.11.29-5";

export const BANNED = [
  /\billegal/i,
  /\bsmuggl/i,
  /\bguilty\b/i,
  /\bcriminal/i,
  /\bfraud/i,
  /\bliar\b/i,
  /\bcaught\b/i,
  /\bproves?\b/i,
  /\bdefinitely\b/i,
  /\bcertainly\b/i,
];

const T: Record<string, string> = {
  "R04.gap_good_reception":
    "AIS was silent for {gap_minutes} minutes ({gap_from} to {gap_to}) while {received_nearby} other vessels nearby were received. This is consistent with AIS being switched off; equipment failure cannot be ruled out.",
  "R04.silent_until_window_end":
    "AIS was last received at {gap_from}. For at least {gap_minutes} minutes afterwards (until {gap_to}) its likely path stayed inside an area where at least {received_nearby} other vessels were received, yet nothing was received from it. This is consistent with AIS being switched off; a course change out of coverage or equipment failure cannot be ruled out.",
  "R04.gap_shared_interference":
    "AIS was silent for {gap_minutes} minutes ({gap_from} to {gap_to}) inside an area showing GNSS interference ({interference}), and {neighbours_affected} nearby vessels were affected in the same period. This is consistent with the vessel being a victim of interference.",
  "R21.gap_alone_in_interference":
    "AIS was silent for {gap_minutes} minutes ({gap_from} to {gap_to}) inside an area showing GNSS interference ({interference}), while {neighbours_considered} nearby vessels were not affected. This is consistent with an interference zone being used as cover; an unusually sensitive receiver cannot be ruled out.",
  "R05.lone_jump":
    "The reported position jumped {jump_km} km at {jump_at} (implied {implied_speed_kn} kn), and no nearby vessel jumped to the same point. This is consistent with a manipulated position; a single-receiver glitch is not ruled out.",
  "R06.shared_jump":
    "At {jump_at} the reported position jumped {jump_km} km together with {neighbours_same_jump} unrelated nearby vessels that jumped to the same point. This pattern is consistent with area spoofing affecting several vessels.",
  "R08.no_radar_target":
    "At {image_time} the Sentinel-1 image shows no ship within tolerance of the AIS position of this {ais_length_m} m vessel. The AIS position is contradicted by imagery.",
  "R08.radar_confirms":
    "At {image_time} Sentinel-1 radar shows a ship {distance_m} m from the AIS position (radar length {radar_length_m} m, AIS length {ais_length_m} m). The AIS position is consistent with imagery.",
  "R01.dark_target_alongside":
    "At {image_time} radar shows a {target_length_m} m target without AIS {distance_m} m from this vessel, which was moving at {vessel_speed_kn} kn. This is consistent with a ship-to-ship meeting with a vessel not broadcasting AIS.",
  "R22.listed_and_active":
    "The vessel's {matched_on} matches entry {entry_ref} on the {list} sanctions list (version {list_version}; {listed_label} {listed_on}, listed name {name_on_list}). The vessel broadcast AIS positions during the assessment window.",
  "R12.name_differs_from_listing":
    "The broadcast name ({broadcast_name}) differs from the name on the {list} sanctions list(s) ({name_on_list}) for the same identifier. A legitimate rename cannot be checked because the ship registry is not connected.",
  "R13.mid_differs_from_list_flag":
    "The MMSI country code ({mid} → {mid_flag}) differs from the flag recorded on the {list} sanctions list ({list_flag}). This may reflect a re-flag not yet reflected in the list.",
  "R16.slow_encounter_listed":
    "This vessel stayed within {max_distance_m} m of MMSI {other_mmsi} ({other_name_on_list}, on the {other_list} sanctions list) at low speed for {minutes} minutes. This is consistent with a ship-to-ship meeting.",
};

const LISTS = LIST_LABEL;

export function render(e: Evidence): string {
  const t = T[e.template];
  if (!t) throw new Error(`no wording template ${e.template}`);
  return t.replace(/\{(\w+)\}/g, (_, k: string) => {
    const v = e.params[k];
    if (v === null || v === undefined) return k === "listed_on" ? "date not published" : "unknown";
    if (k === "list" || k === "other_list")
      return String(v)
        .split(",")
        .map((x) => LISTS[x] ?? x)
        .join(" and ");
    if (k === "matched_on") return v === "imo" ? "IMO number" : v === "mmsi" ? "MMSI" : String(v);
    return String(v);
  });
}

const SUMMARY: Record<Decision["clause"], string> = {
  P0: "We could not reach a conclusion: the data available for this window is not sufficient.",
  P1: "The AIS track is consistent with the vessel misreporting its own position.",
  P2: "The evidence is consistent with deliberate dark activity.",
  P3: "Position anomalies are consistent with the vessel being a victim of area spoofing.",
  P4: "Position loss is consistent with the vessel being a victim of GNSS jamming.",
  P5b: "We observed an anomaly that the available evidence does not explain either way; we do not draw a conclusion.",
  P5: "We found no position anomaly beyond minor observations.",
  P6: "We found no position anomaly.",
};

export function summary(d: Decision, evidence: Evidence[]): string {
  const parts = [SUMMARY[d.clause]];
  if (evidence.some((e) => e.ruleId === "R08" && e.polarity === "exculpatory"))
    parts.push("Satellite radar is consistent with the AIS position at image time.");
  const flags = d.complianceIdx.map((i) => evidence[i]).filter((e): e is Evidence => !!e);
  if (flags.some((e) => e.ruleId === "R22"))
    parts.push(
      "Compliance: the vessel's identifier appears on an official sanctions list (see flags).",
    );
  return parts.join(" ");
}
