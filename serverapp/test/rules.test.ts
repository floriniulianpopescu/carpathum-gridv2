import { describe, expect, test } from "bun:test";
import { destination } from "../src/geo/geodesy";
import type { AisFix } from "../src/geo/interpolate";
import { decide } from "../src/policy/v1";
import type { AssessmentContext, CellState, NeighbourTrack } from "../src/rules/context";
import { CATALOGUE, evaluate } from "../src/rules/rules";
import type { Evidence } from "../src/rules/types";
import { BANNED, render, summary } from "../src/wording/en";

const T0 = Date.parse("2026-11-26T12:00:00Z");
const MIN = 60_000;

/** Straight track, one fix per `stepS` (default 60 s); `silent` = [fromMin, toMin) with no fixes. */
function trackFrom(
  lon: number,
  lat: number,
  minutes: number,
  silent: [number, number] | null = null,
  cog = 90,
  sog = 10,
  t0 = T0,
  stepS = 60,
): AisFix[] {
  const out: AisFix[] = [];
  for (let s = 0; s <= minutes * 60; s += stepS) {
    const m = s / 60;
    if (silent && m >= silent[0] && m < silent[1]) continue;
    const p = destination({ lon, lat }, cog, sog * 0.514444 * s);
    out.push({ ...p, t: t0 + s * 1000, sogKn: sog, cogDeg: cog });
  }
  return out;
}
/** Class A under way: a fix every 10 s (steady own reception). */
const dense = (
  lon: number,
  lat: number,
  minutes: number,
  silent: [number, number] | null = null,
  cog = 90,
  sog = 10,
) => trackFrom(lon, lat, minutes, silent, cog, sog, T0, 10);

function ctx(over: Partial<AssessmentContext> = {}): AssessmentContext {
  return {
    vessel: {
      id: "vsl_X",
      mmsi: 219000001,
      imo: null,
      names: ["TEST"],
      lengthM: 120,
      shipType: "Cargo",
      illustrative: false,
    },
    window: { from: T0, to: T0 + 180 * MIN },
    track: trackFrom(15.5, 55.2, 180),
    trackSources: ["src_dma"],
    neighbours: [],
    cells: [],
    cellsRulesetVersion: null,
    observations: [],
    darkDetections: [],
    sanctions: [],
    sanctionsVersions: {},
    ourCoverageGaps: [],
    recordedAreas: [
      { sourceId: "src_dma", minLon: 13.5, minLat: 54.0, maxLon: 17.5, maxLat: 56.6 },
    ],
    land: [],
    unavailable: [],
    ...over,
  };
}

const neighbours = (n: number, silent: [number, number] | null): NeighbourTrack[] =>
  // Parallel traffic ~1 km apart, same course and speed: stays within reception and neighbour radius.
  Array.from({ length: n }, (_, i) => ({
    mmsi: 230000000 + i,
    fixes: trackFrom(15.5, 55.2 + 0.01 * (i + 1), 180, silent, 90),
    sanctions: [],
  }));

const cellAround = (lon: number, lat: number, state: CellState["state"]): CellState[] =>
  Array.from({ length: 4 }, (_, h) => ({
    windowStart: T0 + h * 3_600_000,
    state,
    aircraftN: 20,
    ring: [
      [lon - 0.5, lat - 0.3],
      [lon + 0.8, lat - 0.3],
      [lon + 0.8, lat + 0.4],
      [lon - 0.5, lat + 0.4],
      [lon - 0.5, lat - 0.3],
    ],
  }));

const rules = (es: Evidence[]) => es.map((e) => `${e.ruleId}:${e.polarity}`).sort();

describe("R04 / R21 / jamming victim", () => {
  test("gap with good reception, no interference, neighbours fine → R04 incriminating", () => {
    const r = evaluate(
      ctx({
        track: dense(15.5, 55.2, 180, [60, 120]),
        neighbours: neighbours(4, null),
        cells: cellAround(15.5, 55.2, "clean"),
      }),
    );
    expect(rules(r.evidence)).toEqual(["R04:incriminating"]);
    expect(r.evidence[0]?.innocentExplanations.find((x) => x.id === "jamming")?.status).toBe(
      "ruled_out",
    );
  });

  test("gap inside jammed cell, neighbours also silent → R04 exculpatory (victim)", () => {
    const r = evaluate(
      ctx({
        track: dense(15.5, 55.2, 180, [60, 120]),
        neighbours: [
          ...neighbours(3, [55, 125]),
          ...neighbours(3, null).map((n) => ({
            ...n,
            mmsi: n.mmsi + 50,
            fixes: n.fixes.map((f) => ({ ...f, lat: f.lat + 0.005 })),
          })),
        ],
        cells: cellAround(15.5, 55.2, "jammed"),
      }),
    );
    expect(rules(r.evidence)).toEqual(["R04:exculpatory"]);
    expect(r.evidence[0]?.neighbourTest?.result).toBe("shared");
  });

  test("gap inside jammed cell while neighbours are fine → R21", () => {
    const r = evaluate(
      ctx({
        track: dense(15.5, 55.2, 180, [60, 120]),
        neighbours: neighbours(4, null),
        cells: cellAround(15.5, 55.2, "jammed"),
      }),
    );
    expect(rules(r.evidence)).toEqual(["R21:incriminating"]);
  });

  test("gap where reception is not shown → no evidence, a limitation", () => {
    const r = evaluate(
      ctx({ track: dense(15.5, 55.2, 180, [60, 120]), neighbours: neighbours(1, null) }),
    );
    expect(r.evidence).toEqual([]);
    expect(r.limitations.map((l) => l.code)).toContain("gap_without_shown_reception");
  });

  test("our own outage overlapping the gap → never evidence", () => {
    const r = evaluate(
      ctx({
        track: dense(15.5, 55.2, 180, [60, 120]),
        neighbours: neighbours(4, null),
        ourCoverageGaps: [
          { sourceId: "src_dma", from: T0 + 50 * MIN, to: T0 + 130 * MIN, reason: "outage" },
        ],
      }),
    );
    expect(r.evidence).toEqual([]);
    expect(r.limitations.map((l) => l.code)).toContain("our_outage_overlaps_gap");
  });
});

describe("open-ended silences", () => {
  test("track ends inside the window with reception along its likely path → R04 (silent until window end)", () => {
    const r = evaluate(ctx({ track: dense(15.5, 55.2, 100), neighbours: neighbours(4, null) }));
    expect(r.evidence.map((e) => e.template)).toEqual(["R04.silent_until_window_end"]);
  });
  test("reception only near the last position, not along the likely path → only the covered part counts", () => {
    // Neighbours stop being received after minute 120: the silence (from minute 100) is evaluated only until ~120.
    const nbs = neighbours(4, null).map((n) => ({
      ...n,
      fixes: n.fixes.filter((f) => f.t <= T0 + 120 * MIN),
    }));
    const r = evaluate(ctx({ track: dense(15.5, 55.2, 100), neighbours: nbs }));
    const e = r.evidence.find((x) => x.template === "R04.silent_until_window_end");
    expect(e?.params.then_left_reception).toBe(true);
    expect(Number(e?.params.gap_minutes)).toBeLessThanOrEqual(40);
    expect(Number(e?.params.received_nearby)).toBeGreaterThanOrEqual(3); // minimum over the evaluated part only
  });
  test("reception lost almost immediately after the last fix → limitation only", () => {
    const nbs = neighbours(4, null).map((n) => ({
      ...n,
      fixes: n.fixes.filter((f) => f.t <= T0 + 85 * MIN),
    }));
    const r = evaluate(ctx({ track: dense(15.5, 55.2, 100), neighbours: nbs }));
    expect(r.evidence).toEqual([]);
    expect(r.limitations.map((l) => l.code)).toContain("gap_without_shown_reception");
  });
  test("track ends heading out of the recorded area → limitation, never evidence", () => {
    const r = evaluate(
      ctx({
        track: dense(17.3, 55.2, 100),
        neighbours: neighbours(4, null).map((n) => ({
          ...n,
          fixes: n.fixes.map((f) => ({ ...f, lon: f.lon + 1.8 })),
        })),
      }),
    );
    expect(r.evidence).toEqual([]);
    expect(r.limitations.map((l) => l.code)).toContain("left_recorded_area");
  });
});

describe("gap exclusions", () => {
  test("reception of the vessel itself fading before the silence → limitation, never R04", () => {
    const fading = dense(15.5, 55.2, 180, [60, 120]).filter(
      (f) => !(f.t > T0 + 30 * MIN && f.t < T0 + 60 * MIN && ((f.t - T0) / 1000) % 300 !== 0),
    ); // 1 fix / 5 min before the silence
    const r = evaluate(
      ctx({
        track: fading,
        neighbours: neighbours(4, null),
        cells: cellAround(15.5, 55.2, "clean"),
      }),
    );
    expect(r.evidence).toEqual([]);
    expect(r.limitations.map((l) => l.code)).toContain("gap_after_fading_reception");
  });
  test("patchy reception (neighbours only received now and then) does not count", () => {
    const patchy = neighbours(4, null).map((n) => ({
      ...n,
      fixes: n.fixes.filter((_, i) => i % 20 === 0),
    })); // one fix / 20 min
    const r = evaluate(
      ctx({
        track: dense(15.5, 55.2, 180, [60, 120]),
        neighbours: patchy,
        cells: cellAround(15.5, 55.2, "clean"),
      }),
    );
    expect(r.evidence).toEqual([]);
    expect(r.limitations.map((l) => l.code)).toContain("gap_without_shown_reception");
  });
  test("leisure or small craft → limitation, never R04", () => {
    for (const vessel of [
      { shipType: "Pleasure", lengthM: 12 },
      { shipType: "Cargo", lengthM: 20 },
    ]) {
      const r = evaluate(
        ctx({
          vessel: { ...ctx().vessel, ...vessel },
          track: dense(15.5, 55.2, 180, [60, 120]),
          neighbours: neighbours(4, null),
        }),
      );
      expect(r.evidence).toEqual([]);
      expect(r.limitations.map((l) => l.code)).toContain("gap_small_or_leisure_craft");
    }
  });
  test("silence next to shore (port) → limitation, never R04", () => {
    const land: [number, number][][] = [
      [
        [15.49, 55.19],
        [15.51, 55.19],
        [15.51, 55.199],
        [15.49, 55.199],
        [15.49, 55.19],
      ],
    ];
    const r = evaluate(
      ctx({
        track: trackFrom(15.5, 55.2, 180, [60, 120], 0, 0, T0, 10),
        neighbours: neighbours(4, null),
        land,
      }),
    );
    expect(r.evidence).toEqual([]);
    expect(r.limitations.map((l) => l.code)).toContain("gap_near_shore");
  });
});

describe("R05 / R06", () => {
  const jumpy = (lon: number, lat: number) => {
    const t = trackFrom(lon, lat, 60);
    const target = { lon: 20.33, lat: 54.89 }; // e.g. an airport
    return t.map((f, i) => (i === 30 ? { ...f, ...target } : f));
  };
  test("lone jump → R05", () => {
    const r = evaluate(
      ctx({
        window: { from: T0, to: T0 + 60 * MIN },
        track: jumpy(15.5, 55.2),
        neighbours: neighbours(3, null),
      }),
    );
    expect(rules(r.evidence).filter((x) => x.startsWith("R05") || x.startsWith("R06"))).toEqual([
      "R05:incriminating",
      "R05:incriminating",
    ]);
  });
  test("several unrelated vessels jump to the same point → R06 exculpatory", () => {
    const nbs = [0, 1, 2].map((i) => ({
      mmsi: 240000000 + i,
      fixes: jumpy(15.52 + i * 0.02, 55.22),
      sanctions: [],
    }));
    const r = evaluate(
      ctx({ window: { from: T0, to: T0 + 60 * MIN }, track: jumpy(15.5, 55.2), neighbours: nbs }),
    );
    expect(rules(r.evidence).filter((x) => x.startsWith("R0"))).toContain("R06:exculpatory");
    expect(rules(r.evidence)).not.toContain("R05:incriminating");
  });
});

describe("imagery and compliance rules", () => {
  test("radar contradiction → R08 incriminating; radar match → R08 exculpatory", () => {
    const obs = (cls: "matched" | "fake_position") => ({
      sceneId: "scn_1",
      imageTime: T0 + 30 * MIN,
      class: cls,
      reason: null,
      detectionId: cls === "matched" ? "det_1" : null,
      distanceM: 40,
      aisPosition: { lon: 15.6, lat: 55.2 },
      radarLengthM: 120,
      aisLengthM: 120,
      interpMethod: "great_circle",
      illustrative: false,
    });
    expect(rules(evaluate(ctx({ observations: [obs("fake_position")] })).evidence)).toEqual([
      "R08:incriminating",
    ]);
    expect(rules(evaluate(ctx({ observations: [obs("matched")] })).evidence)).toEqual([
      "R08:exculpatory",
    ]);
  });

  test("no imagery in window is a stated limitation", () => {
    expect(evaluate(ctx()).limitations.map((l) => l.code)).toContain("no_imagery_in_window");
  });

  test("dark target alongside a slow vessel → R01; alongside a fast vessel → nothing", () => {
    const slow = trackFrom(15.5, 55.2, 180, null, 90, 0.5);
    const near = destination(slow[30] as AisFix, 0, 300);
    const dark = [
      {
        sceneId: "scn_1",
        detectionId: "det_9",
        imageTime: T0 + 30 * MIN,
        position: near,
        lengthM: 180,
        illustrative: false,
      },
    ];
    const r01 = evaluate(ctx({ track: slow, darkDetections: dark })).evidence;
    expect(rules(r01)).toEqual(["R01:incriminating"]);
    // 180 m radar target: a tug/pilot boat is ruled out; 63 m could be a ~43 m tug (O13 spread).
    expect(r01[0]?.innocentExplanations.find((x) => x.id === "tug_pilot")?.status).toBe(
      "ruled_out",
    );
    const small = evaluate(
      ctx({ track: slow, darkDetections: [{ ...(dark[0] as (typeof dark)[0]), lengthM: 63 }] }),
    ).evidence;
    expect(small[0]?.innocentExplanations.find((x) => x.id === "tug_pilot")?.status).toBe(
      "not_ruled_out",
    );
    const fast = trackFrom(15.5, 55.2, 180, null, 90, 12);
    const nearFast = destination(fast[30] as AisFix, 0, 300);
    expect(
      evaluate(
        ctx({
          track: fast,
          darkDetections: [{ ...dark[0], position: nearFast } as (typeof dark)[0]],
        }),
      ).evidence,
    ).toEqual([]);
  });

  test("listed vessel active after designation → R22 + R12 name + R13 MID flags (compliance)", () => {
    const r = evaluate(
      ctx({
        vessel: {
          id: "vsl_G",
          mmsi: 273124520,
          imo: "9308950",
          names: ["GELIOS"],
          lengthM: 245,
          shipType: "Tanker",
          illustrative: false,
        },
        sanctions: [
          {
            listId: "uk",
            listVersion: "2026-11-26:abc",
            entryRef: "RUS1234",
            matchedOn: "imo",
            nameOnList: "SEASONS I",
            flagOnList: "Panama",
            listedOn: "2025-10-15",
          },
        ],
      }),
    );
    expect(rules(r.evidence)).toEqual([
      "R12:incriminating",
      "R13:incriminating",
      "R22:incriminating",
    ]);
    expect(r.evidence.every((e) => e.compliance)).toBe(true);
  });

  test("same listed name on EU and UK → one R12 naming both lists; R13 still checked for the UK flag", () => {
    const r = evaluate(
      ctx({
        vessel: {
          id: "vsl_G",
          mmsi: 273124520,
          imo: "9308950",
          names: ["GELIOS"],
          lengthM: 245,
          shipType: "Tanker",
          illustrative: false,
        },
        sanctions: [
          {
            listId: "eu_vessels",
            listVersion: "2026-08-19:a",
            entryRef: "XLII-388",
            matchedOn: "imo",
            nameOnList: "Seasons I",
            flagOnList: null,
            listedOn: "2025-07-20",
          },
          {
            listId: "uk",
            listVersion: "2026-11-26:b",
            entryRef: "RUS3142",
            matchedOn: "imo",
            nameOnList: "SEASONS I",
            flagOnList: "Panama",
            listedOn: "2025-10-15",
          },
        ],
      }),
    );
    expect(rules(r.evidence)).toEqual([
      "R12:incriminating",
      "R13:incriminating",
      "R22:incriminating",
      "R22:incriminating",
    ]);
    const r12 = r.evidence.find((e) => e.ruleId === "R12");
    expect(r12?.params.list).toBe("eu_vessels,uk");
    expect(render(r12 as Evidence)).toContain("EU (Reg. 833/2014 Annex XLII) and UK");
    expect(
      render(
        r.evidence.find((e) => e.ruleId === "R22" && e.params.list === "eu_vessels") as Evidence,
      ),
    ).toContain("measures applying from 2025-07-20");
  });

  test("slow sustained encounter with a listed vessel → R16; passing traffic → nothing", () => {
    const me = trackFrom(15.5, 55.2, 120, null, 90, 0.3);
    const other: NeighbourTrack = {
      mmsi: 273000001,
      fixes: me.map((f) => ({ ...destination(f, 0, 200), t: f.t, sogKn: 0.3, cogDeg: 90 })),
      sanctions: [
        {
          listId: "uk",
          listVersion: "v",
          entryRef: "R1",
          matchedOn: "imo",
          nameOnList: "LISTED",
          flagOnList: null,
          listedOn: "2025-01-01",
        },
      ],
    };
    expect(rules(evaluate(ctx({ track: me, neighbours: [other] })).evidence)).toContain(
      "R16:incriminating",
    );
    const passing = { ...other, fixes: trackFrom(15.5, 55.202, 120, null, 270, 14) };
    expect(rules(evaluate(ctx({ track: me, neighbours: [passing] })).evidence)).not.toContain(
      "R16:incriminating",
    );
  });
});

describe("policy v1", () => {
  const e = (
    ruleId: string,
    polarity: Evidence["polarity"],
    strength: Evidence["strength"],
    compliance = false,
  ): Evidence => ({
    ruleId: ruleId as Evidence["ruleId"],
    ruleVersion: "1",
    template: "x",
    polarity,
    strength,
    compliance,
    timeRange: null,
    geometry: null,
    params: {},
    innocentExplanations: [],
    neighbourTest: null,
    sources: [],
    sceneId: null,
    detectionIds: [],
    illustrative: false,
  });

  test("no AIS → INSUFFICIENT_EVIDENCE (P0)", () =>
    expect(decide([], [], false)).toMatchObject({ class: "INSUFFICIENT_EVIDENCE", clause: "P0" }));
  test("imagery contradiction → SELF_SPOOFING (P1, high confidence)", () =>
    expect(decide([e("R08", "incriminating", "strong")], [], true)).toMatchObject({
      class: "SELF_SPOOFING_SUSPECTED",
      clause: "P1",
      confidence: "high",
    }));
  test("lone jump + jamming-as-cover → SELF_SPOOFING (P1)", () =>
    expect(
      decide(
        [e("R05", "incriminating", "moderate"), e("R21", "incriminating", "moderate")],
        [],
        true,
      ).class,
    ).toBe("SELF_SPOOFING_SUSPECTED"));
  test("dark target alongside → DARK (P2)", () =>
    expect(decide([e("R01", "incriminating", "strong")], [], true).clause).toBe("P2"));
  test("gap + meeting a listed vessel → DARK (P2)", () =>
    expect(
      decide(
        [e("R04", "incriminating", "moderate"), e("R16", "incriminating", "strong", true)],
        [],
        true,
      ).class,
    ).toBe("DARK_ACTIVITY_SUSPECTED"));
  test("shared jump → VICTIM_SPOOFING (P3)", () =>
    expect(decide([e("R06", "exculpatory", "strong")], [], true).class).toBe(
      "INTERFERENCE_VICTIM_SPOOFING",
    ));
  test("shared jump does not save a ship the radar contradicts", () =>
    expect(
      decide([e("R06", "exculpatory", "strong"), e("R08", "incriminating", "strong")], [], true)
        .class,
    ).toBe("SELF_SPOOFING_SUSPECTED"));
  test("shared gap in interference → VICTIM_JAMMING (P4)", () =>
    expect(decide([e("R04", "exculpatory", "strong")], [], true).class).toBe(
      "INTERFERENCE_VICTIM_JAMMING",
    ));
  test("a single moderate anomaly is never suspicious → INSUFFICIENT (P5b)", () => {
    for (const r of ["R04", "R05", "R21"])
      expect(decide([e(r, "incriminating", "moderate")], [], true)).toMatchObject({
        class: "INSUFFICIENT_EVIDENCE",
        clause: "P5b",
      });
  });
  test("single weak signals never produce a suspicious verdict (P5)", () =>
    expect(
      decide([e("R19", "incriminating", "weak"), e("R03", "incriminating", "weak")], [], true),
    ).toMatchObject({ class: "CLEAN", clause: "P5" }));
  test("compliance flags never change the position class", () => {
    const d = decide(
      [
        e("R08", "exculpatory", "moderate"),
        e("R22", "incriminating", "strong", true),
        e("R12", "incriminating", "weak", true),
      ],
      [],
      true,
    );
    expect(d).toMatchObject({ class: "CLEAN", clause: "P6", confidence: "high" });
    expect(d.complianceIdx).toEqual([1, 2]);
  });
  test("material limitation lowers confidence", () =>
    expect(
      decide(
        [e("R08", "exculpatory", "moderate")],
        [{ code: "gap_without_shown_reception", text: "", affectsRules: [] }],
        true,
      ).confidence,
    ).toBe("low"));
});

describe("catalogue and wording", () => {
  test("catalogue has R01–R22 exactly once", () => {
    expect(CATALOGUE.map((r): string => r.id)).toEqual(
      Array.from({ length: 22 }, (_, i) => `R${String(i + 1).padStart(2, "0")}`),
    );
  });
  test("every template renders and contains no banned word", () => {
    const ev = (template: string, params: Evidence["params"]): Evidence => ({
      ...({} as Evidence),
      template,
      params,
      ruleId: "R04",
      polarity: "neutral",
      strength: "weak",
      compliance: false,
    });
    const templates = [
      "R04.silent_until_window_end",
      "R04.gap_good_reception",
      "R04.gap_shared_interference",
      "R21.gap_alone_in_interference",
      "R05.lone_jump",
      "R06.shared_jump",
      "R08.no_radar_target",
      "R08.radar_confirms",
      "R01.dark_target_alongside",
      "R22.listed_and_active",
      "R12.name_differs_from_listing",
      "R13.mid_differs_from_list_flag",
      "R16.slow_encounter_listed",
    ];
    for (const t of templates) {
      const text = render(ev(t, {}));
      for (const b of BANNED) expect(b.test(text)).toBe(false);
    }
    for (const clause of ["P0", "P1", "P2", "P3", "P4", "P5", "P5b", "P6"] as const) {
      const text = summary(
        {
          class: "CLEAN",
          confidence: "low",
          clause,
          evidenceIdx: [],
          complianceIdx: [],
          orderingScoreUncalibrated: 0,
        },
        [],
      );
      for (const b of BANNED) expect(b.test(text)).toBe(false);
    }
  });
});
