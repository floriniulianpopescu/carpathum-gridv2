import { verdictLabel } from "@carpathum/ui";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { api } from "../lib/api";
import { ErrorNote, VesselRow } from "./common";

export function Search() {
  const inputId = useId();
  const [q, setQ] = useState("");
  const [submitted, setSubmitted] = useState("");
  const query = submitted.trim();
  const params = /^\d{7}$/.test(query)
    ? { imo: query }
    : /^\d{9}$/.test(query)
      ? { mmsi: query }
      : query.length >= 2
        ? { q: query }
        : null;
  const results = useQuery({
    queryKey: ["vessels", params],
    enabled: params !== null,
    queryFn: async () =>
      (await api().GET("/v1/vessels", { params: { query: { ...params, limit: 50 } } })).data,
  });
  const demo = useQuery({
    queryKey: ["demo"],
    queryFn: async () => (await api().GET("/v1/demo/scenario")).data,
  });
  return (
    <div style={{ maxWidth: 900 }}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setSubmitted(q);
        }}
        style={{ display: "flex", gap: 8 }}
      >
        <label htmlFor={inputId} className="sr-only">
          Vessel name, IMO or MMSI
        </label>
        <input
          id={inputId}
          className="field"
          style={{ flex: 1 }}
          placeholder="Vessel name, IMO (7 digits) or MMSI (9 digits)"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <button className="btn primary" type="submit">
          Search
        </button>
      </form>
      <ErrorNote error={results.error} />
      {results.data ? (
        <ul style={{ padding: 0, marginTop: 12 }}>
          {results.data.data.length ? (
            results.data.data.map((v) => <VesselRow key={v.id} v={v} />)
          ) : (
            <p className="cg-muted">No vessels found.</p>
          )}
        </ul>
      ) : null}
      {demo.data ? (
        <section className="cg-section">
          <h2>Demo scenario: {demo.data.title}</h2>
          <p className="cg-muted">{demo.data.illustrative_notice}</p>
          <ul style={{ padding: 0 }}>
            {demo.data.cases.map((c) => (
              <li
                key={c.assessment_id}
                className="card"
                style={{ listStyle: "none", marginBottom: 8 }}
              >
                <Link
                  to="/assessments/$id"
                  params={{ id: c.assessment_id }}
                  style={{ fontWeight: 600 }}
                >
                  {c.label}
                </Link>{" "}
                {c.illustrative ? (
                  <span className="cg-badge illustrative">Illustrative scenario</span>
                ) : null}
                <div className="cg-muted">
                  {c.vessel.current_identity.name} · {verdictLabel(c.expected_verdict).label}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
