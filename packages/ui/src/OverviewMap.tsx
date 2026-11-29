/**
 * Overview map: every vessel in an area (coloured by latest verdict), the radar detections of a
 * satellite pass, interference cells and the scene outline. Offline like VesselMap: bundled Natural
 * Earth land, no tile or glyph server. Popups are built with textContent (no HTML injection).
 */

import type {} from "geojson";
import { useEffect, useRef } from "react";
import land from "./assets/land.json";
import { fmtTime, matchLabel, verdictLabel } from "./labels";
import {
  type GeoJSONSource,
  type LngLatBoundsLike,
  type MapLayerMouseEvent,
  Map as MlMap,
  NavigationControl,
  Popup,
  ScaleControl,
  token,
} from "./maplibre";

type FC = GeoJSON.FeatureCollection;
const EMPTY: FC = { type: "FeatureCollection", features: [] };

/** The VesselSummary fields the map uses (kept structural so the UI package needs no API types). */
export interface OverviewVessel {
  id: string;
  current_identity: { name?: string | null; ship_type?: string | null; length_m?: number | null };
  sanctioned?: boolean;
  illustrative?: boolean;
  latest_verdict?: string | null;
  last_position?: { time?: string; geometry?: { type: string; coordinates?: unknown } } | null;
}

export interface OverviewLayers {
  vessels: boolean;
  detections: boolean;
  cells: boolean;
  footprint: boolean;
}

export interface OverviewMapProps {
  vessels: OverviewVessel[];
  detections?: FC | null;
  cells?: FC | null;
  footprint?: GeoJSON.Geometry | null;
  layers: OverviewLayers;
  /** The moment the positions describe; older positions are faded and their age shown. */
  asOf?: string | null;
  bounds?: [number, number, number, number];
  onOpenVessel?: (id: string) => void;
  className?: string;
}

const LAYERS: Record<keyof OverviewLayers, string[]> = {
  vessels: ["vessels"],
  detections: ["detections"],
  cells: ["cells", "cells-illustrative"],
  footprint: ["footprint"],
};

/** Positions older than this (relative to asOf) are drawn faded. */
export const STALE_AFTER_MIN = 15;

export function vesselsToGeoJson(vessels: OverviewVessel[], asOf?: string | null): FC {
  const ref = asOf ? Date.parse(asOf) : null;
  const features: GeoJSON.Feature[] = [];
  for (const v of vessels) {
    const g = v.last_position?.geometry;
    if (g?.type !== "Point") continue;
    const tone = v.latest_verdict ? verdictLabel(v.latest_verdict).tone : "none";
    features.push({
      type: "Feature",
      geometry: g as GeoJSON.Point,
      properties: {
        id: v.id,
        name: v.current_identity.name ?? "(no name)",
        ship_type: v.current_identity.ship_type ?? null,
        length_m: v.current_identity.length_m ?? null,
        verdict: v.latest_verdict ?? null,
        tone,
        assessed: Boolean(v.latest_verdict),
        sanctioned: Boolean(v.sanctioned),
        illustrative: Boolean(v.illustrative),
        time: v.last_position?.time ?? null,
        age_min:
          ref && v.last_position?.time
            ? Math.max(0, Math.round((ref - Date.parse(v.last_position.time)) / 60_000))
            : 0,
      },
    });
  }
  return { type: "FeatureCollection", features };
}

function popupContent(lines: (string | null)[], badge: string | null, open?: () => void) {
  const root = document.createElement("div");
  root.style.font = "13px var(--cg-font, sans-serif)";
  root.style.color = "#1b2430";
  lines.forEach((t, i) => {
    if (!t) return;
    const d = document.createElement("div");
    d.textContent = t;
    if (i === 0) d.style.fontWeight = "600";
    root.appendChild(d);
  });
  if (badge) {
    const b = document.createElement("div");
    b.textContent = badge;
    b.style.cssText = "color:#c43c9f;font-weight:600;margin-top:2px";
    root.appendChild(b);
  }
  if (open) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "Open vessel";
    btn.className = "btn";
    btn.style.marginTop = "6px";
    btn.addEventListener("click", open);
    root.appendChild(btn);
  }
  return root;
}

const truthy = (v: unknown) => v === true || v === "true";

export function OverviewMap({
  vessels,
  detections,
  cells,
  footprint,
  layers,
  asOf,
  bounds,
  onOpenVessel,
  className,
}: OverviewMapProps) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<MlMap | null>(null);
  const openRef = useRef(onOpenVessel);
  openRef.current = onOpenVessel;
  const fitted = useRef(false);

  useEffect(() => {
    if (!el.current) return;
    const verdictColor = [
      "match",
      ["get", "tone"],
      "clean",
      token("--cg-verdict-clean", "#2f7d4f"),
      "victim",
      token("--cg-verdict-victim", "#2b6cb0"),
      "suspected",
      token("--cg-verdict-suspected", "#b3412f"),
      "insufficient",
      token("--cg-verdict-insufficient", "#7a6a2c"),
      "#8a94a3",
    ];
    const m = new MlMap({
      container: el.current,
      attributionControl: {
        compact: true,
        customAttribution:
          "Coastline: Natural Earth · AIS: Danish Maritime Authority · Contains modified Copernicus Sentinel data",
      },
      style: {
        version: 8,
        sources: {
          land: { type: "geojson", data: land as unknown as FC },
          footprint: { type: "geojson", data: EMPTY },
          cells: { type: "geojson", data: EMPTY },
          detections: { type: "geojson", data: EMPTY },
          vessels: { type: "geojson", data: EMPTY },
        },
        layers: [
          {
            id: "sea",
            type: "background",
            paint: { "background-color": token("--cg-sea", "#e3edf6") },
          },
          {
            id: "land",
            type: "fill",
            source: "land",
            paint: {
              "fill-color": token("--cg-land", "#d9d4c7"),
              "fill-outline-color": token("--cg-land-line", "#a89f8a"),
            },
          },
          {
            id: "cells",
            type: "fill",
            source: "cells",
            paint: {
              "fill-color": [
                "match",
                ["get", "state"],
                "jammed",
                token("--cg-cell-jammed", "rgba(179,65,47,.45)"),
                "degraded",
                token("--cg-cell-degraded", "rgba(208,140,26,.35)"),
                "rgba(0,0,0,0)",
              ],
              "fill-outline-color": "rgba(0,0,0,0.15)",
            },
          },
          {
            id: "cells-illustrative",
            type: "line",
            source: "cells",
            filter: ["==", ["get", "illustrative"], true],
            paint: {
              "line-color": token("--cg-illustrative", "#c43c9f"),
              "line-width": 2,
            },
          },
          {
            id: "footprint",
            type: "line",
            source: "footprint",
            paint: {
              "line-color": token("--cg-accent", "#2b6cb0"),
              "line-width": 1.5,
              "line-dasharray": [3, 2],
            },
          },
          {
            id: "detections",
            type: "circle",
            source: "detections",
            paint: {
              "circle-radius": 9,
              "circle-color": "rgba(0,0,0,0)",
              "circle-stroke-width": 2.5,
              "circle-stroke-color": [
                "match",
                ["get", "class"],
                "matched",
                token("--cg-exculpatory", "#2f7d4f"),
                "dark",
                token("--cg-incriminating", "#b3412f"),
                "fake_position",
                token("--cg-radar", "#d08c1a"),
                "#8a94a3",
              ],
            },
          },
          {
            id: "vessels",
            type: "circle",
            source: "vessels",
            layout: { "circle-sort-key": ["case", ["get", "assessed"], 1, 0] },
            paint: {
              "circle-radius": ["case", ["get", "sanctioned"], 7, ["get", "assessed"], 5.5, 3.5],
              "circle-color": verdictColor as unknown as string,
              "circle-opacity": ["case", [">", ["get", "age_min"], STALE_AFTER_MIN], 0.35, 1],
              "circle-stroke-opacity": [
                "case",
                [">", ["get", "age_min"], STALE_AFTER_MIN],
                0.35,
                1,
              ],
              "circle-stroke-width": [
                "case",
                ["get", "illustrative"],
                3,
                ["get", "sanctioned"],
                3,
                1,
              ],
              "circle-stroke-color": [
                "case",
                ["get", "illustrative"],
                token("--cg-illustrative", "#c43c9f"),
                ["get", "sanctioned"],
                "#111111",
                "#ffffff",
              ],
            },
          },
        ],
      },
      center: [15.6, 55.1],
      zoom: 7,
    });
    m.on("error", (e) => console.warn("[map]", e.error?.message ?? e));
    m.addControl(new NavigationControl({ showCompass: false }), "top-right");
    m.addControl(new ScaleControl({ unit: "metric" }), "bottom-left");
    for (const id of ["vessels", "detections"]) {
      m.on("mouseenter", id, () => {
        m.getCanvas().style.cursor = "pointer";
      });
      m.on("mouseleave", id, () => {
        m.getCanvas().style.cursor = "";
      });
    }
    m.on("click", (ev: MapLayerMouseEvent) => {
      const hits = m.queryRenderedFeatures(ev.point, {
        layers: ["vessels", "detections"].filter(
          (l) => m.getLayoutProperty(l, "visibility") !== "none",
        ),
      });
      const f = hits.find((h) => h.layer.id === "vessels") ?? hits[0];
      if (!f) return;
      const p = f.properties as Record<string, unknown>;
      const popup = new Popup({ maxWidth: "280px" }).setLngLat(ev.lngLat);
      const open = (id: unknown) =>
        typeof id === "string" && id && openRef.current
          ? () => {
              popup.remove();
              openRef.current?.(id);
            }
          : undefined;
      if (f.layer.id === "vessels") {
        popup.setDOMContent(
          popupContent(
            [
              String(p.name),
              [p.ship_type, p.length_m ? `${p.length_m} m` : null].filter(Boolean).join(" · ") ||
                null,
              truthy(p.sanctioned) ? "On a sanctions list" : null,
              `Verdict: ${verdictLabel(p.verdict === "null" ? null : (p.verdict as string | null)).label}`,
              `Position: ${fmtTime(p.time as string | null)}${
                Number(p.age_min) > 0 ? ` (${p.age_min} min before the selected time)` : ""
              }`,
            ],
            truthy(p.illustrative) ? "ILLUSTRATIVE (constructed case)" : null,
            open(p.id),
          ),
        );
      } else {
        popup.setDOMContent(
          popupContent(
            [
              `Radar detection: ${matchLabel(String(p.class))}`,
              p.radar_length_m ? `Radar length ${p.radar_length_m} m` : null,
              p.distance_m != null && p.distance_m !== "null"
                ? `${p.distance_m} m from the AIS position`
                : null,
            ],
            truthy(p.illustrative) ? "ILLUSTRATIVE (constructed return)" : null,
            open(p.vessel_id),
          ),
        );
      }
      popup.addTo(m);
    });
    map.current = m;
    return () => {
      m.remove();
      map.current = null;
    };
  }, []);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const apply = () => {
      const vfc = vesselsToGeoJson(vessels, asOf);
      (m.getSource("vessels") as GeoJSONSource | undefined)?.setData(vfc);
      (m.getSource("detections") as GeoJSONSource | undefined)?.setData(detections ?? EMPTY);
      (m.getSource("cells") as GeoJSONSource | undefined)?.setData(cells ?? EMPTY);
      (m.getSource("footprint") as GeoJSONSource | undefined)?.setData(
        footprint ? { type: "Feature", geometry: footprint, properties: {} } : EMPTY,
      );
      if (!fitted.current && (bounds || vfc.features.length)) {
        let b: LngLatBoundsLike | undefined = bounds;
        if (!b) {
          const xs = vfc.features.map((f) => (f.geometry as GeoJSON.Point).coordinates);
          b = [
            Math.min(...xs.map((c) => c[0] as number)),
            Math.min(...xs.map((c) => c[1] as number)),
            Math.max(...xs.map((c) => c[0] as number)),
            Math.max(...xs.map((c) => c[1] as number)),
          ];
        }
        m.fitBounds(b, { padding: 30, duration: 0 });
        fitted.current = true;
      }
    };
    if (m.isStyleLoaded()) apply();
    else m.once("load", apply);
  }, [vessels, detections, cells, footprint, bounds, asOf]);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const apply = () => {
      for (const [k, ids] of Object.entries(LAYERS))
        for (const id of ids)
          m.setLayoutProperty(
            id,
            "visibility",
            layers[k as keyof OverviewLayers] ? "visible" : "none",
          );
    };
    if (m.isStyleLoaded()) apply();
    else m.once("load", apply);
  }, [layers]);

  return <div ref={el} className={`cg-map ${className ?? ""}`} />;
}

export function OverviewLegend() {
  const dot = (bg: string, ring = "#fff", size = 10) => ({
    background: bg,
    border: `2px solid ${ring}`,
    borderRadius: "50%",
    width: size,
    height: size,
  });
  const ring = (c: string) => ({
    border: `2px solid ${c}`,
    borderRadius: "50%",
    background: "transparent",
  });
  return (
    <div className="cg-legend">
      <span>
        <i style={dot("var(--cg-verdict-clean)")} />
        No anomaly found
      </span>
      <span>
        <i style={dot("var(--cg-verdict-victim)")} />
        Interference victim
      </span>
      <span>
        <i style={dot("var(--cg-verdict-suspected)")} />
        Suspected (manipulation, dark activity)
      </span>
      <span>
        <i style={dot("var(--cg-verdict-insufficient)")} />
        Insufficient evidence
      </span>
      <span>
        <i style={dot("#8a94a3", "#fff", 7)} />
        Not assessed
      </span>
      <span>
        <i style={dot("#8a94a3", "#111")} />
        On a sanctions list
      </span>
      <span>
        <i style={dot("#8a94a3", "var(--cg-illustrative)")} />
        Illustrative
      </span>
      <span>
        <i style={ring("var(--cg-exculpatory)")} />
        Radar + AIS match
      </span>
      <span>
        <i style={ring("var(--cg-incriminating)")} />
        Radar target, no AIS
      </span>
      <span>
        <i style={ring("var(--cg-radar)")} />
        AIS, no radar target
      </span>
      <span>
        <i style={ring("#8a94a3")} />
        Radar, undetermined
      </span>
      <span>
        <i style={{ background: "var(--cg-cell-degraded)" }} />
        GNSS degraded / jammed (aircraft)
      </span>
    </div>
  );
}
