/** Vessels, tracks (licence-enforced) and watchlists. */
import type { SQL } from "bun";
import { Hono } from "hono";
import { distanceM } from "../../geo/geodesy";
import { newId } from "../../lib/ids";
import { requireScope } from "../auth";
import type { AppEnv, Deps } from "../env";
import { identity, isMasked, maskIdentity, point, sanctionsHit } from "../present";
import {
  bad,
  decodeCursor,
  encodeCursor,
  notFound,
  parseBbox,
  parseLimit,
  parseTime,
} from "../problem";

const VESSEL_ID = /^vsl_[0-9A-HJKMNP-TV-Z]{26}$/;
const WL_ID = /^wl_[0-9A-HJKMNP-TV-Z]{26}$/;
const MAX_TRACK_WINDOW_MS = 7 * 86_400_000;

/**
 * `asOf`: when set, `last_position` is the last position strictly before that time (the list
 * endpoint passes its `to`, so a map can show every ship at one moment, e.g. a radar pass).
 */
export async function vesselSummaries(
  sql: SQL,
  ids: string[],
  orgId: string,
  masked: boolean,
  asOf: Date | null = null,
) {
  if (!ids.length) return [];
  const idents = await sql`
    SELECT DISTINCT ON (vessel_id) vessel_id, imo, mmsi, name, callsign, flag, ship_type, length_m, beam_m, valid_from, valid_to, source_id
    FROM vessel_identities WHERE vessel_id = ANY(${ids}::text[]) ORDER BY vessel_id, valid_from DESC`;
  const vessels = await sql`SELECT id, illustrative FROM vessels WHERE id = ANY(${ids}::text[])`;
  const lastPos = await sql`
    SELECT DISTINCT ON (i.vessel_id) i.vessel_id, p.time, p.lon, p.lat
    FROM vessel_identities i JOIN LATERAL (
      SELECT time, lon, lat FROM ais_positions WHERE mmsi = i.mmsi::int
        AND (${asOf}::timestamptz IS NULL OR time < ${asOf})
      ORDER BY time DESC LIMIT 1) p ON true
    WHERE i.vessel_id = ANY(${ids}::text[]) ORDER BY i.vessel_id, p.time DESC`;
  const sanctioned = await sql`
    WITH latest AS (SELECT DISTINCT ON (list_id) id FROM sanctions_list_versions ORDER BY list_id, id DESC)
    SELECT DISTINCT i.vessel_id FROM vessel_identities i
    JOIN sanctions_vessels sv ON (sv.imo = i.imo OR sv.mmsi = i.mmsi) JOIN latest l ON l.id = sv.list_version
    WHERE i.vessel_id = ANY(${ids}::text[])`;
  const verdicts = await sql`
    SELECT DISTINCT ON (vessel_id) vessel_id, verdict->>'class' AS c FROM assessments
    WHERE org_id = ${orgId} AND status = 'done' AND vessel_id = ANY(${ids}::text[]) ORDER BY vessel_id, created_at DESC`;
  const by = <T extends { vessel_id: string }>(rows: T[]) =>
    new Map(rows.map((r) => [r.vessel_id, r]));
  const iMap = by(idents);
  const pMap = by(lastPos);
  const sSet = new Set(sanctioned.map((r: { vessel_id: string }) => r.vessel_id));
  const vMap = by(verdicts);
  const ill = new Map(
    vessels.map((v: { id: string; illustrative: boolean }) => [v.id, v.illustrative]),
  );
  return ids
    .filter((id) => iMap.has(id))
    .map((id) => {
      const p = pMap.get(id) as { time: Date; lon: number; lat: number } | undefined;
      return {
        id,
        current_identity:
          masked && !sSet.has(id) && !ill.get(id)
            ? maskIdentity(identity(iMap.get(id) as Record<string, unknown>), id)
            : identity(iMap.get(id) as Record<string, unknown>),
        sanctioned: sSet.has(id),
        last_position: p
          ? { time: new Date(p.time).toISOString(), geometry: point(p.lon, p.lat) }
          : null,
        latest_verdict: (vMap.get(id) as { c: string } | undefined)?.c ?? null,
        illustrative: Boolean(ill.get(id)),
      };
    });
}

export function vesselRoutes(d: Deps) {
  const app = new Hono<AppEnv>();
  const { sql } = d;

  const summaries = (ids: string[], orgId: string, masked = false, asOf: Date | null = null) =>
    vesselSummaries(sql, ids, orgId, masked, asOf);

  app.get("/v1/vessels", async (c) => {
    const q = c.req.query();
    if (q.imo && !/^\d{7}$/.test(q.imo)) throw bad("imo must be 7 digits", "/imo");
    if (q.mmsi && !/^\d{9}$/.test(q.mmsi)) throw bad("mmsi must be 9 digits", "/mmsi");
    if (q.q !== undefined && q.q.length < 2) throw bad("q needs at least 2 characters", "/q");
    const bbox = parseBbox(q.bbox);
    const from = parseTime(q.from, "from");
    const to = parseTime(q.to, "to");
    const limit = parseLimit(q.limit);
    const after = decodeCursor(q.cursor) ?? "";
    const rows = await sql`
      SELECT DISTINCT v.id FROM vessels v JOIN vessel_identities i ON i.vessel_id = v.id
      WHERE v.id > ${after}
        AND (${q.imo ?? null}::text IS NULL OR i.imo = ${q.imo ?? null})
        AND (${q.mmsi ?? null}::text IS NULL OR i.mmsi = ${q.mmsi ?? null})
        AND (${q.q ?? null}::text IS NULL OR lower(i.name) LIKE lower(${q.q ?? ""}) || '%')
        -- Masked callers may not look up unlisted vessels by identifier: the match itself would
        -- reveal who hides behind a pseudonym.
        AND (NOT ${isMasked(c.get("principal")) && Boolean(q.imo || q.mmsi || q.q)} OR v.illustrative OR EXISTS (
          SELECT 1 FROM sanctions_vessels sv WHERE sv.imo = i.imo OR sv.mmsi = i.mmsi))
        AND (${bbox === null} OR EXISTS (
          SELECT 1 FROM ais_positions p WHERE p.mmsi = i.mmsi::int
            AND p.geom && ST_MakeEnvelope(${bbox?.[0] ?? 0}, ${bbox?.[1] ?? 0}, ${bbox?.[2] ?? 0}, ${bbox?.[3] ?? 0}, 4326)
            AND (${from}::timestamptz IS NULL OR p.time >= ${from}) AND (${to}::timestamptz IS NULL OR p.time < ${to})))
      ORDER BY v.id LIMIT ${limit + 1}`;
    const ids = rows.slice(0, limit).map((r: { id: string }) => r.id);
    return c.json({
      data: await summaries(ids, c.get("principal").orgId, isMasked(c.get("principal")), to),
      next_cursor: rows.length > limit ? encodeCursor(ids[ids.length - 1] as string) : null,
    });
  });

  app.get("/v1/vessels/:id", async (c) => {
    const id = c.req.param("id");
    if (!VESSEL_ID.test(id)) throw bad("invalid vessel id", "/vesselId");
    const masked = isMasked(c.get("principal"));
    const [s] = await summaries([id], c.get("principal").orgId, masked);
    if (!s) throw notFound(`vessel ${id}`);
    const identities =
      await sql`SELECT imo, mmsi, name, callsign, flag, ship_type, length_m, beam_m, valid_from, valid_to, source_id FROM vessel_identities WHERE vessel_id = ${id} ORDER BY valid_from`;
    const hits = await sql`
      WITH latest AS (SELECT DISTINCT ON (list_id) id, list_id, version FROM sanctions_list_versions ORDER BY list_id, id DESC)
      SELECT DISTINCT ON (l.list_id, sv.entry_ref) l.list_id, l.version, sv.entry_ref, sv.name, sv.listed_on,
             CASE WHEN sv.imo = i.imo THEN 'imo' ELSE 'mmsi' END AS matched_on
      FROM vessel_identities i JOIN sanctions_vessels sv ON (sv.imo = i.imo OR sv.mmsi = i.mmsi) JOIN latest l ON l.id = sv.list_version
      WHERE i.vessel_id = ${id} ORDER BY l.list_id, sv.entry_ref`;
    return c.json({
      ...s,
      identities: identities.map((r: Record<string, unknown>) =>
        masked && !s.sanctioned && !s.illustrative ? maskIdentity(identity(r), id) : identity(r),
      ),
      sanctions: hits.map(sanctionsHit),
      identity_limitations: [
        "Ownership and insurer registry not connected; rules R11 (registry part), R14 and R15 not evaluated.",
        "Hulls are one-per-MMSI for now; identity merging across MMSI/IMO changes is on the roadmap.",
      ],
    });
  });

  app.get("/v1/vessels/:id/track", async (c) => {
    const id = c.req.param("id");
    if (!VESSEL_ID.test(id)) throw bad("invalid vessel id", "/vesselId");
    const from = parseTime(c.req.query("from"), "from", true) as Date;
    const to = parseTime(c.req.query("to"), "to", true) as Date;
    if (to <= from) throw bad("to must be after from", "/to");
    if (to.getTime() - from.getTime() > MAX_TRACK_WINDOW_MS)
      throw bad("track window is limited to 7 days", "/to");
    const simplify =
      c.req.query("simplify_m") === undefined ? 0 : Number(c.req.query("simplify_m"));
    if (!Number.isInteger(simplify) || simplify < 0 || simplify > 5000)
      throw bad("simplify_m must be 0..5000", "/simplify_m");
    const [ident] =
      await sql`SELECT mmsi FROM vessel_identities WHERE vessel_id = ${id} ORDER BY valid_from DESC LIMIT 1`;
    if (!ident) throw notFound(`vessel ${id}`);
    const p = c.get("principal");
    const internal = p.scopes.includes("internal");
    const demo = d.mode === "offline" || p.scopes.includes("demo_sources");
    const rows = await sql`
      SELECT p.time, p.lon, p.lat, p.sog_kn, p.cog_deg, p.heading_deg, p.source_id, s.raw_redistribution, s.demo_only, s.attribution
      FROM ais_positions p JOIN sources s ON s.id = p.source_id
      WHERE p.mmsi = ${Number(ident.mmsi)} AND p.time >= ${from} AND p.time < ${to} ORDER BY p.time`;
    const features: unknown[] = [];
    const redacted = new Map<
      string,
      { source_id: string; from: string; to: string; position_count: number }
    >();
    const attribution = new Set<string>();
    let last: { lon: number; lat: number } | null = null;
    for (const r of rows) {
      if (r.demo_only && !demo) continue; // demo-only sources never leave demo mode (Q26)
      if (!r.raw_redistribution && !internal) {
        // Licence: raw positions from this source are not redistributed; summarise instead.
        const k = r.source_id as string;
        const seg = redacted.get(k) ?? {
          source_id: k,
          from: new Date(r.time).toISOString(),
          to: new Date(r.time).toISOString(),
          position_count: 0,
        };
        seg.to = new Date(r.time).toISOString();
        seg.position_count++;
        redacted.set(k, seg);
        continue;
      }
      if (simplify > 0 && last && distanceM(last, r) < simplify) continue;
      last = { lon: r.lon, lat: r.lat };
      attribution.add(r.attribution);
      features.push({
        type: "Feature",
        geometry: point(r.lon, r.lat),
        properties: {
          time: new Date(r.time).toISOString(),
          sog_kn: r.sog_kn,
          cog_deg: r.cog_deg,
          heading_deg: r.heading_deg,
          source_id: r.source_id,
        },
      });
    }
    c.header("Content-Type", "application/geo+json");
    return c.body(
      JSON.stringify({
        type: "FeatureCollection",
        features,
        redacted_segments: [...redacted.values()],
        attribution: [...attribution],
      }),
    );
  });

  // ── Watchlists ──────────────────────────────────────────────────────────────
  app.get("/v1/watchlists", async (c) => {
    const rows =
      await sql`SELECT id, name, created_at FROM watchlists WHERE org_id = ${c.get("principal").orgId} AND deleted_at IS NULL ORDER BY created_at`;
    return c.json({
      data: rows.map((r: { id: string; name: string; created_at: Date }) => ({
        id: r.id,
        name: r.name,
        created_at: new Date(r.created_at).toISOString(),
      })),
    });
  });

  app.post("/v1/watchlists", requireScope("watch"), async (c) => {
    const body = (await c.req.json().catch(() => null)) as { name?: unknown } | null;
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 120) throw bad("name is required (1–120 characters)", "/name");
    const id = newId("wl");
    const [r] =
      await sql`INSERT INTO watchlists (id, org_id, name) VALUES (${id}, ${c.get("principal").orgId}, ${name}) RETURNING created_at`;
    return c.json({ id, name, created_at: new Date(r.created_at).toISOString(), vessels: [] }, 201);
  });

  async function ownWatchlist(id: string, orgId: string) {
    if (!WL_ID.test(id)) throw bad("invalid watchlist id", "/watchlistId");
    const [w] =
      await sql`SELECT id, name, created_at FROM watchlists WHERE id = ${id} AND org_id = ${orgId} AND deleted_at IS NULL`;
    if (!w) throw notFound(`watchlist ${id}`);
    return w;
  }

  app.get("/v1/watchlists/:id", async (c) => {
    const orgId = c.get("principal").orgId;
    const w = await ownWatchlist(c.req.param("id"), orgId);
    const ids = (
      await sql`SELECT vessel_id FROM watchlist_vessels WHERE watchlist_id = ${w.id} ORDER BY added_at`
    ).map((r: { vessel_id: string }) => r.vessel_id);
    return c.json({
      id: w.id,
      name: w.name,
      created_at: new Date(w.created_at).toISOString(),
      vessels: await summaries(ids, orgId, isMasked(c.get("principal"))),
    });
  });

  app.delete("/v1/watchlists/:id", requireScope("watch"), async (c) => {
    const w = await ownWatchlist(c.req.param("id"), c.get("principal").orgId);
    await sql`UPDATE watchlists SET deleted_at = now() WHERE id = ${w.id}`;
    return c.body(null, 204);
  });

  app.put("/v1/watchlists/:id/vessels/:vesselId", requireScope("watch"), async (c) => {
    const w = await ownWatchlist(c.req.param("id"), c.get("principal").orgId);
    const vid = c.req.param("vesselId");
    if (!VESSEL_ID.test(vid)) throw bad("invalid vessel id", "/vesselId");
    const [v] = await sql`SELECT id FROM vessels WHERE id = ${vid}`;
    if (!v) throw notFound(`vessel ${vid}`);
    await sql`INSERT INTO watchlist_vessels (watchlist_id, vessel_id) VALUES (${w.id}, ${vid}) ON CONFLICT DO NOTHING`;
    return c.body(null, 204);
  });

  app.delete("/v1/watchlists/:id/vessels/:vesselId", requireScope("watch"), async (c) => {
    const w = await ownWatchlist(c.req.param("id"), c.get("principal").orgId);
    await sql`DELETE FROM watchlist_vessels WHERE watchlist_id = ${w.id} AND vessel_id = ${c.req.param("vesselId")}`;
    return c.body(null, 204);
  });

  return app;
}
