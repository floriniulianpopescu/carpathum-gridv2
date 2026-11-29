import { readFileSync } from "node:fs";
import { verifyReport } from "@carpathum/ui";
import { describe, expect, test } from "vitest";
import record from "../src/data/sample-report-record.json";
import jwks from "../src/data/signing-keys.json";

const json = readFileSync(new URL("../public/demo/sample-report.json", import.meta.url), "utf8");
const pdf = new Uint8Array(
  readFileSync(new URL("../public/demo/sample-report.pdf", import.meta.url)),
);
const base = { reportJsonText: json, pdf, signature: record.signature, keyId: record.key_id, jwks };

describe("in-browser report verification (same algorithm as the server)", () => {
  test("the published sample report verifies, hashes equal the signed record", async () => {
    const r = await verifyReport(base);
    expect(r.valid).toBe(true);
    expect(r.jsonSha).toBe(record.json_sha256);
    expect(r.pdfSha).toBe(record.pdf_sha256);
  });
  test("reformatted JSON (same content) still verifies", async () => {
    expect(
      (await verifyReport({ ...base, reportJsonText: JSON.stringify(JSON.parse(json), null, 4) }))
        .valid,
    ).toBe(true);
  });
  test("an edited JSON, a one-byte PDF change, or an unknown key fail", async () => {
    const doc = JSON.parse(json);
    doc.assessment.verdict.summary += " (edited)";
    expect((await verifyReport({ ...base, reportJsonText: JSON.stringify(doc) })).valid).toBe(
      false,
    );
    const p = pdf.slice();
    p[p.length - 30] = (p[p.length - 30] ?? 0) ^ 1;
    expect((await verifyReport({ ...base, pdf: p })).valid).toBe(false);
    expect((await verifyReport({ ...base, keyId: "cg-unknown" })).valid).toBe(false);
  });
});
