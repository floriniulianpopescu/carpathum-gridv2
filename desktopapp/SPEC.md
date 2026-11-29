# desktopapp — SPEC

Status: **APPROVED** · 2026-11-29 · depends on: [`../serverapp/openapi.yaml`](../serverapp/openapi.yaml) (approved)

This is the signed-in workbench for **analysts and underwriters** (D1). The static site has no login, so this is the only authenticated analyst UI.

- It talks **only** to the public API.
- It holds **no secrets or API keys**: users log in, and nothing is embedded in the app.
- Previously opened work stays viewable offline.
- Air-gapped use is roadmap: an on-prem serverapp plus the same app pointed at another base URL.

## 1. Stack (D2, D4)

- **Tauri 2** shell (Rust, system webview). Plugins:
  - `updater`
  - `deep-link` (not used for auth)
  - `fs` (scoped to the app-data dir)
  - `dialog` (save PDF)
  - `http` (only if webview CORS blocks the API, otherwise `fetch`)
  - an OS keyring crate (`keyring`) behind one small Rust command
- **UI:** Vite + **React 19** + TypeScript strict, **TanStack Router** (typed routes) and **TanStack Query** (cache, retries, offline persistence).
- **Shared packages** (names in the cross-cutting round):
  - the shared React package: MapLibre layers, verdict card, evidence list, report viewer; the same package the static site uses
  - the generated API client from `openapi.yaml`
- **Map:** MapLibre GL + PMTiles basemap. Imagery comes through `/v1/tiles/imagery/...`, with the bearer token.
- **Styling:** Tailwind v4 + shared design tokens, light and dark themes.
- **Risk:** WebKitGTK (Linux) has weaker WebGL than Chromium. MapLibre performance on the pitch laptop must be tested **in the first hour**. The fallback is Electron with the same React code, since only the shell would change.

Rust code is kept minimal: keychain get/set/delete, the loopback OAuth listener, and cache wipe. Everything else is TypeScript.

## 2. Features today (D3)

| Screen | Behaviour | API |
|---|---|---|
| Login | "Sign in" opens the system browser (§3). Shows the server base URL, which can be changed in Settings. | `/oauth/*`, `/v1/me` |
| Vessel search | By IMO / MMSI / name prefix; results show the current identity, a sanctions badge, the latest verdict and the illustrative label. | `GET /v1/vessels` |
| Vessel view | Identity history (time-ranged), sanctions hits, identity limitations; map with track (licence-redacted segments shown as dashed summaries), interference cells for the window, scene footprints, detections by match class, imagery tiles. | `/v1/vessels/{id}`, `/track`, `/v1/interference/cells`, `/v1/scenes`, `/detections`, tiles |
| Assess | Time-window picker (1 h – 90 days; suggested port-call windows once returned). `POST /v1/assessments` with an Idempotency-Key, then polling until `done`. | `/v1/assessments` |
| Assessment view | Verdict class + confidence + graded summary + the policy clause that fired; evidence items (rule, polarity, strength, innocent explanations checked, neighbour test, crop); data coverage; limitations; error rates (incl. "not yet measured"); manifest (versions, hashes); OSINT section shown separately as low-weight. | `GET /v1/assessments/{id}`, `/v1/evidence/{id}/crop` |
| Report | "Create report" (billable, so the user confirms) → report viewer (HTML from the server, shown in a sandboxed iframe) → **"Save signed PDF"** writes the server's exact PDF bytes (never re-rendered, so the signature stays valid) → "Verify" shows the result of `/verify`. | `/v1/assessments/{id}/report`, `/v1/reports/{id}`, `/verify` |
| Watchlists | List, create, add/remove vessel, latest status per vessel. | `/v1/watchlists*` |
| Status | Per-source freshness and open coverage gaps; offline banner. | `/v1/status` |

**Rules for every screen:**
- Verdict text is shown exactly as the server worded it.
- `illustrative: true` always shows an "Illustrative scenario" label.
- Verdict colours always come with text (never colour alone).
- Unknown enum values from the API (additive `/v1`) render as "Unknown (<value>)" instead of crashing.

**Later:** replay + diff view, events feed, webhook management, owner uploads, Romanian UI.

## 3. Auth and storage (D5)

- **Flow:** OAuth 2.1 Authorization Code + PKCE (S256), `client_id=carpathum-desktop`.
  - The app opens a loopback listener on `127.0.0.1:<random port>` and opens the system browser to `/oauth/authorize?redirect_uri=http://127.0.0.1:<port>/callback&state=…`.
  - It then exchanges the code at `/oauth/token`.
- **Server change required:** serverapp must accept loopback redirect URIs with any port for `carpathum-desktop` (RFC 8252 §7.3). This goes into the serverapp implementation and the contract notes.
- **Refresh token:** OS keychain (Windows Credential Manager, macOS Keychain, Linux Secret Service). It is rotated on every refresh.
- **Access token:** in memory only, never written to disk or IndexedDB.
- **Logout:** revoke the refresh token (best effort), delete the keychain entry, wipe the cache (§4).
- **Settings:** API base URL (default `http://localhost:8080` for the pitch). It's per-install and not a secret.

## 4. Offline cache (D6)

- **Location:** the OS per-user app-data dir (`%APPDATA%\eu.carpathum.desktop`, `~/.local/share/eu.carpathum.desktop`).
- **Contents:**
  - TanStack Query cache persisted to IndexedDB (assessments, vessels, watchlists opened)
  - report PDFs + canonical JSON as files
  - visited imagery tiles
  - the basemap PMTiles bundled with the app
- **Limits:** 2 GB cap, LRU eviction; finished assessments and reports are evicted last, because they're immutable.
- **Offline mode:** reads come from the cache with a banner "Offline · data as of <time>". Writes (assess, create report, watchlist edits) are disabled with an explanation. There's no write queue, because a billable action must not fire unexpectedly later.
- **Wipe on logout.** Encryption at rest (key in the keychain) is **roadmap**. Until then it's a documented limitation: the cache is protected only by OS user permissions.

## 5. Distribution (D7, D8)

| Platform | Today | Later |
|---|---|---|
| Linux | AppImage + `.deb`, built locally on the pitch laptop and in CI (`ubuntu-latest`), unsigned | AppImage signature, Flatpak maybe |
| Windows | NSIS `.exe` + MSI, built on the GitHub Actions `windows-latest` runner, **unsigned** (SmartScreen warning expected) | Code signing (OV cert or Azure Trusted Signing) |
| macOS | — | Universal DMG, Developer ID + notarization |

- **Releases:** GitHub Releases on tag `desktop-v<semver>`.
- **Updater:**
  - Tauri updater with an Ed25519-signed manifest (`latest.json`) on GitHub Releases.
  - The updater private key and password exist **only** as CI secrets.
  - The public key is compiled into the app.
  - Wired today, but **disabled in the pitch build** (`updater.active=false`). Enterprise installs can disable it by policy.
- **Identifier:** `eu.carpathum.desktop`. The domain is not owned yet, but a reverse-DNS identifier is conventional and harmless.

## 6. Quality

- Vitest + React Testing Library for screens, with an MSW mock server driven by the contract's schemas and examples.
- Playwright smoke test against the built web bundle with a local serverapp in offline demo mode: search → assess → report → save PDF.
- `cargo clippy` + `cargo test` for the small Rust layer.
- CI: typecheck, lint, test, then `tauri build` on Linux and Windows.

## 7. Folder layout

```
desktopapp/
  package.json  vite.config.ts  tsconfig.json  index.html  .env.example
  src/            # routes/, screens/, lib/auth.ts, lib/cache.ts
  src-tauri/
    tauri.conf.json  Cargo.toml  capabilities/default.json
    src/main.rs  src/auth.rs  src/keychain.rs
    icons/
```

`.env.example`: `VITE_DEFAULT_API_BASE=http://localhost:8080`. There are no secrets. Updater signing keys exist only in CI.

## 7.1 Implementation status (first build, 2026-11-29)
**Built:**
- **Sign-in:** OAuth 2.1 + PKCE in the system browser. The loopback listener is in Rust and has 4 tests. The refresh token is in the OS keychain (keyring 3.6, Secret Service / Credential Manager / Keychain); the access token is in memory only.
- **Sign-out:** revokes the token family and wipes the query cache.
- **Screens:**
  - vessel search with the demo scenario list
  - vessel view: identity, sanctions, map with track and radar detections, assess a UTC window, history, add to watchlist
  - assessment viewer: shared `AssessmentView`, authenticated crops, evidence map
  - billable "Create report" with a confirmation, "Save signed PDF" (the server's exact bytes) and signature verification
  - watchlists, status and server settings
  - **overview map** (added 2026-11-29 after the demo run-through):
    - shows every vessel in the demo area, coloured by its latest verdict, with sanctioned and illustrative vessels ringed
    - adds the radar detections of the pass (shown only within ±15 min of it), interference cells for the selected hour (constructed cells outlined in magenta) and the scene outline
    - a time slider runs over the scenario window; each ship is at its last position before the selected time, faded when that position is older than 15 min
    - one request per step, via `GET /v1/vessels?bbox&from&to` (contract 1.0.0-preview.6: `last_position` is as of `to`)
- **Shared packages:** `@carpathum/api-client` (typed from the contract, one refresh on 401), `@carpathum/ui` (verdict, evidence, report viewer, map) and `@carpathum/tokens`.
- **Server change:** CORS with an explicit allowlist (`CORS_ORIGINS`).
- **CI:** `.github/workflows/desktop.yml` (checks on PR; Linux and Windows bundles on tag `desktop-v*`).

**Deviations from this spec (open):**
- **D-1 Basemap:** a bundled Natural Earth land layer (339 KB GeoJSON, public domain), not PMTiles. It works offline and needs no key; PMTiles needs the `pmtiles` tool and a planet extract. Imagery tiles (`/v1/tiles/imagery`) aren't built server-side yet, so the map shows detections and the report shows crops.
- **D-2 Offline cache:** queries are cached **in memory only**. Persisting opened assessments and reports to the app-data dir (§4) is not built yet. The offline banner and the "no writes offline" rule exist.
- **D-3 Updater:** not wired yet (§5 says wired but off). No updater key is needed until it is.
- **D-4 Tests:** Vitest unit tests and Rust tests exist; the Playwright smoke test (§6) doesn't yet.
- **DO1 (WebKitGTK + MapLibre performance):** not yet checked on a real screen; needs a person to open the app.

## 8. Open questions

| # | Item |
|---|---|
| DO1 | MapLibre on WebKitGTK performance on the pitch laptop. Test first; Electron is the fallback. |
| DO2 | Windows signing certificate (who buys it, OV vs Azure Trusted Signing) |
| DO3 | Owned domain for the app identifier and the update host |
