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


def _normalized_vertical_unit(value: str | None) -> str | None:
    value = (value or "").strip().lower()
    if value in {"m", "metre", "metres", "meter", "meters"}:
        return "metres"
    if value in {"ft", "foot", "feet", "us survey foot", "us_survey_foot"}:
        return "feet"
    return None


def _vertical_metadata(dataset) -> dict[str, str | None]:
    tags = {key.upper(): value.strip() for key, value in dataset.tags().items() if value}
    units = None
    if dataset.units and dataset.units[0]:
        units = dataset.units[0]
    units = units or next((tags[key] for key in ("VERTICAL_UNITS", "ELEVATION_UNITS", "UNITTYPE") if tags.get(key)), None)
    datum = next((tags[key] for key in (
        "VERTICAL_DATUM", "VERT_DATUM", "VERTICAL_REFERENCE", "VERT_DATUM_NAME",
    ) if tags.get(key)), None)
    return {"vertical_units": units, "normalized_vertical_units": _normalized_vertical_unit(units),
            "vertical_datum": datum}


def _open_raster(data: bytes):
    try:
        memory_file = MemoryFile(data)
        dataset = memory_file.open()
        return dataset, memory_file
    except Exception as exc:
        raise TerrainInputError("Could not read this file as a raster DEM GeoTIFF.") from exc


def _source_report(dataset) -> dict[str, Any]:
    vertical = _vertical_metadata(dataset)
    values = dataset.read(1, masked=True).astype("float64")
    mask = ~np.ma.getmaskarray(values) & np.isfinite(values.filled(np.nan))
    valid_cells = int(np.count_nonzero(mask))
    total_cells = int(dataset.width * dataset.height)
    nodata = dataset.nodata
    nodata = float(nodata) if nodata is not None and math.isfinite(float(nodata)) else None
    return {
        "crs": dataset.crs.to_string() if dataset.crs else None,
        "width": dataset.width,
        "height": dataset.height,
        "transform": list(dataset.transform)[:6],
        "cell_count": total_cells,
        "valid_cells": valid_cells,
        "nodata_cells": total_cells - valid_cells,
        "valid_fraction": round(valid_cells / total_cells, 6) if total_cells else 0,
        "nodata_value": nodata,
        **vertical,
    }


def _volume_quality(sources: list[dict[str, Any]], common_valid_cells: int | None = None,
                    common_grid_cells: int | None = None, aligned: bool = True) -> dict[str, Any]:
    reasons: list[str] = []
    if not aligned:
        reasons.append("Inputs are not confirmed on a common aligned grid.")
    units = [source.get("normalized_vertical_units") for source in sources]
    if any(unit != "metres" for unit in units):
        reasons.append("Elevation units are missing or not verified as metres.")
    datums = [source.get("vertical_datum") for source in sources]
    if any(not datum for datum in datums):
        reasons.append("Vertical datum is missing from one or more inputs.")
    elif len({datum.strip().casefold() for datum in datums}) > 1:
        reasons.append("Input vertical datums differ; convert to a common vertical reference.")
    if common_valid_cells is not None and common_grid_cells:
        fraction = common_valid_cells / common_grid_cells
        if fraction < 0.95:
            reasons.append(f"Only {fraction:.1%} of the common grid has valid cells in both inputs.")
    return {
        "status": "preliminary" if reasons else "review_required",
        "can_interpret_as_surveyed_volume": False,
        "reasons": reasons or ["Metadata checks passed, but co-registration and survey accuracy still require independent verification."],
    }


def _validate_dem(dataset) -> None:
    if dataset.count < 1:
        raise TerrainInputError("The DEM needs at least one elevation band.")
    if dataset.width < 2 or dataset.height < 2:
        raise TerrainInputError("A DEM must be at least 2 by 2 cells to create a terrain mesh.")
    if dataset.width * dataset.height > MAX_CELLS:
        raise TerrainInputError(f"Each DEM must contain no more than {MAX_CELLS:,} cells.")
    if dataset.crs is None:
        raise TerrainInputError("The DEM must define a coordinate reference system (CRS).")
    vertical = _vertical_metadata(dataset)
    if vertical["vertical_units"] and vertical["normalized_vertical_units"] != "metres":
        raise TerrainInputError("Elevation units must be explicitly tagged in metres. Convert or clarify vertical units before processing.")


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
        _validate_dem(source_before)
        _validate_dem(source_after)
        source_reports = [_source_report(source_before), _source_report(source_after)]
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
        return (prepared_before, prepared_after, before.filled(np.nan), after.filled(np.nan), valid,
                tuple(prepared_memory), source_reports)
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


def _count_grid(valid: np.ndarray, out_h: int, out_w: int) -> list[list[int]]:
    height, width = valid.shape
    result: list[list[int]] = []
    for gy in range(out_h):
        y0, y1 = gy * height // out_h, max((gy + 1) * height // out_h, gy * height // out_h + 1)
        row: list[int] = []
        for gx in range(out_w):
            x0, x1 = gx * width // out_w, max((gx + 1) * width // out_w, gx * width // out_w + 1)
            row.append(int(np.count_nonzero(valid[y0:y1, x0:x1])))
        result.append(row)
    return result


def _max_grid(values: np.ndarray, valid: np.ndarray, out_h: int, out_w: int) -> list[list[float | None]]:
    height, width = values.shape
    result: list[list[float | None]] = []
    for gy in range(out_h):
        y0, y1 = gy * height // out_h, max((gy + 1) * height // out_h, gy * height // out_h + 1)
        row: list[float | None] = []
        for gx in range(out_w):
            x0, x1 = gx * width // out_w, max((gx + 1) * width // out_w, gx * width // out_w + 1)
            cell_valid = valid[y0:y1, x0:x1]
            cell = values[y0:y1, x0:x1]
            row.append(float(np.max(cell[cell_valid])) if np.any(cell_valid) else None)
        result.append(row)
    return result


def _change_regions(removed_grid: list[list[float | None]], fill_grid: list[list[float | None]],
                    removed_fraction: list[list[float | None]], fill_fraction: list[list[float | None]],
                    removed_max: list[list[float | None]], fill_max: list[list[float | None]],
                    valid_counts: list[list[int]], coordinates: list[list[list[float]]],
                    pixel_area_m2: float) -> dict[str, Any]:
    """Summarize 8-connected cut/fill clusters on the compact preview grid.

    Each bin carries weighted source-cell area and volume summaries. Spatial
    grouping is preview-resolution only; adjacent features inside one bin may merge.
    """
    height, width = len(removed_grid), len(removed_grid[0]) if removed_grid else 0
    result: dict[str, Any] = {"resolution": [width, height], "connectivity": 8, "cut": [], "fill": []}
    for kind, depths, fractions, maxima in (
        ("cut", removed_grid, removed_fraction, removed_max),
        ("fill", fill_grid, fill_fraction, fill_max),
    ):
        visited = bytearray(height * width)
        for start_row in range(height):
            for start_col in range(width):
                start_index = start_row * width + start_col
                if visited[start_index]:
                    continue
                depth = depths[start_row][start_col]
                fraction = fractions[start_row][start_col]
                if depth is None or depth <= 0 or fraction is None or fraction <= 0:
                    visited[start_index] = 1
                    continue

                visited[start_index] = 1
                queue = [start_index]
                head = 0
                area_m2 = volume_m3 = max_excess_depth = weighted_lng = weighted_lat = 0.0
                preview_cells = 0
                while head < len(queue):
                    index = queue[head]
                    head += 1
                    row, col = divmod(index, width)
                    bin_depth = depths[row][col] or 0.0
                    bin_fraction = fractions[row][col] or 0.0
                    represented_area = valid_counts[row][col] * pixel_area_m2
                    changed_area = represented_area * bin_fraction
                    area_m2 += changed_area
                    # Mean depth is averaged over all valid source cells in the bin,
                    # so multiplying by represented area preserves its volume sum.
                    volume_m3 += bin_depth * represented_area
                    max_excess_depth = max(max_excess_depth, maxima[row][col] or 0.0)
                    lng, lat = coordinates[row][col]
                    weighted_lng += lng * changed_area
                    weighted_lat += lat * changed_area
                    preview_cells += 1
                    for delta_row in (-1, 0, 1):
                        for delta_col in (-1, 0, 1):
                            if delta_row == 0 and delta_col == 0:
                                continue
                            next_row, next_col = row + delta_row, col + delta_col
                            if not (0 <= next_row < height and 0 <= next_col < width):
                                continue
                            next_index = next_row * width + next_col
                            if visited[next_index]:
                                continue
                            visited[next_index] = 1
                            next_depth = depths[next_row][next_col]
                            next_fraction = fractions[next_row][next_col]
                            if next_depth is None or next_depth <= 0 or next_fraction is None or next_fraction <= 0:
                                continue
                            queue.append(next_index)

                if area_m2 <= 0:
                    continue
                result[kind].append({
                    "id": f"{kind}-{len(result[kind]) + 1:03d}",
                    "kind": kind,
                    "area_m2": round(area_m2, 2),
                    "volume_m3": round(volume_m3, 2),
                    "mean_excess_depth": round(volume_m3 / area_m2, 3),
                    "max_excess_depth": round(max_excess_depth, 3),
                    "center": {"longitude": round(weighted_lng / area_m2, 7),
                               "latitude": round(weighted_lat / area_m2, 7)},
                    "preview_cells": preview_cells,
                })
        result[kind].sort(key=lambda region: region["volume_m3"], reverse=True)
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
        _validate_dem(source)
        source_report = _source_report(source)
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
            "provenance": {"sources": [source_report], "prepared_crs": source_crs,
                          "grid_width": dataset.width, "grid_height": dataset.height,
                          "reprojected": source_report["crs"] != source_crs
                              or source_report["width"] != dataset.width
                              or source_report["height"] != dataset.height
                              or source_report["transform"] != list(dataset.transform)[:6]},
            "quality": {"no_data_cells": source_report["nodata_cells"],
                        "valid_fraction": source_report["valid_fraction"],
                        "vertical_reference_verified": bool(source_report["normalized_vertical_units"] == "metres" and source_report["vertical_datum"]),
                        "volume_interpretation": _volume_quality([source_report])},
            "quality_note": "Single DEM surface preview. Source CRS and NoData coverage are reported; horizontal reprojection never verifies elevation units or vertical datum. Confirm the vertical reference independently before interpreting heights.",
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


def analyze_dem_pair(before_bytes: bytes, after_bytes: bytes, min_change_m: float = 0.1,
                     offset_m: float = 0.0) -> dict[str, Any]:
    """Reproject and align DEM pairs before calculating preliminary raster differences.

    Positive elevation difference (before - after) is potential removed material;
    negative difference is potential fill/deposition. Horizontal alignment does not
    establish survey co-registration or resolve vertical units/datum.
    """
    if not 0 <= min_change_m <= 20:
        raise TerrainInputError("Minimum detectable change must be between 0 and 20 metres.")
    before_ds, after_ds, before, after, valid, memory_files, source_reports = _read_pair(before_bytes, after_bytes)
    try:
        # offset_m removes a known vertical offset between products (e.g. a median
        # measured over stable ground); 0 for plain uploads.
        diff = before - after - offset_m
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
        removed_cells = valid & (positive > 0)
        fill_cells = valid & (negative > 0)
        removed_fraction = _mean_grid(removed_cells.astype("float32"), valid, out_h, out_w)
        fill_fraction = _mean_grid(fill_cells.astype("float32"), valid, out_h, out_w)
        removed_max_grid = _max_grid(positive, valid, out_h, out_w)
        fill_max_grid = _max_grid(negative, valid, out_h, out_w)
        valid_cell_count = _count_grid(valid, out_h, out_w)
        coordinates = _coordinate_grid(before_ds, out_h, out_w)
        regions = _change_regions(removed_grid, fill_grid, removed_fraction, fill_fraction,
                                 removed_max_grid, fill_max_grid, valid_cell_count, coordinates, pixel_area)

        bounds = before_ds.bounds
        bounds_list = [float(bounds.left), float(bounds.bottom), float(bounds.right), float(bounds.top)]
        return {
            "grid": {"width": out_w, "height": out_h, "elevation_m": elevations,
                     "before_elevation_m": before_grid, "change_m": change_grid,
                     "removed_m": removed_grid, "fill_m": fill_grid,
                     "removed_fraction": removed_fraction, "fill_fraction": fill_fraction,
                     "removed_max_m": removed_max_grid, "fill_max_m": fill_max_grid,
                     "valid_cell_count": valid_cell_count,
                     "coordinates": coordinates, "bounds": bounds_list},
            "metrics": {"potential_removed_m3": round(removed_volume, 2),
                        "potential_fill_m3": round(fill_volume, 2),
                        "changed_area_m2": round(changed_area, 2),
                        "max_cut_m": round(max_cut, 3),
                        "min_elevation_m": round(min_after, 3),
                        "max_elevation_m": round(max_after, 3),
                        "valid_cells": int(np.count_nonzero(valid)),
                        "pixel_area_m2": round(float(pixel_area), 6),
                        "min_change_threshold_m": min_change_m,
                        "vertical_offset_removed_m": round(float(offset_m), 3)},
            "bounds": bounds_list,
            "crs": before_ds.crs.to_string(),
            "regions": regions,
            "provenance": {"sources": source_reports, "prepared_crs": before_ds.crs.to_string(),
                          "grid_width": before_ds.width, "grid_height": before_ds.height,
                          "grid_transform": list(before_ds.transform)[:6],
                          "reprojected_or_resampled": any(item["crs"] != before_ds.crs.to_string() for item in source_reports)
                              or source_reports[0]["width"] != before_ds.width
                              or source_reports[0]["height"] != before_ds.height
                              or source_reports[0]["transform"] != list(before_ds.transform)[:6]
                              or source_reports[1]["width"] != after_ds.width
                              or source_reports[1]["height"] != after_ds.height
                              or source_reports[1]["transform"] != list(after_ds.transform)[:6]},
            "quality": {"common_grid_cells": int(valid.size),
                        "common_valid_cells": int(np.count_nonzero(valid)),
                        "common_valid_fraction": round(float(np.count_nonzero(valid) / valid.size), 6),
                        "no_data_or_non_overlap_cells": int(valid.size - np.count_nonzero(valid)),
                        "vertical_reference_verified": all(item["normalized_vertical_units"] == "metres" and item["vertical_datum"] for item in source_reports)
                            and len({item["vertical_datum"].strip().casefold() for item in source_reports if item["vertical_datum"]}) == 1,
                        "volume_interpretation": _volume_quality(source_reports, int(np.count_nonzero(valid)), int(valid.size))},
            "quality_note": "Preliminary raster differencing on a shared horizontal grid. Volume interpretation is gated until vertical units/datum and co-registration are independently verified. Review source metadata and common-grid NoData/overlap quality before use.",
        }
    finally:
        before_ds.close()
        after_ds.close()
        for memory_file in memory_files:
            memory_file.close()
