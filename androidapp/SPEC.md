# androidapp — SPEC

Status: **APPROVED** · 2026-11-29 · depends on: [`../serverapp/openapi.yaml`](../serverapp/openapi.yaml) (approved)

This is the mobile client for **underwriters and shipowners on the move**: alerts on watched vessels, quick voyage checks, and reading reports offline (A1).

- It talks **only** to the public API.
- It holds **no secrets or API keys**.
- Heavy analysis stays on the desktop.

## 1. Stack (A2–A4)

- **Kotlin 2.x + Jetpack Compose (Material 3)**, single-activity, Navigation Compose.
- **Architecture:** MVVM, Kotlin coroutines/Flow; Hilt for DI. Hilt is my default; Koin would be fine if the team prefers it.
- **Networking:** OkHttp + Retrofit + kotlinx.serialization.
- **API client:** **generated from `serverapp/openapi.yaml`** (openapi-generator `kotlin` with `jvm-retrofit2` + `kotlinx_serialization`). It is never hand-written.
- **Unknown enum values** (additive `/v1`) must deserialize to an `UNKNOWN` fallback instead of crashing.
- **Map:** **MapLibre Native Android** with our PMTiles basemap. First task: **verify PMTiles support** in the current MapLibre Native release. The fallback is vector tiles served by serverapp.
- **Android versions:** `minSdk 26` (Android 8.0); `targetSdk`/`compileSdk` = the latest stable API level that Google Play currently requires (verify the exact level at setup).
- **Build:** Gradle Kotlin DSL + version catalog (`libs.versions.toml`), Gradle wrapper committed. JDK 21.
- **Environment:** no Android SDK is installed on the dev laptop yet. Install Android Studio or the command-line tools first.

## 2. Features today (A1)

| Screen | Behaviour | API |
|---|---|---|
| Login | "Sign in" opens a Custom Tab (§4); base-URL setting (demo flavor) | `/oauth/*`, `/v1/me` |
| Watchlist (home) | Watched vessels with latest verdict class + confidence + "as of"; illustrative label; pull to refresh | `/v1/watchlists/{id}` |
| Alerts | Event list (newest first); a tap opens the vessel | `/v1/events` |
| Quick check | Search by IMO / MMSI / name → vessel card (identity, sanctions badge, latest verdict) → "Check last 7 days" (billable, so a confirm dialog first) → spinner while polling | `/v1/vessels`, `POST /v1/assessments`, `GET /v1/assessments/{id}` |
| Assessment | Verdict, graded summary, confidence, evidence list (collapsible, with innocent explanations and neighbour test), limitations, error rates incl. "not yet measured"; small map (last position, track, interference cells, detections) | `/v1/assessments/{id}`, `/track`, `/v1/interference/cells`, crops |
| Report | "Create report" (confirm) → download the signed PDF → open in the system PDF viewer; saved for offline use; "Verify" result | `/v1/assessments/{id}/report`, `/v1/reports/{id}?format=pdf`, `/verify` |
| Settings | Account, data saver, logout | — |

**Rules for every screen** (same as desktop):
- Verdict wording is shown exactly as the server wrote it.
- `illustrative: true` always shows an "Illustrative scenario" label.
- Verdict colours always come with text.
- Accessibility: TalkBack labels; minimum 48 dp touch targets.

**Later:** owner uploads (nav logs / OSNMA), Romanian UI, home-screen widget, biometric unlock.

## 3. Push and alerts (A5)

- **Source of truth:** `GET /v1/events?after=<last id>`. The cursor is stored in DataStore, and events are deduplicated by event `id`.
- **FCM (product path):**
  - The token is registered with `POST /v1/push-devices` after login and on token refresh.
  - The push payload carries **only the event id, type and a short title**. The app then fetches details over the authenticated API.
  - No evidence or vessel details ever travel through Google.
  - Delivery is best-effort.
- **Polling fallback:**
  - The app polls on open and on resume.
  - WorkManager runs a periodic job (15 min minimum, network constraint). This also covers devices without Google Play services.
- **Pitch (offline):**
  - The phone joins the laptop's hotspot and reaches the laptop API over the LAN.
  - While the Alerts or Watchlist screen is in the foreground, the app polls every 5 s and raises a local notification for new events. No internet is needed.
- **Notification channels:** `alerts.status_change` (high), `alerts.sanctions` (high), `alerts.other` (default).
- **Events handled:** `watch.status_changed`, `vessel.sanctions_listed`, `assessment.completed`. `interference.zone_changed` is shown in the list only, not pushed.
- **Firebase config:** `google-services.json` is not committed. It's injected in CI from a secret and is gitignored. The FCM server credential lives only on serverapp.

## 4. Auth and storage (A6)

- **Flow:** **AppAuth-Android**, OAuth Code + PKCE (S256), in a Custom Tab.
  - `client_id=carpathum-android`
  - redirect `eu.carpathum.android:/oauth/callback`: a private-use URI scheme per RFC 8252 §7.1
- **Server change required:** register this redirect for `carpathum-android`.
- **Tokens:**
  - The refresh token is encrypted with an **Android Keystore**–backed key (Tink AEAD) and stored in DataStore. Jetpack security-crypto is not used, because it's deprecated.
  - The access token lives in memory only.
  - `android:allowBackup="false"` plus data-extraction rules that exclude tokens and the cache.
- **Logout:** revoke the refresh token (best effort), unregister the push device, wipe Room, PDFs and DataStore.

## 5. Offline and data use (A7)

- **Room DB:** watchlist vessels, latest assessment per vessel, opened assessments (immutable once `done`), events.
- **Files:** report PDFs in app-private storage (`filesDir/reports/`).
- **Wipe on logout.** Encryption at rest beyond Android's file-based encryption is roadmap, noted as a limitation.
- **Requests:** ETag / `If-None-Match` on every GET; gzip; tracks requested with `simplify_m=50`; list `limit=50`.
- **Data saver (default on):** imagery tiles and evidence crops load only on unmetered networks unless the user taps "load". The basemap region downloads once, on Wi-Fi.
- **Offline:** banner "Offline · data as of <time>". Writes (assess, report, watchlist edits) are disabled. There's no queued billable action.

## 6. Build flavors and network security

| Flavor | API base | Cleartext |
|---|---|---|
| `demo` | configurable in Settings (default `http://192.168.x.x:8080`, the laptop hotspot) | allowed **only** for the hotspot subnet / laptop host via `network_security_config.xml` |
| `prod` | `https://` API (when the VPS exists) | **forbidden**. HTTPS only; certificate pinning considered later |

The application ID is `eu.carpathum.android`, with `.demo` as a suffix for the demo flavor.

## 7. Distribution (A8)

- **Today:** a **release-signed APK** (demo flavor), installed with `adb install` on the demo phone.
  - The release keystore and its passwords live **outside the repo** (`~/.carpathum/android-release.jks` plus `keystore.properties`, both gitignored).
  - The same values become CI secrets later.
  - Back up the keystore now: losing it means users must uninstall to upgrade.
- **After the pitch:**
  - Google Play Console, internal-testing track, **Play App Signing** (Google holds the app signing key; we keep an upload key).
  - Tag `androidapp-v<semver>` → CI builds the AAB + APK.
  - `versionCode` is derived from the tag.

## 8. Quality

- JUnit5 + Turbine (Flows) + MockWebServer, with responses from the contract's examples.
- Compose UI tests for the verdict card, the illustrative label and the unknown-enum fallback.
- ktlint (or Spotless + ktlint) + Android Lint, with warnings treated as errors in CI.
- CI: `./gradlew lint test assembleDemoRelease` (signing only when secrets are present).

## 9. Folder layout

```
androidapp/
  settings.gradle.kts  build.gradle.kts  gradle/libs.versions.toml  gradlew  gradle/wrapper/
  app/
    build.gradle.kts
    src/main/AndroidManifest.xml
    src/main/kotlin/eu/carpathum/android/{ui,data,auth,push,map}/
    src/main/res/xml/network_security_config.xml  (prod)
    src/demo/res/xml/network_security_config.xml  (LAN cleartext)
  api-client/            # generated from ../serverapp/openapi.yaml (not hand-edited)
  keystore.properties.example
```

## 10. Open questions

| # | Item |
|---|---|
| AO1 | MapLibre Native PMTiles support: verify at setup |
| AO2 | Current Google Play target-API requirement: verify at setup |
| AO3 | Firebase project owner and account (needed for FCM; not needed for the offline pitch) |
| AO4 | Who holds and backs up the release keystore |
