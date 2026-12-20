import unittest

import numpy as np
from rasterio.io import MemoryFile
from rasterio.transform import from_origin
from rasterio.warp import transform as warp_transform

from api.app.terrain import TerrainInputError, analyze_dem_pair, build_dem_surface


def make_dem(values, transform=None, crs="EPSG:32643", units=None, vertical_datum=None):
    array = np.asarray(values, dtype="float32")
    with MemoryFile() as memory_file:
        with memory_file.open(
            driver="GTiff", width=array.shape[1], height=array.shape[0], count=1,
            dtype="float32", crs=crs,
            transform=transform or from_origin(500000, 2100000, 2, 2), nodata=-9999,
        ) as dataset:
            dataset.write(array, 1)
            if units:
                dataset.update_tags(VERTICAL_UNITS=units)
            if vertical_datum:
                dataset.update_tags(VERTICAL_DATUM=vertical_datum)
        return memory_file.read()


class TerrainTests(unittest.TestCase):
    def test_dem_pair_cut_volume_uses_threshold_and_pixel_area(self):
        before = make_dem([[100, 100, 100], [100, 100, 100], [100, 100, 100]])
        after = make_dem([[99, 100, 100], [99, 100, 100], [99, 100, 100]])
        result = analyze_dem_pair(before, after, min_change_m=0.1)
        self.assertAlmostEqual(result["metrics"]["potential_removed_m3"], 10.8)
        self.assertAlmostEqual(result["metrics"]["changed_area_m2"], 12)
        self.assertAlmostEqual(sum(sum(row) for row in result["grid"]["removed_fraction"]), 3)
        self.assertEqual(sum(sum(row) for row in result["grid"]["valid_cell_count"]), 9)
        self.assertAlmostEqual(result["grid"]["removed_max_m"][0][0], 0.9, places=5)
        self.assertEqual(result["regions"]["connectivity"], 8)
        self.assertEqual(len(result["regions"]["cut"]), 1)
        self.assertAlmostEqual(result["regions"]["cut"][0]["area_m2"], 12)
        self.assertAlmostEqual(result["regions"]["cut"][0]["volume_m3"], 10.8)
        self.assertEqual(result["grid"]["width"], 3)
        self.assertEqual(result["grid"]["height"], 3)
        self.assertEqual(len(result["grid"]["coordinates"]), 3)
        self.assertTrue(74 < result["grid"]["coordinates"][0][0][0] < 76)

    def test_single_dem_produces_surface_without_inventing_change(self):
        dem = make_dem([[10, 11], [12, 13]])
        result = build_dem_surface(dem)
        self.assertEqual(result["grid"]["before_elevation_m"], result["grid"]["elevation_m"])
        self.assertEqual(result["metrics"]["potential_removed_m3"], 0)

    def test_identical_surfaces_have_no_change(self):
        dem = make_dem([[10, 11], [12, 13]])
        result = analyze_dem_pair(dem, dem)
        self.assertEqual(result["metrics"]["potential_removed_m3"], 0)
        self.assertEqual(result["metrics"]["potential_fill_m3"], 0)
        self.assertEqual(result["metrics"]["changed_area_m2"], 0)

    def test_cut_fill_regions_split_disconnected_clusters_and_join_diagonals(self):
        before = make_dem([[10] * 4 for _ in range(4)])
        after = make_dem([[9, 10, 10, 10], [10, 9, 10, 10], [10, 10, 10, 10], [10, 10, 10, 9]])
        result = analyze_dem_pair(before, after, min_change_m=0.1)
        cuts = result["regions"]["cut"]
        self.assertEqual(len(cuts), 2)
        self.assertEqual(cuts[0]["preview_cells"], 2)  # diagonally adjacent under 8-connectivity
        self.assertEqual(cuts[1]["preview_cells"], 1)
        self.assertEqual([region["kind"] for region in result["regions"]["fill"]], [])

    def test_known_fill_volume(self):
        before = make_dem([[10, 10], [10, 10]])
        after = make_dem([[11, 11], [11, 11]])
        result = analyze_dem_pair(before, after, min_change_m=0.1)
        self.assertEqual(result["metrics"]["potential_removed_m3"], 0)
        self.assertAlmostEqual(result["metrics"]["potential_fill_m3"], 14.4)
        self.assertAlmostEqual(result["metrics"]["changed_area_m2"], 16)
        self.assertAlmostEqual(sum(sum(row) for row in result["grid"]["fill_fraction"]), 4)
        self.assertAlmostEqual(result["grid"]["fill_max_m"][0][0], 0.9, places=5)

    def test_nodata_cells_are_excluded_from_pair_metrics(self):
        before = make_dem([[10, -9999], [10, 10]])
        after = make_dem([[9, 9], [10, 10]])
        result = analyze_dem_pair(before, after, min_change_m=0.1)
        self.assertEqual(result["metrics"]["valid_cells"], 3)
        self.assertAlmostEqual(result["metrics"]["potential_removed_m3"], 3.6)
        self.assertAlmostEqual(result["metrics"]["changed_area_m2"], 4)

    def test_before_and_after_mesh_views_keep_their_own_valid_footprints(self):
        before = make_dem([[10, -9999], [10, 10]])
        after = make_dem([[9, 9], [-9999, 10]])
        result = analyze_dem_pair(before, after)
        grid = result["grid"]
        self.assertEqual(grid["before_elevation_m"][0][1], None)
        self.assertEqual(grid["elevation_m"][0][1], 9)
        self.assertEqual(grid["before_elevation_m"][1][0], 10)
        self.assertEqual(grid["elevation_m"][1][0], None)
        self.assertEqual(grid["change_m"][0][1], None)
        self.assertEqual(grid["change_m"][1][0], None)
        self.assertEqual(result["metrics"]["valid_cells"], 2)

    def test_known_metre_units_and_matching_vertical_datum_are_reported(self):
        before = make_dem([[10, 10], [10, 10]], units="metres", vertical_datum="EGM2008")
        after = make_dem([[9, 9], [9, 9]], units="m", vertical_datum="EGM2008")
        result = analyze_dem_pair(before, after)
        self.assertTrue(result["quality"]["vertical_reference_verified"])
        self.assertFalse(result["quality"]["volume_interpretation"]["can_interpret_as_surveyed_volume"])
        self.assertIn("co-registration", result["quality"]["volume_interpretation"]["reasons"][0])

    def test_different_vertical_datums_are_explicitly_gated(self):
        before = make_dem([[10, 10], [10, 10]], units="m", vertical_datum="NAVD88")
        after = make_dem([[9, 9], [9, 9]], units="m", vertical_datum="EGM2008")
        result = analyze_dem_pair(before, after)
        self.assertFalse(result["quality"]["vertical_reference_verified"])
        self.assertTrue(any("datums differ" in reason for reason in result["quality"]["volume_interpretation"]["reasons"]))

    def test_non_metre_vertical_units_are_rejected(self):
        dem = make_dem([[10, 10], [10, 10]], units="feet")
        with self.assertRaisesRegex(TerrainInputError, "Elevation units must be explicitly tagged in metres"):
            build_dem_surface(dem)

    def test_single_mesh_reports_source_nodata_and_vertical_reference(self):
        result = build_dem_surface(make_dem([[10, -9999], [12, 13]]))
        self.assertEqual(result["provenance"]["sources"][0]["nodata_cells"], 1)
        self.assertEqual(result["quality"]["valid_fraction"], 0.75)
        self.assertFalse(result["quality"]["vertical_reference_verified"])

    def test_invalid_geotiff_is_rejected(self):
        with self.assertRaisesRegex(TerrainInputError, "Could not read"):
            build_dem_surface(b"not a GeoTIFF")

    def test_different_projected_crs_is_reprojected_to_common_grid(self):
        source_x, source_y = 500000, 2100000
        lon, lat = warp_transform("EPSG:32643", "EPSG:4326", [source_x], [source_y])
        east, north = warp_transform("EPSG:4326", "EPSG:32644", lon, lat)
        before = make_dem([[10, 11, 12, 13]] * 4, crs="EPSG:32643")
        after = make_dem([[9, 10, 11, 12]] * 4, transform=from_origin(east[0], north[0], 2, 2), crs="EPSG:32644")
        result = analyze_dem_pair(before, after)
        self.assertEqual(result["crs"], "EPSG:32643")
        self.assertGreater(result["metrics"]["valid_cells"], 0)

    def test_misaligned_grids_are_resampled_to_common_grid(self):
        before = make_dem([[10] * 4] * 4)
        after = make_dem([[9] * 4] * 4, transform=from_origin(500001, 2100000, 2, 2))
        result = analyze_dem_pair(before, after)
        self.assertGreater(result["metrics"]["valid_cells"], 0)
        self.assertTrue(result["quality_note"].startswith("Preliminary raster differencing on a shared horizontal grid."))
        self.assertTrue(result["provenance"]["reprojected_or_resampled"])
        self.assertEqual(result["quality"]["common_valid_cells"], result["metrics"]["valid_cells"])
        self.assertFalse(result["quality"]["volume_interpretation"]["can_interpret_as_surveyed_volume"])
        self.assertTrue(any("Vertical datum" in reason for reason in result["quality"]["volume_interpretation"]["reasons"]))

    def test_geographic_crs_is_auto_reprojected_to_local_utm(self):
        dem = make_dem([[10, 11, 12], [12, 13, 14], [14, 15, 16]],
                       transform=from_origin(75, 20, 0.0001, 0.0001), crs="EPSG:4326")
        result = build_dem_surface(dem)
        self.assertEqual(result["crs"], "EPSG:32643")
        self.assertEqual(result["metrics"]["potential_removed_m3"], 0)
        self.assertGreater(result["grid"]["coordinates"][0][0][0], 74)

    def test_geographic_dem_pair_is_aligned_before_comparison(self):
        transform = from_origin(75, 20, 0.0001, 0.0001)
        before = make_dem([[10] * 4] * 4, transform=transform, crs="EPSG:4326")
        after = make_dem([[9] * 4] * 4, transform=transform, crs="EPSG:4326")
        result = analyze_dem_pair(before, after)
        self.assertEqual(result["crs"], "EPSG:32643")
        self.assertGreater(result["metrics"]["valid_cells"], 0)


if __name__ == "__main__":
    unittest.main()
