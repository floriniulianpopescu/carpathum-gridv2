/**
 * Create an assessment: context → rules → policy → wording → manifest → store (SPEC §8).
 * Identical computations (same manifest hash) are reused per organisation.
 */
import { createHash } from "node:crypto";
import type { SQL } from "bun";
import { audit } from "../lib/audit";
import { newId } from "../lib/ids";
import { decide, POLICY_VERSION } from "../policy/v1";
import { LIST_LABEL, listSource } from "../ref/lists";
import { MID_TABLE_VERSION } from "../ref/mid";
import { CATALOGUE, evaluate } from "../rules/rules";
import { RULESET_VERSION } from "../rules/ruleset";
import { render, summary, WORDING_VERSION } from "../wording/en";
import { buildContext } from "./context-db";

const MIN_WINDOW_MS = 3_600_000;
/**
 * Version of the runner's own logic (coverage, limitations it adds, error-rate block). Part of the
 * manifest hash, like rule versions. 1.1: stale sanctions-list limitation. 1.2: coverage data_as_of as date-time.
 */
export const RUNNER_VERSION = "1.2";
const MAX_WINDOW_MS = 90 * 86_400_000;
/** A sanctions list version older than this at the end of the window is reported as stale. */
const STALE_LIST_MS = 60 * 86_400_000;

export class AssessmentInputError extends Error {}

function canonical(x: unknown): string {
  // RFC 8785-style for our data: sorted keys, no whitespace.
  if (Array.isArray(x)) return `[${x.map(canonical).join(",")}]`;
  if (x && typeof x === "object") {
    return `{${Object.keys(x as object)
      .sort()
      .filter((k) => (x as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical((x as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(x);
}
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

function gitSha(): string {
  const head =
    Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: import.meta.dir })
      .stdout.toString()
      .trim() || "unknown";
  const dirty = Bun.spawnSync(["git", "status", "--porcelain", "--", "."], {
    cwd: `${import.meta.dir}/../..`,
  })
    .stdout.toString()
    .trim();
  return dirty ? `${head}+dirty` : head;
}

export async function createAssessment(
  sql: SQL,
  req: {
    orgId: string;
    vesselId: string;
    from: string;
    to: string;
    demo: boolean;
    replays?: string;
  },
): Promise<{ id: string; reused: boolean }> {
  const from = Date.parse(req.from);
  const to = Date.parse(req.to);
  if (!Number.isFinite(from) || !Number.isFinite(to))
    throw new AssessmentInputError("from/to must be RFC 3339 timestamps");
  if (to - from < MIN_WINDOW_MS || to - from > MAX_WINDOW_MS)
    throw new AssessmentInputError("window must be between 1 hour and 90 days");

  const { ctx, inputs } = await buildContext(sql, req.vesselId, from, to, { demo: req.demo });
  const { evidence, limitations } = evaluate(ctx);
  const decision = decide(
    evidence,
    limitations,
    ctx.track.some((f) => f.t >= from && f.t <= to),
  );

  const detectors = (
    await sql`
    SELECT DISTINCT dr.detector, dr.params FROM detection_runs dr
    WHERE dr.status = 'done' AND dr.scene_id = ANY(${[...new Set(ctx.observations.map((o) => o.sceneId).concat(ctx.darkDetections.map((d) => d.sceneId)))]}::text[])`
  ).map((r: { detector: string; params: unknown }) => ({
    name: r.detector,
    weights_sha256: sha256(canonical(r.params)),
    note: "CFAR has no learned weights; hash of its parameters",
  }));
  const manifestBody = {
    ruleset_version: RULESET_VERSION,
    runner_version: RUNNER_VERSION,
    rule_versions: Object.fromEntries(CATALOGUE.map((r) => [r.id, r.version])),
    policy_version: POLICY_VERSION,
    wording_version: WORDING_VERSION,
    code_git_sha: gitSha(),
    models: detectors,
    sanctions_list_versions: ctx.sanctionsVersions,
    reference: {
      mid_table: MID_TABLE_VERSION,
      interference_cells_ruleset: ctx.cellsRulesetVersion,
    },
    inputs,
    request: {
      vessel_id: req.vesselId,
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
    },
    mode: req.demo ? "offline" : "live",
  };
  // The hash covers what determines the result (not the git SHA, which is recorded for audit).
  const manifestSha = sha256(canonical({ ...manifestBody, code_git_sha: undefined }));

  if (!req.replays) {
    const [existing] =
      await sql`SELECT id FROM assessments WHERE org_id = ${req.orgId} AND manifest_sha256 = ${manifestSha} AND status = 'done' LIMIT 1`;
    if (existing) return { id: existing.id, reused: true };
  }

  const id = newId("asm");
  const evIds = evidence.map(() => newId("evd"));
  const illustrative = ctx.vessel.illustrative || evidence.some((e) => e.illustrative);
  const verdict = {
    class: decision.class,
    confidence: decision.confidence,
    summary: summary(decision, evidence),
    policy_clause: decision.clause,
    policy_version: POLICY_VERSION,
    evidence_ids: decision.evidenceIdx.map((i) => evIds[i]),
    compliance_flag_ids: decision.complianceIdx.map((i) => evIds[i]),
    ordering_score_uncalibrated: decision.orderingScoreUncalibrated,
  };
  const inWindow = ctx.track.filter((f) => f.t >= from && f.t <= to);
  const coverage = [
    {
      source_id: ctx.trackSources.join(",") || "none",
      kind: "ais",
      state:
        inWindow.length === 0 ? "missing" : ctx.ourCoverageGaps.length ? "partial" : "complete",
      positions_in_window: inWindow.length,
      gaps: ctx.ourCoverageGaps.map((g) => ({
        source_id: g.sourceId,
        from: new Date(g.from).toISOString(),
        to: g.to === null ? null : new Date(g.to).toISOString(),
        reason: g.reason,
      })),
      data_as_of: inWindow.length
        ? new Date(Math.max(...inWindow.map((f) => f.t))).toISOString()
        : null,
    },
    {
      source_id: "src_s1_cdse",
      kind: "imagery",
      state: ctx.observations.length ? "partial" : "missing",
      positions_in_window: null,
      gaps: [],
      data_as_of: null,
    },
    {
      source_id: "src_adsblol",
      kind: "interference",
      state:
        ctx.cells.length === 0
          ? "missing"
          : ctx.cells.every((c) => c.state === "unknown")
            ? "partial"
            : "partial",
      positions_in_window: null,
      gaps: [],
      data_as_of: null,
    },
    ...Object.entries(ctx.sanctionsVersions).map(([list, version]) => {
      const asOf = version.split(":")[0] ?? null;
      const stale = asOf !== null && to - Date.parse(asOf) > STALE_LIST_MS;
      return {
        source_id: listSource(list),
        kind: "sanctions",
        state: stale ? "stale" : "complete",
        positions_in_window: null,
        gaps: [],
        data_as_of: asOf ? `${asOf}T00:00:00Z` : null, // list versions are dated by day
      };
    }),
  ];
  for (const [list, version] of Object.entries(ctx.sanctionsVersions)) {
    const asOf = version.split(":")[0] ?? "";
    if (to - Date.parse(asOf) > STALE_LIST_MS) {
      limitations.push({
        code: "sanctions_list_stale",
        text: `The ${LIST_LABEL[list] ?? list} list version used dates from ${asOf}, more than ${STALE_LIST_MS / 86_400_000} days before the end of the window; later designations may be missing.`,
        affectsRules: ["R16", "R22"],
      });
    }
  }
  const errorRates = ["detector.cfar", "match.ais_radar", "rule.R04", "rule.R08", "policy.v1"].map(
    (component) => ({
      component,
      metric: "false_positive_rate",
      status: "not_yet_measured",
      value: null,
      sample_size: null,
      method: "Evaluation harness pending (SPEC §12); no labelled ground truth yet.",
      dataset: null,
      measured_at: null,
    }),
  );
  const lims = limitations.map((l) => ({
    code: l.code,
    text: l.text,
    affects_rules: l.affectsRules,
  }));

  await sql.begin(async (tx) => {
    await tx`
      INSERT INTO assessments (id, org_id, vessel_id, window_from, window_to, status, verdict, data_coverage, limitations, error_rates,
                               manifest, manifest_sha256, replays, illustrative, completed_at)
      VALUES (${id}, ${req.orgId}, ${req.vesselId}, ${new Date(from)}, ${new Date(to)}, 'done', ${verdict}::jsonb, ${coverage}::jsonb,
              ${lims}::jsonb, ${errorRates}::jsonb, ${{ ...manifestBody, sha256: manifestSha }}::jsonb, ${manifestSha}, ${req.replays ?? null},
              ${illustrative}, now())`;
    for (let i = 0; i < evidence.length; i++) {
      const e = evidence[i];
      if (!e) continue;
      const title = CATALOGUE.find((r) => r.id === e.ruleId)?.title ?? e.ruleId;
      await tx`
        INSERT INTO evidence_items (id, assessment_id, ordinal, rule_id, rule_version, template, title, polarity, strength, compliance,
                                    time_from, time_to, geometry, text, params, innocent_explanations, neighbour_test, sources, scene_id,
                                    detection_ids, illustrative)
        VALUES (${evIds[i]}, ${id}, ${i}, ${e.ruleId}, ${e.ruleVersion}, ${e.template}, ${title}, ${e.polarity}, ${e.strength}, ${e.compliance},
                ${e.timeRange ? new Date(e.timeRange.from) : null}, ${e.timeRange ? new Date(e.timeRange.to) : null},
                ${e.geometry ? `SRID=4326;POINT(${e.geometry.lon} ${e.geometry.lat})` : null}, ${render(e)}, ${e.params}::jsonb,
                ${e.innocentExplanations}::jsonb, ${e.neighbourTest}::jsonb, ${e.sources}::text[], ${e.sceneId}, ${e.detectionIds}::text[], ${e.illustrative})`;
    }
  });
  await audit(sql, {
    actor: req.orgId,
    action: "assessment.created",
    subject: id,
    details: {
      vessel_id: req.vesselId,
      from: req.from,
      to: req.to,
      verdict: decision.class,
      clause: decision.clause,
      manifest_sha256: manifestSha,
    },
  });
  return { id, reused: false };
}
