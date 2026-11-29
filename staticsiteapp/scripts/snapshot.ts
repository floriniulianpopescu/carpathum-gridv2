/**
 * Build-time snapshot of the public demo (staticsiteapp SPEC §3). Calls a local serverapp (demo
 * data) with a MASKED read+assess key and writes committed files the site is built from:
 *   src/data/demo/*.json, public/demo/crops/*.png, public/demo/sample-report.{json,pdf}
 *   src/data/rules.json (from the server's rule manifests), src/data/signing-keys.json, src/data/sources.json
 *
 *   bun run scripts/snapshot.ts            (reads SNAPSHOT_SOURCE and SNAPSHOT_API_KEY from .env)
 * Every snapshot carries its "data as of" time; the site shows it.
 */
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { CATALOGUE, TEMPLATE_TITLES } from "../../serverapp/src/rules/rules";

const SRC = process.env.SNAPSHOT_SOURCE ?? "http://127.0.0.1:8080";
const KEY = process.env.SNAPSHOT_API_KEY ?? "";
if (!KEY) throw new Error("SNAPSHOT_API_KEY is not set (see .env.example)");
const root = join(import.meta.dir, "..");
const data = join(root, "src", "data");
const pub = join(root, "public", "demo");

async function get(path: string, auth = true): Promise<Response> {
  const res = await fetch(`${SRC}${path}`, {
    headers: auth ? { Authorization: `Bearer ${KEY}` } : {},
  });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${await res.text()}`);
  return res;
}
const json = async <T>(path: string, auth = true) => (await (await get(path, auth)).json()) as T;
const write = (p: string, v: unknown) => Bun.write(p, `${JSON.stringify(v, null, 1)}\n`);

type Scenario = {
  cases: { assessment_id: string; illustrative: boolean; vessel: { id: string } }[];
  scene: { id: string; acquired_at: string };
  bbox: number[];
};
type Assessment = {
  id: string;
  window: { from: string; to: string };
  evidence: { id: string; scene_id: string | null }[];
};

await rm(join(pub, "crops"), { recursive: true, force: true });
await mkdir(join(pub, "crops"), { recursive: true });
await mkdir(join(data, "demo"), { recursive: true });

const status = await json<{ api_version: string; versions: Record<string, string> }>(
  "/v1/status",
  false,
);
const scenario = await json<Scenario>("/v1/demo/scenario", false);
await write(join(data, "demo", "scenario.json"), scenario);

const assessments: Record<string, Assessment> = {};
let crops = 0;
for (const c of scenario.cases) {
  const a = await json<Assessment>(`/v1/demo/assessments/${c.assessment_id}`, false);
  assessments[a.id] = a;
  for (const e of a.evidence) {
    if (!e.scene_id) continue;
    const r = await fetch(`${SRC}/v1/evidence/${e.id}/crop`, {
      headers: { Authorization: `Bearer ${KEY}` },
    });
    if (r.ok) {
      await Bun.write(join(pub, "crops", `${e.id}.png`), await r.arrayBuffer());
      crops++;
    }
  }
}
await write(join(data, "demo", "assessments.json"), assessments);

// Radar detections at the pass (masked key: unlisted MMSIs hidden) and interference cells.
await write(
  join(data, "demo", "detections.json"),
  await json(`/v1/scenes/${scenario.scene.id}/detections`),
);
const [x0, y0, x1, y1] = scenario.bbox as [number, number, number, number];
const passHour = `${scenario.scene.acquired_at.slice(0, 13)}:00:00Z`;
const nextHour = new Date(Date.parse(passHour) + 3_600_000).toISOString();
await write(
  join(data, "demo", "cells-pass.json"),
  await json(
    `/v1/interference/cells?bbox=${x0 - 1},${y0 - 0.5},${x1 + 4},${y1 + 0.5}&from=${passHour}&to=${nextHour}&state=jammed,degraded`,
  ),
);
const jam = Object.values(assessments).find((a) => a.window.from.startsWith("2026-11-26T11"));
if (jam) {
  await write(
    join(data, "demo", "cells-case-a.json"),
    await json(
      `/v1/interference/cells?bbox=13.8,55.0,15.2,55.6&from=2026-11-26T12:00:00Z&to=2026-11-26T13:00:00Z&state=jammed,degraded&include_illustrative=true`,
    ),
  );
}

// A sample signed report the visitor can verify in the browser (/verify/).
const listed = scenario.cases.find((c) => !c.illustrative) ?? scenario.cases[0];
const repRes = await fetch(`${SRC}/v1/assessments/${listed?.assessment_id}/report`, {
  method: "POST",
  headers: { Authorization: `Bearer ${KEY}` },
});
if (!repRes.ok) throw new Error(`report: HTTP ${repRes.status} ${await repRes.text()}`);
// The report record (POST response) carries the hashes and the signature that are not inside the files.
const record = (await repRes.json()) as {
  id: string;
  json_sha256: string;
  pdf_sha256: string;
  signature: string;
  key_id: string;
  created_at: string;
};
const rep = { id: record.id };
await Bun.write(
  join(pub, "sample-report.json"),
  await (await get(`/v1/reports/${rep.id}?format=json`)).text(),
);
await Bun.write(
  join(pub, "sample-report.pdf"),
  await (await get(`/v1/reports/${rep.id}?format=pdf`)).arrayBuffer(),
);
await write(join(data, "sample-report-record.json"), {
  id: record.id,
  json_sha256: record.json_sha256,
  pdf_sha256: record.pdf_sha256,
  signature: record.signature,
  key_id: record.key_id,
  created_at: record.created_at,
});

await write(join(data, "signing-keys.json"), await json("/v1/signing-keys", false));
await write(join(data, "sources.json"), await json("/v1/sources", false));
await write(join(data, "rules.json"), { rules: CATALOGUE, titles: TEMPLATE_TITLES });
await write(join(data, "demo", "meta.json"), {
  generated_at: new Date().toISOString(),
  api_version: status.api_version,
  versions: status.versions,
  source: "local serverapp, demo data",
});
console.log(`snapshot: ${scenario.cases.length} cases, ${crops} crops, sample report ${rep.id}`);
