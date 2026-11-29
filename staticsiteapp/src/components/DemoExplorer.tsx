import type { Assessment, EvidenceItem } from "@carpathum/api-client";
import {
  AssessmentView,
  IllustrativeBadge,
  MapLegend,
  VesselMap,
  verdictLabel,
} from "@carpathum/ui";
import { useMemo, useState } from "react";
import assessmentsJson from "../data/demo/assessments.json";
import cellsCaseA from "../data/demo/cells-case-a.json";
import cellsPass from "../data/demo/cells-pass.json";
import detections from "../data/demo/detections.json";
import scenario from "../data/demo/scenario.json";

const assessments = assessmentsJson as unknown as Record<string, Assessment>;
type FC = GeoJSON.FeatureCollection;

function Crop({ e, base }: { e: EvidenceItem; base: string }) {
  const [failed, setFailed] = useState(false);
  if (!e.scene_id) return null;
  if (failed)
    return (
      <p className="cg-muted">
        <i>
          No real-image crop: this evidence rests on a constructed (illustrative) radar return,
          which real imagery cannot show.
        </i>
      </p>
    );
  return (
    <img
      className="cg-crop"
      src={`${base}demo/crops/${e.id}.png`}
      alt={`Sentinel-1 radar crop for ${e.rule_id}`}
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}

export default function DemoExplorer({ base }: { base: string }) {
  const [sel, setSel] = useState(scenario.cases[0]?.assessment_id ?? "");
  const a = assessments[sel];
  const cells = useMemo<FC>(
    () => ({
      type: "FeatureCollection",
      features: [...(cellsPass as FC).features, ...(cellsCaseA as FC).features],
    }),
    [],
  );
  const pts = (a?.evidence ?? [])
    .map((e, i) =>
      e.geometry?.type === "Point"
        ? {
            n: i + 1,
            lon: (e.geometry.coordinates as number[])[0] as number,
            lat: (e.geometry.coordinates as number[])[1] as number,
          }
        : null,
    )
    .filter((p): p is { n: number; lon: number; lat: number } => p !== null);
  const bounds = pts.length
    ? ([
        Math.min(...pts.map((p) => p.lon)) - 0.4,
        Math.min(...pts.map((p) => p.lat)) - 0.25,
        Math.max(...pts.map((p) => p.lon)) + 0.4,
        Math.max(...pts.map((p) => p.lat)) + 0.25,
      ] as [number, number, number, number])
    : undefined;
  return (
    <div
      style={{ display: "grid", gridTemplateColumns: "minmax(280px, 340px) 1fr", gap: 16 }}
      className="demo-grid"
    >
      <nav aria-label="Demo cases" style={{ display: "grid", gap: 8, alignContent: "start" }}>
        {scenario.cases.map((c, i) => (
          <button
            key={c.assessment_id}
            type="button"
            className="card"
            onClick={() => setSel(c.assessment_id)}
            aria-pressed={sel === c.assessment_id}
            style={{
              textAlign: "left",
              cursor: "pointer",
              outline: sel === c.assessment_id ? "2px solid var(--cg-accent)" : undefined,
              font: "inherit",
              color: "inherit",
            }}
          >
            <b>
              {i + 1}. {verdictLabel(c.expected_verdict).label}
            </b>
            <div className="cg-muted" style={{ marginTop: 4 }}>
              {c.label}
            </div>
            <div style={{ marginTop: 6 }}>
              {c.illustrative ? <IllustrativeBadge /> : <span className="cg-badge">Real data</span>}{" "}
              <span className="cg-muted">{c.vessel.current_identity.name}</span>
            </div>
          </button>
        ))}
      </nav>
      <div>
        <div style={{ height: 380 }}>
          <VesselMap
            detections={detections as unknown as FC}
            cells={cells}
            evidence={pts}
            bounds={bounds}
          />
        </div>
        <MapLegend />
        {a ? (
          <div style={{ marginTop: 16 }}>
            <AssessmentView a={a} cropFor={(e) => <Crop e={e} base={base} />} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
