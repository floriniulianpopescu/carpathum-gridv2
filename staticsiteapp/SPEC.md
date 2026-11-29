# staticsiteapp — SPEC

Status: **APPROVED** · 2026-11-29 · depends on: [`../serverapp/openapi.yaml`](../serverapp/openapi.yaml) (approved)

This is the public website: pitch, live-looking demo, methodology, published error rates, API docs and the report verifier.

- It uses **only** the public API contract.
- Today it uses build-time snapshots of the API.
- It contains **no secrets and no API keys**.

## 1. Pages (S1)

| Route | Content | Data |
|---|---|---|
| `/` | Landing and pitch: shadow fleet + GNSS interference problem; "victim vs suspicious"; 4 products (Clean Voyage attestation, Compliance evidence pack, Claims evidence report, API/white-label); Copernicus + Galileo story; CASSINI origin | static copy |
| `/demo/` | Baltic scenario map with the four ships, interference cells, the Sentinel-1 footprint and detections (matched/dark/fake_position); a verdict card per ship that opens the report viewer; Black Sea (Constanța/Sulina) teaser | snapshot JSON + PNG crops |
| `/methodology/` | Verdict classes; R01–R22 catalogue (signal, innocent explanations, weight, hackathon status); combination policy P0–P6; neighbour test; AIS↔radar matching incl. azimuth shift; aircraft-grid caveat; OSINT rules; licence policy | MDX + rule table generated from serverapp rule manifests (export JSON) |
| `/error-rates/` | Per-component metrics with method, sample size, dataset, date. Shows **"not yet measured"** where true. | snapshot of `scripts/eval.ts` output |
| `/api/` | API reference rendered by Scalar from `serverapp/openapi.yaml`; `x-stage` badges (Hackathon/Roadmap); "Try it" disabled | the contract file at build time |
| `/verify/` | Published Ed25519 public keys (JWKS); drag-in verifier for report JSON (in-browser WebCrypto Ed25519 + SHA-256; no upload). PDF verification links to `POST /v1/reports/verify` once public. | `signing-keys.json` snapshot |
| `/contact/` | Pilot request via `mailto:` with prefilled subject and a "what to include" list | `PUBLIC_CONTACT_EMAIL` |
| `/imprint/`, `/privacy/` | "Carpathum Grid — CASSINI Hackathon team project, no company yet". Privacy: no cookies, no tracking, no third-party requests; what a mailto implies. | static |

**Illustrative labelling.** Every item with `illustrative: true` is labelled "Illustrative scenario" on the map, on its card and in the report viewer. The demo page header carries the scenario notice from `DemoScenario.illustrative_notice`.

**Wording.** The site reuses the server's graded wording as-is and never rewrites verdict text. Marketing copy follows the same rule: "consistent with…", never an accusation.

## 2. Stack (S2, S3, S4)

- **Astro 5** (static output) with **React 19 islands** only where interactive: the demo map, the report viewer and the verifier. Text pages ship zero JS.
- **MDX** for methodology. Content collections hold structured data (rules, error rates).
- **MapLibre GL JS** + the **PMTiles** protocol. The Baltic/Black Sea basemap extract is served as a static file from the site (no tile API keys, no third-party requests).
- **Scalar** API reference (MIT), generated at build from `../serverapp/openapi.yaml`.
- **Tailwind CSS v4** + design tokens from the shared package (cross-cutting round). **Self-hosted fonts** (no Google Fonts CDN).
- **i18n.** Astro i18n routing configured with `en` as default and `ro` reserved. All UI strings live in `src/i18n/en.json`. Only `en` ships today.
- The map layer, verdict card and report viewer components live in a **shared React package** so the desktop app reuses them. The package name is decided in the cross-cutting round.
- **Types.** Generated from `openapi.yaml` (shared API-client package). The site never hand-writes API types.

## 3. Data flow (S5)

```
serverapp (DEMO_MODE=offline, local)
   └─ staticsiteapp/scripts/snapshot.ts
        GET /v1/demo/scenario, /v1/demo/assessments/{id}, /v1/scenes/{id}/detections,
            /v1/interference/cells, /v1/evidence/{id}/crop, /v1/signing-keys, /v1/sources
        → src/data/demo/*.json, public/demo/crops/*.png   (committed)
```

- Snapshots are **committed**, so the site builds without a server.
- CI validates every snapshot JSON against the contract schemas. A snapshot that doesn't match the contract fails the build.
- Every snapshot page shows "Data as of <timestamp> · snapshot".
- `PUBLIC_API_BASE` (build-time, public) is empty today, which means snapshots are used. Later it points to the public API, and the demo pages fetch `/v1/demo/*` live, with the snapshot as fallback.
- Attribution from `/v1/sources` is rendered in the map footer and the report viewer (Copernicus, DMA, adsb.lol ODbL, aisstream demo-only, sanctions lists).
- Size budget: snapshot JSON ≤ 3 MB total, crops ≤ 2 MB, basemap extract ≤ 30 MB.

## 4. Hosting and deploy (S6, S9, S10)

- **GitHub Pages** from the public repo, deployed by a GitHub Actions workflow on merge to `main` when `staticsiteapp/**`, `serverapp/openapi.yaml` or shared packages change.
- URL today: `https://floriniulianpopescu.github.io/carpathum-gridv2/`, with Astro `site` and `base: '/carpathum-gridv2/'`. A custom domain later means a `CNAME` file and `base: '/'`.
- **Pitch day:** the laptop serves `dist/` locally (`astro preview`) and works fully offline.
- Public-repo consequences:
  - turn on GitHub secret scanning and push protection
  - the site's build env holds only `PUBLIC_*` values
  - a LICENSE decision is pending (see open questions)

## 5. Privacy and abuse (S7, S8)

- No analytics, no cookies, no localStorage except an optional UI preference (map layer toggles), wrapped in try/catch.
- No third-party requests at runtime. A CSP meta tag restricts sources to `'self'`. Since there are no cookies, no consent banner is required.
- **Contact:** `mailto:${PUBLIC_CONTACT_EMAIL}`. If the variable is unset, the page shows "contact address coming soon" rather than a personal address.
- Rate limits and abuse protection are not applicable today (no live calls). Once live, they're handled by serverapp's per-IP demo limits.

## 6. Quality

- `astro check` + TypeScript strict; ESLint/Prettier config from the cross-cutting round.
- Tests:
  - Vitest for the verifier (golden signed report → valid; tampered byte → invalid)
  - snapshot schema validation
  - a link checker on the build output
- Accessibility: semantic HTML, keyboard-navigable map controls, verdict colours paired with text labels (never colour alone), WCAG AA contrast, light and dark themes.
- Performance: text pages under 50 KB of JS (target 0); the demo page loads the map island lazily.

## 7. Folder layout

```
staticsiteapp/
  astro.config.mjs  package.json  tsconfig.json  .env.example
  scripts/snapshot.ts
  src/pages/{index,demo,methodology,error-rates,api,verify,contact,imprint,privacy}.astro|mdx
  src/components/        # site-only (hero, product cards)
  src/data/demo/         # committed snapshots
  src/i18n/en.json
  public/basemap/baltic-blacksea.pmtiles  public/demo/crops/  public/fonts/
```

`.env.example`: `PUBLIC_API_BASE=`, `PUBLIC_CONTACT_EMAIL=`, `PUBLIC_SNAPSHOT_SOURCE=http://localhost:8080`.

## 8. Open questions

| # | Item |
|---|---|
| SO1 | Public contact address for the mailto (not a personal one) |
| SO2 | **Decided:** all rights reserved. No open-source licence. Add a short `LICENSE` stating "All rights reserved" so the choice is explicit. |
| SO3 | Basemap extract: Protomaps builds derive from OpenStreetMap (ODbL), so OSM attribution is required on every map. Planned, noting it here. |
| SO4 | Custom domain later |
