-- 0009: EU designated vessels (Reg. 833/2014 Annex XLII) via the EU Sanctions Map consolidated file.
ALTER TABLE sanctions_list_versions DROP CONSTRAINT sanctions_list_versions_list_id_check;
ALTER TABLE sanctions_list_versions ADD CONSTRAINT sanctions_list_versions_list_id_check
  CHECK (list_id IN ('uk','ofac_sdn','eu_fsf','eu_vessels','opensanctions_demo'));

INSERT INTO sources (id, name, kind, licence, commercial_use, raw_redistribution, demo_only, attribution, url, notes) VALUES
 ('src_eu_vessels', 'EU designated vessels (Reg. 833/2014 Annex XLII), EU Sanctions Map consolidated file', 'sanctions',
  'EU reuse policy assumed (Commission Decision 2011/833/EU) - to verify', true, true, false,
  'Source: EU Sanctions Map (sanctionsmap.eu); legal basis Council Regulation (EU) No 833/2014, Annex XLII',
  'https://www.sanctionsmap.eu',
  'Convenience consolidation; the legal reference is the Official Journal. Freshness = file Last-Modified.');
