/**
 * Create an assessment from the command line and print it.
 *   bun run scripts/assess.ts <vessel_id | mmsi:<n>> <from> <to> [--demo]
 */
import { createAssessment } from "../src/assess/run";
import { closeDb, db } from "../src/lib/db";

const [who, from, to] = process.argv.slice(2);
if (!who || !from || !to) {
  console.error("usage: assess.ts <vessel_id | mmsi:<n>> <from> <to> [--demo]");
  process.exit(2);
}
const sql = db();
try {
  let vesselId = who;
  if (who.startsWith("mmsi:")) {
    const [v] =
      await sql`SELECT vessel_id FROM vessel_identities WHERE mmsi = ${who.slice(5)} ORDER BY valid_from DESC LIMIT 1`;
    if (!v) throw new Error(`no vessel with ${who}`);
    vesselId = v.vessel_id;
  }
  const { id, reused } = await createAssessment(sql, {
    orgId: "org_demo",
    vesselId,
    from,
    to,
    demo: process.argv.includes("--demo"),
  });
  const [a] =
    await sql`SELECT id, verdict, limitations, manifest->>'sha256' AS manifest FROM assessments WHERE id = ${id}`;
  const ev =
    await sql`SELECT rule_id, polarity, strength, compliance, text FROM evidence_items WHERE assessment_id = ${id} ORDER BY ordinal`;
  console.log(
    JSON.stringify(
      {
        id,
        reused,
        verdict: a.verdict,
        evidence: ev,
        limitations: a.limitations.map((l: { code: string }) => l.code),
        manifest_sha256: a.manifest,
      },
      null,
      2,
    ),
  );
} finally {
  await closeDb();
}
