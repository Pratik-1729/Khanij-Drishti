"""Raster-only DEM comparison helpers for the terrain workbench.

This module deliberately accepts raster elevation products (GeoTIFF), not LAS/LAZ
point clouds. It does not claim survey-grade accuracy: inputs must already be
co-registered and use a projected metre-based CRS.
"""
from __future__ import annotations

from typing import Any

import numpy as np
import rasterio
from rasterio.io import MemoryFile
from rasterio.warp import transform as warp_transform

MAX_CELLS = 4_000_000
MAX_GRID_SIZE = 160


class TerrainInputError(ValueError):
    """Raised when a DEM is not safe or suitable for preview/analysis."""


def _open_raster(data: bytes):
    try:
        memory_file = MemoryFile(data)
        dataset = memory_file.open()
        return dataset, memory_file
    except Exception as exc:
        raise TerrainInputError("Could not read this file as a raster DEM GeoTIFF.") from exc


def _validate_projected_metre_dem(dataset) -> None:
    if dataset.count < 1:
        raise TerrainInputError("The DEM needs at least one elevation band.")
    if dataset.width < 2 or dataset.height < 2:
        raise TerrainInputError("A DEM must be at least 2 by 2 cells to create a terrain mesh.")
    if dataset.width * dataset.height > MAX_CELLS:
        raise TerrainInputError(f"Each DEM must contain no more than {MAX_CELLS:,} cells.")
    if dataset.crs is None:
        raise TerrainInputError("The DEM must define a coordinate reference system (CRS).")
    if not dataset.crs.is_projected:
        raise TerrainInputError("Use a projected, metre-based CRS (for example, the appropriate local UTM zone).")
    unit = dataset.crs.linear_units.lower()
    if "metre" not in unit and "meter" not in unit:
        raise TerrainInputError("Volume calculation requires a projected CRS whose horizontal units are metres.")
    vertical_units = dataset.units[0].lower() if dataset.units and dataset.units[0] else None
    if vertical_units and vertical_units not in {"m", "metre", "metres", "meter", "meters"}:
        raise TerrainInputError("Elevation values must be in metres. Convert vertical units before processing.")


def _read_pair(before_bytes: bytes, after_bytes: bytes):
    before_ds, before_memory = _open_raster(before_bytes)
    after_ds, after_memory = _open_raster(after_bytes)
    try:
        _validate_projected_metre_dem(before_ds)
        _validate_projected_metre_dem(after_ds)
        if before_ds.crs != after_ds.crs:
            raise TerrainInputError("The DEMs use different CRSs. Reproject them to the same CRS first.")
        if (before_ds.width, before_ds.height) != (after_ds.width, after_ds.height):
            raise TerrainInputError("The DEMs have different dimensions. Align them to the same grid first.")
        if not before_ds.transform.almost_equals(after_ds.transform, precision=1e-8):
            raise TerrainInputError("The DEM grids are not aligned. Co-register them before comparison.")

        before = before_ds.read(1, masked=True).astype("float32")
        after = after_ds.read(1, masked=True).astype("float32")
        valid = (~np.ma.getmaskarray(before) & ~np.ma.getmaskarray(after)
                 & np.isfinite(before.filled(np.nan)) & np.isfinite(after.filled(np.nan)))
        if not np.any(valid):
            raise TerrainInputError("No overlapping valid elevation cells were found.")
        return before_ds, after_ds, before.filled(np.nan), after.filled(np.nan), valid, (before_memory, after_memory)
    except Exception as exc:
        before_ds.close()
        after_ds.close()
        before_memory.close()
        after_memory.close()
        if isinstance(exc, TerrainInputError):
            raise
        raise TerrainInputError("Could not read valid elevation data from both GeoTIFFs.") from exc


def _mean_grid(values: np.ndarray, valid: np.ndarray, out_h: int, out_w: int) -> list[list[float | None]]:
    """Average source values into a compact preview grid, preserving nodata as null."""
    height, width = values.shape
    result: list[list[float | None]] = []
    for gy in range(out_h):
        y0, y1 = gy * height // out_h, max((gy + 1) * height // out_h, gy * height // out_h + 1)
        row: list[float | None] = []
        for gx in range(out_w):
            x0, x1 = gx * width // out_w, max((gx + 1) * width // out_w, gx * width // out_w + 1)
            cell_valid = valid[y0:y1, x0:x1]
            cell = values[y0:y1, x0:x1]
            row.append(float(np.mean(cell[cell_valid])) if np.any(cell_valid) else None)
        result.append(row)
    return result


def _coordinate_grid(dataset, out_h: int, out_w: int) -> list[list[list[float]]]:
    """Return WGS84 [longitude, latitude] sample positions aligned with the preview grid."""
    source_x: list[float] = []
    source_y: list[float] = []
    for gy in range(out_h):
        row0 = gy * dataset.height // out_h
        row1 = max((gy + 1) * dataset.height // out_h, row0 + 1)
        for gx in range(out_w):
            col0 = gx * dataset.width // out_w
            col1 = max((gx + 1) * dataset.width // out_w, col0 + 1)
            x, y = dataset.transform * ((col0 + col1) / 2, (row0 + row1) / 2)
            source_x.append(float(x))
            source_y.append(float(y))
    lng, lat = warp_transform(dataset.crs, "EPSG:4326", source_x, source_y)
    return [[ [float(lng[row * out_w + col]), float(lat[row * out_w + col])]
              for col in range(out_w)] for row in range(out_h)]


def build_dem_surface(dem_bytes: bytes) -> dict[str, Any]:
    """Convert a single GeoTIFF DEM into a compact elevation grid for mesh rendering."""
    dataset, memory_file = _open_raster(dem_bytes)
    try:
        _validate_projected_metre_dem(dataset)
        masked = dataset.read(1, masked=True).astype("float32")
        values = masked.filled(np.nan)
        valid = ~np.ma.getmaskarray(masked) & np.isfinite(values)
        if not np.any(valid):
            raise TerrainInputError("No valid elevation cells were found in this DEM.")
        out_h = min(MAX_GRID_SIZE, dataset.height)
        out_w = min(MAX_GRID_SIZE, dataset.width)
        elevation = _mean_grid(values, valid, out_h, out_w)
        coordinates = _coordinate_grid(dataset, out_h, out_w)
        zeros = [[0.0 if elevation[row][col] is not None else None for col in range(out_w)] for row in range(out_h)]
        bounds = dataset.bounds
        pixel_area = abs(dataset.transform.a * dataset.transform.e - dataset.transform.b * dataset.transform.d)
        return {
            "grid": {"width": out_w, "height": out_h, "elevation_m": elevation,
                     "before_elevation_m": elevation, "change_m": zeros, "removed_m": zeros,
                     "fill_m": zeros, "coordinates": coordinates, "bounds": [float(bounds.left), float(bounds.bottom),
                                                    float(bounds.right), float(bounds.top)]},
            "metrics": {"potential_removed_m3": 0, "potential_fill_m3": 0, "changed_area_m2": 0,
                        "max_cut_m": 0, "min_elevation_m": float(np.nanmin(values)),
                        "max_elevation_m": float(np.nanmax(values)), "valid_cells": int(np.count_nonzero(valid)),
                        "pixel_area_m2": round(float(pixel_area), 6), "min_change_threshold_m": 0},
            "bounds": [float(bounds.left), float(bounds.bottom), float(bounds.right), float(bounds.top)],
            "crs": dataset.crs.to_string(),
            "quality_note": "Single DEM surface preview only. No terrain-change or volume analysis was performed. Elevation values are assumed to be metres when the raster does not declare vertical units.",
        }
    except TerrainInputError:
        raise
    except Exception as exc:
        raise TerrainInputError("Could not read valid elevation data from this GeoTIFF.") from exc
    finally:
        dataset.close()
        memory_file.close()


def analyze_dem_pair(before_bytes: bytes, after_bytes: bytes, min_change_m: float = 0.1) -> dict[str, Any]:
    """Compare aligned DEM GeoTIFFs and return compact Three.js-ready grids and metrics.

    Positive elevation difference (before - after) is potential removed material;
    negative difference is potential fill/deposition. Volume is a raster sum and is
    not a legal finding or a substitute for survey uncertainty analysis.
    """
    if not 0 <= min_change_m <= 10:
        raise TerrainInputError("Minimum detectable change must be between 0 and 10 metres.")
    before_ds, after_ds, before, after, valid, memory_files = _read_pair(before_bytes, after_bytes)
    try:
        diff = before - after
        positive = np.where(valid, np.maximum(diff - min_change_m, 0), 0)
        negative = np.where(valid, np.maximum(-diff - min_change_m, 0), 0)
        transform = before_ds.transform
        pixel_area = abs(transform.a * transform.e - transform.b * transform.d)
        if pixel_area <= 0:
            raise TerrainInputError("Could not determine a valid pixel area from the DEM grid.")

        removed_volume = float(np.sum(positive, dtype=np.float64) * pixel_area)
        fill_volume = float(np.sum(negative, dtype=np.float64) * pixel_area)
        changed = valid & (np.abs(diff) > min_change_m)
        changed_area = float(np.count_nonzero(changed) * pixel_area)
        max_cut = float(np.max(np.where(valid, np.maximum(diff, 0), 0)))
        min_after = float(np.nanmin(np.where(valid, after, np.nan)))
        max_after = float(np.nanmax(np.where(valid, after, np.nan)))

        out_h = min(MAX_GRID_SIZE, before_ds.height)
        out_w = min(MAX_GRID_SIZE, before_ds.width)
        before_grid = _mean_grid(before, valid, out_h, out_w)
        elevations = _mean_grid(after, valid, out_h, out_w)
        change_grid = _mean_grid(diff, valid, out_h, out_w)
        removed_grid = _mean_grid(positive, valid, out_h, out_w)
        fill_grid = _mean_grid(negative, valid, out_h, out_w)
        coordinates = _coordinate_grid(before_ds, out_h, out_w)

        bounds = before_ds.bounds
        bounds_list = [float(bounds.left), float(bounds.bottom), float(bounds.right), float(bounds.top)]
        return {
            "grid": {"width": out_w, "height": out_h, "elevation_m": elevations,
                     "before_elevation_m": before_grid, "change_m": change_grid,
                     "removed_m": removed_grid, "fill_m": fill_grid,
                     "coordinates": coordinates, "bounds": bounds_list},
            "metrics": {"potential_removed_m3": round(removed_volume, 2),
                        "potential_fill_m3": round(fill_volume, 2),
                        "changed_area_m2": round(changed_area, 2),
                        "max_cut_m": round(max_cut, 3),
                        "min_elevation_m": round(min_after, 3),
                        "max_elevation_m": round(max_after, 3),
                        "valid_cells": int(np.count_nonzero(valid)),
                        "pixel_area_m2": round(float(pixel_area), 6),
                        "min_change_threshold_m": min_change_m},
            "bounds": bounds_list,
            "crs": before_ds.crs.to_string(),
            "quality_note": "Preliminary raster differencing. Inputs must be co-registered and use a common vertical datum; elevation values are assumed to be metres when raster metadata omits vertical units. Survey error, water and natural sediment movement are not modelled.",
        }
    finally:
        before_ds.close()
        after_ds.close()
        for memory_file in memory_files:
            memory_file.close()
