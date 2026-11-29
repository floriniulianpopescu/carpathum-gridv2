/**
 * Create a signed report for a done assessment (SPEC §8): document → canonical JSON → crops →
 * HTML → PDF → Ed25519 signature → stored (append-only), billable usage event, audit.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { SQL } from "bun";
import {
  identity,
  maskIdentity,
  assessment as presentAssessment,
  sanctionsHit,
} from "../api/present";
import { vesselSummaries } from "../api/routes/vessels";
import { audit } from "../lib/audit";
import { canonical, sha256Hex } from "../lib/canonical";
import { dataDir } from "../lib/http";
import { newId } from "../lib/ids";
import { mapSvg, printPdf, renderHtml, TEMPLATE_VERSION } from "./render";
import { signReport } from "./sign";

const DISCLAIMER =
  "This report supports, and does not replace, the judgement of underwriters, compliance officers and investigators. " +
  "Findings are graded statements about the available data ('consistent with …'); they are not accusations or legal determinations. " +
  "Confidence is ordinal and component error rates are stated where measured; 'not yet measured' means exactly that.";

export interface ReportRow {
  id: string;
  assessment_id: string;
  created_at: Date;
  json_sha256: string;
  pdf_sha256: string;
  signature: string;
  key_id: string;
  demo: boolean;
}

export function reportJson(r: ReportRow) {
  return {
    id: r.id,
    assessment_id: r.assessment_id,
    created_at: new Date(r.created_at).toISOString(),
    json_sha256: r.json_sha256,
    pdf_sha256: r.pdf_sha256,
    signature: r.signature,
    key_id: r.key_id,
    demo: r.demo,
    links: {
      json: `/v1/reports/${r.id}?format=json`,
      html: `/v1/reports/${r.id}?format=html`,
      pdf: `/v1/reports/${r.id}?format=pdf`,
      verify: `/v1/reports/${r.id}/verify`,
    },
  };
}

/** Evidence crop via the Python imagery tool (pixels stay in Python). Cached on disk. */
export async function evidenceCrop(
  evidenceId: string,
): Promise<{ png?: Uint8Array; note?: string }> {
  const path = join(dataDir(), "crops", `${evidenceId}.png`);
  const f = Bun.file(path);
  if (await f.exists()) return { png: new Uint8Array(await f.arrayBuffer()) };
  const p = Bun.spawn(
    [
      "uv",
      "run",
      "--env-file",
      "../.env",
      "python",
      "-m",
      "carpathum_imagery.crop",
      evidenceId,
      path,
    ],
    {
      cwd: join(import.meta.dir, "..", "..", "imagery"),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const code = await p.exited;
  if (code === 3)
    return {
      note: "This evidence rests on a constructed (illustrative) radar return, which real satellite imagery cannot show; no image crop.",
    };
  if (code !== 0) return { note: "Image crop unavailable." };
  return { png: new Uint8Array(await Bun.file(path).arrayBuffer()) };
}

export async function createReport(
  sql: SQL,
  p: { assessmentId: string; orgId: string; masked: boolean; internal: boolean; actor: string },
): Promise<{ row: ReportRow; created: boolean }> {
  const [existing] =
    await sql`SELECT * FROM reports WHERE assessment_id = ${p.assessmentId} AND org_id = ${p.orgId} AND masked = ${p.masked}`;
  if (existing) return { row: existing, created: false };
  const [a] =
    await sql`SELECT * FROM assessments WHERE id = ${p.assessmentId} AND org_id = ${p.orgId}`;
  if (!a) throw new Error("assessment not found");
  if (a.status !== "done") throw new Error("assessment not done");
  const ev = await sql`
    SELECT id, rule_id, rule_version, title, polarity, strength, compliance, time_from, time_to, ST_X(geometry) AS lon, ST_Y(geometry) AS lat,
           text, params, innocent_explanations, neighbour_test, sources, scene_id, detection_ids, illustrative
    FROM evidence_items WHERE assessment_id = ${p.assessmentId} ORDER BY ordinal`;
  const asm = presentAssessment(a, ev);
  const [summary] = await vesselSummaries(sql, [a.vessel_id], p.orgId, p.masked);
  if (!summary) throw new Error("vessel not found");
  const identities =
    await sql`SELECT imo, mmsi, name, callsign, flag, ship_type, length_m, beam_m, valid_from, valid_to, source_id FROM vessel_identities WHERE vessel_id = ${a.vessel_id} ORDER BY valid_from`;
  const hits = await sql`
    WITH latest AS (SELECT DISTINCT ON (list_id) id, list_id, version FROM sanctions_list_versions ORDER BY list_id, id DESC)
    SELECT DISTINCT ON (l.list_id, sv.entry_ref) l.list_id, l.version, sv.entry_ref, sv.name, sv.listed_on, CASE WHEN sv.imo = i.imo THEN 'imo' ELSE 'mmsi' END AS matched_on
    FROM vessel_identities i JOIN sanctions_vessels sv ON (sv.imo = i.imo OR sv.mmsi = i.mmsi) JOIN latest l ON l.id = sv.list_version
    WHERE i.vessel_id = ${a.vessel_id} ORDER BY l.list_id, sv.entry_ref`;
  const maskThis = p.masked && !summary.sanctioned && !summary.illustrative;
  const vessel = {
    ...summary,
    identities: identities.map((r: Record<string, unknown>) =>
      maskThis ? maskIdentity(identity(r), a.vessel_id) : identity(r),
    ),
    sanctions: hits.map(sanctionsHit),
    identity_limitations: ["Ownership and insurer registry not connected."],
  };
  const sourceIds = [
    ...new Set(
      ev
        .flatMap((e: { sources: string[] }) => e.sources)
        .concat(
          ((a.data_coverage as { source_id: string }[]) ?? []).flatMap((d) =>
            d.source_id.split(","),
          ),
        ),
    ),
  ];
  const srcRows =
    await sql`SELECT id, attribution, demo_only FROM sources WHERE id = ANY(${sourceIds}::text[]) ORDER BY id`;
  const demo = Boolean(a.illustrative) || srcRows.some((s: { demo_only: boolean }) => s.demo_only);
  const id = newId("rpt");
  const doc = {
    report_id: id,
    generated_at: new Date().toISOString(),
    assessment: asm,
    vessel,
    attribution: [
      ...srcRows.map((s: { attribution: string }) => s.attribution),
      "Made with Natural Earth",
    ],
    disclaimer: DISCLAIMER,
    demo,
  };
  const json = canonical(doc);
  const jsonSha = sha256Hex(json);

  // Crops for evidence tied to a scene; map from land + evidence (+ track only for internal callers).
  const crops = new Map<string, { png?: string; note?: string }>();
  for (const e of ev) {
    if (!e.scene_id || e.lon === null) continue;
    const c = await evidenceCrop(e.id);
    crops.set(e.id, c.png ? { png: Buffer.from(c.png).toString("base64") } : { note: c.note });
  }
  const pts = ev
    .filter((e: { lon: number | null }) => e.lon !== null)
    .map((e: { lon: number; lat: number }, i: number) => ({
      n: i + 1,
      lon: e.lon,
      lat: e.lat,
      kind: "evidence" as const,
    }));
  const [ident] =
    await sql`SELECT mmsi FROM vessel_identities WHERE vessel_id = ${a.vessel_id} ORDER BY valid_from DESC LIMIT 1`;
  const rawOk = p.internal;
  const track = rawOk
    ? (
        await sql`SELECT DISTINCT ON (time_bucket('2 minutes', time)) lon, lat FROM ais_positions
                WHERE mmsi = ${Number(ident.mmsi)} AND time BETWEEN ${a.window_from} AND ${a.window_to} ORDER BY time_bucket('2 minutes', time), time`
      ).map((r: { lon: number; lat: number }) => [r.lon, r.lat] as [number, number])
    : null;
  const allPts: [number, number][] = [
    ...pts.map((x: { lon: number; lat: number }) => [x.lon, x.lat] as [number, number]),
    ...(track ?? []),
  ];
  const land = allPts.length
    ? (
        await sql`
        WITH env AS (SELECT ST_Expand(ST_MakeEnvelope(${Math.min(...allPts.map((q) => q[0]))}, ${Math.min(...allPts.map((q) => q[1]))}, ${Math.max(...allPts.map((q) => q[0]))}, ${Math.max(...allPts.map((q) => q[1]))}, 4326), 0.6) AS g)
        SELECT ST_AsGeoJSON(ST_ExteriorRing((ST_Dump(ST_Intersection(l.geom, env.g))).geom)) AS ring FROM reference_land l, env WHERE ST_Intersects(l.geom, env.g)`
      ).map(
        (r: { ring: string }) =>
          (JSON.parse(r.ring) as { coordinates: [number, number][] }).coordinates,
      )
    : [];
  const html = renderHtml({
    doc,
    jsonSha,
    kid: process.env.SIGNING_KEY_ID ?? "",
    verifyUrl: `/v1/reports/${id}/verify`,
    crops,
    map: mapSvg({ land, track, points: pts }),
    trackWithheld: !rawOk,
  });
  const { pdf, chrome } = await printPdf(html);
  const pdfSha = sha256Hex(pdf);
  const { signature, kid } = signReport(jsonSha, pdfSha);

  const dir = join(dataDir(), "reports", id);
  await mkdir(dir, { recursive: true });
  await Bun.write(join(dir, "report.json"), json);
  await Bun.write(join(dir, "report.html"), html);
  await Bun.write(join(dir, "report.pdf"), pdf);
  const chromePath = process.env.CHROME_PATH ?? "";
  const renderer = {
    chrome,
    chrome_sha256: sha256Hex(new Uint8Array(await Bun.file(chromePath).arrayBuffer())),
    template: TEMPLATE_VERSION,
  };
  const [row] = await sql`
    INSERT INTO reports (id, assessment_id, org_id, masked, demo, canonical_json, json_sha256, html_sha256, pdf_sha256, signature, key_id, renderer, storage_path)
    VALUES (${id}, ${p.assessmentId}, ${p.orgId}, ${p.masked}, ${demo}, ${json}, ${jsonSha}, ${sha256Hex(html)}, ${pdfSha}, ${signature}, ${kid}, ${renderer}::jsonb, ${dir})
    RETURNING *`;
  await sql`INSERT INTO usage_events (org_id, actor, kind, assessment_id) VALUES (${p.orgId}, ${p.actor}, 'report.created', ${p.assessmentId})`;
  await audit(sql, {
    actor: p.actor,
    action: "report.created",
    subject: id,
    details: {
      assessment_id: p.assessmentId,
      json_sha256: jsonSha,
      pdf_sha256: pdfSha,
      key_id: kid,
      masked: p.masked,
    },
  });
  return { row, created: true };
}
