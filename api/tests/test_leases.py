import unittest
from datetime import date
from unittest.mock import patch

from fastapi import HTTPException

from api.app import main
from api.app.aois import AOIS, bbox
from api.app.leases import SCENARIOS, lease_features


class SyntheticLeaseTests(unittest.TestCase):
    def setUp(self):
        self.feats = lease_features()
        self.props = [f["properties"] for f in self.feats]

    def test_demo_districts_and_unique_ids(self):
        ids = [p["lease_id"] for p in self.props]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertEqual({p["district"] for p in self.props}, {"Chandrapur", "Gadchiroli", "Nagpur"})

    def test_every_lease_is_simulated_major_mineral_with_valid_dates(self):
        for p in self.props:
            self.assertIs(p["simulated"], True)
            self.assertEqual(p["mineral_class"], "major")
            self.assertTrue(p["lessee"].startswith("Simulated "))
            self.assertLess(date.fromisoformat(p["valid_from"]), date.fromisoformat(p["valid_to"]))
            self.assertIn(p["planted_scenario"], SCENARIOS)
            self.assertIn(p["aoi_id"], AOIS)

    def test_all_planted_scenarios_are_covered(self):
        self.assertEqual({p["planted_scenario"] for p in self.props}, set(SCENARIOS))

    def test_expired_scenario_has_ended(self):
        for p in self.props:
            ended = date.fromisoformat(p["valid_to"]) < date(2025, 12, 31)
            self.assertEqual(ended, p["planted_scenario"] == "expired", p["lease_id"])

    def test_boundaries_are_closed_rings_inside_their_aoi(self):
        for f in self.feats:
            x0, y0, x1, y1 = bbox(f["properties"]["aoi_id"])
            (ring,), = f["geometry"]["coordinates"]
            self.assertEqual(ring[0], ring[-1])
            self.assertEqual(len(ring), 5)
            for lon, lat in ring:
                self.assertTrue(x0 <= lon <= x1 and y0 <= lat <= y1, f["properties"]["lease_id"])

    def test_leases_in_one_aoi_do_not_overlap_bounding_boxes(self):
        def box(f):
            (ring,), = f["geometry"]["coordinates"]
            xs, ys = [c[0] for c in ring], [c[1] for c in ring]
            return min(xs), min(ys), max(xs), max(ys)
        for i, a in enumerate(self.feats):
            for b in self.feats[i + 1:]:
                if a["properties"]["aoi_id"] != b["properties"]["aoi_id"]:
                    continue
                ax0, ay0, ax1, ay1 = box(a)
                bx0, by0, bx1, by1 = box(b)
                overlap = ax0 < bx1 and bx0 < ax1 and ay0 < by1 and by0 < ay1
                self.assertFalse(overlap, (a["properties"]["lease_id"], b["properties"]["lease_id"]))


class LeaseRouteTests(unittest.TestCase):
    def test_list_filters_by_scenario_and_active_date(self):
        with patch.object(main, "feature_collection", return_value={"features": []}) as fc:
            main.leases(aoi=None, district="Nagpur", mineral=None, scenario="over_quota",
                        active_on=date(2025, 12, 1))
        _, where, params, order = fc.call_args.args
        self.assertIn("district = %s", where)
        self.assertIn("planted_scenario = %s", where)
        self.assertIn("BETWEEN valid_from AND valid_to", where)
        self.assertEqual(params, ["Nagpur", "over_quota", date(2025, 12, 1)])
        self.assertEqual(order, "ORDER BY lease_id")

    def test_detail_missing_lease_is_404(self):
        with patch.object(main, "feature_collection", return_value={"features": []}):
            with self.assertRaises(HTTPException) as raised:
                main.lease_detail("NOPE")
        self.assertEqual(raised.exception.status_code, 404)

    def test_detail_returns_lease_and_buffer_ring(self):
        lease = {"type": "Feature", "properties": {"lease_id": "MH-NGP-ML-301"}}
        ring = {"type": "MultiPolygon", "coordinates": []}
        with patch.object(main, "feature_collection", return_value={"features": [lease]}), \
             patch.object(main, "one", return_value={"geometry": ring}):
            out = main.lease_detail("MH-NGP-ML-301")
        self.assertEqual(out["lease"], lease)
        self.assertEqual(out["audit_buffer"]["geometry"], ring)
        self.assertTrue(out["audit_buffer"]["properties"]["simulated"])


if __name__ == "__main__":
    unittest.main()
