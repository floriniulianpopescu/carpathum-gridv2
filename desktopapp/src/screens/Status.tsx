import { fmtTime } from "@carpathum/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../lib/api";
import { getApiBase, setApiBase } from "../lib/config";
import { ErrorNote } from "./common";

export function Status() {
  const s = useQuery({
    queryKey: ["status"],
    queryFn: async () => (await api().GET("/v1/status")).data,
  });
  return (
    <div style={{ maxWidth: 900 }}>
      <ErrorNote error={s.error} />
      {s.data ? (
        <>
          <p className="cg-muted">
            API {s.data.api_version} · mode {s.data.mode} · ruleset {s.data.versions?.ruleset} ·
            policy {s.data.versions?.policy}
          </p>
          <table className="cg-table">
            <thead>
              <tr>
                <th>Source</th>
                <th>State</th>
                <th>Last data</th>
              </tr>
            </thead>
            <tbody>
              {s.data.sources.map((x) => (
                <tr key={x.source_id}>
                  <td>{x.source_id}</td>
                  <td>{x.state}</td>
                  <td>{fmtTime(x.last_data_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
      <Settings />
    </div>
  );
}

function Settings() {
  const [url, setUrl] = useState(getApiBase());
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <section className="cg-section">
      <h2>Server</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          try {
            setApiBase(url);
            setMsg("Saved. Sign in again for this server.");
          } catch (err) {
            setMsg((err as Error).message);
          }
        }}
        style={{ display: "flex", gap: 8 }}
      >
        <input
          className="field"
          style={{ flex: 1 }}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          aria-label="API server address"
        />
        <button className="btn" type="submit">
          Save
        </button>
      </form>
      {msg ? <p className="cg-muted">{msg}</p> : null}
    </section>
  );
}
