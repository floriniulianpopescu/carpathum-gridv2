/**
 * Load Natural Earth land (+ minor islands) for an area into reference_land, so shore
 * distance can be computed in PostGIS. Uses the files the imagery worker already
 * downloaded (data/reference/naturalearth, pinned v5.1.2); idempotent per file hash.
 *
 *   bun run scripts/load-reference-land.ts [minLon,minLat,maxLon,maxLat]
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { closeDb, db } from "../src/lib/db";
import { dataDir, fetchToFile } from "../src/lib/http";
import { log } from "../src/lib/log";

const BASE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson";
const FILES = ["ne_10m_land.geojson", "ne_10m_minor_islands.geojson"];
const [bboxArg = "12.0,53.5,20.0,57.0"] = process.argv.slice(2);
const [minLon, minLat, maxLon, maxLat] = bboxArg.split(",").map(Number) as [
  number,
  number,
  number,
  number,
];

const sql = db();
try {
  for (const name of FILES) {
    const path = await fetchToFile(
      `${BASE}/${name}`,
      join(dataDir(), "reference", "naturalearth", name),
    );
    const bytes = new Uint8Array(await Bun.file(path).arrayBuffer());
    const sha = createHash("sha256").update(bytes).digest("hex");
    const fc = JSON.parse(new TextDecoder().decode(bytes)) as { features: { geometry: unknown }[] };
    const [exists] =
      await sql`SELECT 1 AS x FROM reference_land WHERE name = ${name} AND file_sha256 = ${sha}`;
    if (exists) {
      log.info("already loaded", { name });
      continue;
    }
    const geoms = fc.features.map((f) => JSON.stringify(f.geometry));
    await sql`
      INSERT INTO reference_land (source_id, name, file_sha256, geom)
      SELECT 'src_naturalearth', ${name}, ${sha},
             ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_Union(ST_Intersection(g, env))), 3))
      FROM (SELECT ST_SetSRID(ST_GeomFromGeoJSON(j), 4326) AS g,
                   ST_MakeEnvelope(${minLon}, ${minLat}, ${maxLon}, ${maxLat}, 4326) AS env
            FROM unnest(${geoms}::text[]) AS j) s
      WHERE ST_Intersects(g, env)`;
    log.info("reference land loaded", { name, sha256: sha, bbox: bboxArg });
  }
} finally {
  await closeDb();
}
