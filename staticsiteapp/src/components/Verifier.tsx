import { type VerifyResult, verifyReport } from "@carpathum/ui";
import { useId, useState } from "react";
import sample from "../data/sample-report-record.json";
import jwks from "../data/signing-keys.json";

export default function Verifier({ base }: { base: string }) {
  const ids = { json: useId(), pdf: useId(), sig: useId(), kid: useId() };
  const [jsonText, setJsonText] = useState<string | null>(null);
  const [pdf, setPdf] = useState<Uint8Array<ArrayBuffer> | null>(null);
  const [signature, setSignature] = useState("");
  const [keyId, setKeyId] = useState("");
  const [result, setResult] = useState<VerifyResult | null>(null);
  const [busy, setBusy] = useState(false);

  const loadSample = async () => {
    setJsonText(await (await fetch(`${base}demo/sample-report.json`)).text());
    setPdf(new Uint8Array(await (await fetch(`${base}demo/sample-report.pdf`)).arrayBuffer()));
    setSignature(sample.signature);
    setKeyId(sample.key_id);
    setResult(null);
  };
  const run = async () => {
    if (!jsonText || !pdf) return;
    setBusy(true);
    try {
      setResult(
        await verifyReport({
          reportJsonText: jsonText,
          pdf,
          signature: signature.trim(),
          keyId: keyId.trim(),
          jwks,
        }),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card" style={{ display: "grid", gap: 10 }}>
      <p style={{ margin: 0 }}>
        <button type="button" className="btn" onClick={loadSample}>
          Try with the sample report
        </button>{" "}
        <a href={`${base}demo/sample-report.pdf`}>open the sample PDF</a>
      </p>
      <label htmlFor={ids.json}>Report JSON {jsonText ? "✓" : ""}</label>
      <input
        id={ids.json}
        type="file"
        accept="application/json,.json"
        onChange={async (e) => setJsonText((await e.target.files?.[0]?.text()) ?? null)}
      />
      <label htmlFor={ids.pdf}>Report PDF {pdf ? "✓" : ""}</label>
      <input
        id={ids.pdf}
        type="file"
        accept="application/pdf,.pdf"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          setPdf(f ? new Uint8Array(await f.arrayBuffer()) : null);
        }}
      />
      <label htmlFor={ids.sig}>Signature (from the report record)</label>
      <input
        id={ids.sig}
        className="field"
        value={signature}
        onChange={(e) => setSignature(e.target.value)}
        style={{ fontFamily: "monospace" }}
      />
      <label htmlFor={ids.kid}>Key id</label>
      <input
        id={ids.kid}
        className="field"
        value={keyId}
        onChange={(e) => setKeyId(e.target.value)}
        style={{ fontFamily: "monospace" }}
      />
      <p style={{ margin: 0 }}>
        <button
          type="button"
          className="btn primary"
          disabled={!jsonText || !pdf || !signature || !keyId || busy}
          onClick={run}
        >
          Verify
        </button>
      </p>
      {result ? (
        <output
          className="notice"
          style={{
            borderLeftColor: result.valid ? "var(--cg-exculpatory)" : "var(--cg-incriminating)",
          }}
        >
          <b>
            {result.valid
              ? "Valid: this JSON and this PDF are exactly what was signed."
              : "Not valid: these files are not what was signed."}
          </b>
          <ul>
            {result.checks.map((c) => (
              <li key={c.name}>
                {c.ok ? "✓" : "✗"} {c.detail}
              </li>
            ))}
          </ul>
          <p className="cg-muted" style={{ wordBreak: "break-all" }}>
            JSON SHA-256 {result.jsonSha}
            <br />
            PDF SHA-256 {result.pdfSha}
          </p>
        </output>
      ) : null}
    </div>
  );
}
