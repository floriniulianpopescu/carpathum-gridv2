-- 0004: CFAR evidence fields, detection provenance, land-mask reference source.

-- heading_deg stays NULL for SAR-only detections: the principal axis is 180° ambiguous.
ALTER TABLE detections
  ADD COLUMN axis_deg     real CHECK (axis_deg >= 0 AND axis_deg < 180),
  ADD COLUMN pixels       integer,
  ADD COLUMN peak_db      real,
  ADD COLUMN contrast_db  real,
  ADD COLUMN z            real,
  ADD COLUMN run_id       bigint;

CREATE TABLE detection_runs (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  scene_id      text NOT NULL REFERENCES scenes(id),
  detector      text NOT NULL,          -- e.g. cfar@1:<params sha8>
  params        jsonb NOT NULL,
  landmask      jsonb NOT NULL,         -- source, file sha256, buffer
  tiles_manifest_sha256 text NOT NULL,
  status        text NOT NULL DEFAULT 'running' CHECK (status IN ('running','done','failed')),
  detections    integer NOT NULL DEFAULT 0,
  started_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz,
  error         text
);
CREATE UNIQUE INDEX detection_runs_once ON detection_runs (scene_id, detector) WHERE status = 'done';
ALTER TABLE detections ADD CONSTRAINT detections_run_fk FOREIGN KEY (run_id) REFERENCES detection_runs(id);

INSERT INTO sources (id, name, kind, licence, commercial_use, raw_redistribution, demo_only, attribution, url, notes) VALUES
 ('src_naturalearth', 'Natural Earth 10m land (v5.1.2)', 'registry', 'Public domain', true, true, false,
  'Made with Natural Earth', 'https://www.naturalearthdata.com', 'Coarse coastline (1:10M); used only as a land mask with a buffer');
