-- 0011: illustrative demo data and the demo scenario (SPEC §1.3).
-- Illustrative data is constructed, labelled, and used ONLY when an illustrative vessel is assessed.

INSERT INTO sources (id, name, kind, licence, commercial_use, raw_redistribution, demo_only, attribution, url, notes) VALUES
 ('src_illustrative', 'Illustrative scenario data (constructed)', 'ais', 'Carpathum (constructed)', true, true, true,
  'Illustrative scenario: constructed data, not an observation', NULL,
  'Constructed AIS, detections and interference cells for the demo cases. MMSIs 8000000xx (no real ship can hold MID 800); no IMO numbers.');

-- Illustrative interference cells use ruleset_version 'illustrative' and are excluded from real lookups.

CREATE TABLE demo_cases (
  scenario         text NOT NULL,
  ordinal          integer NOT NULL,
  label            text NOT NULL,
  vessel_id        text NOT NULL REFERENCES vessels(id),
  assessment_id    text NOT NULL REFERENCES assessments(id),
  expected_verdict text NOT NULL,
  illustrative     boolean NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scenario, ordinal)
);
