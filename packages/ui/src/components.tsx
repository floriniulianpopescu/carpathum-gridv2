import type { Assessment, EvidenceItem } from "@carpathum/api-client";
import type { ReactNode } from "react";
import { fmtTime, verdictLabel } from "./labels";

export function IllustrativeBadge() {
  return (
    <span
      className="cg-badge illustrative"
      title="Constructed on top of real data to show how the engine reasons; not an observation"
    >
      Illustrative scenario
    </span>
  );
}

export function VerdictCard({
  a,
}: {
  a: Pick<Assessment, "verdict" | "illustrative" | "verdict_class" | "confidence">;
}) {
  const v = a.verdict;
  const { label, tone } = verdictLabel(v?.class ?? a.verdict_class);
  return (
    <section className={`cg-verdict ${tone}`} aria-label="Verdict">
      <h3>
        {label} {a.illustrative ? <IllustrativeBadge /> : null}
      </h3>
      {v ? <p>{v.summary}</p> : <p className="cg-muted">No verdict yet.</p>}
      {v ? (
        <p className="cg-muted">
          Confidence <b>{v.confidence}</b> (ordinal, not a calibrated probability) · policy{" "}
          {v.policy_version} clause {v.policy_clause} · <code>{v.class}</code>
        </p>
      ) : null}
    </section>
  );
}

export function EvidenceItemView({ e, n, crop }: { e: EvidenceItem; n: number; crop?: ReactNode }) {
  const tr = e.time_range;
  return (
    <article className="cg-ev">
      <h4>
        <span>
          {n}. {e.rule_id} · {e.title ?? ""}
        </span>
        <span className={`cg-badge ${e.polarity}`}>
          {e.polarity} · {e.strength}
        </span>
        {e.illustrative ? <IllustrativeBadge /> : null}
      </h4>
      <p>{e.text}</p>
      {tr ? (
        <p className="cg-muted">
          {fmtTime(tr.from)}
          {tr.to !== tr.from ? ` – ${fmtTime(tr.to)}` : ""}
        </p>
      ) : null}
      {e.innocent_explanations.length ? (
        <table className="cg-table">
          <thead>
            <tr>
              <th>Innocent explanation</th>
              <th>Status</th>
              <th>Basis</th>
            </tr>
          </thead>
          <tbody>
            {e.innocent_explanations.map((x) => (
              <tr key={x.id}>
                <td>{x.label}</td>
                <td>{x.status.replaceAll("_", " ")}</td>
                <td>{x.basis ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {e.neighbour_test ? (
        <p className="cg-muted">
          Neighbour test: {e.neighbour_test.result} ({e.neighbour_test.neighbours_affected} of{" "}
          {e.neighbour_test.neighbours_considered} vessels within {e.neighbour_test.radius_nm} nm
          affected)
        </p>
      ) : null}
      <p className="cg-muted">Sources: {e.sources.join(", ")}</p>
      {crop}
    </article>
  );
}

/** The report viewer: verdict, compliance flags, evidence, limitations, coverage, error rates, method. */
export function AssessmentView({
  a,
  cropFor,
}: {
  a: Assessment;
  cropFor?: (e: EvidenceItem) => ReactNode;
}) {
  const flags = new Set(a.verdict?.compliance_flag_ids ?? []);
  const evidence = a.evidence ?? [];
  const position = evidence.filter((e) => !flags.has(e.id));
  const compliance = evidence.filter((e) => flags.has(e.id));
  return (
    <div>
      <VerdictCard a={a} />
      {compliance.length ? (
        <section className="cg-section">
          <h2>Compliance flags</h2>
          <p className="cg-muted">
            These findings do not change the verdict, which concerns position integrity only.
          </p>
          {compliance.map((e, i) => (
            <EvidenceItemView key={e.id} e={e} n={i + 1} />
          ))}
        </section>
      ) : null}
      <section className="cg-section">
        <h2>Evidence</h2>
        {position.length ? (
          position.map((e, i) => (
            <EvidenceItemView key={e.id} e={e} n={i + 1} crop={cropFor?.(e)} />
          ))
        ) : (
          <p className="cg-muted">No position evidence items.</p>
        )}
      </section>
      <section className="cg-section">
        <h2>Limitations</h2>
        {a.limitations?.length ? (
          <ul>
            {a.limitations.map((l, i) => (
              <li key={`${l.code}-${i}`}>{l.text}</li>
            ))}
          </ul>
        ) : (
          <p className="cg-muted">None recorded.</p>
        )}
      </section>
      <section className="cg-section">
        <h2>Data coverage</h2>
        <table className="cg-table">
          <thead>
            <tr>
              <th>Source</th>
              <th>Kind</th>
              <th>State</th>
              <th>Data as of</th>
            </tr>
          </thead>
          <tbody>
            {(a.data_coverage ?? []).map((d) => (
              <tr key={`${d.source_id}-${d.kind}`}>
                <td>{d.source_id}</td>
                <td>{d.kind}</td>
                <td>{d.state}</td>
                <td>{fmtTime(d.data_as_of)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="cg-section">
        <h2>Error rates</h2>
        <table className="cg-table">
          <thead>
            <tr>
              <th>Component</th>
              <th>Metric</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {(a.error_rates ?? []).map((r) => (
              <tr key={`${r.component}-${r.metric}`}>
                <td>{r.component}</td>
                <td>{r.metric}</td>
                <td>
                  {r.status === "measured" ? `${r.value} (n=${r.sample_size})` : "not yet measured"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="cg-section">
        <h2>Method</h2>
        <p className="cg-muted">
          Manifest <code>{a.manifest?.sha256?.slice(0, 16)}…</code> · ruleset{" "}
          {a.manifest?.ruleset_version} · policy {a.manifest?.policy_version} · wording{" "}
          {a.manifest?.wording_version}
        </p>
      </section>
    </div>
  );
}
