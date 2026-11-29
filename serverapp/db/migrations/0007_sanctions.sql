-- 0007: versioned sanctions lists (SPEC §3, §4). Every download is its own version;
-- assessments record which versions they used (manifest.sanctions_list_versions).

CREATE TABLE sanctions_list_versions (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  list_id      text NOT NULL CHECK (list_id IN ('uk','ofac_sdn','eu_fsf','opensanctions_demo')),
  source_id    text NOT NULL REFERENCES sources(id),
  version      text NOT NULL,              -- '<publisher date or fetch date>:<sha256[:12]>'
  publisher_date date,
  fetched_at   timestamptz NOT NULL,
  file_sha256  text NOT NULL,
  vessel_count integer NOT NULL,
  notes        text,
  UNIQUE (list_id, file_sha256)
);

CREATE TABLE sanctions_vessels (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  list_version  bigint NOT NULL REFERENCES sanctions_list_versions(id),
  list_id       text NOT NULL,
  entry_ref     text NOT NULL,             -- UK Unique ID / OFAC ent_num
  name          text,
  aliases       text[] NOT NULL DEFAULT '{}',
  imo           char(7),
  mmsi          char(9),
  flag          text,
  previous_flags text,
  ship_type     text,
  length_m      real,
  regime        text,
  listed_on     date,                      -- NULL when the list does not publish it (OFAC CSV)
  raw           jsonb NOT NULL
);
CREATE INDEX sanctions_vessels_imo ON sanctions_vessels (imo) WHERE imo IS NOT NULL;
CREATE INDEX sanctions_vessels_mmsi ON sanctions_vessels (mmsi) WHERE mmsi IS NOT NULL;
CREATE TRIGGER sanctions_vessels_append_only BEFORE UPDATE OR DELETE ON sanctions_vessels
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
