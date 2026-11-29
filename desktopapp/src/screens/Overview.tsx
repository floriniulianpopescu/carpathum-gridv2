import type { VesselSummary } from "@carpathum/api-client";
import {
  fmtTime,
  type OverviewLayers,
  OverviewLegend,
  OverviewMap,
  verdictLabel,
} from "@carpathum/ui";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useMemo, useState } from "react";
import { api } from "../lib/api";
import { ErrorNote } from "./common";

const HOUR = 3_600_000;
const MIN = 60_000;
const MAX_VESSELS = 5000;
/** Ships shown at time t: those with an AIS position in the hour before t, each at its last one. */
const LOOKBACK = HOUR;
/** Radar detections describe one instant; show them only this close to the pass. */
const RADAR_TOLERANCE = 15 * MIN;
const STEP = 10 * MIN;

const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");

/**
 * Everything in the demo area on one map: all vessels seen in the scenario window (coloured by
 * latest verdict), the radar detections of the satellite pass, interference cells at the pass hour
 * and the scene outline. Area, window and scene come from the server's demo scenario.
 */
export function Overview() {
  const nav = useNavigate();
  const timeId = useId();
  const [layers, setLayers] = useState<OverviewLayers>({
    vessels: true,
    detections: true,
    cells: true,
    footprint: true,
  });
  const [assessedOnly, setAssessedOnly] = useState(false);

  const scenario = useQuery({
    queryKey: ["demo"],
    queryFn: async () => (await api().GET("/v1/demo/scenario")).data,
  });
  const s = scenario.data;
  // Query a margin around the scenario area: some cases (and their interference) sit just outside
  // the radar image, e.g. the jamming case in the Bornholmsgat strait.
  const area = s
    ? (() => {
        const [x0, y0, x1, y1] = s.bbox as [number, number, number, number];
        return [x0 - 1, y0 - 0.5, x1 + 1, y1 + 0.5];
      })()
    : null;
  const bbox = area ? area.join(",") : null;
  const pass = s ? Date.parse(s.scene.acquired_at) : null;
  const winFrom = s ? Date.parse(s.window.from) : 0;
  const winTo = s ? Date.parse(s.window.to) : 0;

  // `slider` follows the control; `at` (what we query) follows it after a short pause.
  const [slider, setSlider] = useState<number | null>(null);
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    if (pass !== null && slider === null) {
      setSlider(pass);
      setAt(pass);
    }
  }, [pass, slider]);
  useEffect(() => {
    if (slider === null) return;
    const t = setTimeout(() => setAt(slider), 250);
    return () => clearTimeout(t);
  }, [slider]);
  const atIso = at === null ? null : iso(at);
  const nearPass = at !== null && pass !== null && Math.abs(at - pass) <= RADAR_TOLERANCE;

  const vessels = useQuery({
    queryKey: ["overview-vessels", bbox, atIso],
    enabled: Boolean(s && atIso),
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const from = iso(Math.max(winFrom, (at ?? 0) - LOOKBACK));
      const all: VesselSummary[] = [];
      let cursor: string | undefined;
      do {
        const page = (
          await api().GET("/v1/vessels", {
            params: {
              query: {
                bbox: bbox ?? "",
                from,
                to: atIso ?? undefined,
                limit: 500,
                cursor,
              },
            },
          })
        ).data;
        all.push(...(page?.data ?? []));
        cursor = page?.next_cursor ?? undefined;
      } while (cursor && all.length < MAX_VESSELS);
      return { vessels: all, truncated: Boolean(cursor) };
    },
  });

  const sceneId = s?.scene.id;
  const detections = useQuery({
    queryKey: ["detections", sceneId],
    enabled: Boolean(sceneId),
    queryFn: async () =>
      (
        await api().GET("/v1/scenes/{sceneId}/detections", {
          params: { path: { sceneId: sceneId ?? "" } },
        })
      ).data,
  });

  const hour = atIso ? `${atIso.slice(0, 13)}:00:00Z` : null;
  const cells = useQuery({
    queryKey: ["overview-cells", bbox, hour],
    enabled: Boolean(s && hour),
    placeholderData: keepPreviousData,
    queryFn: async () => {
      return (
        await api().GET("/v1/interference/cells", {
          params: {
            query: {
              bbox: bbox ?? "",
              from: hour ?? "",
              to: iso(Date.parse(hour ?? "") + HOUR),
              state: ["jammed", "degraded"],
              // The constructed cells of the illustrative jamming case (magenta outline on the map).
              include_illustrative: true,
            },
          },
          querySerializer: { array: { style: "form", explode: false } },
        })
      ).data;
    },
  });

  const shown = useMemo(
    () => (vessels.data?.vessels ?? []).filter((v) => !assessedOnly || v.latest_verdict),
    [vessels.data, assessedOnly],
  );
  const counts = useMemo(() => {
    const by = new Map<string, number>();
    for (const v of vessels.data?.vessels ?? []) {
      const k = verdictLabel(v.latest_verdict).label;
      by.set(k, (by.get(k) ?? 0) + 1);
    }
    return [...by.entries()].sort((a, b) => b[1] - a[1]);
  }, [vessels.data]);
  const detCounts = useMemo(() => {
    const by: Record<string, number> = {};
    for (const f of detections.data?.features ?? []) {
      const c = String((f.properties as { class?: string } | null)?.class ?? "unknown");
      by[c] = (by[c] ?? 0) + 1;
    }
    return by;
  }, [detections.data]);

  const toggle = (k: keyof OverviewLayers, label: string) => (
    <label style={{ display: "inline-flex", gap: 4, alignItems: "center", marginRight: 12 }}>
      <input
        type="checkbox"
        checked={layers[k]}
        onChange={(e) => setLayers({ ...layers, [k]: e.target.checked })}
      />
      {label}
    </label>
  );

  const loading = scenario.isPending || vessels.isPending;
  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", gap: 8 }}>
      <div>
        <h1 style={{ margin: "0 0 4px", fontSize: 20 }}>Overview map{s ? `: ${s.title}` : ""}</h1>
        {s ? (
          <div className="cg-muted">
            Recorded data, {fmtTime(s.window.from)} – {fmtTime(s.window.to)} · radar pass{" "}
            {fmtTime(s.scene.acquired_at)} ·{" "}
            {loading
              ? "loading vessels…"
              : `${vessels.data?.vessels.length ?? 0} vessels${vessels.data?.truncated ? ` (first ${MAX_VESSELS})` : ""}, ${
                  nearPass ? (detections.data?.features.length ?? 0) : 0
                } radar detections, ${cells.data?.features.length ?? 0} interference cells`}
          </div>
        ) : null}
      </div>
      <ErrorNote error={scenario.error ?? vessels.error ?? detections.error ?? cells.error} />
      {s && slider !== null ? (
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <label htmlFor={timeId} style={{ fontWeight: 600 }}>
            Time
          </label>
          <input
            id={timeId}
            type="range"
            min={winFrom}
            max={winTo}
            step={STEP}
            value={slider}
            onChange={(e) => setSlider(Number(e.target.value))}
            style={{ flex: 1, minWidth: 200, maxWidth: 520 }}
            aria-valuetext={fmtTime(iso(slider))}
          />
          <span style={{ fontVariantNumeric: "tabular-nums" }}>{fmtTime(iso(slider))}</span>
          <button
            type="button"
            className="btn"
            disabled={slider === pass}
            onClick={() => setSlider(pass)}
          >
            Radar pass
          </button>
          {vessels.isFetching ? <span className="cg-muted">updating…</span> : null}
        </div>
      ) : null}
      <div>
        {toggle("vessels", "Vessels")}
        {toggle("detections", "Radar detections")}
        {toggle("cells", "Interference")}
        {toggle("footprint", "Scene outline")}
        <label style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
          <input
            type="checkbox"
            checked={assessedOnly}
            onChange={(e) => setAssessedOnly(e.target.checked)}
          />
          Assessed vessels only
        </label>
      </div>
      <div style={{ display: "flex", gap: 12, flex: 1, minHeight: 420 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <OverviewMap
            vessels={shown}
            detections={
              nearPass ? (detections.data as GeoJSON.FeatureCollection | undefined) : null
            }
            cells={cells.data as GeoJSON.FeatureCollection | undefined}
            footprint={s?.scene.footprint as GeoJSON.Geometry | undefined}
            bounds={s?.bbox as [number, number, number, number] | undefined}
            layers={layers}
            asOf={atIso}
            onOpenVessel={(id) => nav({ to: "/vessels/$id", params: { id } })}
          />
        </div>
        <aside style={{ width: 230, fontSize: 13 }}>
          <b>Vessels by latest verdict</b>
          <ul style={{ paddingLeft: 16, margin: "4px 0 10px" }}>
            {counts.map(([k, n]) => (
              <li key={k}>
                {k}: {n}
              </li>
            ))}
          </ul>
          <b>Radar detections</b>
          {nearPass ? (
            <ul style={{ paddingLeft: 16, margin: "4px 0 10px" }}>
              <li>Matched to AIS: {detCounts.matched ?? 0}</li>
              <li>No AIS: {detCounts.dark ?? 0}</li>
              <li>AIS, no radar target: {detCounts.fake_position ?? 0}</li>
              <li>Undetermined: {detCounts.undetermined ?? 0}</li>
            </ul>
          ) : (
            <p className="cg-muted" style={{ margin: "2px 0 10px" }}>
              Hidden: the radar image shows the sea at {fmtTime(s?.scene.acquired_at)} only. Press
              "Radar pass".
            </p>
          )}
          <p className="cg-muted" style={{ margin: 0 }}>
            Each ship is drawn at its last AIS position before the selected time (ships seen in the
            hour before it). Faded: that position is over 15 minutes old. Click a ship to open it.
            Ringed in magenta: illustrative (constructed) cases. Unlisted vessels appear under a
            pseudonym. Verdict colours are each vessel's latest assessment, not a judgement at this
            moment.
          </p>
        </aside>
      </div>
      <OverviewLegend />
    </div>
  );
}
