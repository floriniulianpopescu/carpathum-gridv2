# Carpathum Grid — repository SPEC (cross-cutting)

Status: **APPROVED** · 2026-11-29

Per-app specs:
- [serverapp](serverapp/SPEC.md) + [openapi.yaml](serverapp/openapi.yaml)
- [staticsiteapp](staticsiteapp/SPEC.md)
- [desktopapp](desktopapp/SPEC.md)
- [androidapp](androidapp/SPEC.md)

All of them are approved.

**Rule zero:** `serverapp/openapi.yaml` is the source of truth. Every client uses only the public API and contains no secrets.

## 1. Layout (C1, C2, C8)

```
/
  package.json            # Bun workspaces: serverapp, staticsiteapp, desktopapp, packages/*
  bun.lock                # committed
  biome.json  lefthook.yml  .gitignore  LICENSE (all rights reserved)  SPEC.md
  packages/
    api-types/            # @carpathum/api-types  — openapi-typescript output (generated, not committed)
    api-client/           # @carpathum/api-client — openapi-fetch client + auth/ETag/retry middleware
    ui/                   # @carpathum/ui         — React: map layers, verdict card, evidence list, report viewer, illustrative badge
    tokens/               # @carpathum/tokens     — design tokens → CSS vars (Tailwind v4) + generated Kotlin (Compose) theme file
  serverapp/              # Bun/Hono (TS) + imagery/ (Python, uv)
  staticsiteapp/          # Astro + React islands
  desktopapp/             # Tauri 2 + Vite/React (src-tauri: Cargo)
  androidapp/             # Kotlin/Compose (own Gradle wrapper; not a Bun workspace)
  .github/workflows/      # §4
  .github/CODEOWNERS
```

- Each language keeps its native build tool:
  - Bun (TS)
  - uv (Python, `serverapp/imagery`)
  - Gradle (Android)
  - Cargo (Tauri)
- Root scripts fan out to them:
  - `bun run gen`: regenerate `api-types`, plus the Kotlin client via `./gradlew :api-client:openApiGenerate`
  - `bun run check`: lint, typecheck, and run the per-language linters on changed folders
  - `bun run test`
- Shared packages are private (`workspace:*`) and never published.
- **Bun** runs all TS work: server, scripts, Astro/Vite builds, the Tauri CLI. Its version is pinned in `package.json#packageManager` and in CI. Node 22 stays installed as a fallback only.

## 2. Tooling (C3)

| Language | Lint / format | Types | Tests |
|---|---|---|---|
| TS/JSON | Biome | `tsc --noEmit` strict; `astro check` for `.astro` | `bun test` (serverapp), Vitest (site, desktop, packages), Playwright smoke (desktop web bundle) |
| Python | ruff (lint + format) | pyright | pytest |
| Kotlin | Spotless + ktlint, Android Lint | — | JUnit5, Turbine, MockWebServer, Compose UI tests |
| Rust | rustfmt, clippy | — | cargo test |
| OpenAPI | Redocly lint | — | oasdiff breaking-change check vs `main`; contract tests validate responses |

- **Pre-commit (lefthook):** format the staged files and run **gitleaks** on the staged diff.

## 3. Collaboration (C5, C6)

- **Branches:** `main` is protected. A PR is required, with **1 approval** (anyone) and squash merge, and history stays linear.
- **Required checks:** the path-relevant CI jobs plus `security`.
- **CODEOWNERS:** one owner group per folder. It suggests reviewers but doesn't block merges today.
- **PR titles:** Conventional Commits (`feat(serverapp): R08 fake-position rule`).
- **PR size:** small, e.g. one rule, one endpoint or one screen.
- **Tags:** `serverapp-v*`, `desktop-v*`, `androidapp-v*` (semver). The site deploys continuously from `main`.
- **Contract version:** `openapi.yaml` `info.version` (`1.0.0-preview.N`) bumps on every contract change. It is stamped in `/v1/status` and in every assessment manifest.

## 4. CI/CD (C4): GitHub Actions, path-filtered

| Workflow | Trigger paths | Jobs | Deploy / release |
|---|---|---|---|
| `contract.yml` | `serverapp/openapi.yaml` | Redocly lint; oasdiff vs `main` (fails on a breaking change unless the PR is labelled `api-breaking`); `bun run gen`; typecheck all consumers + Android client compile | — |
| `server.yml` | `serverapp/**`, `packages/api-types/**` | Biome, tsc, `bun test` with a Timescale/PostGIS service container (migrations applied); ruff, pyright, pytest (imagery) | Tag `serverapp-v*` → container images (later, with the VPS) |
| `site.yml` | `staticsiteapp/**`, `packages/**`, `serverapp/openapi.yaml` | build, snapshot schema validation, link check | `main` → GitHub Pages |
| `desktop.yml` | `desktopapp/**`, `packages/**` | Vitest, Playwright smoke, clippy | Tag `desktop-v*` → Linux (AppImage/deb) + Windows (NSIS/MSI) bundles → GitHub Releases, Tauri updater manifest signed in CI |
| `android.yml` | `androidapp/**`, `serverapp/openapi.yaml` | lint, unit tests, `assembleDemoRelease` | Tag `androidapp-v*` → signed APK + AAB |
| `security.yml` | every PR | gitleaks (full diff) | — |

**Repo settings to enable now:** secret scanning, push protection, Dependabot alerts.

## 5. Secrets and environments (C7)

- **Environments:** `local`, `demo` (the pitch laptop), `prod` (later, the VPS).
- **Env files:**
  - Every app commits a `.env.example` with variable names, harmless defaults, and where to obtain each value.
  - Real `.env` files are never committed (see `.gitignore`).
- **Sharing:** real values go in a **team password-manager vault**, never chat or git.
- **CI:** CI secrets live only in GitHub Actions secrets/environments:
  - updater signing key
  - Android keystore + passwords
  - `google-services.json`
- **Clients get public values only:** `PUBLIC_*` (Astro), `VITE_*` (desktop), BuildConfig (Android). A CI grep fails the build if a client env file contains a name matching `*SECRET*|*PRIVATE*|*_KEY` other than an allow-listed public key.
- **Server secrets:** listed in `serverapp/.env.example`. They never leave the server host.

## 6. Large data stays out of git

These are not committed:
- satellite scenes (`*.SAFE`, `*.tif`, `*.zip`)
- the cache (`data/`)
- model weights (`*.pt`, `*.onnx`, …)
- demo bundles (`*.tar.zst`)
- PMTiles basemaps

They're distributed as **GitHub Release assets** (`demo-bundle-<date>`, `basemap-<date>.pmtiles`) and fetched by `bun run fetch-assets`.

**Amendment to the site and desktop specs:** the PMTiles basemap is downloaded at build time from the release asset instead of being committed. It's still served as a static file.

**Small items that are committed:**
- the site's demo snapshot JSON
- evidence crop PNGs
- golden fixtures
