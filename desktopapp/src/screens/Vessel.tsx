import { fmtTime, IllustrativeBadge, MapLegend, VesselMap, verdictLabel } from "@carpathum/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";
import { ErrorNote, fromLocalInput, toLocalInput } from "./common";

const HOUR = 3_600_000;

export function VesselScreen({ id }: { id: string }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const vessel = useQuery({
    queryKey: ["vessel", id],
    queryFn: async () =>
      (await api().GET("/v1/vessels/{vesselId}", { params: { path: { vesselId: id } } })).data,
  });
  const last = vessel.data?.last_position?.time;
  const [win, setWin] = useState<{ from: string; to: string } | null>(null);
  useEffect(() => {
    if (last && !win) {
      const t = Date.parse(last);
      setWin({ from: new Date(t - 8 * HOUR).toISOString(), to: new Date(t + HOUR).toISOString() });
    }
  }, [last, win]);

  const track = useQuery({
    queryKey: ["track", id, win],
    enabled: Boolean(win),
    queryFn: async () =>
      (
        await api().GET("/v1/vessels/{vesselId}/track", {
          params: {
            path: { vesselId: id },
            query: { from: win?.from ?? "", to: win?.to ?? "", simplify_m: 50 },
          },
        })
      ).data,
  });
  const bbox = useMemo(() => {
    const p = vessel.data?.last_position?.geometry?.coordinates as number[] | undefined;
    return p
      ? `${(p[0] as number) - 1},${(p[1] as number) - 0.6},${(p[0] as number) + 1},${(p[1] as number) + 0.6}`
      : null;
  }, [vessel.data]);
  const scenes = useQuery({
    queryKey: ["scenes", bbox, win],
    enabled: Boolean(bbox && win),
    queryFn: async () =>
      (
        await api().GET("/v1/scenes", {
          params: { query: { bbox: bbox ?? undefined, from: win?.from, to: win?.to } },
        })
      ).data,
  });
  const sceneId = scenes.data?.data[0]?.id;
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
  const history = useQuery({
    queryKey: ["assessments", id],
    queryFn: async () =>
      (await api().GET("/v1/assessments", { params: { query: { vessel_id: id, limit: 20 } } }))
        .data,
  });
  const watchlists = useQuery({
    queryKey: ["watchlists"],
    queryFn: async () => (await api().GET("/v1/watchlists")).data,
  });

  const assess = useMutation({
    mutationFn: async () => {
      if (!win) throw new Error("Choose a window first.");
      return (
        await api().POST("/v1/assessments", {
          body: { vessel_id: id, from: win.from, to: win.to, include_osint: true },
          headers: { "Idempotency-Key": crypto.randomUUID() },
        })
      ).data;
    },
    onSuccess: (a) => {
      qc.invalidateQueries({ queryKey: ["assessments", id] });
      if (a) nav({ to: "/assessments/$id", params: { id: a.id } });
    },
  });
  const watch = useMutation({
    mutationFn: async (wl: string) =>
      api().PUT("/v1/watchlists/{watchlistId}/vessels/{vesselId}", {
        params: { path: { watchlistId: wl, vesselId: id } },
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["watchlists"] }),
  });

  if (vessel.error) return <ErrorNote error={vessel.error} />;
  const v = vessel.data;
  if (!v) return <p className="cg-muted">Loading…</p>;
  const idn = v.current_identity;
  const withheld = (track.data?.redacted_segments?.length ?? 0) > 0;
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "minmax(320px, 420px) 1fr",
        gap: 16,
        height: "100%",
      }}
    >
      <div style={{ overflow: "auto" }}>
        <h1 style={{ fontSize: 20, margin: "0 0 4px" }}>
          {idn.name ?? "(no name)"} {v.illustrative ? <IllustrativeBadge /> : null}
        </h1>
        <p className="cg-muted">
          IMO {idn.imo ?? "–"} · MMSI {idn.mmsi ?? "–"} · MID country {idn.mmsi_mid_flag ?? "–"} ·{" "}
          {idn.ship_type ?? "–"} {idn.length_m ? `· ${idn.length_m} m` : ""}
        </p>
        {v.sanctions?.length ? (
          <div className="card" style={{ borderColor: "var(--cg-incriminating)" }}>
            <b>On sanctions lists</b>
            <ul>
              {v.sanctions.map((s) => (
                <li key={`${s.list_id}-${s.entry_ref}`}>
                  {s.list_id} · {s.entry_ref} · listed as {s.name_on_list ?? "–"} ·{" "}
                  {s.listed_on ?? "date not published"}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <section className="cg-section">
          <h2>Assess a window (UTC)</h2>
          {win ? (
            <div style={{ display: "grid", gap: 6 }}>
              <label>
                From{" "}
                <input
                  className="field"
                  type="datetime-local"
                  value={toLocalInput(win.from)}
                  onChange={(e) => setWin({ ...win, from: fromLocalInput(e.target.value) })}
                />
              </label>
              <label>
                To{" "}
                <input
                  className="field"
                  type="datetime-local"
                  value={toLocalInput(win.to)}
                  onChange={(e) => setWin({ ...win, to: fromLocalInput(e.target.value) })}
                />
              </label>
              <button
                type="button"
                className="btn primary"
                disabled={assess.isPending}
                onClick={() => assess.mutate()}
              >
                {assess.isPending ? "Assessing…" : "Assess this window"}
              </button>
              <ErrorNote error={assess.error} />
            </div>
          ) : (
            <p className="cg-muted">No AIS position on record.</p>
          )}
        </section>
        <section className="cg-section">
          <h2>Assessments</h2>
          <ul style={{ paddingLeft: 18 }}>
            {(history.data?.data ?? []).map((a) => (
              <li key={a.id}>
                <Link to="/assessments/$id" params={{ id: a.id }}>
                  {verdictLabel(a.verdict_class).label}
                </Link>{" "}
                <span className="cg-muted">
                  {fmtTime(a.window.from)} – {fmtTime(a.window.to)}
                </span>
              </li>
            ))}
            {history.data?.data.length === 0 ? <li className="cg-muted">None yet.</li> : null}
          </ul>
        </section>
        {watchlists.data?.data.length ? (
          <section className="cg-section">
            <h2>Watch</h2>
            <select
              className="field"
              defaultValue=""
              onChange={(e) => e.target.value && watch.mutate(e.target.value)}
              aria-label="Add to watchlist"
            >
              <option value="">Add to watchlist…</option>
              {watchlists.data.data.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
            {watch.isSuccess ? <span className="cg-muted"> Added.</span> : null}
          </section>
        ) : null}
      </div>
      <div style={{ display: "flex", flexDirection: "column", minHeight: 420 }}>
        <VesselMap
          track={track.data as GeoJSON.FeatureCollection | undefined}
          detections={detections.data as GeoJSON.FeatureCollection | undefined}
          className="flex-1"
        />
        <MapLegend />
        {withheld ? (
          <p className="cg-muted">
            The AIS track is withheld: the source's licence does not allow redistributing raw
            positions to this account.
          </p>
        ) : null}
        <ErrorNote error={track.error} />
      </div>
    </div>
  );
}
