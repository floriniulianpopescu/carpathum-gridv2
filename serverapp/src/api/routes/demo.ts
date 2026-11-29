/**
 * Public, read-only demo endpoints (Q40). Always masked; only assessments that belong to the demo
 * scenario are served. Illustrative cases are labelled in every object.
 */
import { Hono } from "hono";
import type { AppEnv, Deps } from "../env";
import { assessment } from "../present";
import { bad, notFound } from "../problem";
import { vesselSummaries } from "./vessels";

const SCENARIO = "baltic-2026-11-26";
const ASM_ID = /^asm_[0-9A-HJKMNP-TV-Z]{26}$/;
const NOTICE =
  "Cases marked ILLUSTRATIVE are constructed on top of real data to show how the engine reasons; they are not observations. " +
  "The satellite scene, radar detections, the other vessels' AIS and the sanctions lists are real. " +
  "Vessels that are not on a sanctions list are shown under a pseudonym.";

export function demoRoutes(d: Deps) {
  const app = new Hono<AppEnv>();
  const { sql } = d;

  app.get("/v1/demo/scenario", async (c) => {
    const cases = await sql`
      SELECT dc.ordinal, dc.label, dc.vessel_id, dc.assessment_id, dc.expected_verdict, dc.illustrative, a.window_from, a.window_to
      FROM demo_cases dc JOIN assessments a ON a.id = dc.assessment_id WHERE dc.scenario = ${SCENARIO} ORDER BY dc.ordinal`;
    if (!cases.length) throw notFound("demo scenario");
    const [s] = await sql`
      SELECT s.id, s.mission, s.platform, s.product_id, s.acquired_at, s.orbit_direction, ST_AsGeoJSON(s.footprint) AS footprint, s.source_id, s.status, s.illustrative,
             ST_XMin(s.aoi) x0, ST_YMin(s.aoi) y0, ST_XMax(s.aoi) x1, ST_YMax(s.aoi) y1,
             (SELECT detections FROM detection_runs dr WHERE dr.scene_id = s.id AND dr.status = 'done' AND dr.detector NOT LIKE 'illustrative%' ORDER BY dr.id DESC LIMIT 1) AS detection_count
      FROM scenes s ORDER BY s.acquired_at LIMIT 1`;
    const vessels = await vesselSummaries(
      sql,
      cases.map((x: { vessel_id: string }) => x.vessel_id),
      "org_demo",
      true,
    );
    const byId = new Map(vessels.map((v) => [v.id, v]));
    const from = Math.min(
      ...cases.map((x: { window_from: Date }) => new Date(x.window_from).getTime()),
    );
    const to = Math.max(...cases.map((x: { window_to: Date }) => new Date(x.window_to).getTime()));
    const r = (n: number) => Math.round(n * 1e4) / 1e4;
    c.header("Cache-Control", "public, max-age=300");
    return c.json({
      title: "Southern Baltic (Bornholm), Sentinel-1 pass 2026-11-26 16:36 UTC",
      window: { from: new Date(from).toISOString(), to: new Date(to).toISOString() },
      bbox: [r(s.x0), r(s.y0), r(s.x1), r(s.y1)],
      scene: {
        id: s.id,
        mission: s.mission,
        platform: s.platform,
        product_id: s.product_id,
        acquired_at: new Date(s.acquired_at).toISOString(),
        orbit_direction: s.orbit_direction,
        footprint: JSON.parse(s.footprint),
        source_id: s.source_id,
        status: s.status,
        detection_count: s.detection_count === null ? null : Number(s.detection_count),
        illustrative: s.illustrative,
      },
      illustrative_notice: NOTICE,
      cases: cases.map(
        (x: {
          label: string;
          vessel_id: string;
          assessment_id: string;
          expected_verdict: string;
          illustrative: boolean;
        }) => ({
          label: x.label,
          vessel: byId.get(x.vessel_id),
          assessment_id: x.assessment_id,
          expected_verdict: x.expected_verdict,
          illustrative: x.illustrative,
        }),
      ),
    });
  });

  app.get("/v1/demo/assessments/:id", async (c) => {
    const id = c.req.param("id");
    if (!ASM_ID.test(id)) throw bad("invalid assessment id", "/assessmentId");
    const [dc] =
      await sql`SELECT 1 AS x FROM demo_cases WHERE scenario = ${SCENARIO} AND assessment_id = ${id}`;
    if (!dc) throw notFound(`demo assessment ${id}`); // only scenario assessments are public
    const [a] = await sql`SELECT * FROM assessments WHERE id = ${id}`;
    const ev = await sql`
      SELECT id, rule_id, rule_version, title, polarity, strength, compliance, time_from, time_to, ST_X(geometry) AS lon, ST_Y(geometry) AS lat,
             text, params, innocent_explanations, neighbour_test, sources, scene_id, detection_ids, illustrative
      FROM evidence_items WHERE assessment_id = ${id} ORDER BY ordinal`;
    c.header("Cache-Control", "public, max-age=300");
    return c.json(assessment(a, ev));
  });

  return app;
}
