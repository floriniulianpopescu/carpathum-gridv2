/**
 * Export a small land layer for client maps: Natural Earth 10 m land + minor islands (public domain,
 * pinned v5.1.2), clipped to the Baltic and Black Sea regions and simplified (~300 m).
 *   bun run scripts/export-basemap-land.ts ../packages/ui/src/assets/land.json
 */
import { join } from "node:path";
import { closeDb, db } from "../src/lib/db";
import { dataDir } from "../src/lib/http";

const out = process.argv[2];
if (!out) {
  console.error("usage: export-basemap-land.ts <out.json>");
  process.exit(2);
}
const sql = db();
try {
  const geoms: string[] = [];
  for (const f of ["ne_10m_land.geojson", "ne_10m_minor_islands.geojson"]) {
    const fc = (await Bun.file(join(dataDir(), "reference", "naturalearth", f)).json()) as {
      features: { geometry: unknown }[];
    };
    for (const feat of fc.features) geoms.push(JSON.stringify(feat.geometry));
  }
  const [r] = await sql`
    WITH g AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON(j), 4326) AS g FROM unnest(${geoms}::text[]) j),
         regions AS (SELECT ST_Union(ST_MakeEnvelope(8, 53, 31, 66.5, 4326), ST_MakeEnvelope(26, 40, 42.5, 47.5, 4326)) AS r),
         clipped AS (SELECT ST_Intersection(g.g, regions.r) AS g FROM g, regions WHERE ST_Intersects(g.g, regions.r))
    SELECT ST_AsGeoJSON(ST_SimplifyPreserveTopology(ST_CollectionExtract(ST_Collect(g), 3), 0.003), 4) AS geom FROM clipped`;
  const fc = {
    type: "FeatureCollection",
    attribution: "Made with Natural Earth (public domain), v5.1.2",
    features: [{ type: "Feature", properties: {}, geometry: JSON.parse(r.geom) }],
  };
  await Bun.write(out, JSON.stringify(fc));
  console.log(`wrote ${out} (${Math.round(JSON.stringify(fc).length / 1024)} KB)`);
} finally {
  await closeDb();
}
