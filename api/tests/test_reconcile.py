import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from fastapi import HTTPException

from api.app import main, worker
from api.app.connectors import MockStateSystems
from api.app.leases import lease_features
from api.app.queueing import JobEnvelope, SUPPORTED_JOB_TYPES
from api.app.reconcile import reconcile

LEASES = {f["properties"]["lease_id"]: f["properties"] for f in lease_features()}
SYSTEMS = MockStateSystems(override_dir=Path("/nonexistent"))


def run(lease_id, start="2024-01", end="2025-12", **kw):
    return reconcile(LEASES[lease_id], start, end, SYSTEMS, **kw)


class PlantedScenarioTests(unittest.TestCase):
    def test_monthly_series_sums_to_totals_and_cites_records(self):
        out = run("MH-GAD-ML-201")
        self.assertEqual(len(out["monthly"]), out["period"]["months"])
        total = sum(m["dispatched_t"] or 0 for m in out["monthly"])
        self.assertAlmostEqual(total, out["quantities"]["dispatched_t"]["value"], delta=1)
        measured = sum(m["measured_t"] or 0 for m in out["monthly"])
        self.assertAlmostEqual(measured, out["quantities"]["measured_t"]["value"], delta=len(out["monthly"]))
        for m in out["monthly"]:
            for rid in m["sources"].values():
                self.assertIn(rid, out["records"])
        for g in out["gaps"]:
            for rid in g["sources"]:
                self.assertTrue(rid in out["records"] or rid.startswith("ILMS-"), rid)

    def test_compliant_leases_have_no_flags(self):
        for lid in ("MH-GAD-ML-203", "MH-NGP-ML-302"):
            out = run(lid)
            self.assertEqual(out["flags"], [], lid)
            self.assertEqual(out["royalty"]["royalty_at_risk_inr"], 0)
            self.assertEqual(out["quota_state"], "within")

    def test_each_planted_case_raises_its_flag(self):
        expected = {
            "MH-CHD-ML-101": "unaccounted_removal",   # outside boundary: removal without e-TPs
            "MH-CHD-ML-102": "over_quota",
            "MH-CHD-ML-103": "activity_after_expiry",
            "MH-GAD-ML-201": "under_declaration",
            "MH-GAD-ML-202": "unaccounted_removal",
            "MH-NGP-ML-301": "transit_mismatch",
            "MH-NGP-ML-303": "over_quota",
        }
        for lid, flag in expected.items():
            self.assertIn(flag, run(lid)["flags"], lid)

    def test_transit_fraud_also_shows_night_passes(self):
        self.assertIn("etp_night_passes", run("MH-NGP-ML-301")["flags"])

    def test_expired_lease_fails_validity_and_has_royalty_at_risk(self):
        out = run("MH-CHD-ML-103")
        self.assertIn("lease_validity", out["flags"])
        self.assertGreater(out["royalty"]["royalty_at_risk_inr"], 0)

    def test_under_declaration_royalty_uses_undeclared_tonnes(self):
        out = run("MH-GAD-ML-201", start="2025-01", end="2025-12")
        r = out["royalty"]
        self.assertGreater(r["undeclared_t"], 0)
        self.assertEqual(r["royalty_at_risk_inr"],
                         round((r["unaccounted_t"] + r["overweight_t"] + r["undeclared_t"]) * r["rate_inr_per_t"]))

    def test_transit_fraud_overweight_counts_toward_royalty(self):
        r = run("MH-NGP-ML-301")["royalty"]
        self.assertGreater(r["overweight_t"], 0)
        self.assertGreater(r["royalty_at_risk_inr"], 0)

    def test_every_figure_cites_sources(self):
        out = run("MH-CHD-ML-102")
        for q in out["quantities"].values():
            self.assertTrue(q["sources"])
        for g in out["gaps"]:
            self.assertTrue(g["sources"])
        self.assertTrue(out["royalty"]["sources"])
        self.assertTrue(all(s.startswith(("I3MS", "WB", "MCDR", "SURVEY", "ILMS")) for s in out["royalty"]["sources"]))

    def test_2024_only_has_no_planted_2025_cases(self):
        self.assertEqual(run("MH-GAD-ML-201", end="2024-12")["flags"], [])

    def test_caller_measured_volume_overrides_surveys(self):
        out = run("MH-NGP-ML-302", measured={"volume_m3": 1_000_000, "source": "terrain.compare:abc"})
        self.assertEqual(out["quantities"]["measured_t"]["sources"], ["terrain.compare:abc"])
        self.assertIn("unaccounted_removal", out["flags"])

    def test_outside_boundary_audit_row_fails_spatial_check(self):
        audit_row = {"job_id": uuid4(), "flags": ["outside_boundary_candidate"], "outside_change_m2": 160000,
                     "inside_change_m2": 160000, "before_date": "2024-01-08", "after_date": "2025-12-28"}
        out = run("MH-CHD-ML-101", audit_row=audit_row)
        self.assertIn("spatial_boundary", out["flags"])

    def test_bad_range_rejected(self):
        with self.assertRaises(ValueError):
            run("MH-CHD-ML-101", start="2025-06", end="2025-01")


class ConnectorOverrideTests(unittest.TestCase):
    def test_csv_rows_replace_generated_records_for_that_lease(self):
        with tempfile.TemporaryDirectory() as d:
            Path(d, "mcdr_monthly.csv").write_text(
                "record_id,lease_id,month,source,production_t,despatch_t,simulated\n"
                "AI-MCDR-1,MH-NGP-ML-302,2025-01,AI Engineer file,1.5,1.5,True\n", encoding="utf-8")
            systems = MockStateSystems(override_dir=Path(d))
            rows = systems.mcdr_monthly("MH-NGP-ML-302", "2024-01", "2025-12")
            self.assertEqual([r["record_id"] for r in rows], ["AI-MCDR-1"])
            self.assertEqual(rows[0]["production_t"], 1.5)
            self.assertEqual(len(systems.mcdr_monthly("MH-NGP-ML-301", "2024-01", "2025-12")), 24)


class RouteAndWorkerTests(unittest.TestCase):
    def test_bad_month_is_422(self):
        with self.assertRaises(HTTPException) as raised:
            main.lease_reconciliation("MH-CHD-ML-101", start="2025-13", end="2025-12")
        self.assertEqual(raised.exception.status_code, 422)

    def test_job_type_is_routable(self):
        self.assertIn("permits.verify", SUPPORTED_JOB_TYPES)

    def test_worker_stores_result_and_summary(self):
        job_id = uuid4()
        fake = run("MH-CHD-ML-102")
        with patch.object(worker, "verify_lease", return_value=fake) as verify, \
             patch.object(worker, "check_cancelled"), patch.object(worker, "update_progress"), \
             patch.object(worker.assets, "store_job_result") as store, \
             patch.object(worker.assets, "finish_job") as finish:
            worker.run_permits_verify(JobEnvelope.create(job_id, "permits.verify"),
                                      {"lease_id": "MH-CHD-ML-102", "start": "2024-01", "end": "2025-12"})
        verify.assert_called_once_with("MH-CHD-ML-102", "2024-01", "2025-12", None)
        self.assertIs(store.call_args.args[1], fake)
        summary = finish.call_args.args[3]
        self.assertIn("over_quota", summary["flags"])


if __name__ == "__main__":
    unittest.main()
