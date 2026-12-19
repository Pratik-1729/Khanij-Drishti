"""KhanijDrishti API (Jensen-vdia Energies hackathon POC). No login for the POC.

Interactive docs: http://localhost:8000/docs
"""
import json
from contextlib import asynccontextmanager
from typing import Optional

from fastapi import FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool

from .config import DATA_DIR, SYNTH_DIR
from .db import feature_collection, one, pool, rows
from .terrain import TerrainInputError, analyze_dem_pair, build_dem_surface


@asynccontextmanager
async def lifespan(_app):
    pool.open(wait=True, timeout=30)
    yield
    pool.close()


app = FastAPI(title="KhanijDrishti API", version="0.1.0", lifespan=lifespan,
              description="Mining and sand enforcement POC by Jensen-vdia Energies. "
                          "Records flagged simulated=true are SYNTHETIC.")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

# Images (quicklooks, figures, AI rasters) are served straight from the data folder.
if DATA_DIR.is_dir():
    app.mount("/files", StaticFiles(directory=DATA_DIR), name="files")


def _where(filters: dict):
    """Turn {column: value} into an SQL WHERE with params; None values are skipped."""
    parts, params = [], []
    for col, val in filters.items():
        if val is None:
            continue
        if col.endswith("__ilike"):
            parts.append(f"{col[:-7]} ILIKE %s")
            params.append(f"%{val}%")
        elif col.endswith("__gt0"):
            parts.append(f"({col[:-5]} > 0) = %s")
            params.append(val)
        else:
            parts.append(f"{col} = %s")
            params.append(val)
    return (" AND ".join(parts) or "TRUE"), params


@app.post("/terrain/mesh", summary="Convert one DEM GeoTIFF into a Three.js-ready terrain grid")
async def terrain_mesh(dem: UploadFile = File(..., description="Single elevation GeoTIFF")):
    """Create a downsampled surface grid from one DEM; no change or volume is inferred."""
    max_bytes = 100 * 1024 * 1024
    dem_bytes = await dem.read(max_bytes + 1)
    if len(dem_bytes) > max_bytes:
        raise HTTPException(413, "DEM upload must be 100 MB or smaller.")
    if dem.filename and not dem.filename.lower().endswith((".tif", ".tiff")):
        raise HTTPException(415, "Upload a GeoTIFF DEM (.tif or .tiff). Point-cloud files are not supported.")
    try:
        return await run_in_threadpool(build_dem_surface, dem_bytes)
    except TerrainInputError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.post("/terrain/analyze", summary="Compare two aligned DEM GeoTIFFs for Three.js terrain review")
async def terrain_analyze(
    before: UploadFile = File(..., description="Before-survey elevation GeoTIFF"),
    after: UploadFile = File(..., description="After-survey elevation GeoTIFF"),
    min_change_m: float = Form(0.1, ge=0, le=10),
):
    """Return a compact mesh grid and preliminary cut/fill metrics.

    This endpoint accepts DEM/DSM GeoTIFFs only. LAS/LAZ point clouds are not
    accepted or processed by this application.
    """
    max_bytes = 100 * 1024 * 1024
    before_bytes = await before.read(max_bytes + 1)
    after_bytes = await after.read(max_bytes + 1)
    if len(before_bytes) > max_bytes or len(after_bytes) > max_bytes:
        raise HTTPException(413, "Each DEM upload must be 100 MB or smaller.")
    for upload in (before, after):
        if upload.filename and not upload.filename.lower().endswith((".tif", ".tiff")):
            raise HTTPException(415, "Upload GeoTIFF DEM files (.tif or .tiff). Point-cloud files are not supported.")
    try:
        return await run_in_threadpool(analyze_dem_pair, before_bytes, after_bytes, min_change_m)
    except TerrainInputError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.get("/health")
def health():
    r = one("SELECT (SELECT count(*) FROM alerts) AS alerts, (SELECT count(*) FROM permits) AS permits, "
            "(SELECT count(*) FROM layers) AS layers, postgis_version() AS postgis")
    return {"status": "ok", **r}


@app.get("/aois", summary="The 11 AOIs as polygons, with alert counts")
def aois():
    return feature_collection("""
        SELECT a.*, count(al.alert_id)::int AS alert_count,
               coalesce(sum(al.penalty_estimate_inr),0) AS penalty_inr
        FROM aois a LEFT JOIN alerts al ON al.aoi_id = a.aoi_id
        GROUP BY a.aoi_id""", order="ORDER BY aoi_id")


@app.get("/alerts", summary="Alert queue as GeoJSON points, highest penalty first")
def alerts(aoi: Optional[str] = None, district: Optional[str] = None, state: Optional[str] = None,
           status: Optional[str] = Query(None, description="substring, e.g. 'notice issued'"),
           mineral: Optional[str] = None,
           outside_permit: Optional[bool] = Query(None, description="true = at least one detection outside the permit"),
           limit: int = Query(500, le=5000)):
    where, params = _where({"aoi_id": aoi, "district": district, "state": state, "status__ilike": status,
                            "mineral": mineral, "outside_permit_detections__gt0": outside_permit})
    return feature_collection("SELECT * FROM alerts", where, params,
                              "ORDER BY penalty_estimate_inr DESC NULLS LAST", limit)


@app.get("/alerts/{alert_id}", summary="One alert with its permit, e-TP totals, monthly trips, evidence and notices")
def alert_detail(alert_id: str):
    fc = feature_collection("SELECT * FROM alerts", "alert_id = %s", [alert_id])
    if not fc["features"]:
        raise HTTPException(404, f"alert {alert_id} not found")
    feat = fc["features"][0]
    permit_id = feat["properties"]["permit_id"]
    permit = feature_collection("SELECT * FROM permits", "permit_id = %s", [permit_id])["features"]
    evidence_path = SYNTH_DIR / f"evidence_pack_{alert_id}.json"
    notices = sorted(p.name for p in (SYNTH_DIR / "notices").glob(f"{alert_id}_notice_*")) \
        if (SYNTH_DIR / "notices").is_dir() else []
    return {
        "alert": feat,
        "permit": permit[0] if permit else None,
        "etp_summary": _etp_summary(permit_id),
        "monthly": rows("SELECT month, trips, brass, night_trips, rapid_repeats FROM block_monthly "
                        "WHERE permit_id = %s ORDER BY month", (permit_id,)),
        "detections": feature_collection("SELECT * FROM detections", "permit_id = %s", [permit_id],
                                         "ORDER BY acq_time"),
        "evidence_pack": json.loads(evidence_path.read_text(encoding="utf-8")) if evidence_path.exists() else None,
        "notices": [{"file": n, "url": f"/files/11_synthetic_records/notices/{n}"} for n in notices],
    }


def _etp_summary(permit_id):
    return one("""
        SELECT count(*)::int AS passes, coalesce(sum(qty_brass),0) AS total_brass,
               count(*) FILTER (WHERE flag_night)::int AS night_passes,
               count(*) FILTER (WHERE flag_over_permit)::int AS over_permit_passes,
               count(*) FILTER (WHERE flag_rapid_repeat)::int AS rapid_repeat_passes,
               min(issue_ts) AS first_pass, max(issue_ts) AS last_pass
        FROM etp WHERE permit_id = %s""", (permit_id,))


@app.get("/permits", summary="Permit / lease polygons (SIMULATED)")
def permits(aoi: Optional[str] = None, district: Optional[str] = None, mineral: Optional[str] = None):
    where, params = _where({"aoi_id": aoi, "district": district, "mineral": mineral})
    return feature_collection("SELECT * FROM permits", where, params, "ORDER BY permit_id")


@app.get("/permits/{permit_id:path}", summary="One permit with e-TP summary and monthly trips")
def permit_detail(permit_id: str):
    fc = feature_collection("SELECT * FROM permits", "permit_id = %s", [permit_id])
    if not fc["features"]:
        raise HTTPException(404, f"permit {permit_id} not found")
    return {
        "permit": fc["features"][0],
        "etp_summary": _etp_summary(permit_id),
        "monthly": rows("SELECT month, trips, brass, night_trips, rapid_repeats FROM block_monthly "
                        "WHERE permit_id = %s ORDER BY month", (permit_id,)),
        "alerts": [r["alert_id"] for r in rows("SELECT alert_id FROM alerts WHERE permit_id=%s", (permit_id,))],
    }


@app.get("/detections", summary="Machine / boat detections as GeoJSON points")
def detections(aoi: Optional[str] = None, permit_id: Optional[str] = None, cls: Optional[str] = None,
               night: Optional[bool] = None, inside_permit: Optional[bool] = None,
               limit: int = Query(2000, le=10000)):
    where, params = _where({"aoi_id": aoi, "permit_id": permit_id, "cls": cls, "night": night,
                            "inside_permit": inside_permit})
    return feature_collection("SELECT * FROM detections", where, params, "ORDER BY acq_time", limit)


@app.get("/etp", summary="e-Transit Passes (SIMULATED)")
def etp(permit_id: Optional[str] = None, district: Optional[str] = None,
        flag: Optional[str] = Query(None, pattern="^(night|over_permit|rapid_repeat)$"),
        limit: int = Query(500, le=5000), offset: int = 0):
    where, params = _where({"permit_id": permit_id, "district": district})
    if flag:
        where += f" AND flag_{flag}"
    return rows(f"SELECT * FROM etp WHERE {where} ORDER BY issue_ts LIMIT %s OFFSET %s", (*params, limit, offset))


@app.get("/layers", summary="Images for the map (overlay=true) and side panels (overlay=false)")
def layers(aoi: Optional[str] = None, kind: Optional[str] = None, overlay: Optional[bool] = None):
    where, params = _where({"aoi_id": aoi, "kind": kind, "overlay": overlay})
    out = rows(f"SELECT * FROM layers WHERE {where} ORDER BY aoi_id, kind, acq_date NULLS LAST", params)
    for r in out:
        r["url"] = "/files/" + r["path"]
    return out


@app.get("/kpis", summary="Dashboard KPI tiles, computed live from the database")
def kpis(district: Optional[str] = None):
    where, params = _where({"district": district})
    k = one(f"""
        SELECT count(*)::int AS alerts_total,
               count(*) FILTER (WHERE status ILIKE 'verified%%')::int AS alerts_verified,
               count(*) FILTER (WHERE status ILIKE '%%notice issued%%')::int AS notices_issued,
               coalesce(sum(penalty_estimate_inr),0) AS penalty_inr,
               coalesce(sum(excess_volume_m3),0) AS excess_volume_m3,
               percentile_cont(0.5) WITHIN GROUP (ORDER BY notice_issued - activity_detected)
                   AS median_days_activity_to_notice
        FROM alerts WHERE {where}""", params)
    t = one("SELECT count(*)::int AS mss_triggers, avg(inspected::int) AS mss_inspected_share FROM mss_triggers")
    k["verified_share"] = round(k["alerts_verified"] / k["alerts_total"], 3) if k["alerts_total"] else None
    return {**k, **t, "simulated": True}


@app.get("/triggers/summary", summary="National MSS triggers by state (SIMULATED)")
def triggers_summary():
    return rows("""SELECT state, count(*)::int AS triggers, count(*) FILTER (WHERE inspected)::int AS inspected,
                          round(avg(inspected::int)::numeric, 3) AS inspected_share
                   FROM mss_triggers GROUP BY state ORDER BY triggers DESC""")
