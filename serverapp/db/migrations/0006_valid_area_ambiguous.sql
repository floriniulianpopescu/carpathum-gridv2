-- 0006: real valid-data area per scene (from the imagery dataMask, not the STAC footprint),
-- and 'ambiguous_association' for nearby unmatched radar/AIS pairs that are probably one ship.

ALTER TABLE scenes ADD COLUMN valid_area geometry(MultiPolygon, 4326);
CREATE INDEX scenes_valid_area ON scenes USING gist (valid_area);

ALTER TABLE matches DROP CONSTRAINT matches_undetermined_reason_check;
ALTER TABLE matches ADD CONSTRAINT matches_undetermined_reason_check
  CHECK (undetermined_reason IN ('below_resolution','near_shore','image_edge','no_reliable_ais','no_ais_reception','ambiguous_association'));
