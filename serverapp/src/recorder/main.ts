/**
 * AIS recorder: aisstream.io websocket → ais_positions / ais_static (SPEC §4).
 *
 * Honesty rule (Q18): every period we were NOT receiving (startup after downtime,
 * disconnects, reconnects) is written to coverage_gaps, so rules can never mistake
 * our outage for a vessel going dark.
 */

import {
  type Box,
  boxesWkt,
  type PositionRow,
  parseBoxes,
  parseMessage,
  type StaticRow,
  subscription,
} from "../ingest/aisstream";
import { audit } from "../lib/audit";
import { closeDb, db } from "../lib/db";
import { optional, required } from "../lib/env";
import { log } from "../lib/log";

const URL = "wss://stream.aisstream.io/v0/stream";
const SOURCE = "src_aisstream";
const FLUSH_MS = 2000;
const FLUSH_ROWS = 2000;
const MAX_BACKOFF_MS = 60_000;

const sql = db();
const boxes: Box[] = parseBoxes(optional("RECORDER_BOXES", "baltic:9.5,53.5,30.5,66.0"));
const areaWkt = boxesWkt(boxes);
const apiKey = required("AISSTREAM_API_KEY");

let positions: PositionRow[] = [];
let statics: StaticRow[] = [];
let lastMessageAt: Date | null = null;
/** Start of the current not-receiving period, if any. */
let gapOpenedAt: Date | null = null;
let gapReason: "outage" | "reconnect" | "not_recorded" = "not_recorded";
let stopping = false;
let backoff = 1000;
let stats = { positions: 0, statics: 0, ignored: 0 };

async function closeGap(until: Date): Promise<void> {
  if (!gapOpenedAt) return;
  const from = gapOpenedAt;
  gapOpenedAt = null;
  if (until.getTime() - from.getTime() < 1000) return;
  await sql`
    INSERT INTO coverage_gaps (source_id, area, gap_from, gap_to, reason, detail)
    VALUES (${SOURCE}, ST_GeomFromText(${areaWkt}, 4326), ${from}, ${until}, ${gapReason},
            ${`recorder not receiving (${gapReason})`})`;
  log.info("coverage gap recorded", { from, until, reason: gapReason });
}

function openGap(reason: typeof gapReason, at: Date): void {
  if (gapOpenedAt) return;
  gapOpenedAt = at;
  gapReason = reason;
}

async function flush(): Promise<void> {
  const p = positions;
  const s = statics;
  positions = [];
  statics = [];
  try {
    if (p.length) await sql`INSERT INTO ais_positions ${sql(p)}`;
    if (s.length) await sql`INSERT INTO ais_static ${sql(s)}`;
  } catch (err) {
    // Keep the data: put it back and retry on the next tick. Bound memory to ~200k rows.
    log.error("flush failed, will retry", { err, positions: p.length, statics: s.length });
    positions = p.concat(positions).slice(-200_000);
    statics = s.concat(statics).slice(-50_000);
  }
}

function connect(): void {
  if (stopping) return;
  log.info("connecting", { url: URL, boxes: boxes.map((b) => b.name) });
  const ws = new WebSocket(URL);

  ws.addEventListener("open", () => {
    ws.send(subscription(apiKey, boxes));
    log.info("subscribed");
  });

  ws.addEventListener("message", async (ev) => {
    const now = new Date();
    let msg: unknown;
    try {
      msg = JSON.parse(
        typeof ev.data === "string" ? ev.data : new TextDecoder().decode(ev.data as ArrayBuffer),
      );
    } catch {
      stats.ignored++;
      return;
    }
    if (typeof msg === "object" && msg !== null && "error" in msg) {
      log.error("aisstream error", { error: (msg as { error: unknown }).error });
      return;
    }
    backoff = 1000;
    lastMessageAt = now;
    if (gapOpenedAt) await closeGap(now);
    const parsed = parseMessage(msg, now);
    if (parsed.kind === "position") {
      positions.push(parsed.row);
      stats.positions++;
    } else if (parsed.kind === "static") {
      statics.push(parsed.row);
      stats.statics++;
    } else stats.ignored++;
    if (positions.length >= FLUSH_ROWS) await flush();
  });

  ws.addEventListener("close", (ev) => {
    if (stopping) return;
    openGap("reconnect", lastMessageAt ?? new Date());
    log.warn("socket closed, reconnecting", {
      code: ev.code,
      reason: ev.reason,
      backoff_ms: backoff,
    });
    setTimeout(connect, backoff);
    backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
  });

  ws.addEventListener("error", (ev) => {
    log.warn("socket error", { message: (ev as ErrorEvent).message });
  });
}

async function main(): Promise<void> {
  // If we recorded before, everything since our last stored message is a gap.
  const [last] = await sql`SELECT max(time) AS t FROM ais_positions WHERE source_id = ${SOURCE}`;
  openGap(last?.t ? "outage" : "not_recorded", last?.t ? new Date(last.t) : new Date());
  await audit(sql, {
    actor: "recorder",
    action: "recorder.start",
    details: { boxes, source: SOURCE },
  });

  setInterval(flush, FLUSH_MS);
  setInterval(() => {
    log.info("recorder stats", {
      ...stats,
      buffered: positions.length,
      last_message_at: lastMessageAt,
    });
    stats = { positions: 0, statics: 0, ignored: 0 };
  }, 60_000);
  connect();
}

async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  log.info("shutting down", { signal });
  await flush();
  await audit(sql, {
    actor: "recorder",
    action: "recorder.stop",
    details: { signal, last_message_at: lastMessageAt },
  });
  await closeDb();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

main().catch(async (err) => {
  log.error("recorder failed to start", { err });
  await closeDb();
  process.exit(1);
});
