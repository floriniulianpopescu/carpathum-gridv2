# serverapp — SPEC

Status: **APPROVED** · 2026-11-29 · contract: [`openapi.yaml`](./openapi.yaml)

serverapp is the product. It collects data (AIS, Sentinel imagery, aircraft position quality, sanctions lists), runs the analysis, decides verdicts, and serves everything through a public, versioned API. All clients (static site, desktop, Android) use only that API.

Each section cites the interview decision it comes from (Q1–Q40).

---

## 1. Scope

### 1.1 Consumers (Q2)
- v1 keys are issued only to our own clients: the web demo (static site), the desktop app, the Android app, and the public demo endpoint.
- The API is still designed to public-API standards from day one: `/v1`, stable IDs, cursor pagination, RFC 9457 errors.
- It is labelled **preview** until the first pilot customer signs. Partners and insurers' systems will later use the same contract.

### 1.2 Hackathon scope (today) vs roadmap
Every endpoint in `openapi.yaml` carries `x-stage: hackathon | roadmap`. Roadmap endpoints are in the contract, but today they return `501` with a problem document.

| Area | Hackathon (build today) | Roadmap |
|---|---|---|
| AIS | DMA daily archive backfill for the chosen window; live aisstream recorder for Baltic + Constanța/Sulina (demo-only source) | Digitraffic live, paid history adapters, own receivers |
| Imagery | One Sentinel-1 IW GRD scene (AOI crop), Skylight + CFAR, Process API crops | Hourly STAC polling, Sentinel-2, full-scene processing |
| Interference | adsb.lol data for the scene day → H3 res-5 / 1 h cells | Continuous 5-min refresh, daily rollups at scale |
| Identity | IMO check digit, UK/OFAC/EU list matching, ITU MID→flag, observed identity history, curated false-flag list | Commercial registry (ownership, insurer, scrapped) |
| Rules | R04, R05, R06, R08, R13, R16, R22 + neighbour test + R01 (radar-only variant) | Remaining rules (spec'd in §6) |
| Verdicts | Assessments (sync for the precomputed window), evidence, limitations, error rates | Async back-fill-triggering assessments |
| Reports | JSON + HTML + PDF, Ed25519-signed, verify endpoint | RFC 3161 / eIDAS timestamps |
| Auth | Minimal built-in OAuth token issuer (PKCE) with seeded demo users; API keys | Self-hosted IdP (Zitadel/Keycloak), self-service orgs |
| Alerts | Outbox table, one webhook delivery path, FCM demo push | Full event catalogue, delivery dashboard |
| Other | Demo mode (record/replay), audit log, usage ledger, `/v1/status` | Billing, owner uploads, OSINT ingestion beyond 2–3 hand-curated items |

### 1.3 Demo scenario (Q34, demo-data decision)
- One Sentinel-1 pass over the **Bornholm / southern Baltic** area. It must fall inside documented Kaliningrad interference **and** inside DMA archive coverage.
- **Verify coverage first** by downloading the DMA file for that day before committing to the scene.
- Four ships, one per demo verdict: `INTERFERENCE_VICTIM_JAMMING`, `INTERFERENCE_VICTIM_SPOOFING`, `SELF_SPOOFING_SUSPECTED`, `DARK_ACTIVITY_SUSPECTED`.
- The scene and its detections are real, and the AIS is real wherever we have it.
- Any ship case we construct or modify is stored with `illustrative: true`. The flag propagates to evidence, verdicts, reports and every client UI ("Illustrative scenario").
- Nothing illustrative is ever presented as observed fact.

**Chosen scene (decided 2026-11-29 after the O4 check):**
- **Scene:** `S1D_IW_GRDH_1SDV_20261126T163557_20261126T163622_005641_00AD28_8538_COG` (STAC item ID), acquired 2026-11-26 16:35:57–16:36:22 UTC, ascending, relative orbit 175. Internal ID `scn_01M8JSHABDG425Q3V0ZC3DGR4W`.
- **Imagery (decided 2026-11-29):** Sentinel Hub Process API, not the OData product download. The OAuth client is rejected for OData (401); user tokens would be needed.
  - Output: sigma0 (ellipsoid, linear) VV + VH + dataMask, FLOAT32, orthorectified with COPERNICUS_30, about 10 m pixels in EPSG:4326 (evalscript `carpathum s1-sigma0 v1`).
  - 81 tiles of 0.25° × 0.15°; tiles outside the footprint are skipped. 78.4 % of pixels are valid.
  - The time filter must be shifted 1 s earlier (`processTimeWindow()`): Sentinel Hub matches slice start at ms precision.
  - **PU spent: about 3,870.** About 1,950 of that was wasted by the unshifted window (73/81 empty tiles, superseded in the audit log); about 1,920 went on the data in use.
  - Per-detection acquisition time is interpolated along track between scene start and end (25 s span), because the Process API output has no azimuth-time annotation.
- **AOI:** the Bornholm strip, 14.7–16.5°E × 54.3–56.2°N. This is where the DMA archive has AIS.
- **Measured coverage:** 67 distinct MMSIs and 13,871 DMA positions within ±30 min of the pass. DMA coverage ends at about 16.5°E.
- **Consequence:** cases that would normally sit near Kaliningrad or Gdańsk can't use real AIS. That covers the R06 area-spoofing cluster and any R18 fake port call. Those cases must be built in the Bornholm strip and flagged `illustrative: true`, or dropped.
- **Interference (checked 2026-11-29, ruleset 2026.11.29-1):** the adsb.lol grid for 2026-11-26 shows jammed cell-hours concentrated at 17–19°E (Gdańsk Bay, west of Kaliningrad) and 20–25°E.
  - The Bornholm strip in the 16:00 UTC window has 2 clean cells, 108 `unknown` cells, and none degraded or jammed.
  - So the **jamming-victim case is illustrative**: our own data shows no interference in the AOI at the pass time.

**Demo scenario as built (`scripts/seed-demo.ts`, `GET /v1/demo/scenario`):**

| # | Case | Data | Verdict (engine) |
|---|---|---|---|
| 0 | Jamming victim: AIS lost 40 min with 2 nearby ships inside an interference zone (Bornholmsgat, outside the image) | **Illustrative** ships A, N1, N2 + illustrative jammed cells; the continuous reception is shown by **12 real** vessels | `INTERFERENCE_VICTIM_JAMMING`, medium |
| 1 | AIS reports the ship at anchor 17 km offshore; the radar shows empty sea | **Illustrative** ship B, inside the real image | `SELF_SPOOFING_SUSPECTED`, high |
| 2 | Radar target without AIS 600 m from a slow (1.2 kn) tanker | **Illustrative** tanker C with its own constructed radar return, next to the **real** unexplained 63 m radar target | `DARK_ACTIVITY_SUSPECTED`, high |
| 3 | Sanctioned tanker (UK, EU): position confirmed by radar; compliance flags | **Real** (GELIOS / listed as SEASONS I) | `CLEAN`, high + R22/R12/R13 flags |
| 4 | Ordinary traffic: AIS confirmed by radar | **Real**, unlisted, name masked | `CLEAN` |

- **The seed fails if any verdict differs from the expected one.** Cases are never relabelled to fit.

**Isolation guarantees, each verified:**
- Illustrative data uses source `src_illustrative` (`demo_only`), MMSIs `8000000xx` (MID 800 is not a ship MID) and no IMO numbers.
- It's used **only when an illustrative vessel is assessed**: real assessments never see illustrative AIS neighbours or cells.
- Reception for real radar targets is judged on real sources only.
- Illustrative cells use ruleset version `illustrative` and are excluded from the latest-version lookup.
- Nothing illustrative is attached to a real named vessel.
- **Verified:** after seeding, 0 of 38 real match rows changed, and re-assessing all 29 real vessels gives the identical tally (24 `CLEAN`, 4 P0, 1 P5b).

**Masking (decision 2026-11-29).** Vessels not on any sanctions list (and not illustrative) appear under a stable pseudonym ("Unlisted vessel XXXX"), with IMO, MMSI and call sign hidden. This applies:
- in the public demo endpoints
- for API keys with the `mask_unlisted` scope (demo-laptop keys)

Masked callers cannot look up unlisted vessels by name, IMO or MMSI, because the match itself would reveal the pseudonym's identity. Listed vessels keep their identity (official public lists).

---

## 2. Architecture (Q3, Q4, Q17)

```
           ┌──────────── serverapp (one repo folder) ─────────────┐
 clients → │ api (Bun+Hono)   recorder (Bun)   worker (Bun)        │
           │        │                │              │             │
           │        └──────── Postgres 17 + PostGIS + TimescaleDB + h3 ──────┐
           │                                         ▲            │          │
           │                    imagery (Python 3.12, uv) ─ claims jobs ─────┘
           └───────────────────────────────────────────────────────┘
```

| Process | Language | Responsibility |
|---|---|---|
| `api` | TypeScript / Bun / Hono | Public HTTP API, auth, rate limits, report rendering (HTML → PDF via headless Chromium), signing |
| `recorder` | TypeScript / Bun | Live AIS websocket → `ais_positions` (raw message kept), coverage-gap ledger on disconnects |
| `worker` | TypeScript / Bun | Scheduler (cron lib) + job runner: backfill, interference grid, sanctions refresh, AIS↔radar matching, rules, policies, assessments, outbox delivery |
| `imagery` | Python 3.12 (uv) | **Pixels only**: STAC search, scene download/AOI crop, Skylight detection, CFAR cross-check, Process API crops. Writes `scenes` / `detections` rows. Never exposed to a network. |

**Hard boundary (Q3).** Everything vector or tabular is TypeScript plus PostGIS SQL: interpolation, matching, rules, scoring, wording. All verdict logic lives in one language.

**Bus (Q4).** The only integration point is a Postgres `jobs` table:
- columns: `id, kind, payload jsonb, status, attempts, run_after, locked_by, locked_at, result jsonb, error`
- jobs are claimed with `FOR UPDATE SKIP LOCKED`
- retries use exponential backoff, with a maximum of 8 attempts and then `failed`
- both languages use the same SQL

**Defaults I set (object if you disagree):**
- DB access: `Bun.sql` with plain SQL. Migrations are numbered `.sql` files in `serverapp/db/migrations/` run by a small runner. Python uses `psycopg`.
- No ORM. PostGIS-heavy queries read better as SQL.

### 2.1 Folder layout
```
serverapp/
  openapi.yaml            # source of truth (Q39)
  SPEC.md
  package.json  tsconfig.json  .env.example
  src/
    api/                  # Hono routes, generated types from openapi.yaml
    recorder/
    worker/               # scheduler, jobs
    ingest/               # dma, aisstream, adsblol, sanctions (uk, ofac, eu)
    geo/                  # interpolation, azimuth-shift model, h3 helpers
    match/                # AIS↔radar classification
    rules/R01.ts … R22.ts # one module per rule (§6)
    policy/               # verdict policies (§7)
    wording/en/           # versioned templates (Q12)
    report/               # JSON → HTML → PDF, signing
    lib/http.ts           # the ONLY outbound HTTP client: record/replay (Q29)
    lib/audit.ts          # hash-chained audit log (Q27)
  imagery/                # Python uv project
    pyproject.toml  src/carpathum_imagery/{stac,download,skylight,cfar,crops,jobs}.py
  db/migrations/*.sql
  fixtures/golden/R##/*.json   # golden cases (Q30)
  scripts/seed-demo.ts  scripts/eval.ts  scripts/pack-demo-bundle.ts
  docker-compose.yml
```

---

## 3. Data model (Q5, Q6, Q16, Q19, Q20, Q22, Q26)

Raw observation tables are **append-only** (Q16). The application DB role has no `UPDATE` or `DELETE` on them.

| Table | Key fields | Notes |
|---|---|---|
| `sources` | `id` (`src_dma`, `src_aisstream`, `src_adsblol`, `src_s1_cdse`, `src_uk_sanctions`, `src_ofac`, `src_eu_fsf`, `src_opensanctions`…), `licence`, `commercial_use`, `raw_redistribution`, `attribution`, `demo_only` | The licence registry. Blocked sources (GFW, Equasis, gpsjam, ADS-B Exchange) have **no ingester** (Q26). |
| `coverage_gaps` | `source_id, area geometry, from, to, reason` | Our own outages, reconnects and missing archive days. Rules must consult this table (Q18). |
| `vessels` | `id` (`vsl_` + ULID) | Opaque, stable hull identity (Q6). |
| `vessel_identities` | `vessel_id, imo, mmsi, name, callsign, flag, ship_type, length_m, beam_m, valid_from, valid_to, source_id, basis` | Time-ranged; one hull can have many. |
| `ais_positions` (hypertable) | `time, mmsi, lon/lat (geography), sog, cog, heading, nav_status, draught, source_id, receiver_id, raw` | Compressed after 7 days, kept forever (Q19). The `raw` message is kept. |
| `ais_static` (hypertable) | `time, mmsi, imo, name, destination, eta, draught, dims, source_id, raw` | |
| `scenes` | `id` (`scn_`), `mission, product_id, acquired_at (µs), footprint, orbit_direction, platform_heading, incidence, source_id, status, local_path, deleted_at` | Full scenes deleted after 30 days; re-downloadable by `product_id` (Q19). |
| `detections` | `id` (`det_`), `scene_id, time, position, length_m, heading_deg, confidence, detector ('skylight@<sha>' \| 'cfar@<ver>'), crop_id` | Kept 10 years. |
| `matches` | `id, scene_id, detection_id?, mmsi?, vessel_id?, class (matched\|dark\|fake_position\|undetermined), distance_m, azimuth_shift_m, interp_method, uncertainty_m, ruleset_version` | Computed: derived table, versioned. |
| `interference_obs` (hypertable) | `time, h3_r5, icao_hash, nic, nac_p, alt_ft, source_id` | Aircraft are hashed. We keep no aircraft profiles. |
| `interference_cells` | `h3_r5, window_start (1 h), aircraft_n, degraded_n, ratio, state (clean\|degraded\|jammed\|unknown), min_sample_met` | `unknown` when the sample is too small (Q20). Daily rollups in `interference_daily`. |
| `sanctions_entries` | `id, list_id, list_version, imo, mmsi, name, listed_on, raw` | Refreshed daily. Each list version is kept. |
| `anomalies` | `id` (`anm_`), `vessel_id, rule_id, time_range, geometry, status (open\|verified\|cleared\|expired), verified_by_scene_id` | Flags raised between passes, verified at the next pass. |
| `assessments` | `id` (`asm_`), `org_id, vessel_id, window, status, verdict jsonb, manifest jsonb, manifest_sha256, supersedes, illustrative` | Immutable once `done` (Q9). |
| `evidence_items` | `id` (`evd_`), `assessment_id, rule_id, rule_version, polarity, strength, …` | See the schema in openapi.yaml. |
| `reports` | `id` (`rpt_`), `assessment_id, json_sha256, pdf_sha256, html_sha256, signature, key_id, created_at` | Kept 10 years. |
| `osint_items` | `id, vessel_id, url, archived_copy_path, sha256, collected_at, claimed_place, claimed_time, verification (unverified\|verified\|contradicted), verified_by` | Vessel facts only. No people (GDPR). |
| `orgs, users, api_keys` | `api_keys.hash` (argon2id), `prefix` (`cg_live_` / `cg_test_`), `scopes` | RLS on all tenant tables (Q22). |
| `watchlists, watchlist_vessels, webhook_endpoints, push_devices` | `org_id` scoped | |
| `outbox` | `id` (`evt_`), `type, payload, created_at`; `deliveries(endpoint, attempt, status, next_at)` | Q24 |
| `usage_events` | `org_id, actor, kind, assessment_id, at` | Append-only (Q23). |
| `audit_events` | `seq, at, actor, action, subject, details, prev_hash, hash` | Hash-chained. A signed chain head is published daily (Q27). |
| `jobs` | see §2 | |

**Size estimate (to confirm against the recorder):**
- About 2–3k Baltic vessels live, averaging one message every 10–30 s, which is roughly 10–25 M positions a day raw.
- That is about 2–4 GB a day before compression and about 0.2–0.4 GB a day after Timescale compression. 1–2 TB/year is too much for a single VPS long-term.
- So the recorder stores every message for 7 days, then downsamples to 1 position per 30 s per vessel. Positions marked by any anomaly are kept at full rate. **Decided (O6):** downsampling accepted.

---

## 4. Ingestion and scheduling (Q17, Q18, Q34)

| Job | Cadence (product) | Hackathon | Source / licence | On failure |
|---|---|---|---|---|
| AIS live recorder | continuous websocket, reconnect with backoff | Baltic + Constanța/Sulina boxes | aisstream.io: **licence unverified → `demo_only`** | Write a `coverage_gaps` row for the outage |
| DMA backfill | daily file, on demand per date | the scene day ± 2 days | DMA: commercial use with attribution | Day marked as a gap; retry |
| Digitraffic | continuous (roadmap) | — | CC BY 4.0 | gap |
| Sentinel STAC search | hourly | one manual search | Copernicus Data Space: free, commercial OK | retry; scene `status=failed` |
| Scene download + detection | on new scene in AOI | one scene, AOI crop | CDSE OData/S3 | job retry ×8 |
| Interference grid | every 5 min → 1 h cells | the scene day | adsb.lol: **ODbL, see open question O1** | gap row for the cell/window |
| Sanctions | daily 03:00 UTC + manual | once | UK (OGL), OFAC SDN, EU Annex XLII vessels (EU Sanctions Map `.xlsx`, reuse terms to verify); EU FSF has no vessels | keep the previous version; `sanctions_list_stale` when a version is > 60 days old at the window end |
| Matching + rules | after each scene / anomaly | scripted | — | — |
| Outbox delivery | every 10 s | demo | — | retry with backoff for 24 h, then `dead` |

**Rule (Q18).** A gap that overlaps a `coverage_gaps` row can never become incriminating evidence. It becomes a limitation.

---

## 5. Analysis pipeline

1. **Detection (Python).** Implemented as `imagery/src/carpathum_imagery/`.
   - **CFAR** (`cfar@2`): two-parameter CFAR in dB on VV sigma0.
     - Windows: guard 31 px, background 91 px; threshold k = 5, floor −12 dB.
     - Target pixels within 5 px are grouped into one detection (v2 fixes split ships).
   - **Land mask:** Natural Earth 10 m land + minor islands with a 500 m buffer. It's a coarse coastline, which is a stated limitation.
   - **Per detection:** position, length along the principal axis, and axis orientation. The axis is 180° ambiguous, so `heading_deg` stays NULL. Peak, contrast and z-score are stored as evidence.
   - **Acquisition time:** interpolated along track between the footprint's start and end edges (`scenetime.py`).
   - **Provenance:** every run is recorded in `detection_runs` (params, land-mask file hashes, tile-manifest hash).
   - **Crops** for reports are cut from the local sigma0 tiles, not from the Process API: no PU, same pixels as the detection.
   - **Skylight:** not used (O3).
2. **Interpolation (Q36).**
   - Bracketing positions within ±10 min: great-circle interpolation.
   - Otherwise, dead-reckoning from SOG/COG for up to 30 min, with the uncertainty radius growing at `0.5 kn × Δt + 50 m`.
   - Beyond 30 min: `undetermined` ("no reliable AIS at image time").
3. **Azimuth-shift correction (Q35).** Predict the SAR Doppler displacement `Δaz ≈ R · v_r / V_sat` from AIS velocity and scene geometry, then shift the AIS-predicted point before matching.
4. **Matching (Q35).** Tolerance parameters are versioned in the ruleset.
   - Search radius = `max(300 m, interp_uncertainty + 2·σ_geoloc)`.
   - Length tolerance = ±30 % or ±20 m.
   - Classes: `matched` / `dark` (detection, no AIS) / `fake_position` (AIS, no detection) / `undetermined`.
   - `fake_position` is suppressed when the AIS length is under 30 m, the ship is within 1 km of shore or the image edge, or it is in a known shore-clutter mask.
   - **Implemented** (`src/geo/`, `src/match/match.ts`, `scripts/match-scene.ts`; ruleset `2026.11.29-4`). Each fix below came from inspecting the demo scene:
     - **Azimuth-shift sign is −1, verified.** For 21 ships with a predicted shift of at least 100 m, the median radar–AIS residual was 321 m uncorrected, 623 m with +1 and **48 m with −1**. −1 improved all 21.
     - **Valid-data area.** In-image and edge checks use `scenes.valid_area`, vectorised from the Process API `dataMask`, not the STAC footprint.
       - The real data area is about 9 % smaller than footprint ∩ AOI.
       - 3 of the first run's 5 `fake_position` results lay outside the real image.
     - **Reception** is distance-based: at least 3 distinct vessels received within 15 km in ±30 min. An H3 res-5 k=1 disk was too permissive: 6 of 8 first-run `dark` targets had 0–2 vessels nearby.
     - **Ambiguous association.** An unmatched radar target and an unmatched AIS vessel within 1.5 km, with consistent length, become `undetermined: ambiguous_association`.
       - On the demo scene this was one 274 m tanker with an AIS gap (dead-reckoned 989 m off its 264 m radar target).
       - The first run had reported it as both `dark` and `fake_position`.
     - **Length mismatch** is a ratio band of 0.4–2.0 × AIS length (plus 20 m absolute). ±30 % flagged 8 of 21 honest ships; CFAR length measured 0.51–1.47 × AIS (O13).
   - **Demo-scene result (match run 3):**
     - 21 matched: median residual 48 m, p90 108 m, 19 of 21 positions interpolated between fixes.
     - 1 `dark`: a radar target with no AIS, subject to O12.
     - 0 `fake_position`.
     - 8 undetermined for no AIS reception, 4 below resolution, 2 no reliable AIS, 1 image edge, 1 ambiguous.
   - **Reception condition (found on the demo scene):** `dark` is only allowed where the AIS source has demonstrated reception at the image time. That means an H3 cell with ≥ N distinct vessels received in the window; the threshold lives in the ruleset. Elsewhere a radar target with no AIS is `undetermined` (reason `no_ais_reception`), never `dark`.
     - On the demo scene, 9 of the 11 detections east of 16.0°E have no AIS. That's the DMA receiver fringe, not evidence of going dark.
5. **Interference grid (Q20).**
   - Aircraft with `nic` under the threshold or `nac_p` under the threshold count as degraded. Thresholds are in the ruleset, and the default is NIC < 7.
   - Cell state per 1 h window: `jammed` when the ratio is ≥ 0.3 and n ≥ 5; `unknown` when n < 5.
   - The methodology says plainly that aircraft at altitude see jammers much farther away than a ship at sea level, so the grid **overstates** the extent of interference at the surface.
6. **Neighbour test.**
   - For each anomaly on vessel V at time t, look at vessels within 20 nm over t ± 15 min. Thresholds are in the ruleset.
   - The question is whether they showed the same anomaly type (lost fix, or a jump with the same displacement vector within tolerance).
   - Result: `shared` (k ≥ 2 unrelated neighbours), `alone`, or `no_neighbours` (no comparison is possible, which is a limitation).
   - Repeated glitches clear a ship only if the neighbours were hit too.
7. **Rules (§6) → evidence items → verdict policy (§7) → assessment → report.**

---

## 6. Rule catalogue (Q33)

Each rule is a module `src/rules/R##.ts` that exports a manifest and an `evaluate(ctx)` function returning `EvidenceItem[]`. The manifest has these fields:
- `id`, `version`, `title`
- `signal`
- `needs`: the data it requires
- `weight`: `weak | moderate | strong`
- `polarity`: `incriminating | exculpatory`
- `innocent_explanations`: an array of `{id, check}`
- `evidence_template` (wording key)

Each innocent explanation is reported as `ruled_out | not_ruled_out | not_checkable` (with the basis), so a report shows what was checked and what wasn't.

| ID | Activity | Weight | Polarity | Hackathon | Data needs |
|---|---|---|---|---|---|
| R01 | Dark STS / dark detection | strong | incr. | **yes (radar-only variant: dark detection near a vessel)** | detections, matches, STS zones |
| R02 | Cargo loaded while dark | moderate | incr. | no | draught (ais_static), port calls, gaps |
| R03 | Loitering at sea | weak | incr. | no | tracks, anchorages, STS hotspots, weather |
| R04 | AIS gap with good reception | moderate | incr. | **yes** | positions, neighbour reception, coverage_gaps, interference cells |
| R05 | Lone jump / impossible speed | moderate | incr. | **yes** | positions (multi-receiver), neighbour test |
| R06 | Area-spoofing victim pattern | strong | **exculp.** | **yes** | positions, neighbour displacement clustering |
| R07 | Circle / frozen spoofing | moderate | incr. | no | positions, imagery |
| R08 | AIS here, radar nobody | strong | incr. | **yes** | matches (`fake_position`) |
| R09 | Size mismatch | moderate | incr. | no (cheap: maybe) | matches, identities |
| R10 | Identity cloning | strong | incr. | no | positions per MMSI/IMO |
| R11 | Zombie / fake IMO | moderate | incr. | partial (check digit only) | identities; registry = roadmap |
| R12 | Identity swap at sea | moderate | incr. | no | tracks, identities |
| R13 | Flag problems | weak | incr. | **yes** | MMSI MID table, false-flag list, identity history |
| R14 | Ownership / insurer red flags | moderate | incr. | no (source not connected) | registry |
| R15 | Old tanker, risky trades | weak | incr. | no | registry, port calls |
| R16 | Meeting a sanctioned ship | strong | incr. | **yes** | sanctions, encounters (low speed + duration) |
| R17 | Hidden port call | moderate | incr. | no | port polygons, tracks, gaps |
| R18 | Fake port call (victim) | strong | **exculp.** | no (stretch) | port polygons, neighbour test, imagery |
| R19 | Destination games | weak | incr. | no | ais_static |
| R20 | Loitering over cables/pipelines | moderate | incr. | no | cable/pipeline geometries |
| R21 | Jamming as cover | moderate | incr. | partial (via neighbour test `alone` inside a jammed cell) | interference cells, neighbour test |
| R22 | Trading after designation | strong | incr. | **yes** | sanctions, port calls/activity |

Every rule needs at least one passing golden case and one case where an innocent explanation correctly suppresses it (Q30).

---

## 7. Verdict policy (Q33, Q28)

The policy is a versioned, ordered list of clauses (`policy/v1.ts`). The first clause that matches wins. Every verdict reports the `policy_clause` that fired, plus the evidence IDs that satisfied it.

1. **P0 Insufficient.** Required coverage is missing for the window: AIS coverage is below a threshold, or every relevant anomaly overlaps `coverage_gaps`/`no_neighbours` with no imagery. Result: `INSUFFICIENT_EVIDENCE`.
2. **P1 Self-spoofing.**
   - Condition: R08 strong (imagery contradicts the AIS position), **or** R05 together with R07 or R21 (`alone`).
   - Exculpatory R06/R18 evidence for the same time is not contradicted by imagery.
   - Result: `SELF_SPOOFING_SUSPECTED`.
3. **P2 Dark activity.**
   - Condition: R01, **or** R04 together with one of {R02, R17, R16}.
   - Result: `DARK_ACTIVITY_SUSPECTED`.
4. **P3 Spoofing victim.**
   - Condition: R06 or R18 present, no R08 at the same time, and the track resumes consistently.
   - Result: `INTERFERENCE_VICTIM_SPOOFING`.
5. **P4 Jamming victim.**
   - Condition: lost or degraded fixes inside `jammed` cells, neighbour test `shared`, and no R08.
   - Result: `INTERFERENCE_VICTIM_JAMMING`.
**Implemented (`src/policy/v1.ts`, policy v1.1).** Two decisions not covered above:
- **P5b: a single moderate or strong anomaly that no combination explains → `INSUFFICIENT_EVIDENCE`.** It is not `CLEAN`, because there is an anomaly. It is not suspicious, because severity comes only from combinations. Example: one AIS silence where reception is good.
- **Compliance flags never change the class.** R22 (listed and active), R12 (broadcast name differs from the listing) and R13 (MMSI country differs from the listed flag) are returned as `verdict.compliance_flag_ids`. The class describes position integrity only. R16 (slow encounter with a listed vessel) is behaviour, so it can complete a P2 combination.
- **Material limitations** lower confidence to `low` and, without any other evidence, produce P0:
  - silences not evaluated because of fading reception, a small or leisure craft, near shore, or leaving the recorded area
  - our own outage

6. **P5 Weak-only.**
   - Condition: only `weak` incriminating items, any number of them.
   - Result: **`CLEAN`** with the items listed as observations, or `INSUFFICIENT_EVIDENCE` if coverage is marginal.
   - Single weak signals never produce a suspicious verdict.
7. **P6 Clean.** Otherwise: `CLEAN`.

**Confidence (Q11).** Values are `low | medium | high`, set by explicit rules:
- `high`: imagery corroborates and coverage is complete.
- `medium`: AIS evidence only, with complete coverage.
- `low`: any material limitation.

There is no numeric probability until we have calibrated it. An uncalibrated `ordering_score` is included only for sorting results within a class, and its name says what it is.

**No-upgrade rule (Q28).** Missing data can only lower confidence or produce `INSUFFICIENT_EVIDENCE`.

**OSINT.** It lives in its own section with capped weight and can never change the verdict class unless imagery, AIS or an official source confirms it. Reports show it as "N sightings, M verified".

**Wording (Q12).**
- Templates live in `wording/en@<version>`. Romanian comes later.
- The wording is always graded ("consistent with …", "we found no evidence of …") and never an accusation.
- A lint test rejects banned words in the templates (e.g. "smuggling", "illegal", "guilty", "criminal").

---

### 7.1 Rules as implemented on the demo scene (ruleset `2026.11.29-6`)
Each refinement below came from running the engine on all 29 vessels in the scene and inspecting every non-clean result.
- **R04 v5** (AIS gap where reception is good) requires all of the following. Otherwise the silence is a limitation, never evidence.
  1. Silence ≥ 15 min, including **open-ended** silences where the track starts or ends inside the window.
  2. **Continuous** reception of ≥ 3 other vessels within 15 km of the vessel's *likely path*, sampled every 5 min. "Continuous" means no silence > 10 min. Patchy long-range reception doesn't count.
  3. For an open-ended silence, only the part spent inside demonstrated reception counts.
  4. **Steady reception of the vessel itself** before the silence (and after, for closed gaps): ≥ 60 fixes in 30 min and no interval > 120 s. A fading signal means the edge of range.
  5. Not a leisure craft or a vessel under 30 m; not within 1 km of shore; not overlapping our own outage; the extrapolated path stays inside the recorded area.
  - Effect on the 12:00–20:00 window: R04 fell from 8 gaps on 6 vessels to **1 vessel**. That's a 274 m tanker with steady reception (133 fixes / 30 min, longest interval 50 s) that went silent for at least 85 min inside demonstrated reception. → `INSUFFICIENT_EVIDENCE` (P5b).
- **R04 exculpatory / R21.** A silence inside a jammed or degraded cell where neighbours were also silent is exculpatory and drives P4. If only this vessel was silent there, R21 fires.
- **R06** counts a jump as shared if *either* end point matches a neighbour's jump at the same time, so the jump back from a spoof point is also shared.
- **R22 / R12 / R13** use the UK and OFAC lists; R13 uses a curated MID table (`src/ref/mid.ts`, to verify against ITU MARS).
- **Demo-scene result** (29 vessels, 12:00–20:00 UTC): 24 `CLEAN`, 4 `INSUFFICIENT_EVIDENCE` (P0: silences not evaluated), 1 `INSUFFICIENT_EVIDENCE` (P5b), **0 suspicious**.
  - A UK-listed tanker (GELIOS, listed as SEASONS I, 2025-10-15) is `CLEAN`, high confidence: radar confirms its AIS position within 97 m.
  - It carries compliance flags R22, R12 and R13.
- **Manifest** includes every rule's version (hashed). An unbumped logic change would let a stale stored verdict be reused (it happened during development, see O15).

## 8. Assessments, reports, reproducibility (Q9, Q13–Q16)

**Creating an assessment.**
- `POST /v1/assessments {vessel_id, from, to}` with an optional `Idempotency-Key` header.
- The `input manifest hash` is computed from the inputs.
- If a `done` computation with that hash exists, the server returns `200` with a new org-scoped assessment record that reuses the stored result (Q22).
- Otherwise it returns `202` and the client polls `GET /v1/assessments/{id}` or receives the `assessment.completed` event.

**Immutability.** A `done` assessment never changes. `POST /v1/assessments/{id}/replay` runs the current code on the original manifest's inputs. It creates a new assessment with `replays: asm_…` and a `diff`.

**Manifest.** It records:
- `ruleset_version`, `policy_version`, `wording_version`
- `models[{name, weights_sha256}]`
- `code_git_sha`
- `inputs[{source_id, table, time_range, area, row_count, sha256}]`
- `sanctions_list_versions`

**Reports (Q13).**
- Canonical JSON (RFC 8785 JCS) → HTML template → PDF via headless Chromium.
- All three are built from the same template. They include the map and the image crops.
- Attribution for every source used is added automatically.
- Licence enforcement (Q26):
  - raw positions from `raw_redistribution=false` sources appear only as derived evidence (e.g. "AIS gap 14:02–19:40 UTC"), never as raw tracks
  - `demo_only` sources are allowed only in `demo` mode outputs, which are labelled as demo

**Integrity (Q14).**
- The server computes SHA-256 of the JCS JSON and of the PDF bytes, and signs them with an Ed25519 key (`key_id`).
- `GET /v1/signing-keys` returns the public keys, which are also published on the static site.
- `GET /v1/reports/{id}/verify` checks them.
- The private key lives in an env file on the host, never in git.

---

### 8.1 Reports as implemented
- **Endpoints:**
  - `POST /v1/assessments/{id}/report` returns `201`, or `200` for an existing report of the same assessment, organisation and masking. It writes a billable `report.created` usage event.
  - `GET /v1/reports/{id}` serves `json` (the exact signed canonical bytes), `html` or `pdf`.
  - `GET /v1/reports/{id}/verify` and `POST /v1/reports/verify` (JSON or PDF body) are **public**. A JSON body is re-canonicalised, so formatting doesn't matter but content does.
  - `GET /v1/signing-keys` serves the JWKS.
  - `GET /v1/evidence/{id}/crop` serves PNG crops.
- **Signature:** Ed25519 over `"<json_sha256>.<pdf_sha256>"`.
  - The private key is in the env (`scripts/gen-signing-key.ts` writes it to `.env` and never prints it).
  - The public key is in `signing_keys`; first key `cg-3edad0d130050f5e`.
  - Stored reports are append-only.
- **Rendering:**
  - One self-contained HTML template (inline CSS, crops as data URIs, inline SVG map with Natural Earth coastline), printed to PDF by **Chrome for Testing `chrome-headless-shell` 157.0.8103.78** (`CHROME_PATH`).
  - The renderer version, binary SHA-256 and template version are stored per report.
  - Chrome for Testing publishes no checksums, so the binary hash is recorded instead.
- **Crops:**
  - Rendered by the Python imagery tool from the local sigma0 tiles, with a fixed −25…+5 dB stretch.
  - Each crop marks real radar targets, and the vessel's AIS position at image time corrected for azimuth shift.
  - Evidence that rests on a **constructed (illustrative) radar return gets no crop**, because real imagery cannot show it. The report says so.
- **Licence:** the AIS track is drawn only for `internal` callers (O19). The report says when it's withheld.
- **Masking:** reports created by masked callers carry the pseudonym.
- **Found while reviewing the first rendered reports, both fixed:**
  - **R01 v2:** "tug or pilot boat alongside" is ruled out only when the radar length is ≥ 120 m. CFAR length reads up to ~1.47× true length (O13), so the old 60 m threshold over-claimed on the real 63 m target.
  - **Titles:** evidence titles follow the variant (runner 1.3). An exculpatory R08 had been titled "AIS here, radar nobody".
- **Tests:** create, fetch in three formats, verify, tampered JSON and flipped-bit PDF rejected, JWKS, crops, masked reports.

## 9. Auth, tenancy, limits, alerts (Q21–Q24)

- **Machine clients.** `Authorization: Bearer cg_live_…` API keys, stored as an argon2id hash with a prefix and scopes.
- **Apps.** OAuth 2.1 Authorization Code + PKCE (`/oauth/authorize`, `/oauth/token`). Access tokens are JWTs signed with EdDSA and last 15 min. Refresh tokens rotate and last 30 days. Implemented: see §9.2.
- **Hackathon issuer.** A built-in issuer with seeded demo users, using the same contract. We swap to a self-hosted IdP later with no client change.
- **Roles.** `admin`, `analyst`, `underwriter`, `owner`. An `owner` sees only vessels linked to its org's fleet and its own uploads.
- **Tenancy.** Postgres RLS uses `org_id` from the session (`SET app.org_id`). Observation data is global. Assessments, reports, watchlists, webhooks and uploads are tenant-private.
- **Rate limits.** A token bucket per key or user. Responses carry `RateLimit-Limit/Remaining/Reset` headers, and `429` comes with `Retry-After`.
  - Demo endpoints: per-IP, read-only, cached.
- **Metering.** A `usage_events` row for each assessment that completes with a report. Re-reads are free.
- **Events (outbox).** Event types:
  - `assessment.completed`
  - `watch.status_changed`
  - `vessel.sanctions_listed`
  - `interference.zone_changed`
- **Webhooks.** HMAC-SHA256 signature in `Carpathum-Signature: t=…,v1=…`, at-least-once delivery, dedupe by event `id`, retries for 24 h. `GET /v1/events?after=` is the polling fallback.
- **Push.** FCM for Android. The device registers via `POST /v1/push-devices`. Push carries only an event ID and a title, never evidence.

---

### 9.1 API as implemented (hackathon, contract `1.0.0-preview.3`)
- **Stack:** Hono on Bun (`src/api/`). Types are generated from `openapi.yaml` into `@carpathum/api-types` (`bun run gen`).
- **Contract tests:** `test/api.test.ts` validates every response body against the schema the contract declares for that operation and status (Ajv, JSON Schema 2020-12). They caught three drifts during development, all fixed:
  - undeclared `undetermined_reason` values
  - day-only `data_as_of` values
  - a timeout on synchronous assessment
- **Built:**
  - health, status, sources, `/v1/me`, events
  - vessels: search, detail, track
  - scenes, detections layer, interference cells and per-cell stats
  - assessments: create, get with ETag, list, replay with an on-read `replay_diff`
  - watchlists
- **Answering 501 with a problem document:** everything else in the contract, until it's built (reports, signing keys, crops, tiles, demo, webhooks, push, OAuth, uploads, back-fills, jobs). Never a silent 404.
- **Assessments are computed synchronously.** `POST /v1/assessments` returns `200` with a `done` assessment (reused when the manifest hash matches). `Idempotency-Key` is kept in memory for 24 h; persistence is roadmap.
- **Auth:**
  - API keys `cg_<env>_<id>_<secret>`, argon2id hash stored (`scripts/create-api-key.ts` prints the key once).
  - Scopes: `read`, `assess`, `watch`, `internal`, `admin`.
  - Successful verification is cached for 60 s, but **revocation is checked on every request** (the smoke test found a 60 s window, now covered by a regression test).
- **Track licence enforcement (O19):** positions from sources with `raw_redistribution = false` (DMA) are returned only to principals with the `internal` scope (our team, demo laptop). Everyone else gets `redacted_segments`. `demo_only` sources appear only in offline/demo mode.
- **Rate limits:** 600/min per key, 60/min per IP for public endpoints; `RateLimit-*` headers, `429` with `Retry-After`.

### 9.2 App sign-in as implemented (OAuth 2.1 + PKCE)
- **Built-in issuer** (`src/api/routes/oauth.ts`) with the endpoints a self-hosted IdP would offer later, so clients won't change:
  - `GET/POST /oauth/authorize`, `POST /oauth/token`, `POST /oauth/revoke` (RFC 7009)
  - `/.well-known/oauth-authorization-server` (RFC 8414, used by AppAuth)
- **Public clients only, no secrets:**
  - `carpathum-desktop`: loopback `http://127.0.0.1|[::1]:<1024–65535>/callback` (RFC 8252 §7.3)
  - `carpathum-android`: `eu.carpathum.android[.demo]:/oauth/callback` (§7.1)
  - `carpathum-web` was removed from the contract (the site has no sign-in)
- **PKCE `S256` only.** The authorization request is stored server-side for 10 min. The code is single-use, lives 60 s and is stored as a hash.
- **Tokens:**
  - Access tokens are EdDSA JWTs (15 min) signed with their own key (`scripts/gen-jwt-key.ts`, private key only in `.env`). Verification pins `alg`, `kid`, `iss`, `aud`, `exp` and `nbf`.
  - Refresh tokens are 30 days, stored as hashes, and **rotate on every use**. **Reusing a rotated token revokes the whole family** (theft detection, audited).
- **Error handling:**
  - Unknown clients and unregistered redirect URIs get an error **page, never a redirect**.
  - A wrong password re-shows the form with one message for wrong password and unknown account, and the timing is equalised.
- **Login page:** CSP, `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `no-store`, `no-referrer`.
- **Per-IP limit** of 30/min on `/oauth/*`.
  - **The client IP is the socket address.** `X-Forwarded-For` is used only with `TRUST_PROXY=true`, and then only its **last** entry. The first version trusted the client-supplied first entry, which would have let an attacker bypass the limit.
- **Users:** `scripts/create-user.ts` prints a generated password once.
  - Scopes are derived from roles; `extra_scopes` such as `mask_unlisted` serve the demo-laptop accounts.
  - Disabling a user cuts off live access tokens immediately (checked per request).
- **Tests:** 12 integration tests on the real issuer (`test/oauth.test.ts`) and a live-server smoke test of the per-IP limit. Contract `1.0.0-preview.5`.

## 10. Compliance (Q25–Q27)

- **GDPR.** We track vessels, not people. There are no crew or person profiles. ICAO aircraft IDs are hashed with a rotating salt. OSINT stores vessel facts only. Uploads strip personal fields.
- **Audit (Q27).**
  - `audit_events` is hash-chained.
  - The DB role can only `INSERT` into it.
  - A daily signed chain head is published.
  - Every API request that creates or reads an assessment or report is logged with: actor, org, subject, versions.
- **EU AI Act.** My reading, **not legal advice**: marine insurance risk scoring is not an Annex III high-risk use. We still publish transparency material (methodology, error rates, human-oversight statement: "verdicts support, not replace, underwriter judgement").
- **DORA.** Our buyers are financial entities, which makes us an ICT third-party provider. Roadmap: incident process, exit plan, audit-rights info pack.
- **Owner uploads (Q25).** Contract only today (`x-stage: roadmap`). They are self-reported evidence that can only support exculpation when consistent with independent data.

---

## 11. Demo mode (Q29)

- `DEMO_MODE=live | record | offline`.
- `src/lib/http.ts` (and `imagery/.../http.py`) are the only outbound HTTP clients. They save responses to `data/cache/<host>/<sha256(request)>` in `record` mode and only replay in `offline` mode. A cache miss in `offline` mode is a loud error.
- `scripts/seed-demo.ts` builds the deterministic scenario: fixed ULIDs, fixed clock (`DEMO_NOW`).
- `scripts/pack-demo-bundle.ts` creates `demo-bundle-<date>.tar.zst` (the cache, the cropped scene, the PMTiles basemap) for a GitHub release asset. `data/` is gitignored.

---

## 12. Testing and quality (Q30)

- `bun test` (TypeScript) and `pytest` (Python).
- Golden cases in `fixtures/golden/R##/`: input → expected evidence items, plus the suppressing innocent case.
- Policy tests: each clause has fixtures, including "single weak signal → not suspicious".
- Contract tests: every response in tests is validated against `openapi.yaml`.
- `scripts/eval.ts` outputs the following, which feed the static site's error-rates page:
  - dark-detection precision/recall
  - AIS↔radar match precision
  - false-positive rate on jamming victims
  - sample size, dataset and date for each figure
- **Today the honest status of almost all of these is `not_yet_measured`, and the API says so.**

---

## 13. Deployment and ops (Q31, Q32)

- **Today: laptop only.** `docker compose up` runs postgres (timescale-ha image with PostGIS; the h3 extension is to be verified), api, recorder, worker and imagery.
- **Later: EU VPS.** The same Compose file plus Caddy (TLS). Nightly `pg_dump` goes to off-box storage, and a restore is tested once.
- **Env.** `.env.example` is committed. The real `.env` is never committed. Secrets:
  - `CDSE_CLIENT_ID/SECRET`
  - `AISSTREAM_API_KEY`
  - `SIGNING_KEY_ED25519`
  - `JWT_SIGNING_KEY`
  - `DATABASE_URL`
  - `FCM_SERVICE_ACCOUNT_JSON`
  - `WEBHOOK_SECRET_PEPPER`
- **Observability.** Structured JSON logs with `request_id`; `/healthz` and `/readyz`; `GET /v1/status` gives per-source freshness and open coverage gaps.

---

## 14. Open questions and risks

| # | Item | Owner / next step |
|---|---|---|
| O1 | adsb.lol is ODbL share-alike. Is exposing `interference_cells` via the API "public use of a derivative database", which would oblige us to publish the grid under ODbL? Reports and maps (produced works) likely need attribution only. | Legal check. Until then the cell endpoints are attributed and we assume ODbL may apply. |
| O2 | aisstream.io licence unverified; Black Sea coverage unknown | Kept `demo_only`. Measure coverage once the recorder runs. |
| O3 | Skylight weights licence and CPU inference time | **Resolved (2026-11-29): not usable today.** The repo is Apache-2.0 but archived (May 2024). It needs raw GRD `.SAFE` products with its own preprocessing plus earlier acquisitions of the same location (`vh/vv_overlap0–3` channels); we only have Process API sigma0. **The demo runs CFAR only** (`cfar@2`); detector error rates stay `not_yet_measured`. A second detector is roadmap. |
| O4 | Does DMA archive coverage reach the chosen scene area? | **Resolved:** DMA ends at about 16.5°E (checked on 22 and 26 Nov with `scripts/check-dma-coverage.ts`). Scene chosen accordingly (§1.3). |
| O5 | adsb.lol historical data for the scene date | **Resolved:** daily archives are published as GitHub releases (`adsblol/globe_history_2026`). The 2026-11-26 `prod` archive exists, about 2.8 GB in two parts. |
| O6 | AIS downsampling after 7 days (§3) | **Decided:** accepted (full rate 7 days, then 1 per 30 s per vessel, anomaly positions kept at full rate). |
| O7 | Timescale TSL vs pure OSS if we later move to managed Postgres | Revisit at VPS time. |
| O8 | Postgres `h3` extension availability in the Timescale image | **Resolved:** `h3` and `h3_postgis` 4.2.3 are available in `timescale/timescaledb-ha:pg17`. |
| O9 | IMO GISIS automated-lookup terms | Unverified, so not used. |
| O10 | DMA timestamps assumed UTC | **Resolved: UTC.** Of 47 CFAR detections, 23 have a DMA position within 500 m (±2 min) treating DMA times as UTC, against 0 with a −1 h shift and 2 with +1 h. Median nearest distance: 309 m vs 3.4 km. |
| O11 | At H3 res 5 / 1 h most sea cells have fewer than 5 aircraft and come out `unknown` (Bornholm strip, 26 Nov 16:00 UTC: 108 of 110 cells) | Add a coarser rollup (res 4 and/or 6 h, plus daily) for the "jammed X % of days" statistic; keep res 5 / 1 h for per-voyage evidence. |
| O12 | Detections with no AIS where DMA reception is shown (3 of 20 west of 16.0°E on the demo scene) could be non-AIS small craft or **fixed structures** (wind turbines, platforms, buoys) rather than dark vessels | Before any `dark` label: check them against a fixed-structure source (EMODnet / OSM offshore structures, licence to check) or persistence in a second scene. Until then, report them as "radar target, no AIS", not "dark vessel". |
| O13 | CFAR length vs AIS length spread is measured on only 21 matched ships (0.51–1.47×) | Rule R09 (size mismatch) uses a 0.4–2.0× band until a larger matched sample gives a real error rate; keep R09 weight `moderate`, never decisive alone. |
| O14 | DMA rows with no valid position (lat 91 / lon 181: 40,283 dropped on 26 Nov) prove reception and are probably the most direct jamming signature (transponder transmits, GNSS lost) | Store them as `ais_messages_no_position` and use them in the reception test and as interference evidence. |
| O15 | Rule versions must be bumped by hand when logic changes; forgetting reuses stale verdicts | CI check: hash each rule module's source and fail if it changed without a version bump. |
| O16 | R04 false-positive rate unknown. After refinement, 1 of 29 vessels on the demo scene; ground truth needed | Evaluation harness (§12) with labelled gaps; keep R04 `moderate` and never decisive alone. |
| O17 | **Real, named, unlisted vessels** can receive graded evidence (e.g. CORE AXIS: R04, `INSUFFICIENT_EVIDENCE`) | Decide before the pitch whether demo screens show real names for non-listed vessels, or mask them (MMSI/name hidden) outside authenticated use. |
| O18 | EU vessel listings | **Resolved (2026-11-29, pointed out by the user):** the EU Sanctions Map publishes a consolidated `.xlsx` of Reg. 833/2014 Annex XLII vessels (entry number, name at designation, IMO, date of application, OJ link), ingested as `eu_vessels`. Notes: 674 entries; the file's Last-Modified date (2026-08-19) is stored as the publisher date, and versions older than 60 days at the window end produce `sanctions_list_stale`; two typo'd dates are normalised with a recorded note; it's a convenience consolidation, so the Official Journal is the legal reference; reuse terms assumed under the Commission reuse policy, **to verify**. 6 of the 7 listed vessels in the demo AIS are EU-listed. |
| O19 | DMA terms for showing tracks (raw positions) to customers are not verified; the API therefore gives raw DMA tracks only to `internal` principals | Read the DMA terms of use; if display is allowed, set `src_dma.raw_redistribution = true` (data change, no code change). |
| R1 | **No live AIS recording** (user decision 2026-11-29). There is no own recorded history; the demo relies on DMA backfill only. The Black Sea (Constanța/Sulina) teaser has no live data: show it as a "next region" slide or drop it from the demo. | Revisit after the pitch; the recorder code is ready (`bun run recorder`). |
