import type { EvidenceItem } from "@carpathum/api-client";
import { AssessmentView, fmtTime, VesselMap } from "@carpathum/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { save } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { inTauri } from "../lib/tauri";
import { ErrorNote } from "./common";

/** Evidence crops are authenticated PNGs: fetched with the bearer token into object URLs. */
function Crop({ e }: { e: EvidenceItem }) {
  const [url, setUrl] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (!e.scene_id) return;
    let alive = true;
    let made: string | null = null;
    api()
      .blob(`/v1/evidence/${e.id}/crop`)
      .then((b) => {
        made = URL.createObjectURL(b);
        if (alive) setUrl(made);
      })
      .catch((err: Error) => alive && setNote(err.message));
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [e.id, e.scene_id]);
  if (!e.scene_id) return null;
  if (url) return <img className="cg-crop" src={url} alt={`Sentinel-1 crop for ${e.rule_id}`} />;
  return note ? (
    <p className="cg-muted">
      <i>{note}</i>
    </p>
  ) : (
    <p className="cg-muted">Loading image…</p>
  );
}

export function AssessmentScreen({ id }: { id: string }) {
  const a = useQuery({
    queryKey: ["assessment", id],
    queryFn: async () =>
      (
        await api().GET("/v1/assessments/{assessmentId}", {
          params: { path: { assessmentId: id } },
        })
      ).data,
  });
  const [reportId, setReportId] = useState<string | null>(null);
  const report = useMutation({
    mutationFn: async () => {
      if (!window.confirm("Creating a signed report is billable. Continue?")) return null;
      return (
        (
          await api().POST("/v1/assessments/{assessmentId}/report", {
            params: { path: { assessmentId: id } },
          })
        ).data ?? null
      );
    },
    onSuccess: (r) => r && setReportId(r.id),
  });
  const savePdf = useMutation({
    mutationFn: async () => {
      if (!reportId) return null;
      // The server's exact PDF bytes: re-rendering would break the signature.
      const blob = await api().blob(`/v1/reports/${reportId}?format=pdf`, "application/pdf");
      const path = await save({
        defaultPath: `${reportId}.pdf`,
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      });
      if (!path) return null;
      await writeFile(path, new Uint8Array(await blob.arrayBuffer()));
      return path;
    },
  });
  const verify = useQuery({
    queryKey: ["verify", reportId],
    enabled: Boolean(reportId),
    queryFn: async () =>
      (
        await api().GET("/v1/reports/{reportId}/verify", {
          params: { path: { reportId: reportId ?? "" } },
        })
      ).data,
  });

  if (a.error) return <ErrorNote error={a.error} />;
  const d = a.data;
  if (!d) return <p className="cg-muted">Loading…</p>;
  const pts = (d.evidence ?? [])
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
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "minmax(420px, 1fr) minmax(320px, 520px)",
        gap: 16,
      }}
    >
      <div>
        <p className="cg-muted">
          <Link to="/vessels/$id" params={{ id: d.vessel_id }}>
            Vessel
          </Link>{" "}
          · window {fmtTime(d.window.from)} – {fmtTime(d.window.to)} · <code>{d.id}</code>
        </p>
        <AssessmentView a={d} cropFor={(e) => <Crop e={e} />} />
      </div>
      <aside style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ height: 360 }}>
          <VesselMap evidence={pts} />
        </div>
        <div className="card">
          <h2 style={{ fontSize: 16, margin: "0 0 8px" }}>Signed report</h2>
          {!reportId ? (
            <button
              type="button"
              className="btn primary"
              disabled={report.isPending || d.status !== "done"}
              onClick={() => report.mutate()}
            >
              {report.isPending ? "Rendering…" : "Create report"}
            </button>
          ) : (
            <div style={{ display: "grid", gap: 6 }}>
              <p className="cg-muted">
                Report <code>{reportId}</code> ·{" "}
                {verify.data
                  ? verify.data.valid
                    ? "signature verified ✓"
                    : "verification FAILED"
                  : "verifying…"}
              </p>
              {inTauri() ? (
                <button
                  type="button"
                  className="btn"
                  disabled={savePdf.isPending}
                  onClick={() => savePdf.mutate()}
                >
                  Save signed PDF
                </button>
              ) : null}
              {savePdf.data ? <p className="cg-muted">Saved to {savePdf.data}</p> : null}
            </div>
          )}
          <ErrorNote error={report.error ?? savePdf.error} />
        </div>
      </aside>
    </div>
  );
}
