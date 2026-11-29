import { describe, expect, test } from "bun:test";
import {
  boxesWkt,
  parseAisstreamTime,
  parseBoxes,
  parseMessage,
  subscription,
} from "../src/ingest/aisstream";

const meta = {
  MMSI: 219000001,
  ShipName: "TEST",
  latitude: 55.1,
  longitude: 15.2,
  time_utc: "2026-11-22 05:07:11.870420123 +0000 UTC",
};

describe("parseAisstreamTime", () => {
  test("parses nanosecond timestamps to UTC ms", () => {
    expect(parseAisstreamTime(meta.time_utc)?.toISOString()).toBe("2026-11-22T05:07:11.870Z");
  });
  test("parses without fraction", () => {
    expect(parseAisstreamTime("2026-11-22 05:07:11 +0000 UTC")?.toISOString()).toBe(
      "2026-11-22T05:07:11.000Z",
    );
  });
  test("rejects other formats", () => {
    expect(parseAisstreamTime("2026-11-22T05:07:11Z")).toBeNull();
    expect(parseAisstreamTime(42)).toBeNull();
  });
});

describe("parseMessage", () => {
  test("class A position report", () => {
    const r = parseMessage({
      MessageType: "PositionReport",
      MetaData: meta,
      Message: {
        PositionReport: {
          Valid: true,
          Latitude: 55.1,
          Longitude: 15.2,
          Sog: 12.3,
          Cog: 87.5,
          TrueHeading: 88,
          NavigationalStatus: 0,
          RateOfTurn: 0,
          PositionAccuracy: true,
        },
      },
    });
    expect(r.kind).toBe("position");
    if (r.kind !== "position") return;
    expect(r.row).toMatchObject({
      mmsi: 219000001,
      lon: 15.2,
      lat: 55.1,
      sog_kn: 12.3,
      cog_deg: 87.5,
      heading_deg: 88,
      nav_status: 0,
      source_id: "src_aisstream",
    });
    expect(r.row.time.toISOString()).toBe("2026-11-22T05:07:11.870Z");
  });

  test("not-available sentinels become null, never numbers", () => {
    const r = parseMessage({
      MessageType: "StandardClassBPositionReport",
      MetaData: meta,
      Message: {
        StandardClassBPositionReport: {
          Valid: true,
          Latitude: 55.1,
          Longitude: 15.2,
          Sog: 102.3,
          Cog: 360,
          TrueHeading: 511,
        },
      },
    });
    expect(r.kind).toBe("position");
    if (r.kind !== "position") return;
    expect(r.row.sog_kn).toBeNull();
    expect(r.row.cog_deg).toBeNull();
    expect(r.row.heading_deg).toBeNull();
    expect(r.row.nav_status).toBeNull();
  });

  test("drops reports without a usable position (181/91 and 0,0)", () => {
    for (const [lon, lat] of [
      [181, 91],
      [0, 0],
    ]) {
      const r = parseMessage({
        MessageType: "PositionReport",
        MetaData: meta,
        Message: { PositionReport: { Valid: true, Latitude: lat, Longitude: lon } },
      });
      expect(r).toEqual({ kind: "ignored", reason: "no position" });
    }
  });

  test("drops bad MMSI and unknown types", () => {
    expect(
      parseMessage({ MessageType: "PositionReport", MetaData: { ...meta, MMSI: 12 }, Message: {} })
        .kind,
    ).toBe("ignored");
    expect(
      parseMessage({ MessageType: "SafetyBroadcastMessage", MetaData: meta, Message: {} }).kind,
    ).toBe("ignored");
    expect(parseMessage("nope").kind).toBe("ignored");
  });

  test("static data: trims '@' padding, rejects bad IMO, keeps draught and dims", () => {
    const r = parseMessage({
      MessageType: "ShipStaticData",
      MetaData: meta,
      Message: {
        ShipStaticData: {
          ImoNumber: 123,
          Name: "NORDIC STAR@@@@",
          CallSign: "OXAB2",
          Type: 80,
          Destination: "FOR ORDERS@@",
          MaximumStaticDraught: 14.2,
          Dimension: { A: 200, B: 50, C: 22, D: 22 },
          Eta: { Month: 11, Day: 30, Hour: 6, Minute: 0 },
        },
      },
    });
    expect(r.kind).toBe("static");
    if (r.kind !== "static") return;
    expect(r.row).toMatchObject({
      imo: null,
      name: "NORDIC STAR",
      destination: "FOR ORDERS",
      draught_m: 14.2,
      dim_a: 200,
      dim_b: 50,
      ship_type: 80,
      eta: "11-30T06:00",
    });
  });
});

describe("boxes and subscription", () => {
  const boxes = parseBoxes("baltic:9.5,53.5,30.5,66;cs:28.3,43.6,30.4,45.5");
  test("parses boxes", () => {
    expect(boxes).toHaveLength(2);
    expect(boxes[1]).toEqual({
      name: "cs",
      minLon: 28.3,
      minLat: 43.6,
      maxLon: 30.4,
      maxLat: 45.5,
    });
  });
  test("rejects malformed boxes", () => {
    expect(() => parseBoxes("x:1,2,3")).toThrow();
    expect(() => parseBoxes("x:5,5,1,1")).toThrow();
  });
  test("subscription uses [lat, lon] corner order", () => {
    const s = JSON.parse(subscription("k", boxes));
    expect(s.BoundingBoxes[0]).toEqual([
      [53.5, 9.5],
      [66, 30.5],
    ]);
    expect(s.FilterMessageTypes).toContain("ShipStaticData");
  });
  test("WKT is a closed multipolygon in lon/lat", () => {
    expect(boxesWkt(boxes.slice(1, 2))).toBe(
      "MULTIPOLYGON(((28.3 43.6,30.4 43.6,30.4 45.5,28.3 45.5,28.3 43.6)))",
    );
  });
});
