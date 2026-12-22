import os
import unittest
from pathlib import Path
from uuid import uuid4


def _square(cx, cy, d):
    return {"type": "Polygon", "coordinates": [[[cx - d, cy - d], [cx + d, cy - d], [cx + d, cy + d],
                                                [cx - d, cy + d], [cx - d, cy - d]]]}


@unittest.skipUnless(os.environ.get("TEST_DATABASE_URL")
                     and os.environ.get("TEST_DATABASE_URL") == os.environ.get("DATABASE_URL"),
                     "set TEST_DATABASE_URL and DATABASE_URL to the same scratch PostGIS database")
class CandidateReviewTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import psycopg
        from api.app import assets, audit, load
        from api.app.db import pool
        from api.app.leases import lease_features
        from api.app.migrations import apply_migrations
        from unittest.mock import patch
        app_dir = Path(load.__file__).parent
        with psycopg.connect(os.environ["TEST_DATABASE_URL"]) as conn, conn.cursor() as cur:
            cur.execute((app_dir / "schema.sql").read_text(encoding="utf-8"))
            load.load_aois(cur)
            load.load_leases(cur)
            conn.commit()
        pool.open()
        apply_migrations()
        job_id, _ = assets.create_job("change.detect", {})
        with patch.object(assets, "put_derived_object", return_value="e" * 64):
            assets.store_derived_asset(job_id, "output:change_overlay", "change_overlay.png", b"png", "image/png",
                                       {"bounds_wgs84": [79.2, 19.9, 79.3, 20.0]})
        lease = {f["properties"]["lease_id"]: f for f in lease_features()}["MH-CHD-ML-101"]
        ring = lease["geometry"]["coordinates"][0][0]
        xs, ys = [p[0] for p in ring], [p[1] for p in ring]
        feats = [_square(max(xs) + 0.0015, sum(ys) / len(ys), 0.001), _square(70.0, 10.0, 0.001)]
        audit.store_change_run(job_id, {
            "contract_version": "change.detect/1", "aoi_id": "MH_Chandrapur_coal",
            "method": {"name": "s2_dbsi_dndvi", "version": 1},
            "sources": [{"role": "before", "acquired": "2024-01-08"}, {"role": "after", "acquired": "2025-12-28"}],
            "summary": {"candidate_count": 2},
            "candidates": {"type": "FeatureCollection", "features": [
                {"type": "Feature", "geometry": g, "properties": {"candidate_id": f"C{i:04d}", "area_m2": 40000,
                                                                   "review_status": "needs_review"}}
                for i, g in enumerate(feats, start=1)]}})
        cls.job_id = job_id

    def test_latest_run_and_candidates_and_review(self):
        from fastapi import HTTPException
        from api.app import audit, main
        run = main.change_run_latest("MH_Chandrapur_coal")
        self.assertEqual(run["overlay"]["bounds_wgs84"], [79.2, 19.9, 79.3, 20.0])
        fc = main.lease_audit_candidates("MH-CHD-ML-101", None)
        self.assertEqual([f["properties"]["candidate_id"] for f in fc["features"]], ["C0001"])   # far one excluded
        self.assertEqual(fc["features"][0]["properties"]["location"], "outside")
        with self.assertRaises(HTTPException) as cm:
            main.change_candidate_review(self.job_id, "C0001", main.CandidateReview(officer="DMO", decision="reject"))
        self.assertEqual(cm.exception.status_code, 409)                                   # reason required
        out = main.change_candidate_review(self.job_id, "C0001",
                                           main.CandidateReview(officer="DMO", decision="reject", note="field road"))
        self.assertEqual(out["review_status"], "rejected")
        # A rejected candidate no longer counts in the audit.
        row = next(r for r in audit.lease_audit(aoi="MH_Chandrapur_coal")["leases"] if r["lease_id"] == "MH-CHD-ML-101")
        self.assertNotIn("outside_boundary_candidate", row["flags"])
        main.change_candidate_review(self.job_id, "C0001", main.CandidateReview(officer="DMO", decision="accept"))
        self.assertEqual(main.change_run_latest("MH_Chandrapur_coal")["review_counts"], {"accepted": 1, "needs_review": 1})


if __name__ == "__main__":
    unittest.main()
