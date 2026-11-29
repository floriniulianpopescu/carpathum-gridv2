/**
 * Assessments (SPEC §8, Q9). Hackathon: computed synchronously, so POST answers 200 with a done
 * assessment (reused when the manifest hash matches). Contract-compatible: status is 'done'.
 */
import { Hono } from "hono";
import { AssessmentInputError, createAssessment } from "../../assess/run";
import { newId } from "../../lib/ids";
import { requireScope } from "../auth";
import type { AppEnv, Deps } from "../env";
import { assessment, assessmentSummary } from "../present";
import { ApiProblem, bad, decodeCursor, encodeCursor, notFound, parseLimit } from "../problem";

const ASM_ID = /^asm_[0-9A-HJKMNP-TV-Z]{26}$/;
const VESSEL_ID = /^vsl_[0-9A-HJKMNP-TV-Z]{26}$/;
const VERDICTS = new Set([
  "CLEAN",
  "INTERFERENCE_VICTIM_JAMMING",
  "INTERFERENCE_VICTIM_SPOOFING",
  "SELF_SPOOFING_SUSPECTED",
  "DARK_ACTIVITY_SUSPECTED",
  "INSUFFICIENT_EVIDENCE",
]);
const IDEMPOTENCY_MS = 24 * 3_600_000;

export function assessmentRoutes(d: Deps) {
  const app = new Hono<AppEnv>();
  const { sql } = d;
  const idem = new Map<string, { id: string; until: number }>();

  async function load(id: string, orgId: string) {
    const [a] = await sql`SELECT * FROM assessments WHERE id = ${id} AND org_id = ${orgId}`;
    if (!a) return null;
    const ev = await sql`
      SELECT id, rule_id, rule_version, title, polarity, strength, compliance, time_from, time_to, ST_X(geometry) AS lon, ST_Y(geometry) AS lat,
             text, params, innocent_explanations, neighbour_test, sources, scene_id, detection_ids, illustrative
      FROM evidence_items WHERE assessment_id = ${id} ORDER BY ordinal`;
    const out = assessment(a, ev) as ReturnType<typeof assessment> & { replay_diff: unknown };
    if (a.replays) {
      // Diff against the replayed assessment, computed on read (done assessments are immutable).
      const [orig] = await sql`SELECT verdict FROM assessments WHERE id = ${a.replays}`;
      const key = (r: { rule_id: string; template?: string; time_from?: Date | null }) =>
        `${r.rule_id}|${r.template ?? ""}|${r.time_from ? new Date(r.time_from).toISOString() : ""}`;
      const before =
        await sql`SELECT id, rule_id, template, time_from FROM evidence_items WHERE assessment_id = ${a.replays}`;
      const after =
        await sql`SELECT id, rule_id, template, time_from FROM evidence_items WHERE assessment_id = ${id}`;
      const bk = new Set(before.map(key));
      const ak = new Set(after.map(key));
      out.replay_diff = {
        verdict_changed: orig?.verdict?.class !== a.verdict?.class,
        evidence_added: after
          .filter((r: { rule_id: string }) => !bk.has(key(r)))
          .map((r: { id: string }) => r.id),
        evidence_removed: before
          .filter((r: { rule_id: string }) => !ak.has(key(r)))
          .map((r: { id: string }) => r.id),
      };
    }
    return out;
  }

  async function create(
    orgId: string,
    actor: string,
    vesselId: string,
    from: string,
    to: string,
    replays?: string,
  ) {
    try {
      const { id, reused } = await createAssessment(sql, {
        orgId,
        vesselId,
        from,
        to,
        demo: d.mode === "offline",
        replays,
      });
      if (!reused) {
        const [a] = await sql`SELECT verdict->>'class' AS c FROM assessments WHERE id = ${id}`;
        await sql`INSERT INTO events (id, org_id, type, data) VALUES (${newId("evt")}, ${orgId}, 'assessment.completed', ${{ assessment_id: id, vessel_id: vesselId, verdict_class: a?.c ?? null }}::jsonb)`;
        await sql`INSERT INTO usage_events (org_id, actor, kind, assessment_id) VALUES (${orgId}, ${actor}, 'assessment.created', ${id})`;
      }
      return id;
    } catch (err) {
      if (err instanceof AssessmentInputError)
        throw new ApiProblem(422, "invalid-window", "Invalid assessment window", err.message);
      if (String(err).includes("has no identities")) throw notFound(`vessel ${vesselId}`);
      throw err;
    }
  }

  app.post("/v1/assessments", requireScope("assess"), async (c) => {
    const p = c.get("principal");
    const body = (await c.req.json().catch(() => null)) as {
      vessel_id?: unknown;
      from?: unknown;
      to?: unknown;
    } | null;
    if (!body || typeof body.vessel_id !== "string" || !VESSEL_ID.test(body.vessel_id))
      throw bad("vessel_id is required", "/vessel_id");
    if (typeof body.from !== "string" || typeof body.to !== "string")
      throw bad("from and to are required RFC 3339 timestamps", "/from");
    const key = c.req.header("idempotency-key");
    if (key && key.length > 128) throw bad("Idempotency-Key is limited to 128 characters");
    const ik = key ? `${p.orgId}:${key}` : null;
    const cached = ik ? idem.get(ik) : undefined;
    const id =
      cached && cached.until > Date.now()
        ? cached.id
        : await create(p.orgId, p.keyId ?? "anonymous", body.vessel_id, body.from, body.to);
    if (ik) idem.set(ik, { id, until: Date.now() + IDEMPOTENCY_MS });
    const out = await load(id, p.orgId);
    c.header("Location", `/v1/assessments/${id}`);
    return c.json(out, 200);
  });

  app.get("/v1/assessments", async (c) => {
    const p = c.get("principal");
    const vid = c.req.query("vessel_id");
    const verdict = c.req.query("verdict");
    if (vid && !VESSEL_ID.test(vid)) throw bad("invalid vessel_id", "/vessel_id");
    if (verdict && !VERDICTS.has(verdict)) throw bad("unknown verdict class", "/verdict");
    const limit = parseLimit(c.req.query("limit"));
    const before = decodeCursor(c.req.query("cursor"));
    // Newest first; the cursor is the last id seen (ULIDs sort by creation time).
    const rows = await sql`
      SELECT id, status, vessel_id, window_from, window_to, created_at, completed_at, verdict, illustrative FROM assessments
      WHERE org_id = ${p.orgId} AND (${before}::text IS NULL OR id < ${before})
        AND (${vid ?? null}::text IS NULL OR vessel_id = ${vid ?? null}) AND (${verdict ?? null}::text IS NULL OR verdict->>'class' = ${verdict ?? null})
      ORDER BY id DESC LIMIT ${limit + 1}`;
    const page = rows.slice(0, limit);
    return c.json({
      data: page.map(assessmentSummary),
      next_cursor: rows.length > limit ? encodeCursor(page[page.length - 1].id) : null,
    });
  });

  app.get("/v1/assessments/:id", async (c) => {
    const id = c.req.param("id");
    if (!ASM_ID.test(id)) throw bad("invalid assessment id", "/assessmentId");
    const out = await load(id, c.get("principal").orgId);
    if (!out) throw notFound(`assessment ${id}`);
    // Done assessments are immutable: a strong ETag is the content hash.
    const etag = `"${new Bun.CryptoHasher("sha256").update(JSON.stringify(out)).digest("hex").slice(0, 32)}"`;
    if (c.req.header("if-none-match") === etag) return c.body(null, 304, { ETag: etag });
    c.header("ETag", etag);
    return c.json(out);
  });

  app.post("/v1/assessments/:id/replay", requireScope("assess"), async (c) => {
    const p = c.get("principal");
    const id = c.req.param("id");
    if (!ASM_ID.test(id)) throw bad("invalid assessment id", "/assessmentId");
    const [orig] =
      await sql`SELECT vessel_id, window_from, window_to FROM assessments WHERE id = ${id} AND org_id = ${p.orgId}`;
    if (!orig) throw notFound(`assessment ${id}`);
    const newId_ = await create(
      p.orgId,
      p.keyId ?? "anonymous",
      orig.vessel_id,
      new Date(orig.window_from).toISOString(),
      new Date(orig.window_to).toISOString(),
      id,
    );
    return c.json(await load(newId_, p.orgId), 202);
  });

  return app;
}
