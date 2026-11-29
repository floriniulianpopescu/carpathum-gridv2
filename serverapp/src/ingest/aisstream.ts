/**
 * aisstream.io message parsing (source src_aisstream, licence unverified → demo_only).
 * Pure functions so they can be unit-tested without a socket.
 *
 * AIS "not available" sentinels (ITU-R M.1371): SOG 102.3, COG 360, heading 511,
 * lon 181, lat 91. They are stored as NULL, never as numbers.
 */

export interface PositionRow {
  time: Date;
  mmsi: number;
  lon: number;
  lat: number;
  sog_kn: number | null;
  cog_deg: number | null;
  heading_deg: number | null;
  nav_status: number | null;
  rot: number | null;
  accuracy: boolean | null;
  source_id: "src_aisstream";
  receiver: string | null;
  raw: unknown;
}

export interface StaticRow {
  time: Date;
  mmsi: number;
  imo: number | null;
  name: string | null;
  callsign: string | null;
  ship_type: number | null;
  destination: string | null;
  eta: string | null;
  draught_m: number | null;
  dim_a: number | null;
  dim_b: number | null;
  dim_c: number | null;
  dim_d: number | null;
  source_id: "src_aisstream";
  raw: unknown;
}

export type Parsed =
  | { kind: "position"; row: PositionRow }
  | { kind: "static"; row: StaticRow }
  | { kind: "ignored"; reason: string };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const t = v.replace(/@+$/g, "").trim(); // AIS pads text with '@'
  return t === "" ? null : t;
};

/** "2026-11-29 00:35:09.123456789 +0000 UTC" → Date (ms precision, UTC). */
export function parseAisstreamTime(s: unknown): Date | null {
  if (typeof s !== "string") return null;
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.(\d+))? \+0000 UTC$/.exec(s.trim());
  if (!m) return null;
  const ms = (m[3] ?? "0").padEnd(3, "0").slice(0, 3);
  const d = new Date(`${m[1]}T${m[2]}.${ms}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function cleanSog(v: unknown): number | null {
  const n = num(v);
  return n === null || n < 0 || n >= 102.3 ? null : n;
}
export function cleanCog(v: unknown): number | null {
  const n = num(v);
  return n === null || n < 0 || n >= 360 ? null : n;
}
export function cleanHeading(v: unknown): number | null {
  const n = num(v);
  return n === null || n < 0 || n > 359 ? null : Math.round(n);
}
export function validLonLat(lon: unknown, lat: unknown): lon is number {
  const x = num(lon);
  const y = num(lat);
  return (
    x !== null &&
    y !== null &&
    x >= -180 &&
    x <= 180 &&
    y >= -90 &&
    y <= 90 &&
    !(x === 0 && y === 0)
  );
}
const cleanImo = (v: unknown): number | null => {
  const n = num(v);
  return n !== null && n >= 1000000 && n <= 9999999 ? n : null;
};
const dim = (v: unknown): number | null => {
  const n = num(v);
  return n === null || n <= 0 ? null : n;
};

const POSITION_TYPES = [
  "PositionReport",
  "StandardClassBPositionReport",
  "ExtendedClassBPositionReport",
] as const;

export function parseMessage(msg: unknown, receivedAt: Date = new Date()): Parsed {
  if (!isObj(msg)) return { kind: "ignored", reason: "not an object" };
  const type = msg.MessageType;
  const meta = isObj(msg.MetaData) ? msg.MetaData : {};
  const body = isObj(msg.Message) ? msg.Message : {};
  const mmsi = num(meta.MMSI);
  if (mmsi === null || mmsi < 100000000 || mmsi > 999999999)
    return { kind: "ignored", reason: "bad mmsi" };
  const time = parseAisstreamTime(meta.time_utc) ?? receivedAt;

  if (typeof type === "string" && (POSITION_TYPES as readonly string[]).includes(type)) {
    const p = body[type];
    if (!isObj(p)) return { kind: "ignored", reason: "missing body" };
    if (p.Valid === false) return { kind: "ignored", reason: "invalid flag" };
    if (!validLonLat(p.Longitude, p.Latitude)) return { kind: "ignored", reason: "no position" };
    return {
      kind: "position",
      row: {
        time,
        mmsi,
        lon: p.Longitude as number,
        lat: p.Latitude as number,
        sog_kn: cleanSog(p.Sog),
        cog_deg: cleanCog(p.Cog),
        heading_deg: cleanHeading(p.TrueHeading),
        nav_status: type === "PositionReport" ? num(p.NavigationalStatus) : null,
        rot: type === "PositionReport" ? num(p.RateOfTurn) : null,
        accuracy: typeof p.PositionAccuracy === "boolean" ? p.PositionAccuracy : null,
        source_id: "src_aisstream",
        receiver: null,
        raw: msg,
      },
    };
  }

  if (type === "ShipStaticData") {
    const s = body.ShipStaticData;
    if (!isObj(s)) return { kind: "ignored", reason: "missing body" };
    const d = isObj(s.Dimension) ? s.Dimension : {};
    const e = isObj(s.Eta) ? s.Eta : null;
    const pad = (n: unknown) => String(num(n) ?? 0).padStart(2, "0");
    return {
      kind: "static",
      row: {
        time,
        mmsi,
        imo: cleanImo(s.ImoNumber),
        name: str(s.Name),
        callsign: str(s.CallSign),
        ship_type: num(s.Type),
        destination: str(s.Destination),
        eta: e ? `${pad(e.Month)}-${pad(e.Day)}T${pad(e.Hour)}:${pad(e.Minute)}` : null,
        draught_m: (() => {
          const v = num(s.MaximumStaticDraught);
          return v === null || v <= 0 ? null : v;
        })(),
        dim_a: dim(d.A),
        dim_b: dim(d.B),
        dim_c: dim(d.C),
        dim_d: dim(d.D),
        source_id: "src_aisstream",
        raw: msg,
      },
    };
  }

  return { kind: "ignored", reason: `type ${String(type)}` };
}

export interface Box {
  name: string;
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
}

/** "baltic:9.5,53.5,30.5,66;constanta:28.3,43.6,30.4,45.5" → boxes. */
export function parseBoxes(spec: string): Box[] {
  return spec
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((part) => {
      const [name, coords] = part.split(":");
      const n = (coords ?? "").split(",").map(Number);
      if (!name || n.length !== 4 || n.some((x) => !Number.isFinite(x))) {
        throw new Error(`Bad box "${part}", expected name:minLon,minLat,maxLon,maxLat`);
      }
      const [minLon, minLat, maxLon, maxLat] = n as [number, number, number, number];
      if (minLon >= maxLon || minLat >= maxLat) throw new Error(`Box "${name}" has min >= max`);
      return { name, minLon, minLat, maxLon, maxLat };
    });
}

/** aisstream expects [[lat, lon], [lat, lon]] corner pairs. */
export function subscription(apiKey: string, boxes: Box[]): string {
  return JSON.stringify({
    APIKey: apiKey,
    BoundingBoxes: boxes.map((b) => [
      [b.minLat, b.minLon],
      [b.maxLat, b.maxLon],
    ]),
    FilterMessageTypes: [...POSITION_TYPES, "ShipStaticData"],
  });
}

/** WKT MultiPolygon covering all boxes, for coverage_gaps.area. */
export function boxesWkt(boxes: Box[]): string {
  const polys = boxes.map(
    (b) =>
      `((${b.minLon} ${b.minLat},${b.maxLon} ${b.minLat},${b.maxLon} ${b.maxLat},${b.minLon} ${b.maxLat},${b.minLon} ${b.minLat}))`,
  );
  return `MULTIPOLYGON(${polys.join(",")})`;
}
