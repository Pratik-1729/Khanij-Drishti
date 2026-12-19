import unittest

import numpy as np
from rasterio.io import MemoryFile
from rasterio.transform import from_origin

from api.app.terrain import TerrainInputError, analyze_dem_pair, build_dem_surface


def make_dem(values, transform=None, crs="EPSG:32643"):
    array = np.asarray(values, dtype="float32")
    with MemoryFile() as memory_file:
        with memory_file.open(
            driver="GTiff", width=array.shape[1], height=array.shape[0], count=1,
            dtype="float32", crs=crs,
            transform=transform or from_origin(500000, 2100000, 2, 2), nodata=-9999,
        ) as dataset:
            dataset.write(array, 1)
        return memory_file.read()


class TerrainTests(unittest.TestCase):
    def test_dem_pair_cut_volume_uses_threshold_and_pixel_area(self):
        before = make_dem([[100, 100, 100], [100, 100, 100], [100, 100, 100]])
        after = make_dem([[99, 100, 100], [99, 100, 100], [99, 100, 100]])
        result = analyze_dem_pair(before, after, min_change_m=0.1)
        self.assertAlmostEqual(result["metrics"]["potential_removed_m3"], 10.8)
        self.assertAlmostEqual(result["metrics"]["changed_area_m2"], 12)
        self.assertEqual(result["grid"]["width"], 3)
        self.assertEqual(result["grid"]["height"], 3)
        self.assertEqual(len(result["grid"]["coordinates"]), 3)
        self.assertTrue(74 < result["grid"]["coordinates"][0][0][0] < 76)

    def test_single_dem_produces_surface_without_inventing_change(self):
        dem = make_dem([[10, 11], [12, 13]])
        result = build_dem_surface(dem)
        self.assertEqual(result["grid"]["before_elevation_m"], result["grid"]["elevation_m"])
        self.assertEqual(result["metrics"]["potential_removed_m3"], 0)

    def test_misaligned_grids_are_rejected(self):
        before = make_dem([[10, 11], [12, 13]])
        after = make_dem([[9, 10], [11, 12]], transform=from_origin(500001, 2100000, 2, 2))
        with self.assertRaisesRegex(TerrainInputError, "not aligned"):
            analyze_dem_pair(before, after)

    def test_geographic_crs_is_rejected_for_volume(self):
        dem = make_dem([[10, 11], [12, 13]], crs="EPSG:4326")
        with self.assertRaisesRegex(TerrainInputError, "projected"):
            build_dem_surface(dem)


if __name__ == "__main__":
    unittest.main()
