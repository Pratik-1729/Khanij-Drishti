import os
import unittest
from pathlib import Path
from unittest.mock import patch

from api.app import report


def _fake_data():
    lease = {"lease_id": "MH-CHD-ML-102", "district": "Chandrapur", "mineral": "coal", "lessee": "Simulated Ltd",
             "score": 50.5, "level": "high", "quota_state": "over", "flags": ["over_quota"],
             "halt_recommended": True, "halt_basis": ["over_quota"], "royalty_at_risk_inr": 0,
             "used_t": 4.4e6, "allowed_t": 4.0e6, "rank": 1,
             "top_factors": [{"factor": "over_quota", "points": 50, "detail": "4,400,000 t used of 4,000,000 t <allowed>"}]}
    return {"report_version": report.REPORT_VERSION, "district": "Chandrapur",
            "period": {"start": "2024-01", "end": "2025-12"}, "generated_at": "2026-12-21T12:00:00+00:00",
            "kpis": {"leases_monitored": 1, "high_risk": 1, "medium_risk": 0, "leases_over_quota": 1,
                     "tonnes_over_quota": 4e5, "royalty_at_risk_inr": 103000000, "halts_pending": 0,
                     "halts_approved": 1, "halts_rejected": 0, "cases_open": 1, "documents_approved": 1},
            "leases": [lease],
            "halts": [{"lease_id": "MH-CHD-ML-102", "status": "approved", "basis": ["over_quota"],
                       "decided_by": "DMO", "decided_at": None, "reason": "Quota & more", "case_id": "CASE-2026-0001"}],
            "cases": [{"case_id": "CASE-2026-0001", "lease_id": "MH-CHD-ML-102", "status": "notice_approved",
                       "created_by": "DMO", "created_at": "2026-12-21", "approved_documents": 2}],
            "simulated": True, "caveats": ["SIMULATED."]}


class RenderTests(unittest.TestCase):
    def test_pdf_is_valid_and_escapes_text(self):
        pdf = report.render_pdf(_fake_data())
        self.assertTrue(pdf.startswith(b"%PDF-"))
        self.assertIn(b"%%EOF", pdf[-64:])
        self.assertGreater(len(pdf), 2000)

    def test_empty_scope_renders(self):
        d = _fake_data()
        d.update(leases=[], halts=[], cases=[])
        self.assertTrue(report.render_pdf(d).startswith(b"%PDF-"))


@unittest.skipUnless(os.environ.get("TEST_DATABASE_URL")
                     and os.environ.get("TEST_DATABASE_URL") == os.environ.get("DATABASE_URL"),
                     "set TEST_DATABASE_URL and DATABASE_URL to the same scratch PostGIS database")
class ReportPostgisTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import psycopg
        from api.app import load
        from api.app.db import pool
        from api.app.migrations import apply_migrations
        app_dir = Path(load.__file__).parent
        with psycopg.connect(os.environ["TEST_DATABASE_URL"]) as conn, conn.cursor() as cur:
            cur.execute((app_dir / "schema.sql").read_text(encoding="utf-8"))
            load.load_aois(cur)
            load.load_leases(cur)
            conn.commit()
        pool.open()
        apply_migrations()

    def test_district_report_is_stored_hashed_and_audited(self):
        import hashlib
        from api.app.db import one
        stored = {}

        def put(key, payload, ct):
            stored[key] = payload
            return hashlib.sha256(payload).hexdigest()

        with patch("api.app.storage.put_derived_object", side_effect=put):
            pdf, sha, key = report.generate("Chandrapur", "2024-01", "2025-12")
        self.assertEqual(hashlib.sha256(stored[key]).hexdigest(), sha)
        self.assertTrue(pdf.startswith(b"%PDF-"))
        data = report.build_report_data("Chandrapur", "2024-01", "2025-12")
        self.assertEqual(data["kpis"]["leases_monitored"], 3)
        self.assertEqual({r["district"] for r in data["leases"]}, {"Chandrapur"})
        self.assertEqual(one("SELECT detail->>'sha256' AS s FROM audit_log WHERE entity_id=%s", (key,))["s"], sha)


if __name__ == "__main__":
    unittest.main()
