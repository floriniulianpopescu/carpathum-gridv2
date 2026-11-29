/**
 * Seed the demo scenario (SPEC §1.3): three ILLUSTRATIVE cases built on the real Bornholm data,
 * plus real cases, then assess all of them in demo mode and record them in demo_cases.
 *
 *   bun run scripts/seed-demo.ts
 *
 * Rules: constructed data uses source src_illustrative, MMSIs 8000000xx (MID 800 is not a ship MID),
 * no IMO numbers, vessels.illustrative = true. It is never attached to a real vessel, and it is only
 * visible to assessments of illustrative vessels (src/assess/context-db.ts). The script FAILS if the
 * engine's verdict differs from the expected one; cases are never relabelled to fit.
 */
import { createHash } from "node:crypto";
import { createAssessment } from "../src/assess/run";
import { destination, type LonLat } from "../src/geo/geodesy";
import { SceneGeometry } from "../src/geo/sar";
import { audit } from "../src/lib/audit";
import { closeDb, db } from "../src/lib/db";
import { newId } from "../src/lib/ids";
import { log } from "../src/lib/log";
import { sar } from "../src/rules/ruleset";

const SCENARIO = "baltic-2026-11-26";
const SRC = "src_illustrative";
const KN = 0.514444;
const sql = db();

interface Ship {
  mmsi: number;
  name: string;
  type: string;
  lengthM: number;
  dims: [number, number, number, number];
}
const A: Ship = {
  mmsi: 800000001,
  name: "ILLUSTRATIVE-A",
  type: "Cargo",
  lengthM: 120,
  dims: [100, 20, 9, 9],
};
const B: Ship = {
  mmsi: 800000002,
  name: "ILLUSTRATIVE-B",
  type: "Tanker",
  lengthM: 183,
  dims: [150, 33, 16, 16],
};
const C: Ship = {
  mmsi: 800000003,
  name: "ILLUSTRATIVE-C",
  type: "Tanker",
  lengthM: 228,
  dims: [190, 38, 16, 16],
};
const N1: Ship = {
  mmsi: 800000004,
  name: "ILLUSTRATIVE-N1",
  type: "Cargo",
  lengthM: 95,
  dims: [80, 15, 7, 7],
};
const N2: Ship = {
  mmsi: 800000005,
  name: "ILLUSTRATIVE-N2",
  type: "Tanker",
  lengthM: 140,
  dims: [115, 25, 11, 11],
};

const T = (s: string) => Date.parse(s);
interface Fix {
  time: Date;
  mmsi: number;
  lon: number;
  lat: number;
  sog_kn: number;
  cog_deg: number;
  heading_deg: number;
  nav_status: number;
  rot: null;
  accuracy: null;
  source_id: string;
  receiver: null;
  raw: { illustrative: true };
}

/** Straight-line track with a fix every `stepS`, skipping [silentFrom, silentTo). */
function track(
  s: Ship,
  start: LonLat,
  t0: number,
  t1: number,
  cog: number,
  sog: number,
  stepS: number,
  nav: number,
  silent?: [number, number],
): Fix[] {
  const out: Fix[] = [];
  for (let t = t0; t <= t1; t += stepS * 1000) {
    if (silent && t >= silent[0] && t < silent[1]) continue;
    const p = destination(start, cog, sog * KN * ((t - t0) / 1000));
    out.push({
      time: new Date(t),
      mmsi: s.mmsi,
      lon: p.lon,
      lat: p.lat,
      sog_kn: sog,
      cog_deg: cog,
      heading_deg: Math.round(cog),
      nav_status: nav,
      rot: null,
      accuracy: null,
      source_id: SRC,
      receiver: null,
      raw: { illustrative: true },
    });
  }
  return out;
}

async function ensureVessel(s: Ship, firstSeen: number): Promise<string> {
  const rnd = createHash("sha256").update(`illustrative:${s.mmsi}`).digest().subarray(0, 10);
  const id = newId("vsl", firstSeen, new Uint8Array(rnd));
  const [have] = await sql`SELECT id FROM vessels WHERE id = ${id}`;
  if (have) return id;
  await sql.begin(async (tx) => {
    await tx`INSERT INTO vessels (id, illustrative) VALUES (${id}, true)`;
    await tx`INSERT INTO vessel_identities (vessel_id, imo, mmsi, name, ship_type, length_m, beam_m, valid_from, source_id, basis)
             VALUES (${id}, NULL, ${String(s.mmsi)}, ${s.name}, ${s.type}, ${s.lengthM}, ${s.dims[2] + s.dims[3]}, ${new Date(firstSeen)}, ${SRC}, 'illustrative')`;
    await tx`INSERT INTO ais_static (time, mmsi, imo, name, ship_type, ship_type_text, dim_a, dim_b, dim_c, dim_d, source_id, raw)
             VALUES (${new Date(firstSeen)}, ${s.mmsi}, NULL, ${s.name}, NULL, ${s.type}, ${s.dims[0]}, ${s.dims[1]}, ${s.dims[2]}, ${s.dims[3]}, ${SRC}, ${{ illustrative: true }}::jsonb)`;
  });
  return id;
}

async function insertFixes(fixes: Fix[]): Promise<void> {
  const [have] =
    await sql`SELECT 1 AS x FROM ais_positions WHERE source_id = ${SRC} AND mmsi = ${fixes[0]?.mmsi ?? 0} LIMIT 1`;
  if (have) return; // append-only: already seeded
  for (let i = 0; i < fixes.length; i += 2000)
    await sql`INSERT INTO ais_positions ${sql(fixes.slice(i, i + 2000))}`;
}

async function main(): Promise<void> {
  const [scene] =
    await sql`SELECT id, acquired_at, acquired_end, orbit_direction, ST_AsGeoJSON(footprint) AS fp FROM scenes ORDER BY acquired_at LIMIT 1`;
  if (!scene) throw new Error("no scene: run fetch-scene and detection first");
  const fp = JSON.parse(scene.fp) as { coordinates: number[][][][] };
  const ring = fp.coordinates[0]?.[0] as [number, number][];
  const geom = new SceneGeometry(
    ring,
    new Date(scene.acquired_at).getTime(),
    new Date(scene.acquired_end).getTime(),
    scene.orbit_direction,
    sar,
  );

  // A — jamming victim (Bornholmsgat, outside the image): silent 12:10–12:50 inside illustrative jammed cells,
  //     together with N1/N2; real traffic nearby stays continuously received (that is what makes it a victim).
  const aT0 = T("2026-11-26T11:00:00Z");
  const aT1 = T("2026-11-26T14:00:00Z");
  const vA = await ensureVessel(A, aT0);
  await ensureVessel(N1, aT0);
  await ensureVessel(N2, aT0);
  await insertFixes(
    track(A, { lon: 14.1, lat: 55.33 }, aT0, aT1, 90, 11, 10, 0, [
      T("2026-11-26T12:10:00Z"),
      T("2026-11-26T12:50:00Z"),
    ]),
  );
  await insertFixes(
    track(N1, { lon: 14.12, lat: 55.3 }, aT0, aT1, 90, 11, 10, 0, [
      T("2026-11-26T12:05:00Z"),
      T("2026-11-26T12:55:00Z"),
    ]),
  );
  await insertFixes(
    track(N2, { lon: 14.08, lat: 55.36 }, aT0, aT1, 90, 10.5, 10, 0, [
      T("2026-11-26T12:08:00Z"),
      T("2026-11-26T12:52:00Z"),
    ]),
  );
  const [cellsHave] =
    await sql`SELECT count(*)::int AS n FROM interference_cells WHERE ruleset_version = 'illustrative'`;
  if (!cellsHave?.n) {
    for (const hour of ["11", "12", "13"]) {
      await sql`
        INSERT INTO interference_cells (h3_r5, window_start, ruleset_version, aircraft_n, degraded_n, ratio, state, geom)
        SELECT c, ${new Date(`2026-11-26T${hour}:00:00Z`)}, 'illustrative', 14, 10, 0.71, 'jammed', h3_cell_to_boundary_geometry(c)
        FROM h3_polygon_to_cells(ST_MakeEnvelope(14.25, 55.22, 14.95, 55.45, 4326), 5) AS c
        ON CONFLICT DO NOTHING`;
    }
  }

  // B — self-spoofing: AIS reports the ship at anchor 17 km offshore inside the image; the radar shows empty sea.
  const bT0 = T("2026-11-26T14:00:00Z");
  const bT1 = T("2026-11-26T19:00:00Z");
  const vB = await ensureVessel(B, bT0);
  await insertFixes(track(B, { lon: 15.35, lat: 54.95 }, bT0, bT1, 0, 0, 180, 1));

  // C — dark activity: a slow tanker 600 m from the REAL unexplained radar target (det at 15.8383/55.8931),
  //     with its own illustrative radar return. The real target stays what the real data says it is.
  const [darkDet] = await sql`
    SELECT d.id, d.lon, d.lat FROM matches m JOIN detections d ON d.id = m.detection_id
    WHERE m.run_id = (SELECT max(id) FROM match_runs WHERE NOT (params ? 'include_illustrative') OR params->>'include_illustrative' = 'false')
      AND m.class = 'dark' LIMIT 1`;
  if (!darkDet) throw new Error("no real dark radar target to pair case C with");
  const cPos = destination({ lon: darkDet.lon, lat: darkDet.lat }, 270, 600);
  const cImageT = geom.timeAt(cPos);
  const cT0 = T("2026-11-26T15:30:00Z");
  const cT1 = T("2026-11-26T18:00:00Z");
  const cSog = 1.2;
  const cStart = destination(cPos, 180, cSog * KN * ((cImageT - cT0) / 1000)); // so that it is at cPos at image time
  const vC = await ensureVessel(C, cT0);
  await insertFixes(track(C, cStart, cT0, cT1, 0, cSog, 10, 0));
  const [detRunHave] =
    await sql`SELECT id FROM detection_runs WHERE scene_id = ${scene.id} AND detector = 'illustrative@1'`;
  if (!detRunHave) {
    const apparent = geom.apparentPosition(cPos, { e: 0, n: cSog * KN }).position;
    const [run] = await sql`
      INSERT INTO detection_runs (scene_id, detector, params, landmask, tiles_manifest_sha256, status, detections, finished_at)
      VALUES (${scene.id}, 'illustrative@1', ${{ note: "constructed radar return for illustrative case C" }}::jsonb, '{}'::jsonb, 'n/a', 'done', 1, now())
      RETURNING id`;
    await sql`
      INSERT INTO detections (id, scene_id, time, lon, lat, length_m, heading_deg, confidence, detector, axis_deg, pixels, peak_db, contrast_db, z, run_id, illustrative)
      VALUES (${newId("det", cImageT, new Uint8Array(createHash("sha256").update("illustrative:det:C").digest().subarray(0, 10)))}, ${scene.id},
              ${new Date(cImageT)}, ${apparent.lon}, ${apparent.lat}, 225, NULL, NULL, 'illustrative@1', 0, 110, 2.5, 30.0, 12.0, ${run.id}, true)`;
  }
  await audit(sql, {
    actor: "seed-demo",
    action: "demo.illustrative_seeded",
    subject: SCENARIO,
    details: {
      vessels: [A, B, C, N1, N2].map((s) => s.mmsi),
      note: "constructed data, labelled illustrative",
    },
  });

  // Re-run matching with the illustrative data included (rows labelled per row).
  const match = Bun.spawnSync(
    ["bun", "run", "scripts/match-scene.ts", scene.id, "--include-illustrative"],
    { cwd: `${import.meta.dir}/..`, stdout: "pipe", stderr: "pipe" },
  );
  if (match.exitCode !== 0) throw new Error(`match-scene failed: ${match.stderr.toString()}`);

  // Real cases: the listed tanker (compliance story) and the best-confirmed clean, unlisted vessel (masked in demo).
  const [gelios] =
    await sql`SELECT vessel_id FROM vessel_identities WHERE imo = '9308950' ORDER BY valid_from DESC LIMIT 1`;
  const cases: {
    label: string;
    vesselId: string;
    from: string;
    to: string;
    expected: string;
    illustrative: boolean;
  }[] = [
    {
      label: "Jamming victim: AIS lost together with nearby ships inside an interference zone",
      vesselId: vA,
      from: "2026-11-26T11:00:00Z",
      to: "2026-11-26T14:00:00Z",
      expected: "INTERFERENCE_VICTIM_JAMMING",
      illustrative: true,
    },
    {
      label: "AIS reports the ship at anchor; the radar shows empty sea",
      vesselId: vB,
      from: "2026-11-26T14:00:00Z",
      to: "2026-11-26T19:00:00Z",
      expected: "SELF_SPOOFING_SUSPECTED",
      illustrative: true,
    },
    {
      label: "Radar target without AIS alongside a slow tanker",
      vesselId: vC,
      from: "2026-11-26T15:30:00Z",
      to: "2026-11-26T18:00:00Z",
      expected: "DARK_ACTIVITY_SUSPECTED",
      illustrative: true,
    },
    {
      label: "Sanctioned tanker (UK, EU): position confirmed by radar; compliance flags",
      vesselId: gelios.vessel_id,
      from: "2026-11-26T12:00:00Z",
      to: "2026-11-26T19:00:00Z",
      expected: "CLEAN",
      illustrative: false,
    },
  ];
  const [cleanReal] = await sql`
    SELECT i.vessel_id FROM matches m JOIN vessel_identities i ON i.mmsi = m.mmsi::text JOIN vessels v ON v.id = i.vessel_id
    WHERE m.run_id = (SELECT max(id) FROM match_runs) AND m.class = 'matched' AND NOT v.illustrative AND m.distance_m < 50
      AND NOT EXISTS (SELECT 1 FROM sanctions_vessels sv WHERE sv.imo = i.imo OR sv.mmsi = i.mmsi)
    ORDER BY m.distance_m LIMIT 1`;
  if (cleanReal)
    cases.push({
      label: "Ordinary traffic: AIS position confirmed by radar (unlisted, name masked)",
      vesselId: cleanReal.vessel_id,
      from: "2026-11-26T15:00:00Z",
      to: "2026-11-26T18:00:00Z",
      expected: "CLEAN",
      illustrative: false,
    });

  const results: { label: string; id: string; got: string; expected: string }[] = [];
  for (const c of cases) {
    const { id } = await createAssessment(sql, {
      orgId: "org_demo",
      vesselId: c.vesselId,
      from: c.from,
      to: c.to,
      demo: true,
    });
    const [a] = await sql`SELECT verdict->>'class' AS v FROM assessments WHERE id = ${id}`;
    results.push({ label: c.label, id, got: a.v, expected: c.expected });
  }
  const wrong = results.filter((r) => r.got !== r.expected);
  if (wrong.length) {
    for (const w of wrong) {
      const ev =
        await sql`SELECT rule_id, polarity, text FROM evidence_items WHERE assessment_id = ${w.id} ORDER BY ordinal`;
      const [a] = await sql`SELECT limitations FROM assessments WHERE id = ${w.id}`;
      log.error("demo case verdict differs from expectation", {
        case: w.label,
        expected: w.expected,
        got: w.got,
        evidence: ev,
        limitations: a.limitations.map((l: { code: string }) => l.code),
      });
    }
    throw new Error(
      `${wrong.length} demo case(s) did not produce the expected verdict; not recording the scenario`,
    );
  }
  await sql.begin(async (tx) => {
    await tx`DELETE FROM demo_cases WHERE scenario = ${SCENARIO}`;
    for (let i = 0; i < cases.length; i++) {
      const c = cases[i];
      const r = results[i];
      if (!c || !r) continue;
      await tx`INSERT INTO demo_cases (scenario, ordinal, label, vessel_id, assessment_id, expected_verdict, illustrative)
               VALUES (${SCENARIO}, ${i}, ${c.label}, ${c.vesselId}, ${r.id}, ${c.expected}, ${c.illustrative})`;
    }
  });
  log.info("demo scenario seeded", {
    scenario: SCENARIO,
    cases: results.map((r) => ({ verdict: r.got, assessment: r.id })),
  });
}

main()
  .catch((err) => {
    log.error("seed-demo failed", { err: String(err) });
    process.exitCode = 1;
  })
  .finally(closeDb);
