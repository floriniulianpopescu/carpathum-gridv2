/**
 * Register a Sentinel-1 scene from STAC and fetch its AOI as sigma0 tiles via the
 * Sentinel Hub Process API (decision 2026-11-29).
 *
 *   bun run scripts/fetch-scene.ts <STAC item id> <minLon,minLat,maxLon,maxLat> [--max-pu=3000] [--probe-only]
 *
 * - Every STAC and Process API response goes through lib/http.ts in record mode, so
 *   DEMO_MODE=offline replays it without a token.
 * - Cost guard: fetches ONE tile first, measures x-processingunits-spent, extrapolates,
 *   and stops if the estimate exceeds --max-pu.
 * - Writes tiles to data/scenes/<scene id>/tiles/r<row>_c<col>.tif and a manifest.json
 *   with each request body hash, file hash and PU spent.
 */
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import {
  cdseToken,
  PROCESS_URL,
  processRequest,
  processTimeWindow,
  STAC_URL,
  type Tile,
  tileAoi,
} from "../src/ingest/cdse";
import { audit } from "../src/lib/audit";
import { closeDb, db } from "../src/lib/db";
import { dataDir, type HttpResponse, http, httpJson, OfflineCacheMiss } from "../src/lib/http";
import { newId } from "../src/lib/ids";
import { log } from "../src/lib/log";

const args = process.argv.slice(2);
const itemId = args[0];
const aoiArg = args[1];
const maxPu = Number(args.find((a) => a.startsWith("--max-pu="))?.split("=")[1] ?? 3000);
const probeOnly = args.includes("--probe-only");
if (!itemId || !aoiArg) {
  console.error(
    "usage: fetch-scene.ts <STAC item id> <minLon,minLat,maxLon,maxLat> [--max-pu=3000] [--probe-only]",
  );
  process.exit(2);
}
const aoi = aoiArg.split(",").map(Number) as [number, number, number, number];
const CONCURRENCY = 4;

interface StacItem {
  id: string;
  geometry: { type: string; coordinates: unknown };
  properties: Record<string, unknown>;
}

const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

/** Replay from cache if present; otherwise fetch with a token and record. Retries 429/5xx. */
async function processTile(body: string): Promise<HttpResponse> {
  const req = { url: PROCESS_URL, method: "POST", body };
  try {
    return await http(req, "offline");
  } catch (err) {
    if (!(err instanceof OfflineCacheMiss) || process.env.DEMO_MODE === "offline") throw err;
  }
  for (let attempt = 1; ; attempt++) {
    try {
      const token = await cdseToken();
      return await http(
        {
          ...req,
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            Accept: "image/tiff",
          },
        },
        "record",
      );
    } catch (err) {
      const status = (err as { status?: number }).status ?? 0;
      if (attempt >= 6 || !(status === 429 || status >= 500)) throw err;
      const wait = 2000 * 2 ** (attempt - 1);
      log.warn("process API retry", { status, attempt, wait_ms: wait });
      await Bun.sleep(wait);
    }
  }
}

async function main(): Promise<void> {
  const sql = db();
  const item = await httpJson<StacItem>(
    { url: `${STAC_URL}/collections/sentinel-1-grd/items/${itemId}` },
    process.env.DEMO_MODE === "offline" ? "offline" : "record",
  );
  const p = item.properties;
  const { from, to } = processTimeWindow(String(p.start_datetime), String(p.end_datetime));
  const aoiWkt = `POLYGON((${aoi[0]} ${aoi[1]},${aoi[2]} ${aoi[1]},${aoi[2]} ${aoi[3]},${aoi[0]} ${aoi[3]},${aoi[0]} ${aoi[1]}))`;

  // Register (idempotent on product_id).
  const [existing] = await sql`SELECT id FROM scenes WHERE product_id = ${item.id}`;
  const sceneId: string = existing?.id ?? newId("scn");
  if (!existing) {
    await sql`
      INSERT INTO scenes (id, mission, platform, product_id, acquired_at, acquired_end, orbit_direction, relative_orbit,
                          instrument_mode, polarizations, footprint, aoi, source_id, stac, status)
      VALUES (${sceneId}, 'S1', ${String(p.platform ?? "")}, ${item.id}, ${from}, ${to}, ${String(p["sat:orbit_state"] ?? "")},
              ${Number(p["sat:relative_orbit"] ?? 0)}, ${String(p["sar:instrument_mode"] ?? "")},
              ${(p["sar:polarizations"] as string[]) ?? []},
              ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON(${JSON.stringify(item.geometry)}), 4326)),
              ST_Intersection(ST_GeomFromText(${aoiWkt}, 4326), ST_SetSRID(ST_GeomFromGeoJSON(${JSON.stringify(item.geometry)}), 4326)),
              'src_s1_cdse', ${item}::jsonb, 'found')`;
    log.info("scene registered", { scene_id: sceneId, product_id: item.id, from, to });
  }

  // Only tiles that intersect the scene footprint: the rest would return empty pixels and still cost PU.
  const allTiles = tileAoi(aoi);
  const tiles: Tile[] = [];
  for (const t of allTiles) {
    const [hit] = await sql`
      SELECT ST_Intersects(ST_MakeEnvelope(${t.bbox[0]}, ${t.bbox[1]}, ${t.bbox[2]}, ${t.bbox[3]}, 4326), footprint) AS ok
      FROM scenes WHERE id = ${sceneId}`;
    if (hit?.ok) tiles.push(t);
  }
  log.info("tiles in footprint", { in_footprint: tiles.length, of: allTiles.length });
  const dir = join(dataDir(), "scenes", sceneId, "tiles");
  await mkdir(dir, { recursive: true });
  const manifest: Record<string, unknown>[] = [];
  let pu = 0;

  const fetchOne = async (t: Tile) => {
    const body = processRequest(t, from, to);
    const res = await processTile(body);
    const spent = Number(res.headers["x-processingunits-spent"] ?? 0);
    const file = join(
      dir,
      `r${String(t.row).padStart(2, "0")}_c${String(t.col).padStart(2, "0")}.tif`,
    );
    await Bun.write(file, res.body);
    manifest.push({
      ...t,
      request_sha256: sha256(body),
      file_sha256: sha256(res.body),
      bytes: res.body.length,
      pu: spent,
      from_cache: res.fromCache,
    });
    if (!res.fromCache) pu += spent;
    return spent;
  };

  // Cost probe on the first tile.
  const first = tiles[0];
  if (!first) throw new Error("AOI produced no tiles");
  const probePu = await fetchOne(first);
  const estimate = probePu * tiles.length;
  log.info("cost probe", {
    tiles: tiles.length,
    probe_pu: probePu,
    estimated_total_pu: Math.round(estimate),
    max_pu: maxPu,
  });
  if (probeOnly) return;
  if (estimate > maxPu)
    throw new Error(`Estimated ${Math.round(estimate)} PU exceeds --max-pu=${maxPu}; not fetching`);

  await sql`UPDATE scenes SET status = 'downloading' WHERE id = ${sceneId} AND status = 'found'`;
  const queue = tiles.slice(1);
  let done = 1;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (let t = queue.shift(); t; t = queue.shift()) {
        await fetchOne(t);
        if (++done % 10 === 0)
          log.info("tiles", { done, of: tiles.length, pu_spent: Math.round(pu * 100) / 100 });
      }
    }),
  );

  manifest.sort((a, b) => Number(a.row) - Number(b.row) || Number(a.col) - Number(b.col));
  const manifestDoc = {
    scene_id: sceneId,
    product_id: item.id,
    aoi,
    evalscript: "carpathum s1-sigma0 v1",
    res_m: 10,
    from,
    to,
    tiles: manifest,
  };
  await Bun.write(
    join(dataDir(), "scenes", sceneId, "manifest.json"),
    JSON.stringify(manifestDoc, null, 2),
  );
  await sql`UPDATE scenes SET status = 'downloaded', local_path = ${join(dataDir(), "scenes", sceneId)} WHERE id = ${sceneId}`;
  await audit(sql, {
    actor: "fetch-scene",
    action: "scene.downloaded",
    subject: sceneId,
    details: {
      product_id: item.id,
      tiles: tiles.length,
      pu_spent: pu,
      manifest_sha256: sha256(JSON.stringify(manifestDoc)),
    },
  });
  log.info("scene downloaded", {
    scene_id: sceneId,
    tiles: tiles.length,
    pu_spent: Math.round(pu * 100) / 100,
  });
}

main()
  .catch((err) => {
    log.error("fetch-scene failed", { err });
    process.exitCode = 1;
  })
  .finally(closeDb);
