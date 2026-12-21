"""Lease-scoped terrain volume from stored DEMs (flow F2/F3 step "Measure volume").

Splits DEM-difference cut and fill into the lease itself and the audit ring around
it. The elevation difference is corrected for the median offset over stable ground
(valid cells outside the ring), because global DEM products from different sensors
disagree by metres even where nothing changed. Uncertainty is empirical: the robust
spread of the corrected difference over that same stable ground.
"""
from __future__ import annotations

import math
from datetime import date
import re
from pathlib import Path
from typing import Any

import numpy as np
from rasterio.features import geometry_mask
from rasterio.transform import rowcol
from rasterio.warp import transform as warp_transform, transform_bounds, transform_geom

from .config import DATA_DIR
from .terrain import TerrainInputError, _open_raster, _read_pair, _validate_dem, analyze_dem_pair

VOLUME_VERSION = "lease.volume/1"
DEM_DIR = DATA_DIR / "04_dem"

# Approximate published absolute vertical accuracy as a 1-sigma figure. Used only
# when too few stable cells exist to measure the spread directly.
PRODUCTS: dict[str, dict[str, Any]] = {
    "NASADEM_SRTM": {"label": "NASADEM (SRTM)", "sigma_m": 5.0},
    "ALOS_AW3D30": {"label": "ALOS AW3D30", "sigma_m": 4.4},
    "COPDEM30": {"label": "Copernicus DEM GLO-30", "sigma_m": 2.5},
    "SURVEY": {"label": "Survey DEM", "sigma_m": 0.3},
}
SURVEY_PREFIX = "survey:"
_NAME = re.compile(r"^(?P<aoi>.+?)_(?P<product>NASADEM_SRTM|ALOS_AW3D30|COPDEM30)_(?:DSM|DEM|DTM)_(?P<period>[0-9-]+)\.tif$")
MIN_STABLE_CELLS = 200
VINTAGE_NOTE = ("Stored global DEMs date from 2000 to 2015 and differ in sensor and method. They are surface "
                "models, so trees and buildings count as height. They show long-term relief and pit depth, "
                "not recent change. Use survey DEMs for current volumes.")


class VolumeError(ValueError):
    pass


def _end_year(period: str) -> int:
    return int(period.split("-")[-1])


def stored_dems(aoi_id: str) -> list[dict[str, Any]]:
    folder = DEM_DIR / aoi_id
    if not aoi_id or "/" in aoi_id or ".." in aoi_id or not folder.is_dir():
        return []
    out = []
    for path in sorted(folder.glob("*.tif")):
        m = _NAME.match(path.name)
        if not m:
            continue
        product = PRODUCTS[m["product"]]
        out.append({"name": path.name, "source": "stored", "product": m["product"], "label": product["label"],
                    "period": m["period"], "end_year": _end_year(m["period"]),
                    "sort_key": f"{_end_year(m['period'])}-12-31",
                    "sigma_m": product["sigma_m"], "size_bytes": path.stat().st_size})
    return sorted(out, key=lambda d: d["sort_key"])


def survey_dems(lease_id: str) -> list[dict[str, Any]]:
    """Survey DEMs uploaded for one lease (private MinIO objects, never expire: they back case evidence)."""
    from .db import rows
    out = []
    for r in rows("""SELECT asset_id, original_filename, size_bytes, sha256, acquisition_date, vertical_datum,
                            metadata, created_at FROM assets
                     WHERE deleted_at IS NULL AND metadata->>'lease_id' = %s AND metadata->>'source' = 'survey'
                     ORDER BY acquisition_date, created_at""", (lease_id,)):
        d = r["acquisition_date"].isoformat()
        out.append({"name": f"{SURVEY_PREFIX}{r['asset_id']}", "source": "survey", "product": "SURVEY",
                    "label": PRODUCTS["SURVEY"]["label"], "period": d, "end_year": int(d[:4]), "sort_key": d,
                    "sigma_m": PRODUCTS["SURVEY"]["sigma_m"], "size_bytes": r["size_bytes"],
                    "asset_id": str(r["asset_id"]), "filename": r["original_filename"],
                    "sha256": r["sha256"].strip(), "vertical_datum": r["vertical_datum"],
                    "uploaded_by": (r["metadata"] or {}).get("uploaded_by")})
    return out


def available_dems(lease: dict[str, Any]) -> list[dict[str, Any]]:
    props = lease["properties"]
    return sorted(stored_dems(props.get("aoi_id")) + survey_dems(props["lease_id"]), key=lambda d: d["sort_key"])


def _dem(lease: dict[str, Any], name: str) -> tuple[dict[str, Any], bytes]:
    for d in available_dems(lease):
        if d["name"] != name:
            continue
        if d["source"] == "stored":
            return d, (DEM_DIR / lease["properties"]["aoi_id"] / name).read_bytes()
        from .db import one
        from .storage import get_object
        rec = one("SELECT object_key FROM assets WHERE asset_id=%s", (d["asset_id"],))
        body = get_object(rec["object_key"])
        try:
            return d, body.read()
        finally:
            body.close()
            body.release_conn()
    raise VolumeError(f"No elevation model {name!r} for lease {lease['properties']['lease_id']}.")


def check_survey_dem(lease: dict[str, Any], data: bytes) -> dict[str, Any]:
    """Reject a survey DEM that is not a readable, georeferenced GeoTIFF covering the lease."""
    dataset, memory_file = _open_raster(data)
    try:
        _validate_dem(dataset)
        west, south, east, north = transform_bounds(dataset.crs, "EPSG:4326", *dataset.bounds)
        xs = [c[0] for ring in _rings(lease["geometry"]) for c in ring]
        ys = [c[1] for ring in _rings(lease["geometry"]) for c in ring]
        if max(xs) < west or min(xs) > east or max(ys) < south or min(ys) > north:
            raise VolumeError("This DEM does not overlap the lease.")
        return {"crs": dataset.crs.to_string(), "width": dataset.width, "height": dataset.height}
    finally:
        dataset.close()
        memory_file.close()


def lease_with_ring(lease_id: str) -> tuple[dict[str, Any], dict[str, Any]]:
    """The lease as a GeoJSON feature and its audit ring geometry (lease buffered by audit_buffer_m, minus the lease)."""
    from .db import one
    from .reconcile import LeaseNotFound
    r = one("""SELECT ST_AsGeoJSON(geom, 6)::json AS geometry, to_jsonb(l) - 'geom' AS properties,
                      ST_AsGeoJSON(ST_Difference(ST_Buffer(geom::geography, audit_buffer_m)::geometry, geom), 6)::json AS ring
               FROM leases l WHERE lease_id = %s""", (lease_id,))
    if not r:
        raise LeaseNotFound(f"lease {lease_id} not found")
    return {"type": "Feature", "geometry": r["geometry"], "properties": r["properties"]}, r["ring"]


def _rings(g: dict) -> list:
    return g["coordinates"] if g["type"] == "Polygon" else [r for p in g["coordinates"] for r in p]


def _clustered(changed: np.ndarray) -> np.ndarray:
    """Keep changed cells with at least two changed neighbours (3x3), dropping isolated noise pixels.

    Summing every cell above the threshold over a large area adds a positive bias from noise
    alone; real excavation forms contiguous patches.
    """
    padded = np.pad(changed.astype(np.int8), 1)
    h, w = changed.shape
    neighbours = sum(padded[1 + dy:1 + dy + h, 1 + dx:1 + dx + w]
                     for dy in (-1, 0, 1) for dx in (-1, 0, 1) if dy or dx)
    return changed & (neighbours >= 2)


def _zone(diff: np.ndarray, mask: np.ndarray, threshold: float, sigma: float, px: float) -> dict[str, Any]:
    cut = mask & _clustered(diff > threshold)
    fill = mask & _clustered(diff < -threshold)
    n_cut, n_fill = int(cut.sum()), int(fill.sum())
    return {
        "cells": int(mask.sum()),
        "cut_m3": round(float(diff[cut].sum() * px), 0) + 0.0,
        "cut_unc_m3": round(sigma * px * math.sqrt(n_cut), 0),
        "fill_m3": round(float(-diff[fill].sum() * px), 0) + 0.0,  # no "-0"
        "fill_unc_m3": round(sigma * px * math.sqrt(n_fill), 0),
        "cut_area_m2": round(n_cut * px, 0),
        "fill_area_m2": round(n_fill * px, 0),
        "max_cut_m": round(float(diff[cut].max()), 1) if n_cut else 0.0,
    }


def lease_volume(lease: dict[str, Any], ring_geometry: dict[str, Any], before: str, after: str,
                 min_change_m: float | None = None) -> dict[str, Any]:
    """Cut/fill inside the lease and in its audit ring for a stored DEM pair."""
    props = lease["properties"]
    aoi = props.get("aoi_id")
    if before == after:
        raise VolumeError("Choose two different DEMs.")
    b_meta, b_bytes = _dem(lease, before)
    a_meta, a_bytes = _dem(lease, after)
    if b_meta["sort_key"] > a_meta["sort_key"]:
        raise VolumeError("The before DEM must be older than the after DEM.")
    if min_change_m is not None and not 0 <= min_change_m <= 20:
        raise VolumeError("Minimum change must be between 0 and 20 m.")

    before_ds, after_ds, bz, az, valid, memory_files, sources = _read_pair(b_bytes, a_bytes)
    try:
        crs = before_ds.crs.to_string()
        shape = (before_ds.height, before_ds.width)
        tr = before_ds.transform
        px = abs(tr.a * tr.e - tr.b * tr.d)

        def raster(geom: dict) -> np.ndarray:
            g = transform_geom("EPSG:4326", crs, geom)
            return geometry_mask([g], out_shape=shape, transform=tr, invert=True, all_touched=False)

        in_lease = raster(lease["geometry"]) & valid
        in_ring = raster(ring_geometry) & valid & ~in_lease
        if not in_lease.any():
            raise VolumeError("These DEMs do not cover the lease.")
        diff_raw = np.where(valid, bz - az, np.nan)
        stable = valid & ~in_lease & ~in_ring
        n_stable = int(stable.sum())
        if n_stable >= MIN_STABLE_CELLS:
            s = diff_raw[stable]
            bias = float(np.median(s))
            sigma = float(1.4826 * np.median(np.abs(s - bias)))
            sigma_source = "measured on stable ground"
        else:
            bias = 0.0
            sigma = math.hypot(b_meta["sigma_m"], a_meta["sigma_m"])
            sigma_source = "published accuracy (too little stable ground)"
        sigma = max(sigma, 0.5)
        threshold = round(2 * sigma, 1) if min_change_m is None else float(min_change_m)
        diff = np.where(valid, diff_raw - bias, 0.0)

        result = {
            "volume_version": VOLUME_VERSION,
            "lease_id": props["lease_id"], "aoi_id": aoi, "ring_m": int(props.get("audit_buffer_m") or 500),
            "before": b_meta, "after": a_meta,
            "years_between": a_meta["end_year"] - b_meta["end_year"],
            "days_between": (date.fromisoformat(a_meta["sort_key"]) - date.fromisoformat(b_meta["sort_key"])).days,
            "pixel_area_m2": round(px, 1), "crs": crs,
            "bias_m": round(bias, 2), "sigma_m": round(sigma, 2), "sigma_source": sigma_source,
            "stable_cells": n_stable, "min_change_m": threshold,
            "zones": {"lease": _zone(diff, in_lease, threshold, sigma, px),
                      "ring": _zone(diff, in_ring, threshold, sigma, px)},
            "formulas": {
                "difference": "before - after - median(stable ground)",
                "cut": "sum(difference > threshold, in patches of 3+ cells) x pixel area",
                "uncertainty_1sigma": "sigma x pixel area x sqrt(changed cells); spatially correlated error not included",
            },
            "vintage_note": VINTAGE_NOTE,
            "sources": [_source_id(aoi, b_meta), _source_id(aoi, a_meta)],
            "simulated_lease": bool(props.get("simulated", True)),
        }
        terrain = analyze_dem_pair(b_bytes, a_bytes, threshold, offset_m=bias)
        result["terrain"] = terrain
        result["patches"] = _patches(terrain, in_lease, in_ring, crs, tr)
    finally:
        before_ds.close()
        after_ds.close()
        for m in memory_files:
            m.close()
    return result


def _source_id(aoi: str, meta: dict[str, Any]) -> str:
    if meta["source"] == "survey":
        return f"survey-dem:{meta['asset_id']}:sha256:{meta['sha256']}"
    return f"dem:{aoi}/{meta['name']}"


def _patches(terrain: dict, in_lease: np.ndarray, in_ring: np.ndarray, crs: str, tr, limit: int = 6) -> list[dict]:
    """Largest connected cut patches, labelled with the zone their centre falls in.

    Terrain regions report volume above the threshold; add area x threshold so a patch
    counts its full depth, the same way the zone totals do."""
    cut = sorted((terrain.get("regions") or {}).get("cut") or [], key=lambda r: -r["volume_m3"])
    thr = terrain["metrics"]["min_change_threshold_m"]
    out = []
    for r in cut:
        lon, lat = r["center"]["longitude"], r["center"]["latitude"]
        xs, ys = warp_transform("EPSG:4326", crs, [lon], [lat])
        row, col = rowcol(tr, xs[0], ys[0])
        inside = 0 <= row < in_lease.shape[0] and 0 <= col < in_lease.shape[1]
        zone = "lease" if inside and in_lease[row, col] else "ring" if inside and in_ring[row, col] else "outside_ring"
        if zone == "outside_ring":
            continue
        out.append({"id": r["id"], "zone": zone, "volume_m3": round(r["volume_m3"] + r["area_m2"] * thr, 0), "area_m2": round(r["area_m2"], 0),
                    "max_depth_m": round(r["max_excess_depth"] + thr, 1),
                    "center": r["center"]})
    out.sort(key=lambda p: -p["volume_m3"])
    return out[:limit]
