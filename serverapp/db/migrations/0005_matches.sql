-- 0005: AIS ↔ radar matching results (SPEC §5.4) and reference land for shore distance.

CREATE TABLE reference_land (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_id   text NOT NULL REFERENCES sources(id),
  name        text NOT NULL,
  file_sha256 text NOT NULL,
  geom        geometry(MultiPolygon, 4326) NOT NULL,
  loaded_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (name, file_sha256)
);
CREATE INDEX reference_land_geom ON reference_land USING gist (geom);

CREATE TABLE match_runs (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  scene_id        text NOT NULL REFERENCES scenes(id),
  detection_run   bigint NOT NULL REFERENCES detection_runs(id),
  ruleset_version text NOT NULL,
  params          jsonb NOT NULL,
  ais_sources     text[] NOT NULL,
  ais_window      tstzrange NOT NULL,
  summary         jsonb,
  status          text NOT NULL DEFAULT 'running' CHECK (status IN ('running','done','failed')),
  started_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  error           text
);
CREATE UNIQUE INDEX match_runs_once ON match_runs (scene_id, detection_run, ruleset_version, md5(params::text))
  WHERE status = 'done';

CREATE TABLE matches (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id              bigint NOT NULL REFERENCES match_runs(id),
  scene_id            text NOT NULL REFERENCES scenes(id),
  class               text NOT NULL CHECK (class IN ('matched','dark','fake_position','undetermined')),
  undetermined_reason text CHECK (undetermined_reason IN ('below_resolution','near_shore','image_edge','no_reliable_ais','no_ais_reception')),
  detection_id        text REFERENCES detections(id),
  mmsi                integer,
  vessel_id           text REFERENCES vessels(id),
  image_time          timestamptz,
  ais_lon             double precision,   -- AIS interpolated (true) position at image time
  ais_lat             double precision,
  apparent_lon        double precision,   -- after azimuth-shift correction
  apparent_lat        double precision,
  distance_m          real,
  radius_m            real,
  azimuth_shift_m     real,
  interp_method       text CHECK (interp_method IN ('great_circle','dead_reckoning','none')),
  uncertainty_m       real,
  ais_length_m        real,
  radar_length_m      real,
  length_mismatch     boolean,
  illustrative        boolean NOT NULL DEFAULT false,
  CHECK ((class = 'undetermined') = (undetermined_reason IS NOT NULL)),
  CHECK (class <> 'matched' OR (detection_id IS NOT NULL AND mmsi IS NOT NULL)),
  CHECK (class <> 'dark' OR (detection_id IS NOT NULL AND mmsi IS NULL)),
  CHECK (class <> 'fake_position' OR (detection_id IS NULL AND mmsi IS NOT NULL))
);
CREATE INDEX matches_run ON matches (run_id);
CREATE INDEX matches_mmsi ON matches (mmsi);
CREATE TRIGGER matches_append_only BEFORE UPDATE OR DELETE ON matches
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
