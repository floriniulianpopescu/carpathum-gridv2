-- 0008: assessments and evidence (SPEC §8, Q9, Q16). An assessment is immutable once 'done';
-- re-running creates a new assessment that `replays` the old one.

CREATE TABLE assessments (
  id              text PRIMARY KEY CHECK (id ~ '^asm_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id          text NOT NULL,                 -- tenancy (RLS when orgs land); 'org_demo' today
  vessel_id       text NOT NULL REFERENCES vessels(id),
  window_from     timestamptz NOT NULL,
  window_to       timestamptz NOT NULL,
  status          text NOT NULL CHECK (status IN ('queued','running','done','failed')),
  verdict         jsonb,
  data_coverage   jsonb NOT NULL DEFAULT '[]',
  limitations     jsonb NOT NULL DEFAULT '[]',
  error_rates     jsonb NOT NULL DEFAULT '[]',
  manifest        jsonb,
  manifest_sha256 text,
  supersedes      text REFERENCES assessments(id),
  replays         text REFERENCES assessments(id),
  replay_diff     jsonb,
  illustrative    boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  completed_at    timestamptz,
  failure         jsonb,
  CHECK (window_to > window_from)
);
CREATE INDEX assessments_vessel ON assessments (vessel_id, created_at DESC);
CREATE INDEX assessments_manifest ON assessments (manifest_sha256) WHERE status = 'done';

-- Done assessments never change.
CREATE OR REPLACE FUNCTION assessments_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status = 'done' THEN
    RAISE EXCEPTION 'assessment % is immutable', OLD.id USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER assessments_immutable BEFORE UPDATE OR DELETE ON assessments
  FOR EACH ROW EXECUTE FUNCTION assessments_immutable();

CREATE TABLE evidence_items (
  id                   text PRIMARY KEY CHECK (id ~ '^evd_[0-9A-HJKMNP-TV-Z]{26}$'),
  assessment_id        text NOT NULL REFERENCES assessments(id),
  ordinal              integer NOT NULL,
  rule_id              text NOT NULL CHECK (rule_id ~ '^R(0[1-9]|1[0-9]|2[0-2])$'),
  rule_version         text NOT NULL,
  template             text NOT NULL,
  title                text NOT NULL,
  polarity             text NOT NULL CHECK (polarity IN ('incriminating','exculpatory','neutral')),
  strength             text NOT NULL CHECK (strength IN ('weak','moderate','strong')),
  compliance           boolean NOT NULL,
  time_from            timestamptz,
  time_to              timestamptz,
  geometry             geometry(Point, 4326),
  text                 text NOT NULL,
  params               jsonb NOT NULL,
  innocent_explanations jsonb NOT NULL,
  neighbour_test       jsonb,
  sources              text[] NOT NULL,
  scene_id             text REFERENCES scenes(id),
  detection_ids        text[] NOT NULL DEFAULT '{}',
  illustrative         boolean NOT NULL DEFAULT false,
  UNIQUE (assessment_id, ordinal)
);
CREATE TRIGGER evidence_items_append_only BEFORE UPDATE OR DELETE ON evidence_items
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
