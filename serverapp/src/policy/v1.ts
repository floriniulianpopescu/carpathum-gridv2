/**
 * Verdict policy v1 (SPEC §7). Ordered clauses; the first that matches wins. The verdict class
 * describes POSITION INTEGRITY. Compliance findings (R12, R13, R22) never change the class; they
 * are returned as flags. R16 (behaviour with a listed vessel) can complete a P2 combination.
 */
import type { Evidence, Limitation, Strength } from "../rules/types";

export const POLICY_VERSION = "v1.1";

export type VerdictClass =
  | "CLEAN"
  | "INTERFERENCE_VICTIM_JAMMING"
  | "INTERFERENCE_VICTIM_SPOOFING"
  | "SELF_SPOOFING_SUSPECTED"
  | "DARK_ACTIVITY_SUSPECTED"
  | "INSUFFICIENT_EVIDENCE";

export interface Decision {
  class: VerdictClass;
  confidence: "low" | "medium" | "high";
  clause: "P0" | "P1" | "P2" | "P3" | "P4" | "P5" | "P5b" | "P6";
  /** Indices into the evidence array that satisfied the clause. */
  evidenceIdx: number[];
  complianceIdx: number[];
  orderingScoreUncalibrated: number;
}

/** Limitations that materially weaken any conclusion. */
const MATERIAL = new Set([
  "no_ais_in_window",
  "our_outage_overlaps_gap",
  "gap_without_shown_reception",
  "gap_inconclusive",
  "gap_after_fading_reception",
  "gap_small_or_leisure_craft",
  "gap_near_shore",
  "left_recorded_area",
]);
const W: Record<Strength, number> = { weak: 1, moderate: 2, strong: 4 };

export function decide(evidence: Evidence[], limitations: Limitation[], hasAis: boolean): Decision {
  const idx = (pred: (e: Evidence) => boolean) => evidence.flatMap((e, i) => (pred(e) ? [i] : []));
  const has = (rule: string, polarity: Evidence["polarity"] = "incriminating") =>
    idx((e) => e.ruleId === rule && e.polarity === polarity);
  const complianceIdx = idx((e) => e.compliance && e.ruleId !== "R16");
  const position = evidence.filter((e) => !e.compliance || e.ruleId === "R16");
  const imageryConfirms = has("R08", "exculpatory").length > 0;
  const imageryContradicts = has("R08");
  const material = limitations.some((l) => MATERIAL.has(l.code));
  const score = position.reduce(
    (s, e) =>
      s +
      (e.polarity === "incriminating"
        ? W[e.strength]
        : e.polarity === "exculpatory"
          ? -W[e.strength]
          : 0),
    0,
  );
  const confidence = (imagery: boolean): Decision["confidence"] =>
    material ? "low" : imagery ? "high" : "medium";
  const out = (
    c: VerdictClass,
    clause: Decision["clause"],
    ev: number[],
    conf: Decision["confidence"],
  ): Decision => ({
    class: c,
    confidence: conf,
    clause,
    evidenceIdx: ev,
    complianceIdx,
    orderingScoreUncalibrated: score,
  });

  const incriminating = position.filter((e) => e.polarity === "incriminating");
  // P0: nothing to judge with, or only anomalies we could not evaluate.
  if (!hasAis) return out("INSUFFICIENT_EVIDENCE", "P0", [], "low");
  if (
    material &&
    incriminating.length === 0 &&
    !imageryConfirms &&
    position.every((e) => e.polarity !== "exculpatory")
  ) {
    return out("INSUFFICIENT_EVIDENCE", "P0", [], "low");
  }

  // P1: imagery contradicts the AIS position, or a lone jump combined with R07/R21.
  const sharedJump = has("R06", "exculpatory");
  if (imageryContradicts.length)
    return out("SELF_SPOOFING_SUSPECTED", "P1", imageryContradicts, confidence(true));
  const lone = has("R05");
  const combo = [...has("R07"), ...has("R21")];
  if (lone.length && combo.length && !sharedJump.length)
    return out("SELF_SPOOFING_SUSPECTED", "P1", [...lone, ...combo], confidence(false));

  // P2: dark activity.
  const r01 = has("R01");
  if (r01.length) return out("DARK_ACTIVITY_SUSPECTED", "P2", r01, confidence(true));
  const r04 = has("R04");
  const r04combo = [...has("R02"), ...has("R17"), ...has("R16")];
  if (r04.length && r04combo.length)
    return out("DARK_ACTIVITY_SUSPECTED", "P2", [...r04, ...r04combo], confidence(imageryConfirms));

  // P3 / P4: victim patterns, only when imagery does not contradict (checked above).
  const victimSpoof = [...sharedJump, ...has("R18", "exculpatory")];
  if (victimSpoof.length)
    return out("INTERFERENCE_VICTIM_SPOOFING", "P3", victimSpoof, confidence(imageryConfirms));
  const victimJam = has("R04", "exculpatory");
  if (victimJam.length)
    return out("INTERFERENCE_VICTIM_JAMMING", "P4", victimJam, confidence(imageryConfirms));

  // P5b: a moderate or strong anomaly that no combination explains → we cannot decide; never guess.
  const unexplained = idx(
    (e) =>
      (!e.compliance || e.ruleId === "R16") &&
      e.polarity === "incriminating" &&
      e.strength !== "weak",
  );
  if (unexplained.length) return out("INSUFFICIENT_EVIDENCE", "P5b", unexplained, "low");

  // P5: only weak signals → CLEAN, listed as observations.
  const weak = idx((e) => !e.compliance && e.polarity === "incriminating" && e.strength === "weak");
  if (weak.length) return out("CLEAN", "P5", weak, confidence(imageryConfirms));

  // P6: clean.
  return out(
    "CLEAN",
    "P6",
    idx((e) => e.polarity === "exculpatory"),
    confidence(imageryConfirms),
  );
}
