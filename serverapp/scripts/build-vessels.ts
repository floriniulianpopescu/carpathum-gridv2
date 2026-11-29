/**
 * Create vessels + time-ranged identities from AIS static data (hackathon: one hull per MMSI;
 * identity merging across MMSIs/IMOs is roadmap — rules R10/R12 work on identities, not hulls).
 * IDs are deterministic (time = first seen, randomness = sha256("mmsi:<n>")), so rebuilding
 * yields the same vsl_ IDs and demo links stay stable.
 *   bun run scripts/build-vessels.ts
 */
import { createHash } from "node:crypto";
import { audit } from "../src/lib/audit";
import { closeDb, db } from "../src/lib/db";
import { newId } from "../src/lib/ids";
import { log } from "../src/lib/log";

const sql = db();
try {
  const statics = await sql`
    SELECT mmsi, time, imo, name, callsign, ship_type_text, dim_a, dim_b, dim_c, dim_d, source_id
    FROM ais_static ORDER BY mmsi, time`;
  const firstSeen = new Map<number, Date>(
    (await sql`SELECT mmsi, min(time) AS t FROM ais_positions GROUP BY mmsi`).map(
      (r: { mmsi: number; t: Date }) => [r.mmsi, new Date(r.t)],
    ),
  );
  type Id = {
    imo: string | null;
    name: string | null;
    callsign: string | null;
    ship_type: string | null;
    length_m: number | null;
    beam_m: number | null;
    from: Date;
    source_id: string;
  };
  const byMmsi = new Map<number, Id[]>();
  for (const s of statics) {
    const id: Id = {
      imo: s.imo ? String(s.imo).padStart(7, "0") : null,
      name: s.name,
      callsign: s.callsign,
      ship_type: s.ship_type_text,
      length_m: s.dim_a && s.dim_b ? s.dim_a + s.dim_b : null,
      beam_m: s.dim_c && s.dim_d ? s.dim_c + s.dim_d : null,
      from: new Date(s.time),
      source_id: s.source_id,
    };
    const list = byMmsi.get(s.mmsi) ?? [];
    const last = list.at(-1);
    // A new identity period only when an identity field changes (not destination/draught).
    const changed =
      !last ||
      last.imo !== id.imo ||
      last.name !== id.name ||
      last.callsign !== id.callsign ||
      last.length_m !== id.length_m;
    // Two different static records at the same instant: keep the later one (no zero-length period).
    if (changed && last && last.from.getTime() === id.from.getTime()) list[list.length - 1] = id;
    else if (changed) list.push(id);
    byMmsi.set(s.mmsi, list);
  }
  let created = 0;
  let identities = 0;
  await sql.begin(async (tx) => {
    for (const [mmsi, ids] of byMmsi) {
      const seen = firstSeen.get(mmsi) ?? ids[0]?.from ?? new Date();
      const rnd = createHash("sha256").update(`mmsi:${mmsi}`).digest().subarray(0, 10);
      const vesselId = newId("vsl", seen.getTime(), new Uint8Array(rnd));
      const [ins] =
        await tx`INSERT INTO vessels (id) VALUES (${vesselId}) ON CONFLICT (id) DO NOTHING RETURNING id`;
      if (!ins) continue; // already built
      created++;
      for (let i = 0; i < ids.length; i++) {
        const cur = ids[i] as Id;
        const next = ids[i + 1];
        await tx`
          INSERT INTO vessel_identities (vessel_id, imo, mmsi, name, callsign, ship_type, length_m, beam_m, valid_from, valid_to, source_id, basis)
          VALUES (${vesselId}, ${cur.imo}, ${String(mmsi)}, ${cur.name}, ${cur.callsign}, ${cur.ship_type}, ${cur.length_m}, ${cur.beam_m},
                  ${i === 0 ? seen : cur.from}, ${next ? next.from : null}, ${cur.source_id}, 'ais_static')`;
        identities++;
      }
    }
  });
  await audit(sql, {
    actor: "build-vessels",
    action: "vessels.built",
    details: { vessels_created: created, identities },
  });
  log.info("vessels built", { vessels_created: created, identities, mmsis: byMmsi.size });
} finally {
  await closeDb();
}
