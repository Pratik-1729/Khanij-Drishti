# KhanijDrishti — End-to-End Implementation Plan

**Status:** Phase 3 complete (user-verified in Compose); Phase 4 next (Phase 2 also confirmed complete)
**Plan date:** 19 December 2026  
**Scope:** Complete, reviewable officer workflow from loaded test data and geospatial uploads through change review, 3D terrain comparison, permit checks and case preparation.

This plan incorporates the current repository, the loaded sample-data report, the user-provided screenshots, `KhanijDrishti_SRS_Jensen-vdia_Energies.pdf`, and `BhuRakshak_AI_Hackathon_Implementation_Plan.html`. It records the latest user decisions: use **CesiumJS** for the 3D viewer, display uploaded DEM/DSM TIFFs as **meshes**, store uploaded/derived assets in **MinIO**, and use **RabbitMQ** for asynchronous AI and agent workflow jobs.

---

## 1. Product goal

Help an authorised officer move from a suspicious location or alert to a traceable investigation package:

1. Find and select an AOI or alert.
2. Review relevant observations and candidate change.
3. Inspect before/after terrain meshes and preliminary change measurements.
4. Check lease, permit and e-Transit Pass (e-TP) context.
5. Record a human-reviewed case and prepare an evidence summary or editable draft.

The system is an **investigation-support tool**, not an autonomous enforcement decision maker. Every observation, data source, transformation and calculation must be traceable. No legal notice is issued without an authorised officer's review and approval.

## 2. Decisions and scope boundaries

### Confirmed decisions

- **3D viewer:** CesiumJS. The Cesium terrain/imagery basemap supplies regional context; case-specific comparison meshes are separate, georeferenced overlays.
- **DEM/DSM display:** uploading one DEM/DSM GeoTIFF builds and displays a 3D terrain mesh. The application must not display the uploaded TIFF as a flat image in the 3D terrain view. The original TIFF remains preserved as source evidence.
- **Mesh comparison:** compare surfaces on a common projected grid/topology, render a coloured difference mesh, and calculate preliminary cut/fill from the aligned surfaces.
- **Storage:** MinIO for original uploads and generated assets; PostGIS for searchable metadata, job state, geometries and case relationships.
- **Asynchronous work:** RabbitMQ for imagery, terrain, verification and agent-orchestrated tasks. Queue messages contain object references and parameters—not raster bytes.
- **Sample data:** use the already-loaded AOIs, alerts, permits, detections, e-TPs and image-layer records for the working vertical slice.
- **Geospatial inputs:** support GeoTIFF DEM/DSM and suitable georeferenced RGB/SAR imagery. LAS/LAZ upload, processing and visualization remain out of scope.
- **Languages and safeguards:** retain English/Marathi UI support, simulated-data labels, human review, preliminary measurement caveats and read-only permit/e-TP integration.

### Important distinctions

- An RGB/SAR change overlay is not a terrain mesh. It is an imagery or classification layer shown over the Cesium basemap.
- A 3D basemap is context, not an analytical source. Basemap elevations must never be substituted into a user-uploaded DEM comparison.
- Reprojection fixes horizontal coordinate differences. It does **not** resolve unknown elevation units or vertical-datum differences.
- A single DEM can make a surface mesh, but cannot produce a before/after change or cut/fill volume on its own.
- The SRS's model accuracy and alerting targets are future pilot targets, not claims about current model performance.

## 3. Current baseline and data facts

### Loaded operations sample

The current load log reports:

| Dataset | Loaded records |
|---|---:|
| AOIs | 11 |
| Permits | 58 |
| Alerts | 42 |
| Detections | 2,637 |
| e-Transit Passes | 45,277 |
| MSS triggers | 958 |
| Block-monthly rows | 270 |
| Image layers | 730 |
| AI alerts / AI detections | 0 / 0 |

Treat these as a sample-data snapshot. UI tags must distinguish simulated records from real observations. The current zero AI alert/detection counts mean the presence of alerts or imagery must not be presented as proof that a live AI model has run.

The SRS says the POC data pack includes 183 Sentinel-1 radar images and 132 Sentinel-2 optical images, plus 30 m terrain products and synthetic permit/e-TP records. Verify which original scenes are actually available in the mounted data share before claiming that RGB/SAR processing can be run end to end.

### Repository DEM/DSM GeoTIFFs

`04_dem/` contains 33 TIFFs: three terrain products for each of 11 AOIs:

- NASADEM/SRTM, labelled 2000
- ALOS AW3D30, labelled 2006–2011
- Copernicus DEM 30 m, labelled 2011–2015

Testing already performed against the current terrain API found:

- Direct uploads: **0/33 single surfaces and 0/22 adjacent-period pairs accepted**, because the source rasters use geographic EPSG:4326 while the API requires a projected metre-based CRS.
- Temporary copies reprojected to one local UTM grid per AOI: **33/33 single surfaces and 22/22 adjacent-period pairs accepted**.
- The Tapi/Jalgaon rasters inspected were 432 × 432, one-band Float32, with matching geographic coverage. Raster metadata did not declare vertical units or vertical datum.

Use these TIFFs to exercise ingest, reprojection, mesh creation, alignment checks and visual comparison. Do **not** use differences between global 30 m DSM products as survey-certified extraction volumes: product/source, vertical-reference, vegetation, water and acquisition differences may dominate apparent change.

### Existing product state

The branch now has a React/FastAPI terrain prototype, strict projected-CRS validation, generated-GeoTIFF tests, and a CesiumJS operations/terrain viewer. Cesium renders uploaded DEM/DSM elevation grids as georeferenced mesh geometry. Street and satellite imagery remain context sources; global elevation is not substituted for the uploaded analysis surface. MinIO/RabbitMQ remain target architecture work. The operations sample database is populated; the user's latest report showed blank maps and 404s from the retired MapLibre demo terrain tiles, which have now been removed. Browser verification of both viewers and imagery-provider availability remains an explicit release gate.

### Phase 0 discovery snapshot (19 December 2026)

| Discovery item | Current finding | Status |
|---|---|---|
| Sample database | User confirmed it is loaded; load log lists 11 AOIs, 58 permits, 42 alerts, 2,637 detections, 45,277 e-TPs, 958 MSS triggers, 270 block-monthly rows and 730 layers. AI alert/detection counts were zero in that log. | Confirmed snapshot; live refresh still depends on user's mounted dataset. |
| AOI IDs | `MH_Wainganga_Bhandara_sand`, `MH_Godavari_Nanded_sand`, `MH_Tapi_Jalgaon_sand`, `MH_Chandrapur_coal`, `OD_Joda_Barbil_iron`, `JH_Jharia_coal`, `CG_Korba_Gevra_coal`, `KA_Bellary_Sandur_iron`, `GA_Bicholim_iron`, `MP_Chambal_Morena_sand`, `BR_Son_Koilwar_sand`. | Confirmed in `api/app/aois.py`. |
| Data mount | API uses `/data` in-container; Compose maps `${DATA_DIR:-./data}` to `/data`. The user identifies a MEGA shared folder as the full required data pack. All six loader-required seed files and `penalty_assumptions.json` are staged under ignored `data/11_synthetic_records/`. CSV headers and record counts, plus GeoJSON feature counts, were validated against the loader contract. | Seed-file staging complete; full database load still requires the user's Docker/PostGIS runtime, unavailable in this sandbox. |
| DEM inventory | 33 repository TIFFs (three named products in each of 11 AOIs); current direct API attempts failed on geographic CRS. Temporary projected test copies passed 33 single-surface and 22 adjacent-pair requests. | Confirmed test results; source files remain unchanged. |
| RGB/SAR sources | SRS reports 183 Sentinel-1 and 132 Sentinel-2 images in the POC pack. The repository `04_dem/` folder contains terrain rasters, not those raw scenes; the user says the MEGA pack contains required data. | Source asserted by user; file-level inventory pending until staged in `/data`. |
| Current basemap sources | Both views use CesiumJS with Esri World Street Map / World Dark Gray theme-aware raster tiles and Esri World Imagery; terrain uses local relief from the uploaded georeferenced DEM/DSM grid. The prior CARTO endpoint showed an API-key-required tile watermark and was removed; the broken public MapLibre demo DEM TileJSON source remains removed. | Esri endpoints configured; provider terms/availability and browser tile rendering still require verification. |
| Test environment | User runs Docker Compose with a loaded sample data pack. This sandbox has no Docker daemon, so container-level build/visual browser checks cannot be certified here. | Known limitation. |

Phase 0 has added deterministic raster fixtures and an explicit terrain-demo feature flag. Remaining discovery confirmations—especially host mount path, raw RGB/SAR file inventory and approved Cesium/imagery provider terms—are recorded as deployment/test prerequisites rather than guessed values.

## 4. Target architecture

```text
React officer UI
  ├── Operations dashboard / alert queue
  ├── Guided case workflow
  └── CesiumJS 3D case viewer
          │ same-origin API requests
          v
FastAPI ───── PostGIS
  │             AOIs, permits, alerts, detections,
  │             cases, metadata, job state, audit events
  │
  ├── MinIO (private objects)
  │     raw/       original RGB, SAR and DEM/DSM uploads
  │     derived/   aligned scenes, masks, meshes, metrics
  │     evidence/  report assets and generated case files
  │
  └── RabbitMQ (durable job references, no binary payloads)
        ├── ingest.validate
        ├── imagery.rgb-change
        ├── imagery.sar-change
        ├── terrain.mesh-compare
        ├── permits.verify
        ├── evidence.build
        └── agent.orchestrate
                 │
                 v
        Geospatial / model / rules workers
```

### Service responsibilities

- **FastAPI:** authentication/authorization boundary, upload/job APIs, validation requests, result APIs and orchestration. Stream large files; do not hold entire high-resolution scenes in application memory unnecessarily.
- **PostGIS:** canonical record of AOIs, cases, alerts, job status, spatial results, provenance and audit events. Never store large GeoTIFF, image or mesh blobs in relational rows.
- **MinIO:** private, versioned object storage. Keep original uploads immutable; store SHA-256 at ingest. Use object keys in the database, not permanent public URLs.
- **RabbitMQ:** durable task transport. Messages contain job ID, object key(s), AOI, date, processing profile and correlation ID. Workers acknowledge only after persisted results and status updates. Add retry policy, dead-letter queues and idempotent job handling.
- **Workers:** separate CPU/memory-heavy geospatial and model tasks from web requests. A failed worker job must leave a readable failure status and allow a safe retry.
- **Agent orchestrator:** a bounded workflow coordinator that calls approved tools and records its inputs/outputs. It does not perform authoritative geospatial measurement, invent permit rules or decide guilt.
- **CesiumJS:** 3D globe/terrain, imagery, AOI/lease geometry, alerts and generated comparison mesh. Keep terrain provider, imagery provider, attribution and any provider tokens configurable. Do not put secrets in the browser bundle or Git.

For browser uploads, use same-origin API endpoints or configured short-lived presigned URLs. Never hard-code `localhost` or Docker-only hostnames in browser-facing URLs. If presigned URLs are used, configure the externally reachable MinIO endpoint, CORS, expiry and allowed content types deliberately.

### Job lifecycle

Use a persisted state machine such as:

`created → uploading → queued → validating → processing → review_required → complete`

Terminal alternatives: `rejected` (invalid input) and `failed` (processing failure). Record progress, timestamps, retry count, error code/message, source object keys and worker/model version. UI refreshes should read state from the API/PostGIS, not RabbitMQ internals.

## 5. Simple officer journey and screen design

The journey follows the user-provided five-stage graphic. Begin from the already-loaded operations data; do not force an officer to upload data before they can review existing alerts.

### Entry screen: Operations dashboard

- Show counts and filters for AOI, status and alert type; label simulated values.
- Make the map visible and fit it to India/AOI/selected alert. The current blank-map behavior is a blocker to diagnose (tile/CORS/provider errors, map sizing, API geometry and camera bounds).
- Selecting an AOI filters the alert queue. Selecting an alert opens its case workspace.
- Primary action: **Open case** or **Review alert**.

### Step 1 — Select site and data

- Show AOI, alert/case ID, dates and source inventory.
- Let officers select existing imagery/terrain assets or upload RGB, SAR or DEM/DSM GeoTIFFs.
- Show file size, checksum, source/date, CRS, resolution, bounds, NoData and simulated/real provenance.
- The upload panel must explain what is missing before starting a job. Keep advanced metadata in a collapsible details panel.
- Primary action: **Prepare data**.

### Step 2 — Review change detection

- Show date A/date B imagery with a swipe/blink comparison and a change mask/score overlay.
- Display candidate polygons, confidence, source sensor, date, model/version and known limitations.
- Allow an officer to accept, reject or adjust candidate areas and add a note. Preserve the original model result and the human-edited version separately.
- RGB and SAR results are separate evidence layers; explain disagreement rather than silently merging it.
- Primary action: **Review terrain**.

### Step 3 — 3D terrain and volume

Follow the supplied construction/earthwork UI reference:

- A large CesiumJS 3D scene is the central workspace: satellite imagery draped over a 3D terrain provider, with camera orbit, tilt, zoom and reset-to-AOI controls.
- Show the uploaded DEM/DSM as a georeferenced **mesh**, not a flat TIFF overlay. For two dates, show before/after meshes and a coloured difference mesh (cut/fill legend); allow opacity and exaggeration controls.
- A compact left inspector contains case/source details, dates, data-quality status, mesh visibility, legend, threshold and a collapsible volume calculator.
- A bottom panel contains timeline/progress/work-area tabs and a small summary of cut, fill, net change, changed area and uncertainty/quality status.
- Keep basemap terrain and the source DEM mesh visually distinguishable. Basemap elevations are context only.
- Single DEM: render one surface and show no change/volume metrics. Paired DEMs: enable comparison after successful alignment.
- If vertical datum/units are unknown, show a prominent warning and mark volume as unverified or suppress it; do not imply legal or survey accuracy.
- Primary action: **Continue to permit check**.

### Step 4 — Verify permit

- Display candidate geometry against lease/sand-ghat boundaries and the observation period.
- Show intersection area, outside area, permit validity and authorised quantity alongside e-TP totals and data freshness.
- Keep rules deterministic and explain each discrepancy with the underlying record/rule. Mark synthetic records.
- Primary action: **Create investigation case**; never “Issue penalty” automatically.

### Step 5 — Case and enforcement dashboard

- Create/continue a case with observations, reviewer decisions, timeline, attachments and audit trail.
- Generate an evidence pack with original/derived asset references, SHA-256 hashes, acquisition dates, CRS/datum, transformation steps, processing/model versions and calculation method.
- Draft Marathi/English text only from approved facts and configured current rules. Require officer review and approval before notice export.
- Add field-inspection outcome and photos as a later extension; do not imply offline field-app capability until built.

### UI rules to remove the current clutter

- Replace the mostly empty icon rail with a compact labelled workflow stepper.
- Keep one clear primary action per screen; hide irrelevant controls until needed.
- Avoid placing controls/legends over important map areas. Put map controls in a narrow toolbar and keep the cut/fill legend in the inspector.
- Use responsive layout: large map + inspector on desktop; step-based single column on mobile.
- Use explicit states: `Demo`, `Files selected`, `Preparing`, `Ready for review`, `Rejected`, `Failed`. Selecting new files immediately clears or clearly labels stale demo results.
- Show API validation errors inline with next steps; do not leave the officer to infer from browser-console 422 messages.
- Provide keyboard focus, labels, skip navigation, high-contrast heatmap colours and English/Marathi labels.

## 6. Data preparation and analysis workflows

### 6.1 RGB / optical imagery

“Reorientation” should mean correct georeferencing/orthorectification, reprojection and co-registration—not arbitrary image rotation.

1. Accept a georeferenced, orthorectified GeoTIFF or supported imagery asset. Capture sensor, band names, acquisition time, CRS, pixel size, bounds, NoData and processing level.
2. For Sentinel-2, prefer surface-reflectance products. Build natural-colour display from red/green/blue bands; retain NIR/red/green bands for indices and model inference where available.
3. Apply cloud, cloud-shadow and invalid-pixel masks. Normalize radiometry/colour between dates as appropriate; retain original values and processing metadata.
4. Select an AOI and calculate a common projected analysis CRS/grid. Reproject/resample both dates to the same grid, resolution, origin and valid intersection. Use continuous-data interpolation for reflectance, nearest-neighbour for categorical masks.
5. Start with interpretable baselines (image/feature differences and indices such as NDVI/NDWI) before connecting a trained segmentation model. Save probability raster/mask and candidate polygons with model/version/confidence.
6. Publish output as an imagery/mask layer in Cesium, not a terrain mesh. Provide date swipe, opacity, legend and reviewer edits.
7. Use seasonal/date-aware comparisons; clouds, shadows, river water and vegetation can create false positives.

### 6.2 SAR imagery

MVP should target Sentinel-1 **GRD** scenes first; SLC/complex-data workflows are a later specialist extension.

1. Record product type, sensor, acquisition time, orbit/pass direction, relative orbit, polarization, incidence angle, CRS and processing version.
2. Use a validated SNAP or equivalent pipeline: apply orbit file, remove border/thermal noise where appropriate, calibrate to consistent backscatter, terrain-correct using a DEM, and co-register before/after scenes.
3. Use matching polarization and comparable acquisition geometry. Terrain flatten/normalize when required by the selected method. Apply speckle filtering cautiously and retain an unfiltered source.
4. Reproject both products to the same local analysis CRS/grid. Resample continuous power data consistently; perform ratio/difference in a documented domain (linear backscatter or dB) and record it.
5. Mask invalid edge pixels and separately review water/flood change. Produce backscatter change image, score/mask and candidate polygons with confidence/provenance.
6. Display as a SAR imagery/change layer in Cesium. Label it **radar backscatter change**; it is not direct proof of sand extraction or a volume measurement.

### 6.3 DEM/DSM GeoTIFF to mesh and comparison

1. Validate TIFF readability, band count/type, dimensions/cell cap, CRS, transform, NoData mask, bounds, vertical unit/datum tags and source metadata. Preserve the original in MinIO.
2. Determine a suitable local projected CRS from the AOI/coverage (normally local UTM for these sites). Explain the selected CRS in the processing record.
3. For a single surface, reproject to a metric grid for mesh coordinates. For a pair, compute the valid overlapping footprint and create **one shared target grid**; do not independently resample to grids that merely have similar dimensions.
4. Resample elevations consistently, propagate NoData, check alignment/coverage and report any loss. The operator may preview the scene only after validation succeeds.
5. Create a common mesh topology with each vertex's XY and before/after Z values. Compute `deltaZ = before − after`; colour cut/fill by triangle/vertex and keep before, after and difference modes.
6. For mesh-based volume, integrate signed elevation differences over projected XY triangle areas, apply a documented threshold and reviewed analysis polygon, and treat cut and fill separately. The threshold must be tied to source accuracy/uncertainty—not silently fixed to 0.1 m in production.
7. Transform the mesh into Cesium's scene coordinates only after horizontal/vertical reference handling. If the vertical reference is unknown, render as a relative comparison with warning; do not claim absolute alignment with global terrain.
8. Store derived mesh (GLB/glTF or another Cesium-compatible asset), metrics JSON, coverage/mask and processing manifest in MinIO. Keep the TIFF as the analytical source of record.
9. A mesh render is a visualization derivative; full-resolution analysis and uncertainty calculations must not rely on a decimated display mesh. For efficiency, create a preview mesh and preserve a full-resolution measurement path.

### 6.4 Cesium basemap and mesh rendering

- Use a configurable Cesium terrain provider and satellite imagery provider with required attribution/licensing. Esri satellite imagery is an imagery layer; it becomes visually 3D when draped over a terrain provider. It is not itself elevation data.
- Add AOIs, leases, alerts, imagery masks and comparison mesh as separate toggleable layers.
- Flight-to-AOI should use saved AOI bounds/alert geometry. The initial camera must never frame empty space.
- Use an appropriate local mesh origin and a verified vertical datum for placement. Do not use a basemap DEM as a hidden substitute for a missing survey DEM.
- Implement a clear fallback if a terrain/imagery provider is unavailable: show provider error, retain relevant non-basemap content where possible, and offer 2D imagery/geometry fallback.
- Test browser GPU limits and cleanup of Cesium primitives/models when switching cases. Three.js remains only in the isolated GLB export helper, not in the interactive map render path.

## 7. MinIO data contract and evidence lineage

For every uploaded object, record at minimum:

- `asset_id`, `case_id`/`aoi_id`, asset type, original filename, object key and content type
- file size, SHA-256, uploader, upload time and simulated/real designation
- sensor/source, acquisition date/time, CRS, bounds, pixel size, band/polarization, NoData and vertical reference where available
- processing status, transform history, parent asset IDs, tool/version/configuration and output IDs

Recommended private prefixes: `raw/{case_id}/...`, `derived/{case_id}/...`, `meshes/{case_id}/...`, `evidence/{case_id}/...`. Use object versioning/retention and backups consistent with the SRS's proposed seven-year evidence retention; verify government-cloud/data-residency and retention requirements before deployment. Use short-lived signed downloads or API proxying; never make evidence buckets public.

## 8. RabbitMQ and agent system

### Queues and workers

- `ingest.validate`: file metadata scan, hash, MIME/GeoTIFF validation and quality report.
- `imagery.rgb-change`: optical preprocessing and change detection.
- `imagery.sar-change`: SAR preprocessing and backscatter change.
- `terrain.mesh-compare`: reproject/align, mesh generation and metric calculation.
- `permits.verify`: deterministic PostGIS/rule checks against read-only permit/e-TP data.
- `evidence.build`: assemble report assets and manifest.
- `agent.orchestrate`: coordinate only approved tasks and summarize returned, cited results.

Each message carries a versioned schema, `job_id`, correlation ID, asset object keys, AOI/date window and processing profile. Never put file bytes or credentials in a RabbitMQ message. Use persistent messages, durable queues, bounded retries with backoff, dead-letter handling, job idempotency, worker health checks and observable logs/metrics.

### Agent guardrails

- Agents coordinate the workflow; they do not replace tested RGB/SAR models, geospatial calculations or deterministic permit rules.
- Every factual statement in an agent summary must point to a source asset, database record or tool result.
- Agent outputs are structured, schema-validated and stored with model/prompt/tool versions.
- No agent can edit authoritative permits/e-TP records, approve an alert, issue a notice or choose a penalty independently.
- Human review is mandatory before enforcement/evidence is finalized. Keep a simple deterministic workflow as fallback when the agent service is unavailable.

## 9. Suggested API/job contracts

Evolve current routes rather than exposing MinIO credentials or passing large raster arrays to the browser. Candidate contracts:

- `POST /uploads` → create upload record / upload target; returns `asset_id` and upload state.
- `POST /cases/{case_id}/jobs/validate` → validate asset(s), return `job_id`.
- `POST /cases/{case_id}/jobs/rgb-change` and `/sar-change` → queue imagery comparison.
- `POST /cases/{case_id}/jobs/terrain-compare` → queue single-surface or paired-mesh job.
- `GET /jobs/{job_id}` → status, progress, user-safe message and result references.
- `GET /cases/{case_id}` → case, sources, review state and permit context.
- `POST /cases/{case_id}/review` → append an officer decision/note, never overwrite original inference.

Use API schemas with explicit units, CRS, uncertainty, source IDs and `simulated` flags. Enforce upload type/size/cell limits, auth/role access, rate limits and validation server-side.

## 10. Step-by-step delivery plan

### Phase 0 — Freeze requirements and establish fixtures

1. Confirm sample-data path, provider terms/tokens, AOI identifiers, source imagery availability and intended test environment.
2. Record current counts and UI screenshots as baseline; tag sample/simulated values.
3. Create small deterministic test fixtures: same surface, known cut, known fill, shifted grid, CRS mismatch, NoData gap and invalid GeoTIFF.
4. Add an explicit feature-flagged demo mode so fixture outputs cannot be mistaken for measured alerts.

**Exit:** documented sample inventory; repeatable API and UI test fixtures; no ambiguity about simulated data.

**Phase 0 progress:** the sample database snapshot, AOI IDs, repository DEM inventory and current basemap code paths are documented above. Deterministic raster tests now cover same-surface/no-change, known cut and fill, NoData exclusion, shifted grids, CRS mismatch and invalid TIFF; all 9 API terrain tests pass. The frontend builds with the terrain demo flag both enabled and disabled, and the Vite preview returns HTTP 200. Terrain demo mode is controlled by `VITE_TERRAIN_DEMO_ENABLED` (default on); disabling it removes the synthetic mesh and metrics until a valid upload completes. `git diff --check` passes. Remaining confirmations are the user's host-side `DATA_DIR`, raw RGB/SAR source-file inventory and approved Cesium/imagery provider terms. Docker/container startup and visual browser tests are not available in this sandbox.

### Phase 1 — Repair and simplify the current officer experience

1. Diagnose the blank operations basemap: map container size, provider errors/CORS, tile availability, bounds and API GeoJSON. Show an inline basemap warning instead of an empty white canvas.
2. Fix UI state confusion: pending uploads must not continue displaying synthetic demo metrics; surface 4xx validation messages with actionable language.
3. Replace clutter/placeholder rail with a clear stepper and the reference-inspired case layout (dominant map, compact inspector, bottom timeline/summary).
4. Add responsive, accessible controls and English/Marathi strings.

**Progress (19 December 2026):**

- The operations dashboard is now the default landing view; operations navigation precedes terrain. A compact five-step investigation strip is present and localised in English/Marathi.
- Replaced AOI chips with a labelled AOI selector and guidance. Alert rows now use keyboard-operable buttons with `aria-expanded` state instead of click-only list items.
- The user reported blank maps in both tabs and supplied browser logs showing 404s from `demotiles.maplibre.org/terrain-tiles`. Removed the dead MapLibre DEM TileJSON dependency and the shared MapLibre/Three.js terrain renderer. Both operations and terrain views now use CesiumJS, avoiding the dual-renderer shared-WebGL path.
- Terrain displays its Cesium imagery globe even before a DEM is loaded; valid uploaded DEM/DSM grids are triangulated into georeferenced colored Cesium mesh primitives. Once a DEM is loaded, a local Cesium heightmap terrain provider uses that same grid for ground relief, so the imagery and mesh share the analyzed elevation surface instead of floating above an ellipsoid. Outside the grid coverage the local terrain provider falls back to a constant baseline; it is not a regional/global terrain product. The demo terrain remains clearly labelled. Base imagery is context only, with light/dark Esri theme maps that follow the app theme and an Esri World Imagery option; no public DEM tile service is required.
- The terrain layout now gives the map most of the workspace, puts survey controls in a compact left inspector on desktop, and uses a dense bottom summary row inspired by the supplied construction/earthwork UI. The opacity/control panel stops pointer gestures from reaching Cesium's camera controller; camera fit now runs only when the analysis data changes, not when the layer mode or opacity changes. Desktop terrain scenes use a taller viewport. Both map containers observe size changes and show a visible provider/render error state.
- The dashboard shell has been refreshed against the supplied GIS UI prompt/design system: persistent semantic light/dark palettes, responsive role-preview/navigation, working bilingual controls and alert search, map-led overview, and visible sample-data/not-live-connection context. Alert measurements show uncertainty; aggregate volume explicitly warns that uncertainty is not aggregated. No case, notification, or live integration behavior is implied.
- Radix-based shadcn-style Tabs, Switch, Slider, Button, and Dialog primitives now drive terrain controls, map layers, and alert filters. The Esri theme basemap switches between light and dark tiles with the app theme in Operations and Terrain while preserving the Cesium camera; satellite imagery remains an explicit option. The requested light-theme primary is amber/yellow, with green reserved for verified/success status. Terrain inspector and controls use semantic theme tokens instead of fixed government-blue styling.
- Terrain Evidence now uses a single-screen map workspace with an analysis toolbar. Compare-pair and single-mesh setup, upload inputs, thresholds, and limitations live in a task dialog; the inspector column is removed, the map fills the remaining viewport, and the results summary stays docked at the bottom to avoid page-level scrolling.
- Operations and imagery fetch effects ignore stale responses; alert results clear while a changed filter/AOI is loading. Terrain upload, mode, threshold and demo-reset changes invalidate in-flight requests so prior results cannot overwrite newer inputs. HTTP 413/415/422 and API validation failures now have explanatory copy.
- After the user's uploaded ALOS TIFF was rejected for geographic CRS, the API was updated to auto-project single DEMs and align pairs on a common local UTM grid. Tests now cover geographic inputs, differing projected CRSs and shifted grids. The actual Tapi/Jalgaon ALOS TIFF now produces a 160 × 160 EPSG:32643 preview; an ALOS/Copernicus pair also prepares on a shared grid. These tests verify processing only—not vertical datum quality or legal volume accuracy.
- Verification so far: frontend TypeScript/Vite production build passes; Vite served transformed Cesium modules and static worker assets; 10 API terrain tests pass; `git diff --check` passes. No visual browser/WebGL/provider run was available, and Docker/API integration was not tested. Cesium's static runtime assets add roughly 15 MB to the production distribution.

**Phase 1 exit:** user confirmed that the browser review is complete and the updated experience is verified and working. The planned interactive timeline remains a later enhancement, not a Phase 1 blocker. External provider availability and deployment security remain operational prerequisites before production use.

### Phase 2 — Add MinIO and persisted asset/job records

1. Add private MinIO service and persistent volume to Compose; health checks, server-only credentials and development bucket initialization.
2. Add asset and processing-job schema/migrations to PostGIS.
3. Implement upload initiation, streaming/presigned upload strategy, SHA-256, metadata capture and download authorization.
4. Add retention, deletion, backup and storage-pressure policy. Do not include large data binaries in Git.

**Exit:** a sample asset survives service restart; hash and metadata match; unauthorised object access is denied.

**Progress (19 December 2026):**

- Added an internal-only MinIO service and persistent volume to Compose; the console is loopback-bound, the S3 API is not host-published, and API startup initializes a private bucket.
- Added additive PostGIS migration `0001_asset_storage.sql` for assets, processing jobs, and job-to-asset links. The sample loader's destructive reset leaves these tables intact.
- Added chunked SHA-256/MinIO source upload, generated object keys, file-size/type checks, metadata capture, one-time hashed access capabilities, API-proxied download, and capability-protected deletion.
- Terrain mesh and compare requests now persist original GeoTIFFs after successful geospatial validation and record synchronous job outcomes; RabbitMQ/async processing remain Phase 3.
- Added `.env.example`, private-storage setup and capability usage docs, a manual expired-object sweep command, and six storage utility tests. Local Python test suite passes (16 tests), API imports/routes load, the frontend production build passes, and Compose YAML parses.
- Docker/Compose is not installed in this sandbox, so container startup, MinIO readiness, persistence across restart, and live object authorization still need runtime verification.

**Exit confirmation:** The user confirmed Phase 2 is complete in their Compose environment. The remaining retention, backup/restore scheduling and production identity/security policies are operational hardening items tracked in Phase 8; development credentials remain placeholders and user authentication/role-based access are outside this POC capability-token layer.

### Phase 3 — Add RabbitMQ workers and status UI

1. Add RabbitMQ service, credentials, durable queues, retry/dead-letter setup and health checks.
2. Create a versioned job envelope and idempotent worker wrapper.
3. Implement validation worker and a no-op demo worker to prove queue → status → UI progress.
4. Add structured logs, retry count, cancellation/timeout handling and useful failure states.

**Progress:**

- Added RabbitMQ 4 with a persistent Compose volume, health check, loopback-only management console, and environment-configurable development credentials.
- Added versioned JSON envelopes, durable main/retry/dead-letter queues, publisher confirms, and a 5-second retry path.
- Added a separate Python worker with atomic queued-job claims, progress/heartbeat updates, retry counters, and duplicate-delivery guards. `POST /jobs/demo` queues a harmless no-op job; the terrain inspector has queue and simulated-retry controls that poll the capability-protected status endpoint.
- Terrain mesh and pair-comparison requests now store source rasters in MinIO, queue only job/source references, and return job capabilities. The worker retrieves private source objects, builds a single DEM mesh or runs aligned DEM comparison, and saves the derived JSON result in MinIO; the UI polls progress then fetches results through a capability-protected endpoint. Results use deterministic per-job object keys to avoid duplicate derived objects on retries.
- Added the job-result metadata migration and extended the queue job registry for terrain comparisons. The no-data footprint correction remains included: single surfaces use their own masks while change uses the shared valid overlap.
- Validation: 22 API tests pass, frontend production build passes, async API routes import, Compose YAML parses with worker MinIO credentials present, and `git diff --check` passes.
- The user supplied live Compose logs and a screenshot verifying an actual queued comparison: `/terrain/analyze` returned 202, the capability-protected job endpoint progressed to complete, the worker logged “Terrain comparison completed,” and `/jobs/{id}/result` returned 200 with a ~3.1 MB grid payload. This verifies upload → RabbitMQ → worker → MinIO result retrieval in their environment. The Nginx temporary-file buffering warning is expected for a multipart upload and did not prevent processing.
- Added a harmless permanent-failure option to the demo worker, a Terrain Analysis **Test dead letter** control, and unit coverage for duplicate-delivery acknowledgement and final-attempt dead-letter routing. Worker claims now reclaim jobs with stale 60-second heartbeats, refresh heartbeats every 10 seconds during long tasks, and defer fresh in-flight redeliveries rather than acknowledging away the only recoverable copy. Retry/dead-letter publish failures return the original delivery to the queue with a short backoff.
- Extended the real queue path to single-DEM mesh generation as well as two-surface comparison; both run in the worker and return private MinIO results after capability-protected polling. Local verification: 35 API tests and frontend production build pass; async route imports, Compose YAML parsing, and `git diff --check` pass.
- User-provided Compose logs now verify permanent demo failure reaches its terminal failed state after worker attempts, and single DEM mesh follows 202 enqueue → worker completion → 200 result retrieval (~2.19 MB). RabbitMQ accepted/authenticated the publish. Nginx request/response temporary-file buffering warnings occurred for multi-megabyte bodies but did not fail either flow.
- Added capability-protected manual retry for terminal failed jobs, with atomic state reset, queue republish, and a **Retry failed job** UI action. A retried terrain task restores its result view on completion; a demo job reruns with the same simulation parameters. Local route tests cover queued retry, non-failed conflict, and broker-outage response.
- Added worker heartbeat persistence and a status API/UI indicator for worker processes and active jobs. The status now distinguishes a live process from an active RabbitMQ consumer and becomes offline for either stale heartbeats or broker disconnects, giving clearer outage messaging.
- Added capability-protected cancellation and cooperative execution deadlines: queued jobs cancel immediately; active workers honor cancellation/timeout at safe boundaries before/after raster processing and suppress derived-result publication. Cancellation state and per-attempt deadlines are persisted and surfaced in job status.
- Added a slow-demo cancellation control so Compose testing can reliably exercise an active cancellation. Added `docs/phase3-verification.md` with one end-to-end checklist for retry/dead-letter, cancellation, both terrain paths, API/worker restart, duplicate delivery, and broker outages.

- The user supplied Compose logs confirming live broker authentication, `/jobs/demo` accepted, a normal job completed, and the simulated first-attempt failure was retried and completed on the next attempt. This verifies basic queue → worker → status UI flow and transient retry in the user's Compose environment.

**Phase 3 completion:** The user confirmed that all Compose verification checks are working, including queued terrain mesh/compare, retry and dead-letter paths, cancellation, worker/API recovery, duplicate-delivery handling, and RabbitMQ outage reporting. `docs/phase3-verification.md` records the repeatable test procedure.

**Exit acceptance confirmed by user:** queued jobs survive API restart, failures are visible/retryable, cancellation and execution deadlines are reported, workers/broker outages are visible, and duplicate deliveries do not create duplicate derived assets.

### Phase 4 — DEM auto-reprojection and mesh-only vertical slice

1. Implement TIFF metadata preflight and automatic local projected CRS selection.
2. Align before/after inputs to one shared grid and compute valid overlap; return explicit quality report.
3. Generate single and paired georeferenced meshes; add known cut/fill mesh fixtures and triangle-based integration.
4. Persist originals and outputs in MinIO; write provenance and metrics to PostGIS/object manifest.
5. Maintain the CesiumJS viewer and georeferenced mesh layer introduced during Phase 1; add configurable production terrain/imagery providers only after provider terms, credentials and availability are verified. Keep the Cesium globe/basemap and uploaded analysis mesh separate.
6. Gate quantitative volume display on CRS/grid/NoData/vertical-reference quality. Keep unknown-datum global DSM comparisons visual/preliminary.

**Implementation status:** automatic local UTM preparation, shared-grid overlap, single/paired georeferenced mesh-ready grids, vertical-reference quality gates, source/grid/NoData provenance, quality/metrics persistence (private result JSON plus PostGIS `processing_jobs.result_summary` JSONB), and the Cesium mesh/quality UI are implemented. Terrain Studio also provides after-surface slope coloring and a fixed-light hillshade visualization derived from the aligned preview grid; slope is explicitly approximate when vertical units are unverified, while hillshade is display-only. Surface visualization choices and the candidate-region finder live in separate map-toolbar cards rather than expanding the left analysis panel; point inspection and profile retain their own toolbar-triggered interaction cards. Missing vertical units/datum or mismatched vertical datums keep volume interpretation explicitly preliminary; explicitly non-metre elevation units are rejected instead of being mislabelled as metres. Synthetic cut/fill, NoData, CRS, grid and vertical-reference fixtures are covered by API tests. The paired comparison response also includes an 8-connected cut/fill region finder on the compact preview grid, reporting approximate footprint, threshold-adjusted volume, mean/maximum excess depth and a georeferenced center. The UI lets analysts filter by minimum area/depth and fly to candidate centers. Grid-bin aggregation can merge nearby features; the finder is a screening aid, not surveyed boundaries or verified extraction evidence. Its volume assumes compatible metre elevations and co-registration and remains preliminary regardless of apparent map precision.

**Local data acceptance:** `docs/phase4-tiff-review.md` records successful processing of all **33/33 TIFFs** and alignment/mesh-grid generation for **22/22 adjacent-period pairs**. Their source TIFFs have no reported vertical units or datum metadata, so their volume results remain preliminary. This batch validates server-side processing, not actual browser rendering. `docs/phase4-verification.md` provides the consolidated Compose/browser pass; Docker was unavailable in the sandbox, so deployed MinIO/PostGIS persistence and browser/WebGL rendering still need the user's live check.

**Exit:** local server-side ingestion/preparation for 33 TIFFs, 22 adjacent pairs, single DEM non-change behavior, known synthetic volume tests, and preliminary-volume gating are verified. Final deployed storage/browser rendering check remains pending the consolidated live run.

### Phase 5 — RGB change detection

1. Inventory available Sentinel-2/orthomosaic sources in the sample pack and validate licences/metadata.
2. Add optical preprocessing, cloud/shadow masks, radiometric consistency, common-grid alignment and metadata manifest.
3. Implement a baseline change mask first, then connect a validated segmentation model behind a worker interface.
4. Render before/after swipe and change mask in Cesium; support candidate review/edit and confidence/source provenance.
5. Evaluate by AOI/date split and report precision/recall/false positives only from labelled test data.

**Exit:** a known positive and negative RGB fixture produces predictable results; outputs are georeferenced and distinguish model confidence from legal status.

### Phase 6 — SAR change detection

1. Confirm Sentinel-1 product type and available source scenes. Start with GRD; defer SLC.
2. Implement a reproducible orbit/noise/calibration/terrain-correction/co-registration profile and document polarization/orbit choices.
3. Add backscatter change baseline, water/edge masks and scene-quality metadata.
4. Display SAR result as a distinct layer and explain what backscatter change can/cannot imply.
5. Compare outputs against known/synthetic fixtures and officer-reviewed labels; do not advertise SRS accuracy targets without validation.

**Exit:** same-geometry scene pair is processed repeatably; mismatched polarization/pass/coverage warns or rejects; water/edge masks are visible.

### Phase 7 — Permit checks, agents and case evidence

1. Connect existing sample permits/e-TPs read-only; record data freshness and simulated status.
2. Implement deterministic spatial overlap, validity-date and quantity reconciliation with rule references.
3. Add agent orchestration only after tool contracts and deterministic outputs exist. Require citations/source IDs and strict schemas.
4. Add review history, evidence manifest, source hashes, calculations and model/tool versioning.
5. Generate editable Marathi/English summaries from approved facts; no autonomous issue/penalty action.

**Exit:** test cases for compliant, outside-boundary, expired-permit and quantity-mismatch scenarios are traceable to source records; an officer must approve before finalization.

### Phase 8 — Hardening and pilot readiness

1. Role-based access, audit log, secrets management, TLS, storage backup/restore and security review.
2. Performance/load tests for large uploads, scene processing, Cesium mesh size and 2,000 km² viewing target from the SRS.
3. Browser E2E testing for workflow, repeated case changes, camera, timeline, mobile layout and recovery from WebGL context loss/provider failure.
4. Validate data rights, India hosting/residency, evidence retention, Section 63 electronic-record certificate needs and current state-specific legal rules with the competent authority.
5. Train officers; document operating procedures, known limitations and incident/retry support.

**Exit:** all must-have SRS requirements included in the pilot scope have test evidence, no unlabelled synthetic claims, backups restore, and legal/security sign-off is obtained before operational use.

## 11. Test and acceptance matrix

| Area | Minimum acceptance check |
|---|---|
| Loaded operations sample | 11 AOIs and current sample counts load; simulated tags are visible; selecting an alert opens the right AOI/case. |
| Basemap | Cesium terrain and imagery appear with attribution; camera fits selected AOI; provider failure has a visible fallback. |
| DEM ingest | All 33 repository TIFFs pass metadata inspection and auto-reprojection or receive a specific actionable rejection; originals are unchanged. |
| Mesh | Single DEM displays only a surface; paired DEMs display before/after/difference mesh with correct geolocation and NoData holes. |
| Volume | Synthetic known-cut/fill fixture matches expected value and threshold; unknown vertical datum warns and prevents unsupported certainty. |
| RGB | Co-registered before/after fixture detects a known changed polygon and a no-change fixture stays below threshold. |
| SAR | Calibrated matched pair produces a repeatable backscatter layer; mismatched acquisition geometry and water artefacts are surfaced. |
| Storage | SHA-256, metadata and object key persist; private access controls work; restart does not lose data. |
| Queue/workers | Restart, retry, duplicate message and dead-letter tests preserve one result per job. |
| Agents | Tool outputs are sourced; agent cannot modify permits, issue notices or bypass officer approval. |
| UI | No stale demo values after upload; clear progress/errors; English/Marathi, keyboard use and responsive view work. |
| Cesium stability | Repeated layer/date/case changes do not leak primitives or blank the viewer; context/provider failure has recovery messaging. |
| Evidence | Export has source hashes, processing lineage, units, uncertainty/quality, reviewer and timestamps. |

## 12. SRS traceability and honest success measures

- **Watch:** Sentinel ingestion/monitoring and time windows (FR-01–03). These require verified source access and scheduled jobs.
- **Look closer:** ranked hotspots and higher-resolution source selection (FR-04–05). Commercial imagery ordering is out of initial MVP unless contracted.
- **Measure:** terrain comparison and uncertainty/threshold display (FR-06–07; model M5). The SRS target of ±10% applies only after comparison with independent survey ground truth.
- **Check:** permit boundary, date and quantity checks (FR-09–12). Use read-only authoritative data or clearly labelled synthetic test records.
- **Act/report:** traceable alert, evidence, notice approval and reports (FR-13–19). Keep notice editable and officer-approved.
- **Digital twin:** combined terrain, imagery, boundaries, alert layers and time control (DT-01–03); refill/what-if features (DT-04–05) are later research features.

Do not claim the SRS's M1/M2/M3/M4/M5 thresholds have been met until evaluated on held-out AOIs with independent labels/checkpoints. Publish sample size, geography, dates, sensor, uncertainty and false-positive limitations with each pilot KPI.

## 13. Risks and mitigations

- **Coarse 30 m DEMs used as mine-survey proof:** restrict to workflow demonstration/context; require high-resolution validated surfaces for operational volume.
- **Unknown vertical datum/units:** warn, store unknown explicitly and suppress authoritative volume claims until verified.
- **Natural river change, water level, vegetation and monsoon:** masks, comparable dates, SAR/RGB corroboration and field review.
- **Blank/missing basemap:** provider health check, attribution/configuration, visible fallback and cache/network diagnostics.
- **False positives/model drift:** AOI-separated validation, officer feedback, version logging and periodic re-evaluation.
- **Agent hallucination or unauthorized actions:** tool allowlist, schema/provenance validation, deterministic rules, human approval.
- **MinIO/RabbitMQ loss or exposure:** private networking, credentials/secrets, backups, durable queues, monitoring and restore drills.
- **Slow Docker/PyPI downloads:** retain the current longer pip read timeout; use a reliable build network/CI cache and verify image builds as a release gate.
- **Data rights/residency:** verify image/provider licences, government-cloud/India residency requirements and retention policy before operational data use.

## 14. Initial MVP recommendation

Deliver a narrow, testable vertical slice first:

**Loaded alert → AOI/case → upload a DEM pair → automatic reprojection/alignment → Cesium 3D basemap + before/after/difference meshes → quality-qualified metrics → sample permit/e-TP check → reviewed evidence summary.**

Then add RGB and SAR processing as separate queued workflows. This proves the complete officer journey without pretending the repository's global DSMs are high-resolution legal measurements or that AI inference is already live.
