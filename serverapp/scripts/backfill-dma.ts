/**
 * Backfill AIS from a DMA daily archive into ais_positions / ais_static.
 *
 *   bun run scripts/backfill-dma.ts <YYYY-MM-DD> [minLon,minLat,maxLon,maxLat]
 *
 * - Downloads aisdk-<date>.zip to data/dma/ via fetchToFile (reused if present;
 *   required to exist in DEMO_MODE=offline).
 * - Refuses to load the same file + area twice (ingest_runs unique index).
 * - Static data is stored only when it changes per MMSI.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  type Bbox,
  type DmaColumns,
  type DmaPosition,
  type DmaStatic,
  parseHeader,
  parseRow,
} from "../src/ingest/dma";
import { audit } from "../src/lib/audit";
import { closeDb, db } from "../src/lib/db";
import { dataDir, fetchToFile } from "../src/lib/http";
import { log } from "../src/lib/log";

const BASE = "http://aisdata.ais.dk.s3.eu-central-1.amazonaws.com";
const BATCH = 3000; // 15 columns × 3000 rows stays below Postgres' 65535 parameter limit

const [date, bboxArg = "13.5,54.0,17.5,56.6"] = process.argv.slice(2);
if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
  console.error("usage: backfill-dma.ts <YYYY-MM-DD> [minLon,minLat,maxLon,maxLat]");
  process.exit(2);
}
const [minLon, minLat, maxLon, maxLat] = bboxArg.split(",").map(Number) as [
  number,
  number,
  number,
  number,
];
const bbox: Bbox = { minLon, minLat, maxLon, maxLat };
const bboxWkt = `POLYGON((${minLon} ${minLat},${maxLon} ${minLat},${maxLon} ${maxLat},${minLon} ${maxLat},${minLon} ${minLat}))`;

async function sha256File(path: string): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of Bun.file(path).stream()) h.update(chunk);
  return h.digest("hex");
}

async function main(): Promise<void> {
  const sql = db();
  const file = `aisdk-${date}.zip`;
  const path = await fetchToFile(`${BASE}/${file}`, join(dataDir(), "dma", file));
  const sha = await sha256File(path);
  log.info("archive ready", { path, sha256: sha });

  let runId: number;
  try {
    const [run] = await sql`
      INSERT INTO ingest_runs (source_id, artifact, artifact_sha256, bbox, time_from, time_to)
      VALUES ('src_dma', ${file}, ${sha}, ST_GeomFromText(${bboxWkt}, 4326),
              ${`${date}T00:00:00Z`}, ${`${date}T00:00:00Z`}::timestamptz + interval '1 day')
      RETURNING id`;
    runId = run.id;
  } catch (err) {
    if (String(err).includes("ingest_runs_once")) {
      log.warn("already loaded, skipping", { file, bbox: bboxArg });
      return;
    }
    throw err;
  }

  const proc = Bun.spawn(["unzip", "-p", path], { stdout: "pipe", stderr: "inherit" });
  const decoder = new TextDecoder();
  let cols: DmaColumns | null = null;
  let buf = "";
  let positions: DmaPosition[] = [];
  let statics: DmaStatic[] = [];
  const lastStatic = new Map<number, string>();
  const skipped: Record<string, number> = {};
  let nPos = 0;
  let nStatic = 0;

  const flush = async () => {
    if (positions.length) {
      const p = positions;
      positions = [];
      await sql`INSERT INTO ais_positions ${sql(p)}`;
      nPos += p.length;
    }
    if (statics.length) {
      const s = statics;
      statics = [];
      await sql`INSERT INTO ais_static ${sql(s)}`;
      nStatic += s.length;
    }
  };

  const handle = async (line: string) => {
    if (!line) return;
    if (!cols) {
      cols = parseHeader(line);
      return;
    }
    const r = parseRow(line, cols, bbox);
    if (r.kind === "skip") {
      skipped[r.reason] = (skipped[r.reason] ?? 0) + 1;
      return;
    }
    positions.push(r.position);
    if (lastStatic.get(r.position.mmsi) !== r.staticKey) {
      lastStatic.set(r.position.mmsi, r.staticKey);
      statics.push(r.staticData);
    }
    if (positions.length >= BATCH || statics.length >= BATCH) await flush();
  };

  try {
    for await (const chunk of proc.stdout) {
      buf += decoder.decode(chunk, { stream: true });
      let nl = buf.indexOf("\n");
      while (nl >= 0) {
        await handle(buf.slice(0, nl).replace(/\r$/, ""));
        buf = buf.slice(nl + 1);
        nl = buf.indexOf("\n");
      }
    }
    await handle(buf.replace(/\r$/, ""));
    await flush();
    if ((await proc.exited) !== 0) throw new Error("unzip failed");
    await sql`UPDATE ingest_runs SET status = 'done', positions = ${nPos}, statics = ${nStatic},
              skipped = ${skipped}::jsonb, finished_at = now() WHERE id = ${runId}`;
    await audit(sql, {
      actor: "backfill-dma",
      action: "ingest.done",
      subject: file,
      details: {
        run_id: runId,
        sha256: sha,
        bbox: bboxArg,
        positions: nPos,
        statics: nStatic,
        skipped,
      },
    });
    log.info("backfill done", { file, positions: nPos, statics: nStatic, skipped });
  } catch (err) {
    proc.kill();
    await sql`UPDATE ingest_runs SET status = 'failed', error = ${String(err)}, finished_at = now() WHERE id = ${runId}`;
    throw err;
  }
}

main()
  .catch((err) => {
    log.error("backfill failed", { err });
    process.exitCode = 1;
  })
  .finally(closeDb);
