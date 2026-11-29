/**
 * Report rendering (Q13): one HTML template → HTML file → PDF via headless Chromium. The HTML is
 * self-contained (inline CSS, crops as data URIs, inline SVG map), so the signed document never
 * depends on external requests.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { required } from "../lib/env";

export const TEMPLATE_VERSION = "report-html-1";

// biome-ignore lint/suspicious/noExplicitAny: the report document is plain JSON
type J = Record<string, any>;

const esc = (v: unknown) =>
  String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const VERDICT_LABEL: Record<string, string> = {
  CLEAN: "No position anomaly found",
  INTERFERENCE_VICTIM_JAMMING: "Consistent with GNSS jamming victim",
  INTERFERENCE_VICTIM_SPOOFING: "Consistent with GNSS spoofing victim",
  SELF_SPOOFING_SUSPECTED: "Consistent with self-reported position manipulation",
  DARK_ACTIVITY_SUSPECTED: "Consistent with deliberate dark activity",
  INSUFFICIENT_EVIDENCE: "Insufficient evidence to decide",
};

export interface MapInput {
  land: [number, number][][];
  track: [number, number][] | null; // null = withheld (licence)
  points: { n: number; lon: number; lat: number; kind: "evidence" | "radar" }[];
}

/** Inline SVG map: equirectangular projection fitted to the points (and track) with a margin. */
export function mapSvg(m: MapInput, w = 640, h = 360): string {
  const pts: [number, number][] = [
    ...m.points.map((p) => [p.lon, p.lat] as [number, number]),
    ...(m.track ?? []),
  ];
  if (!pts.length) return "";
  let [x0, y0, x1, y1] = [
    Math.min(...pts.map((p) => p[0])),
    Math.min(...pts.map((p) => p[1])),
    Math.max(...pts.map((p) => p[0])),
    Math.max(...pts.map((p) => p[1])),
  ];
  const pad = Math.max(0.15, (x1 - x0) * 0.15, (y1 - y0) * 0.15);
  x0 -= pad;
  x1 += pad;
  y0 -= pad;
  y1 += pad;
  const k = Math.cos((((y0 + y1) / 2) * Math.PI) / 180);
  const sx = w / ((x1 - x0) * k);
  const sy = h / (y1 - y0);
  const s = Math.min(sx, sy);
  const ox = (w - (x1 - x0) * k * s) / 2;
  const oy = (h - (y1 - y0) * s) / 2;
  const P = (lon: number, lat: number) =>
    `${(ox + (lon - x0) * k * s).toFixed(1)},${(oy + (y1 - lat) * s).toFixed(1)}`;
  const land = m.land
    .map((ring) => `<polygon points="${ring.map(([a, b]) => P(a, b)).join(" ")}" class="land"/>`)
    .join("");
  const track = m.track?.length
    ? `<polyline points="${m.track.map(([a, b]) => P(a, b)).join(" ")}" class="track"/>`
    : "";
  const marks = m.points
    .map((p) => {
      const [cx, cy] = P(p.lon, p.lat).split(",");
      return p.kind === "radar"
        ? `<rect x="${Number(cx) - 5}" y="${Number(cy) - 5}" width="10" height="10" class="radar"/>`
        : `<circle cx="${cx}" cy="${cy}" r="9" class="ev"/><text x="${cx}" y="${Number(cy) + 4}" class="evn">${p.n}</text>`;
    })
    .join("");
  const kmBar = (10 / 111.32 / k) * k * s; // 10 km in px
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="Map of the evidence locations">
<rect width="${w}" height="${h}" class="sea"/>${land}${track}${marks}
<rect x="12" y="${h - 18}" width="${kmBar.toFixed(1)}" height="4" class="bar"/><text x="12" y="${h - 22}" class="lbl">10 km</text>
<text x="${w - 8}" y="${h - 8}" class="lbl" text-anchor="end">Coastline: Natural Earth (public domain)</text></svg>`;
}

export function renderHtml(p: {
  doc: J;
  jsonSha: string;
  kid: string;
  verifyUrl: string;
  crops: Map<string, { png?: string; note?: string }>;
  map: string;
  trackWithheld: boolean;
}): string {
  const a = p.doc.assessment as J;
  const v = p.doc.vessel as J;
  const id = v.current_identity as J;
  const verdict = a.verdict as J;
  const flags = new Set<string>(verdict?.compliance_flag_ids ?? []);
  const evidence = (a.evidence as J[]) ?? [];
  const position = evidence.filter((e) => !flags.has(e.id));
  const compliance = evidence.filter((e) => flags.has(e.id));
  const t = (s: string) =>
    new Date(s)
      .toISOString()
      .replace("T", " ")
      .replace(/\.\d{3}Z$/, " UTC");
  const badge = (e: J) =>
    `<span class="b ${esc(e.polarity)}">${esc(e.polarity)} · ${esc(e.strength)}</span>`;
  const ev = (e: J, n: number) => {
    const crop = p.crops.get(e.id);
    const ie = (e.innocent_explanations as J[]) ?? [];
    const nt = e.neighbour_test as J | null;
    return `<section class="ev-item"><h4>${n}. ${esc(e.rule_id)} ${esc(e.title)} ${badge(e)}${e.illustrative ? ' <span class="b ill">illustrative</span>' : ""}</h4>
<p>${esc(e.text)}</p>
${e.time_range ? `<p class="meta">Time: ${esc(t(e.time_range.from))}${e.time_range.to !== e.time_range.from ? ` – ${esc(t(e.time_range.to))}` : ""}</p>` : ""}
${ie.length ? `<table class="ie"><tr><th>Innocent explanation</th><th>Status</th><th>Basis</th></tr>${ie.map((x) => `<tr><td>${esc(x.label)}</td><td>${esc(String(x.status).replaceAll("_", " "))}</td><td>${esc(x.basis)}</td></tr>`).join("")}</table>` : ""}
${nt ? `<p class="meta">Neighbour test: ${esc(nt.result)} (${esc(nt.neighbours_affected)} of ${esc(nt.neighbours_considered)} vessels within ${esc(nt.radius_nm)} nm affected)</p>` : ""}
<p class="meta">Sources: ${esc((e.sources as string[]).join(", "))}</p>
${crop?.png ? `<figure><img src="data:image/png;base64,${crop.png}" alt="Sentinel-1 crop for evidence ${n}"/><figcaption>Square = radar target in the real image; circle = AIS position at image time (corrected for SAR azimuth shift). Contains modified Copernicus Sentinel data.</figcaption></figure>` : crop?.note ? `<p class="note">${esc(crop.note)}</p>` : ""}
</section>`;
  };
  const m = a.manifest as J;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Carpathum Grid report ${esc(p.doc.report_id)}</title>
<style>
@page{size:A4;margin:16mm 14mm}body{font-family:"DejaVu Sans",Arial,sans-serif;font-size:10.5pt;color:#1b2430;line-height:1.4;margin:0}
h1{font-size:17pt;margin:0 0 2mm}h2{font-size:12.5pt;border-bottom:1px solid #c7ced8;padding-bottom:1mm;margin:6mm 0 2mm}h4{margin:2mm 0 1mm;font-size:10.5pt}
.meta{color:#55606e;font-size:9pt;margin:.5mm 0}.banner{padding:2mm 3mm;margin:2mm 0;font-weight:bold;border-radius:2px}
.ill{background:#c43c9f;color:#fff}.demo{background:#e8a33d;color:#1b2430}.verdict{border:2px solid #1b2430;padding:3mm;border-radius:3px;margin:2mm 0}
.verdict .cls{font-size:13pt;font-weight:bold}.b{font-size:8pt;padding:.3mm 1.5mm;border-radius:2px;font-weight:normal;border:1px solid #9aa4b2;margin-left:1mm}
.b.incriminating{border-color:#b3412f;color:#b3412f}.b.exculpatory{border-color:#2f7d4f;color:#2f7d4f}.b.ill{background:#c43c9f;color:#fff;border-color:#c43c9f}
table{border-collapse:collapse;width:100%;font-size:9pt;margin:1mm 0}td,th{border:1px solid #d3d9e1;padding:1mm 1.5mm;text-align:left;vertical-align:top}th{background:#eef1f5}
.ev-item{page-break-inside:avoid;border-left:3px solid #c7ced8;padding-left:3mm;margin:3mm 0}figure{margin:2mm 0}figure img{width:62mm;height:62mm;image-rendering:auto}
figcaption,.note{font-size:8.5pt;color:#55606e}.note{font-style:italic}svg .sea{fill:#e8f0f7}svg .land{fill:#d9d4c7;stroke:#a89f8a;stroke-width:.6}
svg .track{fill:none;stroke:#2b6cb0;stroke-width:1.5}svg .ev{fill:#fff;stroke:#b3412f;stroke-width:2}svg .evn{font-size:10px;text-anchor:middle;fill:#b3412f;font-weight:bold}
svg .radar{fill:none;stroke:#d08c1a;stroke-width:2}svg .bar{fill:#1b2430}svg .lbl{font-size:10px;fill:#55606e}code{font-size:8.5pt;word-break:break-all}
</style></head><body>
<h1>Carpathum Grid · Voyage assessment report</h1>
<p class="meta">Report <code>${esc(p.doc.report_id)}</code> · generated ${esc(t(p.doc.generated_at))} · assessment <code>${esc(a.id)}</code> · window ${esc(t(a.window.from))} – ${esc(t(a.window.to))}</p>
${a.illustrative ? '<div class="banner ill">ILLUSTRATIVE SCENARIO: this case is constructed on top of real data to show how the engine reasons. It is not an observation.</div>' : ""}
${p.doc.demo ? '<div class="banner demo">DEMO: demo-only data sources contributed to this report; not for commercial decisions.</div>' : ""}
<h2>Vessel</h2>
<table><tr><th>Name</th><td>${esc(id.name)}</td><th>IMO</th><td>${esc(id.imo ?? "–")}</td></tr>
<tr><th>MMSI</th><td>${esc(id.mmsi ?? "–")}</td><th>MMSI country (MID)</th><td>${esc(id.mmsi_mid_flag ?? "–")}</td></tr>
<tr><th>Type</th><td>${esc(id.ship_type ?? "–")}</td><th>Length (AIS)</th><td>${id.length_m ? `${esc(id.length_m)} m` : "–"}</td></tr></table>
${(v.sanctions as J[])?.length ? `<p><b>Sanctions lists:</b></p><table><tr><th>List</th><th>Entry</th><th>Name on list</th><th>Listed / applies from</th><th>List version</th></tr>${(v.sanctions as J[]).map((s) => `<tr><td>${esc(s.list_id)}</td><td>${esc(s.entry_ref)}</td><td>${esc(s.name_on_list)}</td><td>${esc(s.listed_on ?? "not published")}</td><td><code>${esc(s.list_version)}</code></td></tr>`).join("")}</table>` : ""}
<h2>Verdict</h2>
<div class="verdict"><div class="cls">${esc(VERDICT_LABEL[verdict?.class] ?? verdict?.class)}</div>
<p>${esc(verdict?.summary)}</p><p class="meta">Class <code>${esc(verdict?.class)}</code> · confidence <b>${esc(verdict?.confidence)}</b> (ordinal, not a calibrated probability) · policy ${esc(verdict?.policy_version)} clause ${esc(verdict?.policy_clause)}</p></div>
${compliance.length ? `<h2>Compliance flags</h2><p class="meta">These findings do not change the verdict, which concerns position integrity only.</p>${compliance.map((e, i) => ev(e, i + 1)).join("")}` : ""}
<h2>Map</h2>${p.map}<p class="meta">Numbered circles = evidence locations; squares = radar targets.${p.trackWithheld ? " The AIS track is not drawn: the AIS source's licence does not permit redistributing raw positions in this report." : ""}</p>
<h2>Evidence</h2>${position.length ? position.map((e, i) => ev(e, i + 1)).join("") : '<p class="note">No position evidence items.</p>'}
<h2>Limitations</h2>${(a.limitations as J[]).length ? `<ul>${(a.limitations as J[]).map((l) => `<li>${esc(l.text)}</li>`).join("")}</ul>` : "<p>None recorded.</p>"}
<h2>Data coverage</h2><table><tr><th>Source</th><th>Kind</th><th>State</th><th>Data as of</th></tr>${(a.data_coverage as J[]).map((d) => `<tr><td>${esc(d.source_id)}</td><td>${esc(d.kind)}</td><td>${esc(d.state)}</td><td>${esc(d.data_as_of ?? "–")}</td></tr>`).join("")}</table>
<h2>Error rates</h2><table><tr><th>Component</th><th>Metric</th><th>Status</th><th>Method</th></tr>${(a.error_rates as J[]).map((r) => `<tr><td>${esc(r.component)}</td><td>${esc(r.metric)}</td><td>${esc(String(r.status).replaceAll("_", " "))}</td><td>${esc(r.method ?? "")}</td></tr>`).join("")}</table>
<h2>Method and reproducibility</h2><table>
<tr><th>Manifest hash</th><td><code>${esc(m?.sha256)}</code></td></tr><tr><th>Ruleset</th><td>${esc(m?.ruleset_version)} · runner ${esc(m?.runner_version)}</td></tr>
<tr><th>Policy · wording</th><td>${esc(m?.policy_version)} · ${esc(m?.wording_version)}</td></tr><tr><th>Detector</th><td>${esc(((m?.models as J[]) ?? []).map((x) => x.name).join(", ") || "–")}</td></tr>
<tr><th>Sanctions list versions</th><td>${esc(
    Object.entries((m?.sanctions_list_versions as J) ?? {})
      .map(([k, x]) => `${k} ${x}`)
      .join(" · "),
  )}</td></tr><tr><th>Code</th><td><code>${esc(m?.code_git_sha)}</code></td></tr></table>
<h2>Attribution</h2><ul>${(p.doc.attribution as string[]).map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
<h2>Disclaimer</h2><p>${esc(p.doc.disclaimer)}</p>
<h2>Verification</h2><p>This report's canonical JSON (RFC 8785) has SHA-256 <code>${esc(p.jsonSha)}</code>. The JSON and this PDF are signed together with Ed25519 key <code>${esc(p.kid)}</code>; a document cannot contain its own hash, so the PDF hash and the signature are published at <code>${esc(p.verifyUrl)}</code>, and the public keys at <code>/v1/signing-keys</code>.</p>
</body></html>`;
}

/** Print HTML to PDF with headless Chromium (CHROME_PATH). Returns the PDF bytes. */
export async function printPdf(html: string): Promise<{ pdf: Uint8Array; chrome: string }> {
  const chrome = required("CHROME_PATH");
  const dir = await mkdtemp(join(tmpdir(), "cg-report-"));
  try {
    await Bun.write(join(dir, "report.html"), html);
    const p = Bun.spawn(
      [
        chrome,
        "--headless",
        "--no-sandbox",
        "--disable-gpu",
        "--no-pdf-header-footer",
        "--virtual-time-budget=3000",
        `--print-to-pdf=${join(dir, "report.pdf")}`,
        `file://${join(dir, "report.html")}`,
      ],
      { stdout: "ignore", stderr: "pipe" },
    );
    const code = await p.exited;
    const pdfFile = Bun.file(join(dir, "report.pdf"));
    if (code !== 0 || !(await pdfFile.exists()))
      throw new Error(
        `chromium exited ${code}: ${(await new Response(p.stderr).text()).slice(-400)}`,
      );
    const version = Bun.spawnSync([chrome, "--version"]).stdout.toString().trim();
    return { pdf: new Uint8Array(await pdfFile.arrayBuffer()), chrome: version };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
