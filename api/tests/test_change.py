import unittest
from unittest.mock import patch
from uuid import uuid4

import numpy as np
from rasterio.io import MemoryFile
from rasterio.transform import from_origin

from api.app import worker
from api.app.change import (CONTRACT_VERSION, S2_BAND_ORDER, ChangeInputError, detect_change,
                            detect_change_with_rasters, validate_change_result)
from api.app.queueing import JobEnvelope, SUPPORTED_JOB_TYPES

SIZE = 100
ORIGIN = (500000.0, 2200000.0)  # UTM 44N, 10 m pixels


def scene(bare_box=None, scl=4, origin=ORIGIN, descriptions=True, crs="EPSG:32644"):
    """Synthetic 8-band L2A scene: vegetation everywhere, bare soil inside bare_box (r0, r1, c0, c1)."""
    veg = {"B02": 400, "B03": 700, "B04": 500, "B08": 3500, "B8A": 3400, "B11": 1500, "B12": 900}
    bare = {"B02": 1200, "B03": 1500, "B04": 2000, "B08": 2400, "B8A": 2500, "B11": 3500, "B12": 3000}
    data = np.zeros((8, SIZE, SIZE), dtype=np.uint16)
    for i, band in enumerate(S2_BAND_ORDER[:-1]):
        data[i] = veg[band]
        if bare_box:
            r0, r1, c0, c1 = bare_box
            data[i, r0:r1, c0:c1] = bare[band]
    data[7] = scl
    with MemoryFile() as mem:
        with mem.open(driver="GTiff", width=SIZE, height=SIZE, count=8, dtype="uint16", crs=crs,
                      transform=from_origin(*origin, 10, 10)) as ds:
            ds.write(data)
            if descriptions:
                ds.descriptions = S2_BAND_ORDER
        return mem.read()


class BaselineChangeTests(unittest.TestCase):
    def test_known_bare_patch_is_one_candidate(self):
        result = detect_change(scene(), scene(bare_box=(20, 50, 30, 60)), aoi_id="CG_Korba_Gevra_coal")
        validate_change_result(result)
        self.assertEqual(result["contract_version"], CONTRACT_VERSION)
        feats = result["candidates"]["features"]
        self.assertEqual(len(feats), 1)
        p = feats[0]["properties"]
        self.assertEqual(p["candidate_id"], "C0001")
        self.assertAlmostEqual(p["area_m2"], 30 * 30 * 100, delta=1)
        self.assertIsNone(p["confidence"])
        self.assertEqual(p["review_status"], "needs_review")
        lon, lat = feats[0]["geometry"]["coordinates"][0][0]
        self.assertTrue(80 < lon < 82 and 19 < lat < 21)

    def test_identical_scenes_have_no_candidates(self):
        result = detect_change(scene(bare_box=(20, 50, 30, 60)), scene(bare_box=(20, 50, 30, 60)))
        validate_change_result(result)
        self.assertEqual(result["summary"]["candidate_count"], 0)
        self.assertEqual(result["summary"]["changed_pixels"], 0)

    def test_small_patch_is_dropped_by_min_area(self):
        result = detect_change(scene(), scene(bare_box=(10, 13, 10, 13)))  # 900 m2 < 2000 m2
        self.assertEqual(result["summary"]["candidate_count"], 0)
        self.assertEqual(result["summary"]["changed_pixels"], 9)

    def test_cloudy_scene_is_rejected(self):
        with self.assertRaises(ChangeInputError):
            detect_change(scene(), scene(bare_box=(20, 50, 30, 60), scl=9))

    def test_cloud_inside_patch_is_masked(self):
        after = scene(bare_box=(20, 50, 30, 60))
        with MemoryFile(after) as mem, mem.open() as ds:
            data = ds.read()
            profile = ds.profile
        data[7, 20:50, 30:60] = 8  # cloud over the change, still >60% clear overall
        with MemoryFile() as mem:
            with mem.open(**profile) as ds:
                ds.write(data)
            after = mem.read()
        self.assertEqual(detect_change(scene(), after)["summary"]["changed_pixels"], 0)

    def test_shifted_after_grid_is_resampled(self):
        after = scene(bare_box=(20, 50, 30, 60), origin=(ORIGIN[0] + 50, ORIGIN[1]))
        result = detect_change(scene(), after)
        self.assertEqual(result["summary"]["candidate_count"], 1)
        self.assertTrue(any("resampled" in w for w in result["warnings"]))

    def test_band_order_fallback_without_descriptions(self):
        result = detect_change(scene(descriptions=False), scene(bare_box=(20, 50, 30, 60), descriptions=False))
        self.assertEqual(result["summary"]["candidate_count"], 1)

    def test_geographic_scene_is_rejected(self):
        with self.assertRaises(ChangeInputError):
            detect_change(scene(crs="EPSG:4326", origin=(81.0, 20.0)), scene(crs="EPSG:4326", origin=(81.0, 20.0)))

    def test_validator_rejects_bad_output(self):
        result = detect_change(scene(), scene(bare_box=(20, 50, 30, 60)))
        result["candidates"]["features"][0]["properties"]["confidence"] = 1.5
        with self.assertRaises(ValueError):
            validate_change_result(result)


class ChangeRasterTests(unittest.TestCase):
    def test_mask_indices_and_overlay(self):
        _, rasters = detect_change_with_rasters(scene(), scene(bare_box=(20, 50, 30, 60)))
        self.assertEqual(set(rasters), {"change_mask", "change_indices", "change_overlay"})
        with MemoryFile(rasters["change_mask"][0]) as mem, mem.open() as ds:
            mask = ds.read(1)
            self.assertEqual(ds.crs.to_string(), "EPSG:32644")
            self.assertEqual(ds.nodata, 255)
        self.assertEqual(int((mask == 1).sum()), 900)
        self.assertEqual(int((mask == 0).sum()), SIZE * SIZE - 900)
        with MemoryFile(rasters["change_indices"][0]) as mem, mem.open() as ds:
            self.assertEqual(ds.count, 2)
            self.assertEqual(ds.descriptions, ("dBSI", "dNDVI"))
        png, media_type, meta = rasters["change_overlay"]
        self.assertEqual(media_type, "image/png")
        self.assertTrue(png.startswith(b"\x89PNG"))
        west, south, east, north = meta["bounds_wgs84"]
        self.assertTrue(80 < west < east < 82 and 19 < south < north < 21)

    def test_masked_pixels_are_255(self):
        after = scene(bare_box=(20, 50, 30, 60))
        with MemoryFile(after) as mem, mem.open() as ds:
            data, profile = ds.read(), ds.profile
        data[7, 0:10, :] = 9
        with MemoryFile() as mem:
            with mem.open(**profile) as ds:
                ds.write(data)
            after = mem.read()
        _, rasters = detect_change_with_rasters(scene(), after)
        with MemoryFile(rasters["change_mask"][0]) as mem, mem.open() as ds:
            self.assertEqual(int((ds.read(1) == 255).sum()), 10 * SIZE)


class ChangeWorkerTests(unittest.TestCase):
    def test_job_type_is_routable(self):
        self.assertIn("change.detect", SUPPORTED_JOB_TYPES)

    def test_worker_stores_contract_result_and_summary(self):
        job_id = uuid4()
        envelope = JobEnvelope.create(job_id, "change.detect")
        objects = {"src/before": scene(), "src/after": scene(bare_box=(20, 50, 30, 60))}
        meta = {"before": {"sha256": "a" * 64}, "after": {"sha256": "b" * 64}}
        with patch.object(worker.assets, "get_job_source_objects",
                          return_value={"before": "src/before", "after": "src/after"}), \
             patch.object(worker.assets, "get_job_source_metadata", return_value=meta), \
             patch.object(worker, "_read_private_object", side_effect=objects.__getitem__), \
             patch.object(worker, "check_cancelled"), patch.object(worker, "update_progress"), \
             patch.object(worker.assets, "store_derived_asset",
                          side_effect=lambda job, role, name, payload, media, meta: {
                              "asset_id": role, "sha256": "c" * 64, "media_type": media, "url": "/x",
                              "lineage": meta}) as derived, \
             patch.object(worker.assets, "store_job_result") as store, \
             patch.object(worker, "store_change_run") as store_run, \
             patch.object(worker.assets, "update_job_asset_status"), \
             patch.object(worker.assets, "finish_job") as finish:
            worker.run_change_detect(envelope, {"aoi_id": "CG_Korba_Gevra_coal", "detector": {"min_area_m2": 1000}})
        stored = store.call_args.args[1]
        store_run.assert_called_once_with(job_id, stored)
        self.assertEqual(derived.call_count, 3)
        self.assertEqual(set(stored["artifacts"]), {"change_mask", "change_indices", "change_overlay"})
        lineage = stored["artifacts"]["change_mask"]["lineage"]
        self.assertEqual(lineage["sources"], {"before": "a" * 64, "after": "b" * 64})
        self.assertEqual(lineage["method"], "s2_dbsi_dndvi")
        self.assertIn("bounds_wgs84", stored["artifacts"]["change_overlay"])
        self.assertEqual(stored["sources"][0]["sha256"], "a" * 64)
        self.assertEqual(stored["method"]["parameters"]["min_area_m2"], 1000.0)
        status, progress, summary = finish.call_args.args[1:4]
        self.assertEqual((status, progress), ("complete", 100))
        self.assertEqual(summary["candidate_count"], 1)
        self.assertEqual(summary["aoi_id"], "CG_Korba_Gevra_coal")


if __name__ == "__main__":
    unittest.main()
