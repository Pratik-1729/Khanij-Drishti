import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
from rasterio.io import MemoryFile
from rasterio.transform import from_origin
from rasterio.warp import transform as warp_transform

from api.app import lease_volume

X0, Y0, PX, N = 400000.0, 2210000.0, 30.0, 120
AOI = "TEST_aoi"


def _write(path: Path, array: np.ndarray) -> None:
    with MemoryFile() as mf:
        with mf.open(driver="GTiff", width=N, height=N, count=1, dtype="float32", crs="EPSG:32644",
                     transform=from_origin(X0, Y0, PX, PX), nodata=-9999) as ds:
            ds.write(array.astype("float32"), 1)
        path.write_bytes(mf.read())


def _box_ll(c0, r0, c1, r1):
    xs = [X0 + c0 * PX, X0 + c1 * PX, X0 + c1 * PX, X0 + c0 * PX, X0 + c0 * PX]
    ys = [Y0 - r0 * PX, Y0 - r0 * PX, Y0 - r1 * PX, Y0 - r1 * PX, Y0 - r0 * PX]
    lon, lat = warp_transform("EPSG:32644", "EPSG:4326", xs, ys)
    return {"type": "Polygon", "coordinates": [list(map(list, zip(lon, lat)))]}


class LeaseVolumeTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        folder = Path(tmp.name) / AOI
        folder.mkdir()
        rng = np.random.default_rng(7)
        before = 300 + rng.normal(0, 1.0, (N, N))
        after = before + 3.0 + rng.normal(0, 1.0, (N, N))       # products disagree by 3 m everywhere
        after[50:60, 50:60] -= 10.0                               # 10 m pit inside the lease
        after[50:60, 72:76] -= 6.0                                # 6 m cut in the ring, east of the lease
        _write(folder / f"{AOI}_NASADEM_SRTM_DSM_2000.tif", before)
        _write(folder / f"{AOI}_COPDEM30_DSM_2011-2015.tif", after)
        (folder / "notes.tif").write_bytes(b"ignored: name does not match")
        p = patch.object(lease_volume, "DEM_DIR", Path(tmp.name))
        p.start(); self.addCleanup(p.stop)
        q = patch.object(lease_volume, "survey_dems", return_value=[])
        q.start(); self.addCleanup(q.stop)
        self.lease = {"type": "Feature", "geometry": _box_ll(45, 45, 65, 65),
                      "properties": {"lease_id": "T-1", "aoi_id": AOI, "audit_buffer_m": 500, "simulated": True}}
        outer = _box_ll(28, 28, 82, 82)["coordinates"][0]
        inner = self.lease["geometry"]["coordinates"][0]
        self.ring = {"type": "Polygon", "coordinates": [outer, inner[::-1]]}

    def test_stored_dems_sorted_and_filtered(self):
        dems = lease_volume.stored_dems(AOI)
        self.assertEqual([d["product"] for d in dems], ["NASADEM_SRTM", "COPDEM30"])
        self.assertEqual(lease_volume.stored_dems("../etc"), [])
        self.assertEqual(lease_volume.stored_dems("missing"), [])

    def test_volume_split_inside_and_ring_with_offset_removed(self):
        r = lease_volume.lease_volume(self.lease, self.ring, f"{AOI}_NASADEM_SRTM_DSM_2000.tif",
                                      f"{AOI}_COPDEM30_DSM_2011-2015.tif")
        self.assertAlmostEqual(r["bias_m"], -3.0, delta=0.1)
        self.assertAlmostEqual(r["sigma_m"], 1.0, delta=0.1)           # spread of the added noise
        self.assertAlmostEqual(r["min_change_m"], 2 * r["sigma_m"], delta=0.1)
        lease, ring = r["zones"]["lease"], r["zones"]["ring"]
        pit = 100 * PX * PX * 10
        self.assertAlmostEqual(lease["cut_m3"], pit, delta=0.08 * pit)
        self.assertGreater(lease["cut_unc_m3"], 0)
        cut = 40 * PX * PX * 6
        self.assertAlmostEqual(ring["cut_m3"], cut, delta=0.12 * cut)
        self.assertLess(lease["fill_m3"], 0.05 * pit)                  # noise stays under the threshold
        self.assertEqual(r["years_between"], 15)
        self.assertIn("terrain", r)
        self.assertAlmostEqual(r["terrain"]["metrics"]["vertical_offset_removed_m"], r["bias_m"], places=2)
        zones = {p["zone"] for p in r["patches"]}
        self.assertEqual(zones, {"lease", "ring"})
        self.assertEqual(r["patches"][0]["zone"], "lease")                # the 10 m pit is the largest
        self.assertTrue(all(p["volume_m3"] > 0 for p in r["patches"]))

    def test_survey_dem_must_overlap_lease(self):
        data = (Path(lease_volume.DEM_DIR) / AOI / f"{AOI}_COPDEM30_DSM_2011-2015.tif").read_bytes()
        self.assertEqual(lease_volume.check_survey_dem(self.lease, data)["crs"], "EPSG:32644")
        far = dict(self.lease, geometry={"type": "Polygon", "coordinates": [[[70, 10], [70.1, 10], [70.1, 10.1], [70, 10]]]})
        with self.assertRaises(lease_volume.VolumeError):
            lease_volume.check_survey_dem(far, data)
        with self.assertRaises(Exception):
            lease_volume.check_survey_dem(self.lease, b"not a tiff")

    def test_rejects_bad_pairs(self):
        old, new = f"{AOI}_NASADEM_SRTM_DSM_2000.tif", f"{AOI}_COPDEM30_DSM_2011-2015.tif"
        for b, a in ((old, old), (new, old), (old, "nope.tif")):
            with self.assertRaises(lease_volume.VolumeError):
                lease_volume.lease_volume(self.lease, self.ring, b, a)


if __name__ == "__main__":
    unittest.main()
