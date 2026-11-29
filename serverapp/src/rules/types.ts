/** Rule engine types (SPEC §6). Rules are pure functions of an AssessmentContext. */
import type { LonLat } from "../geo/geodesy";

export type RuleId = `R${string}`;
export type Polarity = "incriminating" | "exculpatory" | "neutral";
export type Strength = "weak" | "moderate" | "strong";
export type ExplanationStatus = "ruled_out" | "not_ruled_out" | "not_checkable";

export interface InnocentExplanation {
  id: string;
  label: string;
  status: ExplanationStatus;
  basis: string;
}

export interface NeighbourTest {
  result: "shared" | "alone" | "no_neighbours";
  neighboursConsidered: number;
  neighboursAffected: number;
  radiusNm: number;
}

export interface Evidence {
  ruleId: RuleId;
  ruleVersion: string;
  /** Wording-template key, e.g. "R04.gap_good_reception". */
  template: string;
  polarity: Polarity;
  strength: Strength;
  /** true: compliance/identity finding, reported as a flag, never decides the position verdict class. */
  compliance: boolean;
  timeRange: { from: number; to: number } | null;
  geometry: LonLat | null;
  params: Record<string, string | number | boolean | null>;
  innocentExplanations: InnocentExplanation[];
  neighbourTest: NeighbourTest | null;
  sources: string[];
  sceneId: string | null;
  detectionIds: string[];
  illustrative: boolean;
}

export interface RuleManifest {
  id: RuleId;
  version: string;
  title: string;
  signal: string;
  needs: string[];
  weight: Strength;
  polarity: Polarity;
  innocentExplanations: { id: string; label: string }[];
  /** 'yes' implemented, 'partial' implemented with a stated gap, 'no' spec only. */
  hackathon: "yes" | "partial" | "no";
}

export interface Limitation {
  code: string;
  text: string;
  affectsRules: RuleId[];
}
