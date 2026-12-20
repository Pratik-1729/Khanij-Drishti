# Phase 4 local TIFF review

**Review date:** 2026-12-19 (UTC)

## Local processing result

The repository contains 33 GeoTIFFs in 11 AOI folders. All 33 were passed through the single-DEM preparation/mesh-grid builder and all 22 adjacent-period comparisons were passed through the pair preparation, common-grid alignment, and mesh-grid builder:

- Single DEMs: **33/33 successful**, no rejections.
- Adjacent pairs: **22/22 successful**, no failures. Pair sequence per AOI: NASADEM SRTM (2000) → ALOS AW3D30 (2006–2011) → Copernicus DEM (2011–2015).
- Pair common-valid fractions: **96.0827%–99.6313%** of each prepared common grid.
- Valid cells per result: **185,551–186,478**.
- Prepared local UTM CRSs: **EPSG:32643 (15 DEMs), EPSG:32644 (9), EPSG:32645 (9)**.

The validation invoked `build_dem_surface` and `analyze_dem_pair` directly on each repository TIFF. This confirms the local raster processing and mesh-ready output path, not browser/WebGL rendering or the Compose MinIO/PostGIS persistence path.

## Source-quality caveat

All inspected repository TIFFs are single-band EPSG:4326 rasters, 432 × 432 cells, with no vertical units or vertical datum metadata exposed by Rasterio. Automatic horizontal reprojection does not provide a vertical reference. Consequently, every repository pair remains **preliminary**, and the result explicitly blocks interpretation as surveyed volume pending verified vertical units/datum and independent co-registration review. The generated numeric cut/fill values are exploratory only; do not treat global DSM differences as measured extraction.

## Reproduce

From the repository root, with the API virtual environment installed:

```sh
api/.venv/bin/python -m unittest discover -s api/tests -v
```

The 33/22 data sweep can be repeated using the `build_dem_surface` / `analyze_dem_pair` functions over `04_dem/*/*.tif` with the pair sequence documented above.
