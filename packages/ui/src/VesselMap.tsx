/**
 * Map for vessels, detections, interference cells and evidence. Offline: the basemap is a bundled
 * Natural Earth land layer (no tile server, no API key); numbered evidence markers are HTML markers
 * (no glyph server needed). Colours come from the design tokens.
 */

import type {} from "geojson";
import {
  type GeoJSONSource,
  type LngLatBoundsLike,
  type MapLayerMouseEvent,
  Marker,
  Map as MlMap,
  NavigationControl,
  Popup,
  ScaleControl,
  setWorkerUrl,
} from "maplibre-gl";
// MapLibre 6 ships its worker as a separate ES module that bundlers do not emit on their own:
// let Vite bundle it (with the shared chunk it imports) and tell MapLibre where it is.
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { useEffect, useRef } from "react";
import land from "./assets/land.json";
import { matchLabel } from "./labels";

type FC = GeoJSON.FeatureCollection;
const EMPTY: FC = { type: "FeatureCollection", features: [] };
setWorkerUrl(workerUrl);

export interface VesselMapProps {
  track?: FC | null;
  detections?: FC | null;
  cells?: FC | null;
  evidence?: { n: number; lon: number; lat: number }[];
  /** Fit to these bounds; otherwise fit to the data. */
  bounds?: [number, number, number, number];
  className?: string;
}

const css = (name: string, fallback: string) => {
  if (typeof document === "undefined") return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
};

function dataBounds(
  fcs: (FC | null | undefined)[],
  pts: { lon: number; lat: number }[],
): LngLatBoundsLike | null {
  let x0 = 180,
    y0 = 90,
    x1 = -180,
    y1 = -90,
    n = 0;
  const add = (x: number, y: number) => {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
    n++;
  };
  for (const fc of fcs) {
    for (const f of fc?.features ?? []) {
      const g = f.geometry;
      if (g?.type === "Point") add(g.coordinates[0] as number, g.coordinates[1] as number);
      else if (g?.type === "LineString")
        for (const c of g.coordinates) add(c[0] as number, c[1] as number);
      else if (g?.type === "Polygon")
        for (const c of g.coordinates[0] ?? []) add(c[0] as number, c[1] as number);
    }
  }
  for (const p of pts) add(p.lon, p.lat);
  if (!n) return null;
  const pad = 0.05;
  return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
}

export function VesselMap({
  track,
  detections,
  cells,
  evidence = [],
  bounds,
  className,
}: VesselMapProps) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<MlMap | null>(null);
  const markers = useRef<Marker[]>([]);

  useEffect(() => {
    if (!el.current) return;
    const m = new MlMap({
      container: el.current,
      attributionControl: {
        compact: true,
        customAttribution: "Coastline: Natural Earth · Contains modified Copernicus Sentinel data",
      },
      style: {
        version: 8,
        sources: {
          land: { type: "geojson", data: land as unknown as FC },
          cells: { type: "geojson", data: EMPTY },
          track: { type: "geojson", data: EMPTY },
          detections: { type: "geojson", data: EMPTY },
        },
        layers: [
          {
            id: "sea",
            type: "background",
            paint: { "background-color": css("--cg-sea", "#e3edf6") },
          },
          {
            id: "land",
            type: "fill",
            source: "land",
            paint: {
              "fill-color": css("--cg-land", "#d9d4c7"),
              "fill-outline-color": css("--cg-land-line", "#a89f8a"),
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
                css("--cg-cell-jammed", "rgba(179,65,47,.45)"),
                "degraded",
                css("--cg-cell-degraded", "rgba(208,140,26,.35)"),
                "rgba(0,0,0,0)",
              ],
              "fill-outline-color": [
                "case",
                ["boolean", ["get", "illustrative"], false],
                css("--cg-illustrative", "#c43c9f"),
                "rgba(0,0,0,0.15)",
              ],
            },
          },
          {
            id: "track",
            type: "line",
            source: "track",
            paint: { "line-color": css("--cg-track", "#2b6cb0"), "line-width": 2 },
          },
          {
            id: "track-pts",
            type: "circle",
            source: "track",
            paint: { "circle-radius": 1.6, "circle-color": css("--cg-track", "#2b6cb0") },
          },
          {
            id: "detections",
            type: "circle",
            source: "detections",
            paint: {
              "circle-radius": 6,
              "circle-stroke-width": ["case", ["boolean", ["get", "illustrative"], false], 3, 1.5],
              "circle-stroke-color": [
                "case",
                ["boolean", ["get", "illustrative"], false],
                css("--cg-illustrative", "#c43c9f"),
                "#fff",
              ],
              "circle-color": [
                "match",
                ["get", "class"],
                "matched",
                css("--cg-exculpatory", "#2f7d4f"),
                "dark",
                css("--cg-incriminating", "#b3412f"),
                "fake_position",
                css("--cg-radar", "#d08c1a"),
                "#8a94a3",
              ],
            },
          },
        ],
      },
      center: [16, 55.3],
      zoom: 6,
    });
    // Surface map errors (style, worker, WebGL) instead of failing silently.
    m.on("error", (e) => console.warn("[map]", e.error?.message ?? e));
    m.addControl(new NavigationControl({ showCompass: false }), "top-right");
    m.addControl(new ScaleControl({ unit: "metric" }), "bottom-left");
    m.on("click", "detections", (ev: MapLayerMouseEvent) => {
      const p = ev.features?.[0]?.properties as Record<string, unknown> | undefined;
      if (!p) return;
      const lines = [
        matchLabel(String(p.class)),
        p.mmsi ? `MMSI ${p.mmsi}` : null,
        p.radar_length_m ? `radar ${p.radar_length_m} m` : null,
        p.distance_m ? `${p.distance_m} m from AIS` : null,
        p.illustrative === true || p.illustrative === "true" ? "ILLUSTRATIVE" : null,
      ].filter(Boolean);
      new Popup().setLngLat(ev.lngLat).setText(lines.join(" · ")).addTo(m);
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
      (m.getSource("track") as GeoJSONSource | undefined)?.setData(track ?? EMPTY);
      (m.getSource("detections") as GeoJSONSource | undefined)?.setData(detections ?? EMPTY);
      (m.getSource("cells") as GeoJSONSource | undefined)?.setData(cells ?? EMPTY);
      for (const mk of markers.current) mk.remove();
      markers.current = evidence.map((p) => {
        const d = document.createElement("div");
        d.textContent = String(p.n);
        d.setAttribute("aria-label", `Evidence ${p.n}`);
        Object.assign(d.style, {
          width: "22px",
          height: "22px",
          borderRadius: "50%",
          background: "#fff",
          border: `2px solid ${css("--cg-incriminating", "#b3412f")}`,
          color: css("--cg-incriminating", "#b3412f"),
          font: "bold 12px sans-serif",
          display: "grid",
          placeItems: "center",
        });
        return new Marker({ element: d }).setLngLat([p.lon, p.lat]).addTo(m);
      });
      const b = bounds ?? dataBounds([track, detections], evidence);
      if (b) m.fitBounds(b, { padding: 40, maxZoom: 12, duration: 0 });
    };
    if (m.isStyleLoaded()) apply();
    else m.once("load", apply);
  }, [track, detections, cells, evidence, bounds]);

  return <div ref={el} className={`cg-map ${className ?? ""}`} />;
}

export function MapLegend() {
  const i = (v: string) => ({ background: `var(${v})` });
  return (
    <div className="cg-legend">
      <span>
        <i style={i("--cg-exculpatory")} />
        Radar + AIS match
      </span>
      <span>
        <i style={i("--cg-incriminating")} />
        Radar target, no AIS
      </span>
      <span>
        <i style={i("--cg-radar")} />
        AIS, no radar target
      </span>
      <span>
        <i style={{ background: "#8a94a3" }} />
        Undetermined
      </span>
      <span>
        <i style={i("--cg-cell-jammed")} />
        GNSS jammed (aircraft)
      </span>
      <span>
        <i style={{ border: "2px solid var(--cg-illustrative)" }} />
        Illustrative
      </span>
    </div>
  );
}
