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

  test("area search with `to`: every last_position is before `to` (map as of one moment)", async () => {
    const to = "2026-11-26T16:36:00Z";
    const r = await call(
      `/v1/vessels?bbox=14.7,54.3,16.5,56.2&from=2026-11-26T11:00:00Z&to=${to}&limit=500`,
    );
    expectContract("/v1/vessels", "GET", r.res, r.body);
    const withPos = r.body.data.filter((v: { last_position: unknown }) => v.last_position);
    expect(withPos.length).toBeGreaterThan(10);
    for (const v of withPos) expect(Date.parse(v.last_position.time)).toBeLessThan(Date.parse(to));
    // Without `to`, at least one of the same vessels has a later position on record.
    const ids = new Set(withPos.map((v: { id: string }) => v.id));
    const all = await call(
      `/v1/vessels?bbox=14.7,54.3,16.5,56.2&from=2026-11-26T11:00:00Z&limit=500`,
    );
    const later = all.body.data.filter(
      (v: { id: string; last_position: { time: string } | null }) =>
        ids.has(v.id) && v.last_position && Date.parse(v.last_position.time) >= Date.parse(to),
    );
    expect(later.length).toBeGreaterThan(0);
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
    const real = det.body.features.filter(
      (f: { properties: { illustrative: boolean } }) => !f.properties.illustrative,
    );
    const classes = real.map((f: { properties: { class: string } }) => f.properties.class);
    expect(classes.filter((c: string) => c === "matched")).toHaveLength(21); // real rows unchanged by demo data
    expect(det.body.features.length - real.length).toBe(2); // two labelled illustrative rows (cases B, C)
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

  test("public demo scenario: contract, labelled illustrative cases, real cases, masking", async () => {
    const d = await call("/v1/demo/scenario", { as: "" });
    expect(d.res.status).toBe(200);
    expectContract("/v1/demo/scenario", "GET", d.res, d.body);
    const verdicts = d.body.cases.map((x: { expected_verdict: string }) => x.expected_verdict);
    expect(verdicts.slice(0, 3)).toEqual([
      "INTERFERENCE_VICTIM_JAMMING",
      "SELF_SPOOFING_SUSPECTED",
      "DARK_ACTIVITY_SUSPECTED",
    ]);
    for (const x of d.body.cases.slice(0, 3)) {
      expect(x.illustrative).toBe(true);
      expect(x.vessel.illustrative).toBe(true);
    }
    const listed = d.body.cases.find(
      (x: { vessel: { sanctioned: boolean } }) => x.vessel.sanctioned,
    );
    expect(listed.vessel.current_identity.name).toBe("GELIOS"); // listed: real identity shown
    const unlisted = d.body.cases.find(
      (x: { illustrative: boolean; vessel: { sanctioned: boolean } }) =>
        !x.illustrative && !x.vessel.sanctioned,
    );
    expect(unlisted.vessel.current_identity.name).toMatch(/^Unlisted vessel [0-9A-Z]{4}$/);
    expect(unlisted.vessel.current_identity.mmsi).toBeNull();
    expect(unlisted.vessel.current_identity.imo).toBeNull();
    // every demo assessment is public, contract-valid and its verdict matches the scenario
    for (const x of d.body.cases) {
      const a = await call(`/v1/demo/assessments/${x.assessment_id}`, { as: "" });
      expectContract("/v1/demo/assessments/{assessmentId}", "GET", a.res, a.body);
      expect(a.body.verdict.class).toBe(x.expected_verdict);
      if (x.illustrative)
        expect(a.body.evidence.every((e: { illustrative: boolean }) => e.illustrative)).toBe(true);
    }
  });

  test("demo endpoint never serves assessments outside the scenario", async () => {
    const list = await call("/v1/assessments?limit=50");
    const d = await call("/v1/demo/scenario", { as: "" });
    const inScenario = new Set(d.body.cases.map((x: { assessment_id: string }) => x.assessment_id));
    const other = list.body.data.find((a: { id: string }) => !inScenario.has(a.id));
    expect(other).toBeDefined();
    const r = await call(`/v1/demo/assessments/${other.id}`, { as: "" });
    expect(r.res.status).toBe(404);
  });

  test("masked callers: unlisted names hidden, and unlisted vessels cannot be looked up by identifier", async () => {
    const masked = await mkKey(["read", "mask_unlisted"]);
    const real = await call("/v1/vessels?mmsi=636024998"); // internal key: real identity
    expect(real.body.data[0].current_identity.name).toBe("CORE AXIS");
    const search = await call("/v1/vessels?mmsi=636024998", { as: masked });
    expect(search.body.data).toHaveLength(0);
    const byName = await call("/v1/vessels?q=CORE", { as: masked });
    expect(byName.body.data).toHaveLength(0);
    const detail = await call(`/v1/vessels/${real.body.data[0].id}`, { as: masked });
    expectContract("/v1/vessels/{vesselId}", "GET", detail.res, detail.body);
    expect(detail.body.current_identity.name).toMatch(/^Unlisted vessel /);
    expect(detail.body.identities.every((i: { mmsi: string | null }) => i.mmsi === null)).toBe(
      true,
    );
    const listed = await call("/v1/vessels?imo=9308950", { as: masked });
    expect(listed.body.data[0].current_identity.name).toBe("GELIOS");
    const sc = await call("/v1/scenes", { as: masked });
    const det = await call(`/v1/scenes/${sc.body.data[0].id}/detections?class=matched`, {
      as: masked,
    });
    const mmsis = det.body.features
      .map((f: { properties: { mmsi: string | null } }) => f.properties.mmsi)
      .filter(Boolean);
    expect(mmsis.every((m: string) => m === "273124520" || m.startsWith("8000000"))).toBe(true); // only listed or illustrative
  });

  test("illustrative interference cells only on request, labelled", async () => {
    const q =
      "/v1/interference/cells?bbox=14.2,55.2,15.0,55.5&from=2026-11-26T12:00:00Z&to=2026-11-26T13:00:00Z";
    const real = await call(q);
    expect(
      real.body.features.some(
        (f: { properties: { illustrative?: boolean } }) => f.properties.illustrative,
      ),
    ).toBe(false);
    const demo = await call(`${q}&include_illustrative=true`);
    expectContract("/v1/interference/cells", "GET", demo.res, demo.body);
    const ill = demo.body.features.filter(
      (f: { properties: { illustrative?: boolean } }) => f.properties.illustrative,
    );
    expect(ill.length).toBeGreaterThan(0);
    expect(
      ill.every((f: { properties: { state: string } }) => f.properties.state === "jammed"),
    ).toBe(true);
  });

  test("signed reports: create, fetch in 3 formats, verify, detect tampering", async () => {
    const d = await call("/v1/demo/scenario", { as: "" });
    const dark = d.body.cases.find(
      (x: { expected_verdict: string }) => x.expected_verdict === "DARK_ACTIVITY_SUSPECTED",
    );
    const r = await call(`/v1/assessments/${dark.assessment_id}/report`, { method: "POST" });
    expect([200, 201]).toContain(r.res.status);
    expectContract("/v1/assessments/{assessmentId}/report", "POST", r.res, r.body);
    const again = await call(`/v1/assessments/${dark.assessment_id}/report`, { method: "POST" });
    expect(again.res.status).toBe(200);
    expect(again.body.id).toBe(r.body.id);
    const json = await call(`/v1/reports/${r.body.id}?format=json`);
    expectContract("/v1/reports/{reportId}", "GET", json.res, json.body);
    expect(json.body.assessment.illustrative).toBe(true);
    const html = await app.request(`/v1/reports/${r.body.id}?format=html`, {
      headers: { authorization: `Bearer ${key}` },
    });
    expect(await html.text()).toContain("ILLUSTRATIVE SCENARIO");
    const pdfRes = await app.request(`/v1/reports/${r.body.id}`, {
      headers: { authorization: `Bearer ${key}`, accept: "application/pdf" },
    });
    const pdf = new Uint8Array(await pdfRes.arrayBuffer());
    expect(new TextDecoder().decode(pdf.slice(0, 5))).toBe("%PDF-");
    const v = await call(`/v1/reports/${r.body.id}/verify`, { as: "" });
    expectContract("/v1/reports/{reportId}/verify", "GET", v.res, v.body);
    expect(v.body.valid).toBe(true);
    const post = (body: string | Uint8Array, ct: string) =>
      call("/v1/reports/verify", { as: "", method: "POST", body, headers: { "content-type": ct } });
    const reformatted = await post(JSON.stringify(json.body, null, 2), "application/json");
    expectContract("/v1/reports/verify", "POST", reformatted.res, reformatted.body);
    expect(reformatted.body.valid).toBe(true);
    const tampered = structuredClone(json.body);
    tampered.assessment.verdict.summary += " (edited)";
    expect((await post(JSON.stringify(tampered), "application/json")).body.valid).toBe(false);
    expect((await post(pdf, "application/pdf")).body.valid).toBe(true);
    const flipped = pdf.slice();
    flipped[flipped.length - 20] = (flipped[flipped.length - 20] ?? 0) ^ 1;
    expect((await post(flipped, "application/pdf")).body.valid).toBe(false);
    const keys = await call("/v1/signing-keys", { as: "" });
    expectContract("/v1/signing-keys", "GET", keys.res, keys.body);
    expect(keys.body.keys.map((k: { kid: string }) => k.kid)).toContain(r.body.key_id);
  }, 120_000);

  test("evidence crops: PNG for real imagery, 404 with reason for a constructed radar return", async () => {
    const d = await call("/v1/demo/scenario", { as: "" });
    const dark = d.body.cases.find(
      (x: { expected_verdict: string }) => x.expected_verdict === "DARK_ACTIVITY_SUSPECTED",
    );
    const a = await call(`/v1/assessments/${dark.assessment_id}`);
    const r01 = a.body.evidence.find((e: { rule_id: string }) => e.rule_id === "R01");
    const r08 = a.body.evidence.find((e: { rule_id: string }) => e.rule_id === "R08");
    const png = await app.request(`/v1/evidence/${r01.id}/crop`, {
      headers: { authorization: `Bearer ${key}` },
    });
    expect(png.status).toBe(200);
    expect(png.headers.get("content-type")).toBe("image/png");
    const none = await call(`/v1/evidence/${r08.id}/crop`);
    expect(none.res.status).toBe(404);
    expect(none.body.detail).toContain("constructed");
    // R01 v2: a 63 m radar target does not rule out a tug or pilot boat.
    expect(r01.innocent_explanations.find((x: { id: string }) => x.id === "tug_pilot").status).toBe(
      "not_ruled_out",
    );
  }, 120_000);

  test("reports for masked callers carry the pseudonym", async () => {
    const masked = await mkKey(["read", "assess", "mask_unlisted"]);
    const d = await call("/v1/demo/scenario", { as: "" });
    const unlisted = d.body.cases.find(
      (x: { illustrative: boolean; vessel: { sanctioned: boolean } }) =>
        !x.illustrative && !x.vessel.sanctioned,
    );
    const r = await call(`/v1/assessments/${unlisted.assessment_id}/report`, {
      method: "POST",
      as: masked,
    });
    const json = await call(`/v1/reports/${r.body.id}?format=json`, { as: masked });
    expect(json.body.vessel.current_identity.name).toMatch(/^Unlisted vessel /);
    expect(json.body.vessel.identities.every((i: { mmsi: string | null }) => i.mmsi === null)).toBe(
      true,
    );
  }, 120_000);

  test("not-yet-built operations answer 501 problem documents, unknown paths 404", async () => {
    const r = await call("/v1/anomalies");
    expect(r.res.status).toBe(501);
    expect(r.body.type).toBe("/problems/not-implemented");
    expect((await call("/v1/nope")).res.status).toBe(404);
  });
});
