/**
 * Official sanctions lists → vessel entries (pure parsers).
 *   UK Sanctions List CSV (OGL v3): rows with Designation Type = Ship, one entry per Unique ID.
 *   OFAC SDN CSV (US public domain): SDN_Type = vessel; IMO/MMSI are in the Remarks text;
 *     the CSV does not publish designation dates (listed_on = NULL).
 *   EU FSF: persons/entities only (no vessel listings).
 *   EU designated vessels: Reg. 833/2014 Annex XLII via the EU Sanctions Map consolidated .xlsx
 *     (entry number, name at designation, IMO, date of application, Official Journal link).
 */
import { parseCsv } from "../lib/csv";

export interface SanctionedVessel {
  list_id: "uk" | "ofac_sdn" | "eu_vessels";
  entry_ref: string;
  name: string | null;
  aliases: string[];
  imo: string | null;
  mmsi: string | null;
  flag: string | null;
  previous_flags: string | null;
  ship_type: string | null;
  length_m: number | null;
  regime: string | null;
  listed_on: string | null; // YYYY-MM-DD
  raw: Record<string, string>;
}

/** IMO numbers carry a check digit: sum of first six digits × (7..2), mod 10 = 7th digit. */
export function imoCheckDigitValid(imo: string): boolean {
  if (!/^\d{7}$/.test(imo)) return false;
  let sum = 0;
  for (let i = 0; i < 6; i++) sum += Number(imo[i]) * (7 - i);
  return sum % 10 === Number(imo[6]);
}

const clean = (s: string | undefined): string | null => {
  const t = (s ?? "").trim();
  return t === "" || t === "-0-" ? null : t;
};

export function parseUk(text: string): {
  publisherDate: string | null;
  vessels: SanctionedVessel[];
} {
  const rows = parseCsv(text);
  const m = /Report Date:\s*(\d{2})-([A-Za-z]{3})-(\d{4})/.exec(rows[0]?.[0] ?? "");
  const months: Record<string, string> = {
    Jan: "01",
    Feb: "02",
    Mar: "03",
    Apr: "04",
    May: "05",
    Jun: "06",
    Jul: "07",
    Aug: "08",
    Sep: "09",
    Oct: "10",
    Nov: "11",
    Dec: "12",
  };
  const publisherDate = m ? `${m[3]}-${months[m[2] ?? ""] ?? "01"}-${m[1]}` : null;
  const hdr = rows[1] ?? [];
  const col = (name: string) => {
    const i = hdr.indexOf(name);
    if (i < 0) throw new Error(`UK list: missing column ${name}`);
    return i;
  };
  const c = {
    id: col("Unique ID"),
    name: col("Name 6"),
    nameType: col("Name type"),
    regime: col("Regime Name"),
    type: col("Designation Type"),
    designated: col("Date Designated"),
    imo: col("IMO number"),
    flag: col("Current believed flag of ship"),
    prevFlags: col("Previous flags"),
    shipType: col("Type of ship"),
    length: col("Length of ship"),
  };
  const byId = new Map<string, SanctionedVessel>();
  for (const r of rows.slice(2)) {
    if (r[c.type] !== "Ship") continue;
    const id = clean(r[c.id]);
    if (!id) continue;
    const name = clean(r[c.name]);
    const existing = byId.get(id);
    if (existing) {
      if (name && name !== existing.name && !existing.aliases.includes(name))
        existing.aliases.push(name);
      continue;
    }
    const imoRaw = (clean(r[c.imo]) ?? "").replace(/\D/g, "");
    const d = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(clean(r[c.designated]) ?? "");
    const len = Number.parseFloat(clean(r[c.length]) ?? "");
    const raw: Record<string, string> = {};
    hdr.forEach((h, i) => {
      if (r[i]) raw[h] = r[i] as string;
    });
    byId.set(id, {
      list_id: "uk",
      entry_ref: id,
      name: r[c.nameType] === "Primary name" || r[c.nameType] === "Primary Name" ? name : name,
      aliases: [],
      imo: imoRaw.length === 7 ? imoRaw : null,
      mmsi: null,
      flag: clean(r[c.flag]),
      previous_flags: clean(r[c.prevFlags]),
      ship_type: clean(r[c.shipType]),
      length_m: Number.isFinite(len) ? len : null,
      regime: clean(r[c.regime]),
      listed_on: d ? `${d[3]}-${d[2]}-${d[1]}` : null,
      raw,
    });
  }
  return { publisherDate, vessels: [...byId.values()] };
}

export function parseOfac(text: string): SanctionedVessel[] {
  // sdn.csv has no header: ent_num, SDN_Name, SDN_Type, Program, Title, Call_Sign, Vess_type,
  // Tonnage, GRT, Vess_flag, Vess_owner, Remarks
  const out: SanctionedVessel[] = [];
  for (const r of parseCsv(text)) {
    if ((r[2] ?? "").trim() !== "vessel") continue;
    const remarks = clean(r[11]) ?? "";
    const imo = /IMO (\d{7})/.exec(remarks)?.[1] ?? null;
    const mmsi = /MMSI (\d{9})/.exec(remarks)?.[1] ?? null;
    const aliases = [...remarks.matchAll(/f\.k\.a\. '([^']+)'/g)].map((x) => x[1] as string);
    out.push({
      list_id: "ofac_sdn",
      entry_ref: (r[0] ?? "").trim(),
      name: clean(r[1]),
      aliases,
      imo,
      mmsi,
      flag: clean(r[9]),
      previous_flags: null,
      ship_type: clean(r[6]),
      length_m: null,
      regime: clean(r[3]),
      listed_on: null,
      raw: {
        ent_num: r[0] ?? "",
        name: r[1] ?? "",
        program: r[3] ?? "",
        vess_type: r[6] ?? "",
        vess_flag: r[9] ?? "",
        remarks,
      },
    });
  }
  return out;
}

/** "25.6.2024" → 2024-06-25. Tolerates stray punctuation and "24102025" (ddmmyyyy), with a note. */
export function parseEuDate(raw: string): { date: string | null; note: string | null } {
  const t = raw.trim();
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(t);
  const fmt = (d: string, mo: string, y: string) =>
    `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`;
  if (m) return { date: fmt(m[1] as string, m[2] as string, m[3] as string), note: null };
  const cleaned = t.replace(/[^\d.]/g, "");
  const m2 = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(cleaned);
  if (m2)
    return {
      date: fmt(m2[1] as string, m2[2] as string, m2[3] as string),
      note: `normalised from ${JSON.stringify(raw)}`,
    };
  const m3 = /^(\d{2})(\d{2})(\d{4})$/.exec(cleaned);
  if (m3)
    return {
      date: fmt(m3[1] as string, m3[2] as string, m3[3] as string),
      note: `read as ddmmyyyy from ${JSON.stringify(raw)}`,
    };
  return { date: null, note: `unparsed date ${JSON.stringify(raw)}` };
}

/** Rows from the EU consolidated vessel sheet (first column = Annex XLII entry number). */
export function parseEuVessels(rows: string[][]): SanctionedVessel[] {
  const out: SanctionedVessel[] = [];
  for (const r of rows) {
    const num = (r[0] ?? "").trim();
    if (!/^\d+$/.test(num)) continue;
    const imo = (r[2] ?? "").replace(/\D/g, "");
    const { date, note } = parseEuDate(r[3] ?? "");
    const raw: Record<string, string> = {
      entry: num,
      name: r[1] ?? "",
      imo: r[2] ?? "",
      date_of_application: r[3] ?? "",
      official_journal: r[4] ?? "",
    };
    if (note) raw.date_parse_note = note;
    out.push({
      list_id: "eu_vessels",
      entry_ref: `XLII-${num}`,
      name: clean(r[1]),
      aliases: [],
      imo: imo.length === 7 ? imo : null,
      mmsi: null,
      flag: null,
      previous_flags: null,
      ship_type: null,
      length_m: null,
      regime: "Council Regulation (EU) No 833/2014, Annex XLII",
      listed_on: date,
      raw,
    });
  }
  return out;
}
