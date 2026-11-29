-- 0002: ingest provenance, AIS ship type text, satellite scenes and detections (SPEC §3, §5).

-- DMA writes ship type as text ("Tug", "Cargo"), not the AIS numeric code.
ALTER TABLE ais_static ADD COLUMN ship_type_text text;

-- ── Ingest runs: provenance for every bulk load (manifest inputs, Q16) ──────
CREATE TABLE ingest_runs (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_id     text NOT NULL REFERENCES sources(id),
  artifact      text NOT NULL,              -- e.g. aisdk-2026-11-26.zip or a URL
  artifact_sha256 text NOT NULL CHECK (artifact_sha256 ~ '^[0-9a-f]{64}$'),
  bbox          geometry(Polygon, 4326),
  time_from     timestamptz,
  time_to       timestamptz,
  status        text NOT NULL DEFAULT 'running' CHECK (status IN ('running','done','failed')),
  positions     bigint NOT NULL DEFAULT 0,
  statics       bigint NOT NULL DEFAULT 0,
  skipped       jsonb NOT NULL DEFAULT '{}',
  started_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz,
  error         text
);
-- Never load the same artifact for the same area twice.
CREATE UNIQUE INDEX ingest_runs_once ON ingest_runs (source_id, artifact_sha256, md5(ST_AsBinary(bbox)::text))
  WHERE status <> 'failed';

-- ── Satellite scenes ───────────────────────────────────────────────────────
CREATE TABLE scenes (
  id              text PRIMARY KEY CHECK (id ~ '^scn_[0-9A-HJKMNP-TV-Z]{26}$'),
  mission         text NOT NULL CHECK (mission IN ('S1','S2')),
  platform        text,
  product_id      text NOT NULL UNIQUE,
  acquired_at     timestamptz NOT NULL,     -- scene start (sensing start)
  acquired_end    timestamptz,
  orbit_direction text CHECK (orbit_direction IN ('ascending','descending')),
  relative_orbit  integer,
  instrument_mode text,
  polarizations   text[],
  footprint       geometry(MultiPolygon, 4326) NOT NULL,
  aoi             geometry(Polygon, 4326),  -- part of the footprint we analyse
  source_id       text NOT NULL REFERENCES sources(id),
  stac            jsonb NOT NULL,           -- the STAC item as received
  status          text NOT NULL DEFAULT 'found'
                  CHECK (status IN ('found','downloading','downloaded','processing','processed','failed','purged')),
  local_path      text,
  illustrative    boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);
CREATE INDEX scenes_footprint ON scenes USING gist (footprint);
CREATE INDEX scenes_time ON scenes (acquired_at);

-- ── Radar detections (written by the Python imagery worker) ────────────────
CREATE TABLE detections (
  id                  text PRIMARY KEY CHECK (id ~ '^det_[0-9A-HJKMNP-TV-Z]{26}$'),
  scene_id            text NOT NULL REFERENCES scenes(id),
  time                timestamptz NOT NULL,  -- per-detection azimuth time, not scene start
  lon                 double precision NOT NULL,
  lat                 double precision NOT NULL,
  geom                geometry(Point, 4326) GENERATED ALWAYS AS (ST_SetSRID(ST_MakePoint(lon, lat), 4326)) STORED,
  length_m            real,
  heading_deg         real,
  confidence          real CHECK (confidence BETWEEN 0 AND 1),
  detector            text NOT NULL,         -- e.g. 'skylight@<weights sha256>' | 'cfar@1'
  cfar_agrees         boolean,
  crop_path           text,
  illustrative        boolean NOT NULL DEFAULT false,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX detections_scene ON detections (scene_id);
CREATE INDEX detections_geom ON detections USING gist (geom);
CREATE TRIGGER detections_append_only BEFORE UPDATE OR DELETE ON detections
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
