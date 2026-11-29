/**
 * Build the GNSS interference grid for one day from an adsb.lol globe_history archive
 * (source src_adsblol, ODbL — see O1).
 *
 *   bun run scripts/build-interference.ts <YYYY-MM-DD> <extracted traces dir> [minLon,minLat,maxLon,maxLat]
 *
 * Input: readsb trace_full_<icao>.json (gzip). Each point is
 *   [secondsAfterTimestamp, lat, lon, alt|"ground", gs, track, flags, vrate, details|null, sourceType, …]
 * NIC / NACp only appear in the occasional `details` object; only those points are used.
 *
 * Privacy: aircraft are stored as HMAC(icao) with a random per-run key that is never
 * persisted. ICAO addresses are only 24 bits, so a stored or known salt would make the
 * hash trivially reversible.
 *
 * Caveat (methodology): aircraft at altitude see jammers much farther away than vessels
 * at sea level, so cell extent overstates surface interference.
 */
import { createHash, createHmac, randomBytes } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { audit } from "../src/lib/audit";
import { closeDb, db } from "../src/lib/db";
import { log } from "../src/lib/log";
import { interference as cfg, RULESET_VERSION } from "../src/rules/ruleset";

const [dateArg, tracesArg, bboxArg = "9.0,53.0,31.0,61.0"] = process.argv.slice(2);
if (import.meta.main && (!dateArg || !tracesArg || !/^\d{4}-\d{2}-\d{2}$/.test(dateArg))) {
  console.error(
    "usage: build-interference.ts <YYYY-MM-DD> <traces dir> [minLon,minLat,maxLon,maxLat]",
  );
  process.exit(2);
}
const date = dateArg ?? "";
const tracesDir = tracesArg ?? "";
const [minLon, minLat, maxLon, maxLat] = bboxArg.split(",").map(Number) as [
  number,
  number,
  number,
  number,
];
const bboxWkt = `POLYGON((${minLon} ${minLat},${maxLon} ${minLat},${maxLon} ${maxLat},${minLon} ${maxLat},${minLon} ${minLat}))`;
const sourceTypes = new Set<string>(cfg.sourceTypes);
const BATCH = 5000;
const runKey = randomBytes(32); // never stored

interface Obs {
  time: Date;
  lon: number;
  lat: number;
  alt_ft: number | null;
  icao_hash: string;
  nic: number;
  nac_p: number | null;
}

async function* traceFiles(dir: string): AsyncGenerator<string> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) yield* traceFiles(p);
    else if (entry.name.startsWith("trace_full_") && entry.name.endsWith(".json")) yield p;
  }
}

export function extract(trace: unknown, icaoHash: (icao: string) => string): Obs[] {
  if (typeof trace !== "object" || trace === null) return [];
  const t = trace as { icao?: unknown; timestamp?: unknown; trace?: unknown };
  if (typeof t.icao !== "string" || typeof t.timestamp !== "number" || !Array.isArray(t.trace))
    return [];
  const out: Obs[] = [];
  let hash: string | null = null;
  for (const p of t.trace) {
    if (!Array.isArray(p)) continue;
    const [dt, lat, lon, alt, , , , , details, srcType] = p as unknown[];
    if (typeof dt !== "number" || typeof lat !== "number" || typeof lon !== "number") continue;
    if (lon < minLon || lon > maxLon || lat < minLat || lat > maxLat) continue;
    if (alt === "ground" || typeof details !== "object" || details === null) continue;
    if (typeof srcType !== "string" || !sourceTypes.has(srcType)) continue;
    const d = details as { nic?: unknown; nac_p?: unknown };
    if (typeof d.nic !== "number") continue;
    hash ??= icaoHash(t.icao);
    out.push({
      time: new Date((t.timestamp + dt) * 1000),
      lon,
      lat,
      alt_ft: typeof alt === "number" ? Math.round(alt) : null,
      icao_hash: hash,
      nic: d.nic,
      nac_p: typeof d.nac_p === "number" ? d.nac_p : null,
    });
  }
  return out;
}

async function main(): Promise<void> {
  const sql = db();
  const dayStart = new Date(`${date}T00:00:00Z`);
  const dayEnd = new Date(dayStart.getTime() + 86_400_000);
  const artifact = `adsblol/globe_history_2026 v${date.replaceAll("-", ".")}-planes-readsb-prod-0`;
  // Content hash of the extracted traces (names + bytes), so the run is identifiable.
  const contentHash = createHash("sha256");

  const [done] = await sql`
    SELECT id FROM ingest_runs
    WHERE source_id = 'src_adsblol' AND artifact = ${artifact} AND status = 'done'
      AND ST_Equals(bbox, ST_GeomFromText(${bboxWkt}, 4326))`;
  if (done) {
    log.warn("already built for this archive and area, skipping", { run_id: done.id, artifact });
    return;
  }

  const [run] = await sql`
    INSERT INTO ingest_runs (source_id, artifact, artifact_sha256, bbox, time_from, time_to)
    VALUES ('src_adsblol', ${artifact}, ${"0".repeat(64)}, ST_GeomFromText(${bboxWkt}, 4326), ${dayStart}, ${dayEnd})
    RETURNING id`;
  const runId: number = run.id;
  await sql`CREATE UNLOGGED TABLE IF NOT EXISTS interference_obs_stage
            (time timestamptz, lon float8, lat float8, alt_ft int, icao_hash text, nic smallint, nac_p smallint)`;
  await sql`TRUNCATE interference_obs_stage`;

  let buf: Obs[] = [];
  let files = 0;
  let aircraft = 0;
  let total = 0;
  const icaoHash = (icao: string) =>
    createHmac("sha256", runKey).update(icao).digest("hex").slice(0, 32);

  const flush = async () => {
    if (!buf.length) return;
    const b = buf;
    buf = [];
    await sql`INSERT INTO interference_obs_stage ${sql(b)}`;
    total += b.length;
  };

  try {
    for await (const file of traceFiles(tracesDir)) {
      files++;
      const bytes = new Uint8Array(await Bun.file(file).arrayBuffer());
      contentHash.update(file.slice(tracesDir.length)).update(bytes);
      let parsed: unknown;
      try {
        parsed = JSON.parse(new TextDecoder().decode(Bun.gunzipSync(bytes)));
      } catch {
        continue;
      }
      const obs = extract(parsed, icaoHash);
      if (obs.length) aircraft++;
      for (const o of obs) buf.push(o);
      if (buf.length >= BATCH) await flush();
      if (files % 5000 === 0)
        log.info("progress", { files, aircraft, observations: total + buf.length });
    }
    await flush();

    const sha = contentHash.digest("hex");
    await sql.begin(async (tx) => {
      await tx`
        INSERT INTO interference_obs (time, h3_r5, lon, lat, alt_ft, icao_hash, nic, nac_p, source_id, ingest_run)
        SELECT time, h3_lat_lng_to_cell(point(lon, lat), ${cfg.h3Resolution}), lon, lat, alt_ft, icao_hash, nic, nac_p,
               'src_adsblol', ${runId}
        FROM interference_obs_stage`;
      await tx`
        WITH per_aircraft AS (
          SELECT h3_r5, time_bucket(${`${cfg.windowMinutes} minutes`}::interval, time) AS w, icao_hash,
                 avg((nic < ${cfg.nicDegradedBelow})::int) AS bad_share
          FROM interference_obs WHERE ingest_run = ${runId}
          GROUP BY 1, 2, 3
        ), per_cell AS (
          SELECT h3_r5, w, count(*)::int AS n,
                 count(*) FILTER (WHERE bad_share >= ${cfg.aircraftDegradedShare})::int AS bad
          FROM per_aircraft GROUP BY 1, 2
        )
        INSERT INTO interference_cells (h3_r5, window_start, ruleset_version, aircraft_n, degraded_n, ratio, state, geom)
        SELECT h3_r5, w, ${RULESET_VERSION}, n, bad,
               CASE WHEN n > 0 THEN bad::real / n END,
               CASE WHEN n < ${cfg.minAircraft} THEN 'unknown'
                    WHEN bad::real / n >= ${cfg.jammedRatio} THEN 'jammed'
                    WHEN bad::real / n >= ${cfg.degradedRatio} THEN 'degraded'
                    ELSE 'clean' END,
               h3_cell_to_boundary_geometry(h3_r5)
        FROM per_cell
        ON CONFLICT (h3_r5, window_start, ruleset_version) DO NOTHING`;
      await tx`UPDATE ingest_runs SET status = 'done', artifact_sha256 = ${sha}, positions = ${total},
               skipped = ${{ files, aircraft_with_obs: aircraft }}::jsonb, finished_at = now() WHERE id = ${runId}`;
    });
    await sql`DROP TABLE interference_obs_stage`;
    const states = await sql`
      SELECT state, count(*)::int AS n FROM interference_cells
      WHERE window_start >= ${dayStart} AND window_start < ${dayEnd} AND ruleset_version = ${RULESET_VERSION}
      GROUP BY 1 ORDER BY 1`;
    await audit(sql, {
      actor: "build-interference",
      action: "interference.built",
      subject: artifact,
      details: {
        run_id: runId,
        sha256: sha,
        files,
        aircraft,
        observations: total,
        ruleset: RULESET_VERSION,
      },
    });
    log.info("interference grid built", { files, aircraft, observations: total, states });
  } catch (err) {
    await sql`UPDATE ingest_runs SET status = 'failed', error = ${String(err)}, finished_at = now() WHERE id = ${runId}`;
    throw err;
  }
}

if (import.meta.main) {
  main()
    .catch((err) => {
      log.error("build failed", { err });
      process.exitCode = 1;
    })
    .finally(closeDb);
}
