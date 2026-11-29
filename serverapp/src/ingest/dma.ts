/**
 * Danish Maritime Authority daily AIS archive (source src_dma).
 * http://aisdata.ais.dk/  files aisdk-YYYY-MM-DD.zip containing one CSV.
 *
 * Licence: commercial use with attribution; raw redistribution NOT assumed
 * (sources.raw_redistribution = false), so reports show derived evidence only.
 *
 * Assumption O10: timestamps are UTC. The DMA README does not state the zone;
 * daily files span 00:00:00–23:59:58. To be verified against radar detections
 * (a 1 h offset would displace moving ships by kilometres).
 */

/** AIS navigational status text (as written by DMA) → ITU-R M.1371 code. */
export const NAV_STATUS: Record<string, number> = {
  "Under way using engine": 0,
  "At anchor": 1,
  "Not under command": 2,
  "Restricted maneuverability": 3,
  "Constrained by her draught": 4,
  Moored: 5,
  Aground: 6,
  "Engaged in fishing": 7,
  "Under way sailing": 8,
  "Reserved for future amendment [HSC]": 9,
  "Reserved for future amendment [WIG]": 10,
  "Power-driven vessel towing astern": 11,
  "Power-driven vessel pushing ahead or towing alongside": 12,
  "Reserved for future use": 13,
  "AIS-SART is active": 14,
  "Unknown value": 15,
};

export interface DmaColumns {
  t: number;
  mobile: number;
  mmsi: number;
  lat: number;
  lon: number;
  nav: number;
  rot: number;
  sog: number;
  cog: number;
  heading: number;
  imo: number;
  callsign: number;
  name: number;
  shipType: number;
  length: number;
  width: number;
  draught: number;
  destination: number;
  eta: number;
  a: number;
  b: number;
  c: number;
  d: number;
}

export function parseHeader(line: string): DmaColumns {
  const cols = line.split(",").map((h) => h.replace(/^#\s*/, "").trim().toLowerCase());
  const find = (...names: string[]): number => {
    for (const n of names) {
      const i = cols.indexOf(n.toLowerCase());
      if (i >= 0) return i;
    }
    throw new Error(`DMA header missing column ${names[0]}: ${line}`);
  };
  return {
    t: find("Timestamp"),
    mobile: find("Type of mobile"),
    mmsi: find("MMSI"),
    lat: find("Latitude"),
    lon: find("Longitude"),
    nav: find("Navigational status"),
    rot: find("ROT"),
    sog: find("SOG"),
    cog: find("COG"),
    heading: find("Heading"),
    imo: find("IMO"),
    callsign: find("Callsign"),
    name: find("Name"),
    shipType: find("Ship type"),
    length: find("Length"),
    width: find("Width"),
    draught: find("Draught"),
    destination: find("Destination"),
    eta: find("ETA"),
    a: find("A", "Size A"),
    b: find("B", "Size B"),
    c: find("C", "Size C"),
    d: find("D", "Size D"),
  };
}

/** "26/11/2026 16:35:57" → Date (UTC, see O10). */
export function parseDmaTime(s: string): Date | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(s);
  if (!m) return null;
  const [dd, mo, yyyy, hh, mi, ss] = m.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const d = new Date(Date.UTC(yyyy, mo - 1, dd, hh, mi, ss));
  return Number.isNaN(d.getTime()) ? null : d;
}

const num = (s: string | undefined): number | null => {
  if (s === undefined || s === "" || s === "Unknown") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};
const text = (s: string | undefined): string | null => {
  if (s === undefined) return null;
  const t = s.trim();
  return t === "" || t === "Unknown" || t === "Undefined" ? null : t;
};

export interface DmaPosition {
  time: Date;
  mmsi: number;
  lon: number;
  lat: number;
  sog_kn: number | null;
  cog_deg: number | null;
  heading_deg: number | null;
  nav_status: number | null;
  rot: number | null;
  accuracy: null;
  source_id: "src_dma";
  receiver: null;
  raw: null;
}

export interface DmaStatic {
  time: Date;
  mmsi: number;
  imo: number | null;
  name: string | null;
  callsign: string | null;
  ship_type: null;
  ship_type_text: string | null;
  destination: string | null;
  eta: string | null;
  draught_m: number | null;
  dim_a: number | null;
  dim_b: number | null;
  dim_c: number | null;
  dim_d: number | null;
  source_id: "src_dma";
  raw: null;
}

export interface Bbox {
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
}

export type RowResult =
  | { kind: "row"; position: DmaPosition; staticData: DmaStatic; staticKey: string }
  | { kind: "skip"; reason: "mobile" | "time" | "mmsi" | "position" | "outside" };

const VESSEL_MOBILES = new Set(["Class A", "Class B"]);

export function parseRow(
  line: string,
  c: DmaColumns,
  bbox?: Bbox,
  from?: Date,
  to?: Date,
): RowResult {
  const f = line.split(",");
  if (!VESSEL_MOBILES.has(f[c.mobile] ?? "")) return { kind: "skip", reason: "mobile" };
  const time = parseDmaTime(f[c.t] ?? "");
  if (!time) return { kind: "skip", reason: "time" };
  if ((from && time < from) || (to && time >= to)) return { kind: "skip", reason: "time" };
  const mmsi = num(f[c.mmsi]);
  if (mmsi === null || mmsi < 100000000 || mmsi > 999999999)
    return { kind: "skip", reason: "mmsi" };
  const lat = num(f[c.lat]);
  const lon = num(f[c.lon]);
  if (
    lat === null ||
    lon === null ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180 ||
    (lat === 0 && lon === 0) ||
    lat === 91 ||
    lon === 181
  ) {
    return { kind: "skip", reason: "position" };
  }
  if (
    bbox &&
    !(lon >= bbox.minLon && lon <= bbox.maxLon && lat >= bbox.minLat && lat <= bbox.maxLat)
  ) {
    return { kind: "skip", reason: "outside" };
  }

  const sog = num(f[c.sog]);
  const cog = num(f[c.cog]);
  const heading = num(f[c.heading]);
  const navText = text(f[c.nav]);
  const imo = num(f[c.imo]);
  const draught = num(f[c.draught]);
  const pos: DmaPosition = {
    time,
    mmsi,
    lon,
    lat,
    sog_kn: sog === null || sog < 0 || sog >= 102.3 ? null : sog,
    cog_deg: cog === null || cog < 0 || cog >= 360 ? null : cog,
    heading_deg: heading === null || heading < 0 || heading > 359 ? null : Math.round(heading),
    nav_status: navText ? (NAV_STATUS[navText] ?? null) : null,
    rot: num(f[c.rot]),
    accuracy: null,
    source_id: "src_dma",
    receiver: null,
    raw: null,
  };
  const dim = (i: number) => {
    const v = num(f[i]);
    return v === null || v <= 0 ? null : v;
  };
  const st: DmaStatic = {
    time,
    mmsi,
    imo: imo !== null && imo >= 1000000 && imo <= 9999999 ? imo : null,
    name: text(f[c.name]),
    callsign: text(f[c.callsign]),
    ship_type: null,
    ship_type_text: text(f[c.shipType]),
    destination: text(f[c.destination]),
    eta: text(f[c.eta]),
    draught_m: draught === null || draught <= 0 ? null : draught,
    dim_a: dim(c.a),
    dim_b: dim(c.b),
    dim_c: dim(c.c),
    dim_d: dim(c.d),
    source_id: "src_dma",
    raw: null,
  };
  // Static data is repeated on every DMA row; store it only when it changes.
  const staticKey = [
    st.imo,
    st.name,
    st.callsign,
    st.ship_type_text,
    st.destination,
    st.eta,
    st.draught_m,
    st.dim_a,
    st.dim_b,
    st.dim_c,
    st.dim_d,
  ].join("|");
  return { kind: "row", position: pos, staticData: st, staticKey };
}
