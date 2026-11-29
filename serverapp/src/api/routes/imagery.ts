/** Scenes, radar detections with match classes, and the interference grid. */
import { Hono } from "hono";
import type { AppEnv, Deps } from "../env";
import { isMasked, point } from "../present";
import {
  bad,
  decodeCursor,
  encodeCursor,
  notFound,
  parseBbox,
  parseLimit,
  parseTime,
} from "../problem";

const SCENE_ID = /^scn_[0-9A-HJKMNP-TV-Z]{26}$/;
const MAX_CELL_WINDOW_MS = 48 * 3_600_000;
const MAX_CELLS = 20_000;
const CLASSES = new Set(["matched", "dark", "fake_position", "undetermined"]);
const STATES = new Set(["clean", "degraded", "jammed", "unknown"]);

export function imageryRoutes(d: Deps) {
  const app = new Hono<AppEnv>();
  const { sql } = d;

  const sceneJson = (r: Record<string, unknown>) => ({
    id: r.id,
    mission: r.mission,
    platform: r.platform,
    product_id: r.product_id,
    acquired_at: new Date(r.acquired_at as string).toISOString(),
    orbit_direction: r.orbit_direction,
    footprint: JSON.parse(r.footprint as string),
    source_id: r.source_id,
    status: r.status,
    detection_count: r.detection_count === null ? null : Number(r.detection_count),
    illustrative: Boolean(r.illustrative),
  });

  app.get("/v1/scenes", async (c) => {
    const q = c.req.query();
    const bbox = parseBbox(q.bbox);
    const from = parseTime(q.from, "from");
    const to = parseTime(q.to, "to");
    if (q.mission && q.mission !== "S1" && q.mission !== "S2")
      throw bad("mission must be S1 or S2", "/mission");
    const limit = parseLimit(q.limit);
    const after = decodeCursor(q.cursor) ?? "";
    const rows = await sql`
      SELECT s.id, s.mission, s.platform, s.product_id, s.acquired_at, s.orbit_direction, ST_AsGeoJSON(s.footprint) AS footprint, s.source_id, s.status, s.illustrative,
        (SELECT detections FROM detection_runs dr WHERE dr.scene_id = s.id AND dr.status = 'done' AND dr.detector NOT LIKE 'illustrative%' ORDER BY dr.id DESC LIMIT 1) AS detection_count FROM scenes s
      WHERE s.id > ${after} AND s.deleted_at IS NULL
        AND (${q.mission ?? null}::text IS NULL OR s.mission = ${q.mission ?? null})
        AND (${from}::timestamptz IS NULL OR s.acquired_at >= ${from}) AND (${to}::timestamptz IS NULL OR s.acquired_at < ${to})
        AND (${bbox === null} OR s.footprint && ST_MakeEnvelope(${bbox?.[0] ?? 0}, ${bbox?.[1] ?? 0}, ${bbox?.[2] ?? 0}, ${bbox?.[3] ?? 0}, 4326))
      ORDER BY s.id LIMIT ${limit + 1}`;
    const page = rows.slice(0, limit);
    return c.json({
      data: page.map(sceneJson),
      next_cursor: rows.length > limit ? encodeCursor(page[page.length - 1].id) : null,
    });
  });

  app.get("/v1/scenes/:id", async (c) => {
    const id = c.req.param("id");
    if (!SCENE_ID.test(id)) throw bad("invalid scene id", "/sceneId");
    const [r] =
      await sql`SELECT s.id, s.mission, s.platform, s.product_id, s.acquired_at, s.orbit_direction, ST_AsGeoJSON(s.footprint) AS footprint, s.source_id, s.status, s.illustrative,
        (SELECT detections FROM detection_runs dr WHERE dr.scene_id = s.id AND dr.status = 'done' AND dr.detector NOT LIKE 'illustrative%' ORDER BY dr.id DESC LIMIT 1) AS detection_count FROM scenes s WHERE s.id = ${id} AND s.deleted_at IS NULL`;
    if (!r) throw notFound(`scene ${id}`);
    return c.json(sceneJson(r));
  });

  app.get("/v1/scenes/:id/detections", async (c) => {
    const id = c.req.param("id");
    if (!SCENE_ID.test(id)) throw bad("invalid scene id", "/sceneId");
    const classes = (c.req.query("class") ?? "").split(",").filter(Boolean);
    for (const k of classes) if (!CLASSES.has(k)) throw bad(`unknown class ${k}`, "/class");
    const bbox = parseBbox(c.req.query("bbox"));
    const masked = isMasked(c.get("principal"));
    const [scene] = await sql`SELECT acquired_at FROM scenes WHERE id = ${id}`;
    if (!scene) throw notFound(`scene ${id}`);
    const rows = await sql`
      WITH run AS (SELECT id FROM match_runs WHERE scene_id = ${id} AND status = 'done' ORDER BY id DESC LIMIT 1)
      SELECT m.class, m.undetermined_reason, m.detection_id, m.mmsi, m.radar_length_m, m.ais_length_m, m.distance_m, m.azimuth_shift_m,
             m.interp_method, m.uncertainty_m, m.illustrative, d.lon AS dlon, d.lat AS dlat, d.confidence, d.cfar_agrees,
             m.apparent_lon, m.apparent_lat, i.vessel_id,
             EXISTS (SELECT 1 FROM sanctions_vessels sv WHERE sv.imo = i.imo OR sv.mmsi = i.mmsi) AS listed
      FROM matches m JOIN run ON run.id = m.run_id
      LEFT JOIN detections d ON d.id = m.detection_id
      LEFT JOIN LATERAL (SELECT vessel_id, imo, mmsi FROM vessel_identities vi WHERE vi.mmsi = m.mmsi::text ORDER BY valid_from DESC LIMIT 1) i ON true
      WHERE (${classes.length === 0} OR m.class = ANY(${classes}::text[]))`;
    const features = rows
      .map((r: Record<string, unknown>) => {
        // Radar targets are placed where the radar saw them; AIS-only cases at the corrected AIS position.
        const lon = (r.dlon ?? r.apparent_lon) as number | null;
        const lat = (r.dlat ?? r.apparent_lat) as number | null;
        if (lon === null || lat === null) return null;
        if (bbox && !(lon >= bbox[0] && lon <= bbox[2] && lat >= bbox[1] && lat <= bbox[3]))
          return null;
        const n = (v: unknown) =>
          v === null || v === undefined ? null : Math.round(Number(v) * 10) / 10;
        return {
          type: "Feature",
          geometry: point(lon, lat),
          properties: {
            class: r.class,
            detection_id: r.detection_id ?? null,
            vessel_id: r.vessel_id ?? null,
            mmsi:
              r.mmsi === null || (masked && !r.listed && !r.illustrative) ? null : String(r.mmsi),
            radar_length_m: n(r.radar_length_m),
            ais_length_m: n(r.ais_length_m),
            heading_deg: null, // SAR axis is 180° ambiguous (SPEC §5.1)
            detector_confidence: r.confidence ?? null,
            cfar_agrees: r.cfar_agrees ?? null,
            distance_m: n(r.distance_m),
            azimuth_shift_m: n(r.azimuth_shift_m),
            interp_method: r.interp_method ?? null,
            uncertainty_m: n(r.uncertainty_m),
            undetermined_reason: r.undetermined_reason ?? null,
            illustrative: Boolean(r.illustrative),
          },
        };
      })
      .filter(Boolean);
    c.header("Content-Type", "application/geo+json");
    return c.body(
      JSON.stringify({
        type: "FeatureCollection",
        scene_id: id,
        acquired_at: new Date(scene.acquired_at).toISOString(),
        features,
      }),
    );
  });

  app.get("/v1/interference/cells", async (c) => {
    const bbox = parseBbox(c.req.query("bbox"), true) as [number, number, number, number];
    const from = parseTime(c.req.query("from"), "from", true) as Date;
    const to = parseTime(c.req.query("to"), "to", true) as Date;
    if (to <= from) throw bad("to must be after from", "/to");
    if (to.getTime() - from.getTime() > MAX_CELL_WINDOW_MS)
      throw bad("cell queries are limited to 48 hours", "/to");
    // Illustrative cells (demo scenario) only on explicit request; they are labelled per feature.
    const includeIllustrative = c.req.query("include_illustrative") === "true";
    const states = (c.req.query("state") ?? "").split(",").filter(Boolean);
    for (const s of states) if (!STATES.has(s)) throw bad(`unknown state ${s}`, "/state");
    const rows = await sql`
      WITH ver AS (SELECT max(ruleset_version) AS v FROM interference_cells WHERE ruleset_version <> 'illustrative' AND window_start >= ${new Date(from.getTime() - 3_600_000)} AND window_start < ${to})
      SELECT h3_r5::text AS h3, window_start, state, aircraft_n, degraded_n, ratio, ST_AsGeoJSON(geom) AS g, c.ruleset_version = 'illustrative' AS illustrative
      FROM interference_cells c, ver
      WHERE (c.ruleset_version = ver.v OR (c.ruleset_version = 'illustrative' AND ${includeIllustrative}))
        AND c.window_start >= ${new Date(from.getTime() - 3_600_000)} AND c.window_start < ${to}
        AND c.geom && ST_MakeEnvelope(${bbox[0]}, ${bbox[1]}, ${bbox[2]}, ${bbox[3]}, 4326)
        AND (${states.length === 0} OR c.state = ANY(${states}::text[]))
      ORDER BY window_start, h3 LIMIT ${MAX_CELLS + 1}`;
    if (rows.length > MAX_CELLS)
      throw bad(`more than ${MAX_CELLS} cells; narrow bbox, time or state`, "/bbox");
    const [src] = await sql`SELECT attribution FROM sources WHERE id = 'src_adsblol'`;
    c.header("Content-Type", "application/geo+json");
    return c.body(
      JSON.stringify({
        type: "FeatureCollection",
        resolution: 5,
        window: "PT1H",
        attribution: [
          src?.attribution ?? "adsb.lol",
          "Aircraft at altitude detect interference farther away than ships at sea level: cell extent overstates surface-level interference.",
        ],
        features: rows.map(
          (r: {
            h3: string;
            window_start: Date;
            state: string;
            aircraft_n: number;
            degraded_n: number;
            ratio: number | null;
            illustrative: boolean;
            g: string;
          }) => ({
            type: "Feature",
            id: r.h3,
            geometry: JSON.parse(r.g),
            properties: {
              window_start: new Date(r.window_start).toISOString(),
              state: r.state,
              aircraft_n: r.aircraft_n,
              degraded_n: r.degraded_n,
              ratio: r.ratio,
              illustrative: r.illustrative,
            },
          }),
        ),
      }),
    );
  });

  app.get("/v1/interference/cells/:h3/stats", async (c) => {
    const h3 = c.req.param("h3");
    if (!/^[0-9a-f]{15}$/.test(h3)) throw bad("invalid H3 index", "/h3");
    const from = parseTime(c.req.query("from"), "from", true) as Date;
    const to = parseTime(c.req.query("to"), "to", true) as Date;
    if (to <= from) throw bad("to must be after from", "/to");
    const [r] = await sql`
      WITH ver AS (SELECT max(ruleset_version) AS v FROM interference_cells WHERE h3_r5 = ${h3}::h3index AND ruleset_version <> 'illustrative'),
      days AS (
        SELECT date_trunc('day', window_start) AS day, bool_or(state <> 'unknown') AS observed, bool_or(state = 'jammed') AS jammed
        FROM interference_cells, ver WHERE h3_r5 = ${h3}::h3index AND ruleset_version = ver.v AND window_start >= ${from} AND window_start < ${to}
        GROUP BY 1)
      SELECT count(*) FILTER (WHERE observed)::int AS observed, count(*) FILTER (WHERE jammed)::int AS jammed,
             count(*) FILTER (WHERE NOT observed)::int AS unknown FROM days`;
    return c.json({
      h3,
      from: from.toISOString(),
      to: to.toISOString(),
      days_observed: r.observed,
      days_jammed: r.jammed,
      days_unknown: r.unknown,
      jammed_share: r.observed > 0 ? r.jammed / r.observed : null,
    });
  });

  return app;
}
