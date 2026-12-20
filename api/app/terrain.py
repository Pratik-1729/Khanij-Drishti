"""Raster-only DEM preparation and comparison helpers.

GeoTIFFs are reprojected to a local metre-based UTM grid and pairs are sampled
onto their common grid before comparison. Horizontal reprojection cannot resolve
unknown elevation units, vertical datums, or true survey co-registration.
"""
from __future__ import annotations

import math
from typing import Any

import numpy as np
import rasterio
from rasterio.crs import CRS
from rasterio.io import MemoryFile
from rasterio.transform import Affine
from rasterio.warp import Resampling, calculate_default_transform, reproject, transform as warp_transform, transform_bounds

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


def _validate_dem(dataset) -> None:
    if dataset.count < 1:
        raise TerrainInputError("The DEM needs at least one elevation band.")
    if dataset.width < 2 or dataset.height < 2:
        raise TerrainInputError("A DEM must be at least 2 by 2 cells to create a terrain mesh.")
    if dataset.width * dataset.height > MAX_CELLS:
        raise TerrainInputError(f"Each DEM must contain no more than {MAX_CELLS:,} cells.")
    if dataset.crs is None:
        raise TerrainInputError("The DEM must define a coordinate reference system (CRS).")
    vertical_units = dataset.units[0].lower() if dataset.units and dataset.units[0] else None
    if vertical_units and vertical_units not in {"m", "metre", "metres", "meter", "meters"}:
        raise TerrainInputError("Elevation values must be in metres. Convert vertical units before processing.")


def _has_metre_crs(dataset) -> bool:
    if not dataset.crs or not dataset.crs.is_projected:
        return False
    unit = (dataset.crs.linear_units or "").lower()
    return "metre" in unit or "meter" in unit


def _center_wgs84(dataset) -> tuple[float, float]:
    west, south, east, north = transform_bounds(dataset.crs, "EPSG:4326", *dataset.bounds, densify_pts=21)
    return (west + east) / 2, (south + north) / 2


def _local_utm_crs(datasets) -> CRS:
    centers = [_center_wgs84(dataset) for dataset in datasets]
    longitude = sum(center[0] for center in centers) / len(centers)
    latitude = sum(center[1] for center in centers) / len(centers)
    if not -80 <= latitude <= 84:
        raise TerrainInputError("Automatic local UTM reprojection supports latitudes from 80°S to 84°N; choose a suitable projected CRS.")
    zone = min(60, max(1, int(math.floor((longitude + 180) / 6)) + 1))
    epsg = (32600 if latitude >= 0 else 32700) + zone
    return CRS.from_epsg(epsg)


def _aligned_layout(datasets, target_crs: CRS) -> tuple[Affine, int, int]:
    target_bounds = [transform_bounds(ds.crs, target_crs, *ds.bounds, densify_pts=21) for ds in datasets]
    if len(target_bounds) == 1:
        west, south, east, north = target_bounds[0]
    else:
        west = max(bounds[0] for bounds in target_bounds)
        south = max(bounds[1] for bounds in target_bounds)
        east = min(bounds[2] for bounds in target_bounds)
        north = min(bounds[3] for bounds in target_bounds)
    if east <= west or north <= south:
        raise TerrainInputError("The DEMs do not overlap after reprojection; choose rasters with common coverage.")

    resolutions = []
    for ds in datasets:
        suggested, _, _ = calculate_default_transform(ds.crs, target_crs, ds.width, ds.height, *ds.bounds)
        resolutions.extend((abs(suggested.a), abs(suggested.e)))
    pixel_size = max(value for value in resolutions if value > 0)
    # Anchor pixels to the target CRS origin so separately prepared grids align.
    left = math.ceil((west - pixel_size * 1e-8) / pixel_size) * pixel_size
    top = math.floor((north + pixel_size * 1e-8) / pixel_size) * pixel_size
    width = math.floor((east - left) / pixel_size + 1e-7)
    height = math.floor((top - south) / pixel_size + 1e-7)
    if width < 2 or height < 2:
        raise TerrainInputError("The reprojected overlap is too small to build a terrain grid.")
    if width * height > MAX_CELLS:
        raise TerrainInputError(f"The aligned DEM grid exceeds the {MAX_CELLS:,}-cell processing limit.")
    return Affine(pixel_size, 0, left, 0, -pixel_size, top), width, height


def _reproject_to_grid(dataset, target_crs: CRS, transform: Affine, width: int, height: int):
    raw = dataset.read(1, masked=True).astype("float32")
    values = raw.filled(np.nan)
    source_valid = ~np.ma.getmaskarray(raw) & np.isfinite(values)
    destination = np.full((height, width), np.nan, dtype="float32")
    destination_valid = np.zeros((height, width), dtype="uint8")
    reproject(
        source=values,
        destination=destination,
        src_transform=dataset.transform,
        src_crs=dataset.crs,
        src_nodata=np.nan,
        dst_transform=transform,
        dst_crs=target_crs,
        dst_nodata=np.nan,
        resampling=Resampling.bilinear,
        init_dest_nodata=True,
    )
    reproject(
        source=source_valid.astype("uint8"),
        destination=destination_valid,
        src_transform=dataset.transform,
        src_crs=dataset.crs,
        src_nodata=0,
        dst_transform=transform,
        dst_crs=target_crs,
        dst_nodata=0,
        resampling=Resampling.nearest,
        init_dest_nodata=True,
    )
    destination[destination_valid == 0] = np.nan

    memory_file = MemoryFile()
    aligned = memory_file.open(
        driver="GTiff", width=width, height=height, count=1, dtype="float32",
        crs=target_crs, transform=transform, nodata=np.nan,
    )
    aligned.write(destination, 1)
    aligned.write_mask(destination_valid * 255)
    return aligned, memory_file


def _prepare_single(dataset):
    _validate_dem(dataset)
    if _has_metre_crs(dataset):
        return dataset, None
    target_crs = _local_utm_crs([dataset])
    transform, width, height = _aligned_layout([dataset], target_crs)
    return _reproject_to_grid(dataset, target_crs, transform, width, height)


def _prepare_pair(before_ds, after_ds):
    _validate_dem(before_ds)
    _validate_dem(after_ds)
    if (
        _has_metre_crs(before_ds) and _has_metre_crs(after_ds)
        and before_ds.crs == after_ds.crs
        and (before_ds.width, before_ds.height) == (after_ds.width, after_ds.height)
        and before_ds.transform.almost_equals(after_ds.transform, precision=1e-8)
    ):
        return before_ds, after_ds, []

    target_crs = _local_utm_crs([before_ds, after_ds])
    transform, width, height = _aligned_layout([before_ds, after_ds], target_crs)
    aligned_memory: list[MemoryFile] = []
    try:
        before_aligned, before_memory = _reproject_to_grid(before_ds, target_crs, transform, width, height)
        aligned_memory.append(before_memory)
        after_aligned, after_memory = _reproject_to_grid(after_ds, target_crs, transform, width, height)
        aligned_memory.append(after_memory)
        return before_aligned, after_aligned, aligned_memory
    except Exception:
        for memory_file in aligned_memory:
            memory_file.close()
        raise


def _read_pair(before_bytes: bytes, after_bytes: bytes):
    source_before, source_before_memory = _open_raster(before_bytes)
    source_after, source_after_memory = _open_raster(after_bytes)
    prepared_before, prepared_after = source_before, source_after
    prepared_memory: list[MemoryFile] = []
    try:
        prepared_before, prepared_after, prepared_memory = _prepare_pair(source_before, source_after)
        if prepared_memory:
            source_before.close()
            source_after.close()
            source_before_memory.close()
            source_after_memory.close()
        else:
            prepared_memory = [source_before_memory, source_after_memory]

        before = prepared_before.read(1, masked=True).astype("float32")
        after = prepared_after.read(1, masked=True).astype("float32")
        valid = (~np.ma.getmaskarray(before) & ~np.ma.getmaskarray(after)
                 & np.isfinite(before.filled(np.nan)) & np.isfinite(after.filled(np.nan)))
        if not np.any(valid):
            raise TerrainInputError("No overlapping valid elevation cells were found after reprojection.")
        return prepared_before, prepared_after, before.filled(np.nan), after.filled(np.nan), valid, tuple(prepared_memory)
    except Exception as exc:
        for dataset in (source_before, source_after, prepared_before, prepared_after):
            try:
                dataset.close()
            except Exception:
                pass
        for memory_file in set(prepared_memory + [source_before_memory, source_after_memory]):
            try:
                memory_file.close()
            except Exception:
                pass
        if isinstance(exc, TerrainInputError):
            raise
        raise TerrainInputError("Could not align or read valid elevation data from both GeoTIFFs.") from exc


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
    """Prepare one GeoTIFF on a projected local grid and return a mesh-ready surface."""
    source, source_memory = _open_raster(dem_bytes)
    dataset = source
    aligned_memory = None
    try:
        dataset, aligned_memory = _prepare_single(source)
        if aligned_memory:
            source.close()
            source_memory.close()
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
        source_crs = dataset.crs.to_string()
        return {
            "grid": {"width": out_w, "height": out_h, "elevation_m": elevation,
                     "before_elevation_m": elevation, "change_m": zeros, "removed_m": zeros,
                     "fill_m": zeros, "coordinates": coordinates,
                     "bounds": [float(bounds.left), float(bounds.bottom), float(bounds.right), float(bounds.top)]},
            "metrics": {"potential_removed_m3": 0, "potential_fill_m3": 0, "changed_area_m2": 0,
                        "max_cut_m": 0, "min_elevation_m": float(np.nanmin(values)),
                        "max_elevation_m": float(np.nanmax(values)), "valid_cells": int(np.count_nonzero(valid)),
                        "pixel_area_m2": round(float(pixel_area), 6), "min_change_threshold_m": 0},
            "bounds": [float(bounds.left), float(bounds.bottom), float(bounds.right), float(bounds.top)],
            "crs": source_crs,
            "quality_note": "Single DEM surface preview. The source was automatically placed on a projected metre grid when needed. Elevation units/datum are not inferred; verify the vertical reference before interpreting heights.",
        }
    except TerrainInputError:
        raise
    except Exception as exc:
        raise TerrainInputError("Could not prepare valid elevation data from this GeoTIFF.") from exc
    finally:
        try:
            dataset.close()
            source.close()
        except Exception:
            pass
        if aligned_memory:
            aligned_memory.close()
        else:
            source_memory.close()


def analyze_dem_pair(before_bytes: bytes, after_bytes: bytes, min_change_m: float = 0.1) -> dict[str, Any]:
    """Reproject and align DEM pairs before calculating preliminary raster differences.

    Positive elevation difference (before - after) is potential removed material;
    negative difference is potential fill/deposition. Horizontal alignment does not
    establish survey co-registration or resolve vertical units/datum.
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
            raise TerrainInputError("Could not determine a valid pixel area from the prepared DEM grid.")

        removed_volume = float(np.sum(positive, dtype=np.float64) * pixel_area)
        fill_volume = float(np.sum(negative, dtype=np.float64) * pixel_area)
        changed = valid & (np.abs(diff) > min_change_m)
        changed_area = float(np.count_nonzero(changed) * pixel_area)
        max_cut = float(np.max(np.where(valid, np.maximum(diff, 0), 0)))
        min_after = float(np.nanmin(np.where(valid, after, np.nan)))
        max_after = float(np.nanmax(np.where(valid, after, np.nan)))

        out_h = min(MAX_GRID_SIZE, before_ds.height)
        out_w = min(MAX_GRID_SIZE, before_ds.width)
        # Render each source surface over its own valid footprint. Pair metrics and
        # difference layers still use the strict common-valid mask, but masking the
        # before/after views by the intersection creates avoidable holes in both.
        before_valid = np.isfinite(before)
        after_valid = np.isfinite(after)
        before_grid = _mean_grid(before, before_valid, out_h, out_w)
        elevations = _mean_grid(after, after_valid, out_h, out_w)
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
            "quality_note": "Preliminary raster differencing. Inputs were automatically reprojected and placed on a common horizontal grid when needed. Grid alignment does not guarantee feature co-registration or resolve vertical units/datum; independent survey review is required before interpreting volume.",
        }
    finally:
        before_ds.close()
        after_ds.close()
        for memory_file in memory_files:
            memory_file.close()
