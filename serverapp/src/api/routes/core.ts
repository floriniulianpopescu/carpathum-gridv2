/** Health, status, sources, principal and the event feed. */
import { Hono } from "hono";
import { POLICY_VERSION } from "../../policy/v1";
import { RULESET_VERSION } from "../../rules/ruleset";
import { WORDING_VERSION } from "../../wording/en";
import type { AppEnv, Deps } from "../env";
import { bad, parseLimit } from "../problem";

const STALE_MS = 60 * 60_000;
const EVENT_TYPES = new Set([
  "assessment.completed",
  "watch.status_changed",
  "vessel.sanctions_listed",
  "interference.zone_changed",
]);

export function coreRoutes(d: Deps) {
  const app = new Hono<AppEnv>();
  const { sql } = d;

  app.get("/healthz", (c) => c.text("ok"));
  app.get("/readyz", async (c) => {
    const [m] = await sql`SELECT count(*)::int AS n FROM schema_migrations`;
    return m?.n > 0 ? c.text("ok") : c.text("migrations missing", 503);
  });

  app.get("/v1/status", async (c) => {
    const rows = await sql`
      SELECT s.id, s.kind,
        CASE s.kind
          WHEN 'ais' THEN (SELECT max(time) FROM ais_positions p WHERE p.source_id = s.id)
          WHEN 'aircraft' THEN (SELECT max(time) FROM interference_obs o WHERE o.source_id = s.id)
          WHEN 'imagery' THEN (SELECT max(acquired_at) FROM scenes sc WHERE sc.source_id = s.id)
          WHEN 'sanctions' THEN (SELECT max(fetched_at) FROM sanctions_list_versions v WHERE v.source_id = s.id)
        END AS last_data_at
      FROM sources s ORDER BY s.id`;
    const gaps =
      await sql`SELECT source_id, gap_from, gap_to, reason FROM coverage_gaps WHERE gap_to IS NULL`;
    const head = Bun.spawnSync(["git", "rev-parse", "HEAD"]).stdout.toString().trim() || "unknown";
    return c.json({
      api_version: d.contractVersion,
      mode: d.mode,
      versions: {
        ruleset: RULESET_VERSION,
        policy: POLICY_VERSION,
        wording: WORDING_VERSION,
        code_git_sha: head,
      },
      sources: rows.map((r: { id: string; last_data_at: Date | null }) => {
        const last = r.last_data_at ? new Date(r.last_data_at) : null;
        // Honest freshness: no data → disabled; old data → stale (the demo replays historical data).
        const state = !last ? "disabled" : Date.now() - last.getTime() > STALE_MS ? "stale" : "ok";
        return {
          source_id: r.id,
          state,
          last_data_at: last ? last.toISOString() : null,
          open_gaps: gaps
            .filter((g: { source_id: string }) => g.source_id === r.id)
            .map((g: { source_id: string; gap_from: Date; reason: string }) => ({
              source_id: g.source_id,
              from: new Date(g.gap_from).toISOString(),
              to: null,
              reason: g.reason,
            })),
        };
      }),
    });
  });

  app.get("/v1/sources", async (c) => {
    const rows =
      await sql`SELECT id, name, kind, licence, commercial_use, raw_redistribution, demo_only, attribution, url FROM sources ORDER BY id`;
    return c.json({
      data: rows.map((r: Record<string, unknown>) => ({ ...r, url: r.url ?? undefined })),
    });
  });

  app.get("/v1/me", (c) => {
    const p = c.get("principal");
    return c.json({
      kind: p.kind,
      user_id: p.userId ?? null,
      org_id: p.orgId,
      roles: p.roles,
      scopes: p.scopes,
    });
  });

  app.get("/v1/events", async (c) => {
    const p = c.get("principal");
    const after = c.req.query("after") ?? "";
    const types = (c.req.query("type") ?? "").split(",").filter(Boolean);
    for (const t of types) if (!EVENT_TYPES.has(t)) throw bad(`unknown event type ${t}`, "/type");
    const limit = parseLimit(c.req.query("limit"), 100, 500);
    const rows = await sql`
      SELECT id, type, data, created_at FROM events
      WHERE org_id = ${p.orgId} AND id > ${after} AND (${types.length === 0} OR type = ANY(${types}::text[]))
      ORDER BY id LIMIT ${limit}`;
    return c.json({
      data: rows.map((r: { id: string; type: string; data: unknown; created_at: Date }) => ({
        id: r.id,
        type: r.type,
        data: r.data,
        created_at: new Date(r.created_at).toISOString(),
      })),
    });
  });

  return app;
}
