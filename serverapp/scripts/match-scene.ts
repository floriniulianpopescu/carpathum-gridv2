/**
 * Match radar detections to AIS at image time for one scene and store `matches` (SPEC §5.4).
 *
 *   bun run scripts/match-scene.ts <scene_id> [--sign-check]
 *
 * --sign-check (report only, persists nothing) reports, for ships with a large predicted azimuth shift, the radar–AIS
 * residual with the correction applied as +1, −1 and not at all, so the sign convention
 * in the ruleset is verified against real ships rather than assumed.
 */

import { distanceM } from "../src/geo/geodesy";
import type { AisFix } from "../src/geo/interpolate";
import { SceneGeometry } from "../src/geo/sar";
import { audit } from "../src/lib/audit";
import { closeDb, db } from "../src/lib/db";
import { log } from "../src/lib/log";
import {
  type Detection,
  type MatchCfg,
  matchAndClassify,
  type PointFlags,
  type Prediction,
  predict,
  type Vessel,
} from "../src/match/match";
import { matching, RULESET_VERSION, sar } from "../src/rules/ruleset";

const [sceneId] = process.argv.slice(2);
const signCheck = process.argv.includes("--sign-check");
/** Include the constructed demo data (illustrative AIS + detections); rows are labelled per row. */
const includeIllustrative = process.argv.includes("--include-illustrative");
if (!sceneId) {
  console.error("usage: match-scene.ts <scene_id> [--sign-check]");
  process.exit(2);
}
const cfg: MatchCfg = matching;
const AIS_SOURCES = includeIllustrative ? ["src_dma", "src_illustrative"] : ["src_dma"];
const WINDOW_MIN = 40;

const sql = db();

interface Pt {
  key: string;
  lon: number;
  lat: number;
  t: number;
}

async function flagsFor(points: Pt[], aoiWkt: string): Promise<Map<string, PointFlags>> {
  const out = new Map<string, PointFlags>();
  if (!points.length) return out;
  const rows = await sql`
    WITH pts AS (
      SELECT k, ST_SetSRID(ST_MakePoint(x, y), 4326) AS g, to_timestamp(t / 1000.0) AS ts
      FROM unnest(${points.map((p) => p.key)}::text[], ${points.map((p) => p.lon)}::float8[],
                  ${points.map((p) => p.lat)}::float8[], ${points.map((p) => p.t)}::float8[]) AS u(k, x, y, t)
    ), img AS (
      -- Real valid-data area (dataMask) when available; the STAC footprint is only an approximation.
      SELECT coalesce(valid_area, ST_Intersection(footprint, ST_GeomFromText(${aoiWkt}, 4326))) AS g FROM scenes WHERE id = ${sceneId}
    )
    SELECT pts.k,
      ST_Within(pts.g, img.g) AS in_image,
      ST_DWithin(pts.g::geography, ST_Boundary(img.g)::geography, ${matching.edgeBufferM}) AS near_edge,
      EXISTS (SELECT 1 FROM reference_land l WHERE ST_DWithin(pts.g::geography, l.geom::geography, ${matching.shoreBufferM})) AS near_shore,
      (SELECT count(DISTINCT a.mmsi) FROM ais_positions a
        WHERE a.source_id = ANY(${AIS_SOURCES}::text[])
          AND a.time BETWEEN pts.ts - make_interval(mins => ${matching.receptionWindowMin}) AND pts.ts + make_interval(mins => ${matching.receptionWindowMin})
          AND ST_DWithin(a.geom::geography, pts.g::geography, ${matching.receptionRadiusM})
      ) AS vessels_received
    FROM pts, img`;
  for (const r of rows) {
    out.set(r.k, {
      inImage: r.in_image,
      nearEdge: r.near_edge,
      nearShore: r.near_shore,
      receptionOk: Number(r.vessels_received) >= matching.receptionMinVessels,
    });
  }
  return out;
}

async function main(): Promise<void> {
  const [scene] = await sql`
    SELECT acquired_at, acquired_end, orbit_direction, ST_AsGeoJSON(footprint) AS fp,
           ST_AsText(aoi) AS aoi_wkt, ST_XMin(aoi) x0, ST_YMin(aoi) y0, ST_XMax(aoi) x1, ST_YMax(aoi) y1, illustrative
    FROM scenes WHERE id = ${sceneId}`;
  if (!scene) throw new Error(`scene ${sceneId} not found`);
  const [run] =
    await sql`SELECT id, detector FROM detection_runs WHERE scene_id = ${sceneId} AND status = 'done' AND detector NOT LIKE 'illustrative%' ORDER BY id DESC LIMIT 1`;
  if (!run) throw new Error(`scene ${sceneId} has no completed detection run`);

  const fp = JSON.parse(scene.fp) as { type: string; coordinates: number[][][][] | number[][][] };
  const ring = (
    fp.type === "MultiPolygon"
      ? (fp.coordinates as number[][][][])[0]?.[0]
      : (fp.coordinates as number[][][])[0]
  ) as [number, number][];
  const startMs = new Date(scene.acquired_at).getTime();
  const endMs = new Date(scene.acquired_end).getTime();
  const geomFor = (sign: 1 | -1) =>
    new SceneGeometry(ring, startMs, endMs, scene.orbit_direction, {
      ...sar,
      azimuthShiftSign: sign,
    });
  const geom = geomFor(sar.azimuthShiftSign);

  const detections: Detection[] = (
    await sql`SELECT d.id, d.lon, d.lat, d.length_m FROM detections d JOIN detection_runs r ON r.id = d.run_id
              WHERE d.run_id = ${run.id}
                 OR (${includeIllustrative} AND r.scene_id = ${sceneId} AND r.status = 'done' AND r.detector LIKE 'illustrative%')
              ORDER BY d.id`
  ).map((d: { id: string; lon: number; lat: number; length_m: number | null }) => ({
    id: d.id,
    lon: d.lon,
    lat: d.lat,
    lengthM: d.length_m,
  }));

  const from = new Date(startMs - WINDOW_MIN * 60_000);
  const to = new Date(endMs + WINDOW_MIN * 60_000);
  const pad = 0.2;
  const ais = await sql`
    SELECT p.mmsi, p.lon, p.lat, extract(epoch from p.time) * 1000 AS t, p.sog_kn, p.cog_deg,
           ST_Within(p.geom, coalesce(s.valid_area, ST_Intersection(s.footprint, s.aoi))) AS in_image
    FROM ais_positions p, scenes s
    WHERE s.id = ${sceneId} AND p.source_id = ANY(${AIS_SOURCES}::text[]) AND p.time BETWEEN ${from} AND ${to}
      AND p.geom && ST_MakeEnvelope(${scene.x0 - pad}, ${scene.y0 - pad}, ${scene.x1 + pad}, ${scene.y1 + pad}, 4326)
    ORDER BY p.mmsi, p.time`;
  const lengths = new Map<number, number>(
    (
      await sql`
      SELECT DISTINCT ON (mmsi) mmsi, dim_a + dim_b AS len FROM ais_static
      WHERE source_id = ANY(${AIS_SOURCES}::text[]) AND time <= ${to} AND dim_a IS NOT NULL AND dim_b IS NOT NULL
      ORDER BY mmsi, time DESC`
    ).map((r: { mmsi: number; len: number }) => [r.mmsi, r.len]),
  );
  const byMmsi = new Map<number, { fixes: AisFix[]; seenInImage: boolean }>();
  for (const r of ais) {
    const e = byMmsi.get(r.mmsi) ?? { fixes: [], seenInImage: false };
    e.fixes.push({ lon: r.lon, lat: r.lat, t: Number(r.t), sogKn: r.sog_kn, cogDeg: r.cog_deg });
    e.seenInImage ||= r.in_image;
    byMmsi.set(r.mmsi, e);
  }
  // Only vessels that were inside the imaged area at some point in the window.
  const vessels: Vessel[] = [...byMmsi.entries()]
    .filter(([, v]) => v.seenInImage)
    .map(([mmsi, v]) => ({ mmsi, fixes: v.fixes, lengthM: lengths.get(mmsi) ?? null }));
  const predictions = vessels.map((v) => predict(v, geom, cfg));

  const detFlags = await flagsFor(
    detections.map((d) => ({ key: d.id, lon: d.lon, lat: d.lat, t: geom.timeAt(d) })),
    scene.aoi_wkt,
  );
  const predPts = predictions
    .filter(
      (p): p is Prediction & { apparent: { lon: number; lat: number }; imageTimeMs: number } =>
        p.apparent !== null && p.imageTimeMs !== null,
    )
    .map((p) => ({
      key: String(p.mmsi),
      lon: p.apparent.lon,
      lat: p.apparent.lat,
      t: p.imageTimeMs,
    }));
  const predFlagsByKey = await flagsFor(predPts, scene.aoi_wkt);
  const predFlags = new Map<number, PointFlags>(
    [...predFlagsByKey.entries()].map(([k, v]) => [Number(k), v]),
  );

  const rows = matchAndClassify(detections, predictions, detFlags, predFlags, cfg);

  if (signCheck) {
    // Nearest detection within 1 km of the UNcorrected AIS position, for ships with a large predicted shift.
    const report: { mmsi: number; shift: number; none: number; plus: number; minus: number }[] = [];
    const gPlus = geomFor(1);
    const gMinus = geomFor(-1);
    for (const v of vessels) {
      const pp = predict(v, gPlus, cfg);
      const pm = predict(v, gMinus, cfg);
      if (!pp.position || !pp.apparent || !pm.apparent || Math.abs(pp.azimuthShiftM ?? 0) < 100)
        continue;
      const truePos = pp.position;
      const nearest = detections
        .map((d) => ({ d, dist: distanceM(d, truePos) }))
        .filter((x) => x.dist < 1000)
        .sort((a, b) => a.dist - b.dist)[0];
      if (!nearest) continue;
      report.push({
        mmsi: v.mmsi,
        shift: Math.round(pp.azimuthShiftM ?? 0),
        none: Math.round(nearest.dist),
        plus: Math.round(distanceM(nearest.d, pp.apparent)),
        minus: Math.round(distanceM(nearest.d, pm.apparent)),
      });
    }
    const med = (xs: number[]) => {
      const s = [...xs].sort((a, b) => a - b);
      return s.length ? (s[Math.floor((s.length - 1) / 2)] ?? null) : null;
    };
    console.log(
      JSON.stringify(
        {
          sign_check: report,
          median_m: {
            none: med(report.map((r) => r.none)),
            plus: med(report.map((r) => r.plus)),
            minus: med(report.map((r) => r.minus)),
          },
        },
        null,
        1,
      ),
    );
    return; // report only: nothing is persisted in --sign-check mode
  }

  const params = {
    matching,
    sar,
    ais_sources: AIS_SOURCES,
    window_min: WINDOW_MIN,
    include_illustrative: includeIllustrative,
  };
  const illustrativeMmsi = new Set(
    (
      await sql`SELECT DISTINCT i.mmsi::int AS m FROM vessel_identities i JOIN vessels v ON v.id = i.vessel_id WHERE v.illustrative`
    ).map((r: { m: number }) => r.m),
  );
  const illustrativeDet = new Set(
    (await sql`SELECT id FROM detections WHERE scene_id = ${sceneId} AND illustrative`).map(
      (r: { id: string }) => r.id,
    ),
  );
  const [mr] = await sql`
    INSERT INTO match_runs (scene_id, detection_run, ruleset_version, params, ais_sources, ais_window)
    VALUES (${sceneId}, ${run.id}, ${RULESET_VERSION}, ${params}::jsonb, ${AIS_SOURCES}::text[], tstzrange(${from}, ${to}))
    RETURNING id`;
  const detLen = new Map(detections.map((d) => [d.id, d.lengthM]));
  const dbRows = rows.map((r) => ({
    run_id: mr.id,
    scene_id: sceneId,
    class: r.class,
    undetermined_reason: r.reason,
    detection_id: r.detectionId,
    mmsi: r.mmsi,
    vessel_id: null,
    image_time: r.prediction?.imageTimeMs
      ? new Date(r.prediction.imageTimeMs)
      : r.detectionId
        ? new Date(
            geom.timeAt(detections.find((d) => d.id === r.detectionId) ?? { lon: 0, lat: 0 }),
          )
        : null,
    ais_lon: r.prediction?.position?.lon ?? null,
    ais_lat: r.prediction?.position?.lat ?? null,
    apparent_lon: r.prediction?.apparent?.lon ?? null,
    apparent_lat: r.prediction?.apparent?.lat ?? null,
    distance_m: r.distanceM,
    radius_m: r.radiusM,
    azimuth_shift_m: r.prediction?.azimuthShiftM ?? null,
    interp_method: r.prediction?.method ?? null,
    uncertainty_m: r.prediction?.uncertaintyM ?? null,
    ais_length_m: r.prediction?.lengthM ?? null,
    radar_length_m: r.detectionId ? (detLen.get(r.detectionId) ?? null) : null,
    length_mismatch: r.lengthMismatch,
    illustrative:
      scene.illustrative ||
      (r.mmsi !== null && illustrativeMmsi.has(r.mmsi)) ||
      (r.detectionId !== null && illustrativeDet.has(r.detectionId)),
  }));
  const summary: Record<string, number> = {};
  for (const r of rows) {
    const k = r.reason ? `${r.class}:${r.reason}` : r.class;
    summary[k] = (summary[k] ?? 0) + 1;
  }
  await sql.begin(async (tx) => {
    if (dbRows.length) await tx`INSERT INTO matches ${tx(dbRows)}`;
    await tx`UPDATE match_runs SET status = 'done', summary = ${summary}::jsonb, finished_at = now() WHERE id = ${mr.id}`;
  });
  await audit(sql, {
    actor: "match-scene",
    action: "scene.matched",
    subject: sceneId,
    details: {
      match_run: mr.id,
      detection_run: run.id,
      detector: run.detector,
      ruleset: RULESET_VERSION,
      summary,
    },
  });
  log.info("scene matched", {
    scene_id: sceneId,
    match_run: mr.id,
    detections: detections.length,
    vessels: vessels.length,
    summary,
  });
}

main()
  .catch((err) => {
    log.error("match-scene failed", { err });
    process.exitCode = 1;
  })
  .finally(closeDb);
