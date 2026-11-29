/** Reports, verification, signing keys and evidence crops (SPEC §8, Q13, Q14). */
import { join } from "node:path";
import type { SQL } from "bun";
import { Hono } from "hono";
import { canonical, sha256Hex } from "../../lib/canonical";
import { createReport, evidenceCrop, type ReportRow, reportJson } from "../../report/create";
import { jwks, verifySignature } from "../../report/sign";
import { requireScope } from "../auth";
import type { AppEnv, Deps } from "../env";
import { isMasked } from "../present";
import { ApiProblem, bad, notFound } from "../problem";

const ASM_ID = /^asm_[0-9A-HJKMNP-TV-Z]{26}$/;
const RPT_ID = /^rpt_[0-9A-HJKMNP-TV-Z]{26}$/;
const EVD_ID = /^evd_[0-9A-HJKMNP-TV-Z]{26}$/;

async function verifyRow(
  sql: SQL,
  r: ReportRow & { canonical_json: string; storage_path: string },
  presented?: { jsonSha?: string; pdfSha?: string },
) {
  const [k] = await sql`SELECT public_x, revoked_at FROM signing_keys WHERE kid = ${r.key_id}`;
  const storedJsonOk = sha256Hex(r.canonical_json) === r.json_sha256;
  const pdfFile = Bun.file(join(r.storage_path, "report.pdf"));
  const storedPdfOk =
    (await pdfFile.exists()) &&
    sha256Hex(new Uint8Array(await pdfFile.arrayBuffer())) === r.pdf_sha256;
  const checks = [
    {
      name: "json_hash",
      ok: presented?.jsonSha ? presented.jsonSha === r.json_sha256 : storedJsonOk,
      detail: presented?.jsonSha ? "presented JSON vs signed hash" : "stored JSON vs signed hash",
    },
    {
      name: "pdf_hash",
      ok: presented?.pdfSha ? presented.pdfSha === r.pdf_sha256 : storedPdfOk,
      detail: presented?.pdfSha ? "presented PDF vs signed hash" : "stored PDF vs signed hash",
    },
    {
      name: "signature",
      ok: k ? verifySignature(k.public_x, r.json_sha256, r.pdf_sha256, r.signature) : false,
      detail: "Ed25519 over <json_sha256>.<pdf_sha256>",
    },
    { name: "key_known", ok: Boolean(k) },
    { name: "not_revoked", ok: Boolean(k) && !k.revoked_at },
  ];
  return { valid: checks.every((c) => c.ok), report_id: r.id, key_id: r.key_id, checks };
}

export function reportRoutes(d: Deps) {
  const app = new Hono<AppEnv>();
  const { sql } = d;

  app.post("/v1/assessments/:id/report", requireScope("assess"), async (c) => {
    const p = c.get("principal");
    const id = c.req.param("id");
    if (!ASM_ID.test(id)) throw bad("invalid assessment id", "/assessmentId");
    const [a] = await sql`SELECT status FROM assessments WHERE id = ${id} AND org_id = ${p.orgId}`;
    if (!a) throw notFound(`assessment ${id}`);
    if (a.status !== "done")
      throw new ApiProblem(
        409,
        "assessment-not-done",
        "Assessment not done",
        "A report can only be created for a completed assessment.",
      );
    const { row, created } = await createReport(sql, {
      assessmentId: id,
      orgId: p.orgId,
      masked: isMasked(p),
      internal: p.scopes.includes("internal"),
      actor: p.keyId ?? "anonymous",
    });
    return c.json(reportJson(row), created ? 201 : 200);
  });

  app.get("/v1/reports/:id", async (c) => {
    const id = c.req.param("id");
    if (!RPT_ID.test(id)) throw bad("invalid report id", "/reportId");
    const [r] =
      await sql`SELECT * FROM reports WHERE id = ${id} AND org_id = ${c.get("principal").orgId}`;
    if (!r) throw notFound(`report ${id}`);
    const accept = c.req.header("accept") ?? "";
    const format =
      c.req.query("format") ??
      (accept.includes("application/pdf") ? "pdf" : accept.includes("text/html") ? "html" : "json");
    if (format === "json")
      return c.body(r.canonical_json, 200, { "Content-Type": "application/json" });
    if (format === "html")
      return c.body(await Bun.file(join(r.storage_path, "report.html")).text(), 200, {
        "Content-Type": "text/html; charset=utf-8",
      });
    if (format === "pdf") {
      return c.body(
        new Uint8Array(await Bun.file(join(r.storage_path, "report.pdf")).arrayBuffer()),
        200,
        {
          "Content-Type": "application/pdf",
          "Content-Disposition": `inline; filename="${id}.pdf"`,
        },
      );
    }
    throw bad("format must be json, html or pdf", "/format");
  });

  app.get("/v1/reports/:id/verify", async (c) => {
    const id = c.req.param("id");
    if (!RPT_ID.test(id)) throw bad("invalid report id", "/reportId");
    const [r] = await sql`SELECT * FROM reports WHERE id = ${id}`;
    if (!r) throw notFound(`report ${id}`);
    return c.json(await verifyRow(sql, r));
  });

  app.post("/v1/reports/verify", async (c) => {
    const ct = c.req.header("content-type") ?? "";
    const none = {
      valid: false,
      report_id: null,
      key_id: null,
      checks: [
        { name: "json_hash", ok: false, detail: "no signed report matches the presented document" },
      ],
    };
    if (ct.includes("application/pdf")) {
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      const [r] = await sql`SELECT * FROM reports WHERE pdf_sha256 = ${sha256Hex(bytes)}`;
      return c.json(
        r
          ? await verifyRow(sql, r, { pdfSha: sha256Hex(bytes) })
          : {
              ...none,
              checks: [
                { name: "pdf_hash", ok: false, detail: "no signed report has this PDF hash" },
              ],
            },
      );
    }
    if (ct.includes("application/json")) {
      const body = (await c.req.json().catch(() => null)) as { report_id?: unknown } | null;
      if (!body || typeof body.report_id !== "string")
        throw bad("body must be a report JSON document", "/report_id");
      const [r] = await sql`SELECT * FROM reports WHERE id = ${body.report_id}`;
      // Re-canonicalise: formatting does not matter, content does.
      return c.json(r ? await verifyRow(sql, r, { jsonSha: sha256Hex(canonical(body)) }) : none);
    }
    throw new ApiProblem(
      422,
      "unsupported-media-type",
      "Unsupported media type",
      "Send the report as application/json or application/pdf.",
    );
  });

  app.get("/v1/signing-keys", async (c) => c.json(await jwks(sql)));

  app.get("/v1/evidence/:id/crop", async (c) => {
    const id = c.req.param("id");
    if (!EVD_ID.test(id)) throw bad("invalid evidence id", "/evidenceId");
    const [e] =
      await sql`SELECT e.id, e.scene_id FROM evidence_items e JOIN assessments a ON a.id = e.assessment_id WHERE e.id = ${id} AND a.org_id = ${c.get("principal").orgId}`;
    if (!e) throw notFound(`evidence ${id}`);
    if (!e.scene_id)
      throw notFound(`image crop for evidence ${id} (not tied to a satellite scene)`);
    const crop = await evidenceCrop(id);
    if (!crop.png) throw notFound(`image crop for evidence ${id}: ${crop.note ?? "unavailable"}`);
    return c.body(new Uint8Array(crop.png), 200, {
      "Content-Type": "image/png",
      "Cache-Control": "private, max-age=86400",
    });
  });

  return app;
}
