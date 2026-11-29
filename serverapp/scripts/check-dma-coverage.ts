/**
 * O4: does the DMA archive cover a candidate Sentinel-1 scene?
 *
 * Usage:
 *   bun run scripts/check-dma-coverage.ts <aisdk-YYYY-MM-DD.zip> <sceneIsoTime> <minLon,minLat,maxLon,maxLat> [windowMin=30]
 *
 * Streams the CSV out of the zip (unzip -p) and reports, for positions within
 * ±window of the scene time inside the bbox: total positions, distinct MMSIs, and
 * a per-0.5°-longitude histogram so we can see how far east coverage reaches.
 * Columns are located by header name, not position.
 */

export {};

const [zip, sceneIso, bboxArg, windowArg] = process.argv.slice(2);
if (!zip || !sceneIso || !bboxArg) {
  console.error(
    "usage: check-dma-coverage.ts <zip> <sceneIsoTime> <minLon,minLat,maxLon,maxLat> [windowMin]",
  );
  process.exit(2);
}
const [minLon, minLat, maxLon, maxLat] = bboxArg.split(",").map(Number) as [
  number,
  number,
  number,
  number,
];
const scene = new Date(sceneIso).getTime();
const windowMs = Number(windowArg ?? 30) * 60_000;

/** DMA timestamps look like "22/11/2026 05:07:11" (UTC). */
function parseDmaTime(s: string): number {
  const m = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(s);
  if (!m) return Number.NaN;
  const [dd, mo, yyyy, hh, mi, ss] = m.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  return Date.UTC(yyyy, mo - 1, dd, hh, mi, ss);
}

const proc = Bun.spawn(["unzip", "-p", zip], { stdout: "pipe", stderr: "inherit" });
const decoder = new TextDecoder();
let buf = "";
let header: string[] | null = null;
let idx = { t: -1, mmsi: -1, lat: -1, lon: -1, src: -1, mobile: -1 };

let rows = 0;
let inWindow = 0;
let unparsedTime = 0;
const mmsis = new Set<string>();
const bins = new Map<number, { n: number; mmsi: Set<string> }>();
const sources = new Map<string, number>();
const mobiles = new Map<string, number>();
let firstT = Number.POSITIVE_INFINITY;
let lastT = Number.NEGATIVE_INFINITY;

function handle(line: string): void {
  if (!line) return;
  const f = line.split(",");
  if (!header) {
    const cols = f.map((h) => h.replace(/^#\s*/, "").trim());
    header = cols;
    const find = (name: string) => cols.findIndex((h) => h.toLowerCase() === name.toLowerCase());
    idx = {
      t: find("Timestamp"),
      mmsi: find("MMSI"),
      lat: find("Latitude"),
      lon: find("Longitude"),
      src: find("Data source type"),
      mobile: find("Type of mobile"),
    };
    if (idx.t < 0 || idx.mmsi < 0 || idx.lat < 0 || idx.lon < 0) {
      throw new Error(`Unexpected header: ${header.join(" | ")}`);
    }
    console.log(`header: ${header.join(" | ")}`);
    return;
  }
  rows++;
  const t = parseDmaTime(f[idx.t] ?? "");
  if (Number.isNaN(t)) {
    unparsedTime++;
    return;
  }
  if (t < firstT) firstT = t;
  if (t > lastT) lastT = t;
  if (Math.abs(t - scene) > windowMs) return;
  const lat = Number(f[idx.lat]);
  const lon = Number(f[idx.lon]);
  if (!(lon >= minLon && lon <= maxLon && lat >= minLat && lat <= maxLat)) return;
  const mmsi = f[idx.mmsi] ?? "";
  inWindow++;
  mmsis.add(mmsi);
  const bin = Math.floor(lon * 2) / 2;
  const b = bins.get(bin) ?? { n: 0, mmsi: new Set<string>() };
  b.n++;
  b.mmsi.add(mmsi);
  bins.set(bin, b);
  if (idx.src >= 0) sources.set(f[idx.src] ?? "?", (sources.get(f[idx.src] ?? "?") ?? 0) + 1);
  if (idx.mobile >= 0)
    mobiles.set(f[idx.mobile] ?? "?", (mobiles.get(f[idx.mobile] ?? "?") ?? 0) + 1);
}

for await (const chunk of proc.stdout) {
  buf += decoder.decode(chunk, { stream: true });
  let nl = buf.indexOf("\n");
  while (nl >= 0) {
    handle(buf.slice(0, nl).replace(/\r$/, ""));
    buf = buf.slice(nl + 1);
    nl = buf.indexOf("\n");
  }
}
handle(buf);
await proc.exited;

const iso = (ms: number) => (Number.isFinite(ms) ? new Date(ms).toISOString() : "n/a");
console.log(
  `\nfile rows: ${rows}  (unparsed timestamps: ${unparsedTime})  file span: ${iso(firstT)} → ${iso(lastT)}`,
);
console.log(`scene: ${sceneIso} ±${windowMs / 60_000} min, bbox ${bboxArg}`);
console.log(`positions in window+bbox: ${inWindow}, distinct MMSI: ${mmsis.size}`);
console.log(`data source types: ${JSON.stringify(Object.fromEntries(sources))}`);
console.log(`types of mobile: ${JSON.stringify(Object.fromEntries(mobiles))}`);
console.log("\nlon bin  positions  distinct_mmsi");
for (const [bin, b] of [...bins.entries()].sort((a, c) => a[0] - c[0])) {
  console.log(
    `${bin.toFixed(1).padStart(6)}  ${String(b.n).padStart(9)}  ${String(b.mmsi.size).padStart(13)}`,
  );
}
