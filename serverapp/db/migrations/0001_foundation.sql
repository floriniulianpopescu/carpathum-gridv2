-- 0001 foundation: extensions, source registry, coverage gaps, vessels, AIS, jobs, audit.
-- SPEC §3. Raw observation tables are append-only (Q16); pruning (O6 downsampling) is only
-- possible inside a maintenance session that sets carpathum.allow_prune = 'on'.

CREATE EXTENSION IF NOT EXISTS timescaledb;
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS h3;
CREATE EXTENSION IF NOT EXISTS h3_postgis CASCADE;

-- ── Append-only guard ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('carpathum.allow_prune', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% on % is not allowed: table is append-only', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END $$;

-- ── Source registry (licence enforcement, Q26) ─────────────────────────────
CREATE TABLE sources (
  id                 text PRIMARY KEY,
  name               text NOT NULL,
  kind               text NOT NULL CHECK (kind IN ('ais','imagery','aircraft','sanctions','registry','osint','owner_upload')),
  licence            text NOT NULL,
  commercial_use     boolean NOT NULL,
  raw_redistribution boolean NOT NULL,
  demo_only          boolean NOT NULL,
  attribution        text NOT NULL,
  url                text,
  notes              text
);

INSERT INTO sources (id, name, kind, licence, commercial_use, raw_redistribution, demo_only, attribution, url, notes) VALUES
 ('src_dma',          'Danish Maritime Authority historical AIS', 'ais',       'DMA terms (commercial use with attribution)', true,  false, false,
  'Contains AIS data from the Danish Maritime Authority', 'http://aisdata.ais.dk/', 'Raw redistribution not assumed; reports show derived evidence only'),
 ('src_aisstream',    'aisstream.io live AIS',                    'ais',       'unverified', false, false, true,
  'AIS data via aisstream.io', 'https://aisstream.io', 'Licence unverified (O2): demo outputs only'),
 ('src_digitraffic',  'Fintraffic Digitraffic marine AIS',        'ais',       'CC-BY-4.0',  true,  true,  false,
  'Source: Fintraffic / digitraffic.fi, licence CC 4.0 BY', 'https://www.digitraffic.fi/en/marine-traffic/', NULL),
 ('src_s1_cdse',      'Copernicus Sentinel-1 (CDSE)',             'imagery',   'Copernicus free and open', true, true, false,
  'Contains modified Copernicus Sentinel data [year]', 'https://dataspace.copernicus.eu', NULL),
 ('src_s2_cdse',      'Copernicus Sentinel-2 (CDSE)',             'imagery',   'Copernicus free and open', true, true, false,
  'Contains modified Copernicus Sentinel data [year]', 'https://dataspace.copernicus.eu', NULL),
 ('src_adsblol',      'adsb.lol aircraft position quality',       'aircraft',  'ODbL-1.0',   true,  true,  false,
  'Aircraft data © adsb.lol contributors, ODbL', 'https://adsb.lol', 'Share-alike question for derived grid open (O1)'),
 ('src_uk_sanctions', 'UK Sanctions List',                        'sanctions', 'OGL-UK-3.0', true,  true,  false,
  'Contains public sector information licensed under the Open Government Licence v3.0', 'https://www.gov.uk/government/publications/the-uk-sanctions-list', NULL),
 ('src_ofac_sdn',     'OFAC SDN List',                            'sanctions', 'US public domain', true, true, false,
  'U.S. Treasury OFAC Specially Designated Nationals List', 'https://ofac.treasury.gov', NULL),
 ('src_eu_fsf',       'EU consolidated financial sanctions list', 'sanctions', 'EU reuse (Commission Decision 2011/833/EU)', true, true, false,
  'Source: European Commission, EU Financial Sanctions Files', 'https://data.europa.eu', NULL),
 ('src_opensanctions','OpenSanctions (demo)',                     'sanctions', 'CC-BY-NC-4.0', false, false, true,
  'OpenSanctions.org, CC BY-NC 4.0', 'https://www.opensanctions.org', 'Commercial use needs a paid licence');

-- ── Coverage-gap ledger (Q18) ──────────────────────────────────────────────
CREATE TABLE coverage_gaps (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_id  text NOT NULL REFERENCES sources(id),
  area       geometry(MultiPolygon, 4326),
  gap_from   timestamptz NOT NULL,
  gap_to     timestamptz,
  reason     text NOT NULL CHECK (reason IN ('outage','reconnect','archive_missing','rate_limited','licence_block','not_recorded')),
  detail     text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX coverage_gaps_source_time ON coverage_gaps (source_id, gap_from);
CREATE INDEX coverage_gaps_area ON coverage_gaps USING gist (area);
CREATE INDEX coverage_gaps_open ON coverage_gaps (source_id) WHERE gap_to IS NULL;

-- ── Vessels and time-ranged identities (Q6) ────────────────────────────────
CREATE TABLE vessels (
  id           text PRIMARY KEY CHECK (id ~ '^vsl_[0-9A-HJKMNP-TV-Z]{26}$'),
  illustrative boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE vessel_identities (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  vessel_id  text NOT NULL REFERENCES vessels(id),
  imo        char(7),
  mmsi       char(9),
  name       text,
  callsign   text,
  flag       char(2),
  ship_type  text,
  length_m   real,
  beam_m     real,
  valid_from timestamptz NOT NULL,
  valid_to   timestamptz,
  source_id  text NOT NULL REFERENCES sources(id),
  basis      text NOT NULL,
  CHECK (valid_to IS NULL OR valid_to > valid_from)
);
CREATE INDEX vessel_identities_imo ON vessel_identities (imo) WHERE imo IS NOT NULL;
CREATE INDEX vessel_identities_mmsi ON vessel_identities (mmsi, valid_from);
CREATE INDEX vessel_identities_name ON vessel_identities (lower(name) text_pattern_ops);

-- ── AIS positions (hypertable, append-only) ────────────────────────────────
CREATE TABLE ais_positions (
  time        timestamptz NOT NULL,
  mmsi        integer NOT NULL,
  lon         double precision NOT NULL CHECK (lon BETWEEN -180 AND 180),
  lat         double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  geom        geometry(Point, 4326) GENERATED ALWAYS AS (ST_SetSRID(ST_MakePoint(lon, lat), 4326)) STORED,
  sog_kn      real,
  cog_deg     real,
  heading_deg smallint,
  nav_status  smallint,
  rot         real,
  accuracy    boolean,
  source_id   text NOT NULL REFERENCES sources(id),
  receiver    text,
  received_at timestamptz NOT NULL DEFAULT now(),
  raw         jsonb
);
SELECT create_hypertable('ais_positions', by_range('time', INTERVAL '1 day'));
CREATE INDEX ais_positions_mmsi_time ON ais_positions (mmsi, time DESC);
CREATE INDEX ais_positions_geom ON ais_positions USING gist (geom);
CREATE TRIGGER ais_positions_append_only BEFORE UPDATE OR DELETE ON ais_positions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Downsampling (O6) runs at 7 days; compression starts after 8 days so pruning hits
-- uncompressed chunks.
ALTER TABLE ais_positions SET (
  timescaledb.compress,
  timescaledb.compress_segmentby = 'mmsi',
  timescaledb.compress_orderby = 'time'
);
SELECT add_compression_policy('ais_positions', INTERVAL '8 days');

-- ── AIS static/voyage data ─────────────────────────────────────────────────
CREATE TABLE ais_static (
  time        timestamptz NOT NULL,
  mmsi        integer NOT NULL,
  imo         integer,
  name        text,
  callsign    text,
  ship_type   smallint,
  destination text,
  eta         text,
  draught_m   real,
  dim_a       smallint,
  dim_b       smallint,
  dim_c       smallint,
  dim_d       smallint,
  source_id   text NOT NULL REFERENCES sources(id),
  received_at timestamptz NOT NULL DEFAULT now(),
  raw         jsonb
);
SELECT create_hypertable('ais_static', by_range('time', INTERVAL '7 days'));
CREATE INDEX ais_static_mmsi_time ON ais_static (mmsi, time DESC);
CREATE INDEX ais_static_imo ON ais_static (imo) WHERE imo IS NOT NULL;
CREATE TRIGGER ais_static_append_only BEFORE UPDATE OR DELETE ON ais_static
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ── Jobs (the Postgres bus shared with the Python worker, Q4) ───────────────
CREATE TABLE jobs (
  id         text PRIMARY KEY CHECK (id ~ '^job_[0-9A-HJKMNP-TV-Z]{26}$'),
  kind       text NOT NULL,
  payload    jsonb NOT NULL DEFAULT '{}',
  status     text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed')),
  attempts   integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 8,
  run_after  timestamptz NOT NULL DEFAULT now(),
  locked_by  text,
  locked_at  timestamptz,
  result     jsonb,
  error      text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX jobs_claimable ON jobs (kind, run_after) WHERE status = 'queued';

-- ── Audit log: hash-chained, insert-only (Q27) ─────────────────────────────
CREATE TABLE audit_events (
  seq       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at        timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor     text NOT NULL,
  action    text NOT NULL,
  subject   text,
  details   jsonb NOT NULL DEFAULT '{}',
  prev_hash bytea NOT NULL,
  hash      bytea NOT NULL
);

CREATE OR REPLACE FUNCTION audit_chain() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE last bytea;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('audit_events_chain'));
  SELECT hash INTO last FROM audit_events ORDER BY seq DESC LIMIT 1;
  NEW.prev_hash := coalesce(last, '\x00'::bytea);
  NEW.hash := sha256(
    NEW.prev_hash
    || convert_to(
         to_char(NEW.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' ||
         NEW.actor || '|' || NEW.action || '|' || coalesce(NEW.subject, '') || '|' ||
         NEW.details::text,
         'UTF8'));
  RETURN NEW;
END $$;

CREATE TRIGGER audit_events_chain BEFORE INSERT ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_chain();
CREATE OR REPLACE FUNCTION forbid_mutation_always() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% on % is never allowed', TG_OP, TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE TRIGGER audit_events_append_only BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation_always();
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation_always();
