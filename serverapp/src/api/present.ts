/** DB rows → contract shapes (openapi.yaml). The single place where API field names are produced. */
import { imoCheckDigitValid } from "../ingest/sanctions";
import { flagFromMmsi } from "../ref/mid";

type Row = Record<string, unknown>;
const iso = (v: unknown): string | null =>
  v === null || v === undefined ? null : new Date(v as string).toISOString();
const isoReq = (v: unknown): string => new Date(v as string).toISOString();
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export function identity(r: Row) {
  const imo = (r.imo as string | null) ?? null;
  const mmsi = (r.mmsi as string | null) ?? null;
  return {
    imo,
    imo_check_digit_valid: imo ? imoCheckDigitValid(imo) : null,
    mmsi,
    mmsi_mid_flag: mmsi ? flagFromMmsi(mmsi) : null,
    name: (r.name as string | null) ?? null,
    callsign: (r.callsign as string | null) ?? null,
    flag: (r.flag as string | null)?.trim() || null,
    ship_type: (r.ship_type as string | null) ?? null,
    length_m: numOrNull(r.length_m),
    beam_m: numOrNull(r.beam_m),
    valid_from: isoReq(r.valid_from),
    valid_to: iso(r.valid_to),
    source_id: String(r.source_id),
  };
}

export function sanctionsHit(r: Row) {
  return {
    list_id: String(r.list_id),
    list_version: String(r.version),
    entry_ref: String(r.entry_ref),
    matched_on: String(r.matched_on),
    listed_on: r.listed_on ? new Date(r.listed_on as string).toISOString().slice(0, 10) : null,
    name_on_list: (r.name as string | null) ?? null,
  };
}

export function point(lon: unknown, lat: unknown) {
  return { type: "Point" as const, coordinates: [Number(lon), Number(lat)] };
}

const camel = (k: string) => k.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`);
function snakeKeys(o: unknown): unknown {
  if (Array.isArray(o)) return o.map(snakeKeys);
  if (o && typeof o === "object")
    return Object.fromEntries(Object.entries(o as Row).map(([k, v]) => [camel(k), snakeKeys(v)]));
  return o;
}

export function evidenceItem(r: Row) {
  return {
    id: String(r.id),
    rule_id: String(r.rule_id),
    rule_version: String(r.rule_version),
    title: String(r.title),
    polarity: String(r.polarity),
    strength: String(r.strength),
    compliance: Boolean(r.compliance),
    ...(r.time_from
      ? { time_range: { from: isoReq(r.time_from), to: isoReq(r.time_to ?? r.time_from) } }
      : {}),
    ...(r.lon !== null && r.lon !== undefined ? { geometry: point(r.lon, r.lat) } : {}),
    text: String(r.text),
    params: r.params as Row,
    innocent_explanations: r.innocent_explanations as unknown[],
    neighbour_test: r.neighbour_test ? snakeKeys(r.neighbour_test) : null,
    sources: r.sources as string[],
    scene_id: (r.scene_id as string | null) ?? null,
    detection_ids: (r.detection_ids as string[]) ?? [],
    crop_url: null,
    illustrative: Boolean(r.illustrative),
  };
}

export function assessmentSummary(r: Row) {
  const v = (r.verdict as Row | null) ?? null;
  return {
    id: String(r.id),
    status: String(r.status),
    vessel_id: String(r.vessel_id),
    window: { from: isoReq(r.window_from), to: isoReq(r.window_to) },
    created_at: isoReq(r.created_at),
    completed_at: iso(r.completed_at),
    verdict_class: (v?.class as string | undefined) ?? null,
    confidence: (v?.confidence as string | undefined) ?? null,
    illustrative: Boolean(r.illustrative),
  };
}

export function assessment(r: Row, evidence: Row[]) {
  const v = (r.verdict as Row | null) ?? null;
  return {
    ...assessmentSummary(r),
    verdict: v
      ? {
          class: v.class,
          confidence: v.confidence,
          summary: v.summary,
          policy_clause: v.policy_clause,
          policy_version: v.policy_version,
          evidence_ids: v.evidence_ids,
          compliance_flag_ids: v.compliance_flag_ids ?? [],
          ordering_score_uncalibrated: v.ordering_score_uncalibrated ?? null,
        }
      : null,
    evidence: evidence.map(evidenceItem),
    osint: { summary: "No OSINT items connected for this vessel.", items: [] },
    port_calls_detected: [],
    // Assessments stored before runner 1.2 hold day-only data_as_of values; present them as date-times.
    data_coverage: (r.data_coverage as Row[]).map((dc) => ({
      ...dc,
      data_as_of:
        typeof dc.data_as_of === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dc.data_as_of)
          ? `${dc.data_as_of}T00:00:00Z`
          : dc.data_as_of,
    })),
    limitations: r.limitations,
    error_rates: r.error_rates,
    manifest: r.manifest,
    supersedes: (r.supersedes as string | null) ?? null,
    replays: (r.replays as string | null) ?? null,
    replay_diff: (r.replay_diff as Row | null) ?? null,
    report_id: null,
    failure: (r.failure as Row | null) ?? null,
  };
}

/**
 * Masking (decision 2026-11-29): vessels that are NOT on any sanctions list and not illustrative
 * are shown under a stable pseudonym in demo/masked outputs; IMO, MMSI and call sign are hidden.
 * Listed vessels keep their identity (official public lists); illustrative vessels are fictional.
 */
const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export function pseudonym(vesselId: string): string {
  const h = new Bun.CryptoHasher("sha256").update(`pseudonym:${vesselId}`).digest();
  return `Unlisted vessel ${Array.from(h.subarray(0, 4), (b) => B32[b % 32]).join("")}`;
}

export function maskIdentity<T extends ReturnType<typeof identity>>(idn: T, vesselId: string): T {
  return {
    ...idn,
    imo: null,
    imo_check_digit_valid: null,
    mmsi: null,
    name: pseudonym(vesselId),
    callsign: null,
  };
}

/** Does this principal see unlisted vessels masked? */
export function isMasked(p: { kind: string; scopes: string[] }): boolean {
  return p.kind === "anonymous_demo" || p.scopes.includes("mask_unlisted");
}
