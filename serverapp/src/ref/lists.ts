/** Sanctions list ids → source registry ids and display labels. */
export const LIST_SOURCE: Record<string, string> = {
  uk: "src_uk_sanctions",
  ofac_sdn: "src_ofac_sdn",
  eu_vessels: "src_eu_vessels",
  eu_fsf: "src_eu_fsf",
  opensanctions_demo: "src_opensanctions",
};

export const LIST_LABEL: Record<string, string> = {
  uk: "UK",
  ofac_sdn: "OFAC SDN",
  eu_vessels: "EU (Reg. 833/2014 Annex XLII)",
  eu_fsf: "EU financial sanctions",
  opensanctions_demo: "OpenSanctions (demo)",
};

export function listSource(listId: string): string {
  const s = LIST_SOURCE[listId];
  if (!s) throw new Error(`unknown sanctions list ${listId}`);
  return s;
}
