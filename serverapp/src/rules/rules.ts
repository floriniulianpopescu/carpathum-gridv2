/**
 * Rule catalogue R01–R22 (SPEC §6) and evaluation of the rules implemented for the hackathon.
 * Every rule returns evidence with the innocent explanations it checked and how.
 */
import { destination, distanceM, interpolateGc, type LonLat } from "../geo/geodesy";
import { type AisFix, positionAt } from "../geo/interpolate";
import { listSource } from "../ref/lists";
import { flagFromMmsi, isoFromCountryName, MID_TABLE_VERSION, midOf } from "../ref/mid";
import { type AssessmentContext, interferenceAt, shoreDistanceM } from "./context";
import { darkSts, encounter, matching, neighbour, track as trackCfg } from "./ruleset";
import { findGaps, findJumps, type Gap, overlapMs } from "./track";
import type {
  Evidence,
  InnocentExplanation,
  Limitation,
  NeighbourTest,
  RuleId,
  RuleManifest,
} from "./types";

const V = "1";
const m = (
  id: string,
  title: string,
  signal: string,
  weight: RuleManifest["weight"],
  polarity: RuleManifest["polarity"],
  hackathon: RuleManifest["hackathon"],
  needs: string[],
  ie: [string, string][],
): RuleManifest => ({
  id: id as RuleId,
  version: V,
  title,
  signal,
  needs,
  weight,
  polarity,
  hackathon,
  innocentExplanations: ie.map(([i, label]) => ({ id: i, label })),
});

/**
 * Per-rule versions that differ from V. Bump whenever a rule's logic changes: versions are part of
 * the manifest hash, so an unbumped change would let a stale stored verdict be reused.
 *   R04 v2: open-ended silences + recorded-area check
 *   R04 v3: reception required along the likely path; minimum over the evaluated part only
 *   R04 v4 / R21 v2: continuous reception; small/leisure craft and near-shore silences excluded
 *   R04 v5 / R21 v3: steady own reception required before/after the silence
 *   R12 v2: one finding per distinct listed name across lists; R22 v2: EU "applying from" label
 *   R01 v2: tug/pilot boat ruled out only for radar length >= 120 m (O13 length spread)
 */
const VERSIONS: Record<string, string> = { R04: "5", R21: "3", R12: "2", R22: "2", R01: "2" };

export const CATALOGUE: RuleManifest[] = [
  m(
    "R01",
    "Dark ship-to-ship transfer",
    "Radar target without AIS next to a slow or stopped vessel",
    "strong",
    "incriminating",
    "partial",
    ["detections", "matches", "ais"],
    [
      ["sts_zone", "Official STS zone with AIS on"],
      ["tug_pilot", "Tug or pilot boat alongside"],
      ["fixed_structure", "Fixed structure (O12)"],
    ],
  ),
  m(
    "R02",
    "Cargo loaded while dark",
    "Draught increase after a dark period with no port call",
    "moderate",
    "incriminating",
    "no",
    ["ais_static", "port_calls"],
    [
      ["ballast", "Ballast adjustment"],
      ["entry_error", "Crew data-entry error"],
    ],
  ),
  m(
    "R03",
    "Loitering at sea",
    "Days of drifting outside anchorages, esp. at STS hotspots",
    "weak",
    "incriminating",
    "no",
    ["ais", "anchorages", "weather"],
    [
      ["orders", "Waiting for orders or berth"],
      ["weather", "Sheltering from weather"],
    ],
  ),
  m(
    "R04",
    "AIS gap where reception is good",
    "Silence while other vessels nearby are received",
    "moderate",
    "incriminating",
    "yes",
    ["ais", "neighbours", "interference", "coverage_gaps"],
    [
      ["our_outage", "Outage of our own data source"],
      ["coverage_hole", "True coverage hole"],
      ["jamming", "GNSS interference in the area"],
      ["equipment", "Equipment failure"],
    ],
  ),
  m(
    "R05",
    "Lone position jump / impossible speed",
    "Track jumps further than physically possible; neighbours do not",
    "moderate",
    "incriminating",
    "yes",
    ["ais", "neighbours"],
    [
      ["single_receiver", "Single-receiver data glitch"],
      ["area_spoofing", "Area spoofing affecting several vessels"],
    ],
  ),
  m(
    "R06",
    "Area-spoofing victim pattern",
    "Several unrelated vessels jump to the same point at the same time",
    "strong",
    "exculpatory",
    "yes",
    ["ais", "neighbours"],
    [],
  ),
  m(
    "R07",
    "Circle or frozen spoofing",
    "Perfect circles / grid / fixed position while imagery shows empty sea",
    "moderate",
    "incriminating",
    "no",
    ["ais", "imagery"],
    [["anchored", "Genuinely at anchor"]],
  ),
  m(
    "R08",
    "AIS here, radar nobody",
    "No radar target within tolerance at the AIS position at image time",
    "strong",
    "incriminating",
    "yes",
    ["matches"],
    [
      ["small_vessel", "Below radar resolution"],
      ["edge_shore", "Image edge or shore clutter"],
      ["association", "Radar target nearby outside strict tolerance"],
    ],
  ),
  m(
    "R09",
    "Size mismatch / identity laundering",
    "Radar length far from AIS-declared length",
    "moderate",
    "incriminating",
    "partial",
    ["matches"],
    [["measurement", "Radar length measurement error (O13 band)"]],
  ),
  m(
    "R10",
    "Identity cloning",
    "Same MMSI/IMO broadcast from two places at once",
    "strong",
    "incriminating",
    "no",
    ["ais"],
    [["duplication", "Receiver or data duplication"]],
  ),
  m(
    "R11",
    "Zombie or fake IMO",
    "IMO fails the check digit or belongs to a scrapped ship",
    "moderate",
    "incriminating",
    "partial",
    ["identities", "registry"],
    [["typo", "Typo in static data"]],
  ),
  m(
    "R12",
    "Identity swap / rename",
    "Broadcast name differs from the name the same IMO was designated under",
    "weak",
    "incriminating",
    "partial",
    ["identities", "sanctions"],
    [["rename", "Legitimate rename (registry not connected)"]],
  ),
  m(
    "R13",
    "Flag problems",
    "MMSI country (MID) differs from the flag recorded for the vessel",
    "weak",
    "incriminating",
    "partial",
    ["mmsi", "sanctions_flag"],
    [["recent_reflag", "Recent legitimate re-flag not yet updated"]],
  ),
  m(
    "R14",
    "Ownership or insurer red flags",
    "Opaque owner change / non-mainstream insurer",
    "moderate",
    "incriminating",
    "no",
    ["registry"],
    [["sale", "Legitimate sale"]],
  ),
  m(
    "R15",
    "Old tanker entering risky trades",
    "15+ year tanker newly trading to Russian ports with owner change",
    "weak",
    "incriminating",
    "no",
    ["registry", "port_calls"],
    [["second_hand", "Legitimate second-hand trade"]],
  ),
  m(
    "R16",
    "Meeting a sanctioned vessel",
    "Close, slow, sustained encounter with a listed vessel",
    "strong",
    "incriminating",
    "yes",
    ["ais", "sanctions"],
    [["passing", "Passing traffic (requires low speed + duration)"]],
  ),
  m(
    "R17",
    "Hidden port call",
    "Slow-down near Russian export ports, gap, reappears loaded",
    "moderate",
    "incriminating",
    "no",
    ["ports", "ais_static"],
    [["delay", "Weather or traffic delay"]],
  ),
  m(
    "R18",
    "Fake port call (victim)",
    "Track visits a port it never entered, together with neighbours",
    "strong",
    "exculpatory",
    "no",
    ["ports", "neighbours", "imagery"],
    [],
  ),
  m(
    "R19",
    "Destination games",
    "Vague or changing destination",
    "weak",
    "incriminating",
    "no",
    ["ais_static"],
    [["commercial", "Normal commercial practice"]],
  ),
  m(
    "R20",
    "Loitering over cables or pipelines",
    "Slow / anchor-drag pattern along a cable route",
    "moderate",
    "incriminating",
    "no",
    ["ais", "cables"],
    [["permitted_anchoring", "Permitted anchoring"]],
  ),
  m(
    "R21",
    "Using jamming as cover",
    "Gap inside an interference zone while neighbours are not affected",
    "moderate",
    "incriminating",
    "partial",
    ["ais", "interference", "neighbours"],
    [["receiver", "Unusual receiver genuinely affected"]],
  ),
  m(
    "R22",
    "Trading after designation",
    "A listed vessel keeps operating",
    "strong",
    "incriminating",
    "yes",
    ["sanctions", "ais"],
    [],
  ),
].map((r) => ({ ...r, version: VERSIONS[r.id] ?? r.version }));

const manifest = (id: string) => {
  const r = CATALOGUE.find((x) => x.id === id);
  if (!r) throw new Error(`unknown rule ${id}`);
  return r;
};

const base = (
  id: string,
  template: string,
  ctx: AssessmentContext,
  extra: Partial<Evidence>,
): Evidence => {
  const r = manifest(id);
  return {
    ruleId: r.id,
    ruleVersion: r.version,
    template,
    polarity: r.polarity,
    strength: r.weight,
    compliance: false,
    timeRange: null,
    geometry: null,
    params: {},
    innocentExplanations: [],
    neighbourTest: null,
    sources: ctx.trackSources,
    sceneId: null,
    detectionIds: [],
    illustrative: ctx.vessel.illustrative,
    ...extra,
  };
};

const ie = (
  id: string,
  label: string,
  status: InnocentExplanation["status"],
  basis: string,
): InnocentExplanation => ({ id, label, status, basis });
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const minutes = (ms: number) => Math.round(ms / 60_000);
const nmToM = (nm: number) => nm * 1852;

function midpoint(g: Gap): LonLat {
  return { lon: (g.from.lon + g.to.lon) / 2, lat: (g.from.lat + g.to.lat) / 2 };
}

/**
 * Other vessels received CONTINUOUSLY near p during [from, to]: within `radiusM` at some point and
 * never silent for longer than the continuity limit inside the period. Patchy long-range reception
 * (a fix now and then) does not count as "reception is good".
 */
function receivedNear(
  ctx: AssessmentContext,
  p: LonLat,
  from: number,
  to: number,
  radiusM: number,
): number {
  const maxGap = trackCfg.receptionContinuityMaxGapMin * 60_000;
  let n = 0;
  for (const nb of ctx.neighbours) {
    const inPeriod = nb.fixes.filter((f) => f.t >= from && f.t <= to);
    if (!inPeriod.some((f) => distanceM(f, p) <= radiusM)) continue;
    let prev = from;
    let continuous = true;
    for (const f of inPeriod) {
      if (f.t - prev > maxGap) {
        continuous = false;
        break;
      }
      prev = f.t;
    }
    if (continuous && to - prev <= maxGap) n++;
  }
  return n;
}

/** Neighbour test for a gap: did nearby vessels go silent over the same period? */
function gapNeighbourTest(ctx: AssessmentContext, g: Gap): NeighbourTest {
  const radius = nmToM(neighbour.radiusNm);
  const p = midpoint(g);
  const win = neighbour.windowMinutes * 60_000;
  let considered = 0;
  let affected = 0;
  for (const nb of ctx.neighbours) {
    const near = nb.fixes.filter(
      (f) => f.t >= g.from.t - win && f.t <= g.to.t + win && distanceM(f, p) <= radius,
    );
    if (!near.length) continue;
    considered++;
    const theirGaps = findGaps(
      nb.fixes.filter((f) => f.t >= g.from.t - win && f.t <= g.to.t + win),
      trackCfg.gapMinMinutes,
    );
    const covered = theirGaps.reduce(
      (s, tg) => s + overlapMs({ from: g.from.t, to: g.to.t }, { from: tg.from.t, to: tg.to.t }),
      0,
    );
    if (covered >= trackCfg.neighbourGapOverlapShare * g.durationMs) affected++;
  }
  return {
    result:
      considered === 0 ? "no_neighbours" : affected >= neighbour.minAffected ? "shared" : "alone",
    neighboursConsidered: considered,
    neighboursAffected: affected,
    radiusNm: neighbour.radiusNm,
  };
}

function ourOutageOverlaps(ctx: AssessmentContext, from: number, to: number): boolean {
  return ctx.ourCoverageGaps.some(
    (c) =>
      ctx.trackSources.includes(c.sourceId) &&
      overlapMs({ from, to }, { from: c.from, to: c.to ?? Number.MAX_SAFE_INTEGER }) > 0,
  );
}

function insideRecorded(ctx: AssessmentContext, p: LonLat): boolean {
  return ctx.recordedAreas.some(
    (a) => p.lon >= a.minLon && p.lon <= a.maxLon && p.lat >= a.minLat && p.lat <= a.maxLat,
  );
}

/**
 * Open-ended silences: the track starts after the window start or ends before the window end.
 * The unknown side is represented by a dead-reckoned point; if that point leaves the area we
 * record, the silence is "left the recorded area" (a limitation), never evidence.
 */
function openSilences(
  ctx: AssessmentContext,
  lim: Limitation[],
): (Gap & { open: "start" | "end" })[] {
  const out: (Gap & { open: "start" | "end" })[] = [];
  const minMs = trackCfg.gapMinMinutes * 60_000;
  const inWin = ctx.track.filter(
    (f) => f.t >= ctx.window.from - 30 * 60_000 && f.t <= ctx.window.to + 30 * 60_000,
  );
  const first = inWin[0];
  const last = inWin[inWin.length - 1];
  if (!first || !last) return out;
  const extrapolate = (f: AisFix, dtMs: number): LonLat => {
    if (f.sogKn === null || f.cogDeg === null) return f;
    const dir = dtMs >= 0 ? f.cogDeg : (f.cogDeg + 180) % 360;
    return destination(f, dir, f.sogKn * 0.514444 * (Math.abs(dtMs) / 1000));
  };
  const check = (known: AisFix, otherT: number, open: "start" | "end") => {
    const dt = open === "end" ? otherT - known.t : known.t - otherT;
    if (dt < minMs) return;
    const ghostPos = extrapolate(known, open === "end" ? dt : -dt);
    if (!insideRecorded(ctx, ghostPos)) {
      lim.push({
        code: "left_recorded_area",
        text: `The track ${open === "end" ? "ends" : "starts"} at ${iso(known.t)}; on its last course the vessel would ${open === "end" ? "leave" : "have come from outside"} the area our AIS source records, so the silence is not evaluated.`,
        affectsRules: ["R04", "R21"],
      });
      return;
    }
    const ghost: AisFix = { ...ghostPos, t: otherT, sogKn: known.sogKn, cogDeg: known.cogDeg };
    const g = open === "end" ? { from: known, to: ghost } : { from: ghost, to: known };
    out.push({ ...g, durationMs: dt, distanceM: distanceM(g.from, g.to), open });
  };
  if (last.t < ctx.window.to) check(last, ctx.window.to, "end");
  if (first.t > ctx.window.from) check(first, ctx.window.from, "start");
  return out;
}

const SAMPLE_MS = 5 * 60_000;

/** Was the vessel itself received steadily in the window just before (or after) instant t? */
function steadyOwnReception(fixes: AisFix[], t: number, side: "before" | "after"): boolean {
  const w = trackCfg.ownWindowMin * 60_000;
  const sel = fixes.filter((f) =>
    side === "before" ? f.t >= t - w && f.t <= t : f.t >= t && f.t <= t + w,
  );
  if (sel.length < trackCfg.ownMinFixes) return false;
  for (let i = 1; i < sel.length; i++) {
    if (((sel[i] as AisFix).t - (sel[i - 1] as AisFix).t) / 1000 > trackCfg.ownMaxIntervalS)
      return false;
  }
  return true;
}

/** Positions along the likely path during a gap: straight line for closed gaps, dead reckoning for open ones. */
function pathSamples(g: Gap & { open?: "start" | "end" }): AisFix[] {
  const out: AisFix[] = [];
  for (let t = g.from.t; t <= g.to.t; t += SAMPLE_MS) {
    const f = (t - g.from.t) / Math.max(1, g.to.t - g.from.t);
    const p = g.open
      ? positionAt([g.open === "end" ? g.from : g.to], t, {
          bracketMaxGapMin: 0,
          deadReckonMaxMin: 24 * 60,
        }).position
      : interpolateGc(g.from, g.to, f);
    if (p) out.push({ ...p, t, sogKn: null, cogDeg: null });
  }
  return out;
}

/** Received-vessel count at each path sample (±15 min, within the reception radius). */
function receptionAlong(ctx: AssessmentContext, samples: AisFix[]): number[] {
  const half = 15 * 60_000;
  return samples.map((s) =>
    receivedNear(ctx, s, s.t - half, s.t + half, matching.receptionRadiusM),
  );
}

/** R04 / R21 and the exculpatory jamming pattern, per gap (including open-ended silences). */
function gapRules(ctx: AssessmentContext, ev: Evidence[], lim: Limitation[]): void {
  const closed = findGaps(ctx.track, trackCfg.gapMinMinutes).filter(
    (g) => g.to.t > ctx.window.from && g.from.t < ctx.window.to,
  );
  const gaps: (Gap & { open?: "start" | "end" })[] = [...closed, ...openSilences(ctx, lim)];
  const small = ctx.vessel.lengthM !== null && ctx.vessel.lengthM < trackCfg.gapMinVesselLengthM;
  const leisure =
    ctx.vessel.shipType !== null &&
    (trackCfg.gapExcludedShipTypes as readonly string[]).includes(ctx.vessel.shipType);
  if (gaps.length && (small || leisure)) {
    lim.push({
      code: "gap_small_or_leisure_craft",
      text: `AIS silences were not evaluated: ${leisure ? `${ctx.vessel.shipType} craft` : `vessel length ${ctx.vessel.lengthM} m`} (AIS carriage not mandatory; class B reporting is sporadic).`,
      affectsRules: ["R04", "R21"],
    });
    return;
  }
  for (const g of gaps) {
    const sides: ("before" | "after")[] =
      g.open === "end" ? ["before"] : g.open === "start" ? ["after"] : ["before", "after"];
    const unsteady = sides.find(
      (side) => !steadyOwnReception(ctx.track, side === "before" ? g.from.t : g.to.t, side),
    );
    if (unsteady) {
      lim.push({
        code: "gap_after_fading_reception",
        text: `AIS silence starting ${iso(g.from.t)}: reception of this vessel was already intermittent ${unsteady} the silence, consistent with the edge of receiver range; not evaluated.`,
        affectsRules: ["R04", "R21"],
      });
      continue;
    }
    const nearShore = [g.from, g.to].some(
      (f) => shoreDistanceM(f, ctx.land) < trackCfg.gapShoreBufferM,
    );
    if (nearShore) {
      lim.push({
        code: "gap_near_shore",
        text: `AIS silence starting ${iso(g.from.t)} begins or ends within ${trackCfg.gapShoreBufferM / 1000} km of shore (port or coastal shadowing); not evaluated.`,
        affectsRules: ["R04", "R21"],
      });
      continue;
    }
    const p = g.open === "end" ? g.from : g.open === "start" ? g.to : midpoint(g);
    const tr = { from: g.from.t, to: g.to.t };
    const params = {
      gap_from: iso(g.from.t),
      gap_to: iso(g.to.t),
      gap_minutes: minutes(g.durationMs),
      gap_distance_km: Math.round(g.distanceM / 100) / 10,
      open_ended: g.open ?? null,
    };
    if (ourOutageOverlaps(ctx, g.from.t, g.to.t)) {
      lim.push({
        code: "our_outage_overlaps_gap",
        text: `An outage of our own AIS source overlaps the silence from ${params.gap_from} to ${params.gap_to}; it is not evaluated.`,
        affectsRules: ["R04", "R21"],
      });
      continue;
    }
    // Reception must be shown along the vessel's likely path, not only where it was last seen.
    const samples = pathSamples(g);
    const rxAlong = receptionAlong(ctx, samples);
    const okUntil = rxAlong.findIndex((n) => n < trackCfg.gapReceptionMinVessels);
    if (g.open === "end" && okUntil !== -1) {
      // Only the part of the silence spent inside demonstrated reception can count.
      const lastOk = okUntil - 1;
      const covered = lastOk >= 0 ? (samples[lastOk] as AisFix).t - g.from.t : 0;
      if (covered < trackCfg.gapMinMinutes * 60_000) {
        lim.push({
          code: "gap_without_shown_reception",
          text: `AIS was last received at ${params.gap_from}; on its last course the vessel would leave the area of demonstrated reception within ${minutes(covered)} minutes, so the silence is not evaluated.`,
          affectsRules: ["R04", "R21"],
        });
        continue;
      }
      const cut = samples[lastOk] as AisFix;
      g.to = cut;
      g.durationMs = covered;
      params.gap_to = iso(cut.t);
      params.gap_minutes = minutes(covered);
      Object.assign(params, { then_left_reception: true });
    } else if (okUntil !== -1) {
      lim.push({
        code: "gap_without_shown_reception",
        text: `AIS silence from ${params.gap_from} to ${params.gap_to} on a path where reception is not demonstrated throughout (minimum ${Math.min(...rxAlong)} other vessels received).`,
        affectsRules: ["R04", "R21"],
      });
      continue;
    }
    // Minimum over the evaluated part only (after a cut, later samples are outside reception by definition).
    const rx = Math.min(...(okUntil === -1 ? rxAlong : rxAlong.slice(0, okUntil)));
    const interference = interferenceAt(ctx.cells, p, g.from.t, g.to.t);
    const nt = gapNeighbourTest(ctx, g);
    const jammed = interference === "jammed" || interference === "degraded";
    const explanations = [
      ie(
        "our_outage",
        "Outage of our own data source",
        "ruled_out",
        "No outage of our AIS source is recorded for this period.",
      ),
      ie(
        "coverage_hole",
        "True coverage hole",
        "ruled_out",
        `At least ${rx} other vessels were received within ${matching.receptionRadiusM / 1000} km of the vessel's likely path throughout the evaluated silence.`,
      ),
      ie(
        "jamming",
        "GNSS interference in the area",
        jammed ? "not_ruled_out" : interference === "clean" ? "ruled_out" : "not_checkable",
        interference === "no_data" || interference === "unknown"
          ? "The interference map has too few aircraft here to decide."
          : `Interference map state at this place and time: ${interference}.`,
      ),
      ie(
        "equipment",
        "Equipment failure",
        "not_checkable",
        "Onboard equipment status is not available to us.",
      ),
    ];
    if (jammed && nt.result === "shared") {
      ev.push(
        base("R04", "R04.gap_shared_interference", ctx, {
          polarity: "exculpatory",
          strength: "strong",
          timeRange: tr,
          geometry: p,
          params: {
            ...params,
            received_nearby: rx,
            interference,
            neighbours_affected: nt.neighboursAffected,
          },
          innocentExplanations: explanations,
          neighbourTest: nt,
          sources: [...ctx.trackSources, "src_adsblol"],
        }),
      );
    } else if (jammed && nt.result === "alone") {
      ev.push(
        base("R21", "R21.gap_alone_in_interference", ctx, {
          timeRange: tr,
          geometry: p,
          params: {
            ...params,
            received_nearby: rx,
            interference,
            neighbours_considered: nt.neighboursConsidered,
          },
          innocentExplanations: [
            ie(
              "receiver",
              "Unusual receiver genuinely affected",
              "not_ruled_out",
              "Imagery or onboard logs would be needed to rule this out.",
            ),
          ],
          neighbourTest: nt,
          sources: [...ctx.trackSources, "src_adsblol"],
        }),
      );
    } else if (!jammed && nt.result !== "shared") {
      ev.push(
        base(
          "R04",
          g.open === "end" ? "R04.silent_until_window_end" : "R04.gap_good_reception",
          ctx,
          {
            timeRange: tr,
            geometry: p,
            params: { ...params, received_nearby: rx, interference },
            innocentExplanations: explanations,
            neighbourTest: nt,
          },
        ),
      );
    } else {
      lim.push({
        code: "gap_inconclusive",
        text: `AIS silence from ${params.gap_from} to ${params.gap_to}: neighbours were also silent but no interference is shown; not evaluated.`,
        affectsRules: ["R04"],
      });
    }
  }
}

/** R05 / R06 per jump. */
function jumpRules(ctx: AssessmentContext, ev: Evidence[]): void {
  const cfg = {
    maxSpeedKn: trackCfg.maxSpeedKn,
    minDistanceM: trackCfg.jumpMinDistanceM,
    minDtS: trackCfg.jumpMinDtS,
  };
  const jumps = findJumps(ctx.track, cfg).filter(
    (j) => j.to.t >= ctx.window.from && j.from.t <= ctx.window.to,
  );
  const win = neighbour.windowMinutes * 60_000;
  for (const j of jumps) {
    let considered = 0;
    let same = 0;
    for (const nb of ctx.neighbours) {
      const near = nb.fixes.filter(
        (f) => Math.abs(f.t - j.from.t) <= win && distanceM(f, j.from) <= nmToM(neighbour.radiusNm),
      );
      if (!near.length) continue;
      considered++;
      const theirs = findJumps(
        nb.fixes.filter((f) => Math.abs(f.t - j.from.t) <= win),
        cfg,
      );
      // Same jump = shared end point (jump TO the spoof point) or shared start point (the jump back).
      if (
        theirs.some(
          (t) =>
            distanceM(t.to, j.to) <= trackCfg.sameJumpEndM ||
            distanceM(t.from, j.from) <= trackCfg.sameJumpEndM,
        )
      )
        same++;
    }
    const nt: NeighbourTest = {
      result:
        considered === 0 ? "no_neighbours" : same >= neighbour.minAffected ? "shared" : "alone",
      neighboursConsidered: considered,
      neighboursAffected: same,
      radiusNm: neighbour.radiusNm,
    };
    const params = {
      jump_at: iso(j.to.t),
      jump_km: Math.round(j.distanceM / 100) / 10,
      implied_speed_kn: Math.round(j.impliedSpeedKn),
      to_lon: Math.round(j.to.lon * 1e4) / 1e4,
      to_lat: Math.round(j.to.lat * 1e4) / 1e4,
    };
    if (nt.result === "shared") {
      ev.push(
        base("R06", "R06.shared_jump", ctx, {
          timeRange: { from: j.from.t, to: j.to.t },
          geometry: j.to,
          params: { ...params, neighbours_same_jump: same },
          neighbourTest: nt,
        }),
      );
    } else {
      ev.push(
        base("R05", "R05.lone_jump", ctx, {
          timeRange: { from: j.from.t, to: j.to.t },
          geometry: j.to,
          params,
          neighbourTest: nt,
          innocentExplanations: [
            ie(
              "single_receiver",
              "Single-receiver data glitch",
              "not_checkable",
              "Receiver identity is not available for this source.",
            ),
            ie(
              "area_spoofing",
              "Area spoofing affecting several vessels",
              nt.result === "alone" ? "ruled_out" : "not_checkable",
              nt.result === "alone"
                ? `${considered} nearby vessels did not jump to the same point.`
                : "No nearby vessels to compare.",
            ),
          ],
        }),
      );
    }
  }
}

/** R08 (fake position) and R01 (dark target alongside), from imagery. */
function imageryRules(ctx: AssessmentContext, ev: Evidence[], lim: Limitation[]): void {
  const inWin = ctx.observations.filter(
    (o) => o.imageTime >= ctx.window.from && o.imageTime <= ctx.window.to,
  );
  if (!inWin.length) {
    lim.push({
      code: "no_imagery_in_window",
      text: "No satellite image covered this vessel in the assessment window; AIS-only evidence.",
      affectsRules: ["R01", "R08", "R09"],
    });
  }
  for (const o of inWin) {
    if (o.class === "fake_position") {
      ev.push(
        base("R08", "R08.no_radar_target", ctx, {
          timeRange: { from: o.imageTime, to: o.imageTime },
          geometry: o.aisPosition,
          params: {
            image_time: iso(o.imageTime),
            ais_length_m: o.aisLengthM,
            interp: o.interpMethod,
          },
          sceneId: o.sceneId,
          sources: [...ctx.trackSources, "src_s1_cdse"],
          innocentExplanations: [
            ie(
              "small_vessel",
              "Below radar resolution",
              "ruled_out",
              `Declared length ${o.aisLengthM} m is above the ${matching.minLengthForFakePositionM} m threshold.`,
            ),
            ie(
              "edge_shore",
              "Image edge or shore clutter",
              "ruled_out",
              `More than ${matching.shoreBufferM / 1000} km from shore and the image edge.`,
            ),
            ie(
              "association",
              "Radar target nearby outside strict tolerance",
              "ruled_out",
              `No unmatched radar target within ${matching.ambiguousRadiusM / 1000} km.`,
            ),
          ],
        }),
      );
    } else if (o.class === "matched") {
      ev.push(
        base("R08", "R08.radar_confirms", ctx, {
          polarity: "exculpatory",
          strength: "moderate",
          timeRange: { from: o.imageTime, to: o.imageTime },
          geometry: o.aisPosition,
          params: {
            image_time: iso(o.imageTime),
            distance_m: o.distanceM === null ? null : Math.round(o.distanceM),
            radar_length_m: o.radarLengthM === null ? null : Math.round(o.radarLengthM),
            ais_length_m: o.aisLengthM,
          },
          sceneId: o.sceneId,
          detectionIds: o.detectionId ? [o.detectionId] : [],
          sources: [...ctx.trackSources, "src_s1_cdse"],
        }),
      );
    } else if (o.class === "undetermined") {
      lim.push({
        code: `imagery_undetermined_${o.reason}`,
        text: `The satellite image at ${iso(o.imageTime)} could not confirm or contradict the AIS position (${o.reason?.replaceAll("_", " ")}).`,
        affectsRules: ["R08"],
      });
    }
  }
  for (const d of ctx.darkDetections) {
    if (d.imageTime < ctx.window.from || d.imageTime > ctx.window.to) continue;
    const at = positionAt(ctx.track, d.imageTime, matching);
    if (!at.position || !at.velocity) continue;
    const speedKn = Math.hypot(at.velocity.e, at.velocity.n) / 0.514444;
    const dist = distanceM(at.position, d.position);
    if (dist > darkSts.maxDistanceM || speedKn > darkSts.maxSpeedKn) continue;
    ev.push(
      base("R01", "R01.dark_target_alongside", ctx, {
        timeRange: { from: d.imageTime, to: d.imageTime },
        geometry: d.position,
        params: {
          image_time: iso(d.imageTime),
          distance_m: Math.round(dist),
          vessel_speed_kn: Math.round(speedKn * 10) / 10,
          target_length_m: d.lengthM === null ? null : Math.round(d.lengthM),
        },
        sceneId: d.sceneId,
        detectionIds: [d.detectionId],
        sources: [...ctx.trackSources, "src_s1_cdse"],
        illustrative: ctx.vessel.illustrative || d.illustrative,
        innocentExplanations: [
          ie(
            "sts_zone",
            "Official STS zone with AIS on",
            "not_checkable",
            "STS-zone geometries are not connected yet.",
          ),
          ie(
            "tug_pilot",
            "Tug or pilot boat alongside",
            // CFAR length can read up to ~1.5× true length (O13): only ≥ 120 m radar (≥ ~80 m true) rules out a tug/pilot boat.
            d.lengthM !== null && d.lengthM >= darkSts.tugRuledOutRadarLengthM
              ? "ruled_out"
              : "not_ruled_out",
            d.lengthM !== null
              ? `Radar length of the second target: ${Math.round(d.lengthM)} m${d.lengthM >= darkSts.tugRuledOutRadarLengthM ? "" : `; radar length can overstate true length by up to ~1.5×, so a tug or pilot boat is not excluded below ${darkSts.tugRuledOutRadarLengthM} m`}.`
              : "Second target length unknown.",
          ),
          ie(
            "fixed_structure",
            "Fixed structure",
            "not_checkable",
            "Fixed-structure check (O12) not available yet.",
          ),
        ],
      }),
    );
  }
}

/** R22 / R12 / R13 / R16: sanctions and identity (compliance flags). */
function complianceRules(ctx: AssessmentContext, ev: Evidence[], lim: Limitation[]): void {
  const active = ctx.track.some((f) => f.t >= ctx.window.from && f.t <= ctx.window.to);
  for (const h of ctx.sanctions) {
    const after = h.listedOn === null || Date.parse(h.listedOn) <= ctx.window.from;
    if (active && after) {
      ev.push(
        base("R22", "R22.listed_and_active", ctx, {
          compliance: true,
          params: {
            list: h.listId,
            list_version: h.listVersion,
            entry_ref: h.entryRef,
            matched_on: h.matchedOn,
            name_on_list: h.nameOnList,
            listed_on: h.listedOn,
            // The EU file publishes the date the measures apply from, not a designation date.
            listed_label: h.listId === "eu_vessels" ? "measures applying from" : "designated",
          },
          sources: [listSource(h.listId), ...ctx.trackSources],
        }),
      );
    }
    const names = ctx.vessel.names.map((n) => n.toUpperCase());
    if (h.nameOnList && names.length && !names.includes(h.nameOnList.toUpperCase())) {
      // One R12 per distinct listed name: the same name on several lists is one finding.
      const same = ev.find(
        (e) =>
          e.ruleId === "R12" &&
          String(e.params.name_on_list).toUpperCase() === h.nameOnList?.toUpperCase(),
      );
      if (same) {
        same.params.list = `${same.params.list},${h.listId}`;
        same.sources = [...new Set([...same.sources, listSource(h.listId)])];
      } else
        ev.push(
          base("R12", "R12.name_differs_from_listing", ctx, {
            compliance: true,
            params: {
              broadcast_name: ctx.vessel.names.join(" / "),
              name_on_list: h.nameOnList,
              list: h.listId,
            },
            sources: [listSource(h.listId), ...ctx.trackSources],
            innocentExplanations: [
              ie(
                "rename",
                "Legitimate rename",
                "not_checkable",
                "The ship registry is not connected; rename history cannot be checked.",
              ),
            ],
          }),
        );
    }
    const listFlag = isoFromCountryName(h.flagOnList);
    const midFlag = flagFromMmsi(ctx.vessel.mmsi);
    if (listFlag && midFlag && listFlag !== midFlag) {
      ev.push(
        base("R13", "R13.mid_differs_from_list_flag", ctx, {
          compliance: true,
          params: {
            mmsi: String(ctx.vessel.mmsi),
            mid: midOf(ctx.vessel.mmsi),
            mid_flag: midFlag,
            list_flag: listFlag,
            list: h.listId,
            mid_table: MID_TABLE_VERSION,
          },
          sources: [listSource(h.listId)],
          innocentExplanations: [
            ie(
              "recent_reflag",
              "Recent legitimate re-flag not yet updated",
              "not_ruled_out",
              "The list's flag field may predate a re-flag.",
            ),
          ],
        }),
      );
    }
  }
  // R16: slow, close, sustained encounter with a listed vessel.
  for (const nb of ctx.neighbours) {
    if (!nb.sanctions.length) continue;
    let start: number | null = null;
    let last: number | null = null;
    for (const f of ctx.track) {
      if (f.t < ctx.window.from || f.t > ctx.window.to) continue;
      const o = positionAt(nb.fixes, f.t, matching);
      const slow =
        (f.sogKn ?? 99) <= encounter.maxSpeedKn &&
        o.velocity !== null &&
        Math.hypot(o.velocity.e, o.velocity.n) / 0.514444 <= encounter.maxSpeedKn;
      const close = o.position !== null && distanceM(f, o.position) <= encounter.maxDistanceM;
      if (slow && close) {
        start ??= f.t;
        last = f.t;
      } else if (start !== null && last !== null) {
        if (last - start >= encounter.minDurationMin * 60_000)
          pushEncounter(ctx, ev, nb.mmsi, nb.sanctions[0], start, last);
        start = null;
        last = null;
      }
    }
    if (start !== null && last !== null && last - start >= encounter.minDurationMin * 60_000)
      pushEncounter(ctx, ev, nb.mmsi, nb.sanctions[0], start, last);
  }
  if (!ctx.vessel.imo)
    lim.push({
      code: "no_imo",
      text: "The vessel broadcasts no IMO number; sanctions matching relies on MMSI only.",
      affectsRules: ["R22", "R12", "R13"],
    });
  for (const u of ctx.unavailable)
    lim.push({
      code: "source_not_connected",
      text: `${u} is not connected; the dependent rules were not evaluated.`,
      affectsRules: u === "Ownership and insurer registry" ? ["R11", "R14", "R15"] : [],
    });
}

function pushEncounter(
  ctx: AssessmentContext,
  ev: Evidence[],
  mmsi: number,
  hit: AssessmentContext["sanctions"][number] | undefined,
  from: number,
  to: number,
): void {
  if (!hit) return;
  ev.push(
    base("R16", "R16.slow_encounter_listed", ctx, {
      compliance: true,
      timeRange: { from, to },
      params: {
        other_mmsi: String(mmsi),
        other_list: hit.listId,
        other_name_on_list: hit.nameOnList,
        minutes: minutes(to - from),
        max_distance_m: encounter.maxDistanceM,
      },
      innocentExplanations: [
        ie(
          "passing",
          "Passing traffic",
          "ruled_out",
          `Both vessels were within ${encounter.maxDistanceM} m at ≤ ${encounter.maxSpeedKn} kn for ${minutes(to - from)} minutes.`,
        ),
      ],
    }),
  );
}

export function evaluate(ctx: AssessmentContext): {
  evidence: Evidence[];
  limitations: Limitation[];
} {
  const evidence: Evidence[] = [];
  const limitations: Limitation[] = [];
  if (!ctx.track.length) {
    limitations.push({
      code: "no_ais_in_window",
      text: "No AIS positions were received for this vessel in the assessment window.",
      affectsRules: ["R04", "R05", "R06", "R08", "R21"],
    });
  }
  gapRules(ctx, evidence, limitations);
  jumpRules(ctx, evidence);
  imageryRules(ctx, evidence, limitations);
  complianceRules(ctx, evidence, limitations);
  if (ctx.cells.length === 0)
    limitations.push({
      code: "no_interference_data",
      text: "No interference map data for this window.",
      affectsRules: ["R04", "R21"],
    });
  return { evidence, limitations };
}

export type { AisFix };

/** Evidence titles follow the variant (template), not just the rule: an exculpatory R08 must not be titled "AIS here, radar nobody". */
export const TEMPLATE_TITLES: Record<string, string> = {
  "R04.gap_good_reception": "AIS gap where reception is good",
  "R04.silent_until_window_end": "AIS silent while reception is good",
  "R04.gap_shared_interference": "AIS loss shared with nearby vessels in an interference zone",
  "R21.gap_alone_in_interference": "AIS loss inside an interference zone, neighbours unaffected",
  "R05.lone_jump": "Lone position jump",
  "R06.shared_jump": "Position jump shared with unrelated vessels",
  "R08.no_radar_target": "AIS position, no radar target",
  "R08.radar_confirms": "Radar confirms the AIS position",
  "R01.dark_target_alongside": "Radar target without AIS alongside",
  "R22.listed_and_active": "Listed vessel active after designation",
  "R12.name_differs_from_listing": "Broadcast name differs from the listed name",
  "R13.mid_differs_from_list_flag": "MMSI country differs from the listed flag",
  "R16.slow_encounter_listed": "Slow encounter with a listed vessel",
};
