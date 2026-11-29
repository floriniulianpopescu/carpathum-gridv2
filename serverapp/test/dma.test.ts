import { describe, expect, test } from "bun:test";
import { parseDmaTime, parseHeader, parseRow } from "../src/ingest/dma";

const HEADER =
  "# Timestamp,Type of mobile,MMSI,Latitude,Longitude,Navigational status,ROT,SOG,COG,Heading,IMO,Callsign,Name,Ship type,Cargo type,Width,Length,Type of position fixing device,Draught,Destination,ETA,Data source type,A,B,C,D";
const cols = parseHeader(HEADER);
const ROW =
  "26/11/2026 00:12:11,Class A,255814000,54.431608,12.013262,Under way using engine,-0.7,11.4,258.6,257,9357597,CQUR,CORONA SEA,Cargo,Category X,26,187,GPS,5.8,DELBC,26/11/2026 06:00:00,AIS,16,171,9,17";

describe("DMA parsing", () => {
  test("time is parsed as UTC (assumption O10)", () => {
    expect(parseDmaTime("26/11/2026 16:35:57")?.toISOString()).toBe("2026-11-26T16:35:57.000Z");
    expect(parseDmaTime("2026-11-26 16:35:57")).toBeNull();
  });

  test("real row maps to position + static", () => {
    const r = parseRow(ROW, cols);
    expect(r.kind).toBe("row");
    if (r.kind !== "row") return;
    expect(r.position).toMatchObject({
      mmsi: 255814000,
      lat: 54.431608,
      lon: 12.013262,
      sog_kn: 11.4,
      cog_deg: 258.6,
      heading_deg: 257,
      nav_status: 0,
      rot: -0.7,
      source_id: "src_dma",
    });
    expect(r.staticData).toMatchObject({
      imo: 9357597,
      name: "CORONA SEA",
      callsign: "CQUR",
      ship_type_text: "Cargo",
      draught_m: 5.8,
      dim_a: 16,
      dim_b: 171,
      destination: "DELBC",
    });
  });

  test("'Unknown' and empty values become null", () => {
    const line =
      "26/11/2026 00:24:22,Class A,219000775,56.7,8.2,Unknown value,,,,,Unknown,Unknown,Unknown,Undefined,,,,Undefined,,Unknown,,AIS,,,,";
    const r = parseRow(line, cols);
    expect(r.kind).toBe("row");
    if (r.kind !== "row") return;
    expect(r.position).toMatchObject({
      sog_kn: null,
      cog_deg: null,
      heading_deg: null,
      rot: null,
      nav_status: 15,
    });
    expect(r.staticData).toMatchObject({
      imo: null,
      name: null,
      callsign: null,
      ship_type_text: null,
      draught_m: null,
      destination: null,
      dim_a: null,
    });
  });

  test("skips base stations, AtoN, bad positions, outside bbox and outside time", () => {
    expect(parseRow(ROW.replace("Class A", "Base Station"), cols)).toEqual({
      kind: "skip",
      reason: "mobile",
    });
    expect(parseRow(ROW.replace("54.431608,12.013262", "91,181"), cols)).toEqual({
      kind: "skip",
      reason: "position",
    });
    expect(parseRow(ROW, cols, { minLon: 14, minLat: 54, maxLon: 17, maxLat: 56 })).toEqual({
      kind: "skip",
      reason: "outside",
    });
    expect(parseRow(ROW, cols, undefined, new Date("2026-11-26T01:00:00Z"))).toEqual({
      kind: "skip",
      reason: "time",
    });
  });

  test("static key changes when draught changes (rule R02 input)", () => {
    const a = parseRow(ROW, cols);
    const b = parseRow(ROW.replace(",5.8,", ",9.1,"), cols);
    expect(a.kind === "row" && b.kind === "row" && a.staticKey !== b.staticKey).toBe(true);
  });

  test("header lookup fails loudly on unexpected layout", () => {
    expect(() => parseHeader("# Timestamp,MMSI")).toThrow(/missing column/);
  });
});
