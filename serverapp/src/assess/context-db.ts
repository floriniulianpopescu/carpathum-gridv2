/**
 * Build an AssessmentContext from the database, and the manifest inputs (row counts + content
 * hashes) that make the assessment reproducible (Q16). The only DB-reading part of the engine.
 */
import { createHash } from "node:crypto";
import type { SQL } from "bun";
import type { AisFix } from "../geo/interpolate";
import type { AssessmentContext, NeighbourTrack, SanctionsHit } from "../rules/context";
import { neighbour } from "../rules/ruleset";

export interface ManifestInput {
  source_id: string;
  table: string;
  time_range: { from: string; to: string };
  row_count: number;
  sha256: string;
  note?: string;
}

const MARGIN_MS = 30 * 60_000;
const sha = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const iso = (ms: number) => new Date(ms).toISOString();

export async function buildContext(
  sql: SQL,
  vesselId: string,
  from: number,
  to: number,
  opts: { demo: boolean },
): Promise<{ ctx: AssessmentContext; inputs: ManifestInput[] }> {
  const ids = await sql`
    SELECT mmsi, imo, name, ship_type, length_m, valid_from FROM vessel_identities
    WHERE vessel_id = ${vesselId} ORDER BY valid_from`;
  if (!ids.length) throw new Error(`vessel ${vesselId} has no identities`);
  const [v] = await sql`SELECT illustrative FROM vessels WHERE id = ${vesselId}`;
  const latest = ids[ids.length - 1];
  const mmsi = Number(latest.mmsi);
  const imo: string | null =
    [...ids].reverse().find((r: { imo: string | null }) => r.imo)?.imo ?? null;
  const names = [
    ...new Set(ids.map((r: { name: string | null }) => r.name).filter(Boolean)),
  ] as string[];

  // Licence enforcement (Q26): demo-only sources are used only in demo mode.
  // Isolation (SPEC §1.3): illustrative data is used ONLY when an illustrative vessel is assessed,
  // so constructed tracks can never become neighbours or evidence for a real vessel.
  const illustrativeVessel = Boolean(v?.illustrative);
  const allowed = (
    await sql`SELECT id FROM sources WHERE kind = 'ais' AND (${opts.demo} OR NOT demo_only)
              AND (id <> 'src_illustrative' OR ${illustrativeVessel})`
  ).map((r: { id: string }) => r.id);
  const qFrom = new Date(from - MARGIN_MS);
  const qTo = new Date(to + MARGIN_MS);
  const rows = await sql`
    SELECT extract(epoch from time) * 1000 AS t, lon, lat, sog_kn, cog_deg, source_id FROM ais_positions
    WHERE mmsi = ${mmsi} AND source_id = ANY(${allowed}::text[]) AND time BETWEEN ${qFrom} AND ${qTo}
    ORDER BY time`;
  const track: AisFix[] = rows.map(
    (r: {
      t: string;
      lon: number;
      lat: number;
      sog_kn: number | null;
      cog_deg: number | null;
    }) => ({ t: Number(r.t), lon: r.lon, lat: r.lat, sogKn: r.sog_kn, cogDeg: r.cog_deg }),
  );
  const trackSources = [
    ...new Set(rows.map((r: { source_id: string }) => r.source_id)),
  ] as string[];
  const inputs: ManifestInput[] = [
    {
      source_id: trackSources.join(",") || "none",
      table: "ais_positions",
      time_range: { from: iso(qFrom.getTime()), to: iso(qTo.getTime()) },
      row_count: track.length,
      sha256: sha(track),
    },
  ];

  // Neighbours: other vessels within the neighbour radius of the track (thinned to 1 fix / 30 s).
  let neighbours: NeighbourTrack[] = [];
  if (track.length >= 2) {
    const nb = await sql`
      WITH line AS (
        SELECT ST_MakeLine(geom ORDER BY time)::geography AS g FROM ais_positions
        WHERE mmsi = ${mmsi} AND source_id = ANY(${allowed}::text[]) AND time BETWEEN ${qFrom} AND ${qTo}
      )
      SELECT DISTINCT ON (p.mmsi, time_bucket('30 seconds', p.time)) p.mmsi, extract(epoch from p.time) * 1000 AS t, p.lon, p.lat, p.sog_kn, p.cog_deg
      FROM ais_positions p, line
      WHERE p.mmsi <> ${mmsi} AND p.source_id = ANY(${allowed}::text[]) AND p.time BETWEEN ${qFrom} AND ${qTo}
        AND ST_DWithin(p.geom::geography, line.g, ${neighbour.radiusNm * 1852 + 15_000})
      ORDER BY p.mmsi, time_bucket('30 seconds', p.time), p.time`;
    const by = new Map<number, AisFix[]>();
    for (const r of nb) {
      const list = by.get(r.mmsi) ?? [];
      list.push({ t: Number(r.t), lon: r.lon, lat: r.lat, sogKn: r.sog_kn, cogDeg: r.cog_deg });
      by.set(r.mmsi, list);
    }
    for (const list of by.values()) list.sort((a, b) => a.t - b.t);
    const nbMmsis = [...by.keys()];
    const nbSanctions = await sanctionsFor(sql, nbMmsis);
    neighbours = [...by.entries()].map(([m, fixes]) => ({
      mmsi: m,
      fixes,
      sanctions: nbSanctions.get(m) ?? [],
    }));
    inputs.push({
      source_id: trackSources.join(",") || "none",
      table: "ais_positions (neighbours, 30 s thinned)",
      time_range: { from: iso(qFrom.getTime()), to: iso(qTo.getTime()) },
      row_count: nb.length,
      sha256: sha(neighbours.map((n) => [n.mmsi, n.fixes])),
    });
  }

  // Interference cells along the track (latest ruleset version available for those windows).
  const cells = track.length
    ? await sql`
      WITH env AS (SELECT ST_Expand(ST_Envelope(ST_Collect(geom)), 0.5) AS g FROM ais_positions
                   WHERE mmsi = ${mmsi} AND source_id = ANY(${allowed}::text[]) AND time BETWEEN ${qFrom} AND ${qTo}),
           ver AS (SELECT max(ruleset_version) AS v FROM interference_cells
                   WHERE ruleset_version <> 'illustrative' AND window_start BETWEEN ${new Date(from - 3_600_000)} AND ${qTo})
      SELECT h3_r5::text AS h3, extract(epoch from window_start) * 1000 AS ws, state, aircraft_n, ST_AsGeoJSON(geom) AS ring, c.ruleset_version AS version
      FROM interference_cells c, env, ver
      WHERE (c.ruleset_version = ver.v OR (c.ruleset_version = 'illustrative' AND ${illustrativeVessel}))
        AND c.window_start BETWEEN ${new Date(from - 3_600_000)} AND ${qTo} AND c.geom && env.g`
    : [];
  const cellStates = cells.map(
    (c: { ws: string; state: "clean"; aircraft_n: number; ring: string }) => ({
      windowStart: Number(c.ws),
      state: c.state,
      aircraftN: c.aircraft_n,
      ring: (JSON.parse(c.ring) as { coordinates: [number, number][][] }).coordinates[0] ?? [],
    }),
  );
  const cellsVersion: string | null =
    [...new Set(cells.map((c: { version: string }) => c.version))].sort().join("+") || null;
  inputs.push({
    source_id: "src_adsblol",
    table: `interference_cells@${cellsVersion ?? "none"}`,
    time_range: { from: iso(from - 3_600_000), to: iso(qTo.getTime()) },
    row_count: cells.length,
    sha256: sha(
      cells.map((c: { h3: string; ws: string; state: string; aircraft_n: number }) => [
        c.h3,
        c.ws,
        c.state,
        c.aircraft_n,
      ]),
    ),
  });

  // Imagery: latest match run per scene.
  const obs = await sql`
    WITH latest AS (SELECT DISTINCT ON (scene_id) id, scene_id FROM match_runs WHERE status = 'done' ORDER BY scene_id, id DESC)
    SELECT m.scene_id, extract(epoch from m.image_time) * 1000 AS t, m.class, m.undetermined_reason, m.detection_id, m.distance_m,
           m.ais_lon, m.ais_lat, m.radar_length_m, m.ais_length_m, m.interp_method, m.illustrative, m.run_id
    FROM matches m JOIN latest l ON l.id = m.run_id
    WHERE m.mmsi = ${mmsi} AND m.image_time BETWEEN ${new Date(from)} AND ${new Date(to)}`;
  const dark = track.length
    ? await sql`
      WITH latest AS (SELECT DISTINCT ON (scene_id) id FROM match_runs WHERE status = 'done' ORDER BY scene_id, id DESC),
           line AS (SELECT ST_MakeLine(geom ORDER BY time)::geography AS g FROM ais_positions
                    WHERE mmsi = ${mmsi} AND source_id = ANY(${allowed}::text[]) AND time BETWEEN ${qFrom} AND ${qTo})
      SELECT m.scene_id, m.detection_id, extract(epoch from m.image_time) * 1000 AS t, d.lon, d.lat, d.length_m, m.illustrative, m.run_id
      FROM matches m JOIN latest l ON l.id = m.run_id JOIN detections d ON d.id = m.detection_id, line
      WHERE m.class = 'dark' AND m.image_time BETWEEN ${new Date(from)} AND ${new Date(to)} AND ST_DWithin(d.geom::geography, line.g, 2000)`
    : [];
  inputs.push({
    source_id: "src_s1_cdse",
    table: "matches",
    time_range: { from: iso(from), to: iso(to) },
    row_count: obs.length + dark.length,
    sha256: sha([obs, dark]),
    note: `match runs ${[...new Set([...obs, ...dark].map((r: { run_id: string }) => String(r.run_id)))].join(",") || "none"}`,
  });

  const own = await sanctionsFor(sql, [mmsi], imo ? [imo] : []);
  const versions = Object.fromEntries(
    (
      await sql`SELECT DISTINCT ON (list_id) list_id, version FROM sanctions_list_versions ORDER BY list_id, id DESC`
    ).map((r: { list_id: string; version: string }) => [r.list_id, r.version]),
  );
  const gaps = await sql`
    SELECT source_id, extract(epoch from gap_from) * 1000 AS f, extract(epoch from gap_to) * 1000 AS t, reason FROM coverage_gaps
    WHERE source_id = ANY(${trackSources}::text[]) AND gap_from < ${qTo} AND (gap_to IS NULL OR gap_to > ${qFrom})`;

  const ctx: AssessmentContext = {
    vessel: {
      id: vesselId,
      mmsi,
      imo,
      names,
      lengthM: latest.length_m,
      shipType: latest.ship_type,
      illustrative: Boolean(v?.illustrative),
    },
    window: { from, to },
    track,
    trackSources,
    neighbours,
    cells: cellStates,
    cellsRulesetVersion: cellsVersion,
    observations: obs.map((o: Record<string, unknown>) => ({
      sceneId: String(o.scene_id),
      imageTime: Number(o.t),
      class: o.class as "matched",
      reason: (o.undetermined_reason as string | null) ?? null,
      detectionId: (o.detection_id as string | null) ?? null,
      distanceM: (o.distance_m as number | null) ?? null,
      aisPosition: o.ais_lon === null ? null : { lon: Number(o.ais_lon), lat: Number(o.ais_lat) },
      radarLengthM: (o.radar_length_m as number | null) ?? null,
      aisLengthM: (o.ais_length_m as number | null) ?? null,
      interpMethod: (o.interp_method as string | null) ?? null,
      illustrative: Boolean(o.illustrative),
    })),
    darkDetections: dark.map((d: Record<string, unknown>) => ({
      sceneId: String(d.scene_id),
      detectionId: String(d.detection_id),
      imageTime: Number(d.t),
      position: { lon: Number(d.lon), lat: Number(d.lat) },
      lengthM: (d.length_m as number | null) ?? null,
      illustrative: Boolean(d.illustrative),
    })),
    sanctions: own.get(mmsi) ?? [],
    sanctionsVersions: versions,
    ourCoverageGaps: gaps.map(
      (g: { source_id: string; f: string; t: string | null; reason: string }) => ({
        sourceId: g.source_id,
        from: Number(g.f),
        to: g.t === null ? null : Number(g.t),
        reason: g.reason,
      }),
    ),
    land: track.length
      ? (
          await sql`
          WITH env AS (SELECT ST_Expand(ST_Envelope(ST_Collect(geom)), 0.5) AS g FROM ais_positions
                       WHERE mmsi = ${mmsi} AND source_id = ANY(${allowed}::text[]) AND time BETWEEN ${qFrom} AND ${qTo})
          SELECT ST_AsGeoJSON(ST_ExteriorRing((ST_Dump(ST_Intersection(l.geom, env.g))).geom)) AS ring
          FROM reference_land l, env WHERE ST_Intersects(l.geom, env.g)`
        ).map(
          (r: { ring: string }) =>
            (JSON.parse(r.ring) as { coordinates: [number, number][] }).coordinates,
        )
      : [],
    recordedAreas: (
      await sql`SELECT source_id, ST_XMin(bbox) x0, ST_YMin(bbox) y0, ST_XMax(bbox) x1, ST_YMax(bbox) y1 FROM ingest_runs
                WHERE status = 'done' AND source_id = ANY(${trackSources}::text[]) AND bbox IS NOT NULL
                  AND time_from <= ${new Date(to)} AND time_to >= ${new Date(from)}`
    ).map((r: { source_id: string; x0: number; y0: number; x1: number; y1: number }) => ({
      sourceId: r.source_id,
      minLon: r.x0,
      minLat: r.y0,
      maxLon: r.x1,
      maxLat: r.y1,
    })),
    unavailable: [
      "Ownership and insurer registry",
      "STS-zone geometries",
      "Fixed-structure registry (O12)",
      "EU vessel listings (Reg. 833/2014 annex)",
    ],
  };
  return { ctx, inputs };
}

/** Latest-version sanctions hits by IMO (via AIS static) or MMSI, keyed by MMSI. */
async function sanctionsFor(
  sql: SQL,
  mmsis: number[],
  extraImos: string[] = [],
): Promise<Map<number, SanctionsHit[]>> {
  const out = new Map<number, SanctionsHit[]>();
  if (!mmsis.length) return out;
  const rows = await sql`
    WITH latest AS (SELECT DISTINCT ON (list_id) id, list_id, version FROM sanctions_list_versions ORDER BY list_id, id DESC),
         ids AS (SELECT DISTINCT mmsi, lpad(imo::text, 7, '0') AS imo FROM ais_static WHERE mmsi = ANY(${mmsis}::int[]) AND imo IS NOT NULL
                 UNION SELECT m, i FROM unnest(${mmsis}::int[]) m, unnest(${extraImos.length ? extraImos : ["-"]}::text[]) i WHERE ${extraImos.length > 0})
    SELECT ids.mmsi, l.list_id, l.version, sv.entry_ref, sv.name, sv.flag, sv.listed_on, 'imo' AS matched_on
    FROM ids JOIN sanctions_vessels sv ON sv.imo = ids.imo JOIN latest l ON l.id = sv.list_version
    UNION
    SELECT sv.mmsi::int, l.list_id, l.version, sv.entry_ref, sv.name, sv.flag, sv.listed_on, 'mmsi'
    FROM sanctions_vessels sv JOIN latest l ON l.id = sv.list_version WHERE sv.mmsi::int = ANY(${mmsis}::int[])`;
  for (const r of rows) {
    const list = out.get(r.mmsi) ?? [];
    if (!list.some((h) => h.listId === r.list_id && h.entryRef === r.entry_ref)) {
      list.push({
        listId: r.list_id,
        listVersion: r.version,
        entryRef: r.entry_ref,
        matchedOn: r.matched_on,
        nameOnList: r.name,
        flagOnList: r.flag,
        listedOn: r.listed_on ? new Date(r.listed_on).toISOString().slice(0, 10) : null,
      });
    }
    out.set(r.mmsi, list);
  }
  return out;
}
