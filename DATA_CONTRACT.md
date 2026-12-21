# KhanijDrishti data contract (v1.0, CP0)

**Author:** Jensen-vdia Energies · **Owner:** Senior Developer · **Agreed:** Day 1, 11:00

This is the one agreement that lets the three of us work in parallel. The AI Engineer writes files, the backend loads them, and the web app reads only the API. If you need to change a field, tell the Senior Developer first.

## 1. Where files go

The AI Engineer writes every output into `14_app_data/` on the share (`Z:\Data for hackathon\14_app_data`):

```
14_app_data/
  alerts/       <anything>.geojson     alert points (section 2)
  detections/   <anything>.geojson     machine / boat points (section 3)
  rasters/<aoi_id>/<name>.png          map overlay image (section 4)
  rasters/<aoi_id>/<name>.bounds.json  where that PNG sits on the map
  rasters/<aoi_id>/<name>.tif          optional COG source (not served)
  metrics/      <model>.csv            accuracy figures (section 5)
```

Then run `scripts/sync_data` and `scripts/reset_demo`. AI files **override** the synthetic ones:
- an AI alert with the same `alert_id` replaces the synthetic alert; new ids are added;
- AI detections for an AOI replace the synthetic detections for that AOI.

All coordinates are **EPSG:4326** (lon, lat). Dates are `YYYY-MM-DD`, times `YYYY-MM-DDTHH:MM` in IST.

## 2. Alerts (GeoJSON, Point)

Same fields as `11_synthetic_records/alerts_verified.geojson`.

| Field | Type | Required | Meaning |
|---|---|---|---|
| `alert_id` | text | yes | `ALRT-0001` style, unique |
| `permit_id` | text | yes* | nearest / overlapping permit (`null` if none) |
| `aoi` | text | yes | one of the 11 AOI ids |
| `district`, `state` | text | yes | |
| `mineral` | text | yes | `sand`, `coal`, `iron ore` … |
| `measured_volume_m3` | number | yes | volume removed (M5) |
| `measured_unc_m3_1sigma` | number | yes | 1-sigma uncertainty |
| `declared_etp_volume_m3` | number | yes | sum of e-TP volume for the permit and period |
| `excess_volume_m3` | number | yes | measured minus declared (never negative) |
| `excess_brass` | number | no | excess in brass (1 brass = 2.83 m³) |
| `penalty_estimate_inr` | number | no | filled by the rules engine if missing |
| `night_detections` | int | yes | detections 18:00–06:00 |
| `monsoon_detections` | int | yes | detections 10 Jun–30 Sep |
| `outside_permit_detections` | int | yes | detections outside the permit polygon |
| `activity_detected` | date | yes | first date activity seen |
| `notice_issued` | date | no | set by the app |
| `status` | text | yes | `under review` · `verified - field inspection pending` · `verified - notice issued` |

## 3. Detections (GeoJSON, Point)

Same fields as `11_synthetic_records/object_detections_sar_pan.geojson`.

| Field | Type | Meaning |
|---|---|---|
| `permit_id` | text / null | permit the point falls in or near |
| `aoi` | text | AOI id |
| `cls` | text | `jcb_backhoe`, `excavator`, `dump_truck`, `tipper`, `suction_dredger`, `boat` … |
| `confidence` | 0–1 | model score |
| `sensor` | text | e.g. `Sentinel-1 IW`, `PAN 0.5 m (simulated)` |
| `acq_time` | datetime | acquisition time |
| `night`, `monsoon`, `inside_permit` | bool | flags as in section 2 |

## 4. Raster overlays (PNG + bounds.json)

A PNG must be the **bare image** (no title, axes or colour bar), north-up, so it can be draped on the map. Transparent pixels for "no data". Charts and figures for side panels go in `metrics/` or stay in `09_derived_products/`.

`<name>.bounds.json`:
```json
{
  "aoi": "MH_Wainganga_Bhandara_sand",
  "kind": "m3_riverbed_score",
  "title": "Riverbed sand disturbance (M3)",
  "date": "2025-12-13",
  "bounds": [79.59, 21.11, 79.71, 21.23],
  "crs": "EPSG:4326",
  "simulated": false,
  "legend": {"min": 0, "max": 1, "unit": "score", "colormap": "inferno"}
}
```
`bounds` = `[min_lon, min_lat, max_lon, max_lat]`. Reproject to EPSG:4326 before writing the PNG (`rasterio.warp`), or the overlay will be shifted.

Kinds to use: `m1_mine_probability`, `m2_change`, `m3_riverbed_score`, `m5_ddsm`.

> Note: the existing figures in `09_derived_products/*.png` have titles and colour bars, so the API lists them as `overlay: false` (side-panel only). The Sentinel quicklooks are bare images and are used as map overlays with the AOI box as approximate bounds.

## 5. Metrics (CSV)

One file per model, `metrics/<model>.csv`, columns: `model, aoi, metric, value, n, notes`. Example row: `M1, MH_Tapi_Jalgaon_sand, F1, 0.81, 1240, leave-one-AOI-out`.

## 6. What the API serves (for the Developer)

Base URL `http://localhost:8000` (or `/api` through the web container). Full docs at `/docs`.

| Endpoint | Returns |
|---|---|
| `GET /health` | counts and PostGIS version |
| `GET /aois` | AOI polygons (11 data-pack AOIs + Gadchiroli and Nagpur demo AOIs) with `alert_count`, `penalty_inr` |
| `GET /alerts?aoi=&district=&state=&status=&mineral=&outside_permit=true` | alert points, highest penalty first |
| `GET /alerts/{alert_id}` | alert + permit polygon + e-TP summary + monthly trips + detections + evidence pack + notice files |
| `GET /permits?aoi=&district=&mineral=` | permit polygons |
| `GET /permits/{permit_id}` | permit + e-TP summary + monthly trips + alert ids |
| `GET /leases?aoi=&district=&mineral=&scenario=&active_on=YYYY-MM-DD` | SIMULATED major-mineral lease polygons (section 8) |
| `GET /leases/{lease_id}` | one lease + its audit buffer ring (`audit_buffer_m` outside the boundary) |
| `POST /change/detect` (multipart: `before`, `after` GeoTIFF, `aoi_id`, optional dates and thresholds) | 202 + `job_id`, `job_access_token`; result via `GET /jobs/{id}/result` (section 9) |
| `GET /lease-audit?aoi=&district=&job_id=&buffer_m=&min_outside_m2=10000&min_candidate_m2=5000` | leases ranked by change outside their boundary (section 10) |
| `GET /detections?aoi=&permit_id=&cls=&night=&inside_permit=` | detection points |
| `GET /etp?permit_id=&district=&flag=night\|over_permit\|rapid_repeat` | e-TP rows |
| `GET /layers?aoi=&kind=&overlay=true` | image list with `url`, `bounds`, `acq_date` |
| `GET /kpis?district=` | dashboard tiles |
| `GET /triggers/summary` | MSS triggers by state |
| `GET /files/<path>` | the image files themselves |
| `POST /terrain/mesh` | one projected GeoTIFF DEM → compact height grid for Three.js mesh rendering |
| `POST /terrain/analyze` | aligned before/after GeoTIFF DEMs → change grid, potential cut/fill, area and threshold metadata |

Every record carries `simulated: true/false`. The UI must show a **Simulated** tag wherever it is true.

Terrain endpoints accept single-band GeoTIFF elevation rasters only (100 MB maximum per upload, 4 million cells maximum). Before/after rasters must use the same projected metre CRS, dimensions and aligned grid. They return at most a 160 × 160 averaged preview grid, including `grid.coordinates` as WGS84 `[longitude, latitude]` sample positions for the MapLibre/Three.js surface; full-resolution rasters are used for the preliminary cut/fill and changed-area calculations. No LAS/LAZ upload, conversion or visualization is supported. These calculations do not estimate survey uncertainty and are not legal findings.

## 7. Coming on Day 2 (Senior Developer)

`POST /cases` (case file with SHA-256 evidence chain), rules results, penalty from `penalty_assumptions.json`; Day 3 `POST /cases/{id}/notice` and approve. Field lists will be added here before they are built.

## 8. Major-mineral leases (SIMULATED, Phase 5)

Generated in code by `api/app/leases.py` and loaded with the rest of the seed data (`python -m app.load`). Export them for QGIS or the AI Engineer with `python -m app.leases leases.geojson`. They are kept apart from `permits` so the planted cases stay known.

| Field | Meaning |
|---|---|
| `lease_id` | e.g. `MH-CHD-ML-101` (CHD Chandrapur, GAD Gadchiroli, NGP Nagpur) |
| `aoi_id`, `state`, `district` | owning AOI |
| `mineral`, `mineral_class` | `coal`, `limestone`, `iron ore`, `manganese ore`; class `major` |
| `lease_type`, `lessee` | `mining lease`; lessee names start with "Simulated" |
| `valid_from`, `valid_to` | lease validity (dates) |
| `area_ha` | computed in PostGIS from the geometry |
| `audit_buffer_m` | width of the outside-boundary ring used by the lease audit (default 500 m) |
| `planted_scenario` | expected outcome: `compliant`, `outside_boundary`, `expired`, `under_declared`, `transit_fraud`, `over_quota` |
| `simulated` | always `true` |
| geometry | MultiPolygon, EPSG:4326 |

Chandrapur boundaries are drawn around real Sentinel-2 change from the 2024-01-08 → 2025-12-28 run so the audit shows each planted case (101 outside, 102 inside only, 103 inside after expiry); Gadchiroli and Nagpur boundaries sit near the AOI centre. None is a real lease boundary. The Gadchiroli (`MH_Surjagarh_Gadchiroli_iron`) and Nagpur (`MH_Nagpur_manganese`) AOI centres are approximate; check them against imagery when their Sentinel-2 scenes are downloaded. Phase 6 adds quota, bulk density and royalty rate.

## 9. Change detection job (`change.detect/1`, Phase 5)

The contract between whatever detects change (today the dBSI/dNDVI baseline in `api/app/change.py`, later a trained M1/M2 model) and the API, lease audit and UI. A new detector must return this shape; the worker checks it with `validate_change_result` before storing it.

**Request.** `POST /change/detect`, multipart form:

| Field | Required | Default | Meaning |
|---|---|---|---|
| `before`, `after` | yes | | Sentinel-2 L2A GeoTIFFs of the same AOI, projected metre CRS (UTM). Bands named `B02,B04,B08,B11,SCL` in the band descriptions, or the data-pack order `B02,B03,B04,B08,B8A,B11,B12,SCL`. Max 100 MB, 25 M pixels each. |
| `aoi_id` | yes | | One of `GET /aois` |
| `before_date`, `after_date` | no | | `YYYY-MM-DD`; after must be later |
| `dbsi_min` | no | 0.1 | changed if dBSI is above this |
| `dndvi_max` | no | -0.15 | and dNDVI is below this |
| `min_valid_fraction` | no | 0.6 | reject a scene with fewer clear SCL pixels (classes 2, 4, 5, 6, 7, 11) |
| `min_area_m2` | no | 2000 | drop smaller polygons |
| `reflectance_offset` | no | 0 | use -1000 for L2A processing baseline 04.00+ scenes |

Both scenes are stored in MinIO with SHA-256 before the job is queued. The RabbitMQ envelope carries only `job_id` and `job_type = change.detect`. Job status follows the usual flow: `queued → validating → processing → complete`, or `rejected` with `error_code = invalid_scene_pair` (for example too cloudy or wrong bands), or `failed` after retries.

**Result** (`GET /jobs/{id}/result` with `X-Job-Token`):

| Key | Content |
|---|---|
| `contract_version` | `change.detect/1` |
| `job_type`, `aoi_id` | `change.detect`, the AOI |
| `method` | `name` (`s2_dbsi_dndvi`), `version`, `parameters` actually used, `valid_scl_classes` |
| `sources` | `[before, after]`: `role`, `filename`, `acquired`, `sha256`, `asset_id`, `crs`, size, `resolution_m`, `valid_fraction` |
| `grid` | analysis grid (the before scene): `crs`, `resolution_m`, `width`, `height`, `bounds_wgs84` |
| `summary` | `valid_overlap_fraction`, `changed_pixels`, `changed_area_m2`, `candidate_count`, `candidate_area_m2` |
| `candidates` | GeoJSON FeatureCollection of Polygons (EPSG:4326), largest first |
| `artifacts` | stored output files, see below |
| `warnings`, `disclaimer` | resampling, truncation, reflectance-offset notes; "not a finding" text for the UI |

**Artifacts.** The worker stores three files per job privately in MinIO (`derived/<job_id>/…`), each as an asset with SHA-256, linked to the job as role `output:<name>`:

| Name | File | Content |
|---|---|---|
| `change_mask` | `change_mask.tif` | uint8 on the analysis grid: 1 changed, 0 unchanged, 255 masked (cloud, shadow, no data) |
| `change_indices` | `change_indices.tif` | float32 bands `dBSI`, `dNDVI` (NaN where masked) |
| `change_overlay` | `change_overlay.png` | RGBA in EPSG:4326, changed pixels red; drape on the map at `bounds_wgs84` |

Each entry has `asset_id`, `filename`, `media_type`, `size_bytes`, `sha256`, `url` (`/assets/{asset_id}/content`) and its metadata (`crs`, and `bounds_wgs84` for the overlay). Download with the **job token** as `X-Asset-Token`. The asset metadata also records lineage: job id, AOI, method and version, contract version and the SHA-256 of both source scenes. Re-running a job replaces its outputs.

Candidate properties: `candidate_id` (`C0001`…), `area_m2`, `pixel_count`, `mean_dbsi`, `mean_dndvi`, `change_score` (0 to 1, ranks candidates within one job only), `confidence` (null for the baseline, 0 to 1 only from a calibrated model), `lease_id` and `inside_lease` (filled by the lease audit, null here), `review_status` (`needs_review`, `accepted`, `rejected`, `edited`), `simulated`.

## 10. Lease boundary audit (`GET /lease-audit`, Phase 5, flow F2)

When a `change.detect` job completes, the worker also saves the run (`change_runs`) and its candidates (`change_candidates`) in PostGIS. The audit then takes, for each lease, the **latest** completed run of its AOI (or the run named by `job_id`) and measures candidate area:

- **inside** the lease polygon: expected mining activity, feeds L2 reconciliation;
- in the **outside ring**, `buffer_m` wide around the boundary (default: the lease's `audit_buffer_m`, 500 m): a boundary-violation candidate.

Candidates an officer has marked `rejected`, and candidates smaller than `min_candidate_m2` (default 5,000 m², which drops field and crop noise from the baseline), are left out. Leases are ranked by outside area, then inside area.

Each lease row has: `rank`, lease fields (`lease_id`, `aoi_id`, `district`, `mineral`, `lessee`, `valid_from`, `valid_to`, `planted_scenario`, `simulated`, `lease_area_ha`), `buffer_m`, the run used (`job_id`, `before_date`, `after_date`, `method`, `method_version`), `inside_change_m2`, `outside_change_m2`, `candidates` (each with `candidate_id`, `inside_m2`, `outside_m2`, `change_score`, `review_status`, `centroid`) and `flags`:

| Flag | Meaning |
|---|---|
| `outside_boundary_candidate` | outside-ring change ≥ `min_outside_m2` (default 10,000 m² = 1 ha) |
| `inside_lease_activity` | some change inside the lease |
| `activity_after_lease_expiry` | inside change and the after scene is later than `valid_to` |
| `no_change` | a run exists but nothing above the thresholds |
| `no_satellite_pass` | no completed change run for this lease's AOI yet |

The response also lists the `runs` used, `lease_count`, `flagged_count` and a `disclaimer`. Flags are review prompts, not findings.
