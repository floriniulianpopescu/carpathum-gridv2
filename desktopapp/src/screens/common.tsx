import type { VesselSummary } from "@carpathum/api-client";
import { IllustrativeBadge, verdictLabel } from "@carpathum/ui";
import { Link } from "@tanstack/react-router";

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p className="banner error" role="alert">
      {error instanceof Error ? error.message : String(error)}
    </p>
  );
}

export function VesselRow({ v }: { v: VesselSummary }) {
  const id = v.current_identity;
  return (
    <li className="card" style={{ listStyle: "none", marginBottom: 8 }}>
      <Link to="/vessels/$id" params={{ id: v.id }} style={{ fontWeight: 600, fontSize: 15 }}>
        {id.name ?? "(no name)"}
      </Link>{" "}
      {v.sanctioned ? <span className="cg-badge sanctioned">On a sanctions list</span> : null}{" "}
      {v.illustrative ? <IllustrativeBadge /> : null}
      <div className="cg-muted">
        IMO {id.imo ?? "–"} · MMSI {id.mmsi ?? "–"} · {id.ship_type ?? "type unknown"}
        {id.length_m ? ` · ${id.length_m} m` : ""} · latest verdict:{" "}
        {v.latest_verdict ? verdictLabel(v.latest_verdict).label : "none"}
      </div>
    </li>
  );
}

/** <input type=datetime-local> value ↔ RFC 3339 UTC (the UI states that times are UTC). */
export const toLocalInput = (iso: string) => iso.slice(0, 16);
export const fromLocalInput = (v: string) => `${v}:00Z`;
