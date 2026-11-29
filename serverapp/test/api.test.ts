/**
 * Contract tests: every response is validated against the schema openapi.yaml declares for that
 * operation + status. Integration tests: need DATABASE_URL and the demo data (skipped otherwise).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { createApp } from "../src/api/app";
import { closeDb, db } from "../src/lib/db";

const HAS_DB = Boolean(process.env.DATABASE_URL);
// biome-ignore lint/suspicious/noExplicitAny: the OpenAPI document is untyped JSON
type OasDoc = Record<string, any>;
const doc = Bun.YAML.parse(
  await Bun.file(new URL("../openapi.yaml", import.meta.url)).text(),
) as OasDoc;
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema(doc, "oas");

const esc = (s: string) => s.replace(/~/g, "~0").replace(/\//g, "~1");
/** Validate a response against the contract for (path template, method, status). */
function expectContract(pathTemplate: string, method: string, res: Response, body: unknown) {
  const op = doc.paths[pathTemplate]?.[method.toLowerCase()];
  if (!op) throw new Error(`no operation ${method} ${pathTemplate} in the contract`);
  let resp = op.responses[String(res.status)];
  if (!resp)
    throw new Error(
      `${method} ${pathTemplate}: status ${res.status} is not in the contract (${Object.keys(op.responses).join(", ")})`,
    );
  let base = `oas#/paths/${esc(pathTemplate)}/${method.toLowerCase()}/responses/${res.status}`;
  if (resp.$ref) {
    base = `oas${resp.$ref}`;
    resp = doc.components.responses[resp.$ref.split("/").pop()];
  }
  const ct = (res.headers.get("content-type") ?? "").split(";")[0] as string;
  if (!resp.content) return;
  const media = resp.content[ct] ? ct : Object.keys(resp.content)[0];
  expect(resp.content[ct] ? ct : `undeclared content type ${ct}`).toBe(media as string);
  const validate = ajv.compile({ $ref: `${base}/content/${esc(media as string)}/schema` });
  if (!validate(body))
    throw new Error(
      `${method} ${pathTemplate} ${res.status} violates the contract:\n${JSON.stringify(validate.errors?.slice(0, 5), null, 1)}`,
    );
}

describe.skipIf(!HAS_DB)("API contract", () => {
  const sql = HAS_DB ? db() : (null as never);
  const app = HAS_DB
    ? createApp({ sql, mode: "offline", contractVersion: doc.info.version })
    : (null as never);
  let key = "";
  let readOnly = "";
  const keyIds: string[] = [];
  const call = async (path: string, init: RequestInit & { as?: string } = {}) => {
    const headers = new Headers(init.headers);
    const k = init.as ?? key;
    if (k) headers.set("authorization", `Bearer ${k}`);
    const res = await app.request(path, { ...init, headers });
    const text = await res.text();
    return { res, body: text ? JSON.parse(text) : null };
  };
  const mkKey = async (scopes: string[]) => {
    const id = randomBytes(6).toString("hex").slice(0, 12);
    const secret = randomBytes(32).toString("base64url");
    await sql`INSERT INTO api_keys (id, org_id, env, name, secret_hash, scopes) VALUES (${id}, 'org_demo', 'test', 'contract-test', ${await Bun.password.hash(secret, "argon2id")}, ${scopes}::text[])`;
    keyIds.push(id);
    return `cg_test_${id}_${secret}`;
  };

  beforeAll(async () => {
    key = await mkKey(["read", "assess", "watch", "internal"]);
    readOnly = await mkKey(["read"]);
  });
  afterAll(async () => {
    await sql`UPDATE api_keys SET revoked_at = now() WHERE id = ANY(${keyIds}::text[])`;
    await closeDb();
  });

  test("public status and sources", async () => {
    const s = await call("/v1/status", { as: "" });
    expect(s.res.status).toBe(200);
    expectContract("/v1/status", "GET", s.res, s.body);
    expect(s.body.api_version).toBe(doc.info.version);
    const src = await call("/v1/sources", { as: "" });
    expectContract("/v1/sources", "GET", src.res, src.body);
    expect(src.body.data.map((x: { id: string }) => x.id)).toContain("src_eu_vessels");
  });

  test("auth: no key → 401 problem; bad key → 401; read-only key cannot assess → 403", async () => {
    const a = await call("/v1/vessels", { as: "" });
    expect(a.res.status).toBe(401);
    expect(a.res.headers.get("content-type")).toContain("application/problem+json");
    expectContract("/v1/vessels", "GET", a.res, a.body);
    const b = await call("/v1/vessels", {
      as: "cg_test_aaaaaaaaaaaa_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
    });
    expect(b.res.status).toBe(401);
    const c = await call("/v1/assessments", {
      method: "POST",
      as: readOnly,
      body: "{}",
      headers: { "content-type": "application/json" },
    });
    expect(c.res.status).toBe(403);
  });

  test("a revoked key stops working immediately (even while its verification is cached)", async () => {
    const k = await mkKey(["read"]);
    expect((await call("/v1/me", { as: k })).res.status).toBe(200); // now cached
    await sql`UPDATE api_keys SET revoked_at = now() WHERE id = ${keyIds[keyIds.length - 1]}`;
    expect((await call("/v1/me", { as: k })).res.status).toBe(401);
  });

  test("vessel search by IMO, detail with EU/UK sanctions hits, pagination", async () => {
    const s = await call("/v1/vessels?imo=9308950");
    expect(s.res.status).toBe(200);
    expectContract("/v1/vessels", "GET", s.res, s.body);
    expect(s.body.data).toHaveLength(1);
    const v = s.body.data[0];
    expect(v.current_identity.name).toBe("GELIOS");
    expect(v.sanctioned).toBe(true);
    const det = await call(`/v1/vessels/${v.id}`);
    expectContract("/v1/vessels/{vesselId}", "GET", det.res, det.body);
    expect(det.body.sanctions.map((h: { list_id: string }) => h.list_id).sort()).toEqual([
      "eu_vessels",
      "uk",
    ]);
    const p1 = await call("/v1/vessels?limit=2");
    expectContract("/v1/vessels", "GET", p1.res, p1.body);
    const p2 = await call(`/v1/vessels?limit=2&cursor=${p1.body.next_cursor}`);
    expect(p2.body.data[0].id > p1.body.data[1].id).toBe(true);
    const bad = await call("/v1/vessels?imo=12");
    expect(bad.res.status).toBe(400);
    expectContract("/v1/vessels", "GET", bad.res, bad.body);
  });

  test("track: internal scope gets positions; others get redacted segments (DMA licence)", async () => {
    const s = await call("/v1/vessels?imo=9308950");
    const id = s.body.data[0].id;
    const q = `/v1/vessels/${id}/track?from=2026-11-26T16:00:00Z&to=2026-11-26T17:00:00Z&simplify_m=200`;
    const internal = await call(q);
    expect(internal.res.status).toBe(200);
    expectContract("/v1/vessels/{vesselId}/track", "GET", internal.res, internal.body);
    expect(internal.body.features.length).toBeGreaterThan(10);
    const ext = await call(q, { as: readOnly });
    expectContract("/v1/vessels/{vesselId}/track", "GET", ext.res, ext.body);
    expect(ext.body.features).toHaveLength(0);
    expect(ext.body.redacted_segments[0].source_id).toBe("src_dma");
  });

  test("scenes, detections layer and interference cells", async () => {
    const sc = await call("/v1/scenes");
    expectContract("/v1/scenes", "GET", sc.res, sc.body);
    const scene = sc.body.data[0];
    expect(scene.detection_count).toBe(31);
    const one = await call(`/v1/scenes/${scene.id}`);
    expectContract("/v1/scenes/{sceneId}", "GET", one.res, one.body);
    const det = await call(`/v1/scenes/${scene.id}/detections`);
    expectContract("/v1/scenes/{sceneId}/detections", "GET", det.res, det.body);
    const classes = det.body.features.map(
      (f: { properties: { class: string } }) => f.properties.class,
    );
    expect(classes.filter((c: string) => c === "matched")).toHaveLength(21);
    const cells = await call(
      "/v1/interference/cells?bbox=14.7,54.3,19.5,56.2&from=2026-11-26T16:00:00Z&to=2026-11-26T17:00:00Z&state=jammed,degraded",
    );
    expect(cells.res.status).toBe(200);
    expectContract("/v1/interference/cells", "GET", cells.res, cells.body);
    const tooLong = await call(
      "/v1/interference/cells?bbox=14,54,16,56&from=2026-11-20T00:00:00Z&to=2026-11-26T00:00:00Z",
    );
    expect(tooLong.res.status).toBe(400);
  });

  test("assessments: create (reused on identical manifest), get with ETag, list, replay with diff", async () => {
    const s = await call("/v1/vessels?imo=9308950");
    const body = JSON.stringify({
      vessel_id: s.body.data[0].id,
      from: "2026-11-26T12:00:00Z",
      to: "2026-11-26T19:00:00Z",
    });
    const a = await call("/v1/assessments", {
      method: "POST",
      body,
      headers: { "content-type": "application/json", "idempotency-key": "t1" },
    });
    expect(a.res.status).toBe(200);
    expectContract("/v1/assessments", "POST", a.res, a.body);
    expect(a.body.verdict.class).toBe("CLEAN");
    expect(a.body.verdict.compliance_flag_ids.length).toBeGreaterThanOrEqual(3);
    const again = await call("/v1/assessments", {
      method: "POST",
      body,
      headers: { "content-type": "application/json" },
    });
    expect(again.body.id).toBe(a.body.id); // identical manifest → same assessment
    const g = await call(`/v1/assessments/${a.body.id}`);
    expectContract("/v1/assessments/{assessmentId}", "GET", g.res, g.body);
    const etag = g.res.headers.get("etag") ?? "";
    const g304 = await call(`/v1/assessments/${a.body.id}`, { headers: { "if-none-match": etag } });
    expect(g304.res.status).toBe(304);
    const list = await call("/v1/assessments?limit=5");
    expectContract("/v1/assessments", "GET", list.res, list.body);
    const r = await call(`/v1/assessments/${a.body.id}/replay`, { method: "POST" });
    expect(r.res.status).toBe(202);
    expectContract("/v1/assessments/{assessmentId}/replay", "POST", r.res, r.body);
    expect(r.body.replays).toBe(a.body.id);
    expect(r.body.replay_diff.verdict_changed).toBe(false);
    const badWindow = await call("/v1/assessments", {
      method: "POST",
      body: JSON.stringify({
        vessel_id: s.body.data[0].id,
        from: "2026-11-26T12:00:00Z",
        to: "2026-11-26T12:10:00Z",
      }),
      headers: { "content-type": "application/json" },
    });
    expect(badWindow.res.status).toBe(422);
    expectContract("/v1/assessments", "POST", badWindow.res, badWindow.body);
  }, 60_000);

  test("watchlists and the event feed", async () => {
    const w = await call("/v1/watchlists", {
      method: "POST",
      body: JSON.stringify({ name: "Contract test" }),
      headers: { "content-type": "application/json" },
    });
    expect(w.res.status).toBe(201);
    expectContract("/v1/watchlists", "POST", w.res, w.body);
    const s = await call("/v1/vessels?imo=9308950");
    const put = await call(`/v1/watchlists/${w.body.id}/vessels/${s.body.data[0].id}`, {
      method: "PUT",
    });
    expect(put.res.status).toBe(204);
    const g = await call(`/v1/watchlists/${w.body.id}`);
    expectContract("/v1/watchlists/{watchlistId}", "GET", g.res, g.body);
    expect(g.body.vessels[0].latest_verdict).toBe("CLEAN");
    expect((await call(`/v1/watchlists/${w.body.id}`, { method: "DELETE" })).res.status).toBe(204);
    const ev = await call("/v1/events?type=assessment.completed&limit=5");
    expectContract("/v1/events", "GET", ev.res, ev.body);
  });

  test("not-yet-built operations answer 501 problem documents, unknown paths 404", async () => {
    const r = await call("/v1/anomalies");
    expect(r.res.status).toBe(501);
    expect(r.body.type).toBe("/problems/not-implemented");
    expect((await call("/v1/nope")).res.status).toBe(404);
  });
});
