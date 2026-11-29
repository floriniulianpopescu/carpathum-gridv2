import { useState } from "react";
import { signIn } from "../lib/auth";
import { getApiBase } from "../lib/config";
import { inTauri } from "../lib/tauri";
import { ErrorNote } from "./common";

export function Login() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await signIn();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <main style={{ display: "grid", placeItems: "center", height: "100%" }}>
      <div className="card" style={{ width: 380 }}>
        <h1 style={{ margin: "0 0 6px", fontSize: 22 }}>Carpathum Grid</h1>
        <p className="cg-muted">
          Sign in opens your browser. Your password is never entered in this app.
        </p>
        <p className="cg-muted">
          Server: <code>{getApiBase()}</code>
        </p>
        {inTauri() ? (
          <button
            type="button"
            className="btn primary"
            onClick={go}
            disabled={busy}
            style={{ width: "100%", marginTop: 8 }}
          >
            {busy ? "Waiting for the browser…" : "Sign in"}
          </button>
        ) : (
          <p className="banner error">
            Sign-in needs the desktop app (run <code>bun run tauri dev</code>).
          </p>
        )}
        <ErrorNote error={error} />
      </div>
    </main>
  );
}
