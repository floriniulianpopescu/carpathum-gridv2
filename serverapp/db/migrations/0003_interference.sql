-- 0003: GNSS interference observations and H3 cells (SPEC §3, §5.5, Q20).

CREATE TABLE interference_obs (
  time        timestamptz NOT NULL,
  h3_r5       h3index NOT NULL,
  lon         double precision NOT NULL,
  lat         double precision NOT NULL,
  alt_ft      integer,
  icao_hash   text NOT NULL,         -- salted hash, no aircraft profiles (GDPR)
  nic         smallint NOT NULL,
  nac_p       smallint,
  source_id   text NOT NULL REFERENCES sources(id),
  ingest_run  bigint REFERENCES ingest_runs(id)
);
SELECT create_hypertable('interference_obs', by_range('time', INTERVAL '1 day'));
CREATE INDEX interference_obs_cell_time ON interference_obs (h3_r5, time);
CREATE TRIGGER interference_obs_append_only BEFORE UPDATE OR DELETE ON interference_obs
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Derived, versioned. Rebuilt per ruleset_version; never edited in place.
CREATE TABLE interference_cells (
  h3_r5           h3index NOT NULL,
  window_start    timestamptz NOT NULL,
  ruleset_version text NOT NULL,
  aircraft_n      integer NOT NULL,
  degraded_n      integer NOT NULL,
  ratio           real,
  state           text NOT NULL CHECK (state IN ('clean','degraded','jammed','unknown')),
  geom            geometry(Polygon, 4326) NOT NULL,
  PRIMARY KEY (h3_r5, window_start, ruleset_version)
);
CREATE INDEX interference_cells_geom ON interference_cells USING gist (geom);
CREATE INDEX interference_cells_time ON interference_cells (window_start);
